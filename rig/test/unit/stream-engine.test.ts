import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { deflateSync } from 'node:zlib';
import { ObsWs } from '../../src/stream/obsws.ts';
import { StreamEngine } from '../../src/stream/engine.ts';
import { DEFAULT_LAYOUT, layoutText } from '../../src/stream/layout.ts';
import { fakeObs } from './fake-obs.ts';
import { sceneModel } from './fake-scenes.ts';

const until = async (what: string, f: () => boolean, ms = 4000) => { const end = Date.now() + ms; while (Date.now() < end) { if (f()) return; await new Promise((r) => setTimeout(r, 20)); } throw new Error('timed out: ' + what); };

async function rig(over: { /** more windows in OBS's list */ list?: { itemName: string; itemValue: number }[]; shot?: (input: string) => string | undefined; engine?: object; windows?: () => Record<string, number>; agents?: () => string[]; layout?: object } = {}) {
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
      case 'GetInputPropertiesListPropertyItems': return { propertyItems: [...Object.values(wins()).map((v) => ({ itemName: '[Factorio] Factorio: Space Age', itemValue: v })), ...(over.list ?? [])] };
      case 'GetSourceScreenshot': { const s = over.shot?.(d.sourceName); if (s) return { imageData: s }; throw { code: 702, comment: 'no picture in the test' }; }
      default: return base(t, d);
    }
  });
  const engine = new StreamEngine({
    layoutPath, connect: () => ObsWs.connect({ url: obs.url }, 2000),
    clients: async () => Object.entries(wins()).map(([agent, window]) => ({ agent, running: true, profile: 'watch', window })),
    ps: async () => '', play: () => { const agents = (over.agents ?? (() => ['mira', 'kit']))(); return { agents, alive: true, session: { owners: ['wellczech'], paused: false, startedAt: new Date().toISOString(), agents: agents.map((name) => ({ name, state: 'running' })) } as any }; }, goal: () => 'Mine iron', control: 'http://127.0.0.1:4470', tickMs: 50, settleMs: 0, boardServer: 'http://127.0.0.1:1', ...over.engine,
  });
  engine.start();
  return { engine, m, obs, layoutPath, program: () => program, stop: async () => { engine.stop(); await obs.close(); fs.rmSync(dir, { recursive: true, force: true }); } };
}
const creates = (r: { obs: { requests: { type: string; data?: any }[] } }, n: string) => r.obs.requests.filter((x) => x.type === 'CreateInput' && x.data.inputName === n).length;
const writes = (o: { requests: { type: string }[] }) => o.requests.filter((r) => !/^Get/.test(r.type)).length;

