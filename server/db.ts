import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import type {
  AlertEvent,
  AlertMetricKey,
  AlertOperator,
  AlertRule,
  AlertSeverity,
  CompactHistoryPoint,
  ProcessInfo,
  TelemetrySample,
} from '../shared/telemetry.ts';

export interface RegisteredAgentRecord {
  id: string;
  name: string;
  role: string;
  location: string;
  tokenHash: string;
  tokenPrefix: string;
  createdAt: number;
  lastSeenAt: number;
  agentVersion?: string;
}

export interface PersistedNodeSnapshot {
  latest: TelemetrySample | null;
  processes: ProcessInfo[];
}

interface AgentRow {
  id: string;
  name: string;
  role: string;
  location: string;
  token_hash: string;
  token_prefix: string;
  created_at: number;
  last_seen_at: number;
  agent_version: string | null;
}

interface RuleRow {
  id: string;
  name: string;
  metric: string;
  operator: string;
  threshold: number;
  duration_sec: number;
  cooldown_sec: number;
  severity: string;
  enabled: number;
  created_at: number;
  description: string | null;
}

interface EventRow {
  id: string;
  node_id: string;
  node_name: string;
  rule_id: string;
  rule_name: string;
  metric: string;
  operator: string;
  threshold: number;
  value: number;
  severity: string;
  triggered_at: number;
  acknowledged: number;
  acknowledged_at: number | null;
  is_test: number;
  message: string;
}

interface TelemetryRow {
  ts: number;
  cpu: number;
  cpu_user: number;
  cpu_sys: number;
  cores_json: string;
  load_1m: number;
  load_5m: number;
  load_15m: number;
  mem_percent: number;
  mem_used: number;
  mem_cached: number;
  mem_buffers: number;
  mem_slab: number;
  swap_percent: number;
  disk_read_bps: number;
  disk_write_bps: number;
  disk_read_ops: number;
  disk_write_ops: number;
  disk_used_percent: number;
  net_rx_bps: number;
  net_tx_bps: number;
  net_rx_pps: number;
  net_tx_pps: number;
}

interface SnapshotRow {
  latest_json: string | null;
  processes_json: string;
}

function resolveWritableDbPath(preferredPath: string): string {
  const fileName = path.basename(preferredPath) || 'hdsoft-vector-360.db';
  const candidates = Array.from(
    new Set([
      path.resolve(preferredPath),
      path.join(process.cwd(), '.data', fileName),
      path.join(os.tmpdir(), 'hdsoft-vector-360', fileName),
    ]),
  );

  for (const candidate of candidates) {
    try {
      const dir = path.dirname(candidate);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      fs.accessSync(dir, fs.constants.W_OK);
      if (fs.existsSync(candidate)) {
        fs.accessSync(candidate, fs.constants.W_OK);
      }
      if (candidate !== path.resolve(preferredPath)) {
        console.warn(
          `[db] Path "${preferredPath}" is not writable; using fallback SQLite path "${candidate}".`,
        );
      }
      return candidate;
    } catch (err) {
      const code = err && typeof err === 'object' && 'code' in err ? String((err as { code?: unknown }).code) : 'ERR';
      console.warn(`[db] Cannot use SQLite path "${candidate}" (${code}); trying fallback.`);
    }
  }

  console.warn('[db] No writable filesystem path available; falling back to in-memory SQLite.');
  return ':memory:';
}

export class TelemetryDatabase {
  private db: DatabaseSync;
  readonly dbPath: string;
  private insertCounts = new Map<string, number>();

  private stmtListAgents: StatementSync;
  private stmtInsertAgent: StatementSync;
  private stmtUpdateAgentToken: StatementSync;
  private stmtUpdateAgentHeartbeat: StatementSync;
  private stmtDeleteAgent: StatementSync;

  private stmtListRules: StatementSync;
  private stmtInsertRule: StatementSync;
  private stmtUpdateRule: StatementSync;
  private stmtDeleteRule: StatementSync;

  private stmtListEvents: StatementSync;
  private stmtInsertEvent: StatementSync;
  private stmtAckEvent: StatementSync;
  private stmtAckAllEvents: StatementSync;
  private stmtClearEvents: StatementSync;
  private stmtPruneEvents: StatementSync;

