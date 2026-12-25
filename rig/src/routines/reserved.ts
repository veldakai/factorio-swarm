// The ground that groups of a ready base (rig/data/bases) still need, for route_belt and route_pipe: a line keeps off it before the group
// stands. The places come from what base_layout remembered of its anchors; without one on this surface nothing is kept free.
import type { Memory } from '../memory.ts';
import type { Player } from '../player.ts';
import type { Pos } from '../senses.ts';
import { boxAt, protos, snap, tileOf, vec } from '../build.ts';
import { baseNames, keyOf, KIND, readBase, tilesIn, type Base } from './base-plan.ts';
import { copyGround, mark, TAKEN, UNDER_EW, UNDER_NS, type Ground } from './belt-route.ts';

export type Reserved = {
  /** The ground with these tiles taken. */ on: (g: Ground) => Ground;
  /** The groups whose ground some of these tiles lie on. */ under: (tiles: Pos[]) => string[];
};
type Hands = Pick<Player, 'bridge' | 'name' | 'self'> & { looks: { memory?: Pick<Memory, 'recall'> } };
const k = (t: Pos) => `${t.x},${t.y}`;

/** ends: the two ends of the line, never kept free. pipe: how far a pipe-to-ground pair reaches; a pipe also keeps a tile off what holds a fluid. */
export async function reservedGround(h: Hands, ends: Pos[], pipe?: { reach: number }): Promise<Reserved | undefined> {
  const memory = h.looks.memory;
  if (!memory) return undefined;
  const at = (key: string) => memory.recall<Pos>(KIND, key, { tick: 0, wall: 0 })?.value;
  /** Where an anchor is, or would be when it goes on from one that has its place: a base that grows needs that ground. */
  const spot = (b: Base, a: string): Pos | undefined => {
    const next = b.anchors[a]?.find?.beside, from = at(keyOf(b, a)) ? undefined : next && spot(b, next[0]);
    return from ? { x: from.x + next![1], y: from.y + next![2] } : at(keyOf(b, a));
  };
  const bases = baseNames().flatMap((n) => { const b = readBase(n); return 'error' in b || !Object.keys(b.anchors).some((a) => at(keyOf(b, a))) ? [] : [b]; });
  if (!bases.length) return undefined;
  const { surface } = await h.self();
  const free = new Set(ends.map((e) => k(tileOf(e)))), tiles = new Map<string, { t: Pos; bits: number; group: string }>();
  const keep = (t: Pos, bits: number, group: string) => {
    const old = tiles.get(k(t));
    if (!free.has(k(t))) tiles.set(k(t), { t, bits: bits | (old?.bits ?? 0), group: old?.bits! & TAKEN ? old!.group : group });
  };
  for (const base of bases) {
    if (base.planet !== surface) continue;
    const groups = base.stages.flatMap((s) => s.groups).filter((g) => !g.instead_of && spot(base, g.anchor));
    const known = await protos(h.bridge, [...new Set(groups.flatMap((g) => g.rows).map((r) => r.name))]);
    for (const g of groups) for (const r of g.rows) {
      const p = known[r.name], a = spot(base, g.anchor)!, d = r.direction ?? 'north';
      if (!p) continue;
      const pos = snap(p, d, { x: a.x + r.x, y: a.y + r.y }), own = tilesIn(boxAt(p, pos, d)), v = vec(d);
      for (const t of own) keep(t, TAKEN, g.name);
      if (pipe && p.fluidboxes.length) for (const t of own) for (const [dx, dy] of [[0, -1], [1, 0], [0, 1], [-1, 0]]) keep({ x: t.x + dx!, y: t.y + dy! }, TAKEN, g.name);
      // The line behind a pipe-to-ground is its own as far as a pair reaches.
      if (pipe && r.name === 'pipe-to-ground') for (let i = 0; i <= pipe.reach; i++) keep({ x: own[0]!.x - v.x * i, y: own[0]!.y - v.y * i }, v.x ? UNDER_EW : UNDER_NS, g.name);
      if (!pipe && /transport-belt$/.test(r.name)) keep({ x: own[0]!.x + v.x, y: own[0]!.y + v.y }, TAKEN, g.name);
    }
    // Where the other lines begin and end.
    for (const run of base.stages.flatMap((s) => s.runs ?? [])) for (const text of [run.from, run.to]) {
      const m = /^([\w-]+) (-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)$/.exec(text), a = m && base.anchors[m[1]!] ? at(keyOf(base, m[1]!)) : undefined;
      if (a) keep(tileOf({ x: a.x + Number(m![2]), y: a.y + Number(m![3]) }), TAKEN, `the line for ${run.why ?? run.what}`);
    }
  }
  if (!tiles.size) return undefined;
  return {
    on: (g) => { const c = copyGround(g); for (const { t, bits } of tiles.values()) mark(c, t, bits); return c; },
    under: (l) => [...new Set(l.flatMap((t) => { const x = tiles.get(k(tileOf(t))); return x && x.bits & TAKEN ? [x.group] : []; }))],
  };
}
/** What a result says when no way keeps off that ground. */
export const crossesSaid = (groups: string[]): string => `no way keeps off the ground of ${groups.join(', ')}: look whether that group is still to be built`;
/** Told before anything is built: the reason of the first call that would lay the line there, undefined for the same call again. The mark is
 *  kept with the line (also over a restart) until the building begins. */
export async function tellCrossing(h: Pick<Player, 'self'> & { looks: { memory: Pick<Memory, 'recall' | 'remember'> } }, line: string, crosses: string | undefined, wall: number): Promise<string | undefined> {
  if (!crosses || h.looks.memory.recall<string>(TOLD, line, { tick: 0, wall: 0 })?.value === crosses) return undefined;
  h.looks.memory.remember(TOLD, line, crosses, { tick: (await h.self()).tick, wall });
  return `nothing built yet: ${crosses}. To lay it there all the same, make the same call again`;
}
export const TOLD = 'route-told';
