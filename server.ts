import express from 'express';
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type {
  AlertEvent,
  AlertMetricKey,
  AlertOperator,
  AlertRule,
  AlertSeverity,
  CompactHistoryPoint,
  CpuCoreSample,
  DiskSnapshot,
  FilesystemInfo,
  HardwareSpecs,
  HostInfo,
  ManagedNodeSummary,
  MemoryModuleInfo,
  MemorySnapshot,
  NetworkInterfaceStats,
  NetworkSnapshot,
  NodeStatus,
  ProcessInfo,
  TelemetrySample,
} from './shared/telemetry.ts';
import { buildAgentScriptSource } from './shared/agentScript.ts';
import { TelemetryDatabase, type RegisteredAgentRecord } from './server/db.ts';

const execFileAsync = promisify(execFile);

const PORT = Number(process.env.PORT || 3000);
const isProduction =
  process.env.NODE_ENV === 'production' ||
  Boolean(
    process.env.RAILWAY_ENVIRONMENT_NAME ||
      process.env.RAILWAY_PROJECT_ID ||
      process.env.FLY_APP_NAME,
  );
const MAX_HISTORY_SAMPLES = 3600;
const MAX_ALERT_EVENTS = 250;
const SAMPLE_INTERVAL_MS = 1000;
const LOCAL_NODE_ID = 'local';
const NODE_STALE_MS = 12_000;
const NODE_OFFLINE_MS = 30_000;
function resolveDefaultStoreDir(): string {
  if (process.env.DATA_DIR) return path.resolve(process.env.DATA_DIR);
  if (process.env.RAILWAY_VOLUME_MOUNT_PATH) return path.resolve(process.env.RAILWAY_VOLUME_MOUNT_PATH);
  try {
    if (fs.existsSync('/data')) {
      fs.accessSync('/data', fs.constants.W_OK);
      return '/data';
    }
  } catch {
    // /data is not writable; fall back to local .data directory
  }
  return path.join(process.cwd(), '.data');
}

const STORE_DIR = resolveDefaultStoreDir();
const DB_PATH = process.env.SQLITE_DB_PATH
  ? path.resolve(process.env.SQLITE_DB_PATH)
  : path.join(STORE_DIR, 'hdsoft-vector-360.db');

interface PersistedStore {
  rules: AlertRule[];
  events: AlertEvent[];
  agents: RegisteredAgentRecord[];
}

interface NodeRuntimeState {
  history: CompactHistoryPoint[];
  latest: TelemetrySample | null;
  processes: ProcessInfo[];
  lastSeenAt: number;
  agentVersion?: string;
}

interface RawCpuTimes {
  user: number;
  nice: number;
  system: number;
  idle: number;
  iowait: number;
  irq: number;
  softirq: number;
  steal: number;
}

interface RawNetCounter {
  rxBytes: number;
  rxPackets: number;
  rxErrors: number;
  rxDrops: number;
  txBytes: number;
  txPackets: number;
  txErrors: number;
  txDrops: number;
}

interface RawIoCounter {
  readBytes: number;
  writeBytes: number;
  readOps: number;
  writeOps: number;
  scope: 'host' | 'process';
}

interface RuleEvalState {
  breachSince: number | null;
  lastTriggeredAt: number;
}

const VALID_METRICS = new Set<AlertMetricKey>([
  'cpuPercent',
  'memoryPercent',
  'swapPercent',
  'diskUsedPercent',
  'diskReadBps',
  'diskWriteBps',
  'netRxBps',
  'netTxBps',
  'load1m',
]);

const VALID_OPERATORS = new Set<AlertOperator>(['>', '>=', '<', '<=']);
const VALID_SEVERITIES = new Set<AlertSeverity>(['warning', 'critical']);

const serverStartedAt = Date.now();
const sseClients = new Set<express.Response>();
const nodeStates = new Map<string, NodeRuntimeState>();
const ruleEvalStates = new Map<string, RuleEvalState>();

let prevCpuTotal: RawCpuTimes | null = null;
let prevCpuCores: Map<number, RawCpuTimes> = new Map();
let prevCpuMeta = { contextSwitches: 0, interrupts: 0 };
let prevNetCounters: Map<string, RawNetCounter> = new Map();
let prevIoCounter: RawIoCounter | null = null;
let prevSampleTs = 0;

let cachedFilesystems: FilesystemInfo[] = [];
let lastFsPollTs = 0;
let cachedProcesses: ProcessInfo[] = [];
let lastProcPollTs = 0;
let cachedStaticHardware: HardwareSpecs | null = null;
let lastHwPollTs = 0;

function ensureNodeState(nodeId: string): NodeRuntimeState {
  let state = nodeStates.get(nodeId);
  if (!state) {
    state = { history: [], latest: null, processes: [], lastSeenAt: 0 };
    nodeStates.set(nodeId, state);
  }
  return state;
}

function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function verifyTokenSafe(providedToken: string, storedHashHex: string): boolean {
  try {
    const providedBuf = Buffer.from(hashToken(providedToken), 'hex');
    const storedBuf = Buffer.from(storedHashHex, 'hex');
    if (providedBuf.length !== storedBuf.length) return false;
    return crypto.timingSafeEqual(providedBuf, storedBuf);
  } catch {
    return false;
  }
}

function generateAgentToken(): { token: string; tokenHash: string; tokenPrefix: string } {
  const token = `vkt_${crypto.randomBytes(24).toString('hex')}`;
  return {
    token,
    tokenHash: hashToken(token),
    tokenPrefix: `${token.slice(0, 10)}…`,
  };
}

function clampNum(val: unknown, min: number, max: number, fallback = 0): number {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function safeStr(val: unknown, maxLen: number, fallback = ''): string {
  if (typeof val !== 'string') return fallback;
  return val.trim().slice(0, maxLen);
}

const telemetryDb = new TelemetryDatabase(DB_PATH);
const store: PersistedStore = {
  rules: telemetryDb.listRules(),
  events: telemetryDb.listEvents(MAX_ALERT_EVENTS),
  agents: telemetryDb.listAgents(),
};

let localMonitorEnabled =
  process.env.MONITOR_LOCAL_HOST === 'true' ||
  telemetryDb.getSetting('local_monitor_enabled') === 'true';

function hydrateNodeStatesFromDb(): void {
  const nodeIds = localMonitorEnabled
    ? [LOCAL_NODE_ID, ...store.agents.map((a) => a.id)]
    : store.agents.map((a) => a.id);
  for (const nodeId of nodeIds) {
    const rt = ensureNodeState(nodeId);
    rt.history = telemetryDb.loadTelemetryHistory(nodeId, MAX_HISTORY_SAMPLES);
    const snap = telemetryDb.loadNodeSnapshot(nodeId);
    rt.latest = snap.latest;
    rt.processes = snap.processes;
    if (nodeId === LOCAL_NODE_ID) {
      rt.lastSeenAt = snap.latest?.timestamp ?? 0;
    } else {
      const agent = store.agents.find((a) => a.id === nodeId);
      rt.lastSeenAt = agent?.lastSeenAt || snap.latest?.timestamp || 0;
      rt.agentVersion = agent?.agentVersion;
    }
  }
}

hydrateNodeStatesFromDb();

function safeReadText(filePath: string): string | null {
  try {
    return fs.readFileSync(filePath, 'utf8').trim();
  } catch {
    return null;
  }
}

async function readDmiMemoryModules(): Promise<MemoryModuleInfo[]> {
  try {
    const { stdout } = await execFileAsync('dmidecode', ['-t', 'memory'], { timeout: 1500 });
    const blocks = stdout.split('Memory Device').slice(1);
    const modules: MemoryModuleInfo[] = [];
    for (const block of blocks) {
      const getField = (key: string) => {
        const m = new RegExp(`^\\s*${key}:\\s*(.+)$`, 'mi').exec(block);
        return m ? m[1].trim() : '';
      };
      const size = getField('Size');
      if (!size || size.toLowerCase().includes('no module')) continue;
      modules.push({
        slot: getField('Locator') || `DIMM ${modules.length + 1}`,
        sizeLabel: size,
        type: getField('Type') || 'DRAM',
        speed: getField('Configured Memory Speed') || getField('Speed') || 'Unknown',
        manufacturer: getField('Manufacturer') || 'Unknown',
        partNumber: getField('Part Number') || 'Unknown',
        formFactor: getField('Form Factor') || 'DIMM',
      });
    }
    return modules;
  } catch {
    return [];
  }
}

function getIpAddresses(): string[] {
  const ifaces = os.networkInterfaces();
  const ips: string[] = [];
  for (const [name, list] of Object.entries(ifaces)) {
    if (!list || name === 'lo') continue;
    for (const addr of list) {
      if (addr.internal) continue;
      if (addr.family === 'IPv4' || addr.family === 'IPv6') {
        ips.push(addr.address);
      }
    }
  }
  return ips.slice(0, 6);
}

async function readHardwareSpecs(): Promise<HardwareSpecs> {
  const osCpus = os.cpus();
  const cpuInfoText = safeReadText('/proc/cpuinfo') || '';
  const kv = new Map<string, string>();
  for (const line of cpuInfoText.split('\n')) {
    const idx = line.indexOf(':');
    if (idx === -1) continue;
    const key = line.slice(0, idx).trim().toLowerCase();
    const value = line.slice(idx + 1).trim();
    if (!kv.has(key) && value) {
      kv.set(key, value);
    }
  }

  let lscpuMap = new Map<string, string>();
  try {
    const { stdout } = await execFileAsync('lscpu', [], { timeout: 1500 });
    for (const line of stdout.split('\n')) {
      const idx = line.indexOf(':');
      if (idx === -1) continue;
      lscpuMap.set(line.slice(0, idx).trim().toLowerCase(), line.slice(idx + 1).trim());
    }
  } catch {
    // lscpu optional
  }

  const vendorId = kv.get('vendor_id') || lscpuMap.get('vendor id') || 'Unknown';
  const rawModel = kv.get('model name') || osCpus[0]?.model?.trim() || 'unknown';
  const family = kv.get('cpu family') || lscpuMap.get('cpu family') || '—';
  const modelNum = kv.get('model') || lscpuMap.get('model') || '—';
  const stepping = kv.get('stepping') || lscpuMap.get('stepping') || '—';
  const cacheSize = kv.get('cache size') || lscpuMap.get('l3 cache') || '—';
  const bogomips = Number(kv.get('bogomips') || lscpuMap.get('bogomips') || 0);
  const cpuClockMhz = Number(kv.get('cpu mhz') || osCpus[0]?.speed || 0);
  const cpuSockets = Number(lscpuMap.get('socket(s)') || 1) || 1;
  const cpuCoresPerSocket = Number(lscpuMap.get('core(s) per socket') || kv.get('cpu cores') || osCpus.length || 1) || 1;
  const cpuThreadsPerCore = Number(lscpuMap.get('thread(s) per core') || 1) || 1;
  const cpuVirtualization = lscpuMap.get('virtualization') || 'Not reported';
  const cpuAddressSizes = kv.get('address sizes') || lscpuMap.get('address sizes') || '—';
  const allFlags = (kv.get('flags') || lscpuMap.get('flags') || '').split(/\s+/).filter(Boolean);
  const notableSet = new Set([
    'avx512f', 'avx2', 'avx', 'aes', 'vaes', 'sha_ni', 'sse4_2', 'sse4_1', 'fma', 'f16c', 'rdrand', 'rdseed', 'svm', 'vmx', 'bmi2', 'x2apic',
  ]);
  const cpuFlags = allFlags.filter((f) => notableSet.has(f));

  // Readable CPU name fallback when hypervisor masks model string as "unknown"
  let friendlyVendor = vendorId;
  if (vendorId === 'AuthenticAMD') friendlyVendor = 'AMD';
  else if (vendorId === 'GenuineIntel') friendlyVendor = 'Intel';
  const isMasked = !rawModel || rawModel.toLowerCase() === 'unknown';
  const cpuModel = isMasked
    ? `${friendlyVendor} Processor (Family ${family}, Model ${modelNum})`
    : rawModel;

  // DMI hardware info (present on bare metal / full VMs, restricted in sandboxed containers)
  const systemVendor = safeReadText('/sys/class/dmi/id/sys_vendor') || (isMasked ? 'Virtual / Cloud Host' : 'Not exposed');
  const systemModel = safeReadText('/sys/class/dmi/id/product_name') || `${os.platform()} ${os.arch()}`;
  const boardVendor = safeReadText('/sys/class/dmi/id/board_vendor') || 'Not exposed';
  const boardName = safeReadText('/sys/class/dmi/id/board_name') || 'Not exposed';
  const biosVendor = safeReadText('/sys/class/dmi/id/bios_vendor') || 'Not exposed';
  const biosVersion = safeReadText('/sys/class/dmi/id/bios_version') || 'Not exposed';

  let osPrettyName = `${os.type()} ${os.release()}`;
  const osReleaseText = safeReadText('/etc/os-release');
  if (osReleaseText) {
    const m = /^PRETTY_NAME="?([^"\n]+)"?/m.exec(osReleaseText);
    if (m) osPrettyName = m[1];
  }

  const memoryModules = await readDmiMemoryModules();
  const memorySource: 'dmi' | 'virtualized' = memoryModules.length > 0 ? 'dmi' : 'virtualized';
  const memoryTypeLabel = memoryModules.length > 0
    ? `${memoryModules.length}× ${memoryModules[0].type} (${memoryModules[0].formFactor})`
    : 'Virtual / Host-managed RAM';
  const memorySpeedLabel = memoryModules.length > 0 ? memoryModules[0].speed : 'DMI restricted in container';

  return {
    cpuVendor: friendlyVendor,
    cpuModel,
    cpuRawModel: rawModel,
    cpuFamily: family,
    cpuModelNumber: modelNum,
    cpuStepping: stepping,
    cpuCacheSize: cacheSize,
    cpuClockMhz: Math.round(cpuClockMhz),
    cpuBogomips: Number(bogomips.toFixed(1)),
    cpuSockets,
    cpuCoresPerSocket,
    cpuThreadsPerCore,
    cpuVirtualization,
    cpuAddressSizes,
    cpuFlags,
    memoryTypeLabel,
    memorySpeedLabel,
    memorySource,
    memoryModules,
    systemVendor,
    systemModel,
    boardVendor,
    boardName,
    biosVendor,
    biosVersion,
    osPrettyName,
    kernelVersion: os.release(),
    architecture: os.arch(),
    ipAddresses: getIpAddresses(),
  };
}

