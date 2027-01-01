import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCheck,
  Play,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import {
  ALERT_METRICS,
  type AlertEvent,
  type AlertMetricKey,
  type AlertOperator,
  type AlertRule,
  type AlertSeverity,
  type TelemetrySample,
} from '../../shared/telemetry';
import { formatRelativeTime, formatTimestampFull } from '../utils/format';

interface AlertsViewProps {
  latest: TelemetrySample | null;
  rules: AlertRule[];
  events: AlertEvent[];
  nodeName: string;
  onCreateRule: (input: Omit<AlertRule, 'id' | 'createdAt'>) => Promise<void>;
  onUpdateRule: (id: string, input: Partial<AlertRule>) => Promise<void>;
  onDeleteRule: (id: string) => Promise<void>;
  onTestRule: (id: string) => Promise<void>;
  onAckEvent: (id: string) => Promise<void>;
  onAckAll: () => Promise<void>;
  onClearEvents: () => Promise<void>;
}

function readCurrentMetric(sample: TelemetrySample, key: AlertMetricKey): number {
  switch (key) {
    case 'cpuPercent': return sample.cpu.percent;
    case 'memoryPercent': return sample.memory.usedPercent;
    case 'swapPercent': return sample.memory.swapPercent;
    case 'diskUsedPercent': return sample.disk.primaryUsedPercent;
    case 'diskReadBps': return sample.disk.readBps / 1024;
    case 'diskWriteBps': return sample.disk.writeBps / 1024;
    case 'netRxBps': return sample.network.rxBps / 1024;
    case 'netTxBps': return sample.network.txBps / 1024;
    case 'load1m': return sample.cpu.load1m;
  }
}

function metricUnit(key: AlertMetricKey): string {
  return ALERT_METRICS.find((m) => m.key === key)?.unit ?? '';
}

function metricLabel(key: AlertMetricKey): string {
  return ALERT_METRICS.find((m) => m.key === key)?.label ?? key;
}

