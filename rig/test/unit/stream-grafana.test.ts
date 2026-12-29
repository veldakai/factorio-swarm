// The Grafana scene: only the window of the browser we started is ever shown, and it is opened or raised by the key alone. Against the fake OBS and fake hands.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { StreamEngine } from '../../src/stream/engine.ts';
import { browserArgs, browserPid, judgeGrafana, showsGrafana, type GrafanaHands } from '../../src/stream/grafana.ts';
import { requestProblem } from '../../src/stream/guard.ts';
import { DEFAULT_LAYOUT, feedsOf, parseLayout, tilesFor } from '../../src/stream/layout.ts';
import { ObsWs } from '../../src/stream/obsws.ts';
import { CARD_NOTES, deskCardPage, overlayPage } from '../../src/stream/overlay.ts';
import { desiredState, planFor } from '../../src/stream/plan.ts';
import { fakeObs } from './fake-obs.ts';
import { sceneModel } from './fake-scenes.ts';

const chrome = (title: string, value = 90) => ({ name: '[Google Chrome] ' + title, value });
const GOOD = 'Live - Dashboards - Grafana', DIR = '/x/runtime/stream/grafana-browser', EXE = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (what: string, f: () => boolean, ms = 4000) => { const end = Date.now() + ms; while (Date.now() < end) { if (f()) return; await wait(5); } throw new Error('timed out: ' + what); };

test('judge: only a window of our own browser process, only with a Grafana page, only while Grafana answers; the reason never holds a title', () => {
  for (const t of [GOOD, 'Dashboards - Grafana', 'Home - Dashboards - Grafana']) assert.equal(showsGrafana(t), true, t);
  for (const t of ['', 'Grafana', ' - Grafana', 'grafana.com', '127.0.0.1:3030/d/x', 'Grafana documentation', GOOD + ' - Google Chrome', 'My mail']) assert.equal(showsGrafana(t), false, t);
  const own = new Set([90]);
  assert.deepEqual(judgeGrafana([chrome(GOOD)], own, true, 0), { window: 90, ok: true, why: '', matches: 1 });
  for (const items of [[], [chrome(GOOD, 91)], [{ name: '[Safari] ' + GOOD, value: 90 }], [chrome(GOOD, 0)]]) assert.deepEqual([judgeGrafana(items, own, true, 0).window, judgeGrafana(items, own, true, 0).ok], [0, false], JSON.stringify(items));
  for (const v of [judgeGrafana([chrome('My mail')], own, true, 90), judgeGrafana([chrome(GOOD)], own, false, 90), judgeGrafana(null, own, true, 90)]) { assert.deepEqual([v.window, v.ok], [90, false]); assert.doesNotMatch(v.why, /mail|Live/); }
  const two = [chrome('Grafana', 89), chrome(GOOD, 90)], both = new Set([89, 90]);
  assert.equal(judgeGrafana(two, both, true, 0).window, 90, 'the one with a page');
  assert.deepEqual([judgeGrafana(two, both, true, 89).window, judgeGrafana(two, both, true, 89).ok], [89, false], 'a bound window is kept');
});

test('browser: its process is known by the data folder; the owner\'s own Chrome and helper processes are not it; 16:9; no way to another address', () => {
  const ps = [`  708 ${EXE}`, `  800 /Applications/Google Chrome.app/Contents/Frameworks/x/Google Chrome Helper --type=renderer --user-data-dir=${DIR} --x`, `  801 ${EXE} --type=gpu --user-data-dir=${DIR}`, `  802 ${EXE} --user-data-dir=${DIR}-other --app=x`];
  assert.equal(browserPid(ps.join('\n'), DIR), 0);
  const args = browserArgs('http://127.0.0.1:3030/', DIR);
  assert.equal(browserPid([...ps, `  900 ${EXE} ${args.join(' ')}`].join('\n'), DIR), 900);
  const [w, h] = args.find((a) => a.startsWith('--window-size='))!.slice(14).split(',').map(Number);
  assert.equal(w / h, 16 / 9);
  assert.ok(args.includes('--proxy-server=http://127.0.0.1:9') && args.includes('--proxy-bypass-list=<-loopback>;127.0.0.1:3030'));
});