function parseCpuTimes(parts: string[]): RawCpuTimes {
  return {
    user: Number(parts[0] || 0),
    nice: Number(parts[1] || 0),
    system: Number(parts[2] || 0),
    idle: Number(parts[3] || 0),
    iowait: Number(parts[4] || 0),
    irq: Number(parts[5] || 0),
    softirq: Number(parts[6] || 0),
    steal: Number(parts[7] || 0),
  };
}

function computeCpuDelta(prev: RawCpuTimes | null, curr: RawCpuTimes) {
  if (!prev) {
    return { percent: 0, userPercent: 0, systemPercent: 0, iowaitPercent: 0, idlePercent: 100, irqPercent: 0 };
  }
  const dUser = Math.max(0, curr.user - prev.user);
  const dNice = Math.max(0, curr.nice - prev.nice);
  const dSys = Math.max(0, curr.system - prev.system);
  const dIdle = Math.max(0, curr.idle - prev.idle);
  const dIowait = Math.max(0, curr.iowait - prev.iowait);
  const dIrq = Math.max(0, curr.irq - prev.irq);
  const dSoftirq = Math.max(0, curr.softirq - prev.softirq);
  const dSteal = Math.max(0, curr.steal - prev.steal);

  const total = dUser + dNice + dSys + dIdle + dIowait + dIrq + dSoftirq + dSteal;
  if (total <= 0) {
    return { percent: 0, userPercent: 0, systemPercent: 0, iowaitPercent: 0, idlePercent: 100, irqPercent: 0 };
  }
  const busy = total - dIdle - dIowait;
  return {
    percent: Math.min(100, Math.max(0, (busy / total) * 100)),
    userPercent: Math.min(100, Math.max(0, ((dUser + dNice) / total) * 100)),
    systemPercent: Math.min(100, Math.max(0, (dSys / total) * 100)),
    iowaitPercent: Math.min(100, Math.max(0, (dIowait / total) * 100)),
    idlePercent: Math.min(100, Math.max(0, ((dIdle + dIowait) / total) * 100)),
    irqPercent: Math.min(100, Math.max(0, ((dIrq + dSoftirq + dSteal) / total) * 100)),
  };
}

function readCpuSnapshot(hw: HardwareSpecs) {
  const osCpus = os.cpus();
  const coreCount = osCpus.length || 1;
  // Read live clock speed from /proc/cpuinfo
  let speedMhz = hw.cpuClockMhz;
  const cpuInfoLive = safeReadText('/proc/cpuinfo');
  if (cpuInfoLive) {
    const m = /^cpu MHz\s*:\s*([\d.]+)/m.exec(cpuInfoLive);
    if (m) speedMhz = Math.round(Number(m[1]));
  }

  let load1m = 0;
  let load5m = 0;
  let load15m = 0;
  const loadText = safeReadText('/proc/loadavg');
  if (loadText) {
    const parts = loadText.trim().split(/\s+/);
    load1m = Number(parts[0] || 0);
    load5m = Number(parts[1] || 0);
    load15m = Number(parts[2] || 0);
  } else {
    [load1m, load5m, load15m] = os.loadavg();
  }

  const statText = safeReadText('/proc/stat');
  let aggregate = { percent: 0, userPercent: 0, systemPercent: 0, iowaitPercent: 0, idlePercent: 100, irqPercent: 0 };
  const cores: CpuCoreSample[] = [];
  let contextSwitches = 0;
  let interrupts = 0;
  let procsRunning = 1;
  let procsBlocked = 0;

  if (statText) {
    const lines = statText.split('\n');
    const nextCores = new Map<number, RawCpuTimes>();
    let rawCtx = 0;
    let rawIntr = 0;

    for (const line of lines) {
      if (line.startsWith('cpu ')) {
        const currTotal = parseCpuTimes(line.trim().split(/\s+/).slice(1));
        aggregate = computeCpuDelta(prevCpuTotal, currTotal);
        prevCpuTotal = currTotal;
      } else if (/^cpu\d+\s/.test(line)) {
        const tokens = line.trim().split(/\s+/);
        const coreId = Number(tokens[0].slice(3));
        const currCore = parseCpuTimes(tokens.slice(1));
        const delta = computeCpuDelta(prevCpuCores.get(coreId) ?? null, currCore);
        nextCores.set(coreId, currCore);
        cores.push({
          id: coreId,
          percent: Number(delta.percent.toFixed(1)),
          userPercent: Number(delta.userPercent.toFixed(1)),
          systemPercent: Number(delta.systemPercent.toFixed(1)),
        });
      } else if (line.startsWith('ctxt ')) {
        rawCtx = Number(line.trim().split(/\s+/)[1] || 0);
      } else if (line.startsWith('intr ')) {
        rawIntr = Number(line.trim().split(/\s+/)[1] || 0);
      } else if (line.startsWith('procs_running ')) {
        procsRunning = Number(line.trim().split(/\s+/)[1] || 1);
      } else if (line.startsWith('procs_blocked ')) {
        procsBlocked = Number(line.trim().split(/\s+/)[1] || 0);
      }
    }

    if (prevCpuMeta.contextSwitches > 0) contextSwitches = Math.max(0, rawCtx - prevCpuMeta.contextSwitches);
    if (prevCpuMeta.interrupts > 0) interrupts = Math.max(0, rawIntr - prevCpuMeta.interrupts);
    prevCpuMeta = { contextSwitches: rawCtx, interrupts: rawIntr };
    prevCpuCores = nextCores;
  }

  cores.sort((a, b) => a.id - b.id);

  return {
    percent: Number(aggregate.percent.toFixed(1)),
    userPercent: Number(aggregate.userPercent.toFixed(1)),
    systemPercent: Number(aggregate.systemPercent.toFixed(1)),
    iowaitPercent: Number(aggregate.iowaitPercent.toFixed(1)),
    idlePercent: Number(aggregate.idlePercent.toFixed(1)),
    irqPercent: Number(aggregate.irqPercent.toFixed(1)),
    cores,
    load1m: Number(load1m.toFixed(2)),
    load5m: Number(load5m.toFixed(2)),
    load15m: Number(load15m.toFixed(2)),
    model: hw.cpuModel,
    coreCount,
    speedMhz,
    contextSwitches,
    interrupts,
    procsRunning,
    procsBlocked,
  };
}

