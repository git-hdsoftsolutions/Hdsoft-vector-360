export function buildAgentScriptSource(): string {
  return `#!/usr/bin/env node
// Hdsoft Vector 360 Remote Node Agent (zero dependencies, Node 18+)
// Cross-platform Usage (Windows CMD, PowerShell, macOS, Linux):
//   node hdsoft-vector-360-agent.mjs --url="https://your-server-url" --node="node-xxxx" --token="vkt_xxxx"
// Or with environment variables:
//   VECTOR360_URL, VECTOR360_NODE_ID, VECTOR360_TOKEN

import fs from 'node:fs';
import os from 'node:os';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

function readArg(flag) {
  const prefix = '--' + flag + '=';
  for (let i = 2; i < process.argv.length; i++) {
    const arg = process.argv[i];
    if (arg.startsWith(prefix)) return arg.slice(prefix.length).replace(/^["']|["']$/g, '');
    if (arg === '--' + flag && process.argv[i + 1]) return process.argv[i + 1].replace(/^["']|["']$/g, '');
  }
  return '';
}

const SERVER_URL = (readArg('url') || process.env.VECTOR360_URL || process.env.VEKTOR_URL || '').replace(/\\/+$/, '');
const NODE_ID = readArg('node') || process.env.VECTOR360_NODE_ID || process.env.VEKTOR_NODE_ID || '';
const TOKEN = readArg('token') || process.env.VECTOR360_TOKEN || process.env.VEKTOR_TOKEN || '';
const INTERVAL_MS = Math.max(1000, Number(readArg('interval') || process.env.VECTOR360_INTERVAL_MS || process.env.VEKTOR_INTERVAL_MS || 1000));

if (!SERVER_URL || !NODE_ID || !TOKEN) {
  console.error('Missing required arguments. Pass --url, --node, and --token (or set VECTOR360_URL, VECTOR360_NODE_ID, VECTOR360_TOKEN).');
  process.exit(1);
}

const safeRead = (p) => { try { return fs.readFileSync(p, 'utf8').trim(); } catch { return ''; } };
const endpoint = SERVER_URL + '/api/agents/' + encodeURIComponent(NODE_ID) + '/telemetry';

function mapSmbiosMemType(code) {
  const n = Number(code);
  const map = { 20: 'DDR', 21: 'DDR2', 24: 'DDR3', 26: 'DDR4', 34: 'DDR5' };
  return map[n] || 'DRAM';
}

function mapFormFactor(code) {
  const n = Number(code);
  const map = { 8: 'DIMM', 12: 'SODIMM', 13: 'SRIMM' };
  return map[n] || 'DIMM';
}

function formatBytesSimple(bytes) {
  if (!bytes || bytes <= 0) return '0 B';
  const gb = bytes / (1024 * 1024 * 1024);
  if (gb >= 1) return Math.round(gb) + ' GB';
  return Math.round(bytes / (1024 * 1024)) + ' MB';
}

function getIpAddresses() {
  const ips = [];
  for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
    if (!addrs || name === 'lo') continue;
    for (const a of addrs) {
      if (!a.internal) ips.push(a.address);
    }
  }
  return ips.slice(0, 6);
}

function getHardware() {
  const cpus = os.cpus();
  let cpuModel = (cpus[0] && cpus[0].model ? cpus[0].model.trim() : '') || 'Unknown CPU';
  let cpuVendor = cpuModel.toLowerCase().includes('amd') ? 'AMD' : cpuModel.toLowerCase().includes('intel') ? 'Intel' : cpuModel.toLowerCase().includes('apple') ? 'Apple' : 'Unknown';
  let cpuFamily = '—';
  let cpuModelNumber = '—';
  let cpuStepping = '—';
  let cpuCacheSize = '—';
  let cpuClockMhz = (cpus[0] && cpus[0].speed) || 0;
  let cpuBogomips = 0;
  let cpuSockets = 1;
  let cpuCoresPerSocket = cpus.length;
  let cpuThreadsPerCore = 1;
  let cpuVirtualization = 'Not reported';
  let cpuAddressSizes = '—';
  let cpuFlags = [];
  const memoryModules = [];
  let osPrettyName = os.type() + ' ' + os.release();
  let systemVendor = 'Not exposed';
  let systemModel = os.platform() + ' ' + os.arch();
  let boardVendor = 'Not exposed';
  let boardName = 'Not exposed';
  let biosVendor = 'Not exposed';
  let biosVersion = 'Not exposed';

  if (process.platform === 'linux') {
    const osRel = safeRead('/etc/os-release');
    const m = /^PRETTY_NAME="?([^"\\n]+)"?/m.exec(osRel);
    if (m) osPrettyName = m[1];

    const cpuInfo = safeRead('/proc/cpuinfo');
    const kv = new Map();
    for (const line of cpuInfo.split('\\n')) {
      const idx = line.indexOf(':');
      if (idx === -1) continue;
      const k = line.slice(0, idx).trim().toLowerCase();
      const v = line.slice(idx + 1).trim();
      if (!kv.has(k) && v) kv.set(k, v);
    }
    if (kv.get('model name')) cpuModel = kv.get('model name');
    const vid = kv.get('vendor_id') || '';
    if (vid === 'AuthenticAMD') cpuVendor = 'AMD';
    else if (vid === 'GenuineIntel') cpuVendor = 'Intel';
    cpuFamily = kv.get('cpu family') || cpuFamily;
    cpuModelNumber = kv.get('model') || cpuModelNumber;
    cpuStepping = kv.get('stepping') || cpuStepping;
    cpuCacheSize = kv.get('cache size') || cpuCacheSize;
    cpuBogomips = Number(kv.get('bogomips') || 0);
    cpuAddressSizes = kv.get('address sizes') || cpuAddressSizes;
    const notable = new Set(['avx512f', 'avx2', 'avx', 'aes', 'vaes', 'sha_ni', 'sse4_2', 'sse4_1', 'fma', 'f16c', 'rdrand', 'rdseed', 'svm', 'vmx', 'bmi2', 'x2apic']);
    cpuFlags = (kv.get('flags') || '').split(/\\s+/).filter((f) => notable.has(f));

    systemVendor = safeRead('/sys/class/dmi/id/sys_vendor') || systemVendor;
    systemModel = safeRead('/sys/class/dmi/id/product_name') || systemModel;
    boardVendor = safeRead('/sys/class/dmi/id/board_vendor') || boardVendor;
    boardName = safeRead('/sys/class/dmi/id/board_name') || boardName;
    biosVendor = safeRead('/sys/class/dmi/id/bios_vendor') || biosVendor;
    biosVersion = safeRead('/sys/class/dmi/id/bios_version') || biosVersion;

    try {
      const out = execFileSync('dmidecode', ['-t', 'memory'], { timeout: 1500, encoding: 'utf8' });
      for (const block of out.split('Memory Device').slice(1)) {
        const f = (k) => {
          const match = new RegExp('^\\\\s*' + k + ':\\\\s*(.+)$', 'mi').exec(block);
          return match && match[1] ? match[1].trim() : '';
        };
        const size = f('Size');
        if (!size || size.toLowerCase().includes('no module')) continue;
        memoryModules.push({
          slot: f('Locator') || 'DIMM ' + (memoryModules.length + 1),
          sizeLabel: size,
          type: f('Type') || 'DRAM',
          speed: f('Configured Memory Speed') || f('Speed') || 'Unknown',
          manufacturer: f('Manufacturer') || 'Unknown',
          partNumber: f('Part Number') || 'Unknown',
          formFactor: f('Form Factor') || 'DIMM',
        });
      }
    } catch {}
  } else if (process.platform === 'win32') {
    try {
      const psScript = [
        '$cs = Get-CimInstance Win32_ComputerSystem | Select-Object -First 1 Manufacturer,Model',
        '$cpu = Get-CimInstance Win32_Processor | Select-Object -First 1 Name,Manufacturer,NumberOfCores,NumberOfLogicalProcessors,MaxClockSpeed,L3CacheSize,Family,Stepping,VirtualizationFirmwareEnabled',
        '$bb = Get-CimInstance Win32_BaseBoard | Select-Object -First 1 Manufacturer,Product',
        '$bios = Get-CimInstance Win32_BIOS | Select-Object -First 1 Manufacturer,SMBIOSBIOSVersion',
        '$os = Get-CimInstance Win32_OperatingSystem | Select-Object -First 1 Caption,Version',
        '$mem = @(Get-CimInstance Win32_PhysicalMemory | Select-Object DeviceLocator,BankLabel,Capacity,Speed,ConfiguredClockSpeed,Manufacturer,PartNumber,FormFactor,SMBIOSMemoryType)',
        '@{ cs=$cs; cpu=$cpu; bb=$bb; bios=$bios; os=$os; mem=$mem } | ConvertTo-Json -Depth 4 -Compress'
      ].join('; ');
      const rawJson = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psScript], { timeout: 5000, encoding: 'utf8' });
      const info = JSON.parse(rawJson);
      if (info.cpu) {
        if (info.cpu.Name) cpuModel = String(info.cpu.Name).trim();
        if (info.cpu.Manufacturer) {
          const m = String(info.cpu.Manufacturer);
          cpuVendor = m.includes('AMD') ? 'AMD' : m.includes('Intel') ? 'Intel' : m;
        }
        if (info.cpu.MaxClockSpeed) cpuClockMhz = Number(info.cpu.MaxClockSpeed) || cpuClockMhz;
        if (info.cpu.L3CacheSize) cpuCacheSize = info.cpu.L3CacheSize + ' KB';
        if (info.cpu.NumberOfCores) cpuCoresPerSocket = Number(info.cpu.NumberOfCores) || cpuCoresPerSocket;
        if (info.cpu.NumberOfLogicalProcessors && cpuCoresPerSocket > 0) {
          cpuThreadsPerCore = Math.max(1, Math.round(Number(info.cpu.NumberOfLogicalProcessors) / cpuCoresPerSocket));
        }
        if (info.cpu.Family !== undefined) cpuFamily = String(info.cpu.Family);
        if (info.cpu.Stepping !== undefined && info.cpu.Stepping !== null) cpuStepping = String(info.cpu.Stepping);
        if (info.cpu.VirtualizationFirmwareEnabled !== undefined) {
          cpuVirtualization = info.cpu.VirtualizationFirmwareEnabled ? 'Enabled (Firmware)' : 'Disabled';
        }
      }
      if (info.cs) {
        if (info.cs.Manufacturer) systemVendor = String(info.cs.Manufacturer).trim();
        if (info.cs.Model) systemModel = String(info.cs.Model).trim();
      }
      if (info.bb) {
        if (info.bb.Manufacturer) boardVendor = String(info.bb.Manufacturer).trim();
        if (info.bb.Product) boardName = String(info.bb.Product).trim();
      }
      if (info.bios) {
        if (info.bios.Manufacturer) biosVendor = String(info.bios.Manufacturer).trim();
        if (info.bios.SMBIOSBIOSVersion) biosVersion = String(info.bios.SMBIOSBIOSVersion).trim();
      }
      if (info.os && info.os.Caption) {
        osPrettyName = String(info.os.Caption).trim();
      }
      if (Array.isArray(info.mem)) {
        for (const d of info.mem) {
          if (!d || !d.Capacity) continue;
          const speedVal = Number(d.ConfiguredClockSpeed || d.Speed || 0);
          memoryModules.push({
            slot: String(d.DeviceLocator || d.BankLabel || ('DIMM ' + (memoryModules.length + 1))).trim(),
            sizeLabel: formatBytesSimple(Number(d.Capacity)),
            type: mapSmbiosMemType(d.SMBIOSMemoryType),
            speed: speedVal > 0 ? speedVal + ' MT/s' : 'Unknown',
            manufacturer: String(d.Manufacturer || 'Unknown').trim(),
            partNumber: String(d.PartNumber || 'Unknown').trim(),
            formFactor: mapFormFactor(d.FormFactor),
          });
        }
      }
    } catch {}
  } else if (process.platform === 'darwin') {
    try {
      const spRaw = execFileSync('system_profiler', ['SPHardwareDataType', 'SPMemoryDataType', '-json'], { timeout: 4000, encoding: 'utf8' });
      const sp = JSON.parse(spRaw);
      const hw = sp.SPHardwareDataType && sp.SPHardwareDataType[0];
      if (hw) {
        systemVendor = 'Apple';
        systemModel = hw.machine_model || hw.machine_name || systemModel;
        if (hw.chip_type || hw.cpu_type) cpuModel = hw.chip_type || hw.cpu_type;
        if (hw.boot_rom_version) biosVersion = hw.boot_rom_version;
        biosVendor = 'Apple EFI';
      }
      const memItems = sp.SPMemoryDataType && sp.SPMemoryDataType[0] && sp.SPMemoryDataType[0]._items;
      if (Array.isArray(memItems)) {
        for (const d of memItems) {
          if (!d.dimm_size || d.dimm_size === 'Empty') continue;
          memoryModules.push({
            slot: d._name || 'Slot ' + (memoryModules.length + 1),
            sizeLabel: d.dimm_size,
            type: d.dimm_type || 'RAM',
            speed: d.dimm_speed || 'Unified',
            manufacturer: d.dimm_manufacturer || 'Apple',
            partNumber: d.dimm_part_number || '—',
            formFactor: 'Integrated',
          });
        }
      }
    } catch {}
  }

  return {
    cpuVendor,
    cpuModel,
    cpuRawModel: cpuModel,
    cpuFamily,
    cpuModelNumber,
    cpuStepping,
    cpuCacheSize,
    cpuClockMhz: Math.round(cpuClockMhz),
    cpuBogomips,
    cpuSockets,
    cpuCoresPerSocket,
    cpuThreadsPerCore,
    cpuVirtualization,
    cpuAddressSizes,
    cpuFlags,
    memoryTypeLabel: memoryModules.length ? memoryModules.length + 'x ' + memoryModules[0].type + ' (' + memoryModules[0].formFactor + ')' : 'System RAM',
    memorySpeedLabel: memoryModules.length ? memoryModules[0].speed : 'Not exposed',
    memorySource: memoryModules.length ? 'dmi' : 'virtualized',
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

const staticHw = getHardware();

let prevCpu = os.cpus();
let prevProcCpu = null;
let prevNet = new Map();
let prevDiskIo = null;
let prevTs = Date.now();

// Cached async snapshots for platforms without /proc (Windows / macOS) and processes/filesystems
let cachedProcesses = [];
let cachedFilesystems = [];
let cachedDiskIoRates = { readBps: 0, writeBps: 0, totalReadBytes: 0, totalWriteBytes: 0, readOpsPerSec: 0, writeOpsPerSec: 0 };
let cachedWinNet = null;
let lastSlowPollTs = 0;
let slowPollInFlight = false;

async function pollSlowMetrics(dtSec) {
  if (slowPollInFlight) return;
  slowPollInFlight = true;
  try {
    if (process.platform === 'linux') {
      try {
        const { stdout } = await execFileAsync('ps', ['-eo', 'pid,user,%cpu,%mem,rss,nlwp,stat,etime,args', '--sort=-%cpu'], { timeout: 2000, maxBuffer: 1024 * 1024 });
        const procs = [];
        for (const line of stdout.trim().split('\\n').slice(1, 51)) {
          const m = /^\\s*(\\d+)\\s+(\\S+)\\s+([\\d.]+)\\s+([\\d.]+)\\s+(\\d+)\\s+(\\d+)\\s+(\\S+)\\s+(\\S+)\\s+(.+)$/.exec(line);
          if (!m) continue;
          procs.push({ pid: Number(m[1]), user: m[2], cpuPercent: Number(m[3]), memPercent: Number(m[4]), rssBytes: Number(m[5]) * 1024, threads: Number(m[6]), state: m[7], elapsed: m[8], command: m[9].trim().slice(0, 120) });
        }
        cachedProcesses = procs;
      } catch {}

      try {
        const { stdout } = await execFileAsync('df', ['-kP'], { timeout: 2000 });
        const fss = [];
        for (const line of stdout.trim().split('\\n').slice(1)) {
          const p = line.trim().split(/\\s+/);
          if (p.length < 6) continue;
          const total = Number(p[1] || 0) * 1024;
          const used = Number(p[2] || 0) * 1024;
          const avail = Number(p[3] || 0) * 1024;
          if (total <= 0) continue;
          fss.push({ filesystem: p[0], mountpoint: p.slice(5).join(' '), totalBytes: total, usedBytes: used, availableBytes: avail, usedPercent: Number(((used / total) * 100).toFixed(1)) });
        }
        if (fss.length) cachedFilesystems = fss;
      } catch {}
    } else if (process.platform === 'win32') {
      try {
        const ps = [
          '$drives = @(Get-PSDrive -PSProvider FileSystem | Where-Object { $_.Used -ne $null -and ($_.Used + $_.Free) -gt 0 } | Select-Object Name,Root,Used,Free)',
          '$net = @(Get-NetAdapterStatistics | Select-Object Name,ReceivedBytes,SentBytes,ReceivedUnicastPackets,SentUnicastPackets)',
          '$disk = Get-CimInstance Win32_PerfRawData_PerfDisk_PhysicalDisk | Where-Object { $_.Name -eq "_Total" } | Select-Object -First 1 DiskReadBytesPersec,DiskWriteBytesPersec,DiskReadsPersec,DiskWritesPersec',
          '$procs = @(Get-Process | Sort-Object WorkingSet64 -Descending | Select-Object -First 35 Id,ProcessName,WorkingSet64,CPU,@{N="Threads";E={$_.Threads.Count}})',
          '@{ drives=$drives; net=$net; disk=$disk; procs=$procs } | ConvertTo-Json -Depth 3 -Compress'
        ].join('; ');
        const { stdout } = await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { timeout: 3500, maxBuffer: 2 * 1024 * 1024 });
        const data = JSON.parse(stdout);
        const totalMem = Math.max(1, os.totalmem());

        if (Array.isArray(data.drives)) {
          cachedFilesystems = data.drives.map((d) => {
            const used = Number(d.Used || 0);
            const free = Number(d.Free || 0);
            const total = used + free;
            return {
              filesystem: String(d.Name || 'Drive') + ':',
              mountpoint: String(d.Root || (d.Name + ':\\\\')),
              totalBytes: total,
              usedBytes: used,
              availableBytes: free,
              usedPercent: total > 0 ? Number(((used / total) * 100).toFixed(1)) : 0,
            };
          });
        }

        if (Array.isArray(data.net)) {
          const ifaces = [];
          let rxBps = 0, txBps = 0, totalRxBytes = 0, totalTxBytes = 0, rxPps = 0, txPps = 0;
          for (const n of data.net) {
            if (!n || !n.Name) continue;
            const rxB = Number(n.ReceivedBytes || 0);
            const txB = Number(n.SentBytes || 0);
            const rxP = Number(n.ReceivedUnicastPackets || 0);
            const txP = Number(n.SentUnicastPackets || 0);
            const prev = prevNet.get(n.Name);
            const rRate = prev && dtSec > 0 ? Math.max(0, (rxB - prev.rxB) / dtSec) : 0;
            const tRate = prev && dtSec > 0 ? Math.max(0, (txB - prev.txB) / dtSec) : 0;
            const rpRate = prev && dtSec > 0 ? Math.max(0, (rxP - prev.rxP) / dtSec) : 0;
            const tpRate = prev && dtSec > 0 ? Math.max(0, (txP - prev.txP) / dtSec) : 0;
            prevNet.set(n.Name, { rxB, txB, rxP, txP });
            ifaces.push({ name: n.Name, rxBytes: rxB, txBytes: txB, rxBps: Math.round(rRate), txBps: Math.round(tRate), rxPackets: rxP, txPackets: txP, rxErrors: 0, txErrors: 0, rxDrops: 0, txDrops: 0, isLoopback: false });
            rxBps += rRate; txBps += tRate; totalRxBytes += rxB; totalTxBytes += txB; rxPps += rpRate; txPps += tpRate;
          }
          cachedWinNet = {
            rxBps: Math.round(rxBps),
            txBps: Math.round(txBps),
            totalRxBytes,
            totalTxBytes,
            packetsRxPerSec: Number(rxPps.toFixed(1)),
            packetsTxPerSec: Number(txPps.toFixed(1)),
            errorsTotal: 0,
            dropsTotal: 0,
            interfaces: ifaces,
            primaryInterface: (ifaces[0] && ifaces[0].name) || 'Ethernet',
          };
        }

        if (data.disk) {
          const rb = Number(data.disk.DiskReadBytesPersec || 0);
          const wb = Number(data.disk.DiskWriteBytesPersec || 0);
          const ro = Number(data.disk.DiskReadsPersec || 0);
          const wo = Number(data.disk.DiskWritesPersec || 0);
          if (prevDiskIo && dtSec > 0) {
            cachedDiskIoRates = {
              readBps: Math.round(Math.max(0, (rb - prevDiskIo.rb) / dtSec)),
              writeBps: Math.round(Math.max(0, (wb - prevDiskIo.wb) / dtSec)),
              totalReadBytes: rb,
              totalWriteBytes: wb,
              readOpsPerSec: Number(Math.max(0, (ro - prevDiskIo.ro) / dtSec).toFixed(1)),
              writeOpsPerSec: Number(Math.max(0, (wo - prevDiskIo.wo) / dtSec).toFixed(1)),
            };
          } else {
            cachedDiskIoRates.totalReadBytes = rb;
            cachedDiskIoRates.totalWriteBytes = wb;
          }
          prevDiskIo = { rb, wb, ro, wo };
        }

        if (Array.isArray(data.procs)) {
          cachedProcesses = data.procs.map((p) => {
            const rss = Number(p.WorkingSet64 || 0);
            return {
              pid: Number(p.Id || 0),
              user: 'local',
              cpuPercent: Number((Number(p.CPU || 0)).toFixed(1)),
              memPercent: Number(((rss / totalMem) * 100).toFixed(1)),
              rssBytes: rss,
              threads: Number(p.Threads || 1),
              state: 'R',
              elapsed: '—',
              command: String(p.ProcessName || 'process'),
            };
          });
        }
      } catch {}
    } else if (process.platform === 'darwin') {
      try {
        const { stdout } = await execFileAsync('df', ['-kP'], { timeout: 2000 });
        const fss = [];
        for (const line of stdout.trim().split('\\n').slice(1)) {
          const p = line.trim().split(/\\s+/);
          if (p.length < 6) continue;
          const total = Number(p[1] || 0) * 1024;
          const used = Number(p[2] || 0) * 1024;
          const avail = Number(p[3] || 0) * 1024;
          if (total <= 0) continue;
          fss.push({ filesystem: p[0], mountpoint: p.slice(5).join(' '), totalBytes: total, usedBytes: used, availableBytes: avail, usedPercent: Number(((used / total) * 100).toFixed(1)) });
        }
        if (fss.length) cachedFilesystems = fss;
      } catch {}
      try {
        const { stdout } = await execFileAsync('ps', ['-axo', 'pid,user,%cpu,%mem,rss,state,etime,comm', '-r'], { timeout: 2000 });
        const procs = [];
        for (const line of stdout.trim().split('\\n').slice(1, 51)) {
          const m = /^\\s*(\\d+)\\s+(\\S+)\\s+([\\d.]+)\\s+([\\d.]+)\\s+(\\d+)\\s+(\\S+)\\s+(\\S+)\\s+(.+)$/.exec(line);
          if (!m) continue;
          procs.push({ pid: Number(m[1]), user: m[2], cpuPercent: Number(m[3]), memPercent: Number(m[4]), rssBytes: Number(m[5]) * 1024, threads: 1, state: m[6], elapsed: m[7], command: m[8].trim().slice(0, 120) });
        }
        cachedProcesses = procs;
      } catch {}
    }
  } finally {
    slowPollInFlight = false;
  }
}

function sampleCpu() {
  const procStat = process.platform === 'linux' ? safeRead('/proc/stat') : '';
  if (procStat) {
    const parseT = (parts) => ({
      user: Number(parts[0] || 0), nice: Number(parts[1] || 0), system: Number(parts[2] || 0), idle: Number(parts[3] || 0),
      iowait: Number(parts[4] || 0), irq: Number(parts[5] || 0), softirq: Number(parts[6] || 0), steal: Number(parts[7] || 0),
    });
    const deltaT = (prev, curr) => {
      if (!prev) return { percent: 0, userPercent: 0, systemPercent: 0, iowaitPercent: 0, idlePercent: 100, irqPercent: 0 };
      const du = Math.max(0, curr.user - prev.user) + Math.max(0, curr.nice - prev.nice);
      const ds = Math.max(0, curr.system - prev.system);
      const di = Math.max(0, curr.idle - prev.idle);
      const dw = Math.max(0, curr.iowait - prev.iowait);
      const dq = Math.max(0, curr.irq - prev.irq) + Math.max(0, curr.softirq - prev.softirq) + Math.max(0, curr.steal - prev.steal);
      const tot = du + ds + di + dw + dq;
      if (tot <= 0) return { percent: 0, userPercent: 0, systemPercent: 0, iowaitPercent: 0, idlePercent: 100, irqPercent: 0 };
      const busy = tot - di - dw;
      return {
        percent: Number(((busy / tot) * 100).toFixed(1)),
        userPercent: Number(((du / tot) * 100).toFixed(1)),
        systemPercent: Number(((ds / tot) * 100).toFixed(1)),
        iowaitPercent: Number(((dw / tot) * 100).toFixed(1)),
        idlePercent: Number((((di + dw) / tot) * 100).toFixed(1)),
        irqPercent: Number(((dq / tot) * 100).toFixed(1)),
      };
    };
    const nextMap = new Map();
    let agg = { percent: 0, userPercent: 0, systemPercent: 0, iowaitPercent: 0, idlePercent: 100, irqPercent: 0 };
    const cores = [];
    for (const line of procStat.split('\\n')) {
      if (line.startsWith('cpu ')) {
        const curr = parseT(line.trim().split(/\\s+/).slice(1));
        agg = deltaT(prevProcCpu ? prevProcCpu.get('all') : null, curr);
        nextMap.set('all', curr);
      } else if (/^cpu\\d+\\s/.test(line)) {
        const tok = line.trim().split(/\\s+/);
        const id = Number(tok[0].slice(3));
        const curr = parseT(tok.slice(1));
        const d = deltaT(prevProcCpu ? prevProcCpu.get(id) : null, curr);
        nextMap.set(id, curr);
        cores.push({ id, percent: d.percent, userPercent: d.userPercent, systemPercent: d.systemPercent });
      }
    }
    prevProcCpu = nextMap;
    cores.sort((a, b) => a.id - b.id);
    const [l1, l5, l15] = os.loadavg();
    return {
      ...agg,
      cores,
      load1m: Number(l1.toFixed(2)),
      load5m: Number(l5.toFixed(2)),
      load15m: Number(l15.toFixed(2)),
      model: staticHw.cpuModel,
      coreCount: cores.length || os.cpus().length,
      speedMhz: (os.cpus()[0] && os.cpus()[0].speed) || staticHw.cpuClockMhz,
    };
  }

  const curr = os.cpus();
  let sumBusy = 0, sumUser = 0, sumSys = 0, sumTotal = 0;
  const cores = curr.map((c, i) => {
    const p = prevCpu[i] || c;
    const dUser = Math.max(0, c.times.user - p.times.user);
    const dSys = Math.max(0, c.times.sys - p.times.sys);
    const dIdle = Math.max(0, c.times.idle - p.times.idle);
    const dIrq = Math.max(0, c.times.irq - p.times.irq);
    const tot = dUser + dSys + dIdle + dIrq;
    sumUser += dUser; sumSys += dSys; sumBusy += dUser + dSys + dIrq; sumTotal += tot;
    return {
      id: i,
      percent: tot > 0 ? Number((((dUser + dSys + dIrq) / tot) * 100).toFixed(1)) : 0,
      userPercent: tot > 0 ? Number(((dUser / tot) * 100).toFixed(1)) : 0,
      systemPercent: tot > 0 ? Number(((dSys / tot) * 100).toFixed(1)) : 0,
    };
  });
  prevCpu = curr;
  const [l1, l5, l15] = os.loadavg();
  const pct = sumTotal > 0 ? (sumBusy / sumTotal) * 100 : 0;
  return {
    percent: Number(pct.toFixed(1)),
    userPercent: sumTotal > 0 ? Number(((sumUser / sumTotal) * 100).toFixed(1)) : 0,
    systemPercent: sumTotal > 0 ? Number(((sumSys / sumTotal) * 100).toFixed(1)) : 0,
    iowaitPercent: 0,
    idlePercent: Number((100 - pct).toFixed(1)),
    irqPercent: 0,
    cores,
    load1m: Number(l1.toFixed(2)),
    load5m: Number(l5.toFixed(2)),
    load15m: Number(l15.toFixed(2)),
    model: staticHw.cpuModel,
    coreCount: curr.length,
    speedMhz: (curr[0] && curr[0].speed) || staticHw.cpuClockMhz,
  };
}

function sampleMemory() {
  if (process.platform === 'linux') {
    const txt = safeRead('/proc/meminfo');
    if (txt) {
      const m = new Map();
      for (const line of txt.split('\\n')) {
        const match = /^([^:]+):\\s+(\\d+)/.exec(line);
        if (match) m.set(match[1].trim(), Number(match[2]) * 1024);
      }
      const totalBytes = m.get('MemTotal') ?? os.totalmem();
      const freeBytes = m.get('MemFree') ?? os.freemem();
      const buffersBytes = m.get('Buffers') ?? 0;
      const cachedBytes = m.get('Cached') ?? 0;
      const slabBytes = m.get('Slab') ?? 0;
      const availableBytes = m.get('MemAvailable') ?? (freeBytes + buffersBytes + cachedBytes);
      const usedBytes = Math.max(0, totalBytes - availableBytes);
      const swapTotalBytes = m.get('SwapTotal') ?? 0;
      const swapFreeBytes = m.get('SwapFree') ?? 0;
      const swapUsedBytes = Math.max(0, swapTotalBytes - swapFreeBytes);
      return {
        totalBytes,
        usedBytes,
        availableBytes,
        freeBytes,
        buffersBytes,
        cachedBytes,
        slabBytes,
        activeBytes: m.get('Active') ?? usedBytes,
        inactiveBytes: m.get('Inactive') ?? 0,
        activeAnonBytes: m.get('Active(anon)') ?? 0,
        activeFileBytes: m.get('Active(file)') ?? 0,
        dirtyBytes: m.get('Dirty') ?? 0,
        swapCachedBytes: m.get('SwapCached') ?? 0,
        usedPercent: Number(((usedBytes / Math.max(1, totalBytes)) * 100).toFixed(1)),
        swapTotalBytes,
        swapUsedBytes,
        swapFreeBytes,
        swapPercent: swapTotalBytes > 0 ? Number(((swapUsedBytes / swapTotalBytes) * 100).toFixed(1)) : 0,
      };
    }
  }
  const totalMem = os.totalmem();
  const freeMem = os.freemem();
  const usedMem = Math.max(0, totalMem - freeMem);
  return { totalBytes: totalMem, usedBytes: usedMem, availableBytes: freeMem, freeBytes: freeMem, usedPercent: Number(((usedMem / Math.max(1, totalMem)) * 100).toFixed(1)) };
}

function sampleNet(dtSec) {
  if (process.platform === 'win32' && cachedWinNet) return cachedWinNet;
  const txt = process.platform === 'linux' ? safeRead('/proc/net/dev') : '';
  const interfaces = [];
  let rxBps = 0, txBps = 0, totalRxBytes = 0, totalTxBytes = 0, rxPps = 0, txPps = 0;
  if (txt) {
    for (const line of txt.split('\\n').slice(2)) {
      const idx = line.indexOf(':');
      if (idx === -1) continue;
      const name = line.slice(0, idx).trim();
      const p = line.slice(idx + 1).trim().split(/\\s+/);
      const rxB = Number(p[0] || 0), txB = Number(p[8] || 0);
      const rxP = Number(p[1] || 0), txP = Number(p[9] || 0);
      const prev = prevNet.get(name);
      const rRate = prev && dtSec > 0 ? Math.max(0, (rxB - prev.rxB) / dtSec) : 0;
      const tRate = prev && dtSec > 0 ? Math.max(0, (txB - prev.txB) / dtSec) : 0;
      const rpRate = prev && dtSec > 0 ? Math.max(0, (rxP - prev.rxP) / dtSec) : 0;
      const tpRate = prev && dtSec > 0 ? Math.max(0, (txP - prev.txP) / dtSec) : 0;
      prevNet.set(name, { rxB, txB, rxP, txP });
      const isLo = name === 'lo';
      interfaces.push({ name, rxBytes: rxB, txBytes: txB, rxBps: Math.round(rRate), txBps: Math.round(tRate), rxPackets: rxP, txPackets: txP, rxErrors: Number(p[2] || 0), txErrors: Number(p[10] || 0), rxDrops: Number(p[3] || 0), txDrops: Number(p[11] || 0), isLoopback: isLo });
      if (!isLo) { rxBps += rRate; txBps += tRate; totalRxBytes += rxB; totalTxBytes += txB; rxPps += rpRate; txPps += tpRate; }
    }
  } else {
    for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
      if (!addrs) continue;
      const isLo = addrs.every((a) => a.internal);
      interfaces.push({ name, rxBytes: 0, txBytes: 0, rxBps: 0, txBps: 0, rxPackets: 0, txPackets: 0, rxErrors: 0, txErrors: 0, rxDrops: 0, txDrops: 0, isLoopback: isLo });
    }
  }
  const primary = interfaces.find((i) => !i.isLoopback);
  return {
    rxBps: Math.round(rxBps),
    txBps: Math.round(txBps),
    totalRxBytes,
    totalTxBytes,
    packetsRxPerSec: Number(rxPps.toFixed(1)),
    packetsTxPerSec: Number(txPps.toFixed(1)),
    errorsTotal: 0,
    dropsTotal: 0,
    interfaces,
    primaryInterface: (primary && primary.name) || 'eth0',
  };
}

function sampleDisk(dtSec) {
  let filesystems = cachedFilesystems;
  if (!filesystems.length) {
    try {
      const rootPath = process.platform === 'win32' ? (process.env.SystemDrive || 'C:') + '\\\\' : '/';
      const st = fs.statfsSync(rootPath);
      const total = st.blocks * st.bsize;
      const avail = st.bavail * st.bsize;
      const used = Math.max(0, total - st.bfree * st.bsize);
      const pct = total > 0 ? Number(((used / total) * 100).toFixed(1)) : 0;
      filesystems = [{ filesystem: process.platform === 'win32' ? rootPath : 'rootfs', mountpoint: rootPath, totalBytes: total, usedBytes: used, availableBytes: avail, usedPercent: pct }];
    } catch {}
  }

  let io = cachedDiskIoRates;
  if (process.platform === 'linux') {
    const ds = safeRead('/proc/diskstats');
    if (ds) {
      let rs = 0, ws = 0, ro = 0, wo = 0;
      for (const line of ds.split('\\n')) {
        const p = line.trim().split(/\\s+/);
        if (p.length < 14 || /^(loop|ram|fd|dm-)/.test(p[2])) continue;
        ro += Number(p[3] || 0); rs += Number(p[5] || 0); wo += Number(p[7] || 0); ws += Number(p[9] || 0);
      }
      const rb = rs * 512, wb = ws * 512;
      if (prevDiskIo && dtSec > 0) {
        io = {
          readBps: Math.round(Math.max(0, (rb - prevDiskIo.rb) / dtSec)),
          writeBps: Math.round(Math.max(0, (wb - prevDiskIo.wb) / dtSec)),
          totalReadBytes: rb,
          totalWriteBytes: wb,
          readOpsPerSec: Number(Math.max(0, (ro - prevDiskIo.ro) / dtSec).toFixed(1)),
          writeOpsPerSec: Number(Math.max(0, (wo - prevDiskIo.wo) / dtSec).toFixed(1)),
        };
      }
      prevDiskIo = { rb, wb, ro, wo };
    }
  }

  const root = filesystems.find((f) => f.mountpoint === '/' || f.mountpoint.toUpperCase().startsWith('C:')) || filesystems[0];
  return {
    ...io,
    primaryUsedPercent: root ? root.usedPercent : 0,
    primaryTotalBytes: root ? root.totalBytes : 0,
    primaryUsedBytes: root ? root.usedBytes : 0,
    filesystems,
    ioScope: 'host',
  };
}

async function tick() {
  const now = Date.now();
  const dtSec = Math.max(0.2, (now - prevTs) / 1000);
  prevTs = now;

  if (now - lastSlowPollTs >= 2000) {
    lastSlowPollTs = now;
    pollSlowMetrics(dtSec);
  }

  const mem = sampleMemory();
  const payload = {
    agentVersion: '1.2.0',
    cpu: sampleCpu(),
    memory: mem,
    disk: sampleDisk(dtSec),
    network: sampleNet(dtSec),
    host: {
      hostname: os.hostname(),
      platform: os.type() + ' ' + os.platform(),
      release: os.release(),
      arch: os.arch(),
      nodeVersion: process.version,
      uptimeSeconds: Math.floor(os.uptime()),
      cpuModel: staticHw.cpuModel,
      cpuCount: os.cpus().length,
      totalMemoryBytes: mem.totalBytes,
    },
    hardware: staticHw,
    processes: cachedProcesses,
  };
  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + TOKEN },
      body: JSON.stringify(payload),
    });
    const ct = res.headers.get('content-type') || '';
    if (ct.includes('text/html')) {
      console.error('Server returned HTML instead of JSON. This URL may require browser login — use your public Railway or LAN Hdsoft Vector 360 URL.');
    } else if (!res.ok) {
      console.error('Server responded ' + res.status);
    }
  } catch (err) {
    console.error('Push failed:', err.message);
  }
}

console.log('Hdsoft Vector 360 agent (' + process.platform + ') streaming to ' + endpoint + ' every ' + INTERVAL_MS + 'ms');
await pollSlowMetrics(1);
tick();
setInterval(tick, INTERVAL_MS);
`;
}
