// Host sampler: what this Mac is doing (GPU, CPU, memory, swap, thermal), every 10 s, as swarm_host_* metrics.
// One long-lived process. It reads one long-lived "top -l 0" (restarted if it dies or goes silent) and starts two short commands per sample:
// ioreg, and sysctl (every 6th sample notifyutil instead). No root, nothing touched, numbers only.
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RUNTIME, readJson, serversRoot } from '../rig/src/paths.ts';
import { sendMetrics, type MetricSet } from './otlp.ts';

export const SAMPLE_S = 10;
/** top is restarted after it exits or says nothing for this long, waiting longer each time up to the cap. */
export const SILENT_MS = 60_000;
export const RESTART_MIN_MS = 10_000;
export const RESTART_MAX_MS = 300_000;

/** Every this many samples notifyutil (thermal) runs instead of sysctl (swap, pressure), which change slowly. */
export const THERMAL_EVERY = 6;

export type Proc = { pid: number; cpu: number; mb: number; command: string };
export type Frame = { procs: Proc[]; user: number; sys: number; usedMb: number; wiredMb: number; compressorMb: number; unusedMb: number; swapins: number; swapouts: number };

/** "4605M-" or "20G+" as MB. */
export function sizeMb(text: string): number {
  const m = /^(\d+(?:\.\d+)?)([BKMGT])/.exec(text);
  return m ? Number(m[1]) * { B: 1 / 1048576, K: 1 / 1024, M: 1, G: 1024, T: 1048576 }[m[2] as 'B' | 'K' | 'M' | 'G' | 'T'] : 0;
}

