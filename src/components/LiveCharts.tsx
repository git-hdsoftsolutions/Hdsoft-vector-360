import { useEffect, useRef, useState } from 'react';
import type { AlertSeverity, ThemeMode } from '../../shared/telemetry';
import { formatRate, formatTimeShort } from '../utils/format';

export interface ChartSeries {
  id: string;
  label: string;
  color: string;
  fillAlpha?: number;
  lineWidth?: number;
  values: number[];
  dashed?: boolean;
}

export interface ThresholdLine {
  value: number;
  label: string;
  severity: AlertSeverity;
}

function getCanvasPalette(theme: ThemeMode) {
  if (theme === 'light') {
    return {
      grid: 'rgba(15, 23, 42, 0.09)',
      axis: '#CBD5E1',
      tickText: '#475569',
      labelBg: '#FFFFFF',
      crosshair: 'rgba(15, 23, 42, 0.3)',
      dotBorder: '#FFFFFF',
      track: '#E2E8F0',
      warn: '#CA8A04',
      crit: '#DC2626',
      rx: '#16A34A',
      tx: '#DC2626',
    };
  }
  return {
    grid: 'rgba(148, 163, 184, 0.11)',
    axis: '#2C3B57',
    tickText: '#7B8BA5',
    labelBg: '#0F1522',
    crosshair: 'rgba(241, 245, 249, 0.35)',
    dotBorder: '#080B12',
    track: '#1E2A3F',
    warn: '#EAB308',
    crit: '#EF4444',
    rx: '#22C55E',
    tx: '#EF4444',
  };
}

function findNearestIndex(timestamps: number[], targetTs: number): number {
  if (timestamps.length === 0) return -1;
  let lo = 0;
  let hi = timestamps.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (timestamps[mid] < targetTs) lo = mid + 1;
    else hi = mid;
  }
  if (lo > 0 && Math.abs(timestamps[lo - 1] - targetTs) < Math.abs(timestamps[lo] - targetTs)) {
    return lo - 1;
  }
  return lo;
}

function drawSmoothPath(ctx: CanvasRenderingContext2D, pts: { x: number; y: number }[]) {
  if (pts.length === 0) return;
  ctx.moveTo(pts[0].x, pts[0].y);
  if (pts.length === 1) return;
  if (pts.length === 2) {
    ctx.lineTo(pts[1].x, pts[1].y);
    return;
  }
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[Math.min(pts.length - 1, i + 2)];
    const cp1x = p1.x + (p2.x - p0.x) / 6;
    const cp1y = p1.y + (p2.y - p0.y) / 6;
    const cp2x = p2.x - (p3.x - p1.x) / 6;
    const cp2y = p2.y - (p3.y - p1.y) / 6;
    ctx.bezierCurveTo(cp1x, cp1y, cp2x, cp2y, p2.x, p2.y);
  }
}

interface OscilloscopeChartProps {
  timestamps: number[];
  series: ChartSeries[];
  theme: ThemeMode;
  height?: number;
  yMin?: number;
  yMax?: number | 'auto';
  formatY?: (value: number) => string;
  thresholds?: ThresholdLine[];
  hoverTimestamp?: number | null;
  onHoverTimestamp?: (ts: number | null) => void;
  showLegend?: boolean;
  emptyText?: string;
}

