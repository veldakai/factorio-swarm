import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_LAYOUT, feedsOf, type Layout } from '../../src/stream/layout.ts';
import { ObsWs } from '../../src/stream/obsws.ts';
import { desiredState, planFor, reconcile, type Desired, type Env, type ObsItem, type Observed } from '../../src/stream/plan.ts';
import { fakeObs } from './fake-obs.ts';
import { sceneModel } from './fake-scenes.ts';

const env = (over: Partial<Layout> = {}, agents = ['mira', 'kit'], windows: Record<string, number> = { owner: 11, mira: 12, kit: 13 }, canvas = { w: 1920, h: 1080 }): Env => {
  const layout = { ...DEFAULT_LAYOUT, ...over };
  return { layout, feeds: feedsOf(layout, agents), canvas, windows, control: 'http://127.0.0.1:4470', titleCrop: 28 / 748 };
};

/** What OBS would hold after our plan was applied: every wanted thing, as wanted. */
function observedFrom(d: Desired, srcH = 1496): Observed {
  const scenes: Observed['scenes'] = {};
  let id = 1;
  for (const s of d.scenes) scenes[s.name] = s.items.map((it, index): ObsItem => ({ id: id++, source: it.source, enabled: it.rect !== null, index, x: it.rect?.x ?? 0, y: it.rect?.y ?? 0, w: it.rect?.w ?? 0, h: it.rect?.h ?? 0, boundsType: 'OBS_BOUNDS_SCALE_INNER', alignment: 5, cropTop: it.cut?.top ?? (it.crop ? Math.round(srcH * it.crop) : 0), cropBottom: it.cut?.bottom ?? 0, srcH }));
  return { scenes, inputs: Object.fromEntries(d.inputs.map((i) => [i.name, { kind: i.kind, settings: structuredClone(i.settings) }])) };
}
const types = (r: { requestType: string }[]) => r.map((x) => x.requestType);

test('an empty OBS: everything is made hidden first, nothing visible changes in the same pass', () => {
  const p = planFor({ scenes: {}, inputs: {} }, desiredState(env()));
  assert.equal(p.needsRefresh, true);
  assert.deepEqual(p.commit, []);
  assert.equal(types(p.prepare).filter((t) => t === 'CreateScene').length, 8);
  assert.ok(p.prepare.filter((r) => r.requestType !== 'CreateScene' && r.requestType !== 'SetInputAudioMonitorType').every((r) => r.requestData!.sceneItemEnabled === false));
  const inputs = p.prepare.filter((r) => r.requestType === 'CreateInput').map((r) => r.requestData!.inputName);
  assert.deepEqual(inputs.sort(), ['feed:kit@13', 'feed:mira@12', 'feed:owner@11', 'swarm-board', 'swarm-card-brb', 'swarm-card-code', 'swarm-card-grafana', 'swarm-card-start', 'swarm-overlay-Board', 'swarm-overlay-Code', 'swarm-overlay-Focus', 'swarm-overlay-Grid', 'swarm-overlay-Overview', 'swarm-windows']);
  // a shared source is created once and then added to the other scenes
  assert.equal(p.prepare.filter((r) => r.requestType === 'CreateInput' && r.requestData!.inputName === 'feed:mira@12').length, 1);
  assert.equal(p.prepare.filter((r) => r.requestType === 'CreateSceneItem' && r.requestData!.sourceName === 'feed:mira@12').length, 5);
});

test('nothing changed: an empty plan, at both canvas sizes', () => {
  for (const canvas of [{ w: 1920, h: 1080 }, { w: 2560, h: 1440 }]) {
    const d = desiredState(env({}, ['mira', 'kit'], undefined, canvas));
    const p = planFor(observedFrom(d), d);
    assert.deepEqual([p.prepare, p.commit, p.needsRefresh], [[], [], false]);
  }
});

test('one tile moved: one SetSceneItemTransform and nothing else', () => {
  const d = desiredState(env());
  const have = observedFrom(d);
  have.scenes.Overview.find((x) => x.source === 'feed:kit@13')!.y += 40;
  const p = planFor(have, d);
  assert.deepEqual(types(p.commit), ['SetSceneItemTransform']);
  assert.deepEqual(p.prepare, []);
});

