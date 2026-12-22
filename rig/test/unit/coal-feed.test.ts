// Unit: the coal feed's plan (the self-feeding drill row, the place on the coal, the boiler row, the whole line) and the naming of a broken link.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ARM, boilerRun, brokenLink, buildCoalFeed, depths, DRILL, drillRow, drillsFor, planFeed, slotsAt, type FeedHands, type FeedPlan, type Ore } from '../../src/routines/coal-feed.ts';
import { BELTS, cellAt, copyGround, groundOf, mark, TAKEN, type Ground } from '../../src/routines/belt-route.ts';
import { DIRS, opposite, vec, type Dir } from '../../src/build.ts';
import type { PlanEntry } from '../../src/routines/build-plan.ts';
import { Memory } from '../../src/memory.ts';
import { Cancelled } from '../../src/cancel.ts';

const P = (x: number, y: number) => ({ x, y });
const tile = (e: { x: number; y: number }) => P(Math.floor(e.x), Math.floor(e.y));
const key = (t: { x: number; y: number }) => `${t.x},${t.y}`;
const step = (t: { x: number; y: number }, d: Dir, n = 1) => P(t.x + vec(d).x * n, t.y + vec(d).y * n);
/** The burner drill's drop point from its centre when it faces north (measured by RCON on 2.1.25), turned with it. */
const DROP: Record<Dir, [number, number]> = { north: [-0.35, -1.3], east: [1.3, -0.35], south: [0.35, 1.3], west: [-1.3, 0.35] };

/** Coal in a disc on open ground. */
function world(r = 9, at = P(60, 20)) {
  const ground = groundOf(-20, -20, 120, 80), ore: Ore = groundOf(at.x - 28, at.y - 28, 56, 56);
  for (let x = -r; x <= r; x++) for (let y = -r; y <= r; y++) if (x * x + y * y <= r * r) mark(ore, P(at.x + x, at.y + y), 1);
  return { ground, ore };
}
/** Follows the coal of every drill to the last boiler, and checks that no two pieces share a tile. */
function flows(p: FeedPlan, ore: Ore, g: Ground) {
  const belts = new Map([...p.row, ...p.line].filter((e) => e.name.endsWith('belt')).map((e) => [key(tile(e)), e]));
  const used = new Set<string>();
  const cover = (e: PlanEntry) => (e.name === DRILL ? [P(e.x - 1, e.y - 1), P(e.x, e.y - 1), P(e.x - 1, e.y), P(e.x, e.y)] : [tile(e)]);
  for (const e of [...p.row, ...p.line, ...p.arms]) for (const t of cover(e)) {
    assert.ok(!used.has(key(t)), `two things at ${key(t)}`);
    assert.ok(!(cellAt(g, t) & TAKEN), `${e.name} on taken ground at ${key(t)}`);
    used.add(key(t));
  }
  const walk = (from: { x: number; y: number }) => {
    const way: string[] = [];
    let t = from;
    for (let i = 0; i < 400; i++) {
      const b = belts.get(key(t));
      if (!b) break;
      way.push(key(t));
      if (b.underground === 'input') { let n = 1; do t = step(t, b.direction!); while (belts.get(key(t))?.underground !== 'output' && ++n < 7); } else t = step(t, b.direction!);
    }
    return way;
  };
  const drills = p.row.filter((e) => e.name === DRILL), arms = p.row.filter((e) => e.name === ARM);
  assert.equal(drills.length, p.drills);
  for (const d of drills) {
    for (const t of cover(d)) assert.equal(cellAt(ore, t), 1, 'coal under the whole drill');
    const [dx, dy] = DROP[d.direction!];
    const way = walk(tile({ x: d.x + dx, y: d.y + dy }));
    for (const s of p.slots) assert.ok(way.includes(key(s.belt)), 'the coal passes every boiler');
    const own = arms.find((a) => cover(d).some((t) => key(t) === key(step(tile(a), opposite(a.direction!)))));
    assert.ok(own, 'every drill has an inserter that drops into it');
    assert.ok(way.includes(key(step(tile(own), own.direction!))), 'and that inserter takes from the belt after the drill\'s own coal joined it');
  }
}

