import { useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, Search } from 'lucide-react';
import type {
  AlertRule,
  CompactHistoryPoint,
  ProcessInfo,
  TelemetrySample,
  ThemeMode,
} from '../../shared/telemetry';
import {
  ButterflyNetworkChart,
  MiniSparkline,
  OscilloscopeChart,
  type ThresholdLine,
} from './LiveCharts';
import { formatBytes, formatCompactNumber, formatRate } from '../utils/format';

function getThemeColors(theme: ThemeMode) {
  return theme === 'light'
    ? { blue: '#2563EB', blueSub: '#60A5FA', green: '#16A34A', yellow: '#CA8A04', orange: '#EA580C', red: '#DC2626' }
    : { blue: '#3B82F6', blueSub: '#93C5FD', green: '#22C55E', yellow: '#EAB308', orange: '#F97316', red: '#EF4444' };
}

interface ProcessorViewProps {
  latest: TelemetrySample;
  history: CompactHistoryPoint[];
  rules: AlertRule[];
  theme: ThemeMode;
}

export function ProcessorView({ latest, history, rules, theme }: ProcessorViewProps) {
  const c = getThemeColors(theme);
  const [selectedCore, setSelectedCore] = useState<number | 'all'>('all');
  const timestamps = useMemo(() => history.map((p) => p.t), [history]);
  const cpuTotal = useMemo(() => history.map((p) => p.cpu), [history]);
  const cpuUser = useMemo(() => history.map((p) => p.cpuUser), [history]);
  const cpuSys = useMemo(() => history.map((p) => p.cpuSys), [history]);
  const load1 = useMemo(() => history.map((p) => p.load1m), [history]);
  const load5 = useMemo(() => history.map((p) => p.load5m), [history]);
  const load15 = useMemo(() => history.map((p) => p.load15m), [history]);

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

  const loadThresholds = useMemo<ThresholdLine[]>(
    () =>
      rules
        .filter((r) => r.enabled && r.metric === 'load1m')
        .map((r) => ({
          value: r.threshold,
          label: `${r.severity === 'critical' ? 'Crit' : 'Warn'} ${r.threshold}`,
          severity: r.severity,
        })),
    [rules],
  );

  const coreSeries = useMemo(() => {
    if (selectedCore === 'all') {
      return [
        { id: 'total', label: 'Aggregate', color: c.blue, values: cpuTotal, fillAlpha: 0.16, lineWidth: 2 },
        { id: 'user', label: 'User space', color: c.blueSub, values: cpuUser, fillAlpha: 0, lineWidth: 1.25, dashed: true },
        { id: 'sys', label: 'Kernel', color: c.orange, values: cpuSys, fillAlpha: 0, lineWidth: 1.25 },
      ];
    }
    return [
      {
        id: `core-${selectedCore}`,
        label: `Core ${selectedCore}`,
        color: c.blue,
        values: history.map((p) => p.cores[selectedCore] ?? 0),
        fillAlpha: 0.18,
        lineWidth: 2,
      },
    ];
  }, [selectedCore, cpuTotal, cpuUser, cpuSys, history, c.blue, c.blueSub, c.orange]);

  return (
    <div className="space-y-6">
      <section className="grid grid-cols-2 divide-x divide-[var(--border-hairline)] rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] md:grid-cols-4">
        <div className="p-5">
          <p className="text-xs font-medium" style={{ color: 'var(--c-blue)' }}>Utilization</p>
          <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-[var(--text-primary)]">
            {latest.cpu.percent.toFixed(1)}%
          </p>
          <p className="mt-0.5 text-xs tabular-nums text-[var(--text-muted)]">
            Idle {latest.cpu.idlePercent.toFixed(1)}%
          </p>
        </div>
        <div className="p-5">
          <p className="text-xs text-[var(--text-muted)]">Load average</p>
          <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-[var(--text-primary)]">
            {latest.cpu.load1m.toFixed(2)}
          </p>
          <p className="mt-0.5 text-xs tabular-nums text-[var(--text-muted)]">
            5m {latest.cpu.load5m.toFixed(2)} · 15m {latest.cpu.load15m.toFixed(2)}
          </p>
        </div>
        <div className="border-t border-[var(--border-hairline)] p-5 md:border-t-0">
          <p className="text-xs text-[var(--text-muted)]">Context switches</p>
          <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-[var(--text-primary)]">
            {formatCompactNumber(latest.cpu.contextSwitches)}/s
          </p>
          <p className="mt-0.5 text-xs tabular-nums text-[var(--text-muted)]">
            {formatCompactNumber(latest.cpu.interrupts)} IRQ/s
          </p>
        </div>
        <div className="border-t border-[var(--border-hairline)] p-5 md:border-t-0">
          <p className="text-xs text-[var(--text-muted)]">Live clock / queue</p>
          <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-[var(--text-primary)]">
            {latest.cpu.speedMhz > 0 ? `${latest.cpu.speedMhz} MHz` : `${latest.cpu.procsRunning} run`}
          </p>
          <p className="mt-0.5 text-xs tabular-nums text-[var(--text-muted)]">
            {latest.cpu.procsRunning} running · {latest.cpu.procsBlocked} blocked
          </p>
        </div>
      </section>

      <article className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-sm font-semibold text-[var(--text-primary)]">
              {selectedCore === 'all' ? 'Aggregate processor waveform' : `Logical core ${selectedCore} waveform`}
            </h2>
            <p className="text-xs text-[var(--text-muted)]">
              {latest.hardware.cpuModel} · {latest.hardware.cpuVendor} · Cache {latest.hardware.cpuCacheSize}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1 rounded-lg bg-[var(--bg-elevated)] p-1">
            <button
              type="button"
              onClick={() => setSelectedCore('all')}
              className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                selectedCore === 'all'
                  ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs'
                  : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
              }`}
            >
              All cores
            </button>
            {latest.cpu.cores.map((core) => (
              <button
                key={core.id}
                type="button"
                onClick={() => setSelectedCore(core.id)}
                className={`rounded-md px-2.5 py-1 font-mono text-xs transition-colors whitespace-nowrap shrink-0 ${
                  selectedCore === core.id
                    ? 'bg-[var(--bg-surface)] text-[var(--c-blue)] shadow-xs'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                }`}
              >
                C{core.id}
              </button>
            ))}
          </div>
        </div>
        <OscilloscopeChart
          theme={theme}
          timestamps={timestamps}
          series={coreSeries}
          height={250}
          yMin={0}
          yMax={100}
          formatY={(v) => `${v.toFixed(0)}%`}
          thresholds={cpuThresholds}
        />
      </article>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        <article className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-5 lg:col-span-7">
          <h2 className="mb-1 font-display text-sm font-semibold text-[var(--text-primary)]">Load average trend</h2>
          <p className="mb-4 text-xs text-[var(--text-muted)]">Rolling 1-minute, 5-minute, and 15-minute run-queue depth</p>
          <OscilloscopeChart
            theme={theme}
            timestamps={timestamps}
            series={[
              { id: 'load1', label: '1 min', color: c.blue, values: load1, fillAlpha: 0.14, lineWidth: 1.8 },
              { id: 'load5', label: '5 min', color: c.yellow, values: load5, fillAlpha: 0, lineWidth: 1.4 },
              { id: 'load15', label: '15 min', color: c.green, values: load15, fillAlpha: 0, lineWidth: 1.2, dashed: true },
            ]}
            height={210}
            yMin={0}
            yMax="auto"
            formatY={(v) => v.toFixed(2)}
            thresholds={loadThresholds}
          />
        </article>

        <article className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] lg:col-span-5">
          <div className="border-b border-[var(--border-hairline)] px-5 py-3.5">
            <h2 className="font-display text-sm font-semibold text-[var(--text-primary)]">Per-core distribution</h2>
          </div>
          <div className="divide-y divide-[var(--border-hairline)]">
            {latest.cpu.cores.map((core) => {
              const coreHist = history.slice(-90).map((p) => p.cores[core.id] ?? 0);
              const color = core.percent >= 85 ? c.red : core.percent >= 65 ? c.orange : core.percent >= 40 ? c.yellow : c.green;
              return (
                <button
                  key={core.id}
                  type="button"
                  onClick={() => setSelectedCore(core.id)}
                  className="flex w-full items-center gap-4 px-5 py-3.5 text-left transition-colors hover:bg-[var(--bg-elevated)]/60"
                >
                  <div className="w-20 shrink-0">
                    <p className="font-mono text-xs font-medium text-[var(--text-primary)]">Core {core.id}</p>
                    <p className="font-mono text-xs tabular-nums" style={{ color }}>
                      {core.percent.toFixed(1)}%
                    </p>
                  </div>
                  <div className="flex-1 min-w-0">
                    <MiniSparkline values={coreHist} color={color} height={36} />
                  </div>
                  <div className="w-24 shrink-0 text-right font-mono text-[11px] tabular-nums text-[var(--text-muted)]">
                    <div>User {core.userPercent.toFixed(1)}%</div>
                    <div>Sys {core.systemPercent.toFixed(1)}%</div>
                  </div>
                </button>
              );
            })}
          </div>
        </article>
      </div>
    </div>
  );
}

interface MemoryViewProps {
  latest: TelemetrySample;
  history: CompactHistoryPoint[];
  rules: AlertRule[];
  theme: ThemeMode;
}

export function MemoryView({ latest, history, rules, theme }: MemoryViewProps) {
  const c = getThemeColors(theme);
  const timestamps = useMemo(() => history.map((p) => p.t), [history]);
  const memPct = useMemo(() => history.map((p) => p.memPercent), [history]);
  const swapPct = useMemo(() => history.map((p) => p.swapPercent), [history]);
  const memUsedBytes = useMemo(() => history.map((p) => p.memUsed), [history]);
  const memCachedBytes = useMemo(() => history.map((p) => p.memCached), [history]);
  const memBuffersBytes = useMemo(() => history.map((p) => p.memBuffers), [history]);
  const memSlabBytes = useMemo(() => history.map((p) => p.memSlab), [history]);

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

  const total = Math.max(1, latest.memory.totalBytes);
  const segments = [
    { label: 'Active used', bytes: latest.memory.usedBytes, color: c.yellow },
    { label: 'Page cache', bytes: latest.memory.cachedBytes, color: c.blue },
    { label: 'Buffers', bytes: latest.memory.buffersBytes, color: c.orange },
    { label: 'Kernel slab', bytes: latest.memory.slabBytes, color: c.red },
    { label: 'Free', bytes: latest.memory.freeBytes, color: theme === 'light' ? '#CBD5E1' : '#334155' },
  ];
  const barTotal = Math.max(1, segments.reduce((sum, s) => sum + Math.max(0, s.bytes), 0));

  return (
    <div className="space-y-6">
      <section className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-5">
        <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
          <div>
            <h2 className="font-display text-sm font-semibold text-[var(--text-primary)]">Physical memory composition</h2>
            <p className="text-xs text-[var(--text-muted)] tabular-nums">
              {formatBytes(latest.memory.usedBytes, 2)} committed of {formatBytes(latest.memory.totalBytes, 2)} · {latest.hardware.memoryTypeLabel}
            </p>
          </div>
          <span className="font-mono text-2xl font-semibold tabular-nums" style={{ color: 'var(--c-yellow)' }}>
            {latest.memory.usedPercent.toFixed(1)}%
          </span>
        </div>

        <div className="flex h-3 w-full overflow-hidden rounded-full bg-[var(--bg-elevated)]">
          {segments.map((seg) => {
            const pct = Math.max(0, (seg.bytes / barTotal) * 100);
            if (pct <= 0.2) return null;
            return (
              <div
                key={seg.label}
                style={{ width: `${pct}%`, backgroundColor: seg.color }}
                className="h-full transition-[width] duration-300"
                title={`${seg.label}: ${formatBytes(seg.bytes, 1)}`}
              />
            );
          })}
        </div>

        <div className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
          {segments.map((seg) => (
            <div key={seg.label}>
              <div className="flex items-center gap-1.5 text-xs text-[var(--text-muted)]">
                <span className="inline-block h-2 w-2 rounded-xs shrink-0" style={{ backgroundColor: seg.color }} />
                <span>{seg.label}</span>
              </div>
              <p className="mt-1 font-mono text-sm font-medium tabular-nums text-[var(--text-primary)]">
                {formatBytes(seg.bytes, 1)}
              </p>
              <p className="font-mono text-[11px] tabular-nums text-[var(--text-muted)]">
                {((seg.bytes / total) * 100).toFixed(1)}%
              </p>
            </div>
          ))}
        </div>
      </section>

      <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
        <article className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-5">
          <h2 className="mb-1 font-display text-sm font-semibold text-[var(--text-primary)]">Utilization percentage</h2>
          <p className="mb-4 text-xs text-[var(--text-muted)]">RAM and swap allocation over time with alert thresholds</p>
          <OscilloscopeChart
            theme={theme}
            timestamps={timestamps}
            series={[
              { id: 'mem-pct', label: 'RAM', color: c.yellow, values: memPct, fillAlpha: 0.16, lineWidth: 2 },
              { id: 'swap-pct', label: 'Swap', color: c.red, values: swapPct, fillAlpha: 0.08, lineWidth: 1.4, dashed: true },
            ]}
            height={230}
            yMin={0}
            yMax={100}
            formatY={(v) => `${v.toFixed(0)}%`}
            thresholds={memThresholds}
          />
        </article>

        <article className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-5">
          <h2 className="mb-1 font-display text-sm font-semibold text-[var(--text-primary)]">Footprint by region</h2>
          <p className="mb-4 text-xs text-[var(--text-muted)]">Live byte volume for active allocations, page cache, and buffers</p>
          <OscilloscopeChart
            theme={theme}
            timestamps={timestamps}
            series={[
              { id: 'used-b', label: 'Active used', color: c.yellow, values: memUsedBytes, fillAlpha: 0.14, lineWidth: 1.85 },
              { id: 'cache-b', label: 'Page cache', color: c.blue, values: memCachedBytes, fillAlpha: 0.08, lineWidth: 1.4 },
              { id: 'buf-b', label: 'Buffers', color: c.orange, values: memBuffersBytes, fillAlpha: 0, lineWidth: 1.2 },
              { id: 'slab-b', label: 'Kernel slab', color: c.red, values: memSlabBytes, fillAlpha: 0, lineWidth: 1.2 },
            ]}
            height={230}
            yMin={0}
            yMax={latest.memory.totalBytes}
            formatY={(v) => formatBytes(v, 1)}
          />
        </article>
      </div>
    </div>
  );
}

interface StorageViewProps {
  latest: TelemetrySample;
  history: CompactHistoryPoint[];
  rules: AlertRule[];
  theme: ThemeMode;
}

export function StorageView({ latest, history, rules, theme }: StorageViewProps) {
  const c = getThemeColors(theme);
  const timestamps = useMemo(() => history.map((p) => p.t), [history]);
  const diskRead = useMemo(() => history.map((p) => p.diskReadBps), [history]);
  const diskWrite = useMemo(() => history.map((p) => p.diskWriteBps), [history]);
  const readOps = useMemo(() => history.map((p) => p.diskReadOps), [history]);
  const writeOps = useMemo(() => history.map((p) => p.diskWriteOps), [history]);

  const diskReadThresholds = useMemo<ThresholdLine[]>(
    () =>
      rules
        .filter((r) => r.enabled && r.metric === 'diskReadBps')
        .map((r) => ({ value: r.threshold * 1024, label: `R ${r.threshold} KB/s`, severity: r.severity })),
    [rules],
  );

  return (
    <div className="space-y-6">
      <section className="grid grid-cols-1 gap-5 xl:grid-cols-2">
        <article className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-5">
          <div className="mb-3">
            <h2 className="font-display text-sm font-semibold text-[var(--text-primary)]">Throughput (bytes/sec)</h2>
            <p className="text-xs text-[var(--text-muted)]">
              {latest.disk.ioScope === 'host'
                ? 'Block device read and write bandwidth'
                : 'Aggregate readable process I/O bandwidth'}
            </p>
          </div>
          <OscilloscopeChart
            theme={theme}
            timestamps={timestamps}
            series={[
              { id: 'r-bps', label: 'Read', color: c.orange, values: diskRead, fillAlpha: 0.16, lineWidth: 1.85 },
              { id: 'w-bps', label: 'Write', color: c.red, values: diskWrite, fillAlpha: 0.1, lineWidth: 1.6 },
            ]}
            height={220}
            yMin={0}
            yMax="auto"
            formatY={(v) => formatRate(v)}
            thresholds={diskReadThresholds}
          />
        </article>

        <article className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-5">
          <div className="mb-3">
            <h2 className="font-display text-sm font-semibold text-[var(--text-primary)]">Operations per second</h2>
            <p className="text-xs text-[var(--text-muted)]">Live read/write syscall or block IOPS cadence</p>
          </div>
          <OscilloscopeChart
            theme={theme}
            timestamps={timestamps}
            series={[
              { id: 'r-ops', label: 'Read ops/s', color: c.blue, values: readOps, fillAlpha: 0.14, lineWidth: 1.6 },
              { id: 'w-ops', label: 'Write ops/s', color: c.yellow, values: writeOps, fillAlpha: 0.1, lineWidth: 1.6 },
            ]}
            height={220}
            yMin={0}
            yMax="auto"
            formatY={(v) => `${Math.round(v)}`}
          />
        </article>
      </section>

      <article className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)]">
        <div className="flex items-center justify-between border-b border-[var(--border-hairline)] px-5 py-3.5">
          <h2 className="font-display text-sm font-semibold text-[var(--text-primary)]">Mounted filesystems</h2>
          <span className="font-mono text-xs tabular-nums text-[var(--text-muted)]">
            {latest.disk.filesystems.length} mounts
          </span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[var(--border-hairline)] text-[var(--text-muted)]">
              <tr>
                <th className="py-2.5 pl-5 pr-3 font-medium">Mount point</th>
                <th className="px-3 py-2.5 font-medium">Filesystem</th>
                <th className="px-3 py-2.5 font-medium">Utilization</th>
                <th className="px-3 py-2.5 text-right font-medium">Used</th>
                <th className="px-3 py-2.5 text-right font-medium">Available</th>
                <th className="py-2.5 pl-3 pr-5 text-right font-medium">Total</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-hairline)]">
              {latest.disk.filesystems.map((fsItem) => {
                const barColor =
                  fsItem.usedPercent >= 90 ? c.red : fsItem.usedPercent >= 75 ? c.orange : fsItem.usedPercent >= 50 ? c.yellow : c.green;
                return (
                  <tr key={`${fsItem.filesystem}-${fsItem.mountpoint}`} className="transition-colors hover:bg-[var(--bg-elevated)]/60">
                    <td className="py-3 pl-5 pr-3 font-mono font-medium text-[var(--text-primary)]">{fsItem.mountpoint}</td>
                    <td className="px-3 py-3 font-mono text-[var(--text-muted)]">{fsItem.filesystem}</td>
                    <td className="min-w-[180px] px-3 py-3">
                      <div className="flex items-center gap-3">
                        <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-[var(--bg-elevated)]">
                          <div
                            className="h-full rounded-full transition-[width] duration-300"
                            style={{ width: `${Math.max(1, fsItem.usedPercent)}%`, backgroundColor: barColor }}
                          />
                        </div>
                        <span className="w-12 text-right font-mono tabular-nums text-[var(--text-secondary)]">
                          {fsItem.usedPercent.toFixed(fsItem.usedPercent < 1 && fsItem.usedPercent > 0 ? 2 : 1)}%
                        </span>
                      </div>
                    </td>
                    <td className="px-3 py-3 text-right font-mono tabular-nums text-[var(--text-secondary)]">
                      {formatBytes(fsItem.usedBytes, 1)}
                    </td>
                    <td className="px-3 py-3 text-right font-mono tabular-nums text-[var(--text-muted)]">
                      {formatBytes(fsItem.availableBytes, 1)}
                    </td>
                    <td className="py-3 pl-3 pr-5 text-right font-mono tabular-nums text-[var(--text-primary)]">
                      {formatBytes(fsItem.totalBytes, 1)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </article>
    </div>
  );
}

interface NetworkViewProps {
  latest: TelemetrySample;
  history: CompactHistoryPoint[];
  rules: AlertRule[];
  theme: ThemeMode;
}

export function NetworkView({ latest, history, rules, theme }: NetworkViewProps) {
  const c = getThemeColors(theme);
  const timestamps = useMemo(() => history.map((p) => p.t), [history]);
  const netRx = useMemo(() => history.map((p) => p.netRxBps), [history]);
  const netTx = useMemo(() => history.map((p) => p.netTxBps), [history]);
  const rxPps = useMemo(() => history.map((p) => p.netRxPps), [history]);
  const txPps = useMemo(() => history.map((p) => p.netTxPps), [history]);

  const netThresholds = useMemo(() => {
    const rxRule = rules.find((r) => r.enabled && r.metric === 'netRxBps');
    const txRule = rules.find((r) => r.enabled && r.metric === 'netTxBps');
    return {
      rx: rxRule ? rxRule.threshold * 1024 : undefined,
      tx: txRule ? txRule.threshold * 1024 : undefined,
    };
  }, [rules]);

  return (
    <div className="space-y-6">
      <section className="grid grid-cols-2 divide-x divide-[var(--border-hairline)] rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] md:grid-cols-4">
        <div className="p-5">
          <p className="text-xs font-medium" style={{ color: 'var(--c-green)' }}>Inbound (RX)</p>
          <p className="mt-1 font-mono text-2xl font-semibold tabular-nums" style={{ color: 'var(--c-green)' }}>
            {formatRate(latest.network.rxBps)}
          </p>
          <p className="mt-0.5 text-xs tabular-nums text-[var(--text-muted)]">
            Total {formatBytes(latest.network.totalRxBytes, 1)}
          </p>
        </div>
        <div className="p-5">
          <p className="text-xs font-medium" style={{ color: 'var(--c-red)' }}>Outbound (TX)</p>
          <p className="mt-1 font-mono text-2xl font-semibold tabular-nums" style={{ color: 'var(--c-red)' }}>
            {formatRate(latest.network.txBps)}
          </p>
          <p className="mt-0.5 text-xs tabular-nums text-[var(--text-muted)]">
            Total {formatBytes(latest.network.totalTxBytes, 1)}
          </p>
        </div>
        <div className="border-t border-[var(--border-hairline)] p-5 md:border-t-0">
          <p className="text-xs text-[var(--text-muted)]">Packet rate</p>
          <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-[var(--text-primary)]">
            {Math.round(latest.network.packetsRxPerSec + latest.network.packetsTxPerSec)}/s
          </p>
          <p className="mt-0.5 text-xs tabular-nums text-[var(--text-muted)]">
            RX {latest.network.packetsRxPerSec.toFixed(0)} · TX {latest.network.packetsTxPerSec.toFixed(0)}
          </p>
        </div>
        <div className="border-t border-[var(--border-hairline)] p-5 md:border-t-0">
          <p className="text-xs text-[var(--text-muted)]">Errors / drops</p>
          <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-[var(--text-primary)]">
            {latest.network.errorsTotal} / {latest.network.dropsTotal}
          </p>
          <p className="mt-0.5 text-xs text-[var(--text-muted)]">
            Primary {latest.network.primaryInterface}
          </p>
        </div>
      </section>

      <article className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-5">
        <div className="mb-3">
          <h2 className="font-display text-sm font-semibold text-[var(--text-primary)]">Bidirectional throughput oscilloscope</h2>
          <p className="text-xs text-[var(--text-muted)]">Download streams above zero baseline; upload mirrors below zero</p>
        </div>
        <ButterflyNetworkChart
          theme={theme}
          timestamps={timestamps}
          rxValues={netRx}
          txValues={netTx}
          height={250}
          thresholds={netThresholds}
        />
      </article>

      <article className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-5">
        <h2 className="mb-1 font-display text-sm font-semibold text-[var(--text-primary)]">Packet cadence</h2>
        <p className="mb-4 text-xs text-[var(--text-muted)]">Non-loopback packets received and transmitted per second</p>
        <OscilloscopeChart
          theme={theme}
          timestamps={timestamps}
          series={[
            { id: 'rx-pps', label: 'RX packets/s', color: c.green, values: rxPps, fillAlpha: 0.14, lineWidth: 1.6 },
            { id: 'tx-pps', label: 'TX packets/s', color: c.red, values: txPps, fillAlpha: 0.1, lineWidth: 1.6 },
          ]}
          height={190}
          yMin={0}
          yMax="auto"
          formatY={(v) => `${Math.round(v)}`}
        />
      </article>

      <article className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)]">
        <div className="border-b border-[var(--border-hairline)] px-5 py-3.5">
          <h2 className="font-display text-sm font-semibold text-[var(--text-primary)]">Network interfaces</h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[var(--border-hairline)] text-[var(--text-muted)]">
              <tr>
                <th className="py-2.5 pl-5 pr-3 font-medium">Interface</th>
                <th className="px-3 py-2.5 text-right font-medium">RX rate</th>
                <th className="px-3 py-2.5 text-right font-medium">TX rate</th>
                <th className="px-3 py-2.5 text-right font-medium">RX total</th>
                <th className="px-3 py-2.5 text-right font-medium">TX total</th>
                <th className="px-3 py-2.5 text-right font-medium">Packets</th>
                <th className="py-2.5 pl-3 pr-5 text-right font-medium">Err / Drop</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-hairline)]">
              {latest.network.interfaces.map((nic) => (
                <tr key={nic.name} className="transition-colors hover:bg-[var(--bg-elevated)]/60">
                  <td className="py-3 pl-5 pr-3 font-mono font-medium text-[var(--text-primary)]">
                    {nic.name}
                    {nic.isLoopback && <span className="ml-2 font-sans text-[11px] font-normal text-[var(--text-muted)]">loopback</span>}
                  </td>
                  <td className="px-3 py-3 text-right font-mono tabular-nums" style={{ color: 'var(--c-green)' }}>
                    {formatRate(nic.rxBps)}
                  </td>
                  <td className="px-3 py-3 text-right font-mono tabular-nums" style={{ color: 'var(--c-red)' }}>
                    {formatRate(nic.txBps)}
                  </td>
                  <td className="px-3 py-3 text-right font-mono tabular-nums text-[var(--text-secondary)]">
                    {formatBytes(nic.rxBytes, 1)}
                  </td>
                  <td className="px-3 py-3 text-right font-mono tabular-nums text-[var(--text-secondary)]">
                    {formatBytes(nic.txBytes, 1)}
                  </td>
                  <td className="px-3 py-3 text-right font-mono tabular-nums text-[var(--text-muted)]">
                    {formatCompactNumber(nic.rxPackets + nic.txPackets)}
                  </td>
                  <td className="py-3 pl-3 pr-5 text-right font-mono tabular-nums text-[var(--text-muted)]">
                    {nic.rxErrors + nic.txErrors} / {nic.rxDrops + nic.txDrops}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </article>
    </div>
  );
}

interface ProcessesViewProps {
  processes: ProcessInfo[];
}

type ProcSortKey = 'pid' | 'cpuPercent' | 'memPercent' | 'rssBytes' | 'threads' | 'command';

export function ProcessesView({ processes }: ProcessesViewProps) {
  const [query, setQuery] = useState('');
  const [sortKey, setSortKey] = useState<ProcSortKey>('cpuPercent');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');

  const handleSort = (key: ProcSortKey) => {
    if (sortKey === key) setSortDir((d) => (d === 'desc' ? 'asc' : 'desc'));
    else {
      setSortKey(key);
      setSortDir(key === 'command' || key === 'pid' ? 'asc' : 'desc');
    }
  };

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = q
      ? processes.filter(
          (p) =>
            p.command.toLowerCase().includes(q) ||
            p.user.toLowerCase().includes(q) ||
            String(p.pid).includes(q),
        )
      : [...processes];
    list.sort((a, b) => {
      const av = a[sortKey];
      const bv = b[sortKey];
      const cmp = typeof av === 'string' && typeof bv === 'string' ? av.localeCompare(bv) : Number(av) - Number(bv);
      return sortDir === 'asc' ? cmp : -cmp;
    });
    return list;
  }, [processes, query, sortKey, sortDir]);

  const SortIcon = ({ col }: { col: ProcSortKey }) => {
    if (sortKey !== col) return null;
    return sortDir === 'asc' ? (
      <ArrowUp className="inline h-3 w-3 text-[var(--c-blue)]" />
    ) : (
      <ArrowDown className="inline h-3 w-3 text-[var(--c-blue)]" />
    );
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="relative w-full max-w-sm">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--text-muted)]" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter by command, user, or PID…"
            className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] py-2 pl-9 pr-3 text-sm text-[var(--text-primary)] placeholder-[var(--text-muted)] focus:border-[var(--c-blue)] focus:outline-none"
          />
        </div>
        <p className="text-xs tabular-nums text-[var(--text-muted)]">
          Showing {filtered.length} of {processes.length} processes
        </p>
      </div>

      <article className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)]">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[var(--border-hairline)] text-[var(--text-muted)]">
              <tr>
                <th className="py-3 pl-5 pr-3 font-medium">
                  <button type="button" onClick={() => handleSort('pid')} className="inline-flex items-center gap-1 hover:text-[var(--text-primary)]">
                    PID <SortIcon col="pid" />
                  </button>
                </th>
                <th className="px-3 py-3 font-medium">User</th>
                <th className="px-3 py-3 font-medium">State</th>
                <th className="px-3 py-3 text-right font-medium">
                  <button type="button" onClick={() => handleSort('cpuPercent')} className="inline-flex items-center gap-1 hover:text-[var(--text-primary)]">
                    CPU <SortIcon col="cpuPercent" />
                  </button>
                </th>
                <th className="px-3 py-3 text-right font-medium">
                  <button type="button" onClick={() => handleSort('memPercent')} className="inline-flex items-center gap-1 hover:text-[var(--text-primary)]">
                    MEM <SortIcon col="memPercent" />
                  </button>
                </th>
                <th className="px-3 py-3 text-right font-medium">
                  <button type="button" onClick={() => handleSort('rssBytes')} className="inline-flex items-center gap-1 hover:text-[var(--text-primary)]">
                    RSS <SortIcon col="rssBytes" />
                  </button>
                </th>
                <th className="px-3 py-3 text-right font-medium">
                  <button type="button" onClick={() => handleSort('threads')} className="inline-flex items-center gap-1 hover:text-[var(--text-primary)]">
                    Threads <SortIcon col="threads" />
                  </button>
                </th>
                <th className="px-3 py-3 text-right font-medium">Elapsed</th>
                <th className="py-3 pl-3 pr-5 font-medium">
                  <button type="button" onClick={() => handleSort('command')} className="inline-flex items-center gap-1 hover:text-[var(--text-primary)]">
                    Command <SortIcon col="command" />
                  </button>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-hairline)]">
              {filtered.map((proc) => (
                <tr key={proc.pid} className="transition-colors hover:bg-[var(--bg-elevated)]/60">
                  <td className="py-2.5 pl-5 pr-3 font-mono tabular-nums text-[var(--text-muted)]">{proc.pid}</td>
                  <td className="px-3 py-2.5 text-[var(--text-secondary)]">{proc.user}</td>
                  <td className="px-3 py-2.5 font-mono text-[var(--text-muted)]">{proc.state}</td>
                  <td className="px-3 py-2.5 text-right font-mono tabular-nums" style={{ color: 'var(--c-blue)' }}>
                    {proc.cpuPercent.toFixed(1)}%
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono tabular-nums" style={{ color: 'var(--c-yellow)' }}>
                    {proc.memPercent.toFixed(1)}%
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono tabular-nums text-[var(--text-secondary)]">
                    {formatBytes(proc.rssBytes, 0)}
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono tabular-nums text-[var(--text-muted)]">{proc.threads}</td>
                  <td className="px-3 py-2.5 text-right font-mono tabular-nums text-[var(--text-muted)]">{proc.elapsed}</td>
                  <td className="max-w-[360px] truncate py-2.5 pl-3 pr-5 font-mono text-[var(--text-primary)]" title={proc.command}>
                    {proc.command}
                  </td>
                </tr>
              ))}
              {filtered.length === 0 && (
                <tr>
                  <td colSpan={9} className="px-5 py-10 text-center text-[var(--text-muted)]">
                    No processes match your filter.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </article>
    </div>
  );
}