export function OscilloscopeChart({
  timestamps,
  series,
  theme,
  height = 200,
  yMin = 0,
  yMax = 100,
  formatY = (v) => `${v.toFixed(0)}%`,
  thresholds = [],
  hoverTimestamp = null,
  onHoverTimestamp,
  showLegend = true,
  emptyText = 'Waiting for live telemetry…',
}: OscilloscopeChartProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [width, setWidth] = useState(600);
  const [localHoverTs, setLocalHoverTs] = useState<number | null>(null);

  const activeHoverTs = onHoverTimestamp ? hoverTimestamp : localHoverTs;
  const setHover = (ts: number | null) => {
    if (onHoverTimestamp) onHoverTimestamp(ts);
    else setLocalHoverTs(ts);
  };

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        if (entry.contentRect.width > 0) setWidth(Math.floor(entry.contentRect.width));
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const hoverIdx = activeHoverTs !== null ? findNearestIndex(timestamps, activeHoverTs) : -1;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || width <= 0) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(height * dpr);

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const pal = getCanvasPalette(theme);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    const padLeft = 54;
    const padRight = 14;
    const padTop = 14;
    const padBottom = 26;
    const plotW = Math.max(10, width - padLeft - padRight);
    const plotH = Math.max(10, height - padTop - padBottom);

    let resolvedMax = typeof yMax === 'number' ? yMax : 10;
    if (yMax === 'auto') {
      let peak = 0;
      for (const s of series) {
        for (const v of s.values) if (v > peak) peak = v;
      }
      for (const th of thresholds) {
        if (th.value > peak && th.value < peak * 4) peak = th.value * 1.15;
      }
      resolvedMax = peak <= 0 ? 1024 : peak * 1.2;
    }
    const span = Math.max(0.0001, resolvedMax - yMin);

    const ticks = 4;
    ctx.font = '11px "JetBrains Mono", ui-monospace, monospace';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (let i = 0; i <= ticks; i++) {
      const ratio = i / ticks;
      const y = padTop + plotH - ratio * plotH;
      const val = yMin + ratio * span;
      ctx.strokeStyle = i === 0 ? pal.axis : pal.grid;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(padLeft, Math.round(y) + 0.5);
      ctx.lineTo(width - padRight, Math.round(y) + 0.5);
      ctx.stroke();
      ctx.fillStyle = pal.tickText;
      ctx.fillText(formatY(val), padLeft - 8, y);
    }

    if (timestamps.length < 2) {
      ctx.fillStyle = pal.tickText;
      ctx.font = '12px "DM Sans", system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(emptyText, padLeft + plotW / 2, padTop + plotH / 2);
      return;
    }

    const tStart = timestamps[0];
    const tEnd = timestamps[timestamps.length - 1];
    const tSpan = Math.max(1, tEnd - tStart);

    const xTicks = Math.max(3, Math.min(6, Math.floor(plotW / 115)));
    ctx.textBaseline = 'top';
    ctx.fillStyle = pal.tickText;
    ctx.font = '10px "JetBrains Mono", ui-monospace, monospace';
    for (let i = 0; i < xTicks; i++) {
      const ratio = i / (xTicks - 1);
      const x = padLeft + ratio * plotW;
      const ts = tStart + ratio * tSpan;
      if (i === 0) ctx.textAlign = 'left';
      else if (i === xTicks - 1) ctx.textAlign = 'right';
      else ctx.textAlign = 'center';
      ctx.fillText(formatTimeShort(ts), x, padTop + plotH + 8);
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(padLeft, padTop - 2, plotW, plotH + 4);
    ctx.clip();

    for (const s of series) {
      const len = Math.min(timestamps.length, s.values.length);
      if (len < 2) continue;
      const pts: { x: number; y: number }[] = [];
      for (let i = 0; i < len; i++) {
        const x = padLeft + ((timestamps[i] - tStart) / tSpan) * plotW;
        const clamped = Math.max(yMin, Math.min(resolvedMax, s.values[i]));
        const y = padTop + plotH - ((clamped - yMin) / span) * plotH;
        pts.push({ x, y });
      }

      if ((s.fillAlpha ?? 0.16) > 0 && !s.dashed) {
        const grad = ctx.createLinearGradient(0, padTop, 0, padTop + plotH);
        grad.addColorStop(0, hexToRgba(s.color, s.fillAlpha ?? (theme === 'light' ? 0.2 : 0.18)));
        grad.addColorStop(1, hexToRgba(s.color, 0.01));
        ctx.beginPath();
        drawSmoothPath(ctx, pts);
        ctx.lineTo(pts[pts.length - 1].x, padTop + plotH);
        ctx.lineTo(pts[0].x, padTop + plotH);
        ctx.closePath();
        ctx.fillStyle = grad;
        ctx.fill();
      }

      ctx.beginPath();
      if (s.dashed) ctx.setLineDash([4, 4]);
      else ctx.setLineDash([]);
      drawSmoothPath(ctx, pts);
      ctx.strokeStyle = s.color;
      ctx.lineWidth = s.lineWidth ?? 1.85;
      ctx.lineJoin = 'round';
      ctx.stroke();
      ctx.setLineDash([]);
    }

    for (const th of thresholds) {
      if (th.value < yMin || th.value > resolvedMax) continue;
      const y = Math.round(padTop + plotH - ((th.value - yMin) / span) * plotH) + 0.5;
      const color = th.severity === 'critical' ? pal.crit : pal.warn;
      ctx.save();
      ctx.setLineDash([5, 4]);
      ctx.strokeStyle = hexToRgba(color, 0.8);
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.moveTo(padLeft, y);
      ctx.lineTo(width - padRight, y);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.font = '10px "JetBrains Mono", ui-monospace, monospace';
      const labelW = ctx.measureText(th.label).width + 8;
      ctx.fillStyle = pal.labelBg;
      ctx.fillRect(width - padRight - labelW - 2, y - 9, labelW, 14);
      ctx.fillStyle = color;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText(th.label, width - padRight - 6, y - 2);
      ctx.restore();
    }

    ctx.restore();

    if (hoverIdx >= 0 && hoverIdx < timestamps.length) {
      const cx = padLeft + ((timestamps[hoverIdx] - tStart) / tSpan) * plotW;
      ctx.strokeStyle = pal.crosshair;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(Math.round(cx) + 0.5, padTop);
      ctx.lineTo(Math.round(cx) + 0.5, padTop + plotH);
      ctx.stroke();

      for (const s of series) {
        const val = s.values[hoverIdx];
        if (val === undefined) continue;
        const clamped = Math.max(yMin, Math.min(resolvedMax, val));
        const cy = padTop + plotH - ((clamped - yMin) / span) * plotH;
        ctx.beginPath();
        ctx.arc(cx, cy, 3.5, 0, Math.PI * 2);
        ctx.fillStyle = s.color;
        ctx.fill();
        ctx.strokeStyle = pal.dotBorder;
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }
    }
  }, [width, height, theme, timestamps, series, yMin, yMax, thresholds, hoverIdx, formatY, emptyText]);

  const handlePointerMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (timestamps.length < 2) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const padLeft = 54;
    const padRight = 14;
    const plotW = Math.max(10, rect.width - padLeft - padRight);
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left - padLeft) / plotW));
    setHover(timestamps[0] + ratio * (timestamps[timestamps.length - 1] - timestamps[0]));
  };

  return (
    <div ref={containerRef} className="w-full select-none">
      {showLegend && (
        <div className="mb-2 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-xs">
          <div className="flex flex-wrap items-center gap-4">
            {series.map((s) => {
              const displayIdx = hoverIdx >= 0 ? hoverIdx : s.values.length - 1;
              const val = displayIdx >= 0 ? s.values[displayIdx] : 0;
              return (
                <div key={s.id} className="flex items-center gap-1.5">
                  <span className="inline-block h-2 w-2 rounded-xs shrink-0" style={{ backgroundColor: s.color }} />
                  <span className="text-[var(--text-muted)]">{s.label}</span>
                  <span className="font-mono tabular-nums text-[var(--text-primary)]">{formatY(val)}</span>
                </div>
              );
            })}
          </div>
          {hoverIdx >= 0 && timestamps[hoverIdx] && (
            <span className="font-mono text-[11px] tabular-nums text-[var(--text-muted)]">
              {formatTimeShort(timestamps[hoverIdx])}
            </span>
          )}
        </div>
      )}
      <canvas
        ref={canvasRef}
        style={{ width: '100%', height: `${height}px` }}
        className="block cursor-crosshair"
        onMouseMove={handlePointerMove}
        onMouseLeave={() => setHover(null)}
      />
    </div>
  );
}

