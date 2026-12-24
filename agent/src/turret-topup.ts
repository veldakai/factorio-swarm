// insert_into on a gun turret that holds a better kind of magazine than the one asked. The hands leave it alone, which is right for a full
// one. One with fewer than NEARLY_EMPTY is filled all the same: a turret takes one kind at a time, so it gets more of its own kind when
// some are carried, else the old ones come out and the plain ones go in. When neither can be done the answer says how many are left.
import type { Hands, ToolResult } from './tools.ts';
import type { Pos } from '../../rig/src/senses.ts';
import { cleanup } from '../../rig/src/cancel.ts';

export const NEARLY_EMPTY = 5;
/** What stays in the own gun. */
const OWN = 10;
const PUT_BACK_MS = 5000;
const LEFT_ALONE = /as good as or better than [a-z-]+: left alone/;
/** No item has this name, so take_from hovers the turret, says what it holds and takes nothing. */
const ONLY_LOOK = '(only a look)';

type Listed = { x: number; y: number; moved: number; holds?: number };

export async function topUp(h: Pick<Hands, 'self' | 'takeFrom' | 'insertInto'>, spots: Pos[], item: string, count: number, r: ToolResult): Promise<ToolResult> {
  if (r.interrupted || !LEFT_ALONE.test([r.reason, r.why].join(' '))) return r;
  const listed: Listed[] = (r.turrets as Listed[] | undefined)?.map((t) => ({ ...t })) ?? spots.map((p) => ({ x: p.x, y: p.y, moved: 0 }));
  const notes: string[] = [], missing: Record<string, Record<string, number>> = {};
  let moved = 0;
  for (const [k, position] of spots.entries()) {
    const l = listed[k];
    if (!l || l.moved || (l.holds ?? 0) >= NEARLY_EMPTY) continue;
    const e = { name: 'gun-turret', position }, where = `the gun turret at ${position.x}, ${position.y}`;
    const seen = await h.takeFrom(e, ONLY_LOOK);
    if ((seen as { interrupted?: unknown }).interrupted) break;
    const m = seen.ok ? null : /^the turret holds (\d+) ([a-z-]+), no /.exec(seen.reason);
    if (!m) continue;
    const left = Number(m[1]), kind = m[2]!;
    if (left >= NEARLY_EMPTY || kind === item) continue;
    const me = await h.self(), sum = (list: { name: string; count: number }[] | undefined, n: string) => (list ?? []).filter((i) => i.name === n).reduce((s, i) => s + i.count, 0);
    const spare = (n: string) => sum(me.inventory, n) + Math.max(0, sum(me.ammo, n) - OWN);
    const put = async (what: string, n: number) => Number((await h.insertInto(e, what, n, { asked: true })).moved) || 0;
    let tried = false;
    if (spare(kind)) {
      const n = await put(kind, Math.min(spare(kind), Math.max(1, count - left)));
      l.moved = n;
      l.holds = left + n;
      if (n) notes.push(`${where} held only ${left} ${kind}: ${n} more of them went in, as it takes one kind at a time`);
    } else if (spare(item) > left) {
      if (!(await h.takeFrom(e, kind)).ok) continue;
      let n = 0;
      try { n = await put(item, Math.min(count, spare(item))); } finally {
        // never left empty, in a stopped call either: what was asked, else the old ones
        if (!n) await cleanup(async () => { n = await put(item, Math.min(count, spare(item))); if (!n) await put(kind, left); }, PUT_BACK_MS).catch(() => {});
      }
      l.moved = n;
      if (n) l.holds = n;
      tried = true;
      notes.push(n ? `${where} held only ${left} ${kind}: they came out to you and ${n} ${item} went in` : `${where}: the ${item} did not go in, look at what it holds`);
    }
    if (!l.moved && !tried) {
      notes.push(`${where} has only ${left} ${kind} left and you carry too little to help it: bring ${kind}`);
      missing[where] = { [kind]: Math.max(1, count - left) };
    }
    moved += l.moved;
  }
  if (!notes.length) return r;
  const lacks = Object.keys(missing).length ? { missing } : {};
  const all = moved + (Number(r.moved) || 0);
  if (!all) return { ...r, ok: false, reason: notes.join('; '), ...lacks };
  const { reason: _, ...rest } = r;
  return { ...rest, ok: true, moved: all, requested: count * spots.length, why: [r.why, ...notes].filter(Boolean).join('; '), ...(spots.length > 1 || r.turrets ? { turrets: listed } : {}), ...lacks };
}