function readMemorySnapshot(): MemorySnapshot {
  const memText = safeReadText('/proc/meminfo');
  if (memText) {
    const map = new Map<string, number>();
    for (const line of memText.split('\n')) {
      const m = /^([^:]+):\s+(\d+)/.exec(line);
      if (m) map.set(m[1].trim(), Number(m[2]) * 1024);
    }
    const totalBytes = map.get('MemTotal') ?? os.totalmem();
    const freeBytes = map.get('MemFree') ?? os.freemem();
    const buffersBytes = map.get('Buffers') ?? 0;
    const cachedBytes = map.get('Cached') ?? 0;
    const slabBytes = map.get('Slab') ?? 0;
    const activeBytes = map.get('Active') ?? 0;
    const inactiveBytes = map.get('Inactive') ?? 0;
    const activeAnonBytes = map.get('Active(anon)') ?? 0;
    const activeFileBytes = map.get('Active(file)') ?? 0;
    const dirtyBytes = map.get('Dirty') ?? 0;
    const swapCachedBytes = map.get('SwapCached') ?? 0;
    const availableBytes = map.get('MemAvailable') ?? (freeBytes + buffersBytes + cachedBytes);
    const usedBytes = Math.max(0, totalBytes - availableBytes);
    const usedPercent = totalBytes > 0 ? Math.min(100, (usedBytes / totalBytes) * 100) : 0;

    const swapTotalBytes = map.get('SwapTotal') ?? 0;
    const swapFreeBytes = map.get('SwapFree') ?? 0;
    const swapUsedBytes = Math.max(0, swapTotalBytes - swapFreeBytes);
    const swapPercent = swapTotalBytes > 0 ? Math.min(100, (swapUsedBytes / swapTotalBytes) * 100) : 0;

    return {
      totalBytes,
      usedBytes,
      availableBytes,
      freeBytes,
      buffersBytes,
      cachedBytes,
      slabBytes,
      activeBytes,
      inactiveBytes,
      activeAnonBytes,
      activeFileBytes,
      dirtyBytes,
      swapCachedBytes,
      usedPercent: Number(usedPercent.toFixed(1)),
      swapTotalBytes,
      swapUsedBytes,
      swapFreeBytes,
      swapPercent: Number(swapPercent.toFixed(1)),
    };
  }

  const totalBytes = os.totalmem();
  const freeBytes = os.freemem();
  const usedBytes = Math.max(0, totalBytes - freeBytes);
  return {
    totalBytes,
    usedBytes,
    availableBytes: freeBytes,
    freeBytes,
    buffersBytes: 0,
    cachedBytes: 0,
    slabBytes: 0,
    activeBytes: usedBytes,
    inactiveBytes: 0,
    activeAnonBytes: 0,
    activeFileBytes: 0,
    dirtyBytes: 0,
    swapCachedBytes: 0,
    usedPercent: Number(((usedBytes / Math.max(1, totalBytes)) * 100).toFixed(1)),
    swapTotalBytes: 0,
    swapUsedBytes: 0,
    swapFreeBytes: 0,
    swapPercent: 0,
  };
}

function readRawIoCounter(): RawIoCounter {
  const diskstats = safeReadText('/proc/diskstats');
  if (diskstats) {
    let wholeReadSectors = 0;
    let wholeWriteSectors = 0;
    let wholeReadOps = 0;
    let wholeWriteOps = 0;
    let hasWholeDisk = false;
    let partReadSectors = 0;
    let partWriteSectors = 0;
    let partReadOps = 0;
    let partWriteOps = 0;

    for (const line of diskstats.split('\n')) {
      const parts = line.trim().split(/\s+/);
      if (parts.length < 14) continue;
      const dev = parts[2];
      if (/^(loop|ram|fd|dm-|zram)/.test(dev)) continue;
      const ro = Number(parts[3] || 0);
      const rs = Number(parts[5] || 0);
      const wo = Number(parts[7] || 0);
      const ws = Number(parts[9] || 0);
      const isPartition =
        /^(sd[a-z]+|vd[a-z]+|hd[a-z]+|xvd[a-z]+)\d+$/.test(dev) ||
        /^(nvme\d+n\d+|mmcblk\d+)p\d+$/.test(dev);
      if (isPartition) {
        partReadOps += ro;
        partReadSectors += rs;
        partWriteOps += wo;
        partWriteSectors += ws;
      } else {
        hasWholeDisk = true;
        wholeReadOps += ro;
        wholeReadSectors += rs;
        wholeWriteOps += wo;
        wholeWriteSectors += ws;
      }
    }
    const readOps = hasWholeDisk ? wholeReadOps : partReadOps;
    const readSectors = hasWholeDisk ? wholeReadSectors : partReadSectors;
    const writeOps = hasWholeDisk ? wholeWriteOps : partWriteOps;
    const writeSectors = hasWholeDisk ? wholeWriteSectors : partWriteSectors;
    return { readBytes: readSectors * 512, writeBytes: writeSectors * 512, readOps, writeOps, scope: 'host' };
  }

  let readBytes = 0;
  let writeBytes = 0;
  let readOps = 0;
  let writeOps = 0;
  try {
    const entries = fs.readdirSync('/proc');
    for (const entry of entries) {
      if (!/^\d+$/.test(entry)) continue;
      const ioText = safeReadText(`/proc/${entry}/io`);
      if (!ioText) continue;
      for (const line of ioText.split('\n')) {
        const [key, valStr] = line.split(':');
        const val = Number((valStr || '').trim());
        if (Number.isNaN(val)) continue;
        if (key === 'rchar') readBytes += val;
        else if (key === 'wchar') writeBytes += val;
        else if (key === 'syscr') readOps += val;
        else if (key === 'syscw') writeOps += val;
      }
    }
  } catch {
    // Restricted /proc
  }
  return { readBytes, writeBytes, readOps, writeOps, scope: 'process' };
}

async function pollFilesystems(): Promise<FilesystemInfo[]> {
  try {
    const { stdout } = await execFileAsync('df', ['-kP'], { timeout: 2000 });
    const lines = stdout.trim().split('\n').slice(1);
    const results: FilesystemInfo[] = [];
    for (const line of lines) {
      const parts = line.trim().split(/\s+/);
      if (parts.length < 6) continue;
      const filesystem = parts[0];
      const totalBytes = Number(parts[1] || 0) * 1024;
      const usedBytes = Number(parts[2] || 0) * 1024;
      const availableBytes = Number(parts[3] || 0) * 1024;
      const mountpoint = parts.slice(5).join(' ');
      if (totalBytes <= 0) continue;
      const rawPct = (usedBytes / totalBytes) * 100;
      const usedPercent = Number(rawPct.toFixed(rawPct > 0 && rawPct < 1 ? 2 : 1));
      results.push({ filesystem, mountpoint, totalBytes, usedBytes, availableBytes, usedPercent });
    }
    if (results.length > 0) return results;
  } catch {
    // Fall back to statfsSync
  }

  try {
    const stats = fs.statfsSync('/');
    const totalBytes = stats.blocks * stats.bsize;
    const availableBytes = stats.bavail * stats.bsize;
    const usedBytes = Math.max(0, totalBytes - stats.bfree * stats.bsize);
    const rawPct = totalBytes > 0 ? (usedBytes / totalBytes) * 100 : 0;
    return [
      {
        filesystem: 'rootfs',
        mountpoint: '/',
        totalBytes,
        usedBytes,
        availableBytes,
        usedPercent: Number(rawPct.toFixed(rawPct > 0 && rawPct < 1 ? 2 : 1)),
      },
    ];
  } catch {
    return [];
  }
}

function readNetworkSnapshot(dtSec: number): NetworkSnapshot {
  const netText = safeReadText('/proc/net/dev');
  const interfaces: NetworkInterfaceStats[] = [];
  const nextCounters = new Map<string, RawNetCounter>();

  let aggRxBps = 0;
  let aggTxBps = 0;
  let aggRxBytes = 0;
  let aggTxBytes = 0;
  let aggRxPps = 0;
  let aggTxPps = 0;
  let errorsTotal = 0;
  let dropsTotal = 0;
  let primaryInterface = 'eth0';
  let maxNonLoopBytes = -1;

  if (netText) {
    const lines = netText.split('\n').slice(2);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const colonIdx = trimmed.indexOf(':');
      if (colonIdx === -1) continue;
      const name = trimmed.slice(0, colonIdx).trim();
      const parts = trimmed.slice(colonIdx + 1).trim().split(/\s+/);
      if (parts.length < 16) continue;

      const curr: RawNetCounter = {
        rxBytes: Number(parts[0] || 0),
        rxPackets: Number(parts[1] || 0),
        rxErrors: Number(parts[2] || 0),
        rxDrops: Number(parts[3] || 0),
        txBytes: Number(parts[8] || 0),
        txPackets: Number(parts[9] || 0),
        txErrors: Number(parts[10] || 0),
        txDrops: Number(parts[11] || 0),
      };
      nextCounters.set(name, curr);

      const prev = prevNetCounters.get(name);
      const isLoopback = name === 'lo';
      let rxBps = 0;
      let txBps = 0;
      let rxPps = 0;
      let txPps = 0;

      if (prev && dtSec > 0) {
        rxBps = Math.max(0, (curr.rxBytes - prev.rxBytes) / dtSec);
        txBps = Math.max(0, (curr.txBytes - prev.txBytes) / dtSec);
        rxPps = Math.max(0, (curr.rxPackets - prev.rxPackets) / dtSec);
        txPps = Math.max(0, (curr.txPackets - prev.txPackets) / dtSec);
      }

      interfaces.push({
        name,
        rxBytes: curr.rxBytes,
        txBytes: curr.txBytes,
        rxBps: Math.round(rxBps),
        txBps: Math.round(txBps),
        rxPackets: curr.rxPackets,
        txPackets: curr.txPackets,
        rxErrors: curr.rxErrors,
        txErrors: curr.txErrors,
        rxDrops: curr.rxDrops,
        txDrops: curr.txDrops,
        isLoopback,
      });

      if (!isLoopback) {
        aggRxBps += rxBps;
        aggTxBps += txBps;
        aggRxBytes += curr.rxBytes;
        aggTxBytes += curr.txBytes;
        aggRxPps += rxPps;
        aggTxPps += txPps;
        errorsTotal += curr.rxErrors + curr.txErrors;
        dropsTotal += curr.rxDrops + curr.txDrops;
        if (curr.rxBytes + curr.txBytes > maxNonLoopBytes) {
          maxNonLoopBytes = curr.rxBytes + curr.txBytes;
          primaryInterface = name;
        }
      }
    }
    prevNetCounters = nextCounters;
  }

  return {
    rxBps: Math.round(aggRxBps),
    txBps: Math.round(aggTxBps),
    totalRxBytes: aggRxBytes,
    totalTxBytes: aggTxBytes,
    packetsRxPerSec: Number(aggRxPps.toFixed(1)),
    packetsTxPerSec: Number(aggTxPps.toFixed(1)),
    errorsTotal,
    dropsTotal,
    interfaces,
    primaryInterface,
  };
}

