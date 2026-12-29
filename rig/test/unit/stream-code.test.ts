// The Code scene: which VS Code window is shown, and that it is hidden as soon as its title forbids it. Against the fake OBS.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { judgeCode, secretWord, showsFolder } from '../../src/stream/code.ts';
import { StreamEngine } from '../../src/stream/engine.ts';
import { requestProblem } from '../../src/stream/guard.ts';
import { DEFAULT_LAYOUT, feedsOf, parseLayout, tilesFor } from '../../src/stream/layout.ts';
import { ObsWs } from '../../src/stream/obsws.ts';
import { overlayPage } from '../../src/stream/overlay.ts';
import { desiredState, planFor } from '../../src/stream/plan.ts';
import { fakeObs } from './fake-obs.ts';
import { sceneModel } from './fake-scenes.ts';

const RULE = { folder: 'factorio-swarm', hide: [] as string[] };
const vs = (title: string, value = 70) => ({ name: '[Code] ' + title, value });
const GOOD = 'README.md — factorio-swarm';
const until = async (what: string, f: () => boolean, ms = 4000) => { const end = Date.now() + ms; while (Date.now() < end) { if (f()) return; await new Promise((r) => setTimeout(r, 5)); } throw new Error('timed out: ' + what); };
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

test('titles: the folder must be the folder of the window, not a file or a part of another name', () => {
  for (const t of ['factorio-swarm', GOOD, '● README.md — factorio-swarm', 'a.ts (Working Tree) — factorio-swarm', 'README.md — factorio-swarm — Work']) assert.equal(showsFolder(t, 'factorio-swarm'), true, t);
  for (const t of ['', 'factorio-swarm — home-network', 'factorio-swarm.md — home-network', 'README.md — factorio-swarm-private', 'README.md — agentic-factorio', 'README.md - factorio-swarm', 'README.md — factorio-swarm (Workspace)', 'a — b — factorio-swarm', 'Welcome']) assert.equal(showsFolder(t, 'factorio-swarm'), false, t);
});

test('secret files: the built-in words without case, and the owner\'s own', () => {
  for (const f of ['.env', '.env.local', '.envrc', 'prod.env', 'credentials.json', 'server.pem', 'tls.KEY', 'id_rsa', 'id_rsa.pub', 'Secrets.yaml', 'api_token.txt']) assert.ok(secretWord(f + ' — factorio-swarm', []), f);
  assert.equal(secretWord('keys.ts — factorio-swarm', []), undefined);
  assert.equal(secretWord('Diary.md — factorio-swarm', ['diary']), 'diary');
});

test('judge: only an allowed VS Code window; unknown, empty or another application is never allowed; the reason never holds a title', () => {
  assert.deepEqual(judgeCode([vs(GOOD)], RULE, 0), { window: 70, ok: true, why: '', matches: 1 });
  for (const items of [[], [vs('')], [vs('(null)')], [vs('notes.md — home-network')], [{ name: '[Safari] ' + GOOD, value: 5 }], [{ name: '[Code]', value: 5 }], [vs(GOOD, 0)]]) {
    const v = judgeCode(items, RULE, 0);
    assert.deepEqual([v.window, v.ok], [0, false], JSON.stringify(items));
    assert.doesNotMatch(v.why, /home-network|notes/);
  }
  const s = judgeCode([vs('.env — factorio-swarm')], RULE, 70);
  assert.deepEqual([s.window, s.ok], [70, false]);
  assert.match(s.why, /"\.env"/);
  assert.deepEqual([judgeCode(null, RULE, 70).ok, judgeCode(null, RULE, 70).window], [false, 70], 'no answer: hidden, still bound');
  const two = [vs('a.ts — factorio-swarm', 71), vs(GOOD, 70)];
  assert.deepEqual([judgeCode(two, RULE, 0).window, judgeCode(two, RULE, 0).matches], [71, 2], 'the first');
  assert.equal(judgeCode(two, RULE, 70).window, 70, 'a bound window is kept when the order changes');
  assert.deepEqual([judgeCode([vs('.env — factorio-swarm', 70), vs(GOOD, 71)], RULE, 70).window, judgeCode([vs('.env — factorio-swarm', 70), vs(GOOD, 71)], RULE, 70).ok], [70, false], 'a secret file does not make another window jump in');
});

