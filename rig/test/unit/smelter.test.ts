// Unit: the smelter column as a plan (no game): nothing overlaps, every inserter picks up and drops where it should, the belts are
// continuous, and ore and coal end up on a lane each. Then the choice of the place, the belt routes, and the routine on a fake world.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { layoutSmelter, MAX_FURNACES, MIN_FURNACES, PLATES_PER_SECOND, type SmelterLayout, type SmelterSpec } from '../../src/routines/smelter.ts';
import { DIRS, opposite, turn, vec, type Dir } from '../../src/build.ts';
import type { PlanEntry } from '../../src/routines/build-plan.ts';

type P = { x: number; y: number };
const key = (p: P) => p.x + ',' + p.y;
const step = (p: P, d: Dir, n = 1): P => ({ x: p.x + n * vec(d).x, y: p.y + n * vec(d).y });
const tilesOf = (e: PlanEntry): P[] => (e.name === 'stone-furnace' ? [-0.5, 0.5].flatMap((dx) => [-0.5, 0.5].map((dy) => ({ x: e.x + dx, y: e.y + dy }))) : [{ x: e.x, y: e.y }]);
const every: SmelterSpec[] = [];
for (let furnaces = MIN_FURNACES; furnaces <= MAX_FURNACES; furnaces++) for (const side of ['left', 'right', 'both'] as const) for (const inserter of ['electric', 'burner'] as const)
  for (const output of ['chest', 'belt'] as const) for (const [k, runs] of DIRS.entries()) every.push({ furnaces, side, inserter, output, runs, oreFrom: k % 2 ? 'left' : 'right' });

/** What stands on each tile, checked for overlaps on the way. */
function grid(l: SmelterLayout, why: string): Map<string, PlanEntry> {
  const m = new Map<string, PlanEntry>();
  for (const e of l.entries) for (const t of tilesOf(e)) {
    assert.ok(Number.isInteger(t.x) && Number.isInteger(t.y), why + ': on the grid');
    assert.ok(!m.has(key(t)), why + ': overlap at ' + key(t));
    m.set(key(t), e);
  }
  return m;
}
const isBelt = (e?: PlanEntry) => e?.name === 'transport-belt';
const isHand = (e?: PlanEntry) => /inserter$/.test(e?.name ?? '');
/** direction of an inserter is the side it picks up from. */
const ends = (g: Map<string, PlanEntry>, p: P) => { const e = g.get(key(p))!; return { from: g.get(key(step(p, e.direction!))), to: g.get(key(step(p, opposite(e.direction!)))), fromAt: step(p, e.direction!) }; };

test('every size, side, kind, output and direction: no overlaps, every furnace fed and emptied, every inserter powered or fuelled', () => {
  for (const s of every) {
    const why = JSON.stringify(s), l = layoutSmelter(s), g = grid(l, why);
    const feed = new Set(l.feed.map(key));
    assert.equal(l.furnaces.length, s.furnaces, why);
    assert.equal(l.bill['stone-furnace'], s.furnaces, why);
    assert.equal(Object.values(l.bill).reduce((a, b) => a + b, 0), l.entries.length, why);
    const used = new Set<string>();
    for (const f of l.furnaces) {
      const furnace = g.get(key({ x: f.position.x - 0.5, y: f.position.y - 0.5 }))!;
      assert.deepEqual([furnace.name, furnace.x, furnace.y], ['stone-furnace', f.position.x, f.position.y], why);
      const i = ends(g, f.input), o = ends(g, f.output);
      assert.ok(isHand(g.get(key(f.input))) && feed.has(key(i.fromAt)) && i.to === furnace, why + ': input takes from the feed belt');
      assert.ok(o.from === furnace && (isBelt(o.to) || o.to?.name === 'wooden-chest'), why + ': output empties the furnace');
      assert.ok(!feed.has(key(step(f.output, opposite(g.get(key(f.output))!.direction!)))), why + ': plates never go on the feed belt');
      used.add(key(f.input)).add(key(f.output));
      if (s.inserter === 'burner') {
        const c = ends(g, f.fuel!);
        assert.ok(feed.has(key(c.fromAt)) && c.to === g.get(key(f.output)), why + ': coal reaches the output inserter');
        used.add(key(f.fuel!));
      }
    }
    for (const c of l.chests) {
      const e = ends(g, c.inserter);
      assert.ok(e.to?.name === 'wooden-chest' && key(e.to) === key(c.position), why);
      used.add(key(c.inserter));
    }
    const hands = l.entries.filter((e) => isHand(e));
    assert.equal(used.size, hands.length, why + ': no inserter without a job');
    if (s.inserter === 'electric') {
      const poles = l.entries.filter((e) => e.name === 'small-electric-pole');
      for (const h of hands) assert.ok(poles.some((p) => Math.abs(p.x - h.x) <= 2.5 && Math.abs(p.y - h.y) <= 2.5), why + ': power at ' + key(h));
      const joined = [poles[0]]; // one network by wire reach
      for (let k = 0; k < joined.length; k++) for (const p of poles) if (!joined.includes(p) && Math.hypot(p.x - joined[k].x, p.y - joined[k].y) <= 7.4) joined.push(p);
      assert.equal(joined.length, poles.length, why + ': the poles are one network');
    } else assert.equal(l.bill['small-electric-pole'], undefined, why);
  }
});