test('a client restarted with a new window: a new input is made first, then the old one is removed; nothing is re-pointed', () => {
  const have = observedFrom(desiredState(env()));
  const want = desiredState(env({}, ['mira', 'kit'], { owner: 11, mira: 99, kit: 13 }));
  const p1 = planFor(have, want);
  assert.deepEqual(p1.prepare.filter((r) => r.requestType === 'CreateInput').map((r) => r.requestData!.inputName), ['feed:mira@99']);
  assert.deepEqual(p1.commit, [], 'nothing visible changes in the pass that makes the input');
  // OBS now holds the new input too: the next pass removes the old one
  const made = observedFrom(want);
  made.inputs['feed:mira@12'] = { kind: 'screen_capture', settings: {} };
  const p2 = planFor(made, want);
  assert.deepEqual(p2.commit.filter((r) => r.requestType === 'RemoveInput').map((r) => r.requestData!.inputName), ['feed:mira@12']);
  assert.ok(!types([...p1.prepare, ...p2.commit]).includes('SetInputSettings'), 'no input is re-pointed');
});

test('a game feed without a window has no input and no scene item (the overlay shows its card)', () => {
  const d = desiredState(env({}, ['mira', 'kit'], { owner: 11, kit: 13 }));
  assert.ok(!d.inputs.some((i) => i.name.startsWith('feed:mira')));
  assert.ok(d.scenes.every((s) => !s.items.some((i) => i.source.startsWith('feed:mira'))));
  assert.ok(d.inputs.some((i) => i.name === 'feed:kit@13'));
});

test('a black feed gets a fresh input: the generation is in the name, and the old input is removed', () => {
  const e = env();
  const have = observedFrom(desiredState(e));
  const want = desiredState({ ...e, gens: { mira: 1 } });
  assert.ok(want.inputs.some((i) => i.name === 'feed:mira@12.1'));
  assert.ok(!want.inputs.some((i) => i.name === 'feed:mira@12'));
  assert.deepEqual(planFor(have, want).prepare.filter((r) => r.requestType === 'CreateInput').map((r) => r.requestData!.inputName), ['feed:mira@12.1']);
  const both = observedFrom(want);
  both.inputs['feed:mira@12'] = { kind: 'screen_capture', settings: {} };
  assert.deepEqual(planFor(both, want).commit.map((r) => [r.requestType, r.requestData!.inputName]), [['RemoveInput', 'feed:mira@12']]);
});

test('the title bar crop follows the bound window size: none while unbound, then a rounded share of its height', () => {
  const d = desiredState(env());
  const have = observedFrom(d, 0);
  assert.deepEqual(planFor(have, d).commit, []);
  for (const items of Object.values(have.scenes)) for (const it of items) it.srcH = 1496;
  const p = planFor(have, d);
  assert.ok(p.commit.length > 0 && types(p.commit).every((t) => t === 'SetSceneItemTransform'));
  assert.equal((p.commit[0].requestData!.sceneItemTransform as any).cropTop, 56);
});

test('strip off hides the strip tiles by disabling them; a hidden agent is removed from every scene and its input', () => {
  const d0 = desiredState(env());
  const off = planFor(observedFrom(d0), desiredState(env({ strip: false })));
  assert.deepEqual(types(off.commit), Array(6).fill('SetSceneItemEnabled'), 'two tiles in Focus, two in Code and two in Grafana');
  const gone = planFor(observedFrom(d0), desiredState(env({ agents: { follow: 'play', names: [], hidden: ['kit'] } }, ['mira', 'kit'])));
  assert.equal(types(gone.commit).filter((t) => t === 'RemoveSceneItem').length, 6);
  assert.equal(types(gone.commit).filter((t) => t === 'RemoveInput').length, 1);
  assert.deepEqual(gone.prepare, []);
});

test('only our own sources are removed: the owner\'s own items in the collection stay', () => {
  const d = desiredState(env());
  const have = observedFrom(d);
  have.scenes.Overview.push({ id: 900, source: 'My Mic', enabled: true, index: 9, x: 0, y: 0, w: 0, h: 0, boundsType: '', alignment: 0, cropTop: 0, cropBottom: 0, srcH: 0 });
  have.inputs['My Mic'] = { kind: 'coreaudio_input_capture', settings: {} };
  assert.deepEqual(planFor(have, d).commit, []);
});