test('layout: code defaults, a file from before the Code scene gets it, bad values are named', () => {
  assert.deepEqual(parseLayout('{}').code, RULE);
  assert.ok(parseLayout('{"scenes":["Overview"]}').scenes.includes('Code'));
  assert.deepEqual(parseLayout('{"scenes":["Overview"],"code":{},"grafana":{}}').scenes, ['Overview'], 'left out on purpose');
  assert.deepEqual(parseLayout('{"code":{"folder":"x","hide":["diary"]}}').code, { folder: 'x', hide: ['diary'] });
  assert.throws(() => parseLayout('{"code":{"folder":" "}}'), /code\.folder/);
  assert.throws(() => parseLayout('{"code":{"hide":["ok",""]}}'), /code\.hide/);
  assert.deepEqual(parseLayout(fs.readFileSync(new URL('../../../stream/layout.default.json', import.meta.url), 'utf8')), DEFAULT_LAYOUT);
});

test('scene: the window full screen over its card, agents as a strip that follows strip on and off, the owner heard, VS Code muted', () => {
  const c = { w: 1920, h: 1080 };
  for (const strip of [true, false]) {
    const layout = { ...DEFAULT_LAYOUT, strip, pages: [{ name: 'dash', label: 'x', url: 'http://127.0.0.1/', w: 640, h: 360 }] };
    const feeds = feedsOf(layout, ['mira', 'kit']);
    const tiles = Object.fromEntries(tilesFor('Code', feeds, c, layout).map((t) => [t.feed, t.rect]));
    assert.deepEqual(tiles.Code, { x: 0, y: 0, ...c });
    assert.deepEqual([tiles.owner, tiles.dash, !!tiles.mira, !!tiles.kit], [null, null, strip, strip]);
    const env = { layout, feeds, canvas: c, windows: { owner: 11, mira: 12, kit: 13, Code: 70 }, control: 'http://127.0.0.1:4470', titleCrop: 28 / 748, audio: ['swarm-mic'] };
    const items = (Code: number) => desiredState({ ...env, windows: { ...env.windows, Code } }).scenes.find((s) => s.name === 'Code')!.items;
    const on = items(70);
    assert.deepEqual(on.map((i) => i.source).slice(0, 2), ['swarm-card-code', 'feed:Code@70']);
    assert.deepEqual([on[1].rect, on[1].crop], [{ x: 0, y: 0, ...c }, undefined]);
    assert.ok(!items(0).some((i) => i.source.startsWith('feed:Code')), 'not allowed: not captured');
    assert.ok(!desiredState({ ...env, windows: { owner: 11 } }).inputs.some((i) => i.name.startsWith('feed:Code')));
    assert.ok(on.some((i) => i.source === 'swarm-mic'));
    assert.ok(on.find((i) => i.source === 'feed:owner@11')!.rect!.x >= c.w, 'the owner\'s game is heard, parked outside the canvas');
    const d = desiredState(env);
    assert.ok(d.scenes.filter((s) => s.name !== 'Code').every((s) => !s.items.some((i) => /feed:Code|card-code/.test(i.source))), 'in no other scene');
    assert.deepEqual(d.inputs.find((i) => i.name === 'feed:Code@70')!.settings, { type: 1, window: 70, show_cursor: true, show_hidden_windows: true });
    const p = planFor({ scenes: {}, inputs: {} }, d);
    for (const q of p.prepare) assert.equal(requestProblem(q.requestType, q.requestData), undefined);
    assert.ok(p.prepare.some((q) => q.requestType === 'SetInputMute' && q.requestData!.inputName === 'feed:Code@70' && q.requestData!.inputMuted === true));
    assert.equal(p.prepare.filter((q) => q.requestType === 'SetInputMute').length, 1, 'nothing else is muted');
  }
  assert.match(requestProblem('SetInputMute', { inputName: 'x', inputMuted: 'yes' })!, /true or false/);
});

