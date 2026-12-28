import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cutFrames, gpuByPid, hostMetrics, parseIoreg, parseSysctl, parseThermal, parseTop, procGroup, restartDelay, sizeMb } from '../../../obs/host.ts';

const TOP = `Processes: 599 total, 9 running
Load Avg: 15.08, 20.72, 22.73
CPU usage: 28.83% user, 25.25% sys, 45.91% idle
PhysMem: 47G used (11G wired, 18G compressor), 170M unused.
VM: 372T vsize, 57G framework vsize, 119443(0) swapins, 1181964(3) swapouts.

PID    %CPU MEM    COMMAND
416    81.1 1278M- WindowServer
20142  43.0 4593M+ factorio
25886  50.8 6G     factorio
50444  34.3 20G+   OBS
9      1.0  512K   Code Helper (Plu
`;
const IOREG = `+-o AGXAcceleratorG17X  <class AGXAcceleratorG17X, id 0x1>
  |   "PerformanceStatistics" = {"In use system memory (driver)"=0,"Tiler Utilization %"=9,"Renderer Utilization %"=63,"Device Utilization %"=69,"In use system memory"=2097152}
  +-o AGXDeviceUserClient  <class AGXDeviceUserClient, id 0x2, active>
  |     "AppUsage" = ({"accumulatedGPUTime"=1000000000},{"accumulatedGPUTime"=5})
  |     "IOUserClientCreator" = "pid 416, WindowServer"
  +-o AGXDeviceUserClient  <class AGXDeviceUserClient, id 0x3, active>
  |     "AppUsage" = ()
  |     "IOUserClientCreator" = "pid 20142, factorio"
`;

test('top frame: sizes, header figures and processes', () => {
  assert.equal(sizeMb('20G+'), 20480);
  const f = parseTop(TOP);
  assert.deepEqual([f.user, f.sys, f.usedMb, f.wiredMb, f.compressorMb, f.unusedMb, f.swapins, f.swapouts], [28.83, 25.25, 48128, 11264, 18432, 170, 119443, 1181964]);
  assert.equal(f.procs.length, 5);
  assert.deepEqual(f.procs[0], { pid: 416, cpu: 81.1, mb: 1278, command: 'WindowServer' });
  assert.equal(f.procs[4].command, 'Code Helper (Plu');
});

test('frames are cut where the next one starts', () => {
  const r = cutFrames(TOP + TOP + 'Processes: 1');
  assert.equal(r.frames.length, 2);
  assert.equal(r.rest, 'Processes: 1');
  assert.deepEqual(cutFrames(TOP).frames, []);
});

test('ioreg: whole-GPU figures, and GPU time per pid from two readings', () => {
  const g = parseIoreg(IOREG);
  assert.deepEqual([g.device, g.renderer, g.tiler, g.memoryMb], [69, 63, 9, 2]);
  assert.deepEqual(g.clients, [{ id: '0x2', pid: 416, ns: 1000000005 }, { id: '0x3', pid: 20142, ns: 0 }]);
  const later = [{ id: '0x2', pid: 416, ns: 3_500_000_005 }, { id: '0x4', pid: 7, ns: 9e9 }];
  assert.deepEqual([...gpuByPid(g.clients, later, 10_000)], [[416, 25]]); // the new client counts nothing
  assert.equal(parseIoreg('').device, null);
});

test('sysctl and thermal text; an empty answer is no value', () => {
  assert.deepEqual(parseSysctl('total = 17408.00M  used = 16660.06M  free = 747.94M  (encrypted)\n2\n39\n'), { swapUsedMb: 16660.06, pressure: 2, freePct: 39 });
  assert.deepEqual(parseSysctl(''), { swapUsedMb: null, pressure: null, freePct: null });
  assert.equal(parseThermal('com.apple.system.thermalpressurelevel 2\n'), 2);
  assert.equal(parseThermal(''), null);
});

test('processes fall into few groups, the swarm game by pid', () => {
  const known = new Map([[20142, 'client-kit']]);
  assert.equal(procGroup(20142, 'factorio', known), 'client-kit');
  assert.equal(procGroup(25886, 'factorio', known), 'factorio-other');
  assert.equal(procGroup(1, 'OBS Helper (Rend', known), 'obs');
  assert.equal(procGroup(2, 'Code Helper', known), 'rest');
});

test('metrics: groups summed, absent readings send no point', () => {
  const m = hostMetrics({
    frame: parseTop(TOP), gpu: parseIoreg(''), gpuPid: new Map([[416, 25]]), known: new Map([[20142, 'client-kit']]),
    slow: { swapUsedMb: null, pressure: 2, freePct: null, thermal: null }, swapMbPerS: null, load: [1, 2, 3], cores: 15,
  });
  const get = (n: string) => m.find((x) => x.name === n)?.points.map((p) => [Object.values(p.attrs ?? {})[0], p.value]);
  assert.deepEqual(get('swarm.host.gpu_proc_pct'), [['windowserver', 25]]);
  assert.deepEqual(get('swarm.host.cpu_pct'), [['windowserver', 81.1], ['client-kit', 43], ['factorio-other', 50.8], ['obs', 34.3], ['rest', 1]]);
  assert.equal(get('swarm.host.swap_used_mb'), undefined);
  assert.equal(get('swarm.host.gpu_util_pct'), undefined);
});

test('top restart delays double from 10 s to 300 s and start over after a healthy minute', () => {
  const delays: number[] = [];
  for (let d = 0, i = 0; i < 7; i++) delays.push((d = restartDelay(d, 0)));
  assert.deepEqual(delays, [10_000, 20_000, 40_000, 80_000, 160_000, 300_000, 300_000]);
  assert.equal(restartDelay(300_000, 59_999), 300_000);
  assert.equal(restartDelay(300_000, 60_000), 10_000);
});
