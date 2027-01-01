import { useMemo, useState } from 'react';
import { ArrowRight, AlertTriangle } from 'lucide-react';
import type {
  AlertEvent,
  AlertRule,
  CompactHistoryPoint,
  NavSection,
  ProcessInfo,
  TelemetrySample,
  ThemeMode,
} from '../../shared/telemetry';
import {
  ButterflyNetworkChart,
  MiniSparkline,
  OscilloscopeChart,
  RadialArcGauge,
  type ThresholdLine,
} from './LiveCharts';
import {
  formatBytes,
  formatRate,
  formatRelativeTime,
  formatTimeShort,
  formatUptime,
} from '../utils/format';

interface OverviewViewProps {
  latest: TelemetrySample;
  history: CompactHistoryPoint[];
  rules: AlertRule[];
  events: AlertEvent[];
  processes: ProcessInfo[];
  theme: ThemeMode;
  nodeName: string;
  onNavigate: (section: NavSection) => void;
  onAckEvent: (id: string) => void;
}

export function OverviewView({
  latest,
  history,
  rules,
  events,
  processes,
  theme,
  nodeName,
  onNavigate,
  onAckEvent,
}: OverviewViewProps) {
  const [hoverTs, setHoverTs] = useState<number | null>(null);

  const colors = theme === 'light'
    ? { blue: '#2563EB', blueSub: '#60A5FA', green: '#16A34A', yellow: '#CA8A04', orange: '#EA580C', red: '#DC2626' }
    : { blue: '#3B82F6', blueSub: '#93C5FD', green: '#22C55E', yellow: '#EAB308', orange: '#F97316', red: '#EF4444' };

  const timestamps = useMemo(() => history.map((p) => p.t), [history]);
  const cpuTotal = useMemo(() => history.map((p) => p.cpu), [history]);
  const cpuUser = useMemo(() => history.map((p) => p.cpuUser), [history]);
  const cpuSys = useMemo(() => history.map((p) => p.cpuSys), [history]);
  const memPct = useMemo(() => history.map((p) => p.memPercent), [history]);
  const swapPct = useMemo(() => history.map((p) => p.swapPercent), [history]);
  const diskRead = useMemo(() => history.map((p) => p.diskReadBps), [history]);
  const diskWrite = useMemo(() => history.map((p) => p.diskWriteBps), [history]);
  const netRx = useMemo(() => history.map((p) => p.netRxBps), [history]);
  const netTx = useMemo(() => history.map((p) => p.netTxBps), [history]);

  const cpuThresholds = useMemo<ThresholdLine[]>(
    () =>
      rules
        .filter((r) => r.enabled && r.metric === 'cpuPercent')
        .map((r) => ({
          value: r.threshold,
          label: `${r.severity === 'critical' ? 'Crit' : 'Warn'} ${r.threshold}%`,
          severity: r.severity,
        })),
    [rules],
  );

  const memThresholds = useMemo<ThresholdLine[]>(
    () =>
      rules
        .filter((r) => r.enabled && r.metric === 'memoryPercent')
        .map((r) => ({
          value: r.threshold,
          label: `${r.severity === 'critical' ? 'Crit' : 'Warn'} ${r.threshold}%`,
          severity: r.severity,
        })),
    [rules],
  );

  const netThresholds = useMemo(() => {
    const rxRule = rules.find((r) => r.enabled && r.metric === 'netRxBps');
    const txRule = rules.find((r) => r.enabled && r.metric === 'netTxBps');
    return {
      rx: rxRule ? rxRule.threshold * 1024 : undefined,
      tx: txRule ? txRule.threshold * 1024 : undefined,
    };
  }, [rules]);

  const unackEvents = useMemo(() => events.filter((e) => !e.acknowledged), [events]);

  const activeNetPeak = useMemo(() => {
    let peak = 0;
    for (const p of history) {
      if (p.netRxBps > peak) peak = p.netRxBps;
      if (p.netTxBps > peak) peak = p.netTxBps;
    }
    return peak;
  }, [history]);

  const hw = latest.hardware;

  return (
    <div className="space-y-6">
      {unackEvents.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-[var(--c-red)]/40 bg-[var(--c-red)]/10 px-5 py-3.5">
          <div className="flex items-center gap-3 min-w-0">
            <AlertTriangle className="h-4 w-4 shrink-0" style={{ color: 'var(--c-red)' }} />
            <div className="min-w-0">
              <p className="truncate text-sm font-medium text-[var(--text-primary)]">
                {unackEvents.length} unacknowledged {unackEvents.length === 1 ? 'alert' : 'alerts'}
                <span className="mx-2 text-[var(--text-muted)]">·</span>
                <span className="font-normal text-[var(--text-secondary)]">{unackEvents[0].message}</span>
              </p>
              <p className="text-xs text-[var(--text-muted)]">
                {unackEvents[0].severity === 'critical' ? 'Critical' : 'Warning'}
                <span className="mx-1.5">·</span>
                {formatRelativeTime(unackEvents[0].triggeredAt)}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => onAckEvent(unackEvents[0].id)}
              className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-elevated)] whitespace-nowrap shrink-0"
            >
              Acknowledge
            </button>
            <button
              type="button"
              onClick={() => onNavigate('alerts')}
              className="rounded-lg px-3 py-1.5 text-xs font-medium transition-opacity hover:opacity-80 whitespace-nowrap shrink-0"
              style={{ color: 'var(--c-red)' }}
            >
              Review all
            </button>
          </div>
        </div>
      )}

      {/* Real-time Hardware Identity Strip (CPU name, RAM details, Make, OS) */}
      <section className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-5 py-3.5 text-xs">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2 min-w-0">
          <div className="min-w-0">
            <span className="text-[var(--text-muted)]">CPU: </span>
            <span className="font-medium text-[var(--text-primary)]">{hw.cpuModel}</span>
            {latest.cpu.speedMhz > 0 && (
              <span className="ml-1.5 font-mono tabular-nums text-[var(--text-muted)]">
                @ {latest.cpu.speedMhz} MHz
              </span>
            )}
          </div>
          <span className="hidden text-[var(--border-strong)] sm:inline">|</span>
          <div>
            <span className="text-[var(--text-muted)]">RAM: </span>
            <span className="font-medium tabular-nums text-[var(--text-primary)]">
              {formatBytes(latest.memory.totalBytes, 1)}
            </span>
            <span className="ml-1 text-[var(--text-muted)]">({hw.memoryTypeLabel})</span>
          </div>
          <span className="hidden text-[var(--border-strong)] md:inline">|</span>
          <div>
            <span className="text-[var(--text-muted)]">System: </span>
            <span className="font-medium text-[var(--text-primary)]">{hw.systemVendor}</span>
            <span className="mx-1 text-[var(--text-muted)]">·</span>
            <span className="text-[var(--text-secondary)]">{hw.osPrettyName}</span>
          </div>
          <span className="hidden text-[var(--border-strong)] xl:inline">|</span>
          <div className="font-mono tabular-nums text-[var(--text-muted)]">
            {nodeName} · up {formatUptime(latest.host.uptimeSeconds)}
          </div>
        </div>
        <button
          type="button"
          onClick={() => onNavigate('hardware')}
          className="inline-flex items-center gap-1 text-xs font-medium transition-opacity hover:opacity-80 whitespace-nowrap shrink-0"
          style={{ color: 'var(--c-blue)' }}
        >
          Full specs <ArrowRight className="h-3.5 w-3.5" />
        </button>
      </section>

      {/* Primary KPI Summary Strip — Blue / Yellow / Orange / Green */}
      <section className="grid grid-cols-1 divide-y divide-[var(--border-hairline)] rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] sm:grid-cols-2 sm:divide-y-0 lg:grid-cols-4 lg:divide-x">
        <button
          type="button"
          onClick={() => onNavigate('processor')}
          className="flex items-center justify-between gap-4 p-5 text-left transition-colors hover:bg-[var(--bg-elevated)]/60"
        >
          <div className="min-w-0 space-y-1">
            <p className="text-xs font-medium" style={{ color: 'var(--c-blue)' }}>Processor</p>
            <p className="font-mono text-2xl font-semibold tracking-tight tabular-nums text-[var(--text-primary)]">
              {latest.cpu.percent.toFixed(1)}%
            </p>
            <p className="truncate text-xs tabular-nums text-[var(--text-muted)]">
              {latest.cpu.coreCount} cores · Load {latest.cpu.load1m.toFixed(2)}
            </p>
          </div>
          <RadialArcGauge value={latest.cpu.percent} label="CPU" sublabel="total" color={colors.blue} size={76} />
        </button>

        <button
          type="button"
          onClick={() => onNavigate('memory')}
          className="flex items-center justify-between gap-4 border-t border-[var(--border-hairline)] p-5 text-left transition-colors hover:bg-[var(--bg-elevated)]/60 sm:border-l sm:border-t-0 lg:border-l-0"
        >
          <div className="min-w-0 space-y-1">
            <p className="text-xs font-medium" style={{ color: 'var(--c-yellow)' }}>Memory</p>
            <p className="font-mono text-2xl font-semibold tracking-tight tabular-nums text-[var(--text-primary)]">
              {formatBytes(latest.memory.usedBytes, 1)}
            </p>
            <p className="truncate text-xs tabular-nums text-[var(--text-muted)]">
              of {formatBytes(latest.memory.totalBytes, 1)} · {formatBytes(latest.memory.availableBytes, 1)} free
            </p>
          </div>
          <RadialArcGauge value={latest.memory.usedPercent} label="RAM" sublabel="used" color={colors.yellow} size={76} />
        </button>

        <button
          type="button"
          onClick={() => onNavigate('storage')}
          className="flex items-center justify-between gap-4 border-t border-[var(--border-hairline)] p-5 text-left transition-colors hover:bg-[var(--bg-elevated)]/60 lg:border-t-0"
        >
          <div className="min-w-0 space-y-1">
            <p className="text-xs font-medium" style={{ color: 'var(--c-orange)' }}>Storage</p>
            <p className="font-mono text-2xl font-semibold tracking-tight tabular-nums text-[var(--text-primary)]">
              {formatRate(latest.disk.readBps + latest.disk.writeBps)}
            </p>
            <p className="truncate text-xs tabular-nums text-[var(--text-muted)]">
              R {formatRate(latest.disk.readBps)} · W {formatRate(latest.disk.writeBps)}
            </p>
          </div>
          <RadialArcGauge value={latest.disk.primaryUsedPercent} label="Disk" sublabel="root" color={colors.orange} size={76} />
        </button>

        <button
          type="button"
          onClick={() => onNavigate('network')}
          className="flex items-center justify-between gap-4 border-t border-[var(--border-hairline)] p-5 text-left transition-colors hover:bg-[var(--bg-elevated)]/60 sm:border-l lg:border-l-0 lg:border-t-0"
        >
          <div className="min-w-0 space-y-1">
            <p className="text-xs font-medium" style={{ color: 'var(--c-green)' }}>Network</p>
            <p className="font-mono text-2xl font-semibold tracking-tight tabular-nums text-[var(--text-primary)]">
              {formatRate(latest.network.rxBps + latest.network.txBps)}
            </p>
            <p className="truncate text-xs tabular-nums text-[var(--text-muted)]">
              {latest.network.primaryInterface} · Peak {formatRate(activeNetPeak)}
            </p>
          </div>
          <div className="flex flex-col items-end gap-1.5 text-right font-mono text-[11px] tabular-nums shrink-0">
            <span style={{ color: 'var(--c-green)' }}>↓ {formatRate(latest.network.rxBps)}</span>
            <span style={{ color: 'var(--c-red)' }}>↑ {formatRate(latest.network.txBps)}</span>
            <span className="text-[var(--text-muted)]">
              {Math.round(latest.network.packetsRxPerSec + latest.network.packetsTxPerSec)} pkt/s
            </span>
          </div>
        </button>
      </section>

      <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-xs text-[var(--text-muted)]">
        <span>
          Synchronized telemetry view
          <span className="mx-2">·</span>
          Hover any waveform to inspect all subsystems at the same timestamp
        </span>
        {hoverTs !== null && (
          <span className="font-mono tabular-nums text-[var(--text-primary)]">
            Inspecting {formatTimeShort(hoverTs)}
          </span>
        )}
      </div>

      {/* 2x2 Live Telemetry Oscilloscope Grid */}
      <section className="grid grid-cols-1 gap-5 xl:grid-cols-2">
        <article className="flex flex-col rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-5">
          <div className="mb-3 flex items-start justify-between gap-4">
            <div>
              <h2 className="font-display text-sm font-semibold text-[var(--text-primary)]">Processor load</h2>
              <p className="text-xs text-[var(--text-muted)] tabular-nums">
                User {latest.cpu.userPercent.toFixed(1)}% · Kernel {latest.cpu.systemPercent.toFixed(1)}% · IO wait {latest.cpu.iowaitPercent.toFixed(1)}%
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('processor')}
              className="inline-flex items-center gap-1 text-xs font-medium text-[var(--text-muted)] transition-colors hover:text-[var(--c-blue)] whitespace-nowrap shrink-0"
            >
              Details <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>
          <OscilloscopeChart
            theme={theme}
            timestamps={timestamps}
            series={[
              { id: 'cpu-total', label: 'Total', color: colors.blue, values: cpuTotal, fillAlpha: 0.16, lineWidth: 2 },
              { id: 'cpu-user', label: 'User', color: colors.blueSub, values: cpuUser, fillAlpha: 0, lineWidth: 1.25, dashed: true },
              { id: 'cpu-sys', label: 'Kernel', color: colors.orange, values: cpuSys, fillAlpha: 0, lineWidth: 1.25 },
            ]}
            height={196}
            yMin={0}
            yMax={100}
            formatY={(v) => `${v.toFixed(0)}%`}
            thresholds={cpuThresholds}
            hoverTimestamp={hoverTs}
            onHoverTimestamp={setHoverTs}
          />
        </article>

        <article className="flex flex-col rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-5">
          <div className="mb-3 flex items-start justify-between gap-4">
            <div>
              <h2 className="font-display text-sm font-semibold text-[var(--text-primary)]">Network traffic</h2>
              <p className="text-xs text-[var(--text-muted)] tabular-nums">
                Mirrored RX / TX · Total ↓ {formatBytes(latest.network.totalRxBytes, 1)} · ↑ {formatBytes(latest.network.totalTxBytes, 1)}
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('network')}
              className="inline-flex items-center gap-1 text-xs font-medium text-[var(--text-muted)] transition-colors hover:text-[var(--c-green)] whitespace-nowrap shrink-0"
            >
              Interfaces <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>
          <ButterflyNetworkChart
            theme={theme}
            timestamps={timestamps}
            rxValues={netRx}
            txValues={netTx}
            height={196}
            thresholds={netThresholds}
            hoverTimestamp={hoverTs}
            onHoverTimestamp={setHoverTs}
          />
        </article>

        <article className="flex flex-col rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-5">
          <div className="mb-3 flex items-start justify-between gap-4">
            <div>
              <h2 className="font-display text-sm font-semibold text-[var(--text-primary)]">Memory allocation</h2>
              <p className="text-xs text-[var(--text-muted)] tabular-nums">
                Cache {formatBytes(latest.memory.cachedBytes, 1)} · Buffers {formatBytes(latest.memory.buffersBytes, 1)} · Swap {latest.memory.swapPercent.toFixed(1)}%
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('memory')}
              className="inline-flex items-center gap-1 text-xs font-medium text-[var(--text-muted)] transition-colors hover:text-[var(--c-yellow)] whitespace-nowrap shrink-0"
            >
              Breakdown <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>
          <OscilloscopeChart
            theme={theme}
            timestamps={timestamps}
            series={[
              { id: 'mem-pct', label: 'RAM used', color: colors.yellow, values: memPct, fillAlpha: 0.16, lineWidth: 2 },
              { id: 'swap-pct', label: 'Swap', color: colors.red, values: swapPct, fillAlpha: 0, lineWidth: 1.3, dashed: true },
            ]}
            height={196}
            yMin={0}
            yMax={100}
            formatY={(v) => `${v.toFixed(0)}%`}
            thresholds={memThresholds}
            hoverTimestamp={hoverTs}
            onHoverTimestamp={setHoverTs}
          />
        </article>

        <article className="flex flex-col rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-5">
          <div className="mb-3 flex items-start justify-between gap-4">
            <div>
              <h2 className="font-display text-sm font-semibold text-[var(--text-primary)]">Storage throughput</h2>
              <p className="text-xs text-[var(--text-muted)] tabular-nums">
                {latest.disk.ioScope === 'host' ? 'Block device I/O' : 'Aggregate process I/O'} · {latest.disk.readOpsPerSec.toFixed(0)} R/s · {latest.disk.writeOpsPerSec.toFixed(0)} W/s
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('storage')}
              className="inline-flex items-center gap-1 text-xs font-medium text-[var(--text-muted)] transition-colors hover:text-[var(--c-orange)] whitespace-nowrap shrink-0"
            >
              Volumes <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>
          <OscilloscopeChart
            theme={theme}
            timestamps={timestamps}
            series={[
              { id: 'disk-read', label: 'Read', color: colors.orange, values: diskRead, fillAlpha: 0.16, lineWidth: 1.85 },
              { id: 'disk-write', label: 'Write', color: colors.red, values: diskWrite, fillAlpha: 0.1, lineWidth: 1.6 },
            ]}
            height={196}
            yMin={0}
            yMax="auto"
            formatY={(v) => formatRate(v)}
            hoverTimestamp={hoverTs}
            onHoverTimestamp={setHoverTs}
          />
        </article>
      </section>

      {/* Bottom Split */}
      <section className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        <article className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] lg:col-span-4">
          <div className="flex items-center justify-between border-b border-[var(--border-hairline)] px-5 py-3.5">
            <h2 className="font-display text-sm font-semibold text-[var(--text-primary)]">Logical cores</h2>
            <span className="font-mono text-xs tabular-nums text-[var(--text-muted)]">
              {latest.cpu.cores.length} active
            </span>
          </div>
          <div className="divide-y divide-[var(--border-hairline)]">
            {latest.cpu.cores.map((core) => {
              const coreHistory = history.slice(-60).map((p) => p.cores[core.id] ?? 0);
              const color =
                core.percent >= 85
                  ? colors.red
                  : core.percent >= 65
                  ? colors.orange
                  : core.percent >= 40
                  ? colors.yellow
                  : colors.green;
              return (
                <div key={core.id} className="flex items-center gap-4 px-5 py-3">
                  <div className="w-16 shrink-0">
                    <p className="font-mono text-xs font-medium text-[var(--text-primary)]">Core {core.id}</p>
                    <p className="font-mono text-[11px] tabular-nums" style={{ color }}>
                      {core.percent.toFixed(1)}%
                    </p>
                  </div>
                  <div className="flex-1 min-w-0">
                    <MiniSparkline values={coreHistory} color={color} height={30} yMax={100} />
                  </div>
                  <div className="w-16 shrink-0 text-right font-mono text-[11px] tabular-nums text-[var(--text-muted)]">
                    {core.userPercent.toFixed(0)}u / {core.systemPercent.toFixed(0)}s
                  </div>
                </div>
              );
            })}
          </div>
          <div className="border-t border-[var(--border-hairline)] px-5 py-3 text-xs text-[var(--text-muted)]">
            <div className="flex items-center justify-between tabular-nums">
              <span>Load avg (1m / 5m / 15m)</span>
              <span className="font-mono text-[var(--text-primary)]">
                {latest.cpu.load1m.toFixed(2)} · {latest.cpu.load5m.toFixed(2)} · {latest.cpu.load15m.toFixed(2)}
              </span>
            </div>
          </div>
        </article>

        <article className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] lg:col-span-8">
          <div className="flex items-center justify-between border-b border-[var(--border-hairline)] px-5 py-3.5">
            <h2 className="font-display text-sm font-semibold text-[var(--text-primary)]">Top processes</h2>
            <button
              type="button"
              onClick={() => onNavigate('processes')}
              className="inline-flex items-center gap-1 text-xs font-medium text-[var(--text-muted)] transition-colors hover:text-[var(--text-primary)] whitespace-nowrap shrink-0"
            >
              View all ({processes.length}) <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[var(--border-hairline)] text-[var(--text-muted)]">
                <tr>
                  <th className="py-2.5 pl-5 pr-3 font-medium">PID</th>
                  <th className="px-3 py-2.5 font-medium">Command</th>
                  <th className="px-3 py-2.5 font-medium">User</th>
                  <th className="px-3 py-2.5 text-right font-medium">CPU</th>
                  <th className="px-3 py-2.5 text-right font-medium">Memory</th>
                  <th className="py-2.5 pl-3 pr-5 text-right font-medium">RSS</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-hairline)]">
                {processes.slice(0, 6).map((proc) => (
                  <tr key={proc.pid} className="transition-colors hover:bg-[var(--bg-elevated)]/60">
                    <td className="py-2.5 pl-5 pr-3 font-mono tabular-nums text-[var(--text-muted)]">{proc.pid}</td>
                    <td className="max-w-[260px] truncate px-3 py-2.5 font-mono text-[var(--text-primary)]" title={proc.command}>
                      {proc.command}
                    </td>
                    <td className="px-3 py-2.5 text-[var(--text-secondary)]">{proc.user}</td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums" style={{ color: 'var(--c-blue)' }}>
                      {proc.cpuPercent.toFixed(1)}%
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums" style={{ color: 'var(--c-yellow)' }}>
                      {proc.memPercent.toFixed(1)}%
                    </td>
                    <td className="py-2.5 pl-3 pr-5 text-right font-mono tabular-nums text-[var(--text-secondary)]">
                      {formatBytes(proc.rssBytes, 0)}
                    </td>
                  </tr>
                ))}
                {processes.length === 0 && (
                  <tr>
                    <td colSpan={6} className="px-5 py-8 text-center text-[var(--text-muted)]">
                      No process snapshot reported by this node yet.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </article>
      </section>
    </div>
  );
}