test('fake OBS: a request that arrives in several chunks is answered', async () => {
  const obs = await fakeObs(() => ({}));
  const client = await ObsWs.connect({ url: obs.url }, 2000);
  try {
    await client.request('GetVersion', { pad: 'x'.repeat(300_000) }); // larger than one socket read
    assert.equal(obs.requests.length, 1);
  } finally { client.close(); await obs.close(); }
});

/** An engine on a fake OBS whose window titles the test sets. list null: OBS answers the window list with an error. */
async function rig(first: { name: string; value: number }[] | null, layout: object = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'code-'));
  const layoutPath = path.join(dir, 'layout.json');
  fs.writeFileSync(layoutPath, JSON.stringify({ ...DEFAULT_LAYOUT, ...layout }));
  const m = sceneModel();
  const w = { list: first, program: 'Starting soon', titleAt: 0, hiddenAt: 0, refuse: false, collection: 'Factorio Swarm', onList: undefined as (() => void) | undefined };
  const other = sceneModel(); // what the owner's own collection holds
  const obs = await fakeObs((t, d) => {
    if (w.refuse && t === 'GetSceneList') throw { code: 207, comment: 'OBS is not ready' }; // no reconcile can succeed
    if (t === 'GetSceneList') { const f = w.onList; w.onList = undefined; f?.(); }
    switch (t) {
      case 'GetVersion': return { obsVersion: '32.1.2' };
      case 'GetVideoSettings': return { baseWidth: 1920, baseHeight: 1080 };
      case 'GetProfileList': return { currentProfileName: 'Factorio Swarm', profiles: ['Factorio Swarm'] };
      case 'GetSceneCollectionList': return { currentSceneCollectionName: w.collection, sceneCollections: ['Factorio Swarm', 'Mine'] };
      case 'GetStreamStatus': case 'GetRecordStatus': case 'GetVirtualCamStatus': return { outputActive: false };
      case 'GetReplayBufferStatus': throw { code: 604, comment: 'not available' };
      case 'GetCurrentProgramScene': return { currentProgramSceneName: w.program };
      case 'SetCurrentProgramScene': w.program = d.sceneName; return {};
      case 'GetInputPropertiesListPropertyItems':
        if (!w.list) throw { code: 600, comment: 'no list' };
        return { propertyItems: [{ itemName: '[Factorio] Factorio: Space Age', itemValue: 12 }, ...w.list.map((i) => ({ itemName: i.name, itemValue: i.value }))] };
      case 'GetSourceScreenshot': throw { code: 702, comment: 'no picture in the test' };
      default: { const r = (w.collection === 'Factorio Swarm' ? m : other).handler(t, d); if (t === 'SetSceneItemEnabled' && d.sceneName === 'Code' && !d.sceneItemEnabled) w.hiddenAt = Date.now(); return r; }
    }
  });
  const make = () => new StreamEngine({
    layoutPath, connect: () => ObsWs.connect({ url: obs.url }, 2000), clients: async () => [{ agent: 'mira', running: true, profile: 'watch', window: 12 }],
    ps: async () => '', play: () => ({ agents: ['mira'], alive: true }), goal: () => undefined, control: 'http://127.0.0.1:4470', tickMs: 50, settleMs: 0,
  });
  const engine = make();
  engine.start();
  const shown = () => (m.scenes.get('Code') ?? []).filter((x) => x.source.startsWith('feed:Code@') && x.enabled).map((x) => x.source);
  const captured = (win: number) => [...m.inputs.keys()].some((n) => n.startsWith('feed:Code@' + win + '.'));
  const run = (cmd: string, arg?: string) => engine.run({ cmd, ...(arg ? { arg } : {}) });
  await until('scenes built', () => (m.scenes.get('Code')?.length ?? 0) > 0);
  const collection = (name: string) => { w.collection = name; obs.send({ eventType: 'CurrentSceneCollectionChanged', eventIntent: 2, eventData: { sceneCollectionName: name } }); };
  return { engine, make, collection, other, m, obs, w, shown, captured, run, state: () => engine.state().code.state, stop: async () => { await engine.stop(); await obs.close(); fs.rmSync(dir, { recursive: true, force: true }); } };
}

