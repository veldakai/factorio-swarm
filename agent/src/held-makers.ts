// What holds the own makers of a short item: they are counted by state on the map, and a full output is followed to what takes it (the
// reading of look_by_hand, rig/src/stops.ts). The supply duty and the science line add the words; no model call. Read only.
import { clusters } from '../../rig/src/dry-drills.ts';
import { whyText } from '../../rig/src/inserter-why.ts';
import type { FieldHands } from '../../rig/src/ore-falls.ts';
import { readMakers, type Maker } from '../../rig/src/product-falls.ts';
import { clipBox } from '../../rig/src/shore.ts';
import { readStops, type Stop, type StopAt } from '../../rig/src/stops.ts';

/** What the words about one item, or all of one message, may add to a line. */
export const HELD_MAX = 300;
/** Makers of one look stand no farther apart than this; so many groups are looked at; half of what one look at the map shows. */
const GROUP = 40, GROUPS = 3, HALF = 60, CAUSES = 2;
const FULL = new Set(['full_output', 'waiting_for_space_in_destination']);
const WAITS = new Set(['item_ingredient_shortage', 'fluid_ingredient_shortage', 'no_ingredients']);

export type Held = { makers: Maker[]; stops: Stop[] };

/** The own makers of the item in sight, the largest groups first, each looked at on the map. Undefined: none is there. The map is closed again.
 *  stop: asked before each group (busy, a fight, out of time); true ends the look there. */
export async function lookAtHeld(h: FieldHands, item: string, o: { stops?: typeof readStops; stop?: () => Promise<boolean> } = {}): Promise<Held | undefined> {
  const stops = o.stops ?? readStops;
  const all = await readMakers(h, item);
  if (!all.length) return undefined;
  const out: Held = { makers: [], stops: [] };
  try {
    for (const g of clusters(all, (a, b) => Math.hypot(a.x - b.x, a.y - b.y) <= GROUP).sort((a, b) => b.length - a.length).slice(0, GROUPS)) {
      if (await o.stop?.()) break;
      const xs = g.map((m) => m.x), ys = g.map((m) => m.y), x = (Math.min(...xs) + Math.max(...xs)) / 2, y = (Math.min(...ys) + Math.max(...ys)) / 2;
      const box = { left_top: { x: Math.max(Math.min(...xs) - 5, x - HALF), y: Math.max(Math.min(...ys) - 5, y - HALF) }, right_bottom: { x: Math.min(Math.max(...xs) + 5, x + HALF), y: Math.min(Math.max(...ys) + 5, y + HALF) } };
      const m = await h.looks.map(box, { refresh: true, keepOpen: true }), shown = m.ok ? clipBox(box, m.value.rect) : null;
      if (!shown) continue;
      const read = (await readMakers(h, item, shown)).filter((o) => g.some((q) => q.x === o.x && q.y === o.y));
      out.makers.push(...read);
      if (read.some((o) => FULL.has(o.status ?? ''))) out.stops.push(...(await stops(h.bridge, h.name, shown, item)).stops.filter((s) => s.full && s.item === item));
    }
  } finally {
    await h.closeMap();
  }
  return out.makers.length ? out : undefined;
}

const at = (p: { x: number; y: number }) => `${p.x},${p.y}`;

/** What takes the output, and what would free it. */
function takes(t: StopAt, item: string): string {
  if (t.k === 'off') return `belt at ${at(t)} is full: it ends there, no inserter takes ${item} from it`;
  if (t.k === 'inserter') return `belt is full: the ${t.name} at ${at(t)} that takes ${item} from it stands: ${whyText(t.why, t.item ? [t.item] : [])}`;
  if (t.k !== 'chest') return `belt at ${at(t)} is full`;
  const limit = t.bar === undefined ? '' : `, limited to ${t.bar} slot${t.bar === 1 ? '' : 's'}`, raise = 'raise the limit (limit_chest)';
  const into = `${item} goes into ${t.name} ${at(t)}${limit}`;
  if (!t.mode || t.mode === 'requester') return `${into}, no robot takes from it: use a passive-provider-chest${limit ? ` or ${raise}` : ''}`;
  if (!t.robots) return `${into}, no robots reach it: cover it with a roboport`;
  return `${into}, nobody asks the robots for more: ${limit ? raise : 'add storage'}`;
}

/** At most two causes in at most room characters; '': all makers work, or nothing fits. */
export function heldText(item: string, r: Held | undefined, room = HELD_MAX): string {
  if (!r) return '';
  const of = r.makers.length, full = r.makers.filter((m) => FULL.has(m.status ?? '')), lacks = new Map<string, number>();
  for (const m of r.makers) if (WAITS.has(m.status ?? '')) for (const i of m.lacks ?? []) lacks.set(i, (lacks.get(i) ?? 0) + 1);
  const waits = [...lacks].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([i, n]) => `${n} of ${of} ${full.length ? '' : 'makers '}wait for ${i}`);
  const stops = [...r.stops].sort((a, b) => b.machines.length - a.machines.length);
  const causes = full.length ? [...(stops.length ? stops.map((s) => takes(s.at, item)) : [`${item} is not taken from them`]), ...waits] : waits;
  if (!causes.length) return '';
  const head = full.length ? `${full.length} of ${of} makers stand FULL: ` : '';
  let text = head + causes[0];
  if (text.length > room) text = full.length ? `${head}${item} is not taken from them` : text;
  if (text.length > room) return '';
  for (const c of causes.slice(1, CAUSES)) if (text.length + c.length + 2 <= room) text += `; ${c}`;
  return text;
}