test('a scene left out of the layout is removed unless it is on air; the overlay stays on top (order fixed)', () => {
  const d = desiredState(env({ scenes: ['Overview', 'Focus'] }));
  const have = observedFrom(desiredState(env()));
  assert.equal(types(planFor(have, d, 'Grid').commit).filter((t) => t === 'RemoveScene').length, 5);
  assert.equal(planFor(have, d, 'Board').commit.filter((r) => r.requestType === 'RemoveScene').length, 5);
  const noBoard = planFor(have, d, 'Board').commit.filter((r) => r.requestType === 'RemoveScene').map((r) => r.requestData!.sceneName);
  assert.ok(!noBoard.includes('Board'));
  const d2 = desiredState(env());
  const h2 = observedFrom(d2);
  const ov = h2.scenes.Overview;
  [ov[ov.length - 1].index, ov[0].index] = [ov[0].index, ov[ov.length - 1].index];
  assert.ok(types(planFor(h2, d2).commit).every((t) => t === 'SetSceneItemIndex'));
});

test('a browser page is a tile of Overview only', () => {
  const l = { pages: [{ name: 'dash', label: 'Live', url: 'http://127.0.0.1:3030/d/swarm-live', w: 640, h: 360 }] };
  const d = desiredState(env(l));
  const ov = d.scenes.find((s) => s.name === 'Overview')!.items.filter((i) => i.source === 'feed:dash');
  assert.equal(ov.length, 1);
  assert.ok(ov[0].rect && ov[0].crop === 0);
  for (const n of ['Grid', 'Focus']) assert.equal(d.scenes.find((s) => s.name === n)!.items.find((i) => i.source === 'feed:dash')!.rect, null, n);
  assert.equal(d.inputs.find((i) => i.name === 'feed:dash')!.kind, 'browser_source');
});

test('reconcile against a stateful fake: converges from empty, then a second run sends only reads; an agent joining changes one batch', async () => {
  const m = sceneModel();
  const obs = await fakeObs(m.handler);
  try {
    const c = await ObsWs.connect({ url: obs.url }, 2000);
    const first = await reconcile(c, desiredState(env()));
    assert.ok(first.requests > 20);
    const writes = () => obs.requests.filter((r) => !/^Get/.test(r.type)).length;
    const before = writes();
    const again = await reconcile(c, desiredState(env()));
    assert.deepEqual(again, { passes: 0, requests: 0 });
    assert.equal(writes(), before, 'no write when nothing changed');
    // a third agent joins: its capture is made hidden, then the one commit batch moves the others
    const join = await reconcile(c, desiredState(env({}, ['mira', 'kit', 'juno'], { owner: 11, mira: 12, kit: 13, juno: 14 })));
    assert.equal(join.passes, 2);
    assert.ok(m.inputs.has('feed:juno@14'));
    const ov = m.scenes.get('Overview')!;
    assert.equal(ov[ov.length - 1].source, 'swarm-overlay-Overview', 'overlay stays on top');
    assert.equal(ov.find((x) => x.source === 'feed:juno@14')!.enabled, true);
    assert.equal(ov.find((x) => x.source === 'feed:mira@12')!.cropTop, 56);
    // and leaves: removed everywhere
    await reconcile(c, desiredState(env()));
    assert.ok(!m.inputs.has('feed:juno@14'));
    assert.ok([...m.scenes.values()].every((l) => l.every((x) => x.source !== 'feed:juno@14')));
    c.close();
  } finally { await obs.close(); }
});

test('capture sources: window capture by id with hidden windows shown (a window on another Space is not an on-screen window), no cursor', () => {
  const d = desiredState(env());
  for (const n of ['feed:owner@11', 'feed:mira@12', 'feed:kit@13']) {
    const i = d.inputs.find((x) => x.name === n)!;
    assert.equal(i.kind, 'screen_capture');
    assert.deepEqual(i.settings, { type: 1, window: Number(i.settings.window), show_cursor: false, show_hidden_windows: true });
  }
  assert.equal(d.inputs.find((x) => x.name === 'feed:mira@12')!.settings.window, 12);
});

test('a source made without hidden windows is repaired by one SetInputSettings that changes only that setting', () => {
  const have = observedFrom(desiredState(env()));
  (have.inputs['feed:mira@12'].settings as Record<string, unknown>).show_hidden_windows = false;
  const p = planFor(have, desiredState(env()));
  assert.deepEqual(p.prepare, []);
  assert.deepEqual(p.commit, [{ requestType: 'SetInputSettings', requestData: { inputName: 'feed:mira@12', inputSettings: { show_hidden_windows: true }, overlay: true } }]);
});

