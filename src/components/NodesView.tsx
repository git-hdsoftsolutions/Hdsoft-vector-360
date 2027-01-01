import { useState } from 'react';
import {
  ArrowRight,
  Check,
  Copy,
  Download,
  KeyRound,
  Plus,
  Server,
  Trash2,
  X,
} from 'lucide-react';
import type { ManagedNodeSummary, NodeStatus } from '../../shared/telemetry';
import { buildAgentScriptSource } from '../../shared/agentScript';
import { formatBytes, formatRate, formatRelativeTime, formatUptime } from '../utils/format';

interface NodesViewProps {
  nodes: ManagedNodeSummary[];
  activeNodeId: string;
  localMonitorEnabled: boolean;
  onSelectNode: (nodeId: string) => void;
  onRegisterNode: (input: { name: string; role: string; location: string }) => Promise<{ node: ManagedNodeSummary; token: string }>;
  onRotateToken: (nodeId: string) => Promise<{ id: string; tokenPrefix: string; token: string }>;
  onDeleteNode: (nodeId: string) => Promise<void>;
  onToggleLocalMonitor: (enabled: boolean) => Promise<void>;
}

const STATUS_STYLE: Record<NodeStatus, { label: string; colorVar: string }> = {
  online: { label: 'Online', colorVar: 'var(--c-green)' },
  stale: { label: 'Delayed', colorVar: 'var(--c-yellow)' },
  offline: { label: 'Offline', colorVar: 'var(--c-red)' },
};

