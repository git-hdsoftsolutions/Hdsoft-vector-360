export function buildAgentScriptSource(): string {
  return `#!/usr/bin/env node
// Vektor Remote Node Agent (zero dependencies, Node 18+)
// Cross-platform Usage (Windows CMD, PowerShell, macOS, Linux):
//   node vektor-agent.mjs --url="https://your-vektor-host" --node="node-xxxx" --token="vkt_xxxx"
// Or with environment variables:
//   VEKTOR_URL, VEKTOR_NODE_ID, VEKTOR_TOKEN

import fs from 'node:fs';
import os from 'node:os';
import { execFileSync } from 'node:child_process';

function readArg(flag) {
  const prefix = '--' + flag + '=';
  for (let i = 2; i < process.argv.length; i++) {
    const arg = process.argv[i];
    if (arg.startsWith(prefix)) return arg.slice(prefix.length).replace(/^["']|["']$/g, '');
    if (arg === '--' + flag && process.argv[i + 1]) return process.argv[i + 1].replace(/^["']|["']$/g, '');
  }
  return '';
}

const SERVER_URL = (readArg('url') || process.env.VEKTOR_URL || '').replace(/\\/+$/, '');
const NODE_ID = readArg('node') || process.env.VEKTOR_NODE_ID || '';
const TOKEN = readArg('token') || process.env.VEKTOR_TOKEN || '';
const INTERVAL_MS = Math.max(1000, Number(readArg('interval') || process.env.VEKTOR_INTERVAL_MS || 1000));

if (!SERVER_URL || !NODE_ID || !TOKEN) {
  console.error('Missing required arguments. Pass --url, --node, and --token (or set VEKTOR_URL, VEKTOR_NODE_ID, VEKTOR_TOKEN).');
  process.exit(1);
}

const safeRead = (p) => { try { return fs.readFileSync(p, 'utf8').trim(); } catch { return ''; } };
const endpoint = SERVER_URL + '/api/agents/' + encodeURIComponent(NODE_ID) + '/telemetry';

let prevCpu = os.cpus();
let prevNet = new Map();
let prevTs = Date.now();

function getHardware() {
  const cpus = os.cpus();
  const cpuModel = (cpus[0] && cpus[0].model ? cpus[0].model.trim() : '') || 'Unknown CPU';
  const ips = [];
  for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
    if (!addrs || name === 'lo') continue;
    for (const a of addrs) {
      if (!a.internal) ips.push(a.address);
    }
  }
  let osPrettyName = os.type() + ' ' + os.release();
  const osRel = safeRead('/etc/os-release');
  const m = /^PRETTY_NAME="?([^"\\n]+)"?/m.exec(osRel);
  if (m) osPrettyName = m[1];
  const memoryModules = [];
  if (process.platform === 'linux') {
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
  }

  return {
    cpuVendor: cpuModel.toLowerCase().includes('amd') ? 'AMD' : cpuModel.toLowerCase().includes('intel') ? 'Intel' : cpuModel.toLowerCase().includes('apple') ? 'Apple' : 'Unknown',
    cpuModel,
    cpuRawModel: cpuModel,
    cpuFamily: '—',
    cpuModelNumber: '—',
    cpuStepping: '—',
    cpuCacheSize: '—',
    cpuClockMhz: (cpus[0] && cpus[0].speed) || 0,
    cpuBogomips: 0,
    cpuSockets: 1,
    cpuCoresPerSocket: cpus.length,
    cpuThreadsPerCore: 1,
    cpuVirtualization: '—',
    cpuAddressSizes: '—',
    cpuFlags: [],
    memoryTypeLabel: memoryModules.length ? memoryModules.length + '× ' + memoryModules[0].type : 'System RAM',
    memorySpeedLabel: memoryModules.length ? memoryModules[0].speed : 'Not exposed',
    memorySource: memoryModules.length ? 'dmi' : 'virtualized',
    memoryModules,
    systemVendor: safeRead('/sys/class/dmi/id/sys_vendor') || (process.platform === 'win32' ? 'Windows Host' : 'Not exposed'),
    systemModel: safeRead('/sys/class/dmi/id/product_name') || os.platform() + ' ' + os.arch(),
    boardVendor: safeRead('/sys/class/dmi/id/board_vendor') || 'Not exposed',
    boardName: safeRead('/sys/class/dmi/id/board_name') || 'Not exposed',
    biosVendor: safeRead('/sys/class/dmi/id/bios_vendor') || 'Not exposed',
    biosVersion: safeRead('/sys/class/dmi/id/bios_version') || 'Not exposed',
    osPrettyName,
    kernelVersion: os.release(),
    architecture: os.arch(),
    ipAddresses: ips.slice(0, 6),
  };
}

const staticHw = getHardware();

function sampleCpu() {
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
    speedMhz: (curr[0] && curr[0].speed) || 0,
  };
}

function sampleNet(dtSec) {
  const txt = safeRead('/proc/net/dev');
  const interfaces = [];
  let rxBps = 0, txBps = 0, totalRxBytes = 0, totalTxBytes = 0;
  if (txt) {
    for (const line of txt.split('\\n').slice(2)) {
      const idx = line.indexOf(':');
      if (idx === -1) continue;
      const name = line.slice(0, idx).trim();
      const p = line.slice(idx + 1).trim().split(/\\s+/);
      const rxB = Number(p[0] || 0), txB = Number(p[8] || 0);
      const prev = prevNet.get(name);
      const rRate = prev && dtSec > 0 ? Math.max(0, (rxB - prev.rxB) / dtSec) : 0;
      const tRate = prev && dtSec > 0 ? Math.max(0, (txB - prev.txB) / dtSec) : 0;
      prevNet.set(name, { rxB, txB });
      const isLo = name === 'lo';
      interfaces.push({ name, rxBytes: rxB, txBytes: txB, rxBps: Math.round(rRate), txBps: Math.round(tRate), rxPackets: Number(p[1] || 0), txPackets: Number(p[9] || 0), rxErrors: Number(p[2] || 0), txErrors: Number(p[10] || 0), rxDrops: Number(p[3] || 0), txDrops: Number(p[11] || 0), isLoopback: isLo });
      if (!isLo) { rxBps += rRate; txBps += tRate; totalRxBytes += rxB; totalTxBytes += txB; }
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
    packetsRxPerSec: 0,
    packetsTxPerSec: 0,
    errorsTotal: 0,
    dropsTotal: 0,
    interfaces,
    primaryInterface: (primary && primary.name) || 'eth0',
  };
}

function sampleDisk() {
  try {
    const rootPath = process.platform === 'win32' ? (process.env.SystemDrive || 'C:') + '\\\\' : '/';
    const st = fs.statfsSync(rootPath);
    const total = st.blocks * st.bsize;
    const avail = st.bavail * st.bsize;
    const used = Math.max(0, total - st.bfree * st.bsize);
    const pct = total > 0 ? Number(((used / total) * 100).toFixed(1)) : 0;
    return {
      readBps: 0, writeBps: 0, totalReadBytes: 0, totalWriteBytes: 0, readOpsPerSec: 0, writeOpsPerSec: 0,
      primaryUsedPercent: pct, primaryTotalBytes: total, primaryUsedBytes: used,
      filesystems: [{ filesystem: process.platform === 'win32' ? rootPath : 'rootfs', mountpoint: rootPath, totalBytes: total, usedBytes: used, availableBytes: avail, usedPercent: pct }],
      ioScope: 'host',
    };
  } catch {
    return { readBps: 0, writeBps: 0, totalReadBytes: 0, totalWriteBytes: 0, readOpsPerSec: 0, writeOpsPerSec: 0, primaryUsedPercent: 0, primaryTotalBytes: 0, primaryUsedBytes: 0, filesystems: [], ioScope: 'host' };
  }
}

async function tick() {
  const now = Date.now();
  const dtSec = Math.max(0.2, (now - prevTs) / 1000);
  prevTs = now;
  const totalMem = os.totalmem();
  const freeMem = os.freemem();
  const usedMem = Math.max(0, totalMem - freeMem);
  const payload = {
    agentVersion: '1.1.0',
    cpu: sampleCpu(),
    memory: { totalBytes: totalMem, usedBytes: usedMem, availableBytes: freeMem, freeBytes: freeMem, usedPercent: Number(((usedMem / Math.max(1, totalMem)) * 100).toFixed(1)) },
    disk: sampleDisk(),
    network: sampleNet(dtSec),
    host: { hostname: os.hostname(), platform: os.type() + ' ' + os.platform(), release: os.release(), arch: os.arch(), nodeVersion: process.version, uptimeSeconds: Math.floor(os.uptime()), cpuModel: staticHw.cpuModel, cpuCount: os.cpus().length, totalMemoryBytes: totalMem },
    hardware: staticHw,
    processes: [],
  };
  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + TOKEN },
      body: JSON.stringify(payload),
    });
    const ct = res.headers.get('content-type') || '';
    if (ct.includes('text/html')) {
      console.error('Server returned HTML instead of JSON. This URL may require browser login — publish the app or run against a publicly reachable Vektor URL.');
    } else if (!res.ok) {
      console.error('Server responded ' + res.status);
    }
  } catch (err) {
    console.error('Push failed:', err.message);
  }
}

console.log('Vektor agent streaming to ' + endpoint + ' every ' + INTERVAL_MS + 'ms');
tick();
setInterval(tick, INTERVAL_MS);
`;
}
