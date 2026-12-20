import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_LAYOUT, feedsOf, type Layout } from '../../src/stream/layout.ts';
import { ObsWs } from '../../src/stream/obsws.ts';
import { desiredState, planFor, reconcile, type Desired, type Env, type ObsItem, type Observed } from '../../src/stream/plan.ts';
import { fakeObs } from './fake-obs.ts';

const env = (over: Partial<Layout> = {}, agents = ['mira', 'kit'], windows: Record<string, number> = { owner: 11, mira: 12, kit: 13 }, canvas = { w: 1920, h: 1080 }): Env => {
  const layout = { ...DEFAULT_LAYOUT, ...over };
  return { layout, feeds: feedsOf(layout, agents), canvas, windows, control: 'http://127.0.0.1:4470', titleCrop: 28 / 748 };
};

/** What OBS would hold after our plan was applied: every wanted thing, as wanted. */
function observedFrom(d: Desired, srcH = 1496): Observed {
  const scenes: Observed['scenes'] = {};
  let id = 1;
  for (const s of d.scenes) scenes[s.name] = s.items.map((it, index): ObsItem => ({ id: id++, source: it.source, enabled: it.rect !== null, index, x: it.rect?.x ?? 0, y: it.rect?.y ?? 0, w: it.rect?.w ?? 0, h: it.rect?.h ?? 0, boundsType: 'OBS_BOUNDS_SCALE_INNER', alignment: 5, cropTop: it.crop ? Math.round(srcH * it.crop) : 0, srcH }));
  return { scenes, inputs: Object.fromEntries(d.inputs.map((i) => [i.name, { kind: i.kind, settings: structuredClone(i.settings) }])) };
}
const types = (r: { requestType: string }[]) => r.map((x) => x.requestType);

test('an empty OBS: everything is made hidden first, nothing visible changes in the same pass', () => {
  const p = planFor({ scenes: {}, inputs: {} }, desiredState(env()));
  assert.equal(p.needsRefresh, true);
  assert.deepEqual(p.commit, []);
  assert.equal(types(p.prepare).filter((t) => t === 'CreateScene').length, 6);
  assert.ok(p.prepare.filter((r) => r.requestType !== 'CreateScene').every((r) => r.requestData!.sceneItemEnabled === false));
  const inputs = p.prepare.filter((r) => r.requestType === 'CreateInput').map((r) => r.requestData!.inputName);
  assert.deepEqual(inputs.sort(), ['feed:kit', 'feed:mira', 'feed:owner', 'swarm-board', 'swarm-card-brb', 'swarm-card-start', 'swarm-overlay']);
  // a shared source is created once and then added to the other scenes
  assert.equal(p.prepare.filter((r) => r.requestType === 'CreateInput' && r.requestData!.inputName === 'feed:mira').length, 1);
  assert.equal(p.prepare.filter((r) => r.requestType === 'CreateSceneItem' && r.requestData!.sourceName === 'feed:mira').length, 3);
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
  have.scenes.Overview.find((x) => x.source === 'feed:kit')!.y += 40;
  const p = planFor(have, d);
  assert.deepEqual(types(p.commit), ['SetSceneItemTransform']);
  assert.deepEqual(p.prepare, []);
});

test('a client restarted with a new window: one SetInputSettings with only the window, no recreation', () => {
  const have = observedFrom(desiredState(env()));
  const p = planFor(have, desiredState(env({}, ['mira', 'kit'], { owner: 11, mira: 99, kit: 13 })));
  assert.deepEqual(p.prepare, []);
  assert.deepEqual(p.commit, [{ requestType: 'SetInputSettings', requestData: { inputName: 'feed:mira', inputSettings: { window: 99 }, overlay: true } }]);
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
  assert.deepEqual(types(off.commit), ['SetSceneItemEnabled', 'SetSceneItemEnabled']);
  const gone = planFor(observedFrom(d0), desiredState(env({ agents: { follow: 'play', names: [], hidden: ['kit'] } }, ['mira', 'kit'])));
  assert.equal(types(gone.commit).filter((t) => t === 'RemoveSceneItem').length, 4);
  assert.equal(types(gone.commit).filter((t) => t === 'RemoveInput').length, 1);
  assert.deepEqual(gone.prepare, []);
});

test('only our own sources are removed: the owner\'s own items in the collection stay', () => {
  const d = desiredState(env());
  const have = observedFrom(d);
  have.scenes.Overview.push({ id: 900, source: 'My Mic', enabled: true, index: 9, x: 0, y: 0, w: 0, h: 0, boundsType: '', alignment: 0, cropTop: 0, srcH: 0 });
  have.inputs['My Mic'] = { kind: 'coreaudio_input_capture', settings: {} };
  assert.deepEqual(planFor(have, d).commit, []);
});