test('layout: a file from before the Grafana scene gets it and keeps every change of the owner; a page elsewhere is refused', () => {
  const old = { ...DEFAULT_LAYOUT, strip: false, focus: 'kit', labelScale: 1.1, code: { folder: 'x', hide: ['diary'] }, scenes: ['Overview', 'Code', 'Be right back'] } as any;
  delete old.grafana;
  const l = parseLayout(JSON.stringify(old));
  assert.deepEqual(l, { ...old, grafana: { url: 'http://127.0.0.1:3030/' }, scenes: ['Overview', 'Code', 'Be right back', 'Grafana'] });
  assert.deepEqual(parseLayout(JSON.stringify({ ...l, scenes: ['Overview'] })).scenes, ['Overview'], 'left out on purpose');
  for (const url of ['https://example.com/', 'http://127.0.0.1:3031/', 'http://127.0.0.1:3030.example.com/', 'http://127.0.0.1:3030', '', 5]) assert.throws(() => parseLayout(JSON.stringify({ grafana: { url } })), /grafana\.url/, String(url));
});

test('plan: card, window, strip, then the page shared with Code; the card and the page show the frame of this scene; captured in no other scene; muted, with the pointer', () => {
  const c = { w: 1920, h: 1080 };
  for (const strip of [true, false]) {
    const layout = { ...DEFAULT_LAYOUT, strip }, feeds = feedsOf(layout, ['mira', 'kit']);
    const tiles = Object.fromEntries(tilesFor('Grafana', feeds, c, layout).map((t) => [t.feed, t.rect]));
    assert.deepEqual([tiles.Grafana, tiles.owner, !!tiles.mira, !!tiles.kit], [{ x: 0, y: 0, ...c }, null, strip, strip]);
    const env = { layout, feeds, canvas: c, windows: { owner: 11, mira: 12, kit: 13, Grafana: 90 } as Record<string, number>, control: 'http://127.0.0.1:4470', titleCrop: 28 / 748, audio: ['swarm-mic'] };
    const d = desiredState({ ...env, note: 2 }), items = d.scenes.find((s) => s.name === 'Grafana')!.items;
    const seen = items.filter((i) => i.rect && i.rect.x < c.w).map((i) => i.source);
    assert.deepEqual(seen, ['swarm-card-grafana', 'feed:Grafana@90', ...(strip ? ['feed:mira@12', 'feed:kit@13'] : []), 'swarm-overlay-Code', 'swarm-mic']);
    assert.deepEqual(items[0].cut, { top: 2160, bottom: 0 }, 'not running');
    assert.deepEqual(items.find((i) => i.source === 'swarm-overlay-Code')!.cut, { top: 1080, bottom: 0 });
    assert.deepEqual(d.scenes.find((s) => s.name === 'Code')!.items.find((i) => i.source === 'swarm-overlay-Code')!.cut, { top: 0, bottom: 1080 });
    for (const s of d.scenes.filter((x) => x.name !== 'Grafana')) { assert.ok(!s.items.some((i) => i.source.startsWith('feed:Grafana'))); assert.ok(s.items.find((i) => i.source === 'swarm-card-grafana')!.rect!.x >= c.w, 'painted before the cut'); }
    assert.ok(items.find((i) => i.source === 'feed:owner@11')!.rect!.x >= c.w, 'the owner\'s game is heard');
    assert.deepEqual(d.inputs.find((i) => i.name === 'feed:Grafana@90')!.settings, { type: 1, window: 90, show_cursor: true, show_hidden_windows: true });
    const none = desiredState({ ...env, windows: { owner: 11 } });
    assert.ok(!none.inputs.some((i) => i.name.startsWith('feed:Grafana')));
    const p = planFor({ scenes: {}, inputs: {} }, d);
    for (const q of p.prepare) assert.equal(requestProblem(q.requestType, q.requestData), undefined);
    assert.deepEqual(p.prepare.filter((q) => q.requestType === 'SetInputMute').map((q) => q.requestData), [{ inputName: 'feed:Grafana@90', inputMuted: true }]);
  }
  const html = deskCardPage('Grafana', CARD_NOTES);
  assert.deepEqual([...html.matchAll(/<p>(.*?)<\/p>/g)].map((m) => m[1]), ['back in a moment', 'is starting', 'is not running']);
  assert.match(html, /height:calc\(100vh\/3\)/);
});