async function pollProcesses(): Promise<ProcessInfo[]> {
  try {
    const { stdout } = await execFileAsync(
      'ps',
      ['-eo', 'pid,user,%cpu,%mem,rss,nlwp,stat,etime,args', '--sort=-%cpu'],
      { timeout: 2000, maxBuffer: 1024 * 1024 },
    );
    const lines = stdout.trim().split('\n').slice(1);
    const procs: ProcessInfo[] = [];
    for (const line of lines.slice(0, 60)) {
      const m = /^\s*(\d+)\s+(\S+)\s+([\d.]+)\s+([\d.]+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\S+)\s+(.+)$/.exec(line);
      if (!m) continue;
      procs.push({
        pid: Number(m[1]),
        user: m[2],
        cpuPercent: Number(m[3]),
        memPercent: Number(m[4]),
        rssBytes: Number(m[5]) * 1024,
        threads: Number(m[6]),
        state: m[7],
        elapsed: m[8],
        command: m[9].trim().slice(0, 120),
      });
    }
    return procs;
  } catch {
    return [];
  }
}

function getMetricValue(sample: TelemetrySample, key: AlertMetricKey): number {
  switch (key) {
    case 'cpuPercent': return sample.cpu.percent;
    case 'memoryPercent': return sample.memory.usedPercent;
    case 'swapPercent': return sample.memory.swapPercent;
    case 'diskUsedPercent': return sample.disk.primaryUsedPercent;
    case 'diskReadBps': return Number((sample.disk.readBps / 1024).toFixed(1));
    case 'diskWriteBps': return Number((sample.disk.writeBps / 1024).toFixed(1));
    case 'netRxBps': return Number((sample.network.rxBps / 1024).toFixed(1));
    case 'netTxBps': return Number((sample.network.txBps / 1024).toFixed(1));
    case 'load1m': return sample.cpu.load1m;
  }
}

function formatMetricUnit(key: AlertMetricKey, value: number): string {
  switch (key) {
    case 'cpuPercent':
    case 'memoryPercent':
    case 'swapPercent':
    case 'diskUsedPercent':
      return `${value.toFixed(1)}%`;
    case 'diskReadBps':
    case 'diskWriteBps':
    case 'netRxBps':
    case 'netTxBps':
      return value >= 1024 ? `${(value / 1024).toFixed(2)} MB/s` : `${value.toFixed(0)} KB/s`;
    case 'load1m':
      return value.toFixed(2);
  }
}

function evaluateOperator(value: number, op: AlertOperator, threshold: number): boolean {
  switch (op) {
    case '>': return value > threshold;
    case '>=': return value >= threshold;
    case '<': return value < threshold;
    case '<=': return value <= threshold;
  }
}

function evaluateAlerts(sample: TelemetrySample, nodeName: string): AlertEvent[] {
  const triggered: AlertEvent[] = [];
  const now = sample.timestamp;

  for (const rule of store.rules) {
    const stateKey = `${sample.nodeId}:${rule.id}`;
    if (!rule.enabled) {
      ruleEvalStates.delete(stateKey);
      continue;
    }

    const value = getMetricValue(sample, rule.metric);
    const breached = evaluateOperator(value, rule.operator, rule.threshold);
    let state = ruleEvalStates.get(stateKey);
    if (!state) {
      state = { breachSince: null, lastTriggeredAt: 0 };
      ruleEvalStates.set(stateKey, state);
    }

    if (!breached) {
      state.breachSince = null;
      continue;
    }

    if (state.breachSince === null) state.breachSince = now;
    if (now - state.breachSince >= rule.durationSec * 1000 && now - state.lastTriggeredAt >= rule.cooldownSec * 1000) {
      state.lastTriggeredAt = now;
      state.breachSince = null;

      const event: AlertEvent = {
        id: crypto.randomUUID(),
        nodeId: sample.nodeId,
        nodeName,
        ruleId: rule.id,
        ruleName: rule.name,
        metric: rule.metric,
        operator: rule.operator,
        threshold: rule.threshold,
        value: Number(value.toFixed(2)),
        severity: rule.severity,
        triggeredAt: now,
        acknowledged: false,
        message: `[${nodeName}] ${rule.name}: ${formatMetricUnit(rule.metric, value)} (${rule.operator} ${formatMetricUnit(rule.metric, rule.threshold)})`,
      };
      store.events.unshift(event);
      if (store.events.length > MAX_ALERT_EVENTS) store.events.length = MAX_ALERT_EVENTS;
      telemetryDb.insertEvent(event, MAX_ALERT_EVENTS);
      triggered.push(event);
    }
  }

  return triggered;
}

function toCompactPoint(sample: TelemetrySample): CompactHistoryPoint {
  return {
    t: sample.timestamp,
    cpu: sample.cpu.percent,
    cpuUser: sample.cpu.userPercent,
    cpuSys: sample.cpu.systemPercent,
    cores: sample.cpu.cores.map((c) => c.percent),
    load1m: sample.cpu.load1m,
    load5m: sample.cpu.load5m,
    load15m: sample.cpu.load15m,
    memPercent: sample.memory.usedPercent,
    memUsed: sample.memory.usedBytes,
    memCached: sample.memory.cachedBytes,
    memBuffers: sample.memory.buffersBytes,
    memSlab: sample.memory.slabBytes,
    swapPercent: sample.memory.swapPercent,
    diskReadBps: sample.disk.readBps,
    diskWriteBps: sample.disk.writeBps,
    diskReadOps: sample.disk.readOpsPerSec,
    diskWriteOps: sample.disk.writeOpsPerSec,
    diskUsedPercent: sample.disk.primaryUsedPercent,
    netRxBps: sample.network.rxBps,
    netTxBps: sample.network.txBps,
    netRxPps: sample.network.packetsRxPerSec,
    netTxPps: sample.network.packetsTxPerSec,
  };
}

function computeNodeStatus(kind: 'local' | 'agent', lastSeenAt: number): NodeStatus {
  if (kind === 'local') return 'online';
  if (lastSeenAt <= 0) return 'offline';
  const age = Date.now() - lastSeenAt;
  if (age <= NODE_STALE_MS) return 'online';
  if (age <= NODE_OFFLINE_MS) return 'stale';
  return 'offline';
}

function buildNodesSummary(): ManagedNodeSummary[] {
  const list: ManagedNodeSummary[] = [];

  if (localMonitorEnabled) {
    const localState = ensureNodeState(LOCAL_NODE_ID);
    const localSample = localState.latest;
    list.push({
      id: LOCAL_NODE_ID,
      name: `Host (${os.hostname()})`,
      role: 'Control server',
      location: 'Local host',
      kind: 'local',
      status: 'online',
      createdAt: serverStartedAt,
      lastSeenAt: localState.lastSeenAt || Date.now(),
      tokenPrefix: 'built-in',
      sampleCount: localState.history.length,
      cpuPercent: localSample?.cpu.percent ?? 0,
      memoryPercent: localSample?.memory.usedPercent ?? 0,
      diskUsedPercent: localSample?.disk.primaryUsedPercent ?? 0,
      netRxBps: localSample?.network.rxBps ?? 0,
      netTxBps: localSample?.network.txBps ?? 0,
      load1m: localSample?.cpu.load1m ?? 0,
      hostname: localSample?.host.hostname ?? os.hostname(),
      osPrettyName: localSample?.hardware.osPrettyName ?? `${os.type()} ${os.release()}`,
      cpuModel: localSample?.hardware.cpuModel ?? 'Detecting…',
      cpuVendor: localSample?.hardware.cpuVendor ?? '—',
      cpuCount: localSample?.cpu.coreCount ?? os.cpus().length,
      totalMemoryBytes: localSample?.memory.totalBytes ?? os.totalmem(),
      uptimeSeconds: localSample?.host.uptimeSeconds ?? Math.floor(os.uptime()),
      ipAddresses: localSample?.hardware.ipAddresses ?? [],
      agentVersion: 'local',
    });
  }

  for (const agent of store.agents) {
    const rt = nodeStates.get(agent.id);
    const s = rt?.latest ?? null;
    const seenAt = rt?.lastSeenAt || agent.lastSeenAt || 0;
    list.push({
      id: agent.id,
      name: agent.name,
      role: agent.role,
      location: agent.location,
      kind: 'agent',
      status: computeNodeStatus('agent', seenAt),
      createdAt: agent.createdAt,
      lastSeenAt: seenAt,
      tokenPrefix: agent.tokenPrefix,
      sampleCount: rt?.history.length ?? 0,
      cpuPercent: s?.cpu.percent ?? 0,
      memoryPercent: s?.memory.usedPercent ?? 0,
      diskUsedPercent: s?.disk.primaryUsedPercent ?? 0,
      netRxBps: s?.network.rxBps ?? 0,
      netTxBps: s?.network.txBps ?? 0,
      load1m: s?.cpu.load1m ?? 0,
      hostname: s?.host.hostname ?? agent.name,
      osPrettyName: s?.hardware.osPrettyName ?? 'Awaiting agent heartbeat',
      cpuModel: s?.hardware.cpuModel ?? 'Not reported yet',
      cpuVendor: s?.hardware.cpuVendor ?? '—',
      cpuCount: s?.cpu.coreCount ?? 0,
      totalMemoryBytes: s?.memory.totalBytes ?? 0,
      uptimeSeconds: s?.host.uptimeSeconds ?? 0,
      ipAddresses: s?.hardware.ipAddresses ?? [],
      agentVersion: rt?.agentVersion || agent.agentVersion,
    });
  }

  return list;
}