test('reconcile: OBS refusing to add the microphone to a scene does not stop the video feeds from being shown', async () => {
  const m = sceneModel();
  m.inputs.set('swarm-mic', { kind: 'coreaudio_input_capture', settings: {} });
  const obs = await fakeObs((t, d) => {
    if (t === 'CreateSceneItem' && d.sourceName === 'swarm-mic' && d.sceneName === 'Grid') throw { code: 600, comment: 'Failed to create the scene item.' };
    return m.handler(t, d);
  });
  try {
    const c = await ObsWs.connect({ url: obs.url }, 2000);
    const r = await reconcile(c, desiredState({ ...env(), audio: ['swarm-mic'] }));
    assert.ok(r.passes >= 1);
    const grid = m.scenes.get('Grid')!;
    assert.ok(grid.filter((x) => x.source.startsWith('feed:')).every((x) => x.enabled), 'feeds are enabled');
    assert.ok(!grid.some((x) => x.source === 'swarm-mic'));
    assert.ok(m.scenes.get('Overview')!.some((x) => x.source === 'swarm-mic'), 'the other scenes still have it');
    c.close();
  } finally { await obs.close(); }
});

test('layer order: in every focus choice the focused feed lies below every strip tile, the overlay on top; nothing emitted when right', () => {
  for (const n of [2, 3, 4]) {
    const agents = ['mira', 'kit', 'ada', 'bo'].slice(0, n);
    const windows: Record<string, number> = { owner: 11, mira: 12, kit: 13, ada: 14, bo: 15 };
    for (const focus of ['owner', ...agents]) {
      const d = desiredState(env({ focus }, agents, windows));
      const items = d.scenes.find((s) => s.name === 'Focus')!.items.map((i) => i.source);
      const fi = (n: string) => 'feed:' + n + '@' + windows[n];
      const main = items.indexOf(fi(focus));
      for (const s of items.filter((x) => x.startsWith('feed:') && x !== fi(focus))) assert.ok(main < items.indexOf(s), focus + ' below ' + s);
      assert.ok(items.indexOf('swarm-overlay-Focus') > Math.max(...items.filter((x) => x.startsWith('feed:')).map((x) => items.indexOf(x))));
      assert.deepEqual(planFor(observedFrom(d), d).commit, []);
    }
  }
});

test('layer order: OBS holds the old feed order, the plan reorders inside the commit batch with valid requests', async () => {
  const { requestProblem } = await import('../../src/stream/guard.ts');
  const d = desiredState(env({ focus: 'kit' }));
  const have = observedFrom(d);
  const focus = have.scenes.Focus;
  const kit = focus.find((x) => x.source === 'feed:kit@13')!, owner = focus.find((x) => x.source === 'feed:owner@11')!;
  [kit.index, owner.index] = [owner.index, kit.index]; // focused feed drawn above the owner tile
  const p = planFor(have, d);
  assert.equal(p.needsRefresh, false);
  assert.ok(p.commit.length > 0 && types(p.commit).every((t) => t === 'SetSceneItemIndex'));
  for (const r of p.commit) assert.equal(requestProblem(r.requestType, r.requestData), undefined);
});

test('layer order: Board has the page below the inset, Overview and Grid keep the largest feed lowest', () => {
  const b = desiredState(env({ focus: 'mira' })).scenes.find((s) => s.name === 'Board')!.items.map((i) => i.source);
  assert.ok(b.indexOf('swarm-board') < b.indexOf('feed:mira@12') && b.indexOf('feed:mira@12') < b.indexOf('swarm-overlay-Board'));
  const o = desiredState(env()).scenes.find((s) => s.name === 'Overview')!;
  const area = (r: { w: number; h: number } | null) => (r ? r.w * r.h : 0);
  const a = o.items.filter((i) => i.source.startsWith('feed:')).map((i) => area(i.rect));
  assert.deepEqual(a, [...a].sort((x, y) => y - x));
});

test('reconcile: a Remove that OBS answers with "no such source" (600) is done, not an error; other refusals still throw', async () => {
  const m = sceneModel();
  const obs = await fakeObs((t, d) => {
    if (t === 'RemoveInput' && d.inputName === 'feed:gone') { m.inputs.delete('feed:gone'); throw { code: 600, comment: 'No source was found by the name of feed:gone within the canvas Main' }; }
    return m.handler(t, d);
  });
  try {
    const c = await ObsWs.connect({ url: obs.url }, 2000);
    await reconcile(c, desiredState(env()));
    m.inputs.set('feed:gone', { kind: 'screen_capture', settings: {} }); // listed by OBS, then refused as missing
    await reconcile(c, desiredState(env())); // plans RemoveInput feed:gone: must not throw
    assert.ok(obs.requests.some((x) => x.type === 'RemoveInput' && x.data.inputName === 'feed:gone'));
    c.close();
  } finally { await obs.close(); }
});

