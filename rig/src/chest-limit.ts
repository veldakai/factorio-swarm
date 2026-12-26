// Limits the slots of a chest the way a human does: the red X in the chest window, by mouse. Measured on 2.1.25: with a
// limit set a click on the X takes it away; without one the click arms it, and the next click on a slot blocks that slot
// and every one after it. The limit is read back after every click that should change it.
import { readTree, descendants, centre, lastTreeError, type Widget } from './layout.ts';
import type { Player } from './player.ts';
import type { Pos } from './senses.ts';
import { Cancelled, cleanup, inCleanup, } from './cancel.ts';

export type LimitHands = Pick<Player, 'openEntity' | 'opened' | 'closeGui' | 'click' | 'until' | 'self' | 'bridge' | 'window'>;
export type LimitResult =
  | { ok: true; name: string; position: Pos; open_slots: number; size: number; limited: boolean; contents: { name: string; count: number }[] }
  | { ok: false; reason: string; open_slots?: number };

/** What the undo of a stopped call may take: from the map it opens the window anew, which does not fit in SETTLE_MS (limit_chest declares a
 *  longer settle, ground-view.ts). Beside the chest it needs about half a second. */
const UNDO_MS = 4000;
const CLOSE_MS = 300;
/** The undo after any other error. */
const ERROR_UNDO_MS = 10_000;

/** slots: how many stay open (0 to the chest's size), or 'none' to take the limit away. Leaves no window open and, when it fails or is stopped half way, the limit as it was. */
export async function limitChest(h: LimitHands, e: { name: string; position: Pos }, slots: number | 'none'): Promise<LimitResult> {
  let open: number | undefined; // the open slots as last read
  let undo: ((reason: string) => Promise<LimitResult>) | undefined; // set before the first click
  let stopped = false;
  let lost = () => ''; // after the first click: which limit stood before, and which was read last
  try {
    // A window closed and opened again cannot have the X armed by an earlier call.
    const shut = await h.closeGui();
    if (!shut.ok) return { ok: false, reason: shut.reason };
    const o = await h.openEntity(e);
    if (!o.ok) return { ok: false, reason: o.reason };
    const inv = o.opened.inventories.contents;
    if (!inv) return { ok: false, reason: `${o.opened.name} is not a chest: nothing to limit` };
    const size = inv.size;
    const want = slots === 'none' ? size : slots;
    if (!Number.isInteger(want) || want < 0 || want > size) return { ok: false, reason: `slots must be a whole number from 0 to ${size} for a ${o.opened.name}, or "none"` };
    open = o.opened.limit ?? size;
    let last = open, now = o.opened;
    if (open !== want) {
      const tree = await readTree(h.bridge, h.window.pxPerPt);
      if (!tree) return { ok: false, reason: `cannot read the chest window (${lastTreeError() || 'no gui op'}): clicked nothing`, open_slots: open };
      const bar = tree.widgets.find((w) => w.cls === 'InventoryWithBarGui');
      const inside = bar ? descendants(tree, bar.i) : [];
      const cross = inside.find((w) => w.cls === 'IconButton');
      const cells = inside.filter((w) => w.cls === 'InventoryGuiSlot');
      if (!cross || cells.length !== size) return { ok: false, reason: `no red X found in the ${o.opened.name} window: clicked nothing`, open_slots: open };
      /** Clicks, then waits for the window to show this many open slots. */
      const click = async (w: Widget, expect: number): Promise<boolean> => {
        await h.click(centre(w.rect));
        const r = await h.until(() => h.opened(), (x) => !!x && (x.limit ?? size) === expect, 1500);
        if (r.value) { now = r.value; open = last = r.value.limit ?? size; }
        return r.held;
      };
      /** From the limit that stands to another; why it did not come out. */
      const change = async (to: number): Promise<string | undefined> => {
        if (open === to) return undefined;
        if (open! < size && !await click(cross, size)) return 'the red X did not take the old limit away';
        if (to === size) return undefined;
        await h.click(centre(cross.rect)); // arms it: nothing to read back until a slot is clicked
        if (await click(cells[to], to)) return undefined;
        // Not armed, the click picked the stack up: the same slot takes it back.
        if ((await h.self()).cursor) await h.click(centre(cells[to].rect));
        return 'the limit did not come out as asked';
      };
      const was = open, words = (n: number) => (n < size ? `${n} open slots` : 'no limit');
      lost = () => ` (it was: ${words(was)}${last === was ? '' : `, last read: ${words(last!)}`})`;
      /** Puts the old limit back, on the window opened anew: the X is not armed then, and a click just before a stop may not be read yet. */
      const back = undo = async (reason) => {
        open = undefined; // until it is read again
        const o = (await h.closeGui()).ok ? await h.openEntity(e) : undefined;
        if (!o?.ok) return { ok: false, reason: `${reason}; the limit could not be read or put back after that${lost()}` };
        open = last = o.opened.limit ?? size;
        await change(was).catch(async (err) => {
          if (err instanceof Cancelled && !inCleanup()) throw err; // stopped now, not out of time: the catch below runs this once more
          const x = await h.opened().catch(() => null); if (x) open = last = x.limit ?? size;
        });
        return { ok: false, reason: open === was ? reason : `${reason}; the old limit is not back: it was ${words(was)}, now it is ${words(open)}`, open_slots: open };
      };
      const why = await change(want);
      if (why) return await back(why);
    }
    const totals = new Map<string, number>();
    for (const s of now.inventories.contents.items) totals.set(s.name, (totals.get(s.name) ?? 0) + s.count);
    return { ok: true, name: now.name, position: now.position, open_slots: open, size, limited: open < size, contents: [...totals].map(([name, count]) => ({ name, count })) };
  } catch (err) {
    const reason = (err as Error).message, f = undo;
    stopped = err instanceof Cancelled;
    if (!f) return { ok: false, reason, ...(open === undefined ? {} : { open_slots: open }) };
    return await cleanup(() => f(reason), stopped ? UNDO_MS : ERROR_UNDO_MS).catch(() => ({ ok: false, reason: `${reason}; the limit could not be read or put back after that${lost()}` }));
  } finally {
    await cleanup(() => h.closeGui(), stopped ? CLOSE_MS : ERROR_UNDO_MS).catch(() => {});
  }
}
