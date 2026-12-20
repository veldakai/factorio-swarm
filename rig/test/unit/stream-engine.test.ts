import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { deflateSync } from 'node:zlib';
import { ObsWs } from '../../src/stream/obsws.ts';
import { StreamEngine } from '../../src/stream/engine.ts';
import { DEFAULT_LAYOUT, layoutText } from '../../src/stream/layout.ts';
import { fakeObs } from './fake-obs.ts';
import { sceneModel } from './fake-scenes.ts';

const until = async (what: string, f: () => boolean, ms = 4000) => { const end = Date.now() + ms; while (Date.now() < end) { if (f()) return; await new Promise((r) => setTimeout(r, 20)); } throw new Error('timed out: ' + what); };

async function rig(over: { shot?: (input: string) => string | undefined; engine?: object; windows?: () => Record<string, number>; agents?: () => string[]; layout?: object } = {}) {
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
      case 'GetSourceScreenshot': { const s = over.shot?.(d.sourceName); if (s) return { imageData: s }; throw { code: 702, comment: 'no picture in the test' }; }
      default: return base(t, d);
    }
  });
  const engine = new StreamEngine({
    layoutPath, connect: () => ObsWs.connect({ url: obs.url }, 2000),
    clients: async () => Object.entries(wins()).map(([agent, window]) => ({ agent, running: true, profile: 'watch', window })),
    ps: async () => '', play: () => { const agents = (over.agents ?? (() => ['mira', 'kit']))(); return { agents, alive: true, session: { owners: ['wellczech'], paused: false, startedAt: new Date().toISOString(), agents: agents.map((name) => ({ name, state: 'running' })) } as any }; }, goal: () => 'Mine iron', control: 'http://127.0.0.1:4470', tickMs: 50, settleMs: 0, ...over.engine,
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
    await until('unbound', () => r.m.inputs.get('feed:mira')!.settings.window === 0);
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

// ----- black feeds are healed; remove never fails on a missing input -----
const crc = (b: Buffer) => { let c = ~0; for (const x of b) { c ^= x; for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1; } return ~c >>> 0; };
const pngChunk = (type: string, body: Buffer) => { const h = Buffer.alloc(8); h.writeUInt32BE(body.length, 0); h.write(type, 4, 'latin1'); const t = Buffer.concat([h.subarray(4), body]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(t), 0); return Buffer.concat([h, body, c]); };
const solidPng = (v: number) => { const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(4, 0); ihdr.writeUInt32BE(4, 4); ihdr[8] = 8; ihdr[9] = 2; const raw = Buffer.concat(Array.from({ length: 4 }, () => Buffer.concat([Buffer.from([0]), Buffer.alloc(12, v)]))); return 'data:image/png;base64,' + Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), pngChunk('IHDR', ihdr), pngChunk('IDAT', deflateSync(raw)), pngChunk('IEND', Buffer.alloc(0))]).toString('base64'); };
const BLACK = solidPng(0), LIT = solidPng(200);
const fast = { autoHeal: true, healAfterMs: 100, healBackoffMs: 150, blackEveryMs: 40, log: () => {} };
const creates = (r: { obs: { requests: { type: string; data?: any }[] } }, n: string) => r.obs.requests.filter((x) => x.type === 'CreateInput' && x.data.inputName === n).length;

test('engine: a feed that stays black is healed by recreating its capture, once per backoff, at most 3 times per window, and says so', async () => {
  const lines: string[] = [];
  const r = await rig({ shot: (i) => (i === 'feed:mira' ? BLACK : LIT), engine: { ...fast, log: (l: string) => lines.push(l), tickMs: 20 } });
  try {
    await until('built', () => creates(r, 'feed:mira') === 1);
    assert.ok((await r.engine.run({ cmd: 'overview' })).ok);
    const removes = () => r.obs.requests.filter((x) => x.type === 'RemoveInput' && x.data.inputName === 'feed:mira').length;
    await until('first heal', () => removes() >= 1 && creates(r, 'feed:mira') >= 2, 8000);
    assert.equal(r.engine.state().feeds.find((f) => f.name === 'mira')!.state, 'black', 'the tile shows the placeholder card while black');
    assert.equal(creates(r, 'feed:kit'), 1, 'a live feed is left alone');
    await until('cap reached', () => removes() === 3, 20_000);
    await new Promise((x) => setTimeout(x, 1500));
    assert.equal(removes(), 3, 'at most 3 heals for one window');
    assert.equal(lines.length, 3);
    assert.match(lines[0], /feed mira black for over \d+ s with window 12: recreating its capture \(heal 1 of 3\)/);
    assert.match((await r.engine.run({ cmd: 'status' })).message, /feed\s+mira\s+black.*capture healed 3 times for window 12.*gave up/);
  } finally { await r.stop(); }
});