test('engine: the window is not captured until Code goes on air, shown on air muted, and its capture removed when another scene is chosen', async () => {
  const r = await rig([vs(GOOD)]);
  try {
    await until('found', () => r.state() === 'ready');
    await wait(150);
    assert.equal(r.captured(70), false);
    const res = await r.run('code');
    assert.match(res.message, /^on air: Code {2}\(live window found\)$/);
    assert.deepEqual([r.w.program, r.shown().length, r.state()], ['Code', 1, 'live']);
    assert.match(r.shown()[0], /^feed:Code@70\.\d+$/);
    assert.equal(r.m.inputs.get(r.shown()[0])!.muted, true);
    assert.deepEqual(r.engine.state().overlay.tiles.map((t) => [t.feed, t.label]), [['Code', 'VS Code'], ['mira', 'computer-mira']]);
    assert.match((await r.run('status')).message, /code\s+live\s+window found/);
    assert.match((await r.run('check')).message, /VS Code window muted/);
    const first = r.shown()[0];
    assert.ok((await r.run('grid')).ok);
    assert.deepEqual([r.w.program, r.shown()], ['Grid', []]);
    await until('no capture is left', () => !r.captured(70));
    assert.ok((await r.run('code')).ok);
    assert.ok(r.shown().length === 1 && r.shown()[0] !== first, 'a capture that was on air is not shown again');
  } finally { await r.stop(); }
});

test('engine: a title that changes on air changes nothing by itself; the next command that reads it hides the window or shows it again', async () => {
  const r = await rig([vs(GOOD)]);
  try {
    await r.run('code');
    for (const [bad, state] of [['.env — factorio-swarm', 'hidden'], ['notes.md — home-network', 'missing'], ['', 'missing']]) {
      assert.equal(r.shown().length, 1);
      const before = r.shown()[0];
      await wait(150);
      const from = r.obs.requests.length;
      r.w.list = [vs(bad)];
      await wait(300);
      assert.deepEqual([r.shown(), r.obs.requests.length], [[before], from], 'nobody reads the title');
      const said = (await r.run('status')).message;
      assert.deepEqual([r.shown(), r.w.program, r.state()], [[], 'Code', state], 'hidden, the scene with its card stays on air');
      assert.doesNotMatch(JSON.stringify(r.engine.state()) + said, /notes\.md|home-network/, 'titles are not told');
      r.w.list = [vs(GOOD)];
      await r.run('code');
      assert.equal(r.shown().length, 1);
      assert.notEqual(r.shown()[0], before, 'OBS would show the last picture of the old input for a frame: a fresh one is used');
      assert.equal(r.m.inputs.get(r.shown()[0])!.muted, true);
      await until('the old input is gone', () => !r.m.inputs.has(before));
    }
    const up = r.shown()[0];
    await r.run('code');
    assert.deepEqual(r.shown(), [up], 'a second press on a fine title leaves the window alone');
    const made = r.obs.requests.filter((x) => x.type === 'CreateInput' && /^feed:Code/.test(x.data.inputName)).map((x) => x.data.inputName);
    assert.equal(new Set(made).size, made.length, 'no input is made again under a used name: ' + made);
  } finally { await r.stop(); }
});

test('engine: no answer to the window list is an unknown title: hidden', async () => {
  const r = await rig([vs(GOOD)]);
  try {
    await r.run('code');
    assert.equal(r.shown().length, 1);
    r.w.list = null;
    assert.match((await r.run('status')).message, /code +HIDDEN +OBS did not list the windows/);
    assert.deepEqual([r.shown(), r.state()], [[], 'hidden']);
  } finally { await r.stop(); }
});

test('engine: no window: the scene goes on air with its card and says why; the next press shows the window; several windows: the first, and status says so', async () => {
  const r = await rig([vs('notes.md — home-network', 80)]);
  try {
    const res = await r.run('code');
    assert.ok(res.ok);
    assert.match(res.message, /missing no VS Code window shows the folder factorio-swarm; the card is shown/);
    assert.deepEqual([r.shown(), r.state()], [[], 'missing']);
    assert.ok(![...r.m.inputs.keys()].some((n) => n.startsWith('feed:Code')), 'a window of another folder is never captured');
    r.w.list = [vs('notes.md — home-network', 80), vs(GOOD, 71), vs('a.ts — factorio-swarm', 70)];
    await r.run('code');
    assert.match(r.shown()[0] ?? '', /^feed:Code@71\./);
    assert.match((await r.run('status')).message, /code\s+live\s+window found; 2 VS Code windows show the folder, the first found is used/);
  } finally { await r.stop(); }
});

