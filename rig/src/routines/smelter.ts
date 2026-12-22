// Routine build_smelter (plain code, no model): builds a smelting column that feeds itself, connected to the ends of an ore belt and
// a coal belt, and says afterwards whether ore, coal and plates move, or which link is broken.
//
// Design (drawn running east; every other direction is the same turned):
//   row 0      feed belt: ore on one lane, coal on the other. Its first tile (the head) is fed from both sides, the ore belt from
//              one and the coal belt from the other, and a side feed fills only the near lane. An empty stub belt behind the head
//              keeps it straight, so the lanes are right even while only one of the two belts has arrived.
//   row 1      input inserters, one per furnace: they take ore and coal from either lane.
//   rows 2, 3  stone furnaces, on one side of the feed belt or on both.
//   row 4      output inserters (electric).
//   row 5      plate belt. With two sides the far plate belt runs round the end of the feed belt and joins the near one on its other lane.
//   electric   (default when a pole stands near) one small pole between two furnaces powers their four inserters; at the end of
//              the plate belt enough inserters put the plates into chests.
//   burner     a burner inserter refuels only from coal it carries, never from the furnace it empties. So the output inserter stands
//              beside the furnace in row 2, where a second inserter brings it coal from the feed belt; two furnaces share the chest
//              between them (or a belt down to row 5 when the plates go to a given point: no coal comes by a chest at its end).
import type { Player } from '../player.ts';
import type { Looks } from '../looks.ts';
import { query, type Box, type Entity, type Hovered, type Pos } from '../senses.ts';
import { dirOf, DIRS, opposite, turn, turnsFor, vec, type Dir } from '../build.ts';
import { buildPlan, MAX_ENTRIES, planSeconds, type PlanEntry, type PlanHands, type PlanResult, type Problem, type Standing } from './build-plan.ts';

export const SMELTER = { name: 'build_smelter', version: 1 } as const;
export const MIN_FURNACES = 4;
export const MAX_FURNACES = 24;
/** One stone furnace: a plate (or a brick) every 3.2 s. */
export const PLATES_PER_SECOND = 1 / 3.2;
/** One inserter from a belt into a chest, rounded down from what the game shows for it (0.83 a second). */
const CHEST_INSERTER_PER_SECOND = 0.8;
/** Small poles: tiles between two of them (the wire reaches 7.5). */
const WIRE = 7.4;

export type InserterKind = 'electric' | 'burner';
export type Side = 'left' | 'right' | 'both';
export type SmelterSpec = {
  furnaces: number;
  /** Where the furnaces stand, seen along the feed belt. */ side: Side;
  inserter: InserterKind;
  /** The way the feed belt runs. Default east. */ runs?: Dir;
  /** The side the ore belt comes from; coal comes from the other. Default left. */ oreFrom?: 'left' | 'right';
  /** chest (default): plates end in chests. belt: the plate belt just ends, to be led on. */ output?: 'chest' | 'belt';
};
export type FurnaceSpot = { position: Pos; input: Pos; output: Pos; /** Burner: the inserter that brings coal to the output inserter. */ fuel?: Pos };
export type SmelterLayout = {
  /** Relative to the centre of the head tile: give that as the anchor of build_plan. */ entries: PlanEntry[];
  /** Items needed, by name. */ bill: Record<string, number>;
  furnaces: FurnaceSpot[];
  /** The feed belt from the head to its last tile. */ feed: Pos[];
  /** The tile beside the head whose belt must run into it with ore, and the one with coal; direction is the way that belt runs. */ oreIn: { position: Pos; direction: Dir }; coalIn: { position: Pos; direction: Dir };
  /** The last tile of the plate belt; null when chests stand between the furnaces. */ plateEnd: { position: Pos; direction: Dir } | null;
  chests: { position: Pos; inserter: Pos }[];
  /** Tiles the dead ends of the belts point at: nothing that carries items may stand there. */ keepFree: Pos[];
};

export const billOf = (entries: { name: string }[]): Record<string, number> => {
  const o: Record<string, number> = {};
  for (const e of entries) o[e.name] = (o[e.name] ?? 0) + 1;
  return o;
};