  private stmtInsertSample: StatementSync;
  private stmtListSamples: StatementSync;
  private stmtPruneSamples: StatementSync;
  private stmtDeleteNodeSamples: StatementSync;

  private stmtUpsertSnapshot: StatementSync;
  private stmtGetSnapshot: StatementSync;
  private stmtDeleteSnapshot: StatementSync;

  private stmtGetSetting: StatementSync;
  private stmtSetSetting: StatementSync;

  constructor(dbPath: string) {
    this.dbPath = resolveWritableDbPath(dbPath);
    this.db = new DatabaseSync(this.dbPath, { timeout: 5000 });
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA foreign_keys = ON;

      CREATE TABLE IF NOT EXISTS agents (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        role TEXT NOT NULL,
        location TEXT NOT NULL,
        token_hash TEXT NOT NULL,
        token_prefix TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        last_seen_at INTEGER NOT NULL DEFAULT 0,
        agent_version TEXT
      );

      CREATE TABLE IF NOT EXISTS alert_rules (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        metric TEXT NOT NULL,
        operator TEXT NOT NULL,
        threshold REAL NOT NULL,
        duration_sec INTEGER NOT NULL,
        cooldown_sec INTEGER NOT NULL,
        severity TEXT NOT NULL,
        enabled INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        description TEXT
      );

      CREATE TABLE IF NOT EXISTS alert_events (
        id TEXT PRIMARY KEY,
        node_id TEXT NOT NULL,
        node_name TEXT NOT NULL,
        rule_id TEXT NOT NULL,
        rule_name TEXT NOT NULL,
        metric TEXT NOT NULL,
        operator TEXT NOT NULL,
        threshold REAL NOT NULL,
        value REAL NOT NULL,
        severity TEXT NOT NULL,
        triggered_at INTEGER NOT NULL,
        acknowledged INTEGER NOT NULL DEFAULT 0,
        acknowledged_at INTEGER,
        is_test INTEGER NOT NULL DEFAULT 0,
        message TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_alert_events_triggered_at
        ON alert_events(triggered_at DESC);

      CREATE TABLE IF NOT EXISTS telemetry_samples (
        node_id TEXT NOT NULL,
        ts INTEGER NOT NULL,
        cpu REAL NOT NULL,
        cpu_user REAL NOT NULL,
        cpu_sys REAL NOT NULL,
        cores_json TEXT NOT NULL,
        load_1m REAL NOT NULL,
        load_5m REAL NOT NULL,
        load_15m REAL NOT NULL,
        mem_percent REAL NOT NULL,
        mem_used REAL NOT NULL,
        mem_cached REAL NOT NULL,
        mem_buffers REAL NOT NULL,
        mem_slab REAL NOT NULL,
        swap_percent REAL NOT NULL,
        disk_read_bps REAL NOT NULL,
        disk_write_bps REAL NOT NULL,
        disk_read_ops REAL NOT NULL,
        disk_write_ops REAL NOT NULL,
        disk_used_percent REAL NOT NULL,
        net_rx_bps REAL NOT NULL,
        net_tx_bps REAL NOT NULL,
        net_rx_pps REAL NOT NULL,
        net_tx_pps REAL NOT NULL,
        PRIMARY KEY (node_id, ts)
      );

      CREATE INDEX IF NOT EXISTS idx_telemetry_node_ts
        ON telemetry_samples(node_id, ts DESC);

      CREATE TABLE IF NOT EXISTS node_snapshots (
        node_id TEXT PRIMARY KEY,
        updated_at INTEGER NOT NULL,
        latest_json TEXT,
        processes_json TEXT NOT NULL DEFAULT '[]'
      );

      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `);

    this.stmtListAgents = this.db.prepare(
      'SELECT id, name, role, location, token_hash, token_prefix, created_at, last_seen_at, agent_version FROM agents ORDER BY created_at ASC',
    );
    this.stmtInsertAgent = this.db.prepare(
      'INSERT INTO agents (id, name, role, location, token_hash, token_prefix, created_at, last_seen_at, agent_version) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    this.stmtUpdateAgentToken = this.db.prepare(
      'UPDATE agents SET token_hash = ?, token_prefix = ? WHERE id = ?',
    );
    this.stmtUpdateAgentHeartbeat = this.db.prepare(
      'UPDATE agents SET last_seen_at = ?, agent_version = ? WHERE id = ?',
    );
    this.stmtDeleteAgent = this.db.prepare('DELETE FROM agents WHERE id = ?');

    this.stmtListRules = this.db.prepare(
      'SELECT id, name, metric, operator, threshold, duration_sec, cooldown_sec, severity, enabled, created_at, description FROM alert_rules ORDER BY created_at DESC',
    );
    this.stmtInsertRule = this.db.prepare(
      'INSERT INTO alert_rules (id, name, metric, operator, threshold, duration_sec, cooldown_sec, severity, enabled, created_at, description) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    this.stmtUpdateRule = this.db.prepare(
      'UPDATE alert_rules SET name = ?, metric = ?, operator = ?, threshold = ?, duration_sec = ?, cooldown_sec = ?, severity = ?, enabled = ?, description = ? WHERE id = ?',
    );
    this.stmtDeleteRule = this.db.prepare('DELETE FROM alert_rules WHERE id = ?');

    this.stmtListEvents = this.db.prepare(
      'SELECT id, node_id, node_name, rule_id, rule_name, metric, operator, threshold, value, severity, triggered_at, acknowledged, acknowledged_at, is_test, message FROM alert_events ORDER BY triggered_at DESC LIMIT ?',
    );
    this.stmtInsertEvent = this.db.prepare(
      'INSERT INTO alert_events (id, node_id, node_name, rule_id, rule_name, metric, operator, threshold, value, severity, triggered_at, acknowledged, acknowledged_at, is_test, message) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    this.stmtAckEvent = this.db.prepare(
      'UPDATE alert_events SET acknowledged = 1, acknowledged_at = ? WHERE id = ?',
    );
    this.stmtAckAllEvents = this.db.prepare(
      'UPDATE alert_events SET acknowledged = 1, acknowledged_at = ? WHERE acknowledged = 0',
    );
    this.stmtClearEvents = this.db.prepare('DELETE FROM alert_events');
    this.stmtPruneEvents = this.db.prepare(
      'DELETE FROM alert_events WHERE id NOT IN (SELECT id FROM alert_events ORDER BY triggered_at DESC LIMIT ?)',
    );

    this.stmtInsertSample = this.db.prepare(
      `INSERT OR REPLACE INTO telemetry_samples (
        node_id, ts, cpu, cpu_user, cpu_sys, cores_json,
        load_1m, load_5m, load_15m,
        mem_percent, mem_used, mem_cached, mem_buffers, mem_slab, swap_percent,
        disk_read_bps, disk_write_bps, disk_read_ops, disk_write_ops, disk_used_percent,
        net_rx_bps, net_tx_bps, net_rx_pps, net_tx_pps
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    this.stmtListSamples = this.db.prepare(
      `SELECT
        ts, cpu, cpu_user, cpu_sys, cores_json,
        load_1m, load_5m, load_15m,
        mem_percent, mem_used, mem_cached, mem_buffers, mem_slab, swap_percent,
        disk_read_bps, disk_write_bps, disk_read_ops, disk_write_ops, disk_used_percent,
        net_rx_bps, net_tx_bps, net_rx_pps, net_tx_pps
      FROM telemetry_samples
      WHERE node_id = ?
      ORDER BY ts DESC
      LIMIT ?`,
    );
    this.stmtPruneSamples = this.db.prepare(
      `DELETE FROM telemetry_samples
       WHERE node_id = ? AND ts NOT IN (
         SELECT ts FROM telemetry_samples WHERE node_id = ? ORDER BY ts DESC LIMIT ?
       )`,
    );
    this.stmtDeleteNodeSamples = this.db.prepare('DELETE FROM telemetry_samples WHERE node_id = ?');

    this.stmtUpsertSnapshot = this.db.prepare(
      `INSERT INTO node_snapshots (node_id, updated_at, latest_json, processes_json)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(node_id) DO UPDATE SET
         updated_at = excluded.updated_at,
         latest_json = excluded.latest_json,
         processes_json = excluded.processes_json`,
    );
    this.stmtGetSnapshot = this.db.prepare(
      'SELECT latest_json, processes_json FROM node_snapshots WHERE node_id = ?',
    );
    this.stmtDeleteSnapshot = this.db.prepare('DELETE FROM node_snapshots WHERE node_id = ?');

    this.stmtGetSetting = this.db.prepare('SELECT value FROM settings WHERE key = ?');
    this.stmtSetSetting = this.db.prepare(
      'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    );
  }

  listAgents(): RegisteredAgentRecord[] {
    const rows = this.stmtListAgents.all() as unknown as AgentRow[];
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      role: r.role,
      location: r.location,
      tokenHash: r.token_hash,
      tokenPrefix: r.token_prefix,
      createdAt: r.created_at,
      lastSeenAt: r.last_seen_at,
      agentVersion: r.agent_version ?? undefined,
    }));
  }

