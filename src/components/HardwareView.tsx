import type { TelemetrySample } from '../../shared/telemetry';
import { formatBytes, formatUptime } from '../utils/format';

interface HardwareViewProps {
  latest: TelemetrySample;
  nodeName: string;
}

function SpecRow({ label, value, mono = false }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="flex items-start justify-between gap-4 px-5 py-3 text-xs">
      <span className="shrink-0 text-[var(--text-muted)]">{label}</span>
      <span
        className={`text-right break-words text-[var(--text-primary)] ${
          mono ? 'font-mono tabular-nums' : ''
        }`}
      >
        {value || '—'}
      </span>
    </div>
  );
}

export function HardwareView({ latest, nodeName }: HardwareViewProps) {
  const hw = latest.hardware;
  const mem = latest.memory;

  return (
    <div className="space-y-6">
      {/* Hardware Identity Hero Strip */}
      <section className="grid grid-cols-1 divide-y divide-[var(--border-hairline)] rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] md:grid-cols-3 md:divide-x md:divide-y-0">
        <div className="p-5">
          <p className="text-xs font-medium text-[var(--c-blue)]">Processor</p>
          <p className="mt-1.5 font-display text-sm font-semibold text-[var(--text-primary)]">
            {hw.cpuModel}
          </p>
          <p className="mt-1 text-xs text-[var(--text-muted)] tabular-nums">
            {hw.cpuVendor} · {latest.cpu.coreCount} cores · {latest.cpu.speedMhz > 0 ? `${latest.cpu.speedMhz} MHz live` : hw.architecture}
          </p>
        </div>

        <div className="p-5">
          <p className="text-xs font-medium text-[var(--c-yellow)]">Memory</p>
          <p className="mt-1.5 font-display text-sm font-semibold text-[var(--text-primary)] tabular-nums">
            {formatBytes(mem.totalBytes, 2)} · {hw.memoryTypeLabel}
          </p>
          <p className="mt-1 text-xs text-[var(--text-muted)]">
            {hw.memorySpeedLabel}
          </p>
        </div>

        <div className="p-5">
          <p className="text-xs font-medium text-[var(--c-green)]">Platform & make</p>
          <p className="mt-1.5 font-display text-sm font-semibold text-[var(--text-primary)]">
            {hw.systemVendor} · {hw.systemModel}
          </p>
          <p className="mt-1 text-xs text-[var(--text-muted)] truncate" title={hw.osPrettyName}>
            {hw.osPrettyName}
          </p>
        </div>
      </section>

      <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
        {/* Processor Details */}
        <article className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)]">
          <div className="border-b border-[var(--border-hairline)] px-5 py-3.5">
            <h2 className="font-display text-sm font-semibold text-[var(--text-primary)]">
              Processor specifications
            </h2>
            <p className="text-xs text-[var(--text-muted)]">Live topology and microarchitecture details for {nodeName}</p>
          </div>
          <div className="divide-y divide-[var(--border-hairline)]">
            <SpecRow label="Model name" value={hw.cpuModel} />
            <SpecRow label="Vendor" value={hw.cpuVendor} />
            <SpecRow label="Architecture" value={hw.architecture} mono />
            <SpecRow label="Family / Model / Stepping" value={`${hw.cpuFamily} / ${hw.cpuModelNumber} / ${hw.cpuStepping}`} mono />
            <SpecRow label="Live frequency" value={latest.cpu.speedMhz > 0 ? `${latest.cpu.speedMhz} MHz` : 'Not reported'} mono />
            <SpecRow label="Cache size" value={hw.cpuCacheSize} mono />
            <SpecRow label="Topology" value={`${hw.cpuSockets} socket · ${hw.cpuCoresPerSocket} cores/socket · ${hw.cpuThreadsPerCore} thread/core`} />
            <SpecRow label="Virtualization" value={hw.cpuVirtualization} />
            <SpecRow label="BogoMIPS" value={hw.cpuBogomips > 0 ? String(hw.cpuBogomips) : '—'} mono />
            <SpecRow label="Address sizes" value={hw.cpuAddressSizes} mono />
          </div>
          {hw.cpuFlags.length > 0 && (
            <div className="border-t border-[var(--border-hairline)] px-5 py-4">
              <p className="mb-2 text-xs text-[var(--text-muted)]">Key instruction extensions</p>
              <p className="font-mono text-xs leading-relaxed text-[var(--text-secondary)]">
                {hw.cpuFlags.join(' · ')}
              </p>
            </div>
          )}
        </article>

        {/* System / Motherboard / OS */}
        <article className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)]">
          <div className="border-b border-[var(--border-hairline)] px-5 py-3.5">
            <h2 className="font-display text-sm font-semibold text-[var(--text-primary)]">
              System, board & operating system
            </h2>
            <p className="text-xs text-[var(--text-muted)]">Host identity, firmware, and runtime metadata</p>
          </div>
          <div className="divide-y divide-[var(--border-hairline)]">
            <SpecRow label="Hostname" value={latest.host.hostname} mono />
            <SpecRow label="System make" value={hw.systemVendor} />
            <SpecRow label="System model" value={hw.systemModel} />
            <SpecRow label="Motherboard" value={hw.boardVendor !== 'Not exposed' ? `${hw.boardVendor} ${hw.boardName}` : hw.boardName} />
            <SpecRow label="BIOS / Firmware" value={hw.biosVendor !== 'Not exposed' ? `${hw.biosVendor} (${hw.biosVersion})` : hw.biosVersion} />
            <SpecRow label="Operating system" value={hw.osPrettyName} />
            <SpecRow label="Kernel release" value={hw.kernelVersion} mono />
            <SpecRow label="Runtime" value={`Node.js ${latest.host.nodeVersion}`} mono />
            <SpecRow label="Uptime" value={formatUptime(latest.host.uptimeSeconds)} mono />
            <SpecRow label="IP addresses" value={hw.ipAddresses.length > 0 ? hw.ipAddresses.join(', ') : 'None detected'} mono />
          </div>
        </article>
      </div>

      {/* Memory Make / Modules + Live Kernel Pages */}
      <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
        <article className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] xl:col-span-7">
          <div className="border-b border-[var(--border-hairline)] px-5 py-3.5">
            <h2 className="font-display text-sm font-semibold text-[var(--text-primary)]">
              Memory hardware modules
            </h2>
            <p className="text-xs text-[var(--text-muted)]">
              {hw.memorySource === 'dmi'
                ? 'SMBIOS / DMI physical DIMM inventory'
                : 'Physical DIMM serials and make are masked by this container/hypervisor. Bare-metal or VM agents with dmidecode report full slot specs.'}
            </p>
          </div>
          {hw.memoryModules.length > 0 ? (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-[var(--border-hairline)] text-[var(--text-muted)]">
                  <tr>
                    <th className="py-2.5 pl-5 pr-3 font-medium">Slot</th>
                    <th className="px-3 py-2.5 font-medium">Size</th>
                    <th className="px-3 py-2.5 font-medium">Type</th>
                    <th className="px-3 py-2.5 font-medium">Speed</th>
                    <th className="px-3 py-2.5 font-medium">Make</th>
                    <th className="py-2.5 pl-3 pr-5 font-medium">Part number</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-hairline)]">
                  {hw.memoryModules.map((mod) => (
                    <tr key={`${mod.slot}-${mod.partNumber}`}>
                      <td className="py-2.5 pl-5 pr-3 font-mono text-[var(--text-primary)]">{mod.slot}</td>
                      <td className="px-3 py-2.5 font-mono tabular-nums text-[var(--text-primary)]">{mod.sizeLabel}</td>
                      <td className="px-3 py-2.5 text-[var(--text-secondary)]">{mod.type}</td>
                      <td className="px-3 py-2.5 font-mono tabular-nums text-[var(--text-secondary)]">{mod.speed}</td>
                      <td className="px-3 py-2.5 text-[var(--text-primary)]">{mod.manufacturer}</td>
                      <td className="py-2.5 pl-3 pr-5 font-mono text-[var(--text-muted)]">{mod.partNumber}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="px-5 py-6 text-xs text-[var(--text-secondary)] space-y-2">
              <div className="flex justify-between border-b border-[var(--border-hairline)] pb-2">
                <span className="text-[var(--text-muted)]">Allocated capacity</span>
                <span className="font-mono tabular-nums text-[var(--text-primary)]">{formatBytes(mem.totalBytes, 2)}</span>
              </div>
              <div className="flex justify-between border-b border-[var(--border-hairline)] pb-2">
                <span className="text-[var(--text-muted)]">Memory presentation</span>
                <span className="text-[var(--text-primary)]">{hw.memoryTypeLabel}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-[var(--text-muted)]">Swap capacity</span>
                <span className="font-mono tabular-nums text-[var(--text-primary)]">
                  {mem.swapTotalBytes > 0 ? formatBytes(mem.swapTotalBytes, 2) : 'Disabled (0 B)'}
                </span>
              </div>
            </div>
          )}
        </article>

        <article className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] xl:col-span-5">
          <div className="border-b border-[var(--border-hairline)] px-5 py-3.5">
            <h2 className="font-display text-sm font-semibold text-[var(--text-primary)]">
              Live memory page counters
            </h2>
          </div>
          <div className="divide-y divide-[var(--border-hairline)]">
            <SpecRow label="Active pages" value={formatBytes(mem.activeBytes, 1)} mono />
            <SpecRow label="Active (anonymous)" value={formatBytes(mem.activeAnonBytes, 1)} mono />
            <SpecRow label="Active (file-backed)" value={formatBytes(mem.activeFileBytes, 1)} mono />
            <SpecRow label="Inactive pages" value={formatBytes(mem.inactiveBytes, 1)} mono />
            <SpecRow label="Page cache" value={formatBytes(mem.cachedBytes, 1)} mono />
            <SpecRow label="Kernel slab" value={formatBytes(mem.slabBytes, 1)} mono />
            <SpecRow label="Dirty pages" value={formatBytes(mem.dirtyBytes, 1)} mono />
            <SpecRow label="Swap cached" value={formatBytes(mem.swapCachedBytes, 1)} mono />
          </div>
        </article>
      </div>
    </div>
  );
}
