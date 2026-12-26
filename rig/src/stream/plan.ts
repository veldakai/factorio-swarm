// What OBS should hold (desired), what it holds (observed), and the smallest list of requests that turns one into the other.
// Pure, except observe() and reconcile() which talk to OBS. Nothing is recreated when it is unchanged; a feed whose window
// changed gets one SetInputSettings. Things that are made are made hidden first (prepare); every visible change then goes out
// in one batch (commit), so a viewer never sees a half-built layout.
import type { ObsWs, BatchRequest } from './obsws.ts';
import { CODE } from './code.ts';
import { GRAFANA } from './grafana.ts';
import { CARD_NOTES } from './overlay.ts';
import { DESK_SCENES, frameOf, framesOf, isDesk, pageOf, pagesFor, SCENE_OVERLAYS, tilesFor, type Canvas, type Feed, type Layout, type Rect } from './layout.ts';

/** The overlay page of one scene. It always draws that scene, so the picture and its overlay change in the same cut. It is seen in its own scene only; in our other
 *  scenes it is an item too, parked just outside the canvas: OBS stops painting a page that is in no scene on air and shows its last painting, or nothing, in the first frames after the cut. */
export const overlayInput = (scene: string): string => 'swarm-overlay-' + scene;
/** The one overlay all scenes shared before. */
export const OLD_OVERLAY = 'swarm-overlay';
/** The page of the Board scene. Like an overlay page it is an item in all our scenes, outside the canvas in the others: in its own scene only, OBS never painted it
 *  before the cut (measured: such a page is loaded, but stays hidden, gets no animation frame and its picture is empty). */
export const BOARD = 'swarm-board';
export const CARD_START = 'swarm-card-start';
export const CARD_BRB = 'swarm-card-brb';
/** Lies under the VS Code capture in the Code scene: what a viewer sees the moment that capture is hidden. */
export const CARD_CODE = 'swarm-card-code';
/** The same in the Grafana scene. Its page holds one frame per text (CARD_NOTES) and OBS shows one, so another text is another crop, in the batch that shows or hides the window.
 *  It is the whole picture while the window opens, so it is an item in all our scenes, outside the canvas in the others: painted before the cut, like the board. */
export const CARD_GRAFANA = 'swarm-card-grafana';
const DESK_CARDS: Record<string, string> = { [CODE]: CARD_CODE, [GRAFANA]: CARD_GRAFANA };
/** The input of a feed. A game capture is bound to one window for life and its name carries that window (and a generation when it had
 *  to be replaced): a new window gets a new input and the old one is removed. Measured 2026-12-20 against OBS 32.1.2: a fresh input on
 *  a window shows moving frames within a second, while pointing an existing input at another window left it black or frozen, and
 *  recreating an input under the same name left a dead source that could not be removed. */
export const feedInput = (name: string, win = 0, gen = 0): string => 'feed:' + name + (win ? '@' + win + (gen ? '.' + gen : '') : '');
/** A screen capture that shows nothing and is never drawn: the engine asks it which windows OBS can capture. */
export const WINDOWS = 'swarm-windows';
/** Only sources with these prefixes are ever removed: anything else in the collection is the owner's. */
export const isOwned = (name: string): boolean => name.startsWith('feed:') || name.startsWith('swarm-');
const OUR_SCENES = [...Object.keys(SCENE_OVERLAYS), 'Starting soon', 'Be right back'];

export type DesiredItem = { source: string; rect: Rect | null; /** an audio-only source: only kept enabled, never placed */ audio?: boolean; /** share of the source's height to cut from the top (the macOS title bar) */ crop?: number; /** pixels of the source to cut at the top and at the bottom */ cut?: { top: number; bottom: number }; /** the input is muted before the item is ever enabled */ mute?: boolean };
export type DesiredInput = { name: string; kind: string; settings: Record<string, unknown> };
export type Desired = { scenes: { name: string; items: DesiredItem[] }[]; inputs: DesiredInput[]; /** sources of ours that are not wanted any more but stay as they are for now */ hold?: string[] };

export type ObsItem = { id: number; source: string; enabled: boolean; index: number; x: number; y: number; w: number; h: number; boundsType: string; alignment: number; cropTop: number; cropBottom: number; srcH: number };
export type Observed = { scenes: Record<string, ObsItem[]>; inputs: Record<string, { kind: string; settings: Record<string, unknown> }> };
export type Plan = { prepare: BatchRequest[]; commit: BatchRequest[]; needsRefresh: boolean };

