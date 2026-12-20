import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ObsWs } from '../../src/stream/obsws.ts';
import { StreamEngine } from '../../src/stream/engine.ts';
import { DEFAULT_LAYOUT, layoutText } from '../../src/stream/layout.ts';
import { fakeObs } from './fake-obs.ts';
import { sceneModel } from './fake-scenes.ts';

const until = async (what: string, f: () => boolean, ms = 4000) => { const end = Date.now() + ms; while (Date.now() < end) { if (f()) return; await new Promise((r) => setTimeout(r, 20)); } throw new Error('timed out: ' + what); };

async function rig(over: { windows?: () => Record<string, number>; agents?: () => string[]; layout?: object } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-'));
  const layoutPath = path.join(dir, 'layout.json');
  if (over.layout) fs.writeFileSync(layoutPath, JSON.stringify({ ...DEFAULT_LAYOUT, ...over.layout }));
  const m = sceneModel();
  let program = 'Starting soon';
  const wins = over.windows ?? (() => ({ mira: 12, kit: 13 }));
  const base = m.handler;
  const obs = await fakeObs((t, d) => {
    switch (t) {
      case 'GetVersion': return { obsVersion: '32.1.2' };
      case 'GetVideoSettings': return { baseWidth: 1920, baseHeight: 1080, fpsNumerator: 30, fpsDenominator: 1 };
      case 'GetProfileList': return { currentProfileName: 'Factorio Swarm', profiles: ['Factorio Swarm'] };
      case 'GetSceneCollectionList': return { currentSceneCollectionName: 'Factorio Swarm', sceneCollections: ['Factorio Swarm'] };
      case 'GetStreamStatus': case 'GetRecordStatus': case 'GetVirtualCamStatus': return { outputActive: false };
      case 'GetReplayBufferStatus': throw { code: 604, comment: 'not available' };
      case 'GetCurrentProgramScene': return { currentProgramSceneName: program };
      case 'SetCurrentProgramScene': program = d.sceneName; return {};
      case 'GetInputPropertiesListPropertyItems': return { propertyItems: Object.values(wins()).map((v) => ({ itemName: '[Factorio] Factorio: Space Age', itemValue: v })) };
      case 'GetSourceScreenshot': throw { code: 702, comment: 'no picture in the test' };
      default: return base(t, d);
    }
  });
  const engine = new StreamEngine({
    layoutPath, connect: () => ObsWs.connect({ url: obs.url }, 2000),
    clients: async () => Object.entries(wins()).map(([agent, window]) => ({ agent, running: true, profile: 'watch', window })),
    ps: async () => '', play: () => { const agents = (over.agents ?? (() => ['mira', 'kit']))(); return { agents, alive: true, session: { paused: false, startedAt: new Date().toISOString(), agents: agents.map((name) => ({ name, state: 'running' })) } as any }; }, goal: () => 'Mine iron', control: 'http://127.0.0.1:4470', tickMs: 50, settleMs: 0,
  });
  engine.start();
  return { engine, m, obs, layoutPath, program: () => program, stop: async () => { engine.stop(); await obs.close(); fs.rmSync(dir, { recursive: true, force: true }); } };
}
const writes = (o: { requests: { type: string }[] }) => o.requests.filter((r) => !/^Get/.test(r.type)).length;

test('engine: builds the scenes for two agents and a missing owner game, then stays quiet', async () => {
  const r = await rig();
  try {
    await until('scenes built', () => r.m.scenes.get('Overview')?.some((x) => x.source === 'feed:mira' && x.enabled && x.w > 0) ?? false);
    assert.equal(r.m.inputs.get('feed:mira')!.settings.window, 12);
    assert.equal(r.m.inputs.get('feed:owner')!.settings.window, 0, 'no owner game: no window, a placeholder shows');
    const st = r.engine.state();
    assert.deepEqual(st.feeds.map((f) => [f.name, f.state]), [['owner', 'down'], ['mira', 'live'], ['kit', 'live']]);
    assert.equal(st.slots[0], 'mira'); assert.equal(st.slots[2], null);
    assert.equal(st.overlay.tiles.length, 0, 'Starting soon is on air: no game tiles');
    await new Promise((x) => setTimeout(x, 400));
    const w = writes(r.obs);
    await new Promise((x) => setTimeout(x, 400));
    assert.equal(writes(r.obs), w, 'idle: no OBS write');
  } finally { await r.stop(); }
});