test('engine: Code chosen by hand in OBS: the title is read then, and the window takes the place of the card; the owner\'s own word hides', async () => {
  const r = await rig([vs('diary.md — factorio-swarm')], { code: { folder: 'factorio-swarm', hide: ['Diary'] } });
  const byHand = async (sceneName: string) => { r.w.program = sceneName; r.obs.send({ eventType: 'CurrentProgramSceneChanged', eventIntent: 4, eventData: { sceneName } }); await until(sceneName, () => r.engine.state().obs.onAir === sceneName); };
  try {
    await until('found', () => r.state() === 'hidden');
    await byHand('Code');
    await wait(400);
    assert.deepEqual([r.shown(), r.state()], [[], 'hidden']);
    await byHand('Grid');
    r.w.list = [vs(GOOD)];
    await byHand('Code');
    await until('shown', () => r.shown().length === 1);
  } finally { await r.stop(); }
});

test('engine: stopping the control server hides the window first, since nobody reads the title any more', async () => {
  const r = await rig([vs(GOOD)]);
  await r.run('code');
  assert.equal(r.shown().length, 1);
  await r.engine.stop();
  assert.deepEqual([r.shown(), r.captured(70), r.w.program], [[], false, 'Code']);
  await r.stop();
});

test('engine: when OBS closes the connection while the window is up, the state tells the overlay page to cover it', async () => {
  const r = await rig([vs(GOOD)]);
  await r.run('code');
  assert.deepEqual([r.engine.state().overlay.cover, r.engine.state().overlays.Code.cover], [false, false]);
  await r.obs.close();
  await until('cover', () => r.engine.state().overlays.Code.cover);
  assert.equal(r.engine.state().overlay.cover, true, 'the shared page of an earlier version is told as well');
  await r.stop().catch(() => undefined);
});

test('engine: Code is covered until the first reconcile of each connection has succeeded: a killed server left the window up and OBS refuses, then answers', async () => {
  const r = await rig([vs(GOOD)]);
  let second: StreamEngine | undefined;
  try {
    await r.run('code');
    const left = r.shown()[0];
    const dead = r.engine as any; // killed: no loop and no connection any more, and nothing was hidden
    clearInterval(dead.timer); dead.obs.close();
    await wait(100);
    assert.deepEqual(r.shown(), [left]);
    r.w.refuse = true;
    r.w.list = [vs('.env — factorio-swarm')];
    second = r.make();
    const wrong: string[] = [];
    second.onState(() => { if (!second!.state().overlays.Code.cover && r.m.inputs.has(left)) wrong.push('uncovered while OBS holds the capture of the killed server'); });
    assert.equal(second.state().overlays.Code.cover, true, 'before it is connected');
    second.start();
    await until('connected', () => second!.state().obs.onAir === 'Code');
    await wait(400);
    assert.deepEqual([r.shown(), second.state().overlays.Code.cover, second.state().overlay.cover], [[left], true, true]);
    await wait(900); // three tries with two reads of the title each
    const asked = r.obs.requests.length;
    await wait(300);
    assert.equal(r.obs.requests.length, asked, 'three tries, then OBS is left alone');
    r.w.refuse = false;
    assert.ok((await second.run({ cmd: 'apply' })).ok);
    assert.equal(second.state().overlays.Code.cover, false);
    assert.equal(r.m.inputs.has(left), false);
    assert.equal(second.state().code.state, 'hidden');

    r.w.refuse = true; // the same server on a new connection
    const old = (second as any).obs;
    r.obs.drop(); // cut by the server, as when OBS goes: the fake does not answer a close from this side, so the engine would hear of it only at its next request
    await until('covered', () => second!.state().overlays.Code.cover, 300);
    await until('a new connection', () => (second as any).obs && (second as any).obs !== old, 5000);
    await wait(400);
    assert.equal(second.state().overlays.Code.cover, true);
    r.w.refuse = false;
    assert.ok((await second.run({ cmd: 'apply' })).ok);
    assert.equal(second.state().overlays.Code.cover, false);
    assert.deepEqual(wrong, []);
  } finally { await second?.stop(); await r.stop(); }
});

