// laser_strike's arithmetic: how many lasers, where the block stands, that its poles feed every laser and hang on the network by two ways,
// where a roboport goes, and what is missing, each at its boundary.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { blockAt, blockOf, carried, dimChunks, groupsClearOf, joined, lacking, lastingWatts, LASER_WATTS, lasersFor, leastOf, places, portSpots, stands, strengthFor, waysBack, type Enemy, type Kind } from '../../src/routines/strike-plan.ts';

const MEDIUM: Kind = { name: 'medium-electric-pole', supply: 3.5, wire: 9 }, SUB: Kind = { name: 'substation', supply: 9, wire: 18 };
const foe = (name: string, x: number, y: number): Enemy => ({ name, x, y, worm: /worm/.test(name) });
const NEST = [foe('big-worm-turret', 0, 0), foe('big-worm-turret', 17, 14), ...[[14, -7], [24, -19], [7, 24], [21, 12]].map(([x, y]) => foe('medium-worm-turret', x!, y!)), ...[[17, -10], [18, -21], [27, -10], [26, 0], [9, 11]].map(([x, y]) => foe('biter-spawner', x!, y!))];
const PORT = { x: -50, y: 0, half: 55 }, dist = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);

test('the number of lasers grows with spawners and worms, big worms count twice, research and a block behind make it smaller, at least 8', () => {
  assert.equal(lasersFor(NEST), 23); // 13 points
  assert.equal(lasersFor(NEST, 4), 12);
  assert.equal(lasersFor(NEST.slice(2, 4)), 8);
  assert.deepEqual([lasersFor([...NEST, ...NEST]), lasersFor(NEST, 1, 15)], [46, 16]); // more than one block; the block behind helps
  assert.ok(Math.abs(strengthFor([...NEST, ...NEST]) - (46 / 30) ** 2) < 1e-9);
  assert.deepEqual([leastOf(20), leastOf(23)], [17, 20]);
});

test('in every size and kind of pole each laser lies in the square of a pole, nothing overlaps, and no lost pole of the block splits it', () => {
  for (const back of [{ x: 1, y: 0 }, { x: -1, y: 0 }, { x: 0, y: 1 }, { x: 0, y: -1 }]) for (const kind of [MEDIUM, SUB]) for (let n = 6; n <= 30; n++) {
    const b = blockAt({ x: 3, y: -7 }, back, n, kind), half = kind === SUB ? 1 : 0.5, what = `${n} ${kind.name} ${JSON.stringify(back)}`;
    assert.equal(b.lasers.length, n);
    for (const l of b.lasers) assert.ok(b.poles.some((p) => Math.abs(p.x - l.x) < kind.supply + 0.9 && Math.abs(p.y - l.y) < kind.supply + 0.9), `${what}: ${l.x}, ${l.y} is dark`);
    const all = [...b.lasers.map((t) => ({ ...t, h: 1 })), ...b.poles.map((t) => ({ ...t, h: half }))];
    all.forEach((a, i) => all.slice(0, i).forEach((c) => assert.ok(Math.abs(a.x - c.x) >= a.h + c.h || Math.abs(a.y - c.y) >= a.h + c.h, `${what}: ${a.name} ${a.x}, ${a.y} on ${c.name} ${c.x}, ${c.y}`)));
    for (const t of b.lasers) assert.ok(Number.isInteger(t.x) && Number.isInteger(t.y)); // a 2 x 2 thing stands on the corner of tiles
    for (const t of b.poles) assert.equal(Math.abs(t.x % 1), kind === SUB ? 0 : 0.5);
    const two = b.ends.map((e) => ({ x: e.x, y: e.y, wire: kind.wire }));
    assert.deepEqual(joined(b.poles, two.map((t) => ({ ...t, x: t.x + 0.1 })), kind.wire), { all: true }, what);
  }
});

test('the front stands 16 to 20 tiles from the nearest worm, inside the squares, on the side of home', () => {
  const l = places(NEST, NEST, { x: -46, y: 0 }, [PORT], 20, MEDIUM);
  assert.ok(l.length > 5);
  for (const b of l) {
    const near = Math.min(...b.lasers.map((t) => Math.min(...NEST.filter((e) => e.worm).map((w) => dist(t, w)))));
    assert.ok(near >= 16 && near <= 20, String(near));
    assert.ok([...b.lasers, ...b.poles].every((t) => t.x <= 4 && Math.abs(t.y) <= 54));
  }
  assert.ok(l[0]!.lasers.every((t) => t.x < 0 && Math.abs(t.y) < 20), 'the best place lies between the nest and home');
  assert.deepEqual(places(NEST, NEST, { x: -46, y: 0 }, [{ ...PORT, x: -90 }], 20, MEDIUM), []);
  const one = blockAt({ x: 0, y: 0 }, { x: -1, y: 0 }, 8, MEDIUM), edge = Math.max(...one.lasers.map((t) => t.x));
  const lone = (d: number) => stands(one, [foe('small-worm-turret', edge + d, one.lasers[0]!.y)], [{ x: 0, y: 0, half: 55 }]).ok;
  assert.deepEqual([lone(15.9), lone(16), lone(20), lone(20.1)], [false, true, true, false]);
});