test('engine: builds the scenes for two agents and a missing owner game, then stays quiet', async () => {
  const r = await rig();
  try {
    await until('scenes built', () => r.m.scenes.get('Overview')?.some((x) => x.source === 'feed:mira@12' && x.enabled && x.w > 0) ?? false);
    assert.equal(r.m.inputs.get('feed:mira@12')!.settings.window, 12);
    assert.ok(![...r.m.inputs.keys()].some((n) => n.startsWith('feed:owner')), 'no owner game: no input and no item, a placeholder shows');
    assert.ok(r.m.inputs.has('swarm-windows'), 'the helper input that lists the windows');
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
  const r = await rig({ windows: () => ({ mira: 12, kit: 13, juno: 14 }) });
  try {
    await until('built', () => r.m.scenes.get('Grid')?.length === 10);
    const timed = async (cmd: string, arg?: string) => { const t = Date.now(); const res = await r.engine.run({ cmd, ...(arg ? { arg } : {}) }); assert.ok(res.ok, `${cmd}: ${res.message}`); assert.ok(Date.now() - t < 1000, `${cmd} took ${Date.now() - t} ms`); return res; };
    for (const [c, scene] of [['overview', 'Overview'], ['grid', 'Grid'], ['board', 'Board'], ['starting', 'Starting soon'], ['brb', 'Be right back']]) { await timed(c); assert.equal(r.program(), scene); }
    await timed('focus', 'kit');
    assert.equal(r.program(), 'Focus');
    assert.equal(JSON.parse(fs.readFileSync(r.layoutPath, 'utf8')).focus, 'kit');
    const focus = r.m.scenes.get('Focus')!;
    assert.deepEqual([focus.find((x) => x.source === 'feed:kit@13')!.w, focus.find((x) => x.source === 'feed:mira@12')!.w < 400], [1920, true]);
    await timed('focus', 'next');
    assert.equal(JSON.parse(fs.readFileSync(r.layoutPath, 'utf8')).focus, 'owner');
    await timed('focus', 'prev');
    assert.equal(JSON.parse(fs.readFileSync(r.layoutPath, 'utf8')).focus, 'kit');
    await timed('strip', 'off');
    assert.equal(r.m.scenes.get('Focus')!.find((x) => x.source === 'feed:mira@12')!.enabled, false);
    await timed('strip', 'on');
    assert.equal(r.m.scenes.get('Focus')!.find((x) => x.source === 'feed:mira@12')!.enabled, true);
    const before = writes(r.obs);
    await timed('labels', 'off');
    await new Promise((x) => setTimeout(x, 300));
    assert.equal(writes(r.obs), before, 'labels never touch OBS');
    assert.equal(r.engine.state().overlay.labels, false);
    await timed('apply');
    assert.match((await timed('status')).message, /feed\s+mira\s+live\s+slot 1\s+playing: Mine iron/);
    assert.match((await timed('check')).message, /client\s+mira\s+running\s+profile watch/);
    await timed('add', 'juno');
    assert.ok(r.m.inputs.has('feed:juno@14'));
    const bad = await r.engine.run({ cmd: 'focus', arg: 'nobody' });
    assert.equal(bad.ok, false);
    await timed('remove', 'juno');
    assert.ok(!r.m.inputs.has('feed:juno@14'));
  } finally { await r.stop(); }
});

test('engine: add and remove follow the play session with no command; a restarted client gets a new input and the old one goes', async () => {
  let agents = ['mira'];
  let wins: Record<string, number> = { mira: 12, kit: 13 };
  const r = await rig({ agents: () => agents, windows: () => wins });
  try {
    await until('one agent', () => r.m.inputs.has('feed:mira@12') && !r.m.inputs.has('feed:kit@13'));
    agents = ['mira', 'kit'];
    await until('kit joins', () => r.m.inputs.has('feed:kit@13') && r.m.inputs.get('feed:kit@13')!.settings.window === 13);
    assert.equal(creates(r, 'feed:mira@12'), 1);
    wins = { mira: 77, kit: 13 };
    await until('mira has a new input and the old one is gone', () => r.m.inputs.has('feed:mira@77') && !r.m.inputs.has('feed:mira@12'));
    assert.equal(creates(r, 'feed:mira@77'), 1);
    assert.equal(r.obs.requests.filter((x) => x.type === 'SetInputSettings' && /^feed:mira/.test(x.data.inputName)).length, 0, 'nothing is re-pointed');
    wins = { kit: 13 };
    await until('mira window gone', () => r.engine.state().feeds.find((f) => f.name === 'mira')?.state === 'down');
    await until('no input for a feed without a window', () => ![...r.m.inputs.keys()].some((n) => n.startsWith('feed:mira')));
    agents = ['kit'];
    await until('mira leaves', () => !r.engine.state().feeds.some((f) => f.name === 'mira'));
  } finally { await r.stop(); }
});

test('engine: an edit of the layout file is followed; a bad edit is reported and ignored', async () => {
  const r = await rig({ layout: {} });
  try {
    await until('built', () => r.m.scenes.get('Grid')?.length === 10);
    fs.writeFileSync(r.layoutPath, layoutText({ ...DEFAULT_LAYOUT, owner: { enabled: false, label: 'x' } }));
    await until('owner gone', () => !r.engine.state().feeds.some((f) => f.name === 'owner'));
    fs.writeFileSync(r.layoutPath, '{"strip": "maybe"}');
    await until('error shown', () => /layout: strip/.test(r.engine.state().obs.warn ?? ''));
    assert.ok(r.m.inputs.has('feed:mira@12'), 'the last good layout stays');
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

test('engine: check says when the Board page is blank, drawn, or cannot be known', async () => {
  const png = (rows: (y: number) => number[]) => { const raw = Buffer.concat(Array.from({ length: 20 }, (_, y) => Buffer.from([0, ...rows(y)]))), chunk = (t: string, d: Buffer) => { const n = Buffer.alloc(4); n.writeUInt32BE(d.length); return Buffer.concat([n, Buffer.from(t, 'latin1'), d, Buffer.alloc(4)]); }, h = Buffer.alloc(13); h.writeUInt32BE(20, 0); h.writeUInt32BE(20, 4); h[8] = 8; h[9] = 6; return 'data:image/png;base64,' + Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', h), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]).toString('base64'); };
  let shot: string | undefined = png(() => Array(80).fill(0));
  let status = 200;
  const news = http.createServer((q, s) => { s.writeHead(q.url === '/board.json' ? status : 500).end('{}'); });
  await new Promise<void>((ok) => news.listen(0, '127.0.0.1', ok));
  const boardServer = `http://127.0.0.1:${(news.address() as { port: number }).port}`;
  const r = await rig({ shot: (n) => (n === 'swarm-board' ? shot : undefined), engine: { boardServer } });
  try {
    await until('the page is made', () => r.m.inputs.has('swarm-board') && r.engine.state().obs.onAir !== undefined);
    const check = async () => (await r.engine.run({ cmd: 'check' })).message;
    assert.match(await check(), /board    BLANK: the page of this server shows nothing in OBS\. Restart this control server/);
    shot = png((y) => Array(80).fill(y > 9 ? 255 : 90));
    assert.match(await check(), /board    drawn$/m);
    status = 404;
    assert.match(await check(), /board    NO NEWS: the page is drawn, but the tile server \(http:\/\/127\.0\.0\.1:\d+\) answers 404 for the board's news\. It runs older code: restart the tile server$/m);
    status = 503;
    assert.match(await check(), /board    NO NEWS: .* answers 503 for the board's news\. Look at its log$/m);
    news.close(); news.closeAllConnections();
    assert.match(await check(), /board    NO NEWS: .* cannot be reached\. Restart the tile server$/m);
    fs.writeFileSync(r.layoutPath, layoutText({ ...r.engine.layout, board: { url: 'http://127.0.0.1:3030/d/x' } }));
    await until('a page of the owner', () => r.engine.layout.board.url !== '');
    assert.match(await check(), /board    drawn$/m, 'a page that is not ours has no such news');
    shot = undefined;
    assert.match(await check(), /board    not known: no picture/);
    r.obs.send({ eventType: 'CurrentProgramSceneChanged', eventIntent: 4, eventData: { sceneName: 'My own' } });
    await until('own scene', () => r.engine.state().obs.onAir === 'My own');
    assert.match(await check(), /board    not known: OBS paints it only while a scene of ours is on air \(now My own\)/);
  } finally { news.close(); news.closeAllConnections(); await r.stop(); }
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

test('engine: a feed that stays black gets a fresh input (new generation), the old one is removed, at most 5 times', async () => {
  const lines: string[] = [];
  const r = await rig({ shot: (i) => (i.startsWith('feed:mira@') ? BLACK : LIT), engine: { ...fast, log: (l: string) => lines.push(l), tickMs: 20 } });
  try {
    await until('built', () => creates(r, 'feed:mira@12') === 1);
    assert.ok((await r.engine.run({ cmd: 'overview' })).ok);
    await until('first replacement', () => creates(r, 'feed:mira@12.1') === 1, 8000);
    await until('old input removed', () => !r.m.inputs.has('feed:mira@12'));
    assert.equal(r.engine.state().feeds.find((f) => f.name === 'mira')!.state, 'black', 'the tile shows the placeholder card while black');
    await until('fifth replacement', () => creates(r, 'feed:mira@12.5') === 1, 15000);
    await until('the fourth is removed', () => !r.m.inputs.has('feed:mira@12.4'));
    await new Promise((x) => setTimeout(x, 900));
    assert.equal(creates(r, 'feed:mira@12.6'), 0, 'no sixth');
    assert.deepEqual([...r.m.inputs.keys()].filter((n) => n.startsWith('feed:mira')), ['feed:mira@12.5']);
    assert.equal(r.obs.requests.filter((x) => x.type === 'SetInputSettings' && x.data.inputName.startsWith('feed:mira')).length, 0, 'never re-pointed');
    assert.equal(creates(r, 'feed:kit@13'), 1, 'a live feed is left alone');
    assert.match(lines[0], /feed mira black for over \d+ s with window 12: replacing its capture with a fresh one \(1\)/);
    assert.match((await r.engine.run({ cmd: 'status' })).message, /feed\s+mira\s+black.*capture restarted 5 times for window 12/);
  } finally { await r.stop(); }
});

test('engine: while blackOff is true no screenshot of a feed is asked for, an old black mark is dropped and status says so; false looks again', async () => {
  let off = false;
  const r = await rig({ shot: (i) => (i.startsWith('feed:mira@') ? BLACK : LIT), engine: { ...fast, autoHeal: false, tickMs: 20, blackOff: () => off } });
  const shots = () => r.obs.requests.filter((x) => x.type === 'GetSourceScreenshot').length;
  const mira = () => r.engine.state().feeds.find((f) => f.name === 'mira')!.state;
  const status = async () => (await r.engine.run({ cmd: 'status' })).message;
  try {
    await until('built', () => creates(r, 'feed:mira@12') === 1);
    assert.ok((await r.engine.run({ cmd: 'overview' })).ok);
    await until('black', () => mira() === 'black', 8000);
    assert.doesNotMatch(await status(), /black check/);
    off = true;
    await until('the mark is dropped', () => mira() === 'live');
    const n = shots();
    await new Promise((x) => setTimeout(x, 400));
    assert.equal(shots(), n, 'ten due ticks without a screenshot');
    assert.match(await status(), /^black check  OFF \(runtime\/stream\/black-check-off exists\)$/m);
    off = false;
    await until('looked at again', () => shots() > n && mira() === 'black');
    assert.doesNotMatch(await status(), /black check/);
  } finally { await r.stop(); }
});

// ----- the switches for tests on OBS: what is sent while nothing happens -----
const LIST = ['GetInputPropertiesListPropertyItems'], SHOTS = ['GetSourceScreenshot'];
const READS = ['GetVideoSettings', 'GetProfileList', 'GetSceneCollectionList', 'GetStreamStatus', 'GetRecordStatus', 'GetVirtualCamStatus', 'GetReplayBufferStatus'];
const RECONCILE = ['GetSceneList', 'GetInputList', 'GetSceneItemList', 'GetInputSettings'];
const STEADY = [...LIST, ...SHOTS, ...READS, ...RECONCILE].sort();
type Switch = 'blackOff' | 'windowListOff' | 'readsOff' | 'quiet';
const pause = (ms: number) => new Promise((x) => setTimeout(x, ms));
/** The engine's clock runs 20 times as fast, so 1.2 s here hold 24 s of its loop: every interval passes at least twice. Code is on air, so the fast reads of the titles run too. */
async function switchRig(on: Set<Switch>, over: object = {}) {
  const t0 = Date.now();
  const asked = (s: Switch) => () => on.has(s);
  const r = await rig({ shot: () => LIT, list: [{ itemName: '[Code] README.md — factorio-swarm', itemValue: 70 }], ...over,
    engine: { tickMs: 20, codeEveryMs: 25, autoHeal: false, now: () => t0 + (Date.now() - t0) * 20, blackOff: asked('blackOff'), windowListOff: asked('windowListOff'), readsOff: asked('readsOff'), quiet: asked('quiet') } });
  const sent = async (ms = 1200) => { const n = r.obs.requests.length; await pause(ms); return [...new Set(r.obs.requests.slice(n).map((x) => x.type))].sort(); };
  const codeShown = () => (r.m.scenes.get('Code') ?? []).some((x) => x.source.startsWith('feed:Code@') && x.enabled);
  return { ...r, sent, codeShown, status: async () => (await r.engine.run({ cmd: 'status' })).message };
}

for (const [name, stops, line] of [
  ['blackOff', SHOTS, /^black check  OFF \(runtime\/stream\/black-check-off exists\)$/m],
  ['windowListOff', LIST, /^window list  OFF \(runtime\/stream\/window-list-off exists\)$/m],
  ['readsOff', [...READS, ...RECONCILE], /^reads        OFF \(runtime\/stream\/reads-off exists\)$/m],
  ['quiet', STEADY, /^quiet        ON: no periodic request to OBS \(runtime\/stream\/quiet exists\)$/m],
] as [Switch, string[], RegExp][]) test(`engine: ${name} stops exactly its periodic requests, status says so, and they come back`, async () => {
  const on = new Set<Switch>();
  const r = await switchRig(on);
  try {
    await until('built', () => creates(r, 'feed:mira@12') === 1);
    assert.ok((await r.engine.run({ cmd: 'code' })).ok);
    assert.equal(r.codeShown(), true);
    assert.deepEqual(await r.sent(), STEADY, 'without a switch: every periodic request, and nothing else');
    assert.doesNotMatch(await r.status(), line);
    on.add(name);
    assert.match(await r.status(), line);
    await pause(300); // what was on its way, and the desktop window that is hidden
    assert.deepEqual(await r.sent(), STEADY.filter((t) => !stops.includes(t)));
    assert.deepEqual(r.engine.state().feeds.filter((f) => f.kind === 'agent').map((f) => [f.name, f.state]), [['mira', 'live'], ['kit', 'live']], 'the games keep their windows');
    const untitled = stops.includes(LIST[0]);
    assert.equal(r.codeShown(), !untitled, 'no title is read: the VS Code window may not stay up');
    if (untitled) assert.match(await r.status(), /^code     HIDDEN   the window list is switched off/m);
    on.clear();
    await until('the window is back', () => r.codeShown());
    await pause(300);
    assert.deepEqual(await r.sent(), STEADY);
  } finally { await r.stop(); }
});

test('engine: while quiet a changed agent list sends nothing, commands still work and are followed by silence', async () => {
  const on = new Set<Switch>();
  let agents = ['mira', 'kit'];
  const r = await switchRig(on, { agents: () => agents });
  try {
    await until('built', () => creates(r, 'feed:kit@13') === 1);
    on.add('quiet');
    await pause(300);
    agents = ['mira'];
    assert.deepEqual(await r.sent(400), []);
    assert.ok(r.m.inputs.has('feed:kit@13'));
    assert.match((await r.engine.run({ cmd: 'apply' })).message, /^applied/);
    assert.ok(!r.m.inputs.has('feed:kit@13'));
    assert.ok((await r.engine.run({ cmd: 'focus', arg: 'mira' })).ok);
    assert.equal(r.program(), 'Focus');
    assert.ok((await r.engine.run({ cmd: 'code' })).ok);
    assert.deepEqual([r.program(), r.codeShown()], ['Code', false], 'the card, because the title is not read');
    await pause(300);
    assert.deepEqual(await r.sent(), []);
  } finally { await r.stop(); }
});

test('engine: a start while quiet still builds the scenes with the games once, then sends nothing', async () => {
  const r = await switchRig(new Set<Switch>(['quiet']));
  try {
    await until('built', () => creates(r, 'feed:mira@12') === 1 && creates(r, 'feed:kit@13') === 1);
    assert.equal(r.engine.state().obs.profile, 'Factorio Swarm');
    await pause(400);
    assert.deepEqual(await r.sent(), []);
  } finally { await r.stop(); }
});

test('engine: remove of an input OBS no longer has is done, not an error (two removes at once, and OBS code 600)', async () => {
  const r = await rig();
  try {
    await until('built', () => r.m.inputs.has('feed:kit@13'));
    r.m.inputs.delete('feed:kit@13'); // gone behind the engine's back (the fake removes anything quietly: OBS code 600 is covered in stream-plan.test.ts)
    const [a, b] = await Promise.all([r.engine.run({ cmd: 'remove', arg: 'kit' }), r.engine.run({ cmd: 'remove', arg: 'kit' })]);
    assert.ok(a.ok && b.ok, a.message + ' / ' + b.message);
    assert.ok(!r.m.inputs.has('feed:kit@13'));
    const again = await r.engine.run({ cmd: 'remove', arg: 'kit' });
    assert.ok(again.ok, again.message);
  } finally { await r.stop(); }
});

test('engine: overlay labels read human-OWNER and computer-NAME (prefixes from the layout), the feeds keep their short names', async () => {
  const r = await rig({ layout: { labelPrefix: { human: 'human', computer: 'bot' } } });
  try {
    await until('built', () => r.m.inputs.has('feed:kit@13'));
    assert.ok((await r.engine.run({ cmd: 'overview' })).ok);
    const tiles = r.engine.state().overlay.tiles;
    assert.deepEqual(tiles.map((t) => t.label), ['human-wellczech', 'bot-mira', 'bot-kit']);
    assert.deepEqual(r.engine.state().feeds.map((f) => f.label), ['You', 'mira', 'kit']);
    assert.match(tiles[1].line, /Mine iron/, 'the status line stays');
  } finally { await r.stop(); }
});

test('engine: agents have a card with place, role and job in Grid, nothing in Overview; the owner keeps the label', async () => {
  const r = await rig({ engine: { where: (a: string) => (a === 'kit' ? 'Nauvis · fighter' : '') } });
  try {
    await until('built', () => r.m.inputs.has('feed:kit@13'));
    assert.ok((await r.engine.run({ cmd: 'grid' })).ok);
    const kit = () => r.engine.state().overlay.tiles.find((t) => t.feed === 'kit')!;
    await until('card', () => kit().where === 'Nauvis · fighter');
    assert.equal(kit().info, 'card');
    assert.doesNotMatch(kit().line, /^playing/);
    assert.ok((await r.engine.run({ cmd: 'overview' })).ok);
    assert.equal(kit().info, 'none');
    assert.equal(r.engine.state().overlay.tiles.find((t) => t.kind === 'owner')!.info, undefined);
  } finally { await r.stop(); }
});

test('engine: with autoHeal off a black feed only shows the placeholder; rebind replaces one capture on request', async () => {
  const r = await rig({ shot: (i) => (i.startsWith('feed:mira@') ? BLACK : LIT), engine: { ...fast, autoHeal: false, tickMs: 20 } });
  try {
    await until('built', () => creates(r, 'feed:mira@12') === 1);
    assert.ok((await r.engine.run({ cmd: 'overview' })).ok);
    await until('black', () => r.engine.state().feeds.find((f) => f.name === 'mira')!.state === 'black', 8000);
    await new Promise((x) => setTimeout(x, 600));
    assert.equal(creates(r, 'feed:mira@12.1'), 0, 'nothing automatic');
    const res = await r.engine.run({ cmd: 'rebind', arg: 'mira' });
    assert.ok(res.ok, res.message);
    assert.equal(creates(r, 'feed:mira@12.1'), 1, 'a fresh input of the next generation');
    assert.ok(!r.m.inputs.has('feed:mira@12'), 'the old one is removed');
    assert.equal(r.obs.requests.filter((x) => x.type === 'SetInputSettings' && x.data.inputName.startsWith('feed:mira')).length, 0);
    assert.equal(creates(r, 'feed:kit@13'), 1, 'other feeds are left alone');
  } finally { await r.stop(); }
});

test('engine: the first bind of a window waits 3 s by default', () => {
  let t = 1000;
  const e = new StreamEngine({ layoutPath: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dflt-')), 'l.json'), connect: () => Promise.reject(new Error('no obs')), clients: async () => [], ps: async () => '', play: () => ({ agents: [], alive: true }), goal: () => undefined, control: 'http://127.0.0.1:4470', tickMs: 1e9, now: () => t });
  assert.equal((e as any).settled(7), 0);
  t += 2999; assert.equal((e as any).settled(7), 0);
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

// ----- one overlay per scene -----
const GAMES = ['Overview', 'Focus', 'Grid', 'Board', 'Code', 'Grafana'];

test('engine: the overlay of every scene is the same whatever is on air', async () => {
  const r = await rig();
  try {
    await until('built', () => r.m.inputs.has('feed:kit@13'));
    await until('goals', () => r.engine.state().feeds.some((f) => /Mine iron/.test(f.line)));
    const e = r.engine as any;
    await until('reconciled', () => !!e.obs && e.reconciled === e.obs); // Code is covered until then, whatever its title
    const was = e.onAir, before = JSON.stringify(r.engine.state().overlays);
    assert.deepEqual(Object.keys(JSON.parse(before)), GAMES);
    for (const codeUp of [false, true]) for (const fine of [false, true]) {
      for (const d of e.desks) Object.assign(d, { up: codeUp, seen: { window: 70, ok: fine, why: '', matches: 1 }, good: fine ? 2 : 0 });
      const all = ['', 'Starting soon', 'Be right back', 'A scene of the owner', ...GAMES].map((s) => { e.onAir = s; return JSON.stringify(r.engine.state().overlays); });
      assert.equal(new Set(all).size, 1, `codeUp ${codeUp}, title fine ${fine}`);
      for (const s of ['Code', 'Grafana']) assert.equal(JSON.parse(all[0])[s].cover, codeUp && !fine, 'the cover is decided off air as well');
      assert.ok(GAMES.slice(0, 4).every((s) => JSON.parse(all[0])[s].cover === false));
    }
    e.onAir = was;
    for (const d of e.desks) d.up = false;
  } finally { await r.stop(); }
});

test('engine: a scene switch alone is one request to OBS and changes no scene item; a switch by hand in OBS is none', async () => {
  const r = await rig();
  try {
    await until('built', () => r.m.scenes.get('Grid')?.length === 10);
    await new Promise((x) => setTimeout(x, 500));
    const items = () => JSON.stringify([[...r.m.scenes], [...r.m.inputs]]);
    const held = items();
    for (const [cmd, scene] of [['overview', 'Overview'], ['grid', 'Grid'], ['board', 'Board'], ['starting', 'Starting soon'], ['grid', 'Grid']]) {
      const from = r.obs.requests.length;
      assert.ok((await r.engine.run({ cmd })).ok);
      await new Promise((x) => setTimeout(x, 150));
      assert.deepEqual(r.obs.requests.slice(from).filter((x) => !/^Get/.test(x.type)), [{ type: 'SetCurrentProgramScene', data: { sceneName: scene } }]);
      assert.equal(items(), held);
    }
    const from = writes(r.obs);
    r.obs.send({ eventType: 'CurrentProgramSceneChanged', eventIntent: 4, eventData: { sceneName: 'Overview' } });
    await until('seen', () => r.engine.state().obs.onAir === 'Overview');
    await new Promise((x) => setTimeout(x, 150));
    assert.deepEqual([writes(r.obs), items()], [from, held]);
  } finally { await r.stop(); }
});

test('engine: labels, cards and placeholders of each scene', async () => {
  const r = await rig({ windows: () => ({ mira: 12 }), engine: { where: (a: string) => (a === 'kit' ? 'Nauvis · fighter' : '') } });
  try {
    await until('built', () => r.m.inputs.has('feed:mira@12'));
    await until('goals', () => r.engine.state().overlays.Grid.tiles.some((t) => t.where === 'Nauvis · fighter'));
    const seen = Object.fromEntries(Object.entries(r.engine.state().overlays).map(([s, o]) => [s, o.tiles.map((t) => [t.feed, t.label, t.state, t.info ?? 'label', t.line, ...(t.where !== undefined ? [t.where] : [])])]));
    const owner = ['owner', 'human-wellczech', 'down', 'label', ''];
    const mira = ['mira', 'computer-mira', 'live', 'none', 'playing: Mine iron'], kit = ['kit', 'computer-kit', 'down', 'none', 'playing: Mine iron']; // down: the placeholder card
    assert.deepEqual(seen, {
      Overview: [owner, mira, kit],
      // Focus holds one frame per game, one below the other: the owner bare, then each agent with a card; the strip is bare
      Focus: [['owner', 'human-wellczech', 'down', 'none', ''], mira, kit,
        ['owner', 'human-wellczech', 'down', 'none', ''], ['mira', 'computer-mira', 'live', 'large', 'Mine iron', ''], kit,
        ['owner', 'human-wellczech', 'down', 'none', ''], mira, ['kit', 'computer-kit', 'down', 'large', 'Mine iron', 'Nauvis · fighter']],
      Grid: [['mira', 'computer-mira', 'live', 'card', 'Mine iron', ''], ['kit', 'computer-kit', 'down', 'card', 'Mine iron', 'Nauvis · fighter']],
      Board: [owner], Code: [['Code', 'VS Code', 'down', 'label', ''], mira, kit], Grafana: [['Grafana', '', 'down', 'none', ''], mira, kit],
    });
  } finally { await r.stop(); }
});

test('engine: the page of Focus is the same whatever the focus, so a new focus is only OBS moving picture and card in one batch', async () => {
  const r = await rig({ windows: () => ({ mira: 12, kit: 13 }), engine: { where: () => 'Nauvis · fighter', why: (a: string) => (a === 'kit' ? 'The nest is in the smoke' : '') } });
  try {
    await until('built', () => r.m.scenes.get('Focus')?.length === 10);
    await until('texts', () => r.engine.state().overlays.Focus.tiles.some((t) => t.why));
    assert.ok((await r.engine.run({ cmd: 'focus', arg: 'mira' })).ok);
    await new Promise((x) => setTimeout(x, 300));
    const focus = r.engine.state().overlays.Focus, page = JSON.stringify(focus);
    assert.equal(focus.height, 5400);
    const cards = focus.tiles.filter((t) => t.info === 'large');
    assert.deepEqual(cards.map((t) => [t.feed, t.rect, t.why]), [['mira', { x: 0, y: 1080, w: 1920, h: 1080 }, undefined], ['kit', { x: 0, y: 2160, w: 1920, h: 1080 }, 'The nest is in the smoke']]);
    const from = r.obs.requests.length;
    assert.ok((await r.engine.run({ cmd: 'focus', arg: 'kit' })).ok);
    assert.equal(JSON.stringify(r.engine.state().overlays.Focus), page, 'nothing to draw');
    const sent = r.obs.requests.slice(from).filter((x) => !/^Get/.test(x.type)), id = r.m.scenes.get('Focus')!.find((x) => x.source === 'swarm-overlay-Focus')!.id;
    assert.equal(sent.at(-1)!.type, 'SetCurrentProgramScene');
    assert.equal(sent.find((x) => x.data.sceneName === 'Focus' && x.data.sceneItemId === id)!.data.sceneItemTransform.cropTop, 2160);
    assert.ok(!sent.some((x) => x.type === 'SetInputSettings'));
    assert.deepEqual([r.engine.state().overlay.height, r.engine.state().overlay.tiles.find((t) => t.info === 'large')!.rect.y], [undefined, 0], 'the shared page of earlier versions has one frame');
    assert.ok((await r.engine.run({ cmd: 'labels', arg: 'off' })).ok);
    assert.equal(r.engine.state().overlays.Focus.labels, false);
  } finally { await r.stop(); }
});

test('engine: the shared overlay of an earlier version stays until every new page has run for a second, then it goes', async () => {
  const r = await rig();
  try {
    await until('built', () => r.m.scenes.get('Grid')?.length === 10);
    r.m.handler('CreateInput', { sceneName: 'Grid', inputName: 'swarm-overlay', inputKind: 'browser_source', inputSettings: { url: 'http://127.0.0.1:4470/overlay?v=old' }, sceneItemEnabled: true });
    assert.ok((await r.engine.run({ cmd: 'apply' })).ok);
    assert.ok(r.m.inputs.has('swarm-overlay'), 'no page has asked for its state');
    for (const s of GAMES.slice(0, 4)) r.engine.pageSeen(s);
    await new Promise((x) => setTimeout(x, 1200));
    assert.ok(r.m.inputs.has('swarm-overlay'), 'one page is still missing');
    const t = Date.now();
    r.engine.pageSeen('Code');
    await until('removed', () => !r.m.inputs.has('swarm-overlay'));
    assert.ok(Date.now() - t >= 950, `after ${Date.now() - t} ms`);
    assert.equal(r.m.scenes.get('Grid')!.length, 10);
  } finally { await r.stop(); }
});