export type Env = {
  layout: Layout; feeds: Feed[]; canvas: Canvas; /** capture window id per feed name; 0 or missing: no window. Code, Grafana: the desktop window of that scene, given only while it may be seen */ windows: Record<string, number>;
  /** audio inputs that exist (the microphone copied by swarm stream audio): shared by every scene */ audio?: string[]; /** the control server's address, for the pages OBS shows */ control: string; /** changes when the control server restarts: added to the overlay addresses */ rev?: string; /** the overlay pages of the scenes have not all loaded yet: the old shared one stays under them, if OBS has it */ holdOld?: boolean; /** title bar share of a window capture */ titleCrop: number; /** how many times a feed's capture of its current window was replaced */ gens?: Record<string, number>; /** which text the card of the Grafana scene shows (CARD_NOTES) */ note?: number;
};

export function desiredState(e: Env): Desired {
  const { layout, feeds, canvas: c } = e;
  const full: Rect = { x: 0, y: 0, w: c.w, h: c.h };
  const page = (name: string, url: string, w = c.w, h = c.h): DesiredInput => ({ name, kind: 'browser_source', settings: { url, width: w, height: h } });
  // A game feed without a window has no input and no scene item: the overlay draws its placeholder card.
  const bound = (f: Feed): boolean => f.kind === 'browser' || !!e.windows[f.name];
  const src = (f: Feed): string => (f.kind === 'browser' ? feedInput(f.name) : feedInput(f.name, e.windows[f.name], e.gens?.[f.name] ?? 0));
  const byName = (n: string): Feed => feeds.find((f) => f.name === n)!;
  const inputs: DesiredInput[] = [
    ...feeds.filter(bound).map((f) => (f.kind === 'browser' ? page(src(f), f.url ?? '', f.w ?? 640, f.h ?? 360) : { name: src(f), kind: 'screen_capture', settings: { type: 1, window: e.windows[f.name], show_cursor: false, show_hidden_windows: true } })),
    { name: WINDOWS, kind: 'screen_capture', settings: { type: 1, window: 0, show_cursor: false, show_hidden_windows: true } }, // hidden windows shown: a window on another Space is not an on-screen window and is lost without it
    ...pagesFor(layout.scenes).map((n) => page(overlayInput(n), `${e.control}/overlay?scene=${encodeURIComponent(n)}${e.rev ? '&v=' + e.rev : ''}`, c.w, c.h * framesOf(n))), page(BOARD, layout.board.url || `${e.control}/board${e.rev ? '?v=' + e.rev : ''}`), page(CARD_START, e.control + '/card/starting'), page(CARD_BRB, e.control + '/card/brb'), page(CARD_CODE, e.control + '/card/code'), page(CARD_GRAFANA, e.control + '/card/grafana', c.w, c.h * CARD_NOTES.length),
  ];
  const has = (n: string) => layout.scenes.includes(n);
  const deskSrc = (n: string): string => (has(n) && e.windows[n] ? feedInput(n, e.windows[n], e.gens?.[n] ?? 0) : '');
  for (const n of Object.keys(DESK_SCENES)) if (deskSrc(n)) inputs.push({ name: deskSrc(n), kind: 'screen_capture', settings: { type: 1, window: e.windows[n], show_cursor: true, show_hidden_windows: true } });
  const audio = (e.audio ?? []).map((source) => ({ source, rect: full, audio: true as const }));
  // The owner's game sound comes with its window capture (the macOS Screen Capture source carries the sound of that window's application).
  // A source is heard only while it is enabled in the scene on air, so where his tile is hidden it is parked just outside the canvas, still enabled.
  // The cards leave it out: silent there.
  const parked: Rect = { x: c.w, y: 0, w: 16, h: 9 };
  const paged = pagesFor(layout.scenes);
  const frameAt = (i: number, n: number): { cut?: DesiredItem['cut'] } => (n > 1 ? { cut: { top: i * c.h, bottom: (n - 1 - i) * c.h } } : {});
  const frame = (scene: string) => frameAt(frameOf(scene, feeds, layout.focus), framesOf(scene)); // the part of the page that belongs to the scene, or to the game in focus
  const overlays = (scene: string): DesiredItem[] => [...(has('Board') && scene !== 'Board' ? [{ source: BOARD, rect: parked }] : []), ...(has(GRAFANA) && scene !== GRAFANA ? [{ source: CARD_GRAFANA, rect: parked }] : []), ...paged.filter((n) => n !== pageOf(scene)).map((n) => ({ source: overlayInput(n), rect: parked })), ...(paged.includes(pageOf(scene)) ? [{ source: overlayInput(pageOf(scene)), rect: full, ...frame(scene) }] : [])];
  const heard = (rect: Rect | null, kind: string | undefined) => (rect === null && kind === 'owner' ? parked : rect);
  const scenes = layout.scenes.map((name) => {
    if (name === 'Starting soon') return { name, items: [{ source: CARD_START, rect: full }, ...overlays(name), ...audio] };
    if (name === 'Be right back') return { name, items: [{ source: CARD_BRB, rect: full }, ...overlays(name), ...audio] };
    const tiles = tilesFor(name, feeds, c, { focus: layout.focus, strip: layout.strip }).filter((t) => !isDesk(t.feed));
    const bottom: DesiredItem[] = name === 'Board' ? [{ source: BOARD, rect: full }] : isDesk(name) ? [{ source: DESK_CARDS[name], rect: full, ...(name === GRAFANA ? frameAt(e.note ?? 0, CARD_NOTES.length) : {}) }, ...(deskSrc(name) ? [{ source: deskSrc(name), rect: full, mute: true }] : [])] : [];
    // Layer order, bottom to top: the board page, then the feeds from the largest rectangle to the smallest (the focused or main feed under
    // the strip tiles; hidden feeds lowest), then the overlay, then audio. OBS draws item index 0 at the bottom. A stable sort keeps feed order among equals.
    const area = (r: Rect | null) => (r ? r.w * r.h : 0);
    const layered = tiles.map((t) => ({ ...t, rect: heard(t.rect, feeds.find((f) => f.name === t.feed)?.kind) }));
    if (!isDesk(name)) layered.sort((a, b) => area(b.rect) - area(a.rect)); // in Code and Grafana the window lies below them all already
    return { name, items: [...bottom, ...layered.filter((t) => bound(byName(t.feed))).map((t) => ({ source: src(byName(t.feed)), rect: t.rect, crop: byName(t.feed).kind === 'browser' ? 0 : e.titleCrop })), { source: WINDOWS, rect: null }, ...overlays(name), ...audio] };
  });
  const kept = (e.audio ?? []).map((name) => ({ name, kind: '', settings: {}, keep: true }));
  return { scenes, inputs: [...kept, ...inputs.filter((i) => (i.name !== BOARD || has('Board')) && (i.name !== CARD_START || has('Starting soon')) && (i.name !== CARD_BRB || has('Be right back')) && (i.name !== CARD_CODE || has(CODE)) && (i.name !== CARD_GRAFANA || has(GRAFANA)))], ...(e.holdOld ? { hold: [OLD_OVERLAY] } : {}) };
}