function broadcastSse(eventName: string, payload: unknown): void {
  const data = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(data);
    } catch {
      sseClients.delete(res);
    }
  }
}

async function collectLocalSample(): Promise<TelemetrySample> {
  const now = Date.now();
  const dtSec = prevSampleTs > 0 ? Math.max(0.2, (now - prevSampleTs) / 1000) : 1;
  prevSampleTs = now;

  if (now - lastHwPollTs > 30_000 || !cachedStaticHardware) {
    lastHwPollTs = now;
    cachedStaticHardware = await readHardwareSpecs();
  }
  if (now - lastFsPollTs > 15_000 || cachedFilesystems.length === 0) {
    lastFsPollTs = now;
    cachedFilesystems = await pollFilesystems();
  }
  if (now - lastProcPollTs > 3_000 || cachedProcesses.length === 0) {
    lastProcPollTs = now;
    cachedProcesses = await pollProcesses();
  }

  const hw = cachedStaticHardware;
  const cpu = readCpuSnapshot(hw);
  const memory = readMemorySnapshot();
  const network = readNetworkSnapshot(dtSec);

  const currIo = readRawIoCounter();
  let readBps = 0;
  let writeBps = 0;
  let readOpsPerSec = 0;
  let writeOpsPerSec = 0;
  if (prevIoCounter && dtSec > 0) {
    readBps = Math.max(0, (currIo.readBytes - prevIoCounter.readBytes) / dtSec);
    writeBps = Math.max(0, (currIo.writeBytes - prevIoCounter.writeBytes) / dtSec);
    readOpsPerSec = Math.max(0, (currIo.readOps - prevIoCounter.readOps) / dtSec);
    writeOpsPerSec = Math.max(0, (currIo.writeOps - prevIoCounter.writeOps) / dtSec);
  }
  prevIoCounter = currIo;

  const rootFs = cachedFilesystems.find((f) => f.mountpoint === '/') || cachedFilesystems[0];
  const disk: DiskSnapshot = {
    readBps: Math.round(readBps),
    writeBps: Math.round(writeBps),
    totalReadBytes: currIo.readBytes,
    totalWriteBytes: currIo.writeBytes,
    readOpsPerSec: Number(readOpsPerSec.toFixed(1)),
    writeOpsPerSec: Number(writeOpsPerSec.toFixed(1)),
    primaryUsedPercent: rootFs ? rootFs.usedPercent : 0,
    primaryTotalBytes: rootFs ? rootFs.totalBytes : 0,
    primaryUsedBytes: rootFs ? rootFs.usedBytes : 0,
    filesystems: cachedFilesystems,
    ioScope: currIo.scope,
  };

  const host: HostInfo = {
    hostname: os.hostname(),
    platform: `${os.type()} ${os.platform()}`,
    release: os.release(),
    arch: os.arch(),
    nodeVersion: process.version,
    uptimeSeconds: Math.floor(os.uptime()),
    cpuModel: hw.cpuModel,
    cpuCount: cpu.coreCount,
    totalMemoryBytes: memory.totalBytes,
  };

  return {
    nodeId: LOCAL_NODE_ID,
    timestamp: now,
    cpu,
    memory,
    disk,
    network,
    host,
    hardware: { ...hw, cpuClockMhz: cpu.speedMhz, ipAddresses: getIpAddresses() },
  };
}

function getHistoryForRange(nodeId: string, range: string): CompactHistoryPoint[] {
  const buf = ensureNodeState(nodeId).history;
  if (range === 'all') return buf;
  const now = Date.now();
  const msMap: Record<string, number> = {
    '1m': 60 * 1000,
    '5m': 5 * 60 * 1000,
    '15m': 15 * 60 * 1000,
    '1h': 60 * 60 * 1000,
  };
  const cutoff = now - (msMap[range] ?? msMap['5m']);
  return buf.filter((p) => p.t >= cutoff);
}

