import { useMemo, useState } from 'react';
import { Download, FileJson, FileSpreadsheet, Check } from 'lucide-react';
import type { CompactHistoryPoint, ThemeMode, TimeRangeKey } from '../../shared/telemetry';
import { OscilloscopeChart } from './LiveCharts';
import { formatBytes, formatRate, formatTimeShort } from '../utils/format';

interface ExportViewProps {
  history: CompactHistoryPoint[];
  nodeId: string;
  nodeName: string;
  theme: ThemeMode;
}

type ExportSection = 'cpu' | 'memory' | 'disk' | 'network';

const RANGE_OPTIONS: { key: TimeRangeKey; label: string; ms: number | null }[] = [
  { key: '1m', label: 'Last 1 min', ms: 60_000 },
  { key: '5m', label: 'Last 5 min', ms: 300_000 },
  { key: '15m', label: 'Last 15 min', ms: 900_000 },
  { key: '1h', label: 'Last 1 hour', ms: 3_600_000 },
  { key: 'all', label: 'All recorded', ms: null },
];

const SECTION_META: { key: ExportSection; label: string; fields: string }[] = [
  { key: 'cpu', label: 'Processor', fields: 'cpu_percent, user, system, load 1m/5m/15m' },
  { key: 'memory', label: 'Memory', fields: 'memory_percent, used, cached, buffers, swap' },
  { key: 'disk', label: 'Storage', fields: 'read_bps, write_bps, read_ops, write_ops, used %' },
  { key: 'network', label: 'Network', fields: 'rx_bps, tx_bps, rx_pps, tx_pps' },
];

