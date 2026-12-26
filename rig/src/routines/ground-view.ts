// The remote view on the own ground: what a player sets from the map (requests, filters, a recipe, a chest's limit), a tool sets from
// where the character stands. The gesture stays the one of a window opened beside the thing; only how the window opens and closes is
// another: the map is opened, panned and zoomed in on the thing, the thing hovered, checked and clicked. Watching the character
// meanwhile and leaving the view however a call ends is platform-view.ts. Nothing moves between the bag and the thing this way.
import { platformView, Refused, type ViewHands, type ViewResult } from './platform-view.ts';
import { readStrikeDim } from '../in-sight.ts';
import { Cancelled, type StopReason } from '../cancel.ts';
import type { Looks } from '../looks.ts';
import type { Opened } from '../machines.ts';
import type { Player } from '../player.ts';
import type { Pos } from '../senses.ts';

/** What a hand says of a thing that is too far: not on screen, or beyond reach. */
export const TOO_FAR = ['off screen', 'out of reach'];
/** How long one try from the map may last. */
export const GROUND_SECONDS = 40;
/** After so many tries from the map that failed the character walks. */
const TRIES = 2;
/** How near the character an attack must be to end the call, in tiles: as for robot_build. */
const BODY_TILES = 25;
/** What the map shows round the thing, to each side (tiles): near enough to hover a single tile, wide enough for a silo. */
const ROUND = { x: 12, y: 8 };
/** Where on the thing the mouse goes, one after the other. The first move after the map opened can be lost, so the middle comes twice. */
const POINTS: [number, number][] = [[0, 0], [0.05, 0.05], [0.2, 0.2], [-0.2, -0.2]];

export type Spot = { name: string; position: Pos };
export type GroundHands = ViewHands & Pick<Player, 'openEntity' | 'opened' | 'closeGui' | 'clearCursor' | 'until'>;
export type MapLook = Pick<Looks, 'map'>;
type Answer = { ok: boolean; reason?: string; next?: string };
/** from_map: done from the map, the character stayed where it was. not_from_map: why it could not be, so somebody has to walk. */
export type FromMap = { from_map?: true; not_from_map?: string; interrupted?: StopReason };

/** The same hands with some of them replaced. */
export const withHands = <H extends object>(h: H, over: Partial<Record<keyof H, unknown>>): H => new Proxy(h, {
  get(target, k) {
    if (k in over) return over[k as keyof H];
    const v = Reflect.get(target, k, target);
    return typeof v === 'function' ? v.bind(target) : v;
  },
});
const same = (a: { name: string; position: Pos } | null, e: Spot): boolean => !!a && a.name === e.name && Math.hypot(a.position.x - e.position.x, a.position.y - e.position.y) < 0.2;

/**
 * Runs a gesture on the window of an own thing: with the character's hands when it is in reach, else from the map. It is to open the
 * window by h.openEntity and close it by h.closeGui. When the place is not in sight, or the map did not work twice, the answer is the
 * one of the hands ("out of reach") with not_from_map, and the caller may walk. An attack or a stop ends the call without a walk.
 */
export async function fromHere<H extends GroundHands, R extends Answer>(h: H, looks: MapLook | undefined, e: Spot, gesture: (h: H) => Promise<R>): Promise<R & FromMap> {
  const near = await gesture(h);
  if (near.ok || !looks || !TOO_FAR.some((w) => near.reason?.includes(w))) return near;
  let why = '';
  for (let i = 0; i < TRIES; i++) {
    const r = await onMap(h, looks, e, gesture);
    if ('answer' in r) return r.answer;
    why = r.why;
    if (r.unseen) break;
  }
  return { ...near, not_from_map: why };
}