const transformFor = (r: Rect, cropTop: number, cropBottom = 0) => ({ positionX: r.x, positionY: r.y, rotation: 0, scaleX: 1, scaleY: 1, alignment: 5, boundsType: 'OBS_BOUNDS_SCALE_INNER', boundsAlignment: 0, boundsWidth: r.w, boundsHeight: r.h, cropTop, cropBottom, cropLeft: 0, cropRight: 0 });
const near = (a: number, b: number) => Math.abs(a - b) <= 0.5;
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** The requests that make OBS hold `want`. current: the scene on air (never removed). */
export function planFor(have: Observed, want: Desired, current = ''): Plan {
  const prepare: BatchRequest[] = [];
  const commit: BatchRequest[] = [];
  const req = (requestType: string, requestData: Record<string, unknown>): BatchRequest => ({ requestType, requestData });
  const madeIn = new Set<string>(); // scene|source made by CreateInput
  const held = new Set(want.hold ?? []);
  for (const s of want.scenes) if (!have.scenes[s.name]) prepare.push(req('CreateScene', { sceneName: s.name }));
  for (const i of want.inputs) {
    if (have.inputs[i.name] || !i.kind) continue;
    const home = want.scenes.find((s) => s.items.some((x) => x.source === i.name));
    if (!home) continue;
    prepare.push(req('CreateInput', { sceneName: home.name, inputName: i.name, inputKind: i.kind, inputSettings: i.settings, sceneItemEnabled: false }));
    if (i.kind === 'screen_capture') prepare.push(req('SetInputAudioMonitorType', { inputName: i.name, monitorType: 'OBS_MONITORING_TYPE_NONE' })); // no monitoring: the owner hears his game once, not also through OBS
    if (home.items.some((x) => x.source === i.name && x.mute)) prepare.push(req('SetInputMute', { inputName: i.name, inputMuted: true }));
    madeIn.add(home.name + '|' + i.name);
  }
  for (const s of want.scenes) for (const it of s.items) {
    if (have.scenes[s.name]?.some((x) => x.source === it.source) || madeIn.has(s.name + '|' + it.source)) continue;
    prepare.push(req('CreateSceneItem', { sceneName: s.name, sourceName: it.source, sceneItemEnabled: false }));
  }
  if (prepare.length) return { prepare, commit: [], needsRefresh: true };

  // An old VS Code or Grafana window goes before anything else: a later request loads the page that covers it again (its address changes with every server).
  const wantInputs = new Set(want.inputs.map((i) => i.name));
  const oldDesk = (name: string) => Object.keys(DESK_SCENES).some((n) => name.startsWith(feedInput(n) + '@')) && !wantInputs.has(name) && !held.has(name);
  for (const s of want.scenes) for (const h of have.scenes[s.name] ?? []) if (oldDesk(h.source)) commit.push(req('RemoveSceneItem', { sceneName: s.name, sceneItemId: h.id }));
  for (const name of Object.keys(have.inputs)) if (oldDesk(name)) commit.push(req('RemoveInput', { inputName: name }));
  for (const i of want.inputs) {
    const h = have.inputs[i.name];
    if (!h || !i.kind) continue;
    if (h.kind !== i.kind) { commit.push(req('RemoveInput', { inputName: i.name })); continue; }
    const diff = Object.fromEntries(Object.entries(i.settings).filter(([k, v]) => !same(h.settings[k], v)));
    if (Object.keys(diff).length) commit.push(req('SetInputSettings', { inputName: i.name, inputSettings: diff, overlay: true }));
  }
  for (const s of want.scenes) {
    const items = have.scenes[s.name] ?? [];
    for (const it of s.items) {
      const h = items.find((x) => x.source === it.source);
      if (!h) continue;
      const on = it.rect !== null;
      if (it.rect && !it.audio) { // placed before it is shown: enabled first, it could be drawn for a frame where it was made
        const crop = it.cut?.top ?? (it.crop && h.srcH > 0 ? Math.round(h.srcH * it.crop) : 0), cropBottom = it.cut?.bottom ?? 0;
        if (!(near(h.x, it.rect.x) && near(h.y, it.rect.y) && near(h.w, it.rect.w) && near(h.h, it.rect.h) && h.boundsType === 'OBS_BOUNDS_SCALE_INNER' && h.alignment === 5 && h.cropTop === crop && h.cropBottom === cropBottom))
          commit.push(req('SetSceneItemTransform', { sceneName: s.name, sceneItemId: h.id, sceneItemTransform: transformFor(it.rect, crop, cropBottom) }));
      }
      if (on && !h.enabled && it.mute) commit.push(req('SetInputMute', { inputName: it.source, inputMuted: true })); // again at every showing: a window capture carries its application's sound
      if (h.enabled !== on) commit.push(req('SetSceneItemEnabled', { sceneName: s.name, sceneItemId: h.id, sceneItemEnabled: on }));
    }
    for (const h of items) if (isOwned(h.source) && !oldDesk(h.source) && !held.has(h.source) && !s.items.some((x) => x.source === h.source)) commit.push(req('RemoveSceneItem', { sceneName: s.name, sceneItemId: h.id }));
    // order: our items bottom to top as wanted
    const ours = s.items.map((it) => items.find((x) => x.source === it.source)).filter((x): x is ObsItem => !!x);
    const slots = ours.map((x) => x.index).sort((a, b) => a - b);
    if (ours.some((x, i) => x.index !== slots[i])) ours.forEach((x, i) => commit.push(req('SetSceneItemIndex', { sceneName: s.name, sceneItemId: x.id, sceneItemIndex: slots[i] })));
  }
  for (const name of Object.keys(have.inputs)) if (isOwned(name) && !oldDesk(name) && !wantInputs.has(name) && !held.has(name)) commit.push(req('RemoveInput', { inputName: name }));
  const wantScenes = new Set(want.scenes.map((s) => s.name));
  for (const name of Object.keys(have.scenes)) if (!wantScenes.has(name) && OUR_SCENES.includes(name) && name !== current) commit.push(req('RemoveScene', { sceneName: name }));
  return { prepare, commit, needsRefresh: false };
}