export function AlertsView({
  latest,
  rules,
  events,
  nodeName,
  onCreateRule,
  onUpdateRule,
  onDeleteRule,
  onTestRule,
  onAckEvent,
  onAckAll,
  onClearEvents,
}: AlertsViewProps) {
  const [showBuilder, setShowBuilder] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const [name, setName] = useState('');
  const [metric, setMetric] = useState<AlertMetricKey>('cpuPercent');
  const [operator, setOperator] = useState<AlertOperator>('>=');
  const [threshold, setThreshold] = useState('80');
  const [durationSec, setDurationSec] = useState('5');
  const [cooldownSec, setCooldownSec] = useState('60');
  const [severity, setSeverity] = useState<AlertSeverity>('warning');
  const [description, setDescription] = useState('');
  const [eventFilter, setEventFilter] = useState<'all' | 'unack' | 'critical' | 'warning'>('all');

  const openCreate = () => {
    setEditingId(null);
    setName('');
    setMetric('cpuPercent');
    setOperator('>=');
    setThreshold('80');
    setDurationSec('5');
    setCooldownSec('60');
    setSeverity('warning');
    setDescription('');
    setFormError(null);
    setShowBuilder(true);
  };

  const openEdit = (rule: AlertRule) => {
    setEditingId(rule.id);
    setName(rule.name);
    setMetric(rule.metric);
    setOperator(rule.operator);
    setThreshold(String(rule.threshold));
    setDurationSec(String(rule.durationSec));
    setCooldownSec(String(rule.cooldownSec));
    setSeverity(rule.severity);
    setDescription(rule.description ?? '');
    setFormError(null);
    setShowBuilder(true);
  };

  const handleMetricChange = (next: AlertMetricKey) => {
    setMetric(next);
    const meta = ALERT_METRICS.find((m) => m.key === next);
    if (meta && !editingId) setThreshold(String(meta.defaultThreshold));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = name.trim();
    const numThreshold = Number(threshold);
    if (!trimmed) {
      setFormError('Enter a descriptive rule name.');
      return;
    }
    if (!Number.isFinite(numThreshold) || numThreshold < 0) {
      setFormError('Threshold must be a valid non-negative number.');
      return;
    }
    setSaving(true);
    setFormError(null);
    try {
      const payload = {
        name: trimmed,
        metric,
        operator,
        threshold: numThreshold,
        durationSec: Math.max(0, Math.round(Number(durationSec) || 0)),
        cooldownSec: Math.max(5, Math.round(Number(cooldownSec) || 60)),
        severity,
        enabled: true,
        description: description.trim() || undefined,
      };
      if (editingId) await onUpdateRule(editingId, payload);
      else await onCreateRule(payload);
      setShowBuilder(false);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Unable to save alert rule.');
    } finally {
      setSaving(false);
    }
  };

  const filteredEvents = useMemo(() => {
    return events.filter((e) => {
      if (eventFilter === 'unack') return !e.acknowledged;
      if (eventFilter === 'critical') return e.severity === 'critical';
      if (eventFilter === 'warning') return e.severity === 'warning';
      return true;
    });
  }, [events, eventFilter]);

  const unackCount = useMemo(() => events.filter((e) => !e.acknowledged).length, [events]);
  const enabledCount = useMemo(() => rules.filter((r) => r.enabled).length, [rules]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="text-xs text-[var(--text-muted)] tabular-nums">
          <span>{enabledCount} active {enabledCount === 1 ? 'rule' : 'rules'}</span>
          <span className="mx-2">·</span>
          <span>{unackCount} unacknowledged</span>
          {latest && (
            <>
              <span className="mx-2">·</span>
              <span>Live readings shown for {nodeName}</span>
            </>
          )}
        </div>
        <button
          type="button"
          onClick={openCreate}
          className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--c-blue)] px-4 py-2 text-xs font-semibold text-white transition-opacity hover:opacity-90 whitespace-nowrap shrink-0"
        >
          <Plus className="h-3.5 w-3.5" />
          New trigger rule
        </button>
      </div>

      {showBuilder && (
        <form
          onSubmit={handleSubmit}
          className="rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] p-5"
        >
          <div className="mb-4 flex items-center justify-between">
            <div>
              <h2 className="font-display text-sm font-semibold text-[var(--text-primary)]">
                {editingId ? 'Edit alert trigger' : 'Create custom alert trigger'}
              </h2>
              <p className="text-xs text-[var(--text-muted)]">
                Rules evaluate across all registered nodes and draw dashed threshold guides on charts.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowBuilder(false)}
              aria-label="Close builder"
              className="rounded-md p-1.5 text-[var(--text-muted)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-4">
            <label className="block md:col-span-2">
              <span className="mb-1.5 block text-xs font-medium text-[var(--text-secondary)]">Rule name</span>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Sustained CPU spike"
                className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-sm text-[var(--text-primary)] focus:border-[var(--c-blue)] focus:outline-none"
                required
              />
            </label>

            <label className="block">
              <span className="mb-1.5 block text-xs font-medium text-[var(--text-secondary)]">Metric</span>
              <select
                value={metric}
                onChange={(e) => handleMetricChange(e.target.value as AlertMetricKey)}
                className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-sm text-[var(--text-primary)] focus:border-[var(--c-blue)] focus:outline-none"
              >
                {ALERT_METRICS.map((m) => (
                  <option key={m.key} value={m.key}>
                    {m.label} {m.unit ? `(${m.unit})` : ''}
                  </option>
                ))}
              </select>
            </label>

            <label className="block">
              <span className="mb-1.5 block text-xs font-medium text-[var(--text-secondary)]">Severity</span>
              <select
                value={severity}
                onChange={(e) => setSeverity(e.target.value as AlertSeverity)}
                className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-sm text-[var(--text-primary)] focus:border-[var(--c-blue)] focus:outline-none"
              >
                <option value="warning">Warning (yellow)</option>
                <option value="critical">Critical (red)</option>
              </select>
            </label>

            <label className="block">
              <span className="mb-1.5 block text-xs font-medium text-[var(--text-secondary)]">Condition</span>
              <select
                value={operator}
                onChange={(e) => setOperator(e.target.value as AlertOperator)}
                className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 font-mono text-sm text-[var(--text-primary)] focus:border-[var(--c-blue)] focus:outline-none"
              >
                <option value=">=">&gt;= (greater or equal)</option>
                <option value=">">&gt; (greater than)</option>
                <option value="<=">&lt;= (less or equal)</option>
                <option value="<">&lt; (less than)</option>
              </select>
            </label>

            <label className="block">
              <span className="mb-1.5 block text-xs font-medium text-[var(--text-secondary)]">
                Threshold {metricUnit(metric) ? `(${metricUnit(metric)})` : ''}
              </span>
              <input
                type="number"
                step="any"
                min="0"
                value={threshold}
                onChange={(e) => setThreshold(e.target.value)}
                className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 font-mono text-sm tabular-nums text-[var(--text-primary)] focus:border-[var(--c-blue)] focus:outline-none"
                required
              />
              <span className="mt-1 block font-mono text-[11px] tabular-nums text-[var(--text-muted)]">
                Current: {latest ? `${readCurrentMetric(latest, metric).toFixed(1)} ${metricUnit(metric)}` : '—'}
              </span>
            </label>

            <label className="block">
              <span className="mb-1.5 block text-xs font-medium text-[var(--text-secondary)]">Hold duration (sec)</span>
              <input
                type="number"
                min="0"
                max="3600"
                value={durationSec}
                onChange={(e) => setDurationSec(e.target.value)}
                className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 font-mono text-sm tabular-nums text-[var(--text-primary)] focus:border-[var(--c-blue)] focus:outline-none"
              />
            </label>

            <label className="block">
              <span className="mb-1.5 block text-xs font-medium text-[var(--text-secondary)]">Cooldown (sec)</span>
              <input
                type="number"
                min="5"
                max="86400"
                value={cooldownSec}
                onChange={(e) => setCooldownSec(e.target.value)}
                className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 font-mono text-sm tabular-nums text-[var(--text-primary)] focus:border-[var(--c-blue)] focus:outline-none"
              />
            </label>

            <label className="block md:col-span-2 lg:col-span-4">
              <span className="mb-1.5 block text-xs font-medium text-[var(--text-secondary)]">Note (optional)</span>
              <input
                type="text"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Context shown when reviewing this trigger rule"
                className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-sm text-[var(--text-primary)] focus:border-[var(--c-blue)] focus:outline-none"
              />
            </label>
          </div>

          {formError && <p className="mt-3 text-xs" style={{ color: 'var(--c-red)' }}>{formError}</p>}

          <div className="mt-5 flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowBuilder(false)}
              className="rounded-lg border border-[var(--border-hairline)] px-4 py-2 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="rounded-lg bg-[var(--c-blue)] px-4 py-2 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-50"
            >
              {saving ? 'Saving…' : editingId ? 'Save changes' : 'Create rule'}
            </button>
          </div>
        </form>
      )}

      <article className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)]">
        <div className="border-b border-[var(--border-hairline)] px-5 py-3.5">
          <h2 className="font-display text-sm font-semibold text-[var(--text-primary)]">Configured trigger rules</h2>
        </div>
        <div className="divide-y divide-[var(--border-hairline)]">
          {rules.map((rule) => {
            const current = latest ? readCurrentMetric(latest, rule.metric) : null;
            const unit = metricUnit(rule.metric);
            const pctOfThreshold =
              current !== null && rule.threshold > 0 ? Math.min(100, (current / rule.threshold) * 100) : 0;
            const sevColor = rule.severity === 'critical' ? 'var(--c-red)' : 'var(--c-yellow)';
            return (
              <div
                key={rule.id}
                className="flex flex-wrap items-center justify-between gap-4 px-5 py-4 transition-colors hover:bg-[var(--bg-elevated)]/50"
              >
                <div className="min-w-[240px] flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => openEdit(rule)}
                      className="text-left text-sm font-medium text-[var(--text-primary)] hover:text-[var(--c-blue)] transition-colors"
                    >
                      {rule.name}
                    </button>
                    <span className="text-xs text-[var(--text-muted)]">·</span>
                    <span className="text-xs font-medium" style={{ color: sevColor }}>
                      {rule.severity === 'critical' ? 'Critical' : 'Warning'}
                    </span>
                    {!rule.enabled && (
                      <>
                        <span className="text-xs text-[var(--text-muted)]">·</span>
                        <span className="text-xs text-[var(--text-muted)]">Paused</span>
                      </>
                    )}
                  </div>
                  <p className="mt-1 font-mono text-xs tabular-nums text-[var(--text-secondary)]">
                    {metricLabel(rule.metric)} {rule.operator} {rule.threshold}
                    {unit} for {rule.durationSec}s · Cooldown {rule.cooldownSec}s
                  </p>
                  <div className="mt-2 flex items-center gap-3 max-w-xs">
                    <div className="h-1 flex-1 overflow-hidden rounded-full bg-[var(--bg-elevated)]">
                      <div
                        className="h-full rounded-full transition-[width] duration-300"
                        style={{
                          width: `${pctOfThreshold}%`,
                          backgroundColor: rule.enabled ? sevColor : 'var(--text-muted)',
                        }}
                      />
                    </div>
                    <span className="font-mono text-[11px] tabular-nums text-[var(--text-muted)]">
                      {current !== null ? `now ${current.toFixed(1)}${unit}` : 'no active node'}
                    </span>
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => onTestRule(rule.id)}
                    className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-hairline)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)] whitespace-nowrap shrink-0"
                  >
                    <Play className="h-3 w-3" />
                    Test
                  </button>
                  <button
                    type="button"
                    onClick={() => onUpdateRule(rule.id, { enabled: !rule.enabled })}
                    className={`rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                      rule.enabled
                        ? 'border-[var(--c-green)]/45 bg-[var(--c-green)]/12 text-[var(--c-green)]'
                        : 'border-[var(--border-hairline)] text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    {rule.enabled ? 'Enabled' : 'Paused'}
                  </button>
                  <button
                    type="button"
                    onClick={() => onDeleteRule(rule.id)}
                    aria-label={`Delete ${rule.name}`}
                    className="rounded-lg border border-[var(--border-hairline)] p-1.5 text-[var(--text-muted)] transition-colors hover:border-[var(--c-red)]/50 hover:text-[var(--c-red)]"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            );
          })}
          {rules.length === 0 && (
            <div className="px-5 py-10 text-center">
              <p className="text-sm text-[var(--text-muted)]">No alert triggers configured yet.</p>
              <button
                type="button"
                onClick={openCreate}
                className="mt-3 rounded-lg bg-[var(--c-blue)] px-4 py-2 text-xs font-semibold text-white"
              >
                Create first rule
              </button>
            </div>
          )}
        </div>
      </article>

      <article className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)]">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-hairline)] px-5 py-3.5">
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="font-display text-sm font-semibold text-[var(--text-primary)]">Incident log</h2>
            <div className="flex items-center gap-1 rounded-lg bg-[var(--bg-elevated)] p-0.5">
              {(['all', 'unack', 'critical', 'warning'] as const).map((tab) => (
                <button
                  key={tab}
                  type="button"
                  onClick={() => setEventFilter(tab)}
                  className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    eventFilter === tab
                      ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs'
                      : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {tab === 'all' ? 'All' : tab === 'unack' ? `Unread (${unackCount})` : tab === 'critical' ? 'Critical' : 'Warning'}
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {unackCount > 0 && (
              <button
                type="button"
                onClick={onAckAll}
                className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-hairline)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] whitespace-nowrap shrink-0"
              >
                <CheckCheck className="h-3.5 w-3.5" />
                Acknowledge all
              </button>
            )}
            {events.length > 0 && (
              <button
                type="button"
                onClick={onClearEvents}
                className="rounded-lg px-2.5 py-1.5 text-xs font-medium text-[var(--text-muted)] hover:text-[var(--c-red)] whitespace-nowrap shrink-0"
              >
                Clear log
              </button>
            )}
          </div>
        </div>

        <div className="divide-y divide-[var(--border-hairline)]">
          {filteredEvents.map((evt) => {
            const sevColor = evt.severity === 'critical' ? 'var(--c-red)' : 'var(--c-yellow)';
            return (
              <div
                key={evt.id}
                className={`flex flex-wrap items-center justify-between gap-4 px-5 py-3.5 ${
                  evt.acknowledged ? 'opacity-65' : ''
                }`}
              >
                <div className="flex items-start gap-3 min-w-0 flex-1">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" style={{ color: sevColor }} />
                  <div className="min-w-0">
                    <p className="text-sm text-[var(--text-primary)]">{evt.message}</p>
                    <p className="mt-0.5 font-mono text-[11px] tabular-nums text-[var(--text-muted)]">
                      {evt.severity === 'critical' ? 'Critical' : 'Warning'}
                      {evt.isTest ? ' · Test event' : ''}
                      {' · '}
                      {formatTimestampFull(evt.triggeredAt)} ({formatRelativeTime(evt.triggeredAt)})
                    </p>
                  </div>
                </div>
                <div className="shrink-0">
                  {evt.acknowledged ? (
                    <span className="inline-flex items-center gap-1 text-xs" style={{ color: 'var(--c-green)' }}>
                      <Check className="h-3.5 w-3.5" />
                      Acknowledged
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => onAckEvent(evt.id)}
                      className="rounded-lg border border-[var(--border-hairline)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-elevated)]"
                    >
                      Acknowledge
                    </button>
                  )}
                </div>
              </div>
            );
          })}
          {filteredEvents.length === 0 && (
            <div className="px-5 py-10 text-center text-sm text-[var(--text-muted)]">
              {events.length === 0
                ? 'No alert events have fired yet. Use "Test" on any rule to verify your alert flow.'
                : 'No alert events match this filter.'}
            </div>
          )}
        </div>
      </article>
    </div>
  );
}