test('engine: the collection is changed away and back while Code is on air and the title turns to .env: never uncovered while OBS holds the old capture', async () => {
  const r = await rig([vs(GOOD)]);
  try {
    await r.run('code');
    const left = r.shown()[0];
    let told: any = r.engine.state();
    r.engine.onState((s) => { told = s; });
    assert.equal(told.overlays.Code.cover, false);
    const loop = r.engine as any;
    await until('between two turns of the loop', () => !loop.busy);
    loop.busy = true; // the loop stands still: only the event can cover it
    r.collection('Mine');
    await until('covered by the event itself', () => told.overlays.Code.cover, 500);
    loop.busy = false;
    await wait(200);
    assert.deepEqual([r.shown(), told.overlays.Code.cover], [[left], true]);
    r.w.list = [vs('.env — factorio-swarm')];
    r.collection('Factorio Swarm');
    let uncovered = 0;
    const end = Date.now() + 1000;
    while (Date.now() < end) { if (r.shown().length && !told.overlays.Code.cover) uncovered++; await wait(2); }
    assert.equal(uncovered, 0);
    assert.deepEqual([r.shown(), told.overlays.Code.cover, r.state()], [[], false, 'hidden'], 'the capture is gone, the card shows');
    r.w.list = [vs(GOOD)];
    await r.run('code');
    await until('back', () => r.shown().length === 1 && !told.overlays.Code.cover);
    assert.notEqual(r.shown()[0], left);
  } finally { await r.stop(); }
});

test('engine: a collection that comes back with an old capture in it, which this server had taken down, is covered until the next reconcile has succeeded', async () => {
  const r = await rig([vs(GOOD)]);
  try {
    await r.run('code');
    const old = r.shown()[0];
    await r.run('grid');
    await until('taken down', () => !r.m.inputs.has(old));
    await wait(200);
    r.collection('Mine');
    await until('noticed', () => r.engine.state().obs.collection === 'Mine');
    r.m.handler('CreateInput', { sceneName: 'Code', inputName: old, inputKind: 'screen_capture', inputSettings: { type: 1, window: 70 }, sceneItemEnabled: true }); // as the collection file has it
    r.w.refuse = true;
    r.collection('Factorio Swarm');
    await wait(300);
    assert.deepEqual([r.shown(), r.engine.state().overlays.Code.cover], [[old], true]);
    r.w.refuse = false;
    assert.ok((await r.run('apply')).ok);
    assert.equal(r.engine.state().overlays.Code.cover, false);
    assert.equal(r.m.inputs.has(old), false);
  } finally { await r.stop(); }
});

test('engine: on another collection no command and no hiding writes anything; the scenes are followed again on ours', async () => {
  const r = await rig([vs(GOOD)]);
  try {
    await r.run('code');
    r.collection('Mine');
    await until('noticed', () => r.engine.state().obs.collection === 'Mine');
    const from = r.obs.requests.length;
    for (const [cmd, arg] of [['apply'], ['overview'], ['code'], ['focus', 'mira'], ['strip', 'off'], ['add', 'kit']]) {
      const res = await r.run(cmd, arg);
      assert.equal(res.ok, false, cmd);
      assert.match(res.message, /OBS is on the scene collection Mine, not Factorio Swarm/, cmd);
    }
    await wait(200);
    assert.deepEqual(r.obs.requests.slice(from).filter((q) => !/^Get/.test(q.type)).map((q) => q.type), []);
    r.collection('Factorio Swarm');
    await until('followed again', () => r.shown().length === 1 && !r.engine.state().overlays.Code.cover);
    r.w.onList = () => r.collection('Mine'); // changed while a reconcile reads
    await assert.rejects(r.engine.reconcileNow(), /not Factorio Swarm/);
    await wait(100);
    assert.deepEqual([r.other.scenes.size, r.other.inputs.size], [0, 0]);
    r.collection('Factorio Swarm');
    await until('and again', () => r.shown().length === 1 && !r.engine.state().overlays.Code.cover);
    assert.ok((await r.run('overview')).ok);
  } finally { await r.stop(); }
});