test('the row: every drill feeds itself first, whichever way the belt runs', () => {
  for (const flow of DIRS) {
    const g = groundOf(-30, -30, 60, 60), ore: Ore = groundOf(-30, -30, 60, 60);
    ore.cells.fill(1);
    const row = drillRow(P(0, 0), flow, 3);
    assert.equal(row.pieces.length, 3 * 3 + 6);
    assert.deepEqual(row.exit, step(P(0, 0), flow, 6));
    flows({ row: row.pieces, line: [{ name: 'transport-belt', x: row.exit.x + 0.5, y: row.exit.y + 0.5, direction: flow }], arms: [], slots: [{ boiler: P(0, 0), arm: row.pieces[0], belt: row.exit }], drills: 3, length: 1, turns: 0, undergrounds: 0 }, ore, g);
  }
});

test('the plan: drills in the thick of the coal, the line round a wall and under a belt to the boiler', () => {
  const { ground, ore } = world();
  for (let y = -10; y < 60; y++) mark(ground, P(20, y), TAKEN);
  for (let y = -20; y < 60; y++) mark(ground, P(40, y), TAKEN);
  const run = boilerRun({ position: P(0.5, 20), direction: 'north' }, [], ground);
  const r = planFeed({ ore, ground, run, drills: 3, underground: 4 });
  assert.ok(r.ok, JSON.stringify(r));
  flows(r.plan, ore, ground);
  assert.ok(r.plan.undergrounds >= 1);
  const deep = depths(ore);
  for (const d of r.plan.row.filter((e) => e.name === DRILL)) assert.ok(deep[(d.y - ore.y) * ore.w + (d.x - ore.x)] >= 3, 'not at the edge');
});

test('a row of boilers is fed by one line past all of them, from either side; one that faces away or stands too far is left out', () => {
  const { ground, ore } = world();
  const b = (x: number, y = 20, direction: Dir = 'north') => ({ position: P(x, y), direction });
  const named = b(3.5), others = [named, b(0.5), b(6.5), b(30.5), b(9.5, 20, 'south')];
  const run = boilerRun(named, others, ground);
  assert.deepEqual(run.map((s) => s.boiler.x), [0.5, 3.5, 6.5]);
  const r = planFeed({ ore, ground, run, drills: 5, underground: 4 });
  assert.ok(r.ok, JSON.stringify(r));
  flows(r.plan, ore, ground);
  assert.equal(r.plan.arms.length, 3);
});

test('a boiler: the inserter takes from the belt at its back and drops into it, for every way it faces', () => {
  for (const direction of DIRS) {
    const at = direction === 'north' || direction === 'south' ? P(10.5, 10) : P(10, 10.5);
    for (const s of slotsAt({ position: at, direction })) {
      assert.deepEqual(step(tile(s.arm), s.arm.direction!), s.belt);
      const into = step(tile(s.arm), opposite(s.arm.direction!)), long = direction === 'north' || direction === 'south';
      assert.ok(Math.abs(into.x + 0.5 - at.x) < (long ? 1.5 : 1) && Math.abs(into.y + 0.5 - at.y) < (long ? 1 : 1.5), 'it drops on the boiler');
    }
  }
  const g = groundOf(0, 0, 20, 20), b = { position: P(10.5, 10), direction: 'north' as Dir };
  mark(g, slotsAt(b)[0].belt, TAKEN);
  assert.deepEqual(boilerRun(b, [], g)[0].belt, slotsAt(b)[1].belt, 'the next free tile when the middle is taken');
  g.cells.fill(TAKEN);
  const none = planFeed({ ore: world().ore, ground: g, run: boilerRun(b, [], g), drills: 2, underground: 4 });
  assert.ok(!none.ok && /no free tile for an inserter/.test(none.reason));
});

test('no room on the coal, no way to the boiler: each says so; other ore is never dug', () => {
  const small = world(1), run = boilerRun({ position: P(0.5, 20), direction: 'north' }, [], small.ground);
  const a = planFeed({ ...small, run, drills: 2, underground: 4 });
  assert.ok(!a.ok && /no free place for 2 burner drills/.test(a.reason), JSON.stringify(a));
  const { ground, ore } = world(), cut = copyGround(ground);
  for (let y = -20; y < 60; y++) for (let x = 18; x < 24; x++) mark(cut, P(x, y), TAKEN);
  const b = planFeed({ ore, ground: cut, run, drills: 2, underground: 4 });
  assert.ok(!b.ok && /^no way for a belt/.test(b.reason), JSON.stringify(b));
  const mixed = copyGround(ore);
  for (let i = 0; i < mixed.cells.length; i += 2) if (mixed.cells[i]) mixed.cells[i] = 2;
  assert.equal(planFeed({ ore: mixed, ground, run, drills: 2, underground: 4 }).ok, false);
});