/** An engine on a fake OBS with a Grafana, a browser and windows the test moves. */
async function rig(first: { name: string; value: number }[], up: boolean | null = true, settleMs = 0) {
  const clock = { ahead: 0 };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grafana-')), layoutPath = path.join(dir, 'layout.json');
  fs.writeFileSync(layoutPath, JSON.stringify(DEFAULT_LAYOUT));
  const m = sceneModel();
  const w = { list: first, own: [] as number[], pid: 0, up, program: 'Starting soon', opened: [] as string[], raised: 0, asked: 0, front: true, openFails: false };
  const obs = await fakeObs((t, d) => {
    switch (t) {
      case 'GetVersion': return { obsVersion: '32.1.2' };
      case 'GetVideoSettings': return { baseWidth: 1920, baseHeight: 1080 };
      case 'GetProfileList': return { currentProfileName: 'Factorio Swarm', profiles: ['Factorio Swarm'] };
      case 'GetSceneCollectionList': return { currentSceneCollectionName: 'Factorio Swarm', sceneCollections: ['Factorio Swarm'] };
      case 'GetStreamStatus': case 'GetRecordStatus': case 'GetVirtualCamStatus': return { outputActive: false };
      case 'GetReplayBufferStatus': throw { code: 604, comment: 'not available' };
      case 'GetCurrentProgramScene': return { currentProgramSceneName: w.program };
      case 'SetCurrentProgramScene': w.program = d.sceneName; return {};
      case 'GetInputPropertiesListPropertyItems': return { propertyItems: w.list.map((i) => ({ itemName: i.name, itemValue: i.value })) };
      case 'GetSourceScreenshot': throw { code: 702, comment: 'no picture in the test' };
      default: return m.handler(t, d);
    }
  });
  const hands: GrafanaHands = {
    dir: DIR, up: async () => w.up, windowsOf: async (pid) => { w.asked++; return pid === w.pid ? w.own : []; }, front: async () => { w.raised++; return w.front; },
    open: async (url) => { w.opened.push(url); if (w.openFails) throw new Error('Unable to find application'); },
  };
  const engine = new StreamEngine({
    layoutPath, connect: () => ObsWs.connect({ url: obs.url }, 2000), clients: async () => [{ agent: 'mira', running: true, profile: 'watch', window: 12 }],
    ps: async () => (w.pid ? `${w.pid} ${EXE} ${browserArgs('http://127.0.0.1:3030/', DIR).join(' ')}` : ''), play: () => ({ agents: ['mira'], alive: true }), goal: () => undefined,
    control: 'http://127.0.0.1:4470', tickMs: 50, settleMs, grafana: hands, now: () => Date.now() + clock.ahead,
  });
  engine.start();
  const shown = () => (m.scenes.get('Grafana') ?? []).filter((x) => x.source.startsWith('feed:Grafana@') && x.enabled).map((x) => x.source);
  /** Which text of the card OBS shows. */
  const card = () => CARD_NOTES[m.scenes.get('Grafana')!.find((x) => x.source === 'swarm-card-grafana')!.cropTop / 1080];
  await until('scenes built', () => (m.scenes.get('Grafana')?.length ?? 0) > 0);
  /** The browser is up with this window. */
  const browser = (title: string, value = 90) => { w.pid = 900; w.own = [value]; w.list = [...first, chrome(title, value)]; (engine as any).at.ps = 0; };
  return { engine, m, obs, w, clock, shown, card, browser, run: (cmd: string, arg?: string) => engine.run({ cmd, ...(arg ? { arg } : {}) }), state: () => engine.state().grafana.state, stop: async () => { await engine.stop(); await obs.close(); fs.rmSync(dir, { recursive: true, force: true }); } };
}
const captures = (r: { obs: { requests: { type: string; data?: any }[] } }) => r.obs.requests.filter((x) => x.type === 'CreateInput' && /^feed:Grafana/.test(x.data.inputName)).map((x) => x.data.inputSettings.window);