test('overlay page: covers the canvas when told to, and by itself after two failed polls while the Code scene is on air', async () => {
  const page = overlayPage();
  const script = page.slice(page.indexOf('<script>') + 8, page.indexOf('</script>'));
  const play = async (kind: string, cover: boolean, more: object = {}) => {
    let html = '', dead = false;
    const timers: (() => void)[] = [];
    const state = { overlay: { canvas: { w: 1920, h: 1080 }, labels: true, cover, tiles: [{ feed: 'x', label: 'LABEL', line: '', state: 'live', kind, rect: { x: 0, y: 0, w: 1920, h: 1080 }, ...more }] } };
    vm.runInNewContext(script, {
      document: { getElementById: () => ({ set innerHTML(v: string) { html = v; } }), body: { style: {} } },
      fetch: async () => { if (dead) throw new Error('refused'); return { text: async () => JSON.stringify(state) }; },
      setTimeout: (f: () => void, ms: number) => { if (ms === 700) timers.push(f); return 0; },
    });
    const step = async () => { timers.shift()?.(); await wait(5); };
    await wait(5);
    const first = html;
    dead = true;
    await step(); const one = html;
    await step(); const two = html;
    dead = false;
    await step();
    return { first, one, two, back: html };
  };
  const c = await play('code', false);
  assert.ok([c.first, c.one, c.back].every((h) => /LABEL/.test(h)));
  assert.match(c.two, /width:1920px;height:1080px.*back in a moment/);
  assert.match((await play('agent', false)).two, /LABEL/, 'game scenes keep their labels');
  assert.match((await play('code', true)).first, /back in a moment/);
  const card = (await play('agent', false, { feed: 'kit', info: 'card', where: 'Nauvis · fighter', line: 'Attacking a <nest>' })).first;
  assert.match(card, /<b>kit<\/b>Nauvis · fighter.*Attacking a &lt;nest&gt;/);
  assert.doesNotMatch(card, /LABEL/);
  assert.equal((await play('agent', false, { info: 'none' })).first, '');
  const large = (o: object) => play('agent', false, { feed: 'kit', info: 'large', where: 'Nauvis · fighter', line: 'Attacking a nest', why: 'It is <in> the smoke', ...o }).then((r) => r.first);
  assert.match(await large({}), /class="info big".*<b>kit<\/b>Nauvis · fighter<\/div><div class="d">Attacking a nest<\/div><div class="w">It is &lt;in&gt; the smoke<\/div>/);
  assert.doesNotMatch(await large({ why: undefined }), /class="w"/, 'no empty line for a reason nobody knows');
  assert.doesNotMatch(await large({ line: '' }), /class="d"/);
  assert.match(await large({ where: '' }), /<b>kit<\/b><\/div>/);
});

/** Runs the page of a scene as a browser would, with a clock, an event stream and a server the test drives. */
async function pageRun(scene: string) {
  const page = overlayPage(scene), script = page.slice(page.indexOf('<script>') + 8, page.indexOf('</script>'));
  const p = { html: '', writes: 0, now: 1e6, dead: false, hang: false, polls: [] as string[], streams: [] as any[], overlay: undefined as any };
  p.overlay = { canvas: { w: 1920, h: 1080 }, labels: true, cover: false, tiles: [{ feed: 'x', label: 'LABEL', line: '', state: 'live', kind: scene === 'Code' ? 'code' : 'owner', rect: { x: 0, y: 0, w: 1920, h: 1080 } }] };
  const timers: { at: number; f: () => void }[] = [];
  class Stream { readyState = 0; url: string; onmessage?: (e: { data: string }) => void; onerror?: () => void; constructor(url: string) { this.url = url; p.streams.push(this); } close() { this.readyState = 2; } }
  vm.runInNewContext(script, {
    document: { getElementById: () => ({ set innerHTML(v: string) { p.html = v; p.writes++; } }), body: { style: {} } }, EventSource: Stream, Date: { now: () => p.now },
    fetch: (u: string) => { p.polls.push(u); return p.hang ? new Promise(() => {}) : p.dead ? Promise.reject(new Error('refused')) : Promise.resolve({ ok: true, text: async () => JSON.stringify({ overlay: p.overlay }) }); },
    setTimeout: (f: () => void, ms: number) => { timers.push({ at: p.now + ms, f }); return 0; },
  });
  const settle = () => wait(2);
  const push = () => { const s = p.streams.at(-1); s.readyState = 1; s.onmessage({ data: JSON.stringify({ overlay: p.overlay }) }); };
  /** Time passes; each: what the server does every 700 ms. */
  const pass = async (ms: number, each?: () => void) => {
    for (const end = p.now + ms; p.now < end;) { p.now += 100; if (each && p.now % 700 === 0) each(); for (const t of timers.filter((x) => x.at <= p.now)) { timers.splice(timers.indexOf(t), 1); t.f(); await settle(); } }
  };
  return { p, push, pass, settle };
}
const COVER = /left:0;top:0;width:(1920px|100vw).*back in a moment/;