test('a standing belt past either end of the line at the boilers is never fed', () => {
  const { ground, ore } = world(), run = boilerRun({ position: P(0.5, 20), direction: 'north' }, [{ position: P(3.5, 20), direction: 'north' }], ground);
  assert.ok(run.length > 1, `${run.length}`);
  const a = run[0].belt, b = run.at(-1)!.belt, dx = Math.sign(b.x - a.x), dy = Math.sign(b.y - a.y);
  for (const t of [P(b.x + dx, b.y + dy), P(a.x - dx, a.y - dy)]) mark(ground, t, TAKEN | BELTS);
  const r = planFeed({ ore, ground, run, drills: 3, underground: 4 });
  assert.ok(!r.ok && /would feed the standing belt/.test(r.reason), JSON.stringify(r));
});

test('drills: enough for the boilers at full load, two at least', () => {
  assert.deepEqual([1, 2, 3, 4].map(drillsFor), [3, 5, 7, 8]);
});

test('the broken link is the first one the coal meets', () => {
  const b = (x: number, coal: number, more = {}) => ({ at: P(x, 0), stands: true, coal, ...more });
  const drills = [{ at: P(0, 0), status: 'working' }], arms = [{ at: P(5, 1), status: 'waiting_for_source_items', boiler: P(5, 3), fuel: 0 }];
  assert.match(brokenLink({ drills, belt: [b(1, 2), b(2, 1, { stands: false }), b(3, 0)], arms })!, /belt at 2, 0 is missing/);
  assert.match(brokenLink({ drills, belt: [b(1, 2), b(2, 1, { other: 'iron-ore' })], arms })!, /iron-ore lies on the belt at 2, 0/);
  assert.match(brokenLink({ drills: [{ at: P(0, 0), status: 'no_fuel' }], belt: [b(1, 0)], arms })!, /no drill works: no_fuel at 0, 0/);
  assert.match(brokenLink({ drills, belt: [b(1, 0), b(2, 0)], arms })!, /no coal on the belt/);
  assert.match(brokenLink({ drills, belt: [b(1, 2), b(2, 2), b(3, 0), b(4, 0)], arms })!, /as far as 2, 0, 2 belts before/);
  assert.match(brokenLink({ drills, belt: [b(1, 2), b(2, 2)], arms: [{ ...arms[0], status: 'no_fuel' }] })!, /inserter at 5, 1 has no fuel/);
  assert.match(brokenLink({ drills, belt: [b(1, 2), b(2, 2)], arms })!, /boiler at 5, 3 holds no coal/);
  assert.equal(brokenLink({ drills, belt: [b(1, 2), b(2, 2)], arms: [{ ...arms[0], fuel: 5 }] }), null);
});

test('buildCoalFeed: a wrong number of drills, a sense that throws, a chat line: a result each time, the keys released', async () => {
  let released = 0;
  const h = (over: object) => ({ name: 'a1', self: async () => ({ tick: 1, position: P(0, 0), render_mode: 'game', reach: { build: 10, reach: 10 }, inventory: [], cursor: null }), closeGui: async () => ({ ok: true }),
    releaseAll: async () => { released++; }, clearCursor: async () => ({ ok: true }), looks: { memory: new Memory() }, ...over }) as unknown as FeedHands;
  const many = await buildCoalFeed(h({}), { boiler: P(0, 0), drills: 9 });
  assert.ok(!many.ok && /drills must be 2 to 8/.test(many.reason));
  const dead = await buildCoalFeed(h({ closeGui: async () => { throw new Error('senses: character is nil'); } }), { boiler: P(0, 0) });
  assert.ok(!dead.ok && dead.reason === 'no character', JSON.stringify(dead));
  assert.equal(released, 2);
  const stop = AbortSignal.abort(new Cancelled('died')); // every input throws after a stop; it is no failure of the feed
  const cut = await buildCoalFeed(h({ closeGui: async () => { throw new Cancelled('died'); } }), { boiler: P(0, 0), signal: stop });
  assert.ok(cut.ok && cut.interrupted === 'died' && /call build_coal_feed again/.test(cut.next!), JSON.stringify(cut));
});
