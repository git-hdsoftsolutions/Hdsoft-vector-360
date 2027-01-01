export type AlertMetricKey =
  | 'cpuPercent'
  | 'memoryPercent'
  | 'swapPercent'
  | 'diskUsedPercent'
  | 'diskReadBps'
  | 'diskWriteBps'
  | 'netRxBps'
  | 'netTxBps'
  | 'load1m';

export type AlertOperator = '>' | '>=' | '<' | '<=';

export type AlertSeverity = 'warning' | 'critical';

export type ThemeMode = 'dark' | 'light';

export type NodeStatus = 'online' | 'stale' | 'offline';

export interface CpuCoreSample {
  id: number;
  percent: number;
  userPercent: number;
  systemPercent: number;
}

export interface CpuSnapshot {
  percent: number;
  userPercent: number;
  systemPercent: number;
  iowaitPercent: number;
  idlePercent: number;
  irqPercent: number;
  cores: CpuCoreSample[];
  load1m: number;
  load5m: number;
  load15m: number;
  model: string;
  coreCount: number;
  speedMhz: number;
  contextSwitches: number;
  interrupts: number;
  procsRunning: number;
  procsBlocked: number;
}

export interface MemoryModuleInfo {
  slot: string;
  sizeLabel: string;
  type: string;
  speed: string;
  manufacturer: string;
  partNumber: string;
  formFactor: string;
}

export interface MemorySnapshot {
  totalBytes: number;
  usedBytes: number;
  availableBytes: number;
  freeBytes: number;
  buffersBytes: number;
  cachedBytes: number;
  slabBytes: number;
  activeBytes: number;
  inactiveBytes: number;
  activeAnonBytes: number;
  activeFileBytes: number;
  dirtyBytes: number;
  swapCachedBytes: number;
  usedPercent: number;
  swapTotalBytes: number;
  swapUsedBytes: number;
  swapFreeBytes: number;
  swapPercent: number;
}

export interface HardwareSpecs {
  cpuVendor: string;
  cpuModel: string;
  cpuRawModel: string;
  cpuFamily: string;
  cpuModelNumber: string;
  cpuStepping: string;
  cpuCacheSize: string;
  cpuClockMhz: number;
  cpuBogomips: number;
  cpuSockets: number;
  cpuCoresPerSocket: number;
  cpuThreadsPerCore: number;
  cpuVirtualization: string;
  cpuAddressSizes: string;
  cpuFlags: string[];
  memoryTypeLabel: string;
  memorySpeedLabel: string;
  memorySource: 'dmi' | 'virtualized';
  memoryModules: MemoryModuleInfo[];
  systemVendor: string;
  systemModel: string;
  boardVendor: string;
  boardName: string;
  biosVendor: string;
  biosVersion: string;
  osPrettyName: string;
  kernelVersion: string;
  architecture: string;
  ipAddresses: string[];
}

export interface FilesystemInfo {
  filesystem: string;
  mountpoint: string;
  totalBytes: number;
  usedBytes: number;
  availableBytes: number;
  usedPercent: number;
}

export interface DiskSnapshot {
  readBps: number;
  writeBps: number;
  totalReadBytes: number;
  totalWriteBytes: number;
  readOpsPerSec: number;
  writeOpsPerSec: number;
  primaryUsedPercent: number;
  primaryTotalBytes: number;
  primaryUsedBytes: number;
  filesystems: FilesystemInfo[];
  ioScope: 'host' | 'process';
}

export interface NetworkInterfaceStats {
  name: string;
  rxBytes: number;
  txBytes: number;
  rxBps: number;
  txBps: number;
  rxPackets: number;
  txPackets: number;
  rxErrors: number;
  txErrors: number;
  rxDrops: number;
  txDrops: number;
  isLoopback: boolean;
}

export interface NetworkSnapshot {
  rxBps: number;
  txBps: number;
  totalRxBytes: number;
  totalTxBytes: number;
  packetsRxPerSec: number;
  packetsTxPerSec: number;
  errorsTotal: number;
  dropsTotal: number;
  interfaces: NetworkInterfaceStats[];
  primaryInterface: string;
}

export interface ProcessInfo {
  pid: number;
  user: string;
  cpuPercent: number;
  memPercent: number;
  rssBytes: number;
  threads: number;
  state: string;
  elapsed: string;
  command: string;
}

export interface HostInfo {
  hostname: string;
  platform: string;
  release: string;
  arch: string;
  nodeVersion: string;
  uptimeSeconds: number;
  cpuModel: string;
  cpuCount: number;
  totalMemoryBytes: number;
}

export interface TelemetrySample {
  nodeId: string;
  timestamp: number;
  cpu: CpuSnapshot;
  memory: MemorySnapshot;
  disk: DiskSnapshot;
  network: NetworkSnapshot;
  host: HostInfo;
  hardware: HardwareSpecs;
}