test('engine: the first press opens our window once and cuts to the starting card; the window follows by itself; the next press raises it; nothing else opens or raises it', async () => {
  const theirs = chrome(GOOD, 91); // the owner's own Chrome shows Grafana as well
  const r = await rig([theirs]);
  try {
    await until('asked', () => r.state() === 'missing');
    for (const cmd of ['overview', 'code', 'grid']) assert.ok((await r.run(cmd)).ok);
    r.w.program = 'Grafana';
    r.obs.send({ eventType: 'CurrentProgramSceneChanged', eventIntent: 4, eventData: { sceneName: 'Grafana' } });
    await wait(200);
    assert.deepEqual([r.w.opened, r.w.raised, r.card()], [[], 0, 'back in a moment'], 'chosen by hand in OBS: only the card');
    await r.run('grid');
    const t = Date.now(), res = await r.run('grafana');
    assert.ok(Date.now() - t < 700, `${Date.now() - t} ms`);
    assert.match(res.message, /^on air: Grafana {2}\(opening the window is on its way; the card is shown\)$/);
    assert.deepEqual([r.w.program, r.state(), r.card(), r.w.opened], ['Grafana', 'opening', 'is starting', ['http://127.0.0.1:3030/']]);
    await r.run('grafana');
    assert.equal(r.w.opened.length, 1, 'a second press while it opens');
    r.browser('Grafana'); // still loading
    await wait(300);
    assert.deepEqual([r.shown(), r.state()], [[], 'opening']);
    r.browser(GOOD);
    r.clock.ahead = 5000;
    await until('shown', () => r.shown().length === 1);
    assert.match(r.shown()[0], /^feed:Grafana@90\.\d+$/);
    assert.equal(r.m.inputs.get(r.shown()[0])!.muted, true);
    await until('live', () => r.state() === 'live');
    assert.deepEqual([r.w.raised, r.engine.state().overlays.Grafana.cover, r.engine.state().overlay.tiles.map((x) => x.feed)], [0, false, ['Grafana', 'mira']]);
    const asked = r.w.asked;
    await r.run('grid');
    assert.deepEqual(r.shown(), []);
    const again = await r.run('grafana');
    assert.match(again.message, /^on air: Grafana {2}\(live window found\)$/);
    assert.deepEqual([r.shown().length, r.w.raised, r.w.opened.length], [1, 1, 1]);
    r.w.front = false;
    assert.match((await r.run('grafana')).message, /did not come to the front/);
    assert.equal(r.w.asked, asked, 'no process is started while there is no new Chrome window');
    assert.match((await r.run('status')).message, /grafana {2}live\s+window found/);
    assert.match((await r.run('check')).message, /Grafana window muted/);
    assert.deepEqual([...new Set(captures(r))], [90], 'the owner\'s own Chrome is never captured');
  } finally { await r.stop(); }
});

test('engine: after the press OBS is asked for the window once, 5 s later; the card says starting until then; afterwards nothing is sent', async () => {
  const r = await rig([], true, 3000);
  const asked = () => r.obs.requests.filter((x) => x.type === 'GetInputPropertiesListPropertyItems').length;
  try {
    r.clock.ahead = 4000;
    await wait(400); // the waiting time of the game's window is over, which is a change of its own
    await r.run('grafana');
    r.browser(GOOD);
    await wait(200);
    const n = asked();
    r.clock.ahead = 8000;
    await wait(300);
    assert.deepEqual([asked(), r.shown(), r.state(), r.card()], [n, [], 'opening', 'is starting']);
    r.clock.ahead = 9000;
    await until('shown', () => r.shown().length === 1);
    assert.equal(asked(), n + 2, 'one look: its title is read twice');
    await until('live', () => r.state() === 'live');
    await wait(200);
    const from = r.obs.requests.length;
    for (let i = 0; i < 20; i++) { r.clock.ahead += 5000; await wait(50); }
    assert.deepEqual(r.obs.requests.slice(from), [], '100 s on air');
  } finally { await r.stop(); }
});

test('engine: another title is seen at the next command: the window is hidden and the scene stays on air with its card; a press brings it back; a window of another process is never taken', async () => {
  const r = await rig([]);
  try {
    r.browser(GOOD);
    await until('browser known', () => (r.engine as any).browser === 900);
    await r.run('grafana');
    assert.equal(r.shown().length, 1);
    for (const bad of ['grafana.com', 'Grafana', '']) {
      const before = r.shown()[0];
      r.browser(bad);
      await wait(150);
      assert.deepEqual(r.shown(), [before], 'nobody reads the title');
      const said = (await r.run('status')).message;
      assert.deepEqual([r.shown(), r.state(), r.w.program, r.card()], [[], 'hidden', 'Grafana', 'back in a moment']);
      assert.doesNotMatch(JSON.stringify(r.engine.state()) + said, /grafana\.com/);
      r.browser(GOOD);
      await r.run('grafana');
      assert.equal(r.shown().length, 1);
      assert.notEqual(r.shown()[0], before, 'a new capture: the old one would show its last picture');
    }
    r.w.list = [chrome(GOOD, 95)]; // ours is closed; this one is not ours
    await r.run('status');
    assert.deepEqual([r.shown(), r.state()], [[], 'missing']);
    assert.deepEqual([...new Set(captures(r))], [90]);
  } finally { await r.stop(); }
});

test('engine: Grafana does not run: card and state say so, nothing is opened or raised, a window that is there is hidden; the next press after it is back opens', async () => {
  const r = await rig([], false);
  try {
    const res = await r.run('grafana');
    assert.match(res.message, /DOWN Grafana does not answer.*; the card is shown/);
    assert.deepEqual([r.w.program, r.state(), r.card(), r.w.opened, r.w.raised], ['Grafana', 'down', 'is not running', [], 0]);
    r.browser(GOOD);
    await wait(300);
    assert.deepEqual([r.shown(), r.state()], [[], 'down']);
    r.w.list = []; r.w.own = []; r.w.pid = 0; r.w.up = true;
    await wait(100);
    await r.run('grafana');
    assert.deepEqual([r.state(), r.w.opened.length], ['opening', 1]);
  } finally { await r.stop(); }
});

