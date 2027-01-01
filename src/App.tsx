import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Bell,
  Cpu,
  Download,
  HardDrive,
  Info,
  ListTree,
  Menu,
  MemoryStick,
  Moon,
  Network,
  Pause,
  Play,
  Server,
  Sun,
  X,
} from 'lucide-react';
import type {
  AlertEvent,
  AlertRule,
  CompactHistoryPoint,
  ManagedNodeSummary,
  NavSection,
  NodeFullSnapshot,
  ProcessInfo,
  TelemetryInitPayload,
  TelemetrySample,
  ThemeMode,
  TimeRangeKey,
} from '../shared/telemetry';
import { OverviewView } from './components/OverviewView';
import { HardwareView } from './components/HardwareView';
import { NodesView } from './components/NodesView';
import {
  MemoryView,
  NetworkView,
  ProcessesView,
  ProcessorView,
  StorageView,
} from './components/SubsystemViews';
import { AlertsView } from './components/AlertsView';
import { ExportView } from './components/ExportView';
import { formatBytes, formatUptime } from './utils/format';

type StreamStatus = 'connecting' | 'live' | 'paused' | 'reconnecting';

const NAV_ITEMS: { id: NavSection; label: string; icon: typeof Activity }[] = [
  { id: 'overview', label: 'Overview', icon: Activity },
  { id: 'nodes', label: 'Nodes', icon: Server },
  { id: 'hardware', label: 'Hardware', icon: Info },
  { id: 'processor', label: 'Processor', icon: Cpu },
  { id: 'memory', label: 'Memory', icon: MemoryStick },
  { id: 'storage', label: 'Storage', icon: HardDrive },
  { id: 'network', label: 'Network', icon: Network },
  { id: 'processes', label: 'Processes', icon: ListTree },
  { id: 'alerts', label: 'Alerts', icon: Bell },
  { id: 'export', label: 'Export', icon: Download },
];

const WINDOW_OPTIONS: { key: TimeRangeKey; label: string; ms: number }[] = [
  { key: '1m', label: '1m', ms: 60_000 },
  { key: '5m', label: '5m', ms: 300_000 },
  { key: '15m', label: '15m', ms: 900_000 },
  { key: '1h', label: '1h', ms: 3_600_000 },
];

const SECTION_TITLES: Record<NavSection, string> = {
  overview: 'Overview',
  nodes: 'Registered nodes',
  hardware: 'Hardware details',
  processor: 'Processor',
  memory: 'Memory',
  storage: 'Storage',
  network: 'Network',
  processes: 'Processes',
  alerts: 'Alert triggers',
  export: 'Data export',
};

function getInitialTheme(): ThemeMode {
  try {
    const saved = localStorage.getItem('hdsoft-vector-360-theme') || localStorage.getItem('vektor-theme');
    return saved === 'light' ? 'light' : 'dark';
  } catch {
    return 'dark';
  }
}