export function NodesView({
  nodes,
  activeNodeId,
  localMonitorEnabled,
  onSelectNode,
  onRegisterNode,
  onRotateToken,
  onDeleteNode,
  onToggleLocalMonitor,
}: NodesViewProps) {
  const [showForm, setShowForm] = useState(false);
  const [name, setName] = useState('');
  const [role, setRole] = useState('');
  const [location, setLocation] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [togglingLocal, setTogglingLocal] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [issuedCreds, setIssuedCreds] = useState<{
    nodeId: string;
    nodeName: string;
    token: string;
  } | null>(null);
  const [copiedField, setCopiedField] = useState<string | null>(null);
  const [shellTab, setShellTab] = useState<'cmd' | 'powershell' | 'bash'>('cmd');

  const serverOrigin = typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000';

  const copyText = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedField(key);
      window.setTimeout(() => setCopiedField(null), 1800);
    } catch {
      // Clipboard API fallback ignored
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) {
      setError('Enter a name for the remote system.');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const result = await onRegisterNode({
        name: trimmed,
        role: role.trim() || 'Managed node',
        location: location.trim() || 'Remote',
      });
      setIssuedCreds({
        nodeId: result.node.id,
        nodeName: result.node.name,
        token: result.token,
      });
      setName('');
      setRole('');
      setLocation('');
      setShowForm(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to register system.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggleLocal = async () => {
    setTogglingLocal(true);
    try {
      await onToggleLocalMonitor(!localMonitorEnabled);
    } finally {
      setTogglingLocal(false);
    }
  };

  const handleRotate = async (node: ManagedNodeSummary) => {
    try {
      const res = await onRotateToken(node.id);
      setIssuedCreds({ nodeId: node.id, nodeName: node.name, token: res.token });
    } catch {
      // Handled upstream
    }
  };

  const launchCommand = issuedCreds
    ? shellTab === 'powershell'
      ? `Invoke-WebRequest -Uri "${serverOrigin}/api/agents/script" -OutFile hdsoft-vector-360-agent.mjs; node hdsoft-vector-360-agent.mjs --url="${serverOrigin}" --node="${issuedCreds.nodeId}" --token="${issuedCreds.token}"`
      : shellTab === 'cmd'
      ? `node hdsoft-vector-360-agent.mjs --url="${serverOrigin}" --node="${issuedCreds.nodeId}" --token="${issuedCreds.token}"`
      : `curl -fsSL "${serverOrigin}/api/agents/script" -o hdsoft-vector-360-agent.mjs && node hdsoft-vector-360-agent.mjs --url="${serverOrigin}" --node="${issuedCreds.nodeId}" --token="${issuedCreds.token}"`
    : '';

  const onlineCount = nodes.filter((n) => n.status === 'online').length;

  return (
    <div className="space-y-6">
      {/* Header Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="text-xs text-[var(--text-muted)] tabular-nums">
          <span>{nodes.length} registered {nodes.length === 1 ? 'system' : 'systems'}</span>
          <span className="mx-2">·</span>
          <span style={{ color: 'var(--c-green)' }}>{onlineCount} online</span>
          <span className="mx-2">·</span>
          <span>Push telemetry over authenticated bearer tokens</span>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={togglingLocal}
            onClick={handleToggleLocal}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-medium transition-colors whitespace-nowrap shrink-0 disabled:opacity-50 ${
              localMonitorEnabled
                ? 'border-[var(--c-orange)]/50 bg-[var(--c-orange)]/10 text-[var(--c-orange)] hover:bg-[var(--c-orange)]/15'
                : 'border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
            }`}
          >
            <Server className="h-3.5 w-3.5" />
            {togglingLocal
              ? 'Updating…'
              : localMonitorEnabled
              ? 'Stop host monitor'
              : 'Monitor this server'}
          </button>
          <button
            type="button"
            onClick={() => copyText('script', buildAgentScriptSource())}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 py-2 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] whitespace-nowrap shrink-0"
          >
            {copiedField === 'script' ? <Check className="h-3.5 w-3.5 text-[var(--c-green)]" /> : <Copy className="h-3.5 w-3.5" />}
            {copiedField === 'script' ? 'Script copied' : 'Copy script'}
          </button>
          <button
            type="button"
            onClick={() => {
              const source = buildAgentScriptSource();
              const blob = new Blob([source], { type: 'text/javascript;charset=utf-8' });
              const url = URL.createObjectURL(blob);
              const a = document.createElement('a');
              a.href = url;
              a.download = 'hdsoft-vector-360-agent.mjs';
              document.body.appendChild(a);
              a.click();
              a.remove();
              URL.revokeObjectURL(url);
            }}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 py-2 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] whitespace-nowrap shrink-0"
          >
            <Download className="h-3.5 w-3.5" />
            Download agent
          </button>
          <button
            type="button"
            onClick={() => setShowForm(true)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--c-blue)] px-4 py-2 text-xs font-semibold text-white transition-opacity hover:opacity-90 whitespace-nowrap shrink-0"
          >
            <Plus className="h-3.5 w-3.5" />
            Register system
          </button>
        </div>
      </div>

      {/* One-Time Agent Credentials Panel */}
      {issuedCreds && (
        <div className="rounded-xl border border-[var(--c-green)]/45 bg-[var(--c-green)]/8 p-5 space-y-3">
          <div className="flex items-start justify-between gap-4">
            <div>
              <h2 className="font-display text-sm font-semibold text-[var(--text-primary)]">
                Agent token ready for “{issuedCreds.nodeName}”
              </h2>
              <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                Copy and store this token now. Only its SHA-256 hash is kept on the server, so it will not be shown again.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setIssuedCreds(null)}
              aria-label="Close credentials panel"
              className="rounded p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 py-2">
              <div className="flex items-center justify-between text-[11px] text-[var(--text-muted)]">
                <span>Node ID</span>
                <button
                  type="button"
                  onClick={() => copyText('id', issuedCreds.nodeId)}
                  className="inline-flex items-center gap-1 hover:text-[var(--text-primary)]"
                >
                  {copiedField === 'id' ? <Check className="h-3 w-3 text-[var(--c-green)]" /> : <Copy className="h-3 w-3" />}
                  {copiedField === 'id' ? 'Copied' : 'Copy'}
                </button>
              </div>
              <p className="mt-1 font-mono text-xs text-[var(--text-primary)] break-all">{issuedCreds.nodeId}</p>
            </div>

            <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 py-2">
              <div className="flex items-center justify-between text-[11px] text-[var(--text-muted)]">
                <span>Bearer token</span>
                <button
                  type="button"
                  onClick={() => copyText('token', issuedCreds.token)}
                  className="inline-flex items-center gap-1 hover:text-[var(--text-primary)]"
                >
                  {copiedField === 'token' ? <Check className="h-3 w-3 text-[var(--c-green)]" /> : <Copy className="h-3 w-3" />}
                  {copiedField === 'token' ? 'Copied' : 'Copy'}
                </button>
              </div>
              <p className="mt-1 font-mono text-xs text-[var(--text-primary)] break-all">{issuedCreds.token}</p>
            </div>
          </div>

          <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-3 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
              <div className="flex items-center gap-1 rounded-md bg-[var(--bg-elevated)] p-0.5">
                {(
                  [
                    { id: 'cmd', label: 'Direct (recommended)' },
                    { id: 'powershell', label: 'PowerShell' },
                    { id: 'bash', label: 'macOS / Linux (curl)' },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setShellTab(tab.id)}
                    className={`rounded px-2 py-1 text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                      shellTab === tab.id
                        ? 'bg-[var(--bg-surface)] text-[var(--c-blue)] shadow-xs'
                        : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={() => copyText('cmd', launchCommand)}
                className="inline-flex items-center gap-1 text-[var(--text-muted)] hover:text-[var(--text-primary)] whitespace-nowrap shrink-0"
              >
                {copiedField === 'cmd' ? <Check className="h-3 w-3 text-[var(--c-green)]" /> : <Copy className="h-3 w-3" />}
                {copiedField === 'cmd' ? 'Copied' : 'Copy command'}
              </button>
            </div>
            <p className="text-[11px] text-[var(--text-muted)]">
              1. Click <strong className="font-medium text-[var(--text-primary)]">Download agent</strong> above to save <code className="font-mono">hdsoft-vector-360-agent.mjs</code> via your browser (required for private preview URLs so <code className="font-mono">curl</code> doesn&apos;t save a login HTML page).
              <br />
              2. Run this command from the folder containing <code className="font-mono">hdsoft-vector-360-agent.mjs</code>:
            </p>
            <pre className="overflow-x-auto font-mono text-[11px] leading-relaxed text-[var(--text-secondary)]">
              {launchCommand}
            </pre>
            <p className="text-[11px] text-[var(--text-muted)]">
              Note: Remote agents pushing telemetry from another machine need a publicly reachable (published) or LAN server URL rather than a login-gated dev preview URL.
            </p>
          </div>
        </div>
      )}

      {/* Register Node Form */}
      {showForm && (
        <form
          onSubmit={handleSubmit}
          className="rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] p-5"
        >
          <div className="mb-4 flex items-center justify-between">
            <div>
              <h2 className="font-display text-sm font-semibold text-[var(--text-primary)]">
                Register remote system
              </h2>
              <p className="text-xs text-[var(--text-muted)]">
                Creates an authenticated slot for an external Linux, macOS, or Windows node running the Hdsoft Vector 360 agent.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowForm(false)}
              aria-label="Close form"
              className="rounded p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            <label className="block">
              <span className="mb-1.5 block text-xs font-medium text-[var(--text-secondary)]">System name</span>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. prod-api-01"
                className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-sm text-[var(--text-primary)] focus:border-[var(--c-blue)] focus:outline-none"
                required
              />
            </label>
            <label className="block">
              <span className="mb-1.5 block text-xs font-medium text-[var(--text-secondary)]">Role</span>
              <input
                type="text"
                value={role}
                onChange={(e) => setRole(e.target.value)}
                placeholder="Database, Worker, Edge..."
                className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-sm text-[var(--text-primary)] focus:border-[var(--c-blue)] focus:outline-none"
              />
            </label>
            <label className="block">
              <span className="mb-1.5 block text-xs font-medium text-[var(--text-secondary)]">Location / region</span>
              <input
                type="text"
                value={location}
                onChange={(e) => setLocation(e.target.value)}
                placeholder="e.g. Singapore, On-Prem"
                className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-sm text-[var(--text-primary)] focus:border-[var(--c-blue)] focus:outline-none"
              />
            </label>
          </div>

          {error && <p className="mt-3 text-xs text-[var(--c-red)]">{error}</p>}

          <div className="mt-5 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowForm(false)}
              className="rounded-lg border border-[var(--border-hairline)] px-4 py-2 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="rounded-lg bg-[var(--c-blue)] px-4 py-2 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-50"
            >
              {submitting ? 'Registering…' : 'Create node & issue token'}
            </button>
          </div>
        </form>
      )}

      {/* Fleet Inventory Grid */}
      {nodes.length === 0 ? (
        <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-10 text-center space-y-3">
          <Server className="mx-auto h-7 w-7 text-[var(--c-blue)]" />
          <h2 className="font-display text-sm font-semibold text-[var(--text-primary)]">
            No systems registered yet
          </h2>
          <p className="mx-auto max-w-md text-xs leading-relaxed text-[var(--text-muted)]">
            Register an external Linux, macOS, or Windows machine to stream its live hardware telemetry, or enable monitoring on this host server.
          </p>
          <div className="flex flex-wrap items-center justify-center gap-2 pt-2">
            <button
              type="button"
              onClick={() => setShowForm(true)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--c-blue)] px-4 py-2 text-xs font-semibold text-white hover:opacity-90"
            >
              <Plus className="h-3.5 w-3.5" />
              Register remote system
            </button>
            <button
              type="button"
              disabled={togglingLocal}
              onClick={handleToggleLocal}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-4 py-2 text-xs font-medium text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] disabled:opacity-50"
            >
              <Server className="h-3.5 w-3.5" />
              Monitor this server
            </button>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
          {nodes.map((node) => {
          const st = STATUS_STYLE[node.status];
          const isActive = node.id === activeNodeId;
          return (
            <article
              key={node.id}
              className={`rounded-xl border bg-[var(--bg-surface)] p-5 transition-colors ${
                isActive ? 'border-[var(--c-blue)]' : 'border-[var(--border-hairline)]'
              }`}
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex items-start gap-3 min-w-0">
                  <Server className="mt-0.5 h-4 w-4 shrink-0 text-[var(--c-blue)]" />
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="font-display text-sm font-semibold text-[var(--text-primary)]">
                        {node.name}
                      </h3>
                      <span className="text-xs text-[var(--text-muted)]">·</span>
                      <span className="text-xs font-medium" style={{ color: st.colorVar }}>
                        {st.label}
                      </span>
                      {isActive && (
                        <>
                          <span className="text-xs text-[var(--text-muted)]">·</span>
                          <span className="text-xs font-medium text-[var(--c-blue)]">Viewing</span>
                        </>
                      )}
                    </div>
                    <p className="mt-0.5 truncate text-xs text-[var(--text-muted)]">
                      {node.role} · {node.location} · {node.hostname}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  {!isActive && (
                    <button
                      type="button"
                      onClick={() => onSelectNode(node.id)}
                      className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-hairline)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:border-[var(--c-blue)] hover:text-[var(--c-blue)] whitespace-nowrap shrink-0"
                    >
                      Inspect <ArrowRight className="h-3 w-3" />
                    </button>
                  )}
                  {node.kind === 'agent' && (
                    <>
                      <button
                        type="button"
                        onClick={() => handleRotate(node)}
                        title="Rotate bearer token"
                        aria-label={`Rotate token for ${node.name}`}
                        className="rounded-lg border border-[var(--border-hairline)] p-1.5 text-[var(--text-muted)] hover:text-[var(--c-yellow)]"
                      >
                        <KeyRound className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => onDeleteNode(node.id)}
                        title="Remove system"
                        aria-label={`Remove ${node.name}`}
                        className="rounded-lg border border-[var(--border-hairline)] p-1.5 text-[var(--text-muted)] hover:text-[var(--c-red)]"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </>
                  )}
                </div>
              </div>

              {/* Hardware Metadata */}
              <div className="mt-3.5 space-y-1 border-t border-[var(--border-hairline)] pt-3 text-xs text-[var(--text-muted)]">
                <p className="truncate">
                  <span className="text-[var(--text-secondary)]">CPU:</span> {node.cpuModel}
                </p>
                <p className="truncate">
                  <span className="text-[var(--text-secondary)]">OS:</span> {node.osPrettyName}
                </p>
              </div>

              {/* Live Metrics Strip */}
              <div className="mt-4 grid grid-cols-4 gap-3 border-t border-[var(--border-hairline)] pt-3 text-xs">
                <div>
                  <p className="text-[var(--text-muted)]">CPU</p>
                  <p className="mt-0.5 font-mono font-semibold tabular-nums" style={{ color: 'var(--c-blue)' }}>
                    {node.cpuPercent.toFixed(1)}%
                  </p>
                </div>
                <div>
                  <p className="text-[var(--text-muted)]">RAM</p>
                  <p className="mt-0.5 font-mono font-semibold tabular-nums" style={{ color: 'var(--c-yellow)' }}>
                    {node.memoryPercent.toFixed(1)}%
                  </p>
                </div>
                <div>
                  <p className="text-[var(--text-muted)]">Disk</p>
                  <p className="mt-0.5 font-mono font-semibold tabular-nums" style={{ color: 'var(--c-orange)' }}>
                    {node.diskUsedPercent.toFixed(1)}%
                  </p>
                </div>
                <div>
                  <p className="text-[var(--text-muted)]">Network</p>
                  <p className="mt-0.5 truncate font-mono font-semibold tabular-nums" style={{ color: 'var(--c-green)' }}>
                    {formatRate(node.netRxBps + node.netTxBps)}
                  </p>
                </div>
              </div>

              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--text-muted)] font-mono tabular-nums">
                <span>
                  {node.totalMemoryBytes > 0 ? formatBytes(node.totalMemoryBytes, 0) : '—'} RAM ·{' '}
                  {node.cpuCount > 0 ? `${node.cpuCount} cores` : 'no report yet'}
                </span>
                <span>
                  {node.kind === 'local'
                    ? `up ${formatUptime(node.uptimeSeconds)}`
                    : node.lastSeenAt > 0
                    ? `seen ${formatRelativeTime(node.lastSeenAt)}`
                    : `token ${node.tokenPrefix}`}
                </span>
              </div>
            </article>
          );
          })}
        </div>
      )}
    </div>
  );
}