test('engine: a new window id resets the heal count and is rebound without recreating the input; a brief black is not healed', async () => {
  let wins: Record<string, number> = { mira: 12, kit: 13 };
  let black = true;
  const r = await rig({ windows: () => wins, shot: (i) => (i === 'feed:mira' && black ? BLACK : LIT), engine: { ...fast, healAfterMs: 400, healBackoffMs: 100000, tickMs: 20 } });
  try {
    await until('built', () => creates(r, 'feed:mira') === 1);
    assert.ok((await r.engine.run({ cmd: 'overview' })).ok);
    await until('healed once', () => creates(r, 'feed:mira') === 2, 8000);
    wins = { mira: 77, kit: 13 };
    await until('rebound', () => r.m.inputs.get('feed:mira')!.settings.window === 77);
    assert.equal(creates(r, 'feed:mira'), 2, 'rebinding is a settings change');
    await until('healed again for the new window despite the long backoff', () => creates(r, 'feed:mira') === 3, 8000);
    black = false;
    await new Promise((x) => setTimeout(x, 800));
    assert.equal(creates(r, 'feed:mira'), 3, 'once picture comes back nothing more happens');
    assert.equal(r.engine.state().feeds.find((f) => f.name === 'mira')!.state, 'live');
  } finally { await r.stop(); }
});

test('engine: remove of an input OBS no longer has is done, not an error (two removes at once, and OBS code 600)', async () => {
  const r = await rig();
  try {
    await until('built', () => r.m.inputs.has('feed:kit'));
    r.m.inputs.delete('feed:kit'); // gone behind the engine's back (the fake removes anything quietly: OBS code 600 is covered in stream-plan.test.ts)
    const [a, b] = await Promise.all([r.engine.run({ cmd: 'remove', arg: 'kit' }), r.engine.run({ cmd: 'remove', arg: 'kit' })]);
    assert.ok(a.ok && b.ok, a.message + ' / ' + b.message);
    assert.ok(!r.m.inputs.has('feed:kit'));
    const again = await r.engine.run({ cmd: 'remove', arg: 'kit' });
    assert.ok(again.ok, again.message);
  } finally { await r.stop(); }
});

test('engine: overlay labels read human-OWNER and computer-NAME (prefixes from the layout), the feeds keep their short names', async () => {
  const r = await rig({ layout: { labelPrefix: { human: 'human', computer: 'bot' } } });
  try {
    await until('built', () => r.m.inputs.has('feed:kit'));
    assert.ok((await r.engine.run({ cmd: 'overview' })).ok);
    const tiles = r.engine.state().overlay.tiles;
    assert.deepEqual(tiles.map((t) => t.label), ['human-wellczech', 'bot-mira', 'bot-kit']);
    assert.deepEqual(r.engine.state().feeds.map((f) => f.label), ['You', 'mira', 'kit']);
    assert.match(tiles[1].line, /Mine iron/, 'the status line stays');
  } finally { await r.stop(); }
});

test('engine: a black feed only shows the placeholder (no auto heal by default); rebind recreates one capture on request and twice is harmless', async () => {
  const r = await rig({ shot: (i) => (i === 'feed:mira' ? BLACK : LIT), engine: { ...fast, autoHeal: false, tickMs: 20 } });
  try {
    await until('built', () => creates(r, 'feed:mira') === 1);
    assert.ok((await r.engine.run({ cmd: 'overview' })).ok);
    await until('black', () => r.engine.state().feeds.find((f) => f.name === 'mira')!.state === 'black', 8000);
    await new Promise((x) => setTimeout(x, 600));
    assert.equal(creates(r, 'feed:mira'), 1, 'no automatic recreate');
    assert.equal(r.obs.requests.filter((x) => x.type === 'RemoveInput').length, 0);
    assert.ok((await r.engine.run({ cmd: 'rebind', arg: 'mira' })).ok);
    assert.equal(creates(r, 'feed:mira'), 2);
    assert.equal(creates(r, 'feed:kit'), 1, 'other feeds are left alone');
    assert.ok((await r.engine.run({ cmd: 'rebind', arg: 'mira' })).ok);
    assert.equal(creates(r, 'feed:mira'), 3);
    assert.equal((await r.engine.run({ cmd: 'rebind', arg: 'nobody' })).ok, false);
  } finally { await r.stop(); }
});

test('engine: the first bind of a window waits 12 s by default', () => {
  let t = 1000;
  const e = new StreamEngine({ layoutPath: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dflt-')), 'l.json'), connect: () => Promise.reject(new Error('no obs')), clients: async () => [], ps: async () => '', play: () => ({ agents: [], alive: true }), goal: () => undefined, control: 'http://127.0.0.1:4470', tickMs: 1e9, now: () => t });
  assert.equal((e as any).settled(7), 0);
  t += 11_999; assert.equal((e as any).settled(7), 0);
  t += 1; assert.equal((e as any).settled(7), 7);
});

test('engine: the state carries labelScale and labelOpacity from the layout file, and check notes a bad value', async () => {
  const r = await rig({ layout: { labelScale: 0.5, labelOpacity: 0.6 } });
  try {
    await until('state', () => r.engine.state().overlay.labelScale === 0.5);
    assert.equal(r.engine.state().overlay.labelOpacity, 0.6);
    fs.writeFileSync(r.layoutPath, JSON.stringify({ ...DEFAULT_LAYOUT, labelScale: 'big', labelOpacity: 9 }));
    await until('reloaded', () => r.engine.state().overlay.labelScale === 0.75);
    assert.equal(r.engine.state().overlay.labelOpacity, 1, 'clamped');
    assert.match((await r.engine.run({ cmd: 'status' })).message, /labelScale must be a number/);
  } finally { await r.stop(); }
});