test('engine: the window cannot be opened: the status says why, and the next press tries again; a silent Grafana keeps what was known', async () => {
  const r = await rig([]);
  try {
    r.w.openFails = true;
    await until('asked', () => r.state() === 'missing');
    await r.run('grafana');
    await until('said', () => /could not be opened: Unable to find application/.test(r.engine.state().grafana.why));
    await until('card', () => r.card() === 'back in a moment');
    r.w.openFails = false; r.w.up = null;
    await r.run('grafana');
    assert.deepEqual([r.w.opened.length, r.state()], [2, 'opening']);
  } finally { await r.stop(); }
});

test('engine: with the browser running, the new window is raised once when it is found after its time; not when it is not there, nor when the open failed', async () => {
  for (const [what, there, fails, raised] of [['found', true, false, 1], ['not there', false, false, 0], ['open failed', true, true, 0]] as const) {
    const r = await rig([]);
    try {
      r.w.pid = 900; r.w.openFails = fails; // our Chrome runs without a window
      (r.engine as any).at.ps = 0;
      await until('browser known', () => (r.engine as any).browser === 900 && r.state() === 'missing');
      await r.run('grafana');
      assert.deepEqual([r.w.opened.length, r.w.raised], [1, 0], what);
      if (fails) await until('said', () => /could not be opened/.test(r.engine.state().grafana.why));
      if (there) r.browser(GOOD);
      r.clock.ahead = 5000;
      if (what === 'found') await until('shown', () => r.shown().length === 1);
      if (what === 'not there') await until('said', () => /did not open: press the key again/.test(r.engine.state().grafana.why) && r.card() === 'back in a moment');
      await wait(200);
      assert.equal(r.w.raised, raised, what);
      r.browser(GOOD);
      await r.run('grafana');
      assert.deepEqual([r.shown().length, r.w.raised, r.w.opened.length], [1, raised + 1, 1], what + ': the next press shows and raises it');
    } finally { await r.stop(); }
  }
});

test('engine: stopping the control server hides the Grafana window too, and leaves the browser alone', async () => {
  const r = await rig([]);
  r.browser(GOOD);
  await until('browser known', () => (r.engine as any).browser === 900);
  await r.run('grafana');
  assert.equal(r.shown().length, 1);
  await r.engine.stop();
  assert.deepEqual([r.shown(), [...r.m.inputs.keys()].filter((n) => n.startsWith('feed:Grafana'))], [[], []]);
  await r.stop();
});

test('the page shared by Code and Grafana: a frame for each, covered one by one, and both when the server is silent', async () => {
  const page = overlayPage('Code'), script = page.slice(page.indexOf('<script>') + 8, page.indexOf('</script>'));
  let html = '', stream: any;
  class Stream { readyState = 1; onmessage?: (e: { data: string }) => void; constructor() { stream = this; } close() { /* nothing */ } }
  const body = { style: {} as Record<string, string> };
  vm.runInNewContext(script, { document: { getElementById: () => ({ set innerHTML(v: string) { html = v; } }), body }, EventSource: Stream, fetch: () => new Promise(() => {}), setTimeout: () => 0 });
  assert.equal(html.match(/back in a moment/g)!.length, 2, 'both start covered');
  const part = (label: string, cover: boolean) => ({ canvas: { w: 1920, h: 1080 }, labels: true, cover, tiles: [{ feed: 'x', label, line: '', state: 'live', kind: 'code', rect: { x: 0, y: 0, w: 300, h: 200 } }] });
  const push = (overlay: object | null, below: (object | null)[]) => stream.onmessage({ data: JSON.stringify({ overlay, below }) });
  push(part('CODE', false), [part('GRAF', true)]);
  assert.match(html, /CODE.*left:0;top:1080px;width:1920px;height:1080px[^>]*><b>Grafana<\/b><i>back in a moment/);
  assert.equal(body.style.height, '2160px');
  push(part('CODE', true), [part('GRAF', false)]);
  assert.match(html, /left:0;top:0;width:1920px;height:1080px[^>]*><b>Code<\/b><i>back in a moment.*top:1080px;width:1920px;height:1080px">.*GRAF/);
  push(part('CODE', false), [null]);
  assert.match(html, /CODE.*<b>Grafana<\/b><i>back in a moment/, 'nothing known of a scene covers it');
  push(null, [part('GRAF', false)]);
  assert.match(html, /<b>Code<\/b><i>back in a moment.*GRAF/);
});
