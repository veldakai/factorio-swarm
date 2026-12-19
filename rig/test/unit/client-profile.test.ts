import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PROFILES, parseProfile, parseTopMem, profileIni } from '../../src/client.ts';
import { envMetrics, envRows } from '../../../obs/env.ts';

test('parseProfile: background by default, the three names, anything else is an error', () => {
  assert.equal(parseProfile(undefined), 'background');
  for (const p of ['background', 'watch', 'stream']) assert.equal(parseProfile(p), p);
  assert.throws(() => parseProfile('fast'), /--profile must be one of/);
});

test('profiles: background and watch share graphics and differ only in the window; stream is full quality', () => {
  assert.deepEqual(PROFILES.background.graphics, PROFILES.watch.graphics);
  assert.equal(PROFILES.background.window, 'out');
  assert.equal(PROFILES.watch.window, 'back');
  assert.equal(PROFILES.stream.window, 'back');
  assert.ok(PROFILES.background.graphics.includes('graphics-quality=medium'));
  assert.ok(!PROFILES.stream.graphics.some((l) => l.startsWith('graphics-quality') || l.endsWith('=false')));
  // the GUI layouts are measured with native-resolution rendering; turning it off changes the GUI scale
  for (const p of Object.values(PROFILES)) assert.ok(!p.graphics.some((l) => l.startsWith('render-in-native-resolution')));
  for (const p of Object.values(PROFILES)) assert.ok(p.window !== ('front' as string));
});

test('profileIni: profile lines land in the [graphics] section after the base config', () => {
  const ini = profileIni('/x/clients/a1', 'background');
  assert.match(ini, /write-data=\/x\/clients\/a1/);
  const graphics = ini.slice(ini.indexOf('[graphics]'));
  assert.match(graphics, /^graphics-quality=medium$/m);
  assert.match(graphics, /^cache-sprite-atlas=true$/m);
  assert.doesNotMatch(profileIni('/x', 'stream'), /graphics-quality/);
});

test('parseTopMem: top MEM column to MB', () => {
  assert.equal(parseTopMem('4796M'), 4796);
  assert.equal(parseTopMem('1829M-'), 1829);
  assert.equal(parseTopMem('2G+'), 2048);
  assert.equal(parseTopMem('512K'), 1);
  assert.equal(parseTopMem('n/a'), null);
});

test('envMetrics: per-client cpu, memory and fps gauges for running clients with a reading', () => {
  const clients = [
    { agent: 'p1', connect: 'c', pid: 1, running: true, bridge: true, profile: 'background' },
    { agent: 'p2', connect: 'c', pid: 2, running: false, bridge: false },
  ];
  const rows = envRows([], clients, 't', [{ agent: 'p1', cpuPct: 12.5, memoryMb: 1830, fps: 60 }, { agent: 'p2', cpuPct: null, memoryMb: null, fps: null }]);
  const by = Object.fromEntries(envMetrics(rows).map((m) => [m.name, m.points]));
  assert.deepEqual(by['swarm.env.client_cpu_pct'], [{ value: 12.5, attrs: { agent: 'p1' } }]);
  assert.deepEqual(by['swarm.env.client_memory_mb'], [{ value: 1830, attrs: { agent: 'p1' } }]);
  assert.deepEqual(by['swarm.env.client_fps'], [{ value: 60, attrs: { agent: 'p1' } }]);
  assert.equal(rows[0].profile, 'background');
});