function csvEscape(value: string | number): string {
  const str = String(value);
  if (str.includes(',') || str.includes('"') || str.includes('\n')) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function validateAlertRuleInput(body: unknown): { ok: true; rule: Omit<AlertRule, 'id' | 'createdAt'> } | { ok: false; error: string } {
  if (!body || typeof body !== 'object') return { ok: false, error: 'Invalid alert rule payload.' };
  const input = body as Record<string, unknown>;
  const name = safeStr(input.name, 80);
  if (!name) return { ok: false, error: 'Rule name must be between 1 and 80 characters.' };
  const metric = input.metric as AlertMetricKey;
  if (!VALID_METRICS.has(metric)) return { ok: false, error: 'Unsupported metric key.' };
  const operator = input.operator as AlertOperator;
  if (!VALID_OPERATORS.has(operator)) return { ok: false, error: 'Unsupported comparison operator.' };
  const threshold = Number(input.threshold);
  if (!Number.isFinite(threshold) || threshold < 0) return { ok: false, error: 'Threshold must be a non-negative number.' };
  const durationSec = Math.min(3600, Math.max(0, Math.round(Number(input.durationSec ?? 5))));
  const cooldownSec = Math.min(86400, Math.max(5, Math.round(Number(input.cooldownSec ?? 60))));
  const severity = input.severity as AlertSeverity;
  if (!VALID_SEVERITIES.has(severity)) return { ok: false, error: 'Severity must be warning or critical.' };
  const enabled = input.enabled !== false;
  const description = typeof input.description === 'string' ? input.description.trim().slice(0, 200) : undefined;
  return {
    ok: true,
    rule: { name, metric, operator, threshold, durationSec, cooldownSec, severity, enabled, description },
  };
}

function sanitizeAgentTelemetry(nodeId: string, body: unknown): { sample: TelemetrySample; processes: ProcessInfo[]; agentVersion?: string } | null {
  if (!body || typeof body !== 'object') return null;
  const raw = body as Record<string, unknown>;
  const now = Date.now();
  const cpuRaw = (raw.cpu && typeof raw.cpu === 'object' ? raw.cpu : {}) as Record<string, unknown>;
  const memRaw = (raw.memory && typeof raw.memory === 'object' ? raw.memory : {}) as Record<string, unknown>;
  const diskRaw = (raw.disk && typeof raw.disk === 'object' ? raw.disk : {}) as Record<string, unknown>;
  const netRaw = (raw.network && typeof raw.network === 'object' ? raw.network : {}) as Record<string, unknown>;
  const hostRaw = (raw.host && typeof raw.host === 'object' ? raw.host : {}) as Record<string, unknown>;
  const hwRaw = (raw.hardware && typeof raw.hardware === 'object' ? raw.hardware : {}) as Record<string, unknown>;

  const coresArr = Array.isArray(cpuRaw.cores)
    ? cpuRaw.cores.slice(0, 256).map((c, idx) => {
        const co = (c && typeof c === 'object' ? c : {}) as Record<string, unknown>;
        return {
          id: Number.isInteger(Number(co.id)) ? Number(co.id) : idx,
          percent: clampNum(co.percent, 0, 100),
          userPercent: clampNum(co.userPercent, 0, 100),
          systemPercent: clampNum(co.systemPercent, 0, 100),
        };
      })
    : [];

  const filesystems: FilesystemInfo[] = Array.isArray(diskRaw.filesystems)
    ? diskRaw.filesystems.slice(0, 32).map((f) => {
        const fo = (f && typeof f === 'object' ? f : {}) as Record<string, unknown>;
        return {
          filesystem: safeStr(fo.filesystem, 80, 'disk'),
          mountpoint: safeStr(fo.mountpoint, 120, '/'),
          totalBytes: clampNum(fo.totalBytes, 0, 1e16),
          usedBytes: clampNum(fo.usedBytes, 0, 1e16),
          availableBytes: clampNum(fo.availableBytes, 0, 1e16),
          usedPercent: clampNum(fo.usedPercent, 0, 100),
        };
      })
    : [];

  const interfaces: NetworkInterfaceStats[] = Array.isArray(netRaw.interfaces)
    ? netRaw.interfaces.slice(0, 32).map((n) => {
        const no = (n && typeof n === 'object' ? n : {}) as Record<string, unknown>;
        return {
          name: safeStr(no.name, 48, 'eth0'),
          rxBytes: clampNum(no.rxBytes, 0, 1e17),
          txBytes: clampNum(no.txBytes, 0, 1e17),
          rxBps: clampNum(no.rxBps, 0, 1e13),
          txBps: clampNum(no.txBps, 0, 1e13),
          rxPackets: clampNum(no.rxPackets, 0, 1e15),
          txPackets: clampNum(no.txPackets, 0, 1e15),
          rxErrors: clampNum(no.rxErrors, 0, 1e12),
          txErrors: clampNum(no.txErrors, 0, 1e12),
          rxDrops: clampNum(no.rxDrops, 0, 1e12),
          txDrops: clampNum(no.txDrops, 0, 1e12),
          isLoopback: Boolean(no.isLoopback),
        };
      })
    : [];

  const memModules: MemoryModuleInfo[] = Array.isArray(hwRaw.memoryModules)
    ? hwRaw.memoryModules.slice(0, 32).map((m, idx) => {
        const mo = (m && typeof m === 'object' ? m : {}) as Record<string, unknown>;
        return {
          slot: safeStr(mo.slot, 40, `DIMM ${idx + 1}`),
          sizeLabel: safeStr(mo.sizeLabel, 40, '—'),
          type: safeStr(mo.type, 40, 'DRAM'),
          speed: safeStr(mo.speed, 40, '—'),
          manufacturer: safeStr(mo.manufacturer, 80, 'Unknown'),
          partNumber: safeStr(mo.partNumber, 80, 'Unknown'),
          formFactor: safeStr(mo.formFactor, 40, 'DIMM'),
        };
      })
    : [];

  const processes: ProcessInfo[] = Array.isArray(raw.processes)
    ? raw.processes.slice(0, 60).map((p) => {
        const po = (p && typeof p === 'object' ? p : {}) as Record<string, unknown>;
        return {
          pid: Math.round(clampNum(po.pid, 0, 1e7)),
          user: safeStr(po.user, 40, 'root'),
          cpuPercent: clampNum(po.cpuPercent, 0, 10000),
          memPercent: clampNum(po.memPercent, 0, 100),
          rssBytes: clampNum(po.rssBytes, 0, 1e15),
          threads: Math.round(clampNum(po.threads, 1, 1e5, 1)),
          state: safeStr(po.state, 16, 'S'),
          elapsed: safeStr(po.elapsed, 24, '0:00'),
          command: safeStr(po.command, 140, 'process'),
        };
      })
    : [];

  const coreCount = Math.max(1, Math.round(clampNum(cpuRaw.coreCount, 1, 512, coresArr.length || 1)));
  const totalMem = Math.max(1, clampNum(memRaw.totalBytes, 1, 1e15, 1));
  const usedMem = clampNum(memRaw.usedBytes, 0, totalMem);

  const sample: TelemetrySample = {
    nodeId,
    timestamp: now,
    cpu: {
      percent: clampNum(cpuRaw.percent, 0, 100),
      userPercent: clampNum(cpuRaw.userPercent, 0, 100),
      systemPercent: clampNum(cpuRaw.systemPercent, 0, 100),
      iowaitPercent: clampNum(cpuRaw.iowaitPercent, 0, 100),
      idlePercent: clampNum(cpuRaw.idlePercent, 0, 100, 100),
      irqPercent: clampNum(cpuRaw.irqPercent, 0, 100),
      cores: coresArr,
      load1m: clampNum(cpuRaw.load1m, 0, 10000),
      load5m: clampNum(cpuRaw.load5m, 0, 10000),
      load15m: clampNum(cpuRaw.load15m, 0, 10000),
      model: safeStr(cpuRaw.model, 140, safeStr(hwRaw.cpuModel, 140, 'Remote CPU')),
      coreCount,
      speedMhz: Math.round(clampNum(cpuRaw.speedMhz, 0, 20000)),
      contextSwitches: Math.round(clampNum(cpuRaw.contextSwitches, 0, 1e12)),
      interrupts: Math.round(clampNum(cpuRaw.interrupts, 0, 1e12)),
      procsRunning: Math.round(clampNum(cpuRaw.procsRunning, 0, 1e5)),
      procsBlocked: Math.round(clampNum(cpuRaw.procsBlocked, 0, 1e5)),
    },
    memory: {
      totalBytes: totalMem,
      usedBytes: usedMem,
      availableBytes: clampNum(memRaw.availableBytes, 0, totalMem, Math.max(0, totalMem - usedMem)),
      freeBytes: clampNum(memRaw.freeBytes, 0, totalMem),
      buffersBytes: clampNum(memRaw.buffersBytes, 0, totalMem),
      cachedBytes: clampNum(memRaw.cachedBytes, 0, totalMem),
      slabBytes: clampNum(memRaw.slabBytes, 0, totalMem),
      activeBytes: clampNum(memRaw.activeBytes, 0, totalMem),
      inactiveBytes: clampNum(memRaw.inactiveBytes, 0, totalMem),
      activeAnonBytes: clampNum(memRaw.activeAnonBytes, 0, totalMem),
      activeFileBytes: clampNum(memRaw.activeFileBytes, 0, totalMem),
      dirtyBytes: clampNum(memRaw.dirtyBytes, 0, totalMem),
      swapCachedBytes: clampNum(memRaw.swapCachedBytes, 0, totalMem),
      usedPercent: clampNum(memRaw.usedPercent, 0, 100, (usedMem / totalMem) * 100),
      swapTotalBytes: clampNum(memRaw.swapTotalBytes, 0, 1e15),
      swapUsedBytes: clampNum(memRaw.swapUsedBytes, 0, 1e15),
      swapFreeBytes: clampNum(memRaw.swapFreeBytes, 0, 1e15),
      swapPercent: clampNum(memRaw.swapPercent, 0, 100),
    },
    disk: {
      readBps: clampNum(diskRaw.readBps, 0, 1e13),
      writeBps: clampNum(diskRaw.writeBps, 0, 1e13),
      totalReadBytes: clampNum(diskRaw.totalReadBytes, 0, 1e17),
      totalWriteBytes: clampNum(diskRaw.totalWriteBytes, 0, 1e17),
      readOpsPerSec: clampNum(diskRaw.readOpsPerSec, 0, 1e9),
      writeOpsPerSec: clampNum(diskRaw.writeOpsPerSec, 0, 1e9),
      primaryUsedPercent: clampNum(diskRaw.primaryUsedPercent, 0, 100),
      primaryTotalBytes: clampNum(diskRaw.primaryTotalBytes, 0, 1e16),
      primaryUsedBytes: clampNum(diskRaw.primaryUsedBytes, 0, 1e16),
      filesystems,
      ioScope: diskRaw.ioScope === 'process' ? 'process' : 'host',
    },
    network: {
      rxBps: clampNum(netRaw.rxBps, 0, 1e13),
      txBps: clampNum(netRaw.txBps, 0, 1e13),
      totalRxBytes: clampNum(netRaw.totalRxBytes, 0, 1e17),
      totalTxBytes: clampNum(netRaw.totalTxBytes, 0, 1e17),
      packetsRxPerSec: clampNum(netRaw.packetsRxPerSec, 0, 1e9),
      packetsTxPerSec: clampNum(netRaw.packetsTxPerSec, 0, 1e9),
      errorsTotal: Math.round(clampNum(netRaw.errorsTotal, 0, 1e12)),
      dropsTotal: Math.round(clampNum(netRaw.dropsTotal, 0, 1e12)),
      interfaces,
      primaryInterface: safeStr(netRaw.primaryInterface, 48, interfaces[0]?.name || 'eth0'),
    },
    host: {
      hostname: safeStr(hostRaw.hostname, 120, 'remote-node'),
      platform: safeStr(hostRaw.platform, 80, 'Linux'),
      release: safeStr(hostRaw.release, 80, '—'),
      arch: safeStr(hostRaw.arch, 32, 'x64'),
      nodeVersion: safeStr(hostRaw.nodeVersion, 32, '—'),
      uptimeSeconds: Math.round(clampNum(hostRaw.uptimeSeconds, 0, 1e10)),
      cpuModel: safeStr(hostRaw.cpuModel, 140, safeStr(hwRaw.cpuModel, 140, 'Remote CPU')),
      cpuCount: coreCount,
      totalMemoryBytes: totalMem,
    },
    hardware: {
      cpuVendor: safeStr(hwRaw.cpuVendor, 60, 'Unknown'),
      cpuModel: safeStr(hwRaw.cpuModel, 140, safeStr(cpuRaw.model, 140, 'Remote CPU')),
      cpuRawModel: safeStr(hwRaw.cpuRawModel, 140, ''),
      cpuFamily: safeStr(hwRaw.cpuFamily, 24, '—'),
      cpuModelNumber: safeStr(hwRaw.cpuModelNumber, 24, '—'),
      cpuStepping: safeStr(hwRaw.cpuStepping, 24, '—'),
      cpuCacheSize: safeStr(hwRaw.cpuCacheSize, 40, '—'),
      cpuClockMhz: Math.round(clampNum(hwRaw.cpuClockMhz, 0, 20000)),
      cpuBogomips: clampNum(hwRaw.cpuBogomips, 0, 1e6),
      cpuSockets: Math.round(clampNum(hwRaw.cpuSockets, 1, 64, 1)),
      cpuCoresPerSocket: Math.round(clampNum(hwRaw.cpuCoresPerSocket, 1, 256, coreCount)),
      cpuThreadsPerCore: Math.round(clampNum(hwRaw.cpuThreadsPerCore, 1, 8, 1)),
      cpuVirtualization: safeStr(hwRaw.cpuVirtualization, 40, 'Not reported'),
      cpuAddressSizes: safeStr(hwRaw.cpuAddressSizes, 80, '—'),
      cpuFlags: Array.isArray(hwRaw.cpuFlags) ? hwRaw.cpuFlags.slice(0, 24).map((f) => safeStr(f, 24)).filter(Boolean) : [],
      memoryTypeLabel: safeStr(hwRaw.memoryTypeLabel, 80, 'System RAM'),
      memorySpeedLabel: safeStr(hwRaw.memorySpeedLabel, 60, 'Not reported'),
      memorySource: hwRaw.memorySource === 'dmi' ? 'dmi' : 'virtualized',
      memoryModules: memModules,
      systemVendor: safeStr(hwRaw.systemVendor, 100, 'Not exposed'),
      systemModel: safeStr(hwRaw.systemModel, 100, 'Remote System'),
      boardVendor: safeStr(hwRaw.boardVendor, 100, 'Not exposed'),
      boardName: safeStr(hwRaw.boardName, 100, 'Not exposed'),
      biosVendor: safeStr(hwRaw.biosVendor, 100, 'Not exposed'),
      biosVersion: safeStr(hwRaw.biosVersion, 100, 'Not exposed'),
      osPrettyName: safeStr(hwRaw.osPrettyName, 120, safeStr(hostRaw.platform, 80, 'Unknown OS')),
      kernelVersion: safeStr(hwRaw.kernelVersion, 80, safeStr(hostRaw.release, 80, '—')),
      architecture: safeStr(hwRaw.architecture, 32, safeStr(hostRaw.arch, 32, 'x64')),
      ipAddresses: Array.isArray(hwRaw.ipAddresses)
        ? hwRaw.ipAddresses.slice(0, 8).map((ip) => safeStr(ip, 64)).filter(Boolean)
        : [],
    },
  };

  return { sample, processes, agentVersion: safeStr(raw.agentVersion, 24, '1.0') };
}

let samplingInFlight = false;
let localTickCount = 0;
async function runTick() {
  if (samplingInFlight) return;
  samplingInFlight = true;
  try {
    const sample = await collectLocalSample();
    const localState = ensureNodeState(LOCAL_NODE_ID);
    localState.latest = sample;
    localState.lastSeenAt = sample.timestamp;
    localState.processes = cachedProcesses;
    const point = toCompactPoint(sample);
    localState.history.push(point);
    if (localState.history.length > MAX_HISTORY_SAMPLES) localState.history.shift();

    telemetryDb.insertTelemetrySample(LOCAL_NODE_ID, point, MAX_HISTORY_SAMPLES);
    localTickCount += 1;
    if (localTickCount === 1 || localTickCount % 5 === 0) {
      telemetryDb.saveNodeSnapshot(LOCAL_NODE_ID, sample, cachedProcesses);
    }

    const newAlerts = evaluateAlerts(sample, 'Primary host');
    if (sseClients.size > 0) {
      broadcastSse('telemetry', {
        nodeId: LOCAL_NODE_ID,
        sample,
        point,
        processes: cachedProcesses,
      });
      broadcastSse('nodes', buildNodesSummary());
      for (const evt of newAlerts) {
        broadcastSse('alert', evt);
      }
    }
  } finally {
    samplingInFlight = false;
  }
}

let localTimer: NodeJS.Timeout | null = null;

async function startLocalMonitor(): Promise<void> {
  if (localTimer) return;
  await runTick();
  await new Promise((resolve) => setTimeout(resolve, 250));
  await runTick();
  localTimer = setInterval(runTick, SAMPLE_INTERVAL_MS);
  localTimer.unref();
}

function stopLocalMonitor(): void {
  if (localTimer) {
    clearInterval(localTimer);
    localTimer = null;
  }
  localTickCount = 0;
  prevCpuTotal = null;
  prevCpuCores = new Map();
  prevNetCounters = new Map();
  prevIoCounter = null;
  prevSampleTs = 0;
  nodeStates.delete(LOCAL_NODE_ID);
  telemetryDb.clearNodeData(LOCAL_NODE_ID);
}

async function startServer() {
  if (localMonitorEnabled) {
    await startLocalMonitor();
  }

  const app = express();
  app.set('trust proxy', 1);
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });
  app.use(express.json({ limit: '512kb' }));

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      status: 'healthy',
      storage: 'sqlite',
      localMonitorEnabled,
      startedAt: serverStartedAt,
      uptimeSeconds: Math.floor((Date.now() - serverStartedAt) / 1000),
      nodeCount: buildNodesSummary().length,
    });
  });

  app.post('/api/local-monitor', async (req, res) => {
    const enabled = Boolean(req.body && typeof req.body === 'object' ? (req.body as { enabled?: unknown }).enabled : false);
    localMonitorEnabled = enabled;
    telemetryDb.setSetting('local_monitor_enabled', enabled ? 'true' : 'false');
    if (enabled) {
      await startLocalMonitor();
      const rt = ensureNodeState(LOCAL_NODE_ID);
      if (sseClients.size > 0 && rt.latest) {
        broadcastSse('telemetry', {
          nodeId: LOCAL_NODE_ID,
          sample: rt.latest,
          point: toCompactPoint(rt.latest),
          processes: rt.processes,
        });
      }
    } else {
      stopLocalMonitor();
    }
    const nodes = buildNodesSummary();
    broadcastSse('nodes', nodes);
    res.json({ localMonitorEnabled, nodes });
  });

  // SSE stream (all nodes summary + per-node telemetry)
  app.get('/api/telemetry/stream', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const nodes = buildNodesSummary();
    const initialNodeId = localMonitorEnabled ? LOCAL_NODE_ID : nodes[0]?.id ?? '';
    const initialState = initialNodeId ? ensureNodeState(initialNodeId) : null;
    const initPayload = {
      activeNodeId: initialNodeId,
      localMonitorEnabled,
      nodes,
      latest: initialState?.latest ?? null,
      history: initialNodeId ? getHistoryForRange(initialNodeId, '1h') : [],
      rules: store.rules,
      events: store.events,
      processes: initialState?.processes ?? [],
      serverStartedAt,
    };
    res.write(`event: init\ndata: ${JSON.stringify(initPayload)}\n\n`);
    sseClients.add(res);

    const keepAlive = setInterval(() => {
      try {
        res.write(': keepalive\n\n');
      } catch {
        clearInterval(keepAlive);
        sseClients.delete(res);
      }
    }, 15000);

    req.on('close', () => {
      clearInterval(keepAlive);
      sseClients.delete(res);
    });
  });

  // Agentic multi-node endpoints
  app.get('/api/agents', (_req, res) => {
    res.json({ nodes: buildNodesSummary(), localMonitorEnabled });
  });

  app.get('/api/agents/script', (_req, res) => {
    res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="hdsoft-vector-360-agent.mjs"');
    res.send(buildAgentScriptSource());
  });

  app.get('/api/agents/:id/snapshot', (req, res) => {
    const nodeId = req.params.id;
    const isLocal = nodeId === LOCAL_NODE_ID && localMonitorEnabled;
    const exists = isLocal || store.agents.some((a) => a.id === nodeId);
    if (!exists) {
      res.status(404).json({ error: 'Registered node not found.' });
      return;
    }
    const rt = ensureNodeState(nodeId);
    res.json({
      nodeId,
      latest: rt.latest,
      history: getHistoryForRange(nodeId, '1h'),
      processes: rt.processes,
    });
  });

  app.post('/api/agents/register', (req, res) => {
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const name = safeStr(body.name, 64);
    if (!name) {
      res.status(400).json({ error: 'Provide a name for the system node.' });
      return;
    }
    const role = safeStr(body.role, 48, 'Managed node');
    const location = safeStr(body.location, 64, 'Remote');
    const { token, tokenHash, tokenPrefix } = generateAgentToken();
    const record: RegisteredAgentRecord = {
      id: `node-${crypto.randomUUID().slice(0, 8)}`,
      name,
      role,
      location,
      tokenHash,
      tokenPrefix,
      createdAt: Date.now(),
      lastSeenAt: 0,
    };
    store.agents.push(record);
    telemetryDb.insertAgent(record);
    ensureNodeState(record.id);
    broadcastSse('nodes', buildNodesSummary());

    // Return plaintext bearer token once at registration time
    res.status(201).json({
      node: buildNodesSummary().find((n) => n.id === record.id),
      token,
    });
  });

  app.post('/api/agents/:id/rotate-token', (req, res) => {
    const agent = store.agents.find((a) => a.id === req.params.id);
    if (!agent) {
      res.status(404).json({ error: 'Remote node not found.' });
      return;
    }
    const { token, tokenHash, tokenPrefix } = generateAgentToken();
    agent.tokenHash = tokenHash;
    agent.tokenPrefix = tokenPrefix;
    telemetryDb.updateAgentToken(agent.id, tokenHash, tokenPrefix);
    broadcastSse('nodes', buildNodesSummary());
    res.json({ id: agent.id, tokenPrefix, token });
  });

  app.delete('/api/agents/:id', (req, res) => {
    if (req.params.id === LOCAL_NODE_ID) {
      res.status(400).json({ error: 'Cannot remove the built-in primary host.' });
      return;
    }
    const idx = store.agents.findIndex((a) => a.id === req.params.id);
    if (idx === -1) {
      res.status(404).json({ error: 'Remote node not found.' });
      return;
    }
    store.agents.splice(idx, 1);
    nodeStates.delete(req.params.id);
    telemetryDb.deleteAgent(req.params.id);
    broadcastSse('nodes', buildNodesSummary());
    res.json({ deleted: true, id: req.params.id });
  });

  // Authenticated telemetry push ingestion endpoint for remote agents
  app.post('/api/agents/:id/telemetry', (req, res) => {
    const agent = store.agents.find((a) => a.id === req.params.id);
    if (!agent) {
      res.status(404).json({ error: 'Unknown agent node.' });
      return;
    }
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!token || !verifyTokenSafe(token, agent.tokenHash)) {
      res.status(401).json({ error: 'Invalid or missing agent token.' });
      return;
    }

    const parsed = sanitizeAgentTelemetry(agent.id, req.body);
    if (!parsed) {
      res.status(400).json({ error: 'Invalid telemetry payload.' });
      return;
    }

    const rt = ensureNodeState(agent.id);
    rt.latest = parsed.sample;
    rt.lastSeenAt = parsed.sample.timestamp;
    rt.processes = parsed.processes;
    rt.agentVersion = parsed.agentVersion;
    agent.lastSeenAt = parsed.sample.timestamp;
    agent.agentVersion = parsed.agentVersion;

    const point = toCompactPoint(parsed.sample);
    rt.history.push(point);
    if (rt.history.length > MAX_HISTORY_SAMPLES) rt.history.shift();

    telemetryDb.updateAgentHeartbeat(agent.id, parsed.sample.timestamp, parsed.agentVersion);
    telemetryDb.insertTelemetrySample(agent.id, point, MAX_HISTORY_SAMPLES);
    telemetryDb.saveNodeSnapshot(agent.id, parsed.sample, parsed.processes);

    const newAlerts = evaluateAlerts(parsed.sample, agent.name);
    if (sseClients.size > 0) {
      broadcastSse('telemetry', {
        nodeId: agent.id,
        sample: parsed.sample,
        point,
        processes: parsed.processes,
      });
      broadcastSse('nodes', buildNodesSummary());
      for (const evt of newAlerts) broadcastSse('alert', evt);
    }

    res.json({ ok: true, timestamp: parsed.sample.timestamp });
  });

  app.get('/api/telemetry/history', (req, res) => {
    const nodeId = typeof req.query.nodeId === 'string' ? req.query.nodeId : LOCAL_NODE_ID;
    const range = typeof req.query.range === 'string' ? req.query.range : '5m';
    const points = getHistoryForRange(nodeId, range);
    res.json({ nodeId, range, count: points.length, totalRecorded: ensureNodeState(nodeId).history.length, points });
  });

  app.get('/api/telemetry/processes', async (req, res) => {
    const nodeId = typeof req.query.nodeId === 'string' ? req.query.nodeId : LOCAL_NODE_ID;
    if (nodeId === LOCAL_NODE_ID) {
      cachedProcesses = await pollProcesses();
      res.json({ nodeId, processes: cachedProcesses, timestamp: Date.now() });
      return;
    }
    res.json({ nodeId, processes: ensureNodeState(nodeId).processes, timestamp: Date.now() });
  });

  // Alert rules CRUD
  app.get('/api/alerts/rules', (_req, res) => {
    res.json({ rules: store.rules });
  });

  app.post('/api/alerts/rules', (req, res) => {
    const parsed = validateAlertRuleInput(req.body);
    if (!parsed.ok) {
      res.status(400).json({ error: parsed.error });
      return;
    }
    const newRule: AlertRule = {
      id: `rule-${crypto.randomUUID().slice(0, 8)}`,
      ...parsed.rule,
      createdAt: Date.now(),
    };
    store.rules.unshift(newRule);
    telemetryDb.insertRule(newRule);
    broadcastSse('rules', store.rules);
    res.status(201).json(newRule);
  });

  app.put('/api/alerts/rules/:id', (req, res) => {
    const idx = store.rules.findIndex((r) => r.id === req.params.id);
    if (idx === -1) {
      res.status(404).json({ error: 'Alert rule not found.' });
      return;
    }
    const existing = store.rules[idx];
    const parsed = validateAlertRuleInput({ ...existing, ...req.body });
    if (!parsed.ok) {
      res.status(400).json({ error: parsed.error });
      return;
    }
    const updated: AlertRule = { ...existing, ...parsed.rule };
    store.rules[idx] = updated;
    if (!updated.enabled) {
      for (const k of Array.from(ruleEvalStates.keys())) {
        if (k.endsWith(`:${updated.id}`)) ruleEvalStates.delete(k);
      }
    }
    telemetryDb.updateRule(updated);
    broadcastSse('rules', store.rules);
    res.json(updated);
  });

  app.delete('/api/alerts/rules/:id', (req, res) => {
    const idx = store.rules.findIndex((r) => r.id === req.params.id);
    if (idx === -1) {
      res.status(404).json({ error: 'Alert rule not found.' });
      return;
    }
    store.rules.splice(idx, 1);
    telemetryDb.deleteRule(req.params.id);
    broadcastSse('rules', store.rules);
    res.json({ deleted: true, id: req.params.id });
  });

  app.post('/api/alerts/rules/:id/test', (req, res) => {
    const rule = store.rules.find((r) => r.id === req.params.id);
    if (!rule) {
      res.status(404).json({ error: 'Alert rule not found.' });
      return;
    }
    const rawNodeId = typeof req.body?.nodeId === 'string' && req.body.nodeId.trim() ? req.body.nodeId.trim() : '';
    const nodeSummary = buildNodesSummary();
    const nodeObj = (rawNodeId ? nodeSummary.find((n) => n.id === rawNodeId) : undefined) ?? nodeSummary[0];
    const nodeId = nodeObj?.id ?? 'unassigned';
    const rtSample = nodeObj ? nodeStates.get(nodeObj.id)?.latest : undefined;
    const currentValue = rtSample ? getMetricValue(rtSample, rule.metric) : rule.threshold;
    const nodeName = nodeObj?.name ?? 'System';

    const event: AlertEvent = {
      id: crypto.randomUUID(),
      nodeId,
      nodeName,
      ruleId: rule.id,
      ruleName: rule.name,
      metric: rule.metric,
      operator: rule.operator,
      threshold: rule.threshold,
      value: Number(currentValue.toFixed(2)),
      severity: rule.severity,
      triggeredAt: Date.now(),
      acknowledged: false,
      isTest: true,
      message: `[${nodeName}] Test trigger for "${rule.name}" — current value ${formatMetricUnit(rule.metric, currentValue)}`,
    };
    store.events.unshift(event);
    if (store.events.length > MAX_ALERT_EVENTS) store.events.length = MAX_ALERT_EVENTS;
    telemetryDb.insertEvent(event, MAX_ALERT_EVENTS);
    broadcastSse('alert', event);
    res.status(201).json(event);
  });

  app.get('/api/alerts/events', (_req, res) => {
    res.json({ events: store.events });
  });

  app.post('/api/alerts/events/:id/ack', (req, res) => {
    const evt = store.events.find((e) => e.id === req.params.id);
    if (!evt) {
      res.status(404).json({ error: 'Alert event not found.' });
      return;
    }
    evt.acknowledged = true;
    evt.acknowledgedAt = Date.now();
    telemetryDb.ackEvent(evt.id, evt.acknowledgedAt);
    broadcastSse('events', store.events);
    res.json(evt);
  });

  app.post('/api/alerts/events/ack-all', (_req, res) => {
    const now = Date.now();
    for (const evt of store.events) {
      if (!evt.acknowledged) {
        evt.acknowledged = true;
        evt.acknowledgedAt = now;
      }
    }
    telemetryDb.ackAllEvents(now);
    broadcastSse('events', store.events);
    res.json({ ok: true, count: store.events.length });
  });

  app.delete('/api/alerts/events', (_req, res) => {
    store.events = [];
    telemetryDb.clearEvents();
    broadcastSse('events', store.events);
    res.json({ cleared: true });
  });

  // Historical export (supports ?nodeId=)
  app.get('/api/export', (req, res) => {
    const nodeId = typeof req.query.nodeId === 'string' ? req.query.nodeId : LOCAL_NODE_ID;
    const format = req.query.format === 'json' ? 'json' : 'csv';
    const range = typeof req.query.range === 'string' ? req.query.range : 'all';
    const stride = Math.max(1, Math.min(60, Math.round(Number(req.query.stride || 1))));
    const selectedRaw = typeof req.query.sections === 'string' ? req.query.sections.split(',') : ['cpu', 'memory', 'disk', 'network'];
    const sections = new Set(selectedRaw);

    const rt = ensureNodeState(nodeId);
    const points = getHistoryForRange(nodeId, range).filter((_, i) => i % stride === 0);
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);

    if (format === 'json') {
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="hdsoft-vector-360-${nodeId}-${range}-${stamp}.json"`);
      res.send(
        JSON.stringify(
          {
            exportedAt: new Date().toISOString(),
            nodeId,
            host: rt.latest?.host ?? null,
            hardware: rt.latest?.hardware ?? null,
            range,
            samplingStepSeconds: stride,
            sampleCount: points.length,
            samples: points.map((p) => {
              const row: Record<string, unknown> = { timestamp: new Date(p.t).toISOString(), epochMs: p.t };
              if (sections.has('cpu')) {
                row.cpuPercent = p.cpu;
                row.cpuUserPercent = p.cpuUser;
                row.cpuSystemPercent = p.cpuSys;
                row.load1m = p.load1m;
                row.load5m = p.load5m;
                row.load15m = p.load15m;
              }
              if (sections.has('memory')) {
                row.memoryPercent = p.memPercent;
                row.memoryUsedBytes = p.memUsed;
                row.memoryCachedBytes = p.memCached;
                row.memoryBuffersBytes = p.memBuffers;
                row.swapPercent = p.swapPercent;
              }
              if (sections.has('disk')) {
                row.diskReadBytesPerSec = p.diskReadBps;
                row.diskWriteBytesPerSec = p.diskWriteBps;
                row.diskReadOpsPerSec = p.diskReadOps;
                row.diskWriteOpsPerSec = p.diskWriteOps;
                row.diskUsedPercent = p.diskUsedPercent;
              }
              if (sections.has('network')) {
                row.networkRxBytesPerSec = p.netRxBps;
                row.networkTxBytesPerSec = p.netTxBps;
                row.networkRxPacketsPerSec = p.netRxPps;
                row.networkTxPacketsPerSec = p.netTxPps;
              }
              return row;
            }),
          },
          null,
          2,
        ),
      );
      return;
    }

    const headers: string[] = ['timestamp_iso', 'epoch_ms', 'node_id'];
    if (sections.has('cpu')) headers.push('cpu_percent', 'cpu_user_percent', 'cpu_system_percent', 'load_1m', 'load_5m', 'load_15m');
    if (sections.has('memory')) headers.push('memory_percent', 'memory_used_bytes', 'memory_cached_bytes', 'memory_buffers_bytes', 'swap_percent');
    if (sections.has('disk')) headers.push('disk_read_bps', 'disk_write_bps', 'disk_read_ops_sec', 'disk_write_ops_sec', 'disk_used_percent');
    if (sections.has('network')) headers.push('net_rx_bps', 'net_tx_bps', 'net_rx_pps', 'net_tx_pps');

    const lines = [headers.join(',')];
    for (const p of points) {
      const cols: (string | number)[] = [new Date(p.t).toISOString(), p.t, nodeId];
      if (sections.has('cpu')) cols.push(p.cpu, p.cpuUser, p.cpuSys, p.load1m, p.load5m, p.load15m);
      if (sections.has('memory')) cols.push(p.memPercent, p.memUsed, p.memCached, p.memBuffers, p.swapPercent);
      if (sections.has('disk')) cols.push(p.diskReadBps, p.diskWriteBps, p.diskReadOps, p.diskWriteOps, p.diskUsedPercent);
      if (sections.has('network')) cols.push(p.netRxBps, p.netTxBps, p.netRxPps, p.netTxPps);
      lines.push(cols.map(csvEscape).join(','));
    }

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="hdsoft-vector-360-${nodeId}-${range}-${stamp}.csv"`);
    res.send(lines.join('\n'));
  });

  if (isProduction) {
    const distPath = path.resolve(process.cwd(), 'dist');
    const indexHtmlPath = path.join(distPath, 'index.html');
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      if (req.path.startsWith('/api/')) {
        res.status(404).json({ error: 'API endpoint not found.' });
        return;
      }
      if (!fs.existsSync(indexHtmlPath)) {
        res.status(503).send('Frontend build not found. Run npm run build.');
        return;
      }
      res.sendFile(indexHtmlPath);
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`Hdsoft Vector 360 telemetry hub listening on http://0.0.0.0:${PORT} (${isProduction ? 'production' : 'development'})`);
  });

  const shutdown = (signal: string) => {
    console.log(`Received ${signal}, shutting down Hdsoft Vector 360...`);
    if (localTimer) clearInterval(localTimer);
    for (const client of sseClients) {
      try {
        client.end();
      } catch {
        // Ignore closed socket
      }
    }
    sseClients.clear();
    if (localMonitorEnabled) {
      const localState = nodeStates.get(LOCAL_NODE_ID);
      if (localState?.latest) {
        telemetryDb.saveNodeSnapshot(LOCAL_NODE_ID, localState.latest, localState.processes);
      }
    }
    telemetryDb.close();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 4000).unref();
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

startServer().catch((err) => {
  console.error('Failed to start Hdsoft Vector 360 server:', err);
  process.exit(1);
});