export function ExportView({ history, nodeId, nodeName, theme }: ExportViewProps) {
  const [range, setRange] = useState<TimeRangeKey>('all');
  const [stride, setStride] = useState(1);
  const [sections, setSections] = useState<Set<ExportSection>>(
    () => new Set<ExportSection>(['cpu', 'memory', 'disk', 'network']),
  );
  const [format, setFormat] = useState<'csv' | 'json'>('csv');
  const [downloading, setDownloading] = useState(false);

  const colors = theme === 'light'
    ? { blue: '#2563EB', yellow: '#CA8A04' }
    : { blue: '#3B82F6', yellow: '#EAB308' };

  const toggleSection = (key: ExportSection) => {
    setSections((prev) => {
      const next = new Set(prev);
      if (next.has(key)) {
        if (next.size > 1) next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
  };

  const filtered = useMemo(() => {
    const opt = RANGE_OPTIONS.find((r) => r.key === range);
    const base =
      opt && opt.ms !== null && history.length > 0
        ? history.filter((p) => p.t >= Date.now() - opt.ms!)
        : history;
    return base.filter((_, idx) => idx % stride === 0);
  }, [history, range, stride]);

  const timestamps = useMemo(() => filtered.map((p) => p.t), [filtered]);
  const cpuVals = useMemo(() => filtered.map((p) => p.cpu), [filtered]);
  const memVals = useMemo(() => filtered.map((p) => p.memPercent), [filtered]);

  const estimatedBytes = useMemo(() => {
    const perRow = format === 'csv' ? 45 + sections.size * 38 : 115 + sections.size * 115;
    return filtered.length * perRow;
  }, [filtered.length, format, sections.size]);

  const handleDownload = async (selectedFormat: 'csv' | 'json') => {
    setDownloading(true);
    try {
      const params = new URLSearchParams({
        nodeId,
        format: selectedFormat,
        range,
        stride: String(stride),
        sections: Array.from(sections).join(','),
      });
      const res = await fetch(`/api/export?${params.toString()}`);
      if (!res.ok) throw new Error('Export failed');
      const blob = await res.blob();
      const disp = res.headers.get('Content-Disposition') || '';
      const fileMatch = /filename="([^"]+)"/.exec(disp);
      const filename = fileMatch ? fileMatch[1] : `hdsoft-vector-360-${nodeId}-${range}.${selectedFormat}`;

      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } finally {
      setDownloading(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        <article className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-5 lg:col-span-5 space-y-5">
          <div>
            <h2 className="font-display text-sm font-semibold text-[var(--text-primary)]">
              Export telemetry for {nodeName}
            </h2>
            <p className="mt-1 text-xs text-[var(--text-muted)]">
              Download raw snapshots and hardware details from this node&apos;s rolling buffer (up to 3,600 points).
            </p>
          </div>

          <div>
            <p className="mb-2 text-xs font-medium text-[var(--text-secondary)]">Time window</p>
            <div className="flex flex-wrap gap-1.5">
              {RANGE_OPTIONS.map((opt) => (
                <button
                  key={opt.key}
                  type="button"
                  onClick={() => setRange(opt.key)}
                  className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    range === opt.key
                      ? 'border-[var(--c-blue)] bg-[var(--c-blue)]/12 text-[var(--c-blue)]'
                      : 'border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div>
            <p className="mb-2 text-xs font-medium text-[var(--text-secondary)]">Sampling resolution</p>
            <div className="flex flex-wrap gap-1.5">
              {[1, 2, 5, 10, 30, 60].map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => setStride(s)}
                  className={`rounded-lg border px-3 py-1.5 font-mono text-xs transition-colors whitespace-nowrap shrink-0 ${
                    stride === s
                      ? 'border-[var(--c-blue)] bg-[var(--c-blue)]/12 text-[var(--c-blue)]'
                      : 'border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {s}s
                </button>
              ))}
            </div>
          </div>

          <div>
            <p className="mb-2 text-xs font-medium text-[var(--text-secondary)]">Subsystems to include</p>
            <div className="divide-y divide-[var(--border-hairline)] rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)]">
              {SECTION_META.map((sec) => {
                const active = sections.has(sec.key);
                return (
                  <button
                    key={sec.key}
                    type="button"
                    onClick={() => toggleSection(sec.key)}
                    className="flex w-full items-center justify-between gap-3 px-3.5 py-2.5 text-left transition-colors hover:bg-[var(--bg-elevated)]"
                  >
                    <div className="min-w-0">
                      <p className="text-xs font-medium text-[var(--text-primary)]">{sec.label}</p>
                      <p className="truncate font-mono text-[11px] text-[var(--text-muted)]">{sec.fields}</p>
                    </div>
                    <span
                      className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border transition-colors ${
                        active ? 'border-[var(--c-blue)] bg-[var(--c-blue)] text-white' : 'border-[var(--border-strong)]'
                      }`}
                    >
                      {active && <Check className="h-3 w-3 stroke-[3]" />}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <p className="mb-2 text-xs font-medium text-[var(--text-secondary)]">File format</p>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setFormat('csv')}
                className={`flex items-center justify-center gap-2 rounded-lg border px-3 py-2 text-xs font-medium transition-colors ${
                  format === 'csv'
                    ? 'border-[var(--c-blue)] bg-[var(--c-blue)]/12 text-[var(--c-blue)]'
                    : 'border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                <FileSpreadsheet className="h-4 w-4" />
                CSV spreadsheet
              </button>
              <button
                type="button"
                onClick={() => setFormat('json')}
                className={`flex items-center justify-center gap-2 rounded-lg border px-3 py-2 text-xs font-medium transition-colors ${
                  format === 'json'
                    ? 'border-[var(--c-blue)] bg-[var(--c-blue)]/12 text-[var(--c-blue)]'
                    : 'border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                <FileJson className="h-4 w-4" />
                JSON archive
              </button>
            </div>
          </div>

          <div className="flex items-center justify-between border-t border-[var(--border-hairline)] pt-4 text-xs text-[var(--text-muted)] tabular-nums">
            <span>{filtered.length} rows selected</span>
            <span className="font-mono">~{formatBytes(estimatedBytes, 1)}</span>
          </div>

          <button
            type="button"
            disabled={downloading || filtered.length === 0}
            onClick={() => handleDownload(format)}
            className="flex w-full items-center justify-center gap-2 rounded-lg bg-[var(--c-blue)] px-4 py-2.5 text-sm font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-50"
          >
            <Download className="h-4 w-4" />
            {downloading ? 'Preparing file…' : `Download ${format.toUpperCase()}`}
          </button>
        </article>

        <article className="flex flex-col rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-5 lg:col-span-7">
          <div className="mb-4">
            <h2 className="font-display text-sm font-semibold text-[var(--text-primary)]">Selected window preview</h2>
            <p className="text-xs text-[var(--text-muted)] tabular-nums">
              {filtered.length > 0
                ? `${formatTimeShort(filtered[0].t)} → ${formatTimeShort(filtered[filtered.length - 1].t)} · ${filtered.length} points`
                : 'No telemetry recorded in this range yet.'}
            </p>
          </div>

          <OscilloscopeChart
            theme={theme}
            timestamps={timestamps}
            series={[
              { id: 'prev-cpu', label: 'CPU', color: colors.blue, values: cpuVals, fillAlpha: 0.14, lineWidth: 1.85 },
              { id: 'prev-mem', label: 'Memory', color: colors.yellow, values: memVals, fillAlpha: 0.1, lineWidth: 1.6 },
            ]}
            height={210}
            yMin={0}
            yMax={100}
            formatY={(v) => `${v.toFixed(0)}%`}
          />

          <div className="mt-5 flex-1 overflow-x-auto border-t border-[var(--border-hairline)] pt-4">
            <p className="mb-2 text-xs font-medium text-[var(--text-secondary)]">Latest rows preview</p>
            <table className="w-full text-left text-[11px]">
              <thead className="border-b border-[var(--border-hairline)] text-[var(--text-muted)]">
                <tr>
                  <th className="py-2 pr-3 font-medium">Time</th>
                  {sections.has('cpu') && <th className="px-2 py-2 text-right font-medium">CPU</th>}
                  {sections.has('cpu') && <th className="px-2 py-2 text-right font-medium">Load 1m</th>}
                  {sections.has('memory') && <th className="px-2 py-2 text-right font-medium">RAM</th>}
                  {sections.has('disk') && <th className="px-2 py-2 text-right font-medium">Disk R/W</th>}
                  {sections.has('network') && <th className="py-2 pl-2 text-right font-medium">Net RX/TX</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-hairline)] font-mono tabular-nums">
                {filtered.slice(-8).reverse().map((p) => (
                  <tr key={p.t}>
                    <td className="py-2 pr-3 text-[var(--text-muted)]">{formatTimeShort(p.t)}</td>
                    {sections.has('cpu') && <td className="px-2 py-2 text-right" style={{ color: 'var(--c-blue)' }}>{p.cpu.toFixed(1)}%</td>}
                    {sections.has('cpu') && <td className="px-2 py-2 text-right text-[var(--text-secondary)]">{p.load1m.toFixed(2)}</td>}
                    {sections.has('memory') && <td className="px-2 py-2 text-right" style={{ color: 'var(--c-yellow)' }}>{p.memPercent.toFixed(1)}%</td>}
                    {sections.has('disk') && (
                      <td className="px-2 py-2 text-right" style={{ color: 'var(--c-orange)' }}>
                        {formatRate(p.diskReadBps)} / {formatRate(p.diskWriteBps)}
                      </td>
                    )}
                    {sections.has('network') && (
                      <td className="py-2 pl-2 text-right">
                        <span style={{ color: 'var(--c-green)' }}>{formatRate(p.netRxBps)}</span> /{' '}
                        <span style={{ color: 'var(--c-red)' }}>{formatRate(p.netTxBps)}</span>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </article>
      </div>
    </div>
  );
}