/** Reads scenes, their items and the settings of our inputs: two round trips. */
export async function observe(c: ObsWs): Promise<Observed> {
  const [sl, il] = await Promise.all([c.request('GetSceneList'), c.request('GetInputList')]);
  const sceneNames: string[] = (sl.scenes as { sceneName: string }[]).map((s) => s.sceneName);
  const ours = (il.inputs as { inputName: string; inputKind: string }[]).filter((i) => isOwned(i.inputName));
  const results = await c.batch([...sceneNames.map((sceneName) => ({ requestType: 'GetSceneItemList', requestData: { sceneName } })), ...ours.map((i) => ({ requestType: 'GetInputSettings', requestData: { inputName: i.inputName } }))]);
  const bad = results.find((r) => !r.ok && !(r.requestType === 'GetInputSettings' && r.code === 600)); // an input that vanished since the list is just gone
  if (bad) throw new Error(`OBS: ${bad.requestType} failed: ${bad.comment ?? bad.code}`);
  const scenes: Observed['scenes'] = {};
  sceneNames.forEach((n, i) => {
    scenes[n] = ((results[i].data?.sceneItems ?? []) as any[]).map((x) => {
      const t = x.sceneItemTransform ?? {};
      return { id: x.sceneItemId, source: x.sourceName, enabled: !!x.sceneItemEnabled, index: x.sceneItemIndex, x: t.positionX ?? 0, y: t.positionY ?? 0, w: t.boundsWidth ?? 0, h: t.boundsHeight ?? 0, boundsType: t.boundsType ?? '', alignment: t.alignment ?? 0, cropTop: t.cropTop ?? 0, cropBottom: t.cropBottom ?? 0, srcH: t.sourceHeight ?? 0 };
    });
  });
  const inputs: Observed['inputs'] = {};
  ours.forEach((i, k) => { if (!results[sceneNames.length + k].ok) return; inputs[i.inputName] = { kind: i.inputKind, settings: results[sceneNames.length + k].data?.inputSettings ?? {} }; });
  return { scenes, inputs };
}