interface ButterflyNetworkChartProps {
  timestamps: number[];
  rxValues: number[];
  txValues: number[];
  theme: ThemeMode;
  height?: number;
  thresholds?: { rx?: number; tx?: number };
  hoverTimestamp?: number | null;
  onHoverTimestamp?: (ts: number | null) => void;
}

export function ButterflyNetworkChart({
  timestamps,
  rxValues,
  txValues,
  theme,
  height = 200,
  thresholds,
  hoverTimestamp = null,
  onHoverTimestamp,
}: ButterflyNetworkChartProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [width, setWidth] = useState(600);
  const [localHoverTs, setLocalHoverTs] = useState<number | null>(null);

  const activeHoverTs = onHoverTimestamp ? hoverTimestamp : localHoverTs;
  const setHover = (ts: number | null) => {
    if (onHoverTimestamp) onHoverTimestamp(ts);
    else setLocalHoverTs(ts);
  };

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        if (entry.contentRect.width > 0) setWidth(Math.floor(entry.contentRect.width));
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const hoverIdx = activeHoverTs !== null ? findNearestIndex(timestamps, activeHoverTs) : -1;
  const pal = getCanvasPalette(theme);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || width <= 0) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(height * dpr);

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const p = getCanvasPalette(theme);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    const padLeft = 68;
    const padRight = 14;
    const padTop = 12;
    const padBottom = 26;
    const plotW = Math.max(10, width - padLeft - padRight);
    const plotH = Math.max(10, height - padTop - padBottom);
    const midY = padTop + plotH / 2;
    const halfH = plotH / 2;

    let maxVal = 1024;
    for (const v of rxValues) if (v > maxVal) maxVal = v;
    for (const v of txValues) if (v > maxVal) maxVal = v;
    maxVal = maxVal * 1.2;

    ctx.font = '10px "JetBrains Mono", ui-monospace, monospace';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (const frac of [1, 0.5, 0, -0.5, -1]) {
      const y = midY - frac * halfH;
      ctx.strokeStyle = frac === 0 ? p.axis : p.grid;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(padLeft, Math.round(y) + 0.5);
      ctx.lineTo(width - padRight, Math.round(y) + 0.5);
      ctx.stroke();

      ctx.fillStyle = p.tickText;
      if (frac === 0) ctx.fillText('0', padLeft - 8, y);
      else ctx.fillText(`${frac > 0 ? '↓ ' : '↑ '}${formatRate(Math.abs(frac) * maxVal)}`, padLeft - 8, y);
    }

    if (timestamps.length < 2) {
      ctx.fillStyle = p.tickText;
      ctx.font = '12px "DM Sans", system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('Waiting for network telemetry…', padLeft + plotW / 2, midY - 12);
      return;
    }

    const tStart = timestamps[0];
    const tEnd = timestamps[timestamps.length - 1];
    const tSpan = Math.max(1, tEnd - tStart);

    const xTicks = Math.max(3, Math.min(6, Math.floor(plotW / 120)));
    ctx.fillStyle = p.tickText;
    ctx.textBaseline = 'top';
    for (let i = 0; i < xTicks; i++) {
      const ratio = i / (xTicks - 1);
      const x = padLeft + ratio * plotW;
      const ts = tStart + ratio * tSpan;
      if (i === 0) ctx.textAlign = 'left';
      else if (i === xTicks - 1) ctx.textAlign = 'right';
      else ctx.textAlign = 'center';
      ctx.fillText(formatTimeShort(ts), x, padTop + plotH + 8);
    }

    const rxPts: { x: number; y: number }[] = [];
    const txPts: { x: number; y: number }[] = [];
    for (let i = 0; i < timestamps.length; i++) {
      const x = padLeft + ((timestamps[i] - tStart) / tSpan) * plotW;
      const rx = Math.min(maxVal, Math.max(0, rxValues[i] || 0));
      const tx = Math.min(maxVal, Math.max(0, txValues[i] || 0));
      rxPts.push({ x, y: midY - (rx / maxVal) * halfH });
      txPts.push({ x, y: midY + (tx / maxVal) * halfH });
    }

    const rxGrad = ctx.createLinearGradient(0, padTop, 0, midY);
    rxGrad.addColorStop(0, hexToRgba(p.rx, 0.28));
    rxGrad.addColorStop(1, hexToRgba(p.rx, 0.02));
    ctx.beginPath();
    drawSmoothPath(ctx, rxPts);
    ctx.lineTo(rxPts[rxPts.length - 1].x, midY);
    ctx.lineTo(rxPts[0].x, midY);
    ctx.closePath();
    ctx.fillStyle = rxGrad;
    ctx.fill();
    ctx.beginPath();
    drawSmoothPath(ctx, rxPts);
    ctx.strokeStyle = p.rx;
    ctx.lineWidth = 1.75;
    ctx.stroke();

    const txGrad = ctx.createLinearGradient(0, midY, 0, padTop + plotH);
    txGrad.addColorStop(0, hexToRgba(p.tx, 0.02));
    txGrad.addColorStop(1, hexToRgba(p.tx, 0.28));
    ctx.beginPath();
    drawSmoothPath(ctx, txPts);
    ctx.lineTo(txPts[txPts.length - 1].x, midY);
    ctx.lineTo(txPts[0].x, midY);
    ctx.closePath();
    ctx.fillStyle = txGrad;
    ctx.fill();
    ctx.beginPath();
    drawSmoothPath(ctx, txPts);
    ctx.strokeStyle = p.tx;
    ctx.lineWidth = 1.75;
    ctx.stroke();

    if (thresholds?.rx && thresholds.rx > 0 && thresholds.rx <= maxVal) {
      const y = Math.round(midY - (thresholds.rx / maxVal) * halfH) + 0.5;
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = hexToRgba(p.warn, 0.75);
      ctx.beginPath();
      ctx.moveTo(padLeft, y);
      ctx.lineTo(width - padRight, y);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    if (thresholds?.tx && thresholds.tx > 0 && thresholds.tx <= maxVal) {
      const y = Math.round(midY + (thresholds.tx / maxVal) * halfH) + 0.5;
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = hexToRgba(p.warn, 0.75);
      ctx.beginPath();
      ctx.moveTo(padLeft, y);
      ctx.lineTo(width - padRight, y);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    if (hoverIdx >= 0 && hoverIdx < timestamps.length) {
      const cx = padLeft + ((timestamps[hoverIdx] - tStart) / tSpan) * plotW;
      ctx.strokeStyle = p.crosshair;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(Math.round(cx) + 0.5, padTop);
      ctx.lineTo(Math.round(cx) + 0.5, padTop + plotH);
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(cx, rxPts[hoverIdx].y, 3.5, 0, Math.PI * 2);
      ctx.fillStyle = p.rx;
      ctx.fill();
      ctx.strokeStyle = p.dotBorder;
      ctx.lineWidth = 1.5;
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(cx, txPts[hoverIdx].y, 3.5, 0, Math.PI * 2);
      ctx.fillStyle = p.tx;
      ctx.fill();
      ctx.strokeStyle = p.dotBorder;
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
  }, [width, height, theme, timestamps, rxValues, txValues, hoverIdx, thresholds]);

  const handlePointerMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (timestamps.length < 2) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const padLeft = 68;
    const padRight = 14;
    const plotW = Math.max(10, rect.width - padLeft - padRight);
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left - padLeft) / plotW));
    setHover(timestamps[0] + ratio * (timestamps[timestamps.length - 1] - timestamps[0]));
  };

  const displayIdx = hoverIdx >= 0 ? hoverIdx : timestamps.length - 1;
  const rxNow = displayIdx >= 0 ? rxValues[displayIdx] || 0 : 0;
  const txNow = displayIdx >= 0 ? txValues[displayIdx] || 0 : 0;

  return (
    <div ref={containerRef} className="w-full select-none">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-xs">
        <div className="flex flex-wrap items-center gap-4">
          <div className="flex items-center gap-1.5">
            <span className="inline-block h-2 w-2 rounded-xs" style={{ backgroundColor: pal.rx }} />
            <span className="text-[var(--text-muted)]">Inbound (RX)</span>
            <span className="font-mono tabular-nums text-[var(--text-primary)]">{formatRate(rxNow)}</span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="inline-block h-2 w-2 rounded-xs" style={{ backgroundColor: pal.tx }} />
            <span className="text-[var(--text-muted)]">Outbound (TX)</span>
            <span className="font-mono tabular-nums text-[var(--text-primary)]">{formatRate(txNow)}</span>
          </div>
        </div>
        {hoverIdx >= 0 && timestamps[hoverIdx] && (
          <span className="font-mono text-[11px] tabular-nums text-[var(--text-muted)]">
            {formatTimeShort(timestamps[hoverIdx])}
          </span>
        )}
      </div>
      <canvas
        ref={canvasRef}
        style={{ width: '100%', height: `${height}px` }}
        className="block cursor-crosshair"
        onMouseMove={handlePointerMove}
        onMouseLeave={() => setHover(null)}
      />
    </div>
  );
}