export default function App() {
  const [theme, setTheme] = useState<ThemeMode>(getInitialTheme);
  const [section, setSection] = useState<NavSection>('overview');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [windowRange, setWindowRange] = useState<TimeRangeKey>('5m');
  const [paused, setPaused] = useState(false);
  const pausedRef = useRef(false);

  const [activeNodeId, setActiveNodeId] = useState('');
  const activeNodeIdRef = useRef('');
  const [nodes, setNodes] = useState<ManagedNodeSummary[]>([]);
  const [localMonitorEnabled, setLocalMonitorEnabled] = useState(false);

  const [streamStatus, setStreamStatus] = useState<StreamStatus>('connecting');
  const [latest, setLatest] = useState<TelemetrySample | null>(null);
  const [history, setHistory] = useState<CompactHistoryPoint[]>([]);
  const [rules, setRules] = useState<AlertRule[]>([]);
  const [events, setEvents] = useState<AlertEvent[]>([]);
  const [processes, setProcesses] = useState<ProcessInfo[]>([]);
  const [toasts, setToasts] = useState<AlertEvent[]>([]);

  // Apply Tailwind v4 .dark class synchronously
  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') root.classList.add('dark');
    else root.classList.remove('dark');
    try {
      localStorage.setItem('hdsoft-vector-360-theme', theme);
    } catch {
      // Ignore storage errors
    }
  }, [theme]);

  useEffect(() => {
    activeNodeIdRef.current = activeNodeId;
  }, [activeNodeId]);

  useEffect(() => {
    pausedRef.current = paused;
    if (paused) setStreamStatus('paused');
    else if (latest) setStreamStatus('live');
  }, [paused, latest]);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const pushToast = useCallback((evt: AlertEvent) => {
    setToasts((prev) => {
      if (prev.some((item) => item.id === evt.id)) return prev;
      return [evt, ...prev].slice(0, 3);
    });
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((item) => item.id !== evt.id));
    }, 7000);
  }, []);

  const selectNode = useCallback(async (nodeId: string, jumpToOverview = false) => {
    setActiveNodeId(nodeId);
    activeNodeIdRef.current = nodeId;
    if (jumpToOverview) setSection('overview');
    setMobileMenuOpen(false);
    try {
      const res = await fetch(`/api/agents/${encodeURIComponent(nodeId)}/snapshot`);
      if (!res.ok) return;
      const snap = (await res.json()) as NodeFullSnapshot;
      setLatest(snap.latest);
      setHistory(Array.isArray(snap.history) ? snap.history : []);
      setProcesses(Array.isArray(snap.processes) ? snap.processes : []);
    } catch {
      // Ignore transient snapshot fetch failure
    }
  }, []);

  // Connect to live Server-Sent Events stream
  useEffect(() => {
    const es = new EventSource('/api/telemetry/stream');

    es.addEventListener('init', (msg) => {
      const data = JSON.parse((msg as MessageEvent).data) as TelemetryInitPayload;
      const nextNodes = Array.isArray(data.nodes) ? data.nodes : [];
      setNodes(nextNodes);
      setLocalMonitorEnabled(Boolean(data.localMonitorEnabled));
      if (Array.isArray(data.rules)) setRules(data.rules);
      if (Array.isArray(data.events)) setEvents(data.events);

      const resolvedActiveId = data.activeNodeId || nextNodes[0]?.id || '';
      setActiveNodeId(resolvedActiveId);
      activeNodeIdRef.current = resolvedActiveId;
      setLatest(data.latest ?? null);
      setHistory(Array.isArray(data.history) ? data.history : []);
      setProcesses(Array.isArray(data.processes) ? data.processes : []);
      setStreamStatus(pausedRef.current ? 'paused' : 'live');
    });

    es.addEventListener('nodes', (msg) => {
      const nextNodes = JSON.parse((msg as MessageEvent).data) as ManagedNodeSummary[];
      setNodes(nextNodes);
      setLocalMonitorEnabled(nextNodes.some((n) => n.id === 'local'));
      const currentId = activeNodeIdRef.current;
      if (nextNodes.length === 0) {
        if (currentId !== '') {
          setActiveNodeId('');
          activeNodeIdRef.current = '';
          setLatest(null);
          setHistory([]);
          setProcesses([]);
        }
      } else if (!currentId || !nextNodes.some((n) => n.id === currentId)) {
        const fallbackId = nextNodes[0].id;
        void selectNode(fallbackId, false);
      }
    });

    es.addEventListener('telemetry', (msg) => {
      if (pausedRef.current) return;
      const data = JSON.parse((msg as MessageEvent).data) as {
        nodeId: string;
        sample: TelemetrySample;
        point: CompactHistoryPoint;
        processes: ProcessInfo[];
      };
      if (data.nodeId !== activeNodeIdRef.current) return;
      setLatest(data.sample);
      setProcesses(data.processes);
      setHistory((prev) => {
        if (prev.length > 0 && prev[prev.length - 1].t === data.point.t) return prev;
        const next = [...prev, data.point];
        if (next.length > 3600) next.shift();
        return next;
      });
      setStreamStatus('live');
    });

    es.addEventListener('rules', (msg) => {
      setRules(JSON.parse((msg as MessageEvent).data) as AlertRule[]);
    });

    es.addEventListener('events', (msg) => {
      setEvents(JSON.parse((msg as MessageEvent).data) as AlertEvent[]);
    });

    es.addEventListener('alert', (msg) => {
      const evt = JSON.parse((msg as MessageEvent).data) as AlertEvent;
      setEvents((prev) => {
        if (prev.some((item) => item.id === evt.id)) return prev;
        return [evt, ...prev].slice(0, 250);
      });
      pushToast(evt);
    });

    es.onerror = () => {
      if (!pausedRef.current) setStreamStatus('reconnecting');
    };

    return () => {
      es.close();
    };
  }, [pushToast, selectNode]);

  const activeNode = useMemo(
    () => nodes.find((n) => n.id === activeNodeId) ?? nodes[0] ?? null,
    [nodes, activeNodeId],
  );

  const visibleHistory = useMemo(() => {
    const opt = WINDOW_OPTIONS.find((w) => w.key === windowRange);
    if (!opt || history.length === 0) return history;
    const latestTs = history[history.length - 1].t;
    return history.filter((p) => p.t >= latestTs - opt.ms);
  }, [history, windowRange]);

  const unackCount = useMemo(() => events.filter((e) => !e.acknowledged).length, [events]);
  const onlineNodes = useMemo(() => nodes.filter((n) => n.status === 'online').length, [nodes]);

  const handleNavigate = (next: NavSection) => {
    setSection(next);
    setMobileMenuOpen(false);
  };

  // Multi-node Agent API handlers
  const handleRegisterNode = async (input: { name: string; role: string; location: string }) => {
    const res = await fetch('/api/agents/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(body.error || 'Failed to register system.');
    }
    const result = (await res.json()) as { node: ManagedNodeSummary; token: string };
    setNodes((prev) => (prev.some((n) => n.id === result.node.id) ? prev : [...prev, result.node]));
    if (!activeNodeIdRef.current) {
      setActiveNodeId(result.node.id);
      activeNodeIdRef.current = result.node.id;
      setLatest(null);
      setHistory([]);
      setProcesses([]);
    }
    return result;
  };

  const handleRotateToken = async (nodeId: string) => {
    const res = await fetch(`/api/agents/${encodeURIComponent(nodeId)}/rotate-token`, { method: 'POST' });
    if (!res.ok) throw new Error('Unable to rotate token.');
    return (await res.json()) as { id: string; tokenPrefix: string; token: string };
  };

  const handleDeleteNode = async (nodeId: string) => {
    const res = await fetch(`/api/agents/${encodeURIComponent(nodeId)}`, { method: 'DELETE' });
    if (res.ok) {
      const remaining = nodes.filter((n) => n.id !== nodeId);
      setNodes(remaining);
      if (activeNodeId === nodeId) {
        if (remaining.length > 0) {
          void selectNode(remaining[0].id, false);
        } else {
          setActiveNodeId('');
          activeNodeIdRef.current = '';
          setLatest(null);
          setHistory([]);
          setProcesses([]);
        }
      }
    }
  };

  const handleToggleLocalMonitor = async (enabled: boolean) => {
    const res = await fetch('/api/local-monitor', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled }),
    });
    if (!res.ok) throw new Error('Unable to toggle local host monitor.');
    const body = (await res.json()) as { localMonitorEnabled: boolean; nodes: ManagedNodeSummary[] };
    setLocalMonitorEnabled(body.localMonitorEnabled);
    setNodes(body.nodes);
    if (body.localMonitorEnabled) {
      void selectNode('local', false);
    } else if (activeNodeIdRef.current === 'local') {
      if (body.nodes.length > 0) {
        void selectNode(body.nodes[0].id, false);
      } else {
        setActiveNodeId('');
        activeNodeIdRef.current = '';
        setLatest(null);
        setHistory([]);
        setProcesses([]);
      }
    }
  };

  // Alert API handlers
  const handleCreateRule = async (input: Omit<AlertRule, 'id' | 'createdAt'>) => {
    const res = await fetch('/api/alerts/rules', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(body.error || 'Failed to create alert rule.');
    }
    const created = (await res.json()) as AlertRule;
    setRules((prev) => (prev.some((r) => r.id === created.id) ? prev : [created, ...prev]));
  };

  const handleUpdateRule = async (id: string, input: Partial<AlertRule>) => {
    const res = await fetch(`/api/alerts/rules/${encodeURIComponent(id)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(body.error || 'Failed to update alert rule.');
    }
    const updated = (await res.json()) as AlertRule;
    setRules((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
  };

  const handleDeleteRule = async (id: string) => {
    const res = await fetch(`/api/alerts/rules/${encodeURIComponent(id)}`, { method: 'DELETE' });
    if (res.ok) setRules((prev) => prev.filter((r) => r.id !== id));
  };

  const handleTestRule = async (id: string) => {
    const res = await fetch(`/api/alerts/rules/${encodeURIComponent(id)}/test`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nodeId: activeNodeId }),
    });
    if (res.ok) {
      const evt = (await res.json()) as AlertEvent;
      setEvents((prev) => (prev.some((e) => e.id === evt.id) ? prev : [evt, ...prev]));
      pushToast(evt);
    }
  };

  const handleAckEvent = async (id: string) => {
    const res = await fetch(`/api/alerts/events/${encodeURIComponent(id)}/ack`, { method: 'POST' });
    if (res.ok) {
      const updated = (await res.json()) as AlertEvent;
      setEvents((prev) => prev.map((e) => (e.id === updated.id ? updated : e)));
    }
  };

  const handleAckAll = async () => {
    const res = await fetch('/api/alerts/events/ack-all', { method: 'POST' });
    if (res.ok) setEvents((prev) => prev.map((e) => ({ ...e, acknowledged: true })));
  };

  const handleClearEvents = async () => {
    const res = await fetch('/api/alerts/events', { method: 'DELETE' });
    if (res.ok) setEvents([]);
  };

  const statusMeta: Record<StreamStatus, { label: string; color: string }> = {
    connecting: { label: 'Connecting', color: 'var(--c-yellow)' },
    live: { label: 'Live stream', color: 'var(--c-green)' },
    paused: { label: 'Paused', color: 'var(--text-muted)' },
    reconnecting: { label: 'Reconnecting', color: 'var(--c-red)' },
  };
  const currentStatus = statusMeta[streamStatus];

  const activeNodeName = activeNode?.name ?? 'No active system';

  return (
    <div className="min-h-screen bg-[var(--bg-canvas)] text-[var(--text-primary)] flex transition-colors duration-150">
      {mobileMenuOpen && (
        <div
          className="fixed inset-0 z-40 bg-black/60 lg:hidden"
          onClick={() => setMobileMenuOpen(false)}
          aria-hidden="true"
        />
      )}

      {/* Sidebar */}
      <aside
        className={`fixed inset-y-0 left-0 z-50 flex w-60 shrink-0 flex-col border-r border-[var(--border-hairline)] bg-[var(--bg-sidebar)] transition-transform duration-200 lg:static lg:translate-x-0 ${
          mobileMenuOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="flex h-14 items-center justify-between border-b border-[var(--border-hairline)] px-5">
          <button
            type="button"
            onClick={() => handleNavigate('overview')}
            className="font-display text-[15px] font-bold tracking-tight text-[var(--text-primary)] whitespace-nowrap shrink-0"
          >
            Hdsoft Vector 360
          </button>
          <button
            type="button"
            onClick={() => setMobileMenuOpen(false)}
            aria-label="Close navigation"
            className="rounded-md p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)] lg:hidden"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Active Node Selector */}
        <div className="border-b border-[var(--border-hairline)] px-3 py-3">
          <label className="block">
            <span className="mb-1.5 block px-1 text-[11px] font-medium text-[var(--text-muted)]">
              Active system ({onlineNodes}/{nodes.length} online)
            </span>
            <select
              value={activeNodeId}
              disabled={nodes.length === 0}
              onChange={(e) => selectNode(e.target.value, false)}
              className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-primary)] focus:border-[var(--c-blue)] focus:outline-none disabled:opacity-60"
            >
              {nodes.length === 0 ? (
                <option value="">No systems connected</option>
              ) : (
                nodes.map((n) => (
                  <option key={n.id} value={n.id}>
                    {n.name} ({n.status})
                  </option>
                ))
              )}
            </select>
          </label>
        </div>

        <nav className="flex-1 overflow-y-auto px-3 py-3 space-y-0.5">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = section === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleNavigate(item.id)}
                className={`flex w-full items-center justify-between rounded-lg px-3 py-2 text-sm font-medium transition-colors whitespace-nowrap shrink-0 ${
                  active
                    ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                    : 'text-[var(--text-muted)] hover:bg-[var(--bg-elevated)]/60 hover:text-[var(--text-primary)]'
                }`}
              >
                <span className="flex items-center gap-2.5">
                  <Icon
                    className="h-4 w-4 shrink-0"
                    style={{ color: active ? 'var(--c-blue)' : 'var(--text-muted)' }}
                  />
                  {item.label}
                </span>
                {item.id === 'alerts' && unackCount > 0 && (
                  <span className="font-mono text-xs tabular-nums" style={{ color: 'var(--c-red)' }}>
                    {unackCount}
                  </span>
                )}
                {item.id === 'nodes' && nodes.length > 0 && (
                  <span className="font-mono text-xs tabular-nums text-[var(--text-muted)]">
                    {nodes.length}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="border-t border-[var(--border-hairline)] px-5 py-4 text-xs text-[var(--text-muted)] space-y-1">
          {latest ? (
            <>
              <p className="truncate font-mono text-[var(--text-primary)]" title={latest.host.hostname}>
                {latest.host.hostname}
              </p>
              <p className="truncate" title={latest.hardware.cpuModel}>
                {latest.hardware.cpuVendor} · {latest.cpu.coreCount} cores · {formatBytes(latest.memory.totalBytes, 0)}
              </p>
              <p className="truncate font-mono text-[11px] tabular-nums">
                up {formatUptime(latest.host.uptimeSeconds)}
              </p>
            </>
          ) : activeNode ? (
            <p>{activeNodeName} — waiting for live telemetry</p>
          ) : (
            <p>Connect a remote agent or monitor this host to view live metrics.</p>
          )}
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-14 items-center justify-between gap-4 border-b border-[var(--border-hairline)] bg-[var(--bg-canvas)]/95 px-4 backdrop-blur-sm sm:px-6">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open navigation"
              className="rounded-lg border border-[var(--border-hairline)] p-1.5 text-[var(--text-muted)] hover:text-[var(--text-primary)] lg:hidden"
            >
              <Menu className="h-4 w-4" />
            </button>
            <div className="flex items-center gap-2 text-sm min-w-0">
              <span className="hidden text-[var(--text-muted)] sm:inline whitespace-nowrap">{activeNodeName}</span>
              <span className="hidden text-[var(--border-strong)] sm:inline">/</span>
              <h1 className="truncate font-display text-sm font-semibold text-[var(--text-primary)] whitespace-nowrap">
                {SECTION_TITLES[section]}
              </h1>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
              aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
              title={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] whitespace-nowrap shrink-0"
            >
              {theme === 'dark' ? <Sun className="h-3.5 w-3.5" style={{ color: 'var(--c-yellow)' }} /> : <Moon className="h-3.5 w-3.5" style={{ color: 'var(--c-blue)' }} />}
              <span className="hidden sm:inline">{theme === 'dark' ? 'Light' : 'Dark'}</span>
            </button>

            <button
              type="button"
              onClick={() => setPaused((p) => !p)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] whitespace-nowrap shrink-0"
            >
              {paused ? <Play className="h-3.5 w-3.5" style={{ color: 'var(--c-green)' }} /> : <Pause className="h-3.5 w-3.5" />}
              {paused ? 'Resume' : 'Pause'}
            </button>
          </div>
        </header>

        {/* Workspace Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-hairline)] bg-[var(--bg-toolbar)] px-4 py-2.5 sm:px-6">
          <div className="flex items-center gap-2.5 text-xs">
            <span
              className={`inline-block h-2 w-2 rounded-full ${streamStatus === 'live' ? 'animate-pulse' : ''}`}
              style={{ backgroundColor: currentStatus.color }}
              aria-hidden="true"
            />
            <span className="font-medium text-[var(--text-secondary)]">{currentStatus.label}</span>
            <span className="text-[var(--border-strong)]">·</span>
            <span className="font-mono tabular-nums text-[var(--text-muted)]">
              1s interval · {history.length} data points
            </span>
          </div>

          {section !== 'export' && section !== 'processes' && section !== 'nodes' && section !== 'hardware' && (
            <div className="flex items-center gap-1 rounded-lg bg-[var(--bg-elevated)] p-0.5">
              {WINDOW_OPTIONS.map((opt) => (
                <button
                  key={opt.key}
                  type="button"
                  onClick={() => setWindowRange(opt.key)}
                  className={`rounded-md px-2.5 py-1 font-mono text-xs transition-colors whitespace-nowrap shrink-0 ${
                    windowRange === opt.key
                      ? 'bg-[var(--bg-surface)] text-[var(--c-blue)] shadow-xs'
                      : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Viewport */}
        <main className="mx-auto w-full max-w-[1480px] flex-1 p-4 sm:p-6">
          {section === 'nodes' ? (
            <NodesView
              nodes={nodes}
              activeNodeId={activeNodeId}
              localMonitorEnabled={localMonitorEnabled}
              onSelectNode={(id) => selectNode(id, true)}
              onRegisterNode={handleRegisterNode}
              onRotateToken={handleRotateToken}
              onDeleteNode={handleDeleteNode}
              onToggleLocalMonitor={handleToggleLocalMonitor}
            />
          ) : section === 'alerts' ? (
            <AlertsView
              latest={latest}
              rules={rules}
              events={events}
              nodeName={activeNodeName}
              onCreateRule={handleCreateRule}
              onUpdateRule={handleUpdateRule}
              onDeleteRule={handleDeleteRule}
              onTestRule={handleTestRule}
              onAckEvent={handleAckEvent}
              onAckAll={handleAckAll}
              onClearEvents={handleClearEvents}
            />
          ) : nodes.length === 0 ? (
            <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-10 text-center space-y-3">
              <Server className="mx-auto h-7 w-7 text-[var(--c-blue)]" />
              <p className="font-display text-sm font-semibold text-[var(--text-primary)]">
                No systems connected yet
              </p>
              <p className="text-xs text-[var(--text-muted)] max-w-md mx-auto leading-relaxed">
                Hdsoft Vector 360 does not display pre-seeded or mock metrics. Register a remote Windows, macOS, or Linux system to stream real-time hardware telemetry, or enable monitoring on this host server.
              </p>
              <div className="flex flex-wrap items-center justify-center gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => handleNavigate('nodes')}
                  className="rounded-lg bg-[var(--c-blue)] px-4 py-2 text-xs font-semibold text-white hover:opacity-90"
                >
                  Register remote system
                </button>
                <button
                  type="button"
                  onClick={() => void handleToggleLocalMonitor(true)}
                  className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-4 py-2 text-xs font-medium text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                >
                  Monitor this server
                </button>
              </div>
            </div>
          ) : !latest ? (
            <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-10 text-center space-y-3">
              <p className="font-display text-sm font-semibold text-[var(--text-primary)]">
                Waiting for live telemetry from {activeNodeName}
              </p>
              <p className="text-xs text-[var(--text-muted)] max-w-md mx-auto">
                Start the Hdsoft Vector 360 agent script on this system with its issued bearer token to begin streaming real-time hardware metrics.
              </p>
              <div className="flex flex-wrap items-center justify-center gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => handleNavigate('nodes')}
                  className="rounded-lg bg-[var(--c-blue)] px-4 py-2 text-xs font-semibold text-white"
                >
                  Open node setup
                </button>
                {localMonitorEnabled && activeNodeId !== 'local' && (
                  <button
                    type="button"
                    onClick={() => void selectNode('local', false)}
                    className="rounded-lg border border-[var(--border-hairline)] px-4 py-2 text-xs font-medium text-[var(--text-secondary)]"
                  >
                    View host server
                  </button>
                )}
              </div>
            </div>
          ) : (
            <>
              {section === 'overview' && (
                <OverviewView
                  latest={latest}
                  history={visibleHistory}
                  rules={rules}
                  events={events}
                  processes={processes}
                  theme={theme}
                  nodeName={activeNodeName}
                  onNavigate={handleNavigate}
                  onAckEvent={handleAckEvent}
                />
              )}
              {section === 'hardware' && <HardwareView latest={latest} nodeName={activeNodeName} />}
              {section === 'processor' && (
                <ProcessorView latest={latest} history={visibleHistory} rules={rules} theme={theme} />
              )}
              {section === 'memory' && (
                <MemoryView latest={latest} history={visibleHistory} rules={rules} theme={theme} />
              )}
              {section === 'storage' && (
                <StorageView latest={latest} history={visibleHistory} rules={rules} theme={theme} />
              )}
              {section === 'network' && (
                <NetworkView latest={latest} history={visibleHistory} rules={rules} theme={theme} />
              )}
              {section === 'processes' && <ProcessesView processes={processes} />}
              {section === 'export' && (
                <ExportView history={history} nodeId={activeNodeId} nodeName={activeNodeName} theme={theme} />
              )}
            </>
          )}
        </main>
      </div>

      {/* Live Alert Toast Notifications */}
      {toasts.length > 0 && (
        <div className="fixed bottom-5 right-5 z-50 flex w-full max-w-sm flex-col gap-2 px-4 sm:px-0">
          {toasts.map((toast) => (
            <div
              key={toast.id}
              className="flex items-start gap-3 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] p-4 shadow-xl"
            >
              <AlertTriangle
                className="mt-0.5 h-4 w-4 shrink-0"
                style={{ color: toast.severity === 'critical' ? 'var(--c-red)' : 'var(--c-yellow)' }}
              />
              <div className="min-w-0 flex-1">
                <p className="text-xs font-semibold text-[var(--text-primary)]">
                  {toast.severity === 'critical' ? 'Critical alert' : 'Warning alert'}
                  {toast.isTest ? ' · Test' : ''}
                </p>
                <p className="mt-0.5 text-xs text-[var(--text-secondary)]">{toast.message}</p>
                <div className="mt-2 flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() => {
                      handleAckEvent(toast.id);
                      dismissToast(toast.id);
                    }}
                    className="text-[11px] font-medium hover:underline"
                    style={{ color: 'var(--c-blue)' }}
                  >
                    Acknowledge
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      handleNavigate('alerts');
                      dismissToast(toast.id);
                    }}
                    className="text-[11px] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                  >
                    Open alerts
                  </button>
                </div>
              </div>
              <button
                type="button"
                onClick={() => dismissToast(toast.id)}
                aria-label="Dismiss notification"
                className="rounded p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