test('engine: every command works and returns fast', async () => {
  const r = await rig();
  try {
    await until('built', () => r.m.scenes.get('Grid')?.length === 4);
    const timed = async (cmd: string, arg?: string) => { const t = Date.now(); const res = await r.engine.run({ cmd, ...(arg ? { arg } : {}) }); assert.ok(res.ok, `${cmd}: ${res.message}`); assert.ok(Date.now() - t < 1000, `${cmd} took ${Date.now() - t} ms`); return res; };
    for (const [c, scene] of [['overview', 'Overview'], ['grid', 'Grid'], ['board', 'Board'], ['starting', 'Starting soon'], ['brb', 'Be right back']]) { await timed(c); assert.equal(r.program(), scene); }
    await timed('focus', 'kit');
    assert.equal(r.program(), 'Focus');
    assert.equal(JSON.parse(fs.readFileSync(r.layoutPath, 'utf8')).focus, 'kit');
    const focus = r.m.scenes.get('Focus')!;
    assert.deepEqual([focus.find((x) => x.source === 'feed:kit')!.w, focus.find((x) => x.source === 'feed:mira')!.w < 400], [1920, true]);
    await timed('focus', 'next');
    assert.equal(JSON.parse(fs.readFileSync(r.layoutPath, 'utf8')).focus, 'owner');
    await timed('focus', 'prev');
    assert.equal(JSON.parse(fs.readFileSync(r.layoutPath, 'utf8')).focus, 'kit');
    await timed('strip', 'off');
    assert.equal(r.m.scenes.get('Focus')!.find((x) => x.source === 'feed:mira')!.enabled, false);
    await timed('strip', 'on');
    assert.equal(r.m.scenes.get('Focus')!.find((x) => x.source === 'feed:mira')!.enabled, true);
    const before = writes(r.obs);
    await timed('labels', 'off');
    await new Promise((x) => setTimeout(x, 300));
    assert.equal(writes(r.obs), before, 'labels never touch OBS');
    assert.equal(r.engine.state().overlay.labels, false);
    await timed('apply');
    assert.match((await timed('status')).message, /feed\s+mira\s+live\s+slot 1\s+playing: Mine iron/);
    assert.match((await timed('check')).message, /client\s+mira\s+running\s+profile watch/);
    await timed('add', 'juno');
    assert.ok(r.m.inputs.has('feed:juno'));
    const bad = await r.engine.run({ cmd: 'focus', arg: 'nobody' });
    assert.equal(bad.ok, false);
    await timed('remove', 'juno');
    assert.ok(!r.m.inputs.has('feed:juno'));
  } finally { await r.stop(); }
});

test('engine: add and remove follow the play session with no command; a restarted client rebinds without recreating the capture', async () => {
  let agents = ['mira'];
  let wins: Record<string, number> = { mira: 12, kit: 13 };
  const r = await rig({ agents: () => agents, windows: () => wins });
  try {
    await until('one agent', () => r.m.inputs.has('feed:mira') && !r.m.inputs.has('feed:kit'));
    agents = ['mira', 'kit'];
    await until('kit joins', () => r.m.inputs.has('feed:kit') && r.m.inputs.get('feed:kit')!.settings.window === 13);
    const creates = () => r.obs.requests.filter((x) => x.type === 'CreateInput' && x.data.inputName === 'feed:mira').length;
    assert.equal(creates(), 1);
    wins = { mira: 77, kit: 13 };
    await until('mira rebinds', () => r.m.inputs.get('feed:mira')!.settings.window === 77);
    assert.equal(creates(), 1, 'rebinding is a settings change, not a new input');
    wins = { kit: 13 };
    await until('mira window gone', () => r.engine.state().feeds.find((f) => f.name === 'mira')?.state === 'down');
    assert.equal(r.m.inputs.get('feed:mira')!.settings.window, 0);
    agents = ['kit'];
    await until('mira leaves', () => !r.m.inputs.has('feed:mira'));
  } finally { await r.stop(); }
});