interface MiniSparklineProps {
  values: number[];
  color: string;
  height?: number;
  yMax?: number;
}

export function MiniSparkline({ values, color, height = 34, yMax = 100 }: MiniSparklineProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [width, setWidth] = useState(140);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        if (entry.contentRect.width > 0) setWidth(Math.floor(entry.contentRect.width));
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || width <= 0) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(height * dpr);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    if (values.length < 2) return;
    const pts = values.map((v, i) => ({
      x: (i / (values.length - 1)) * width,
      y: height - 2 - (Math.min(yMax, Math.max(0, v)) / Math.max(1, yMax)) * (height - 4),
    }));

    const grad = ctx.createLinearGradient(0, 0, 0, height);
    grad.addColorStop(0, hexToRgba(color, 0.25));
    grad.addColorStop(1, hexToRgba(color, 0.0));
    ctx.beginPath();
    drawSmoothPath(ctx, pts);
    ctx.lineTo(width, height);
    ctx.lineTo(0, height);
    ctx.closePath();
    ctx.fillStyle = grad;
    ctx.fill();

    ctx.beginPath();
    drawSmoothPath(ctx, pts);
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }, [values, color, width, height, yMax]);

  return (
    <div ref={containerRef} className="w-full">
      <canvas ref={canvasRef} style={{ width: '100%', height: `${height}px` }} className="block" />
    </div>
  );
}