test('two lines go back to two standing poles; the loss of any new pole leaves the rest joined; a gap no wire closes is said with its tiles', async () => {
  const b = places(NEST, NEST, { x: -46, y: 0 }, [PORT], 20, MEDIUM)[0]!, standing = [{ x: -46.5, y: -5.5, wire: 9 }, { x: -46.5, y: 5.5, wire: 9 }];
  const w = await waysBack(b, standing, MEDIUM, async (l) => l.map(() => true));
  assert.ok('poles' in w);
  assert.equal(new Set(w.joins.map((j) => j.y)).size, 2);
  assert.deepEqual(joined([...b.poles, ...w.poles], standing, 9), { all: true });
  const lake = await waysBack(b, standing, MEDIUM, async (l) => l.map((t) => t.x > -30 || t.x < -42));
  assert.match('why' in lake ? lake.why : '', /does not join the network: .* tiles, one wire reaches 9/);
  assert.match(((await waysBack(b, [], MEDIUM, async (l) => l.map(() => true))) as { why: string }).why, /no pole of the network/);
  // a small pole at the far end: its shorter wire counts
  const small = await waysBack(b, standing.map((s) => ({ ...s, wire: 7.5 })), MEDIUM, async (l) => l.map(() => true));
  assert.ok('poles' in small && small.poles.some((p) => dist(p, standing[0]!) <= 7.5));
  assert.equal(joined([{ x: 0, y: 0 }, { x: 9, y: 0 }], [{ x: -7.5, y: 0, wire: 7.5 }], 9).all, true);
  assert.equal(joined([{ x: 0, y: 0 }, { x: 9, y: 0 }], [{ x: -8, y: 0, wire: 7.5 }], 9).all, false);
  assert.deepEqual(joined([{ x: 0, y: 0 }, { x: 9, y: 0 }], [{ x: -7.5, y: 0, wire: 7.5 }], 9).single, { x: 0, y: 0 });
});

test('a roboport goes out of every worm\'s reach, at most 50 tiles from the nearest', () => {
  const l = portSpots(NEST, NEST, { x: -80, y: 0 });
  assert.ok(l.length && l.every((p) => dist(p, NEST[0]!) >= 42 && dist(p, NEST[1]!) >= 42));
  assert.ok(l[0]!.x < -40 && Math.abs(l[0]!.y) < 2, JSON.stringify(l[0]));
  assert.ok(portSpots(NEST.slice(6), NEST.slice(6), { x: -80, y: 0 }).length); // spawners only
});