test('a scene left out of the layout is removed unless it is on air; the overlay stays on top (order fixed)', () => {
  const d = desiredState(env({ scenes: ['Overview', 'Focus'] }));
  const have = observedFrom(desiredState(env()));
  assert.equal(types(planFor(have, d, 'Grid').commit).filter((t) => t === 'RemoveScene').length, 3);
  assert.equal(planFor(have, d, 'Board').commit.filter((r) => r.requestType === 'RemoveScene').length, 3);
  const noBoard = planFor(have, d, 'Board').commit.filter((r) => r.requestType === 'RemoveScene').map((r) => r.requestData!.sceneName);
  assert.ok(!noBoard.includes('Board'));
  const d2 = desiredState(env());
  const h2 = observedFrom(d2);
  const ov = h2.scenes.Overview;
  [ov[ov.length - 1].index, ov[0].index] = [ov[0].index, ov[ov.length - 1].index];
  assert.ok(types(planFor(h2, d2).commit).every((t) => t === 'SetSceneItemIndex'));
});

test('a browser page tile appears in Overview and Grid next to the games', () => {
  const l = { pages: [{ name: 'dash', label: 'Live', url: 'http://127.0.0.1:3030/d/swarm-live', w: 640, h: 360 }] };
  const d = desiredState(env(l));
  const ov = d.scenes.find((s) => s.name === 'Overview')!.items.filter((i) => i.source === 'feed:dash');
  assert.equal(ov.length, 1);
  assert.ok(ov[0].rect && ov[0].crop === 0);
  assert.equal(d.inputs.find((i) => i.name === 'feed:dash')!.kind, 'browser_source');
});

/** A stateful fake of the scene requests, enough to see the reconcile converge and then stay quiet. */
function sceneModel() {
  const scenes = new Map<string, ObsItem[]>();
  const inputs = new Map<string, { kind: string; settings: any }>();
  let nextId = 1;
  const item = (scene: string, source: string, enabled: boolean) => { const l = scenes.get(scene)!; l.push({ id: nextId++, source, enabled, index: l.length, x: 0, y: 0, w: 1920, h: 1080, boundsType: 'OBS_BOUNDS_NONE', alignment: 0, cropTop: 0, srcH: 1496 }); };
  const find = (d: any) => scenes.get(d.sceneName)!.find((x) => x.id === d.sceneItemId)!;
  const handler = (t: string, d: any): any => {
    switch (t) {
      case 'GetSceneList': return { scenes: [...scenes.keys()].map((sceneName) => ({ sceneName })) };
      case 'GetInputList': return { inputs: [...inputs].map(([inputName, v]) => ({ inputName, inputKind: v.kind })) };
      case 'GetSceneItemList': return { sceneItems: scenes.get(d.sceneName)!.map((x) => ({ sceneItemId: x.id, sourceName: x.source, sceneItemEnabled: x.enabled, sceneItemIndex: x.index, sceneItemTransform: { positionX: x.x, positionY: x.y, boundsWidth: x.w, boundsHeight: x.h, boundsType: x.boundsType, alignment: x.alignment, cropTop: x.cropTop, sourceHeight: x.srcH } })) };
      case 'GetInputSettings': return { inputSettings: inputs.get(d.inputName)!.settings };
      case 'CreateScene': scenes.set(d.sceneName, []); return {};
      case 'CreateInput': inputs.set(d.inputName, { kind: d.inputKind, settings: { ...d.inputSettings } }); item(d.sceneName, d.inputName, d.sceneItemEnabled); return {};
      case 'CreateSceneItem': item(d.sceneName, d.sourceName, d.sceneItemEnabled); return {};
      case 'SetInputSettings': Object.assign(inputs.get(d.inputName)!.settings, d.inputSettings); return {};
      case 'SetSceneItemEnabled': find(d).enabled = d.sceneItemEnabled; return {};
      case 'SetSceneItemTransform': { const x = find(d), r = d.sceneItemTransform; Object.assign(x, { x: r.positionX, y: r.positionY, w: r.boundsWidth, h: r.boundsHeight, boundsType: r.boundsType, alignment: r.alignment, cropTop: r.cropTop }); return {}; }
      case 'RemoveSceneItem': { const l = scenes.get(d.sceneName)!; l.splice(l.indexOf(find(d)), 1); l.forEach((x, i) => (x.index = i)); return {}; }
      case 'RemoveInput': inputs.delete(d.inputName); for (const l of scenes.values()) { for (let i = l.length - 1; i >= 0; i--) if (l[i].source === d.inputName) l.splice(i, 1); l.forEach((x, i) => (x.index = i)); } return {}; 
      case 'RemoveScene': scenes.delete(d.sceneName); return {};
      case 'SetSceneItemIndex': { const l = scenes.get(d.sceneName)!; const x = find(d); l.splice(l.indexOf(x), 1); l.splice(d.sceneItemIndex, 0, x); l.forEach((y, i) => (y.index = i)); return {}; }
      default: throw { code: 204, comment: 'unknown request ' + t };
    }
  };
  return { handler, scenes, inputs };
}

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
    assert.ok(m.inputs.has('feed:juno'));
    const ov = m.scenes.get('Overview')!;
    assert.equal(ov[ov.length - 1].source, 'swarm-overlay', 'overlay stays on top');
    assert.equal(ov.find((x) => x.source === 'feed:juno')!.enabled, true);
    assert.equal(ov.find((x) => x.source === 'feed:mira')!.cropTop, 56);
    // and leaves: removed everywhere
    await reconcile(c, desiredState(env()));
    assert.ok(!m.inputs.has('feed:juno'));
    assert.ok([...m.scenes.values()].every((l) => l.every((x) => x.source !== 'feed:juno')));
    c.close();
  } finally { await obs.close(); }
});