interface RadialArcGaugeProps {
  value: number;
  label: string;
  color: string;
  size?: number;
  sublabel?: string;
}

export function RadialArcGauge({ value, label, color, size = 78, sublabel }: RadialArcGaugeProps) {
  const clamped = Math.max(0, Math.min(100, value));
  const stroke = 5.5;
  const r = (size - stroke * 2) / 2;
  const cx = size / 2;
  const cy = size / 2;
  const circ = 2 * Math.PI * r;
  const sweep = circ * (240 / 360);
  const dashOffset = sweep - (clamped / 100) * sweep;

  return (
    <div className="relative inline-flex shrink-0 items-center justify-center" style={{ width: size, height: size }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="-rotate-[210deg]">
        <circle
          cx={cx}
          cy={cy}
          r={r}
          fill="none"
          stroke="var(--border-hairline)"
          strokeWidth={stroke}
          strokeDasharray={`${sweep} ${circ}`}
          strokeLinecap="round"
        />
        <circle
          cx={cx}
          cy={cy}
          r={r}
          fill="none"
          stroke={color}
          strokeWidth={stroke}
          strokeDasharray={`${sweep} ${circ}`}
          strokeDashoffset={dashOffset}
          strokeLinecap="round"
          className="transition-[stroke-dashoffset] duration-300 ease-out"
        />
      </svg>
      <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
        <span className="font-mono text-sm font-semibold tabular-nums text-[var(--text-primary)]">
          {clamped < 1 && clamped > 0 ? clamped.toFixed(1) : clamped.toFixed(0)}%
        </span>
        <span className="text-[10px] leading-tight text-[var(--text-muted)]">{sublabel ?? label}</span>
      </div>
    </div>
  );
}

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace('#', '');
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}
