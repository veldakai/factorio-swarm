// Freshness of what a chest, machine or belt piece holds, and an inserter's spoil priority, by the player's gestures: a belt is
// hovered, anything else is opened; the priority is the "Spoiled priority" box of the inserter window and its two radio buttons.
import type { Pos } from '../senses.ts';
import type { Player } from '../player.ts';
import { readSpoilage, readSpoilPriority, type Spoilage, type SpoilPriority } from '../spoilage.ts';
import { readTree, windows, descendants, centre, lastTreeError, type Tree, type Rect } from '../layout.ts';
import { cleanup } from '../cancel.ts';

export type SpoilHands = Pick<Player, 'openEntity' | 'closeGui' | 'click' | 'until' | 'hover' | 'bridge' | 'window' | 'name'>;
type Target = { name: string; position: Pos };
export type FreshnessResult = ({ ok: true } & Spoilage) | { ok: false; reason: string };
export type PriorityResult = { ok: true; name: string; position: Pos; spoil_priority: SpoilPriority } | { ok: false; reason: string; spoil_priority?: SpoilPriority };

/** Nothing of these opens a window: what they carry shows on hovering. */
export const HOVERED = /(transport-belt|underground-belt|splitter)$/;
const same = (s: Spoilage | null, e: Target): s is Spoilage => !!s && s.name === e.name && Math.abs(s.position.x - e.position.x) < 1.5 && Math.abs(s.position.y - e.position.y) < 1.5;

export async function checkFreshness(h: SpoilHands, e: Target): Promise<FreshnessResult> {
  try {
    const none = await h.closeGui();
    if (!none.ok) return { ok: false, reason: none.reason };
    if (HOVERED.test(e.name)) {
      const r = await h.until(async () => {
        const hv = await h.hover(e.position);
        return hv.ok ? { seen: await readSpoilage(h.bridge, h.name) } : { fail: hv.reason };
      }, (x) => 'fail' in x || same(x.seen, e), 800);
      if ('fail' in r.value) return { ok: false, reason: r.value.fail! };
      return same(r.value.seen, e) ? { ok: true, ...r.value.seen } : { ok: false, reason: 'nothing there' };
    }
    const o = await h.openEntity(e);
    if (!o.ok) return { ok: false, reason: o.reason };
    const seen = await readSpoilage(h.bridge, h.name);
    return seen ? { ok: true, ...seen } : { ok: false, reason: `the ${e.name} window could not be read` };
  } catch (err) {
    return { ok: false, reason: (err as Error).message };
  } finally {
    await cleanup(async () => { await h.closeGui(); }).catch(() => {});
  }
}

/** The box and the radio buttons of the open inserter window, or null. */
export function spoilControls(t: Tree): { tick: Rect; spoiled: Rect; fresh: Rect } | null {
  const win = windows(t).find((w) => w.cls === 'InserterGui');
  if (!win) return null;
  const all = descendants(t, win.i);
  // The box stands in the radio buttons' own row: a wired inserter's circuit panel has radio buttons of its own (measured 2.1.28).
  for (const tick of all.filter((w) => w.cls === 'agui::CheckBox')) {
    const radios = all.filter((w) => w.cls === 'agui::RadioButton' && w.parent === tick.parent);
    if (radios.length === 2) return { tick: tick.rect, spoiled: radios[0].rect, fresh: radios[1].rect };
  }
  return null;
}

export async function setSpoilPriority(h: SpoilHands, e: Target, wish: SpoilPriority): Promise<PriorityResult> {
  let now: SpoilPriority | undefined;
  const fail = (reason: string): PriorityResult => ({ ok: false, reason, ...(now ? { spoil_priority: now } : {}) });
  const read = async () => { const r = await readSpoilPriority(h.bridge, h.name); if (r) now = r.priority; return r?.priority; };
  const click = async (at: Rect, done: (p: SpoilPriority) => boolean): Promise<boolean> => {
    await h.click(centre(at));
    return (await h.until(read, (p) => !!p && done(p), 1500)).held;
  };
  try {
    const none = await h.closeGui();
    if (!none.ok) return fail(none.reason);
    const o = await h.openEntity(e);
    if (!o.ok) return fail(o.reason);
    if (o.opened.type !== 'inserter') return fail(`the ${o.opened.name} is not an inserter`);
    const was = await read();
    if (!was) return fail('the inserter window could not be read');
    const done: PriorityResult = { ok: true, name: o.opened.name, position: o.opened.position, spoil_priority: wish };
    if (was === wish) return done;
    const t = await readTree(h.bridge, h.window.pxPerPt), c = t && spoilControls(t);
    if (!c) return fail(`cannot find the spoil priority in the ${o.opened.name} window (${lastTreeError() || 'its controls look different'}): clicked nothing`);
    if (wish === 'none') return await click(c.tick, (p) => p === 'none') ? done : fail('the spoil priority box could not be unticked');
    if (was === 'none' && !await click(c.tick, (p) => p !== 'none')) return fail('the spoil priority box could not be ticked');
    if (now !== wish && !await click(wish === 'fresh-first' ? c.fresh : c.spoiled, (p) => p === wish)) {
      // A box that was off goes off again.
      if (was === 'none') await click(c.tick, (p) => p === 'none');
      return fail(`the spoil priority did not change to ${wish}`);
    }
    return done;
  } catch (err) {
    return fail((err as Error).message);
  } finally {
    await cleanup(async () => { await h.closeGui(); }).catch(() => {});
  }
}