test('the belts are continuous: every tile leads on to the end of its line, nothing leaks from the feed belt, dead ends stay free', () => {
  for (const s of every) {
    const why = JSON.stringify(s), l = layoutSmelter(s), g = grid(l, why), feed = new Set(l.feed.map(key));
    const next = (p: P) => step(p, g.get(key(p))!.direction!);
    l.feed.forEach((p, k) => { assert.equal(g.get(key(p))!.direction, s.runs, why); if (k) assert.deepEqual(next(l.feed[k - 1]), p, why); });
    assert.deepEqual(l.feed[0], { x: 0, y: 0 }, why);
    for (const b of l.entries.filter(isBelt)) {
      let p: P = b, n = 0;
      while (isBelt(g.get(key(next(p)))) && n++ < 200) p = next(p);
      const last = key(p);
      assert.ok(last === key(l.feed.at(-1)!) || last === key(l.plateEnd!.position), why + ': line from ' + key(b) + ' ends at ' + last);
      if (last !== key(l.feed.at(-1)!)) assert.ok(!feed.has(key(b)), why);
      assert.ok(!g.has(key(next(p))), why + ': a dead end points at open ground');
      assert.ok(l.keepFree.some((f) => key(f) === key(next(p))), why);
    }
    assert.equal(l.plateEnd === null, s.inserter === 'burner' && s.output === 'chest', why);
    if (s.output === 'belt') assert.equal(l.chests.length, 0, why);
    else if (s.inserter === 'electric') assert.ok(l.chests.length * 0.83 >= s.furnaces * PLATES_PER_SECOND, why + ': the chests keep up');
  }
});

test('lanes: the head has a belt behind it (so it stays straight) and ore and coal come in from opposite sides, each on its near lane', () => {
  for (const s of every) {
    const l = layoutSmelter(s), why = JSON.stringify(s), g = grid(l, why), left = vec(turn(s.runs!, 3));
    const behind = g.get(key(step({ x: 0, y: 0 }, opposite(s.runs!))));
    assert.ok(isBelt(behind) && behind!.direction === s.runs, why);
    const ore = s.oreFrom === 'left' ? left : { x: -left.x, y: -left.y };
    assert.deepEqual([l.oreIn.position, l.coalIn.position].map(key), [key({ x: ore.x + 0, y: ore.y + 0 }), key({ x: 0 - ore.x, y: 0 - ore.y })], why);
    for (const i of [l.oreIn, l.coalIn]) { assert.deepEqual(step(i.position, i.direction), { x: 0, y: 0 }, why); assert.ok(!g.has(key(i.position)), why); }
  }
});

test('sizes outside 4 to 24 are refused, the limits are not', () => {
  for (const n of [MIN_FURNACES - 1, MAX_FURNACES + 1, 5.5]) assert.throws(() => layoutSmelter({ furnaces: n, side: 'right', inserter: 'burner' }), /from 4 to 24/);
  for (const n of [MIN_FURNACES, MAX_FURNACES]) assert.equal(layoutSmelter({ furnaces: n, side: 'right', inserter: 'burner' }).furnaces.length, n);
});