test('what is missing, at the exact number and one below it', () => {
  const have = { lasers: 20, poles: 28, packs: 20, robots: 41, watts: 20 * LASER_WATTS, each: LASER_WATTS }, say = (h: Partial<typeof have>) => lacking(20, 14, 'medium-electric-pole', 0, { ...have, ...h }, { chest: 'the chest' });
  assert.deepEqual(say({}), []);
  assert.deepEqual(say({ lasers: 19 }), ['bring in one trip into the chest: 1 laser-turret (19 of 20)']);
  assert.deepEqual(say({ poles: 27 }), ['bring in one trip into the chest: 1 medium-electric-pole (27 of 28)']);
  assert.deepEqual(say({ lasers: 19, packs: 0 }), ['bring in one trip into the chest: 1 laser-turret (19 of 20), 20 repair-pack (0 of 20)']);
  const whole = { whole: { lasers: 30, poles: 40, packs: 25 } }, job = (h: Partial<typeof have>) => lacking(20, 14, 'medium-electric-pole', 0, { ...have, ...h }, { chest: 'the chest' }, whole);
  assert.deepEqual(job({}), [], 'the least is enough to go');
  assert.deepEqual(job({ packs: 19 }), ['bring in one trip into the chest: 10 laser-turret (20 of 30), 12 medium-electric-pole (28 of 40), 6 repair-pack (19 of 25)'], 'one thing short: all that the whole job takes');
  assert.match(say({ robots: 40 })[0]!, /^1 idle construction robots \(40 of 41/);
  assert.match(say({ watts: 14e6 })[0]!, /^10 MW power \(14 MW to spare, 20 lasers draw 24 MW/);
  assert.equal(say({ lasers: 0, poles: 0, packs: 0, robots: 0, watts: -5 }).length, 3);
  assert.equal(carried(20, 14, 0, have), 20);
  assert.equal(carried(20, 14, 0, { ...have, robots: 36 }), 16);
  assert.equal(carried(20, 14, 0, { ...have, watts: 17.9 * LASER_WATTS }), 17);
});

test('taking a block back takes this block, also with a laser fallen or over substations, and not the one 3.5 tiles in front of it', () => {
  const west = { x: -1, y: 0 };
  for (const kind of [MEDIUM, SUB]) for (const n of [8, 23, 30]) {
    const block = blockAt({ x: -16, y: 0 }, west, n, kind).lasers, mid = { x: -20, y: 0 };
    const other = [{ name: 'laser-turret', x: Math.max(...block.map((l) => l.x)) + 3.5, y: 4 }, { name: 'laser-turret', x: Math.max(...block.map((l) => l.x)) + 3.5, y: 7 }];
    assert.equal(blockOf([...other, ...block], mid).length, n, `${kind.name} ${n}`);
    assert.ok(!blockOf([...other, ...block], mid).some((l) => other.includes(l as never)));
    const hole = block.filter((_, i) => i !== 2);
    assert.equal(blockOf([...other, ...hole], mid).length, n - 1, `${kind.name} ${n} with a hole`);
  }
  assert.deepEqual(blockOf([], { x: 0, y: 0 }), []);
});

test('power that lasts: the panels give nothing, the accumulators what is stored over the length of a strike', () => {
  const p = { satisfaction: 1, steady: 30e6, solar: 500e6, demand: 20e6, stored: 0 };
  assert.equal(lastingWatts(p, 350), 10e6);
  assert.equal(lastingWatts({ ...p, stored: 3500e6 }, 350), 20e6);
  assert.equal(lastingWatts({ ...p, steady: 0, stored: 3500e6 }, 350), -10e6, 'by night the base itself is short');
});

test('the chunks from which a worm reaches the box: at exactly the reach none, a hair more and it counts', () => {
  const box = { left_top: { x: 1, y: 10 }, right_bottom: { x: 31, y: 20 } }, has = (reach: number, x: number, y: number) => dimChunks(box, reach).some((c) => c.x === x && c.y === y);
  assert.deepEqual([has(1, -1, 0), has(1.01, -1, 0), has(1.01, 1, 0), has(9, 0, -1), has(10.01, 0, -1)], [false, true, true, false, true]);
  assert.deepEqual([has(Math.hypot(1, 10), -1, -1), has(Math.hypot(1, 10) + 0.01, -1, -1)], [false, true], 'the corner by the straight way');
  assert.equal(dimChunks(box, 38).length, new Set(dimChunks(box, 38).map((c) => `${c.x},${c.y}`)).size);
});

test('drags that leave the ghosts of others out: one when none is between, never a rectangle over one, every part in one group', () => {
  const block = blockAt({ x: -16, y: 0 }, { x: -1, y: 0 }, 23, MEDIUM), parts = [...block.lasers, ...block.poles], sq = (x: number, y: number, half: number) => ({ left_top: { x: x - half, y: y - half }, right_bottom: { x: x + half, y: y + half } });
  assert.deepEqual([groupsClearOf(parts, []).length, groupsClearOf(parts, [sq(100, 0, 1)]).length, groupsClearOf([], [])], [1, 1, []]);
  const xs = parts.map((p) => p.x), ys = parts.map((p) => p.y);
  for (const half of [0.5, 1.5]) for (let x = Math.min(...xs); x <= Math.max(...xs); x++) for (let y = Math.min(...ys); y <= Math.max(...ys); y += 2) {
    const o = sq(x, y, half), groups = groupsClearOf(parts, [o, sq(y, x, half)]);
    assert.equal(new Set(groups.flat()).size, parts.length);
    assert.equal(groups.flat().length, parts.length);
    for (const g of groups) if (g.length > 1) assert.ok(Math.min(...g.map((p) => p.x)) - 0.3 >= o.right_bottom.x || Math.max(...g.map((p) => p.x)) + 0.3 <= o.left_top.x || Math.min(...g.map((p) => p.y)) - 0.3 >= o.right_bottom.y || Math.max(...g.map((p) => p.y)) + 0.3 <= o.left_top.y, `${x}, ${y}`);
  }
});