  insertAgent(agent: RegisteredAgentRecord): void {
    this.stmtInsertAgent.run(
      agent.id,
      agent.name,
      agent.role,
      agent.location,
      agent.tokenHash,
      agent.tokenPrefix,
      agent.createdAt,
      agent.lastSeenAt,
      agent.agentVersion ?? null,
    );
  }

  updateAgentToken(id: string, tokenHash: string, tokenPrefix: string): void {
    this.stmtUpdateAgentToken.run(tokenHash, tokenPrefix, id);
  }

  updateAgentHeartbeat(id: string, lastSeenAt: number, agentVersion?: string): void {
    this.stmtUpdateAgentHeartbeat.run(lastSeenAt, agentVersion ?? null, id);
  }

  deleteAgent(id: string): void {
    this.db.exec('BEGIN');
    try {
      this.stmtDeleteAgent.run(id);
      this.stmtDeleteNodeSamples.run(id);
      this.stmtDeleteSnapshot.run(id);
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  listRules(): AlertRule[] {
    const rows = this.stmtListRules.all() as unknown as RuleRow[];
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      metric: r.metric as AlertMetricKey,
      operator: r.operator as AlertOperator,
      threshold: r.threshold,
      durationSec: r.duration_sec,
      cooldownSec: r.cooldown_sec,
      severity: r.severity as AlertSeverity,
      enabled: Boolean(r.enabled),
      createdAt: r.created_at,
      description: r.description ?? undefined,
    }));
  }

  insertRule(rule: AlertRule): void {
    this.stmtInsertRule.run(
      rule.id,
      rule.name,
      rule.metric,
      rule.operator,
      rule.threshold,
      rule.durationSec,
      rule.cooldownSec,
      rule.severity,
      rule.enabled ? 1 : 0,
      rule.createdAt,
      rule.description ?? null,
    );
  }

  updateRule(rule: AlertRule): void {
    this.stmtUpdateRule.run(
      rule.name,
      rule.metric,
      rule.operator,
      rule.threshold,
      rule.durationSec,
      rule.cooldownSec,
      rule.severity,
      rule.enabled ? 1 : 0,
      rule.description ?? null,
      rule.id,
    );
  }

  deleteRule(id: string): void {
    this.stmtDeleteRule.run(id);
  }

  listEvents(limit: number): AlertEvent[] {
    const rows = this.stmtListEvents.all(limit) as unknown as EventRow[];
    return rows.map((r) => ({
      id: r.id,
      nodeId: r.node_id,
      nodeName: r.node_name,
      ruleId: r.rule_id,
      ruleName: r.rule_name,
      metric: r.metric as AlertMetricKey,
      operator: r.operator as AlertOperator,
      threshold: r.threshold,
      value: r.value,
      severity: r.severity as AlertSeverity,
      triggeredAt: r.triggered_at,
      acknowledged: Boolean(r.acknowledged),
      acknowledgedAt: r.acknowledged_at ?? undefined,
      isTest: Boolean(r.is_test),
      message: r.message,
    }));
  }

  insertEvent(evt: AlertEvent, maxEvents: number): void {
    this.stmtInsertEvent.run(
      evt.id,
      evt.nodeId,
      evt.nodeName,
      evt.ruleId,
      evt.ruleName,
      evt.metric,
      evt.operator,
      evt.threshold,
      evt.value,
      evt.severity,
      evt.triggeredAt,
      evt.acknowledged ? 1 : 0,
      evt.acknowledgedAt ?? null,
      evt.isTest ? 1 : 0,
      evt.message,
    );
    this.stmtPruneEvents.run(maxEvents);
  }

  ackEvent(id: string, acknowledgedAt: number): void {
    this.stmtAckEvent.run(acknowledgedAt, id);
  }

  ackAllEvents(acknowledgedAt: number): void {
    this.stmtAckAllEvents.run(acknowledgedAt);
  }

  clearEvents(): void {
    this.stmtClearEvents.run();
  }

  insertTelemetrySample(nodeId: string, p: CompactHistoryPoint, maxSamples: number): void {
    this.stmtInsertSample.run(
      nodeId,
      p.t,
      p.cpu,
      p.cpuUser,
      p.cpuSys,
      JSON.stringify(p.cores),
      p.load1m,
      p.load5m,
      p.load15m,
      p.memPercent,
      p.memUsed,
      p.memCached,
      p.memBuffers,
      p.memSlab,
      p.swapPercent,
      p.diskReadBps,
      p.diskWriteBps,
      p.diskReadOps,
      p.diskWriteOps,
      p.diskUsedPercent,
      p.netRxBps,
      p.netTxBps,
      p.netRxPps,
      p.netTxPps,
    );

    const nextCount = (this.insertCounts.get(nodeId) ?? 0) + 1;
    this.insertCounts.set(nodeId, nextCount);
    if (nextCount % 60 === 0) {
      this.stmtPruneSamples.run(nodeId, nodeId, maxSamples);
    }
  }

  loadTelemetryHistory(nodeId: string, limit: number): CompactHistoryPoint[] {
    const rows = this.stmtListSamples.all(nodeId, limit) as unknown as TelemetryRow[];
    const points: CompactHistoryPoint[] = [];
    for (let i = rows.length - 1; i >= 0; i--) {
      const r = rows[i];
      let cores: number[] = [];
      try {
        const parsed = JSON.parse(r.cores_json);
        if (Array.isArray(parsed)) cores = parsed;
      } catch {
        cores = [];
      }
      points.push({
        t: r.ts,
        cpu: r.cpu,
        cpuUser: r.cpu_user,
        cpuSys: r.cpu_sys,
        cores,
        load1m: r.load_1m,
        load5m: r.load_5m,
        load15m: r.load_15m,
        memPercent: r.mem_percent,
        memUsed: r.mem_used,
        memCached: r.mem_cached,
        memBuffers: r.mem_buffers,
        memSlab: r.mem_slab,
        swapPercent: r.swap_percent,
        diskReadBps: r.disk_read_bps,
        diskWriteBps: r.disk_write_bps,
        diskReadOps: r.disk_read_ops,
        diskWriteOps: r.disk_write_ops,
        diskUsedPercent: r.disk_used_percent,
        netRxBps: r.net_rx_bps,
        netTxBps: r.net_tx_bps,
        netRxPps: r.net_rx_pps,
        netTxPps: r.net_tx_pps,
      });
    }
    return points;
  }

  saveNodeSnapshot(nodeId: string, latest: TelemetrySample | null, processes: ProcessInfo[]): void {
    this.stmtUpsertSnapshot.run(
      nodeId,
      Date.now(),
      latest ? JSON.stringify(latest) : null,
      JSON.stringify(processes),
    );
  }

  loadNodeSnapshot(nodeId: string): PersistedNodeSnapshot {
    const row = this.stmtGetSnapshot.get(nodeId) as SnapshotRow | undefined;
    if (!row) return { latest: null, processes: [] };
    let latest: TelemetrySample | null = null;
    let processes: ProcessInfo[] = [];
    try {
      if (row.latest_json) latest = JSON.parse(row.latest_json) as TelemetrySample;
    } catch {
      latest = null;
    }
    try {
      const parsed = JSON.parse(row.processes_json);
      if (Array.isArray(parsed)) processes = parsed as ProcessInfo[];
    } catch {
      processes = [];
    }
    return { latest, processes };
  }

  clearNodeData(nodeId: string): void {
    this.db.exec('BEGIN');
    try {
      this.stmtDeleteNodeSamples.run(nodeId);
      this.stmtDeleteSnapshot.run(nodeId);
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  getSetting(key: string): string | null {
    const row = this.stmtGetSetting.get(key) as { value: string } | undefined;
    return row ? row.value : null;
  }

  setSetting(key: string, value: string): void {
    this.stmtSetSetting.run(key, value);
  }

  close(): void {
    try {
      this.db.close();
    } catch {
      // Ignore if already closed
    }
  }
}
