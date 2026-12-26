// laser_strike's arithmetic: how many lasers, where the block stands, that its poles feed every laser and hang on the network by two ways,
// where a roboport goes, and what is missing, each at its boundary.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ahead, blockAt, blockOf, carried, creepWay, nextPorts, shotAt, stepLasers, dimChunks, groupsClearOf, joined, lacking, lastingWatts, fireWatts, sunFor, leastSun, lowestSolar, sunAfter, LASER_WATTS, lasersFor, leastOf, nearerPorts, onward, outside, places, portSpots, reachOf, stands, strengthFor, waysBack, type Enemy, type Kind } from '../../src/routines/strike-plan.ts';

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
  for (const back of [{ x: 1, y: 0 }, { x: -1, y: 0 }, { x: 0, y: 1 }, { x: 0, y: -1 }]) for (const kind of [MEDIUM, SUB]) for (let n = 4; n <= 30; n++) {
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
  const one = (...v: number[][]) => `bring in one trip into the chest: ${['laser-turret', 'medium-electric-pole', 'repair-pack'].map((n, i) => { const [need, there, missing, whole] = v[i]!; return `${n} needed ${need}, there ${there}, missing ${missing} (whole nest ${whole})`; }).join('; ')}`;
  assert.deepEqual(say({}), []);
  assert.deepEqual(say({ lasers: 19 }), [one([20, 19, 1, 20], [28, 28, 0, 28], [20, 20, 0, 20])]);
  assert.deepEqual(say({ poles: 27 }), [one([20, 20, 0, 20], [28, 27, 1, 28], [20, 20, 0, 20])]);
  assert.deepEqual(say({ lasers: 19, packs: 0 }), [one([20, 19, 1, 20], [28, 28, 0, 28], [20, 0, 20, 20])]);
  const whole = { whole: { lasers: 30, poles: 40, packs: 25 } }, job = (h: Partial<typeof have>) => lacking(20, 14, 'medium-electric-pole', 0, { ...have, ...h }, { chest: 'the chest' }, whole);
  assert.deepEqual(job({}), [], 'the least is enough to go');
  assert.deepEqual(job({ packs: 19 }), [one([20, 20, 0, 30], [28, 28, 0, 40], [20, 19, 1, 25])], 'one thing short: all amounts, of the least and of the whole job');
  // Half the parts of the largest stage, at least 10: 20 lasers ask for 10, 33 for 17.
  assert.deepEqual(say({ robots: 10 }), []);
  assert.match(say({ robots: 9 })[0]!, /^1 idle construction robots \(9 of 10: half of the 20 parts of one stage, at least 10; .*fewer only take longer\)/);
  const many = (robots: number) => lacking(33, 4, 'medium-electric-pole', 0, { ...have, lasers: 33, packs: 33, robots, watts: 33 * LASER_WATTS }, { chest: 'the chest' });
  assert.deepEqual(many(17), []);
  assert.match(many(16)[0]!, /\(16 of 17/);
  assert.match(say({ watts: 14e6 })[0]!, /^10 MW power \(the network can feed 14 MW of them, 20 lasers draw 24 MW/);
  assert.equal(say({ lasers: 0, poles: 0, packs: 0, robots: 0, watts: -5 }).length, 3);
  assert.deepEqual(lacking(20, 14, 'medium-electric-pole', 0, { ...have, packs: 0 }, { chest: 'the chest' }, { least: { packs: 0 } }), [], 'no pack asked for: none is missing');
  assert.equal(carried(20, 14, 0, have), 20);
  assert.equal(carried(20, 14, 0, { ...have, robots: 8 }), 16);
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

const day = (daytime: number) => ({ daytime, dusk: 0.25, evening: 0.45, morning: 0.55, dawn: 0.75, ticks_per_day: 25000 });

test('the least sun of the next 120 s: noon, just before dusk, dusk, night, dawn', () => {
  assert.equal(leastSun(day(0.9)), 1, 'full sun, dusk far off');
  assert.ok(Math.abs(leastSun(day(0)) - (0.45 - 0.288) / 0.2) < 1e-9, 'noon: dusk is 104 s off on Nauvis');
  assert.equal(leastSun(day(0.6), 0.6, 0), leastSun(day(0.6)), 'a rising sun is least now');
  assert.ok(Math.abs(leastSun(day(0.1)) - (0.45 - 0.388) / 0.2) < 1e-9, 'just before dusk: what is left 120 s on');
  assert.equal(leastSun(day(0.3)), 0, 'evening falls inside the 120 s');
  assert.equal(leastSun(day(0.2)), 0, 'a short night inside the 120 s');
  assert.ok(Math.abs(leastSun(day(0.3), 0.3, 25) - (0.45 - 0.36) / 0.2) < 1e-9, 'dusk');
  assert.equal(leastSun(day(0.5)), 0);
  assert.ok(Math.abs(leastSun(day(0.65)) - 0.5) < 1e-9, 'dawn');
});

test('noon of the live base: 20 lasers are allowed; at night the wait for the sun is named', () => {
  const p = { satisfaction: 1, steady: 55.8e6, solar: 32e6, demand: 29e6, stored: 0, day: day(0) };
  assert.equal(Math.round(lowestSolar(p) / 1e5), 259);
  const have = { lasers: 20, poles: 28, packs: 20, robots: 41, watts: lastingWatts(p, 350), each: LASER_WATTS };
  assert.deepEqual(lacking(20, 14, 'medium-electric-pole', 0, have, { chest: 'the chest' }), []);
  const night = { ...p, solar: 0, peak: 32e6, day: day(0.5) }, sun = (s: number) => sunAfter(night, s);
  assert.deepEqual(sun(20e6), { minutes: 2, watts: 32e6 });
  assert.equal(sun(33e6), null, 'not even full sun covers it');
  assert.equal(sunAfter({ ...night, peak: undefined }, 1e6), null, 'panels unknown');
  assert.match(lacking(20, 14, 'medium-electric-pole', 0, { ...have, watts: 4e6, sun }, { chest: 'the chest' })[0]!, /: wait about 2 minutes, the sun then brings 32 MW$/);
  assert.match(lacking(40, 14, 'medium-electric-pole', 0, { ...have, lasers: 40, packs: 40, watts: 4e6, sun }, { chest: 'the chest' })[0]!, /add generators first$/);
});

test('power that lasts: without the time of day no panel counts, the accumulators what is stored over the length of a strike', () => {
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

/** The nest of 25 December 2026: 13 spawners, 1 big, 4 medium and 1 small worm; one block for it would be 39 lasers. */
const STRONG: Enemy[] = [
  ...Array.from({ length: 13 }, (_, i) => ({ name: 'biter-spawner', x: 2 + (i % 5) * 7, y: -14 + Math.floor(i / 5) * 12, worm: false })),
  { name: 'big-worm-turret', x: 0, y: 0, worm: true, range: 38 }, { name: 'small-worm-turret', x: 30, y: 4, worm: true, range: 25 },
  ...[[-3, -12], [-2, 11], [16, -18], [18, 16]].map(([x, y]) => ({ name: 'medium-worm-turret', x: x!, y: y!, worm: true, range: 30 })),
];
test('the nest of 13 spawners gets a creep: the first block out of every worm\'s reach, each later one covered by the last, until none is left', () => {
  for (const kind of [SUB, MEDIUM]) for (const [sx, sy] of [[-1, 0], [0, 1]] as const) { // the roboport west and south
    const home = { x: 45 * sx, y: 45 * sy }, squares = [{ ...home, half: 55 }, { x: 0, y: 0, half: 55 }], { blocks, left } = creepWay({ nest: STRONG, all: STRONG, charged: [], home, squares, full: 39, kind });
    assert.ok(blocks.length >= 3, `${blocks.length} blocks`);
    assert.deepEqual(left, []);
    assert.equal(blocks[0]!.lasers.length, 30);
    // The store is asked up to the first block that reaches a worm: every block before it counts as idle, whatever spawners it reaches.
    const seen: { x: number; y: number }[] = [];
    let living = STRONG.filter((e) => e.worm);
    for (const b of blocks) {
      assert.equal(b.idle, living.length > 0 ? !living.some((w) => shotAt(b.lasers, w)) : b.idle);
      seen.push(...b.lasers);
      living = living.filter((w) => !shotAt(seen, w));
    }
    for (const p of [...blocks[0]!.lasers, ...blocks[0]!.poles]) for (const w of STRONG) if (w.worm) assert.ok(dist(p, w) >= w.range! + 2);
    for (let i = 1; i < blocks.length; i++) {
      const b = blocks[i]!, last = blocks[i - 1]!.lasers, before = blocks.slice(0, i).flatMap((q) => q.lasers);
      assert.ok(b.lasers.length >= 4 && b.lasers.length <= 12);
      for (const l of b.lasers) assert.ok(before.filter((c) => dist(c, l) <= 16).length >= 4 && last.some((c) => dist(c, l) <= 16), `${kind.name} step ${i + 1}`);
      for (const l of b.lasers) assert.ok(b.poles.some((p) => Math.max(Math.abs(p.x - l.x), Math.abs(p.y - l.y)) <= kind.supply + 1), 'fed by the poles of its own block');
      assert.ok(Math.min(...b.lasers.flatMap((l) => before.map((c) => dist(c, l)))) >= 2, 'nothing overlaps');
    }
  }
});

test('the square of the roboport ends: the way stops there, and the next roboport goes behind the front, inside the square and out of reach', () => {
  const home = { x: -60, y: 0 }, squares = [{ ...home, half: 40 }], { blocks, left } = creepWay({ nest: STRONG, all: STRONG, charged: [], home, squares, full: 39, kind: SUB });
  assert.ok(blocks.length >= 1 && left.length > 0);
  const spots = nextPorts(blocks.at(-1)!.lasers, left, home, squares);
  assert.ok(spots.length > 0);
  for (const p of spots) assert.ok(Math.abs(p.x - home.x) <= 38 && left.every((e) => dist(p, e) >= (e.worm ? e.range! + 4 : 35)));
});

test('a step: no nearer than 12 tiles to a worm, none without cover, 4 to 12 lasers by the size of the nest', () => {
  assert.deepEqual([stepLasers(8), stepLasers(12), stepLasers(13), stepLasers(36), stepLasers(39)], [4, 4, 5, 12, 12]);
  const target = [{ name: 'medium-worm-turret', x: 0, y: 0, worm: true, range: 30 }], squares = [{ x: 0, y: 0, half: 100 }], row = (x: number) => [-3, 0, 3, 6].map((y) => ({ x, y }));
  const near = ahead(target, target, row(-22), squares, 4, SUB);
  assert.ok(near.length && near.every((b) => b.lasers.every((l) => dist(l, target[0]!) >= 12)));
  assert.equal(ahead(target, target, [], squares, 4, SUB).length, 0);
  assert.deepEqual([shotAt(row(-22), target[0]!), shotAt(row(-25), target[0]!)], [true, false]);
});

test('a roboport is worth it from exactly 15 tiles nearer to the nest than the best one that stands; a block on its own steps at least 8 forward', () => {
  const nest = [foe('small-worm-turret', 0, 0)], ports = [{ x: -60, y: 0 }, { x: -90, y: 0 }];
  assert.deepEqual(nearerPorts([{ x: -45, y: 0 }, { x: -45.1, y: 0 }, { x: -44, y: 0 }], ports, nest), [{ x: -45, y: 0 }, { x: -44, y: 0 }]);
  const square = [{ x: -40, y: 0, half: 55 }], first = outside(nest, nest, ports[0]!, square, 9, SUB), near = Math.min(...first[0]!.lasers.map((l) => dist(l, nest[0]!)));
  const go = (front: number) => onward(nest, nest, [{ x: -front, y: 0 }], ports[0]!, square, 4, SUB);
  assert.ok(go(near + 8).some((b) => b.alone && b.lasers.length === 6), 'never weaker than a guard');
  assert.ok(go(near + 8).every((b) => b.lasers.every((l) => dist(l, nest[0]!) >= reachOf(nest[0]!) + 2) && Math.min(...b.lasers.map((l) => dist(l, nest[0]!))) <= near));
  assert.deepEqual(go(Math.min(...go(100).map((b) => Math.min(...b.lasers.map((l) => dist(l, nest[0]!))))) + 7.9), []);
});

const haveOf = (watts: number, each = 1.2e6 * 3.2) => ({ lasers: 20, poles: 28, packs: 20, robots: 41, watts, each });
const short = (watts: number, each?: number, sun?: (w: number) => { minutes: number; watts: number } | null) => lacking(20, 14, 'medium-electric-pole', 0, { ...haveOf(watts, each), ...(sun ? { sun } : {}) }, { chest: 'the chest' });
const clock = (daytime: number) => ({ daytime, dusk: 0.25, evening: 0.45, morning: 0.55, dawn: 0.75, ticks_per_day: 25000 });

test('power for a strike: at noon with full accumulators 20 lasers of 76.8 MW are fed, although not over 350 s without pause', () => {
  const p = { satisfaction: 1, steady: 69e6, solar: 42e6, demand: 67e6, stored: 1165e6, day: clock(0.9) };
  assert.ok(lastingWatts(p, 350) < 76.8e6);
  assert.deepEqual(short(fireWatts(p, 350)), []);
});

test('power for a strike: by night with 300 MJ and 10 MW to spare it is refused, and the wait for the sun is true', () => {
  const p = { satisfaction: 1, steady: 30e6, solar: 0, demand: 20e6, stored: 300e6, day: clock(0.5) };
  assert.equal(fireWatts(p, 350), 20e6);
  const say = (peak: number) => short(fireWatts(p, 350), undefined, (w) => sunFor({ ...p, peak }, 350, w))[0]!;
  assert.match(say(42e6), /^56\.8 MW power \(the network can feed 20 MW of them, 20 lasers draw 76\.8 MW while they fire\): add generators first$/);
  assert.match(say(100e6), /: wait about \d+ minutes, the sun then brings 100 MW$/);
  const sun = sunFor({ ...p, peak: 100e6 }, 350, 56.8e6)!;
  assert.ok(fireWatts({ ...p, solar: 100e6, day: clock(0.5 + (sun.minutes * 3600) / 25000) }, 350) >= 76.8e6);
  // A base that lives off its accumulators has none left by sunrise: they do not count towards the wait.
  assert.equal(sunFor({ ...p, steady: 10e6, peak: 80e6 }, 350, 76.8e6 - fireWatts({ ...p, steady: 10e6 }, 350)), null);
  assert.equal(fireWatts({ ...p, steady: 20e6, stored: 0 }, 350), 0, 'no margin, empty accumulators');
});

test('power for a strike without accumulators: the spare of the generators has to cover the full draw, exactly that is enough', () => {
  const p = { satisfaction: 1, steady: 100e6, solar: 0, demand: 23.2e6, stored: 0 };
  assert.deepEqual(short(fireWatts(p, 350)), []);
  assert.equal(short(fireWatts({ ...p, demand: 23.3e6 }, 350)).length, 1);
});

test('power for a strike, the boundary of each condition: the full draw for 30 s, and half of it over the strike', () => {
  const burst = { satisfaction: 1, steady: 10e6, solar: 0, demand: 0, stored: 300e6 };
  assert.deepEqual(short(fireWatts(burst, 350), 1e6), []);
  assert.equal(short(fireWatts({ ...burst, stored: 299e6 }, 350), 1e6).length, 1);
  const lasting = { ...burst, steady: 0, stored: 3500e6 };
  assert.equal(fireWatts(lasting, 350), 20e6);
  assert.deepEqual(short(fireWatts(lasting, 350), 1e6), []);
  assert.equal(short(fireWatts({ ...lasting, stored: 3499e6 }, 350), 1e6).length, 1);
});