/** One try: the gesture's answer, or why its window did not open. */
async function onMap<H extends GroundHands, R extends Answer>(h: H, looks: MapLook, e: Spot, gesture: (h: H) => Promise<R>): Promise<{ answer: R & FromMap } | { why: string; unseen?: boolean }> {
  const res: ViewResult = { ok: false }, view = platformView(h, res, { alertTiles: BODY_TILES });
  let got: R | undefined, failed = '', unseen = false;

  // Called by a gesture that puts things back after a stop, too: only waits that go on in a cleanup.
  const openEntity = async (t: Spot) => {
    const bad = (reason: string) => { failed = reason; return { ok: false as const, reason }; };
    const open = await h.opened();
    if (same(open, t)) return { ok: true as const, opened: open! };
    if (!await view.shut()) return bad('a window on the map did not close');
    let there: string | null = null;
    for (const [dx, dy] of POINTS) {
      let at: Pos;
      try { at = await view.pointOf({ x: t.position.x + dx, y: t.position.y + dy }); } catch (err) {
        if (err instanceof Refused) return bad(`the map does not show ${t.name}`);
        throw err;
      }
      await h.moveMouse(at);
      const s = (await h.until(view.screen, (x) => !!x.at && same({ name: x.selected ?? '', position: x.at }, t), 600, 40)).value;
      there = s.selected;
      if (!s.at || !same({ name: s.selected ?? '', position: s.at }, t)) continue;
      await h.click(at);
      const w: Opened | null = (await h.until(() => h.opened(), (x) => x !== null, 1500)).value;
      if (same(w, t)) { failed = ''; return { ok: true as const, opened: w! }; }
      if (w) await view.shut();
      return bad(w ? `the window of ${w.name} opened instead of ${t.name}` : `the window of ${t.name} did not open`);
    }
    return bad(there ? `${there} is under the mouse there, not ${t.name}` : `the mouse finds no ${t.name} there`);
  };
  const closeGui = async () => (await view.shut() ? { ok: true as const } : { ok: false as const, reason: 'the window did not close' });

  const work = async () => {
    await view.guard();
    // From the character's own screen, so that the map opens on its planet; what is in the hand would be drawn as a ghost by the click.
    for (const step of [() => h.closeGui(), () => h.closeMap(), () => h.clearCursor()]) { const s = await step(); if (!s.ok) view.refuse(s.reason); }
    if ((await h.view()).aboard) view.refuse('the character is aboard a platform');
    const { x, y } = e.position;
    const m = await looks.map({ left_top: { x: x - ROUND.x, y: y - ROUND.y }, right_bottom: { x: x + ROUND.x, y: y + ROUND.y } }, { refresh: true, keepOpen: true });
    if (!m.ok) view.refuse(`the map did not show the place (${m.reason})`);
    if ((await readStrikeDim(h, [{ x: Math.floor(x / 32), y: Math.floor(y / 32) }])).length) { unseen = true; view.refuse('no radar, roboport or teammate sees the place now'); }
    if ((await h.view()).render_mode !== 'chart_zoomed_in') view.refuse('the map could not be zoomed in');
    await view.emptyHand();
    got = await gesture(withHands(h, { openEntity, closeGui } as Partial<Record<keyof H, unknown>>));
  };
  // A read that fails is a try that failed; its words are kept as they are.
  await view.run(() => work().catch((err: unknown) => { if (err instanceof Refused || err instanceof Cancelled) throw err; failed = (err as Error).message; }), GROUND_SECONDS);

  const next = res.next ? { next: res.next } : {}; // the view did not close: said, and nobody walks
  if (res.interrupted) {
    const { reason, interrupted } = res;
    // What was set before the stop stands.
    return { answer: got?.ok ? { ...got, from_map: true, ...(interrupted === 'alarm' ? { next: reason } : {}), ...next } : { ...got, ok: false, reason, interrupted, ...next } as R & FromMap };
  }
  if (got && (got.ok || !failed)) return { answer: { ...got, from_map: true, ...next } };
  const why = failed || res.reason || 'the map did not work';
  return res.next ? { answer: { ...got, ok: false, reason: why, ...next } as R & FromMap } : { why, ...(unseen ? { unseen } : {}) };
}