test('the overlay page address names its scene and carries the server revision, so OBS loads it again after a restart', () => {
  const url = (rev?: string) => desiredState({ ...env(), ...(rev ? { rev } : {}) }).inputs.find((i) => i.name === 'swarm-overlay-Grid')!.settings.url;
  assert.equal(url(), 'http://127.0.0.1:4470/overlay?scene=Grid');
  assert.equal(url('k3x'), 'http://127.0.0.1:4470/overlay?scene=Grid&v=k3x');
});

const PAGED = ['Overview', 'Focus', 'Grid', 'Board', 'Code'];

test('overlay pages: each scene shows its own on top; the others are kept running outside the canvas, in the plain cards too; none for a scene left out', () => {
  const d = desiredState({ ...env(), audio: ['swarm-mic'] });
  for (const s of d.scenes) {
    const page = s.name === 'Grafana' ? 'Code' : s.name; // these two share one
    const o = s.items.filter((i) => i.source.startsWith('swarm-overlay'));
    assert.deepEqual(o.map((i) => i.source).sort(), PAGED.map((n) => 'swarm-overlay-' + n).sort(), s.name);
    const seen = o.filter((i) => i.rect!.x < 1920);
    assert.deepEqual(seen.map((i) => [i.source, i.rect]), PAGED.includes(page) ? [['swarm-overlay-' + page, { x: 0, y: 0, w: 1920, h: 1080 }]] : [], s.name);
    if (seen.length) assert.deepEqual(s.items.slice(-2).map((i) => i.source), ['swarm-overlay-' + page, 'swarm-mic']);
  }
  assert.deepEqual(desiredState(env({ scenes: ['Grid', 'Be right back'] })).inputs.filter((i) => i.name.startsWith('swarm-overlay')).map((i) => i.name), ['swarm-overlay-Grid']);
  assert.ok(!desiredState(env({ scenes: ['Be right back'] })).inputs.some((i) => i.name.startsWith('swarm-overlay')));
});

test('Focus: its page is as high as one canvas per game that can be in focus; OBS shows the frame of the game in focus, moved in the batch that moves the pictures', () => {
  const agents = ['mira', 'kit', 'ada', 'bo'], windows = { owner: 11, mira: 12, kit: 13, ada: 14, bo: 15 };
  for (const canvas of [{ w: 1920, h: 1080 }, { w: 2560, h: 1440 }]) {
    const at = (over: Partial<Layout>) => desiredState(env(over, agents, windows, canvas));
    const cut = (d: Desired) => d.scenes.find((s) => s.name === 'Focus')!.items.find((i) => i.source === 'swarm-overlay-Focus')!.cut!;
    for (const i of at({}).inputs.filter((x) => x.name.startsWith('swarm-overlay-'))) assert.equal(i.settings.height, canvas.h * (i.name.endsWith('Focus') ? 5 : i.name.endsWith('Code') ? 2 : 1), i.name);
    ['owner', ...agents].forEach((focus, k) => { const c = cut(at({ focus })); assert.deepEqual(c, { top: k * canvas.h, bottom: (4 - k) * canvas.h }, focus); });
    assert.equal(cut(at({ focus: 'bo', owner: { enabled: false, label: 'You' } })).top, 3 * canvas.h, 'no owner: the first agent has the first frame');
    assert.equal(cut(at({ focus: 'gone' })).top, 0, 'an unknown focus is the first feed, as in the picture');
    const have = observedFrom(at({ focus: 'mira' })), p = planFor(have, at({ focus: 'kit' }));
    assert.deepEqual([p.prepare, p.needsRefresh], [[], false]);
    const id = have.scenes.Focus.find((x) => x.source === 'swarm-overlay-Focus')!.id;
    const moves = p.commit.filter((r) => r.requestType === 'SetSceneItemTransform' && r.requestData!.sceneName === 'Focus');
    assert.equal(moves.length, 3, 'the two pictures and the card');
    const t = moves.find((r) => r.requestData!.sceneItemId === id)!.requestData!.sceneItemTransform as any;
    assert.deepEqual([t.cropTop, t.cropBottom, t.boundsHeight], [2 * canvas.h, 2 * canvas.h, canvas.h]);
    assert.ok(!types(p.commit).includes('SetInputSettings'), 'the page is not loaded again');
  }
});