test('Code page: covered before it hears anything, uncovered by a state, kept by the beat; a beat that changes nothing draws nothing', async () => {
  const { p, push, pass, settle } = await pageRun('Code');
  assert.match(p.html, COVER);
  await settle();
  assert.match(p.html, /LABEL/);
  assert.deepEqual([p.polls, p.streams[0].url], [['/state?scene=Code'], '/events?scene=Code']);
  push();
  const drawn = p.writes;
  await pass(10_000, push);
  assert.match(p.html, /LABEL/);
  assert.deepEqual([p.polls.length, p.writes, p.streams.length], [1, drawn, 1], 'no poll while the stream speaks');
});

test('Code page: an open stream that falls silent covers within 3 s, also when the server hangs on every request; the first answer uncovers', async () => {
  for (const how of ['hang', 'dead'] as const) {
    const { p, push, pass } = await pageRun('Code');
    push();
    await pass(1400, push);
    p[how] = true;
    await pass(1900);
    assert.match(p.html, /LABEL/, how + ': not yet');
    await pass(900);
    assert.match(p.html, COVER, how + ': silent for 2.8 s');
    p[how] = false;
    push();
    assert.match(p.html, /LABEL/, how + ': back');
  }
});

test('Code page: a closed stream and a dead server cover after two failed polls; a server that says cover covers at once; no part for the scene covers', async () => {
  const { p, push, pass, settle } = await pageRun('Code');
  await settle();
  push();
  p.dead = true;
  p.streams[0].onerror();
  await pass(700);
  assert.match(p.html, /LABEL/, 'one failed poll');
  await pass(1400);
  assert.match(p.html, COVER);
  p.dead = false;
  await pass(700);
  assert.match(p.html, /LABEL/, 'polling goes on without the stream');
  push();
  p.overlay = { ...p.overlay, cover: true };
  push();
  assert.match(p.html, COVER);
  p.overlay = { ...p.overlay, cover: false };
  push();
  assert.match(p.html, /LABEL/);
  p.overlay = null;
  push();
  assert.match(p.html, COVER);
});

test('page of a game scene: keeps its labels when the server is gone, polls until the stream is back, and drops an answer older than a push', async () => {
  const { p, push, pass, settle } = await pageRun('Grid');
  assert.equal(p.html, '', 'nothing before the first state');
  await settle();
  push();
  await pass(5000);
  assert.equal(p.polls.length, 1, 'a quiet stream is fine here');
  p.dead = true;
  p.streams[0].onerror();
  await pass(3000);
  assert.match(p.html, /LABEL/);
  p.dead = false;
  p.overlay = { ...p.overlay, tiles: [{ ...p.overlay.tiles[0], label: 'OLD' }] };
  const late = pass(700); // a poll leaves now and answers with OLD
  p.overlay = { ...p.overlay, tiles: [{ ...p.overlay.tiles[0], label: 'NEW' }] };
  push();
  await late;
  assert.match(p.html, /NEW/);
  const polls = p.polls.length;
  await pass(3000);
  assert.equal(p.polls.length, polls, 'the stream is back');
});