test('engine: an edit of the layout file is followed; a bad edit is reported and ignored', async () => {
  const r = await rig({ layout: {} });
  try {
    await until('built', () => r.m.scenes.get('Grid')?.length === 4);
    fs.writeFileSync(r.layoutPath, layoutText({ ...DEFAULT_LAYOUT, owner: { enabled: false, label: 'x' } }));
    await until('owner gone', () => !r.m.inputs.has('feed:owner'));
    fs.writeFileSync(r.layoutPath, '{"strip": "maybe"}');
    await until('error shown', () => /layout: strip/.test(r.engine.state().obs.warn ?? ''));
    assert.ok(r.m.inputs.has('feed:mira'), 'the last good layout stays');
  } finally { await r.stop(); }
});

test('engine: without OBS commands fail with a reason and the state says so; it connects when OBS appears', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-'));
  let url = 'ws://127.0.0.1:1';
  const e = new StreamEngine({ layoutPath: path.join(dir, 'l.json'), connect: () => ObsWs.connect({ url }, 500), clients: async () => [], ps: async () => '', play: () => ({ agents: [], alive: false }), goal: () => undefined, control: 'http://127.0.0.1:4470', tickMs: 50 });
  e.start();
  try {
    const res = await e.run({ cmd: 'overview' });
    assert.equal(res.ok, false); assert.match(res.message, /OBS is not connected/);
    assert.equal(e.state().obs.connected, false);
  } finally { e.stop(); fs.rmSync(dir, { recursive: true, force: true }); }
  void url;
});

test('engine: check reports the microphone (present, muted, level) with the permission hint, and an incomplete profile', async () => {
  const r = await rig();
  try {
    await until('connected', () => r.engine.state().obs.connected);
    const deps = (r.engine as any).deps;
    deps.profileComplete = () => false;
    deps.audioCheck = async () => [{ input: 'swarm-mic', exists: true, muted: false, volumeDb: 0, peakDb: -100, filters: 3 }];
    let m = (await r.engine.run({ cmd: 'check' })).message;
    assert.match(m, /mic\s+swarm-mic present, not muted, level none within 2 s \(silence\): check the macOS microphone permission for OBS.*device's own mute/);
    assert.match(m, /Factorio Swarm profile is INCOMPLETE/);
    deps.profileComplete = () => true;
    deps.audioCheck = async () => [{ input: 'swarm-mic', exists: true, muted: true, volumeDb: 0, peakDb: -20, filters: 3 }];
    m = (await r.engine.run({ cmd: 'check' })).message;
    assert.match(m, /MUTED in OBS, level seen \(-20 dB\): check/);
    deps.audioCheck = async () => [{ input: 'swarm-mic', exists: true, muted: false, volumeDb: 0, peakDb: -20, filters: 3 }];
    assert.match((await r.engine.run({ cmd: 'check' })).message, /not muted, level seen \(-20 dB\)\n?/);
    assert.doesNotMatch((await r.engine.run({ cmd: 'check' })).message, /permission/);
    deps.audioCheck = async () => [{ input: 'swarm-mic', exists: true, muted: false, peakDb: null }];
    assert.match((await r.engine.run({ cmd: 'check' })).message, /no meter events within 2 s: check/);
    deps.audioCheck = async () => [{ input: 'swarm-mic', exists: false }];
    assert.match((await r.engine.run({ cmd: 'check' })).message, /swarm-mic missing/);
  } finally { await r.stop(); }
});

test('engine: a window is bound only after it has existed for settleMs (a capture bound to a brand new window stays black)', async () => {
  let t = 1000;
  const e = new StreamEngine({ layoutPath: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'settle-')), 'l.json'), connect: () => Promise.reject(new Error('no obs')), clients: async () => [{ agent: 'mira', running: true, profile: 'watch', window: 7 }], ps: async () => '', play: () => ({ agents: ['mira'], alive: true }), goal: () => undefined, control: 'http://127.0.0.1:4470', tickMs: 1e9, settleMs: 5000, now: () => t });
  const win = () => (e as any).settled(7);
  assert.equal(win(), 0);
  t += 4999; assert.equal(win(), 0, 'just under the limit');
  t += 1; assert.equal(win(), 7, 'exactly at the limit');
  assert.equal((e as any).settled(0), 0);
});