/** What earlier versions made: one overlay input, an item on top of every scene that shows games. */
function sharedOverlay(d: Desired): Desired {
  const full = { x: 0, y: 0, w: 1920, h: 1080 };
  return {
    scenes: d.scenes.map((s) => ({ name: s.name, items: s.items.flatMap((i) => (i.source === 'swarm-overlay-' + s.name ? [{ source: 'swarm-overlay', rect: full }] : i.source.startsWith('swarm-overlay-') ? [] : [i])) })),
    inputs: [...d.inputs.filter((i) => !i.name.startsWith('swarm-overlay-')), { name: 'swarm-overlay', kind: 'browser_source', settings: { url: 'http://127.0.0.1:4470/overlay?v=old', width: 1920, height: 1080 } }],
  };
}

test('from the shared overlay to one per scene: at no request is a scene without an overlay or shows a foreign one; both steps settle', async () => {
  const m = sceneModel();
  m.inputs.set('swarm-mic', { kind: 'coreaudio_input_capture', settings: {} });
  let watch = false;
  const obs = await fakeObs((t, d) => {
    const r = m.handler(t, d);
    if (watch && !/^Get/.test(t)) for (const n of PAGED) {
      const on = m.scenes.get(n)!.filter((x) => x.enabled && x.source.startsWith('swarm-overlay') && x.x < 1920).map((x) => x.source);
      assert.ok(on.every((s) => s === 'swarm-overlay' || s === 'swarm-overlay-' + n), `${n} after ${t}: ${on}`);
      if (t !== 'RemoveSceneItem' && t !== 'RemoveInput') assert.ok(on.length > 0, `${n} has no overlay after ${t}`);
    }
    return r;
  });
  try {
    const c = await ObsWs.connect({ url: obs.url }, 2000);
    const e = { ...env(), audio: ['swarm-mic'] };
    await reconcile(c, sharedOverlay(desiredState(e)));
    assert.deepEqual(await reconcile(c, sharedOverlay(desiredState(e))), { passes: 0, requests: 0 });
    watch = true;
    obs.requests.length = 0;
    await reconcile(c, desiredState({ ...e, holdOld: true }));
    assert.ok(!obs.requests.some((r) => r.data?.inputName === 'swarm-overlay' && !/^Get/.test(r.type)), 'the old page is not touched, so not loaded again');
    for (const n of PAGED) assert.deepEqual(m.scenes.get(n)!.filter((x) => x.enabled && x.source.startsWith('swarm-overlay') && x.x < 1920).map((x) => x.source), ['swarm-overlay', 'swarm-overlay-' + n]);
    assert.deepEqual(await reconcile(c, desiredState({ ...e, holdOld: true })), { passes: 0, requests: 0 });
    await reconcile(c, desiredState(e));
    assert.ok(!m.inputs.has('swarm-overlay') && [...m.scenes.values()].every((l) => l.every((x) => x.source !== 'swarm-overlay')));
    assert.deepEqual(await reconcile(c, desiredState(e)), { passes: 0, requests: 0 });
    const { requestProblem } = await import('../../src/stream/guard.ts');
    for (const r of obs.requests) assert.equal(requestProblem(r.type, r.data), undefined);
    c.close();
  } finally { await obs.close(); }
});

test('after a killed server: the VS Code window it left is removed before the page that covers it is loaded again', () => {
  const at = (rev: string, Code: number): Env => ({ ...env({}, ['mira', 'kit'], { owner: 11, mira: 12, kit: 13, Code }), rev });
  const have = observedFrom(desiredState(at('old', 70)));
  const id = have.scenes.Code.find((x) => x.source === 'feed:Code@70')!.id;
  const { prepare, commit } = planFor(have, desiredState(at('new', 0)));
  assert.deepEqual(prepare, []);
  assert.deepEqual(commit.slice(0, 2), [{ requestType: 'RemoveSceneItem', requestData: { sceneName: 'Code', sceneItemId: id } }, { requestType: 'RemoveInput', requestData: { inputName: 'feed:Code@70' } }]);
  assert.ok(commit.findIndex((q) => q.requestType === 'SetInputSettings' && q.requestData!.inputName === 'swarm-overlay-Code') > 1, 'the page is loaded again after that');
  assert.equal(commit.filter((q) => /^Remove/.test(q.requestType)).length, 2, 'each is removed once');
});