/** The column as a list for buildPlan. Pure: no game, no map. */
export function layoutSmelter(spec: SmelterSpec): SmelterLayout {
  const { furnaces: n, side, inserter } = spec;
  if (!Number.isInteger(n) || n < MIN_FURNACES || n > MAX_FURNACES) throw new Error(`furnaces must be a whole number from ${MIN_FURNACES} to ${MAX_FURNACES}, not ${n}`);
  const electric = inserter === 'electric', runs = spec.runs ?? 'east', q = turnsFor('east', runs);
  const hand = electric ? 'inserter' : 'burner-inserter';
  const toChest = (spec.output ?? 'chest') === 'chest', ownChests = toChest && !electric;
  // Drawn running east with x along the belt and y to its right, then turned.
  const spin = (x: number, y: number): Pos => { for (let k = 0; k < q; k++) [x, y] = [-y, x]; return { x: x + 0, y: y + 0 }; }; // + 0: never -0
  const facing = (d: Dir) => turn(d, q);
  const entries: PlanEntry[] = [], feed: Pos[] = [], spots: FurnaceSpot[] = [], chests: SmelterLayout['chests'] = [], keepFree: Pos[] = [];
  const put = (name: string, x: number, y: number, d?: Dir) => { const p = spin(x, y); entries.push({ name, ...p, ...(d ? { direction: facing(d) } : {}) }); return p; };
  const belt = (x: number, y: number, d: Dir) => put('transport-belt', x, y, d);

  const main = side === 'left' ? -1 : 1; // the row whose plate belt goes on; with two sides it has the odd furnace
  const rows = side === 'both' ? [{ m: 1, count: Math.ceil(n / 2) }, { m: -1, count: Math.floor(n / 2) }] : [{ m: main, count: n }];
  // Along the belt: x of each furnace's first tile, of what the two furnaces of a pair share between them, and the last tile used.
  const along = (count: number) => {
    const list: { x: number; second: boolean }[] = [], between: number[] = [];
    let last = 0;
    for (let k = 0; k < count; k++) {
      const second = k % 2 === 1, x = 1 + Math.floor(k / 2) * (electric ? 5 : 7) + (second ? (electric ? 3 : 5) : 0);
      list.push({ x, second });
      last = second ? x + 1 : x + (electric ? 2 : 3); // the first of a pair: up to the pole, or the chest, it shares with the second
      if (!second) between.push(last);
    }
    return { list, between, last };
  };
  const rowsAlong = rows.map((r) => ({ ...r, ...along(r.count) }));
  const last = Math.max(...rowsAlong.map((r) => r.last)), feedEnd = Math.max(...rowsAlong.flatMap((r) => r.list.map((f) => (electric || f.second ? f.x : f.x + 2))));

  belt(-1, 0, 'east'); // the stub
  for (let x = 0; x <= feedEnd; x++) feed.push(belt(x, 0, 'east'));
  keepFree.push(spin(feedEnd + 1, 0));
  for (const r of rowsAlong) {
    const back: Dir = r.m > 0 ? 'north' : 'south'; // an inserter's direction is the side it picks up from
    for (const f of r.list) {
      // the furnace covers x..x+1 and rows 2..3; its centre is the corner between them
      const position = put('stone-furnace', f.x + 0.5, r.m * 2.5), input = put(hand, f.x, r.m, back);
      if (electric) { spots.push({ position, input, output: put(hand, f.x, r.m * 4, back) }); continue; }
      const beside = f.second ? f.x - 1 : f.x + 2;
      spots.push({ position, input, output: put(hand, beside, r.m * 2, f.second ? 'east' : 'west'), fuel: put(hand, beside, r.m, back) });
    }
    for (const x of r.between) {
      if (electric) put('small-electric-pole', x, r.m * 2);
      else if (ownChests) chests.push({ position: put('wooden-chest', x, r.m * 2), inserter: spin(x - 1, r.m * 2) });
      else for (let y = 2; y < 5; y++) belt(x, r.m * y, opposite(back));
    }
  }

  let plateEnd: SmelterLayout['plateEnd'] = null;
  if (!ownChests) {
    const m = rowsAlong[0].m, first = electric ? rowsAlong[0].list[0].x : rowsAlong[0].between[0];
    let end = last + (side === 'both' ? 1 : 0); // the last tile of the plate belt; with two sides its corner is where the other belt joins
    const bank = end + 1;
    let placed = 0;
    const wanted = toChest ? Math.ceil((n * PLATES_PER_SECOND) / CHEST_INSERTER_PER_SECOND) : 0;
    for (let c = bank; placed < wanted; c++) {
      const pole = (c - bank) % 5 === 2; // one pole powers the inserters two tiles either way
      for (const s of [-1, 1]) { // the side toward the feed belt first
        if (s === -1 && pole) { put('small-electric-pole', c, m * 4); continue; }
        if (placed >= wanted) continue;
        const inserter = put(hand, c, m * (5 + s), m * s > 0 ? 'north' : 'south');
        chests.push({ position: put('wooden-chest', c, m * (5 + 2 * s)), inserter });
        placed++; end = c;
      }
    }
    if (wanted && (end - bank) % 5 < 2) put('small-electric-pole', bank + 5 * Math.floor((end - bank) / 5) + 2, m * 4); // a short last group ends before its pole
    for (let x = first; x <= end; x++) belt(x, m * 5, 'east');
    if (side === 'both') {
      for (let x = first; x <= last; x++) belt(x, -5, 'east');
      for (let y = -5; y < 5; y++) belt(last + 1, y, 'south');
    }
    plateEnd = { position: spin(end, m * 5), direction: runs };
    keepFree.push(spin(end + 1, m * 5));
  }
  const ore = (spec.oreFrom ?? 'left') === 'left' ? -1 : 1;
  const into = (y: number) => ({ position: spin(0, y), direction: facing(y < 0 ? 'south' : 'north') });
  return { entries, bill: billOf(entries), furnaces: spots, feed, oreIn: into(ore), coalIn: into(-ore), plateEnd, chests, keepFree };
}