export type ReconcileResult = { passes: number; requests: number };

/** Brings OBS to `want`: observe, make what is missing (hidden), observe again, then one batch of every visible change. Up to three rounds. */
export async function reconcile(c: ObsWs, wanted: Desired | ((have: Observed) => Desired), current = ''): Promise<ReconcileResult> {
  let requests = 0;
  const refused = new Set<string>(); // shared audio sources OBS would not add to a scene (scene and source): left out there, so one of them cannot stop the video feeds
  const without = (d: Desired): Desired => (refused.size ? { ...d, scenes: d.scenes.map((s) => ({ ...s, items: s.items.filter((i) => !refused.has(s.name + '\n' + i.source)) })) } : d);
  for (let pass = 1; pass <= 3; pass++) {
    const have = await observe(c);
    const p = planFor(have, without(typeof wanted === 'function' ? wanted(have) : wanted), current);
    if (!p.prepare.length && !p.commit.length) return { passes: pass - 1, requests };
    for (const part of [p.prepare, p.commit]) {
      if (!part.length) continue;
      const res = await c.batch(part, { executionType: 'realtime' });
      requests += part.length;
      let bad: { requestType: string; comment?: string; code?: number } | undefined;
      res.forEach((r, i) => {
        if (r.ok) return;
        if (r.code === 600 && /^Remove/.test(r.requestType)) return; // removing what is already gone is done
        const q = part[i];
        if (q?.requestType === 'CreateSceneItem' && /^swarm-mic$/.test(String(q.requestData?.sourceName))) refused.add(String(q.requestData!.sceneName) + '\n' + String(q.requestData!.sourceName));
        else bad ??= r;
      });
      if (bad) throw new Error(`OBS refused ${bad.requestType}: ${bad.comment ?? bad.code}`);
    }
  }
  throw new Error('OBS did not settle on the layout after three rounds');
}