/** One logging frame of "top -l 0 -stats pid,cpu,mem,command". */
export function parseTop(text: string): Frame {
  const num = (re: RegExp): number => Number(re.exec(text)?.[1] ?? 0);
  const size = (re: RegExp): number => sizeMb(re.exec(text)?.[1] ?? '');
  const lines = text.split('\n');
  const head = lines.findIndex((l) => /^PID\s/.test(l));
  const procs = (head < 0 ? [] : lines.slice(head + 1)).flatMap((l) => {
    const m = /^(\d+)\*?\s+([\d.]+)\s+(\S+)\s+(.*?)\s*$/.exec(l);
    return m ? [{ pid: Number(m[1]), cpu: Number(m[2]), mb: sizeMb(m[3]), command: m[4] }] : [];
  });
  return {
    procs, user: num(/CPU usage: ([\d.]+)% user/), sys: num(/([\d.]+)% sys/),
    usedMb: size(/PhysMem: (\S+) used/), wiredMb: size(/\((\S+) wired/), compressorMb: size(/(\S+) compressor/), unusedMb: size(/(\S+) unused/),
    swapins: num(/(\d+)(?:\(\d+\))? swapins/), swapouts: num(/(\d+)(?:\(\d+\))? swapouts/),
  };
}

export type Gpu = { device: number | null; renderer: number | null; tiler: number | null; memoryMb: number | null; clients: { id: string; pid: number; ns: number }[] };

/** "ioreg -l -r -c IOAccelerator -w0": whole-GPU utilisation and each user client's accumulated GPU time (ns). */
export function parseIoreg(text: string): Gpu {
  const stat = (name: string): number | null => { const m = new RegExp('"' + name + '"=(\\d+)').exec(text); return m ? Number(m[1]) : null; };
  const mem = stat('In use system memory');
  const clients = text.split('+-o ').flatMap((block) => {
    const id = /class AGXDeviceUserClient, id (0x[0-9a-f]+)/.exec(block);
    const pid = /"IOUserClientCreator" = "pid (\d+),/.exec(block);
    if (!id || !pid) return [];
    let ns = 0;
    for (const m of block.matchAll(/"accumulatedGPUTime"=(\d+)/g)) ns += Number(m[1]);
    return [{ id: id[1], pid: Number(pid[1]), ns }];
  });
  return { device: stat('Device Utilization %'), renderer: stat('Renderer Utilization %'), tiler: stat('Tiler Utilization %'), memoryMb: mem === null ? null : mem / 1048576, clients };
}

/** GPU percent per pid from two readings; a client that is new or went away counts nothing. */
export function gpuByPid(before: Gpu['clients'], now: Gpu['clients'], elapsedMs: number): Map<number, number> {
  const old = new Map(before.map((c) => [c.id, c.ns]));
  const out = new Map<number, number>();
  for (const c of now) {
    const d = c.ns - (old.get(c.id) ?? c.ns);
    if (d > 0) out.set(c.pid, (out.get(c.pid) ?? 0) + d / (elapsedMs * 1e6) * 100);
  }
  return out;
}

/** The metric label of a process: few fixed groups, the game's own processes by pid from their files. */
export function procGroup(pid: number, command: string, known: Map<number, string>): string {
  if (command.startsWith('factorio')) return known.get(pid) ?? 'factorio-other';
  if (command === 'OBS' || command.startsWith('OBS Helper')) return 'obs';
  if (command === 'WindowServer') return 'windowserver';
  if (command === 'kernel_task') return 'kernel';
  if (command === 'vfkit' || command.startsWith('com.apple.Virtua')) return 'podman-vm';
  if (command === 'node') return 'node';
  return 'rest';
}

/** pid to label for the clients and servers in runtime (file reads only). */
export function gamePids(): Map<number, string> {
  const out = new Map<number, string>();
  const scan = (root: string, file: string, label: (name: string) => string): void => {
    let names: string[] = [];
    try { names = fs.readdirSync(root); } catch { return; }
    for (const n of names) {
      try { const pid = readJson<{ pid?: number }>(path.join(root, n, file))?.pid; if (pid) out.set(pid, label(n)); } catch { /* half-written file */ }
    }
  };
  scan(path.join(RUNTIME, 'clients'), 'client.json', (n) => 'client-' + n);
  scan(serversRoot(), 'server.json', (n) => 'server-' + n);
  return out;
}

export type Slow = { swapUsedMb: number | null; pressure: number | null; freePct: number | null; thermal: number | null };

/** "sysctl -n vm.swapusage kern.memorystatus_vm_pressure_level kern.memorystatus_level". */
export function parseSysctl(text: string): Pick<Slow, 'swapUsedMb' | 'pressure' | 'freePct'> {
  const [swap, pressure, free] = text.trim().split('\n');
  const used = /used = ([\d.]+)M/.exec(swap ?? '');
  const int = (s: string | undefined): number | null => (/^\d+$/.test(s ?? '') ? Number(s) : null);
  return { swapUsedMb: used ? Number(used[1]) : null, pressure: int(pressure), freePct: int(free) };
}

export const parseThermal = (text: string): number | null => { const m = /thermalpressurelevel (\d+)/.exec(text); return m ? Number(m[1]) : null; };

export type Sample = {
  frame: Frame; gpu: Gpu; gpuPid: Map<number, number>; known: Map<number, string>; slow: Slow;
  swapMbPerS: { in: number; out: number } | null; load: number[]; cores: number;
};

export function hostMetrics(s: Sample): MetricSet[] {
  const cpu = new Map<string, number>(), mem = new Map<string, number>(), gpu = new Map<string, number>();
  const command = new Map(s.frame.procs.map((p) => [p.pid, p.command]));
  const add = (m: Map<string, number>, k: string, v: number): void => void m.set(k, (m.get(k) ?? 0) + v);
  for (const p of s.frame.procs) { const g = procGroup(p.pid, p.command, s.known); add(cpu, g, p.cpu); add(mem, g, p.mb); }
  for (const [pid, v] of s.gpuPid) add(gpu, procGroup(pid, command.get(pid) ?? '', s.known), v);
  const round = (v: number): number => Math.round(v * 10) / 10;
  const set = (name: string, points: [number | null, Record<string, string>?][]): MetricSet =>
    ({ name, kind: 'gauge', points: points.filter((p) => p[0] !== null).map(([v, attrs]) => ({ value: round(v!), attrs })) });
  const by = (m: Map<string, number>): [number, Record<string, string>][] => [...m].map(([proc, v]) => [v, { proc }]);
  return [
    set('swarm.host.gpu_util_pct', [[s.gpu.device, { engine: 'device' }], [s.gpu.renderer, { engine: 'renderer' }], [s.gpu.tiler, { engine: 'tiler' }]]),
    set('swarm.host.gpu_memory_mb', [[s.gpu.memoryMb]]),
    set('swarm.host.gpu_proc_pct', by(gpu)),
    set('swarm.host.cpu_pct', by(cpu)),
    set('swarm.host.proc_memory_mb', by(mem)),
    set('swarm.host.cpu_total_pct', [[s.frame.user, { mode: 'user' }], [s.frame.sys, { mode: 'system' }]]),
    set('swarm.host.load', s.load.map((v, i) => [v, { window: ['1m', '5m', '15m'][i] }])),
    set('swarm.host.cores', [[s.cores]]),
    set('swarm.host.memory_mb', [[s.frame.usedMb, { kind: 'used' }], [s.frame.wiredMb, { kind: 'wired' }], [s.frame.compressorMb, { kind: 'compressor' }], [s.frame.unusedMb, { kind: 'unused' }]]),
    set('swarm.host.swap_used_mb', [[s.slow.swapUsedMb]]),
    set('swarm.host.swap_mb_per_s', s.swapMbPerS ? [[s.swapMbPerS.in, { dir: 'in' }], [s.swapMbPerS.out, { dir: 'out' }]] : []),
    set('swarm.host.memory_pressure_level', [[s.slow.pressure]]),
    set('swarm.host.memory_free_pct', [[s.slow.freePct]]),
    set('swarm.host.thermal_level', [[s.slow.thermal]]),
  ].filter((m) => m.points.length);
}

/** Cuts complete frames off the front of top's output; the last, still growing one stays. */
export function cutFrames(buffer: string): { frames: string[]; rest: string } {
  const parts = buffer.split(/(?=^Processes: )/m);
  return { frames: parts.slice(0, -1).filter((p) => p.startsWith('Processes:')), rest: parts.at(-1) ?? '' };
}

/** The wait before the next top: doubles from the last one, and starts over after a top that ran healthy for a minute. */
export const restartDelay = (last: number, healthyMs: number): number =>
  healthyMs >= SILENT_MS || !last ? RESTART_MIN_MS : Math.min(last * 2, RESTART_MAX_MS);

const run = (cmd: string, args: string[]): Promise<string> =>
  new Promise((resolve) => execFile(cmd, args, { timeout: 5000, killSignal: 'SIGKILL', encoding: 'utf8', maxBuffer: 8 << 20 }, (e, out) => resolve(e ? '' : out)));

const PAGE_MB = 16384 / 1048576; // Apple silicon page size

function main(): void {
  let top: ChildProcess | undefined;
  let n = 0, busy = false, failing = false;
  let before: { at: number; gpu: Gpu; frame: Frame } | undefined;
  const slow: Slow = { swapUsedMb: null, pressure: null, freePct: null, thermal: null };
  const stop = (): void => { top?.kill('SIGKILL'); process.exit(0); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);

  const sample = async (text: string): Promise<void> => {
    const frame = parseTop(text);
    const thermalTurn = n++ % THERMAL_EVERY === 0;
    const [io, other] = await Promise.all([
      run('ioreg', ['-l', '-r', '-c', 'IOAccelerator', '-w0']),
      thermalTurn ? run('notifyutil', ['-g', 'com.apple.system.thermalpressurelevel']) : run('sysctl', ['-n', 'vm.swapusage', 'kern.memorystatus_vm_pressure_level', 'kern.memorystatus_level']),
    ]);
    if (thermalTurn) slow.thermal = parseThermal(other); else Object.assign(slow, parseSysctl(other));
    const at = Date.now(), gpu = parseIoreg(io);
    const s = before && (at - before.at) / 1000;
    const rate = (now: number, was: number): number => Math.max(0, now - was) * PAGE_MB / s!;
    const metrics = hostMetrics({
      frame, gpu, slow, known: gamePids(), load: os.loadavg(), cores: os.cpus().length,
      gpuPid: before ? gpuByPid(before.gpu.clients, gpu.clients, at - before.at) : new Map(),
      swapMbPerS: before ? { in: rate(frame.swapins, before.frame.swapins), out: rate(frame.swapouts, before.frame.swapouts) } : null,
    });
    before = { at, gpu, frame };
    const ok = await sendMetrics({ service: 'swarm-host' }, metrics);
    if (ok === failing) { console.log(new Date().toISOString() + (ok ? ' sending again' : ' the collector does not answer')); failing = !ok; }
  };

  // Only the close of one top starts the next, so there are never two.
  let delay = 0;
  const start = (): void => {
    const child = spawn('top', ['-l', '0', '-s', String(SAMPLE_S), '-stats', 'pid,cpu,mem,command'], { stdio: ['ignore', 'pipe', 'ignore'] });
    top = child;
    const startedAt = Date.now();
    let heardAt = startedAt, buffer = '', first = true;
    const watch = setInterval(() => {
      if (Date.now() - heardAt <= SILENT_MS) return;
      console.log(new Date().toISOString() + ' top is silent, killing it');
      child.kill('SIGKILL');
    }, SAMPLE_S * 1000);
    child.on('error', (e) => console.log('top failed: ' + e.message));
    child.on('close', (code, signal) => {
      clearInterval(watch);
      delay = restartDelay(delay, heardAt - startedAt);
      console.log(new Date().toISOString() + ' top ended with ' + (signal ?? code) + ', again in ' + delay / 1000 + ' s');
      setTimeout(start, delay);
    });
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      heardAt = Date.now();
      const cut = cutFrames(buffer + chunk);
      buffer = cut.rest;
      for (const f of cut.frames) {
        if (first) { first = false; continue; } // top's first frame has no CPU figures
        if (busy) continue;
        busy = true;
        sample(f).catch((e: Error) => console.log('sample failed: ' + e.message)).finally(() => { busy = false; });
      }
    });
    console.log('sampling every ' + SAMPLE_S + ' s (top pid ' + child.pid + ')');
  };
  start();
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