export interface CompactHistoryPoint {
  t: number;
  cpu: number;
  cpuUser: number;
  cpuSys: number;
  cores: number[];
  load1m: number;
  load5m: number;
  load15m: number;
  memPercent: number;
  memUsed: number;
  memCached: number;
  memBuffers: number;
  memSlab: number;
  swapPercent: number;
  diskReadBps: number;
  diskWriteBps: number;
  diskReadOps: number;
  diskWriteOps: number;
  diskUsedPercent: number;
  netRxBps: number;
  netTxBps: number;
  netRxPps: number;
  netTxPps: number;
}

export interface ManagedNodeSummary {
  id: string;
  name: string;
  role: string;
  location: string;
  kind: 'local' | 'agent';
  status: NodeStatus;
  createdAt: number;
  lastSeenAt: number;
  tokenPrefix: string;
  sampleCount: number;
  cpuPercent: number;
  memoryPercent: number;
  diskUsedPercent: number;
  netRxBps: number;
  netTxBps: number;
  load1m: number;
  hostname: string;
  osPrettyName: string;
  cpuModel: string;
  cpuVendor: string;
  cpuCount: number;
  totalMemoryBytes: number;
  uptimeSeconds: number;
  ipAddresses: string[];
  agentVersion?: string;
}

export interface NodeFullSnapshot {
  nodeId: string;
  latest: TelemetrySample | null;
  history: CompactHistoryPoint[];
  processes: ProcessInfo[];
}

export interface AlertRule {
  id: string;
  name: string;
  metric: AlertMetricKey;
  operator: AlertOperator;
  threshold: number;
  durationSec: number;
  cooldownSec: number;
  severity: AlertSeverity;
  enabled: boolean;
  createdAt: number;
  description?: string;
}

export interface AlertEvent {
  id: string;
  nodeId: string;
  nodeName: string;
  ruleId: string;
  ruleName: string;
  metric: AlertMetricKey;
  operator: AlertOperator;
  threshold: number;
  value: number;
  severity: AlertSeverity;
  triggeredAt: number;
  acknowledged: boolean;
  acknowledgedAt?: number;
  isTest?: boolean;
  message: string;
}

export interface MetricDescriptor {
  key: AlertMetricKey;
  label: string;
  shortLabel: string;
  unit: string;
  subsystem: 'cpu' | 'memory' | 'disk' | 'network';
  defaultThreshold: number;
  step: number;
  min: number;
  max: number;
}

export const ALERT_METRICS: MetricDescriptor[] = [
  { key: 'cpuPercent', label: 'CPU utilization', shortLabel: 'CPU', unit: '%', subsystem: 'cpu', defaultThreshold: 80, step: 1, min: 1, max: 100 },
  { key: 'load1m', label: 'Load average (1m)', shortLabel: 'Load 1m', unit: '', subsystem: 'cpu', defaultThreshold: 2.0, step: 0.1, min: 0.1, max: 64 },
  { key: 'memoryPercent', label: 'Memory utilization', shortLabel: 'RAM', unit: '%', subsystem: 'memory', defaultThreshold: 85, step: 1, min: 1, max: 100 },
  { key: 'swapPercent', label: 'Swap utilization', shortLabel: 'Swap', unit: '%', subsystem: 'memory', defaultThreshold: 50, step: 1, min: 1, max: 100 },
  { key: 'diskUsedPercent', label: 'Primary disk usage', shortLabel: 'Disk %', unit: '%', subsystem: 'disk', defaultThreshold: 85, step: 1, min: 1, max: 100 },
  { key: 'diskReadBps', label: 'Disk read throughput', shortLabel: 'Disk R', unit: 'KB/s', subsystem: 'disk', defaultThreshold: 5120, step: 64, min: 1, max: 500000 },
  { key: 'diskWriteBps', label: 'Disk write throughput', shortLabel: 'Disk W', unit: 'KB/s', subsystem: 'disk', defaultThreshold: 5120, step: 64, min: 1, max: 500000 },
  { key: 'netRxBps', label: 'Network download (RX)', shortLabel: 'Net RX', unit: 'KB/s', subsystem: 'network', defaultThreshold: 10240, step: 64, min: 1, max: 1000000 },
  { key: 'netTxBps', label: 'Network upload (TX)', shortLabel: 'Net TX', unit: 'KB/s', subsystem: 'network', defaultThreshold: 10240, step: 64, min: 1, max: 1000000 },
];

export type TimeRangeKey = '1m' | '5m' | '15m' | '1h' | 'all';

export type NavSection =
  | 'overview'
  | 'nodes'
  | 'hardware'
  | 'processor'
  | 'memory'
  | 'storage'
  | 'network'
  | 'processes'
  | 'alerts'
  | 'export';

export interface TelemetryInitPayload {
  activeNodeId: string;
  localMonitorEnabled: boolean;
  nodes: ManagedNodeSummary[];
  latest: TelemetrySample | null;
  history: CompactHistoryPoint[];
  rules: AlertRule[];
  events: AlertEvent[];
  processes: ProcessInfo[];
  serverStartedAt: number;
}
