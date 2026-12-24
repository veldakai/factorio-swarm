// tank_nest over a fake world: size and needs, where the block goes (every known nest counts), when the tank goes back, and how a
// call ends: cleared, out of shells, hurt, asked to end, the tank lost, a sense that throws. Nothing is left pressed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { afterwards, candidates, CROWD_BACK, FAR_TARGET, findSite, fitBlock, cellsOf, goBack, HOME_SECONDS, homeward, lacking, lanesOf, LARGE_SECONDS, loadOf, MAX_SECONDS, MOST, turretsFor, secondsFor, fuelPlan, needs, refuses, slack, SPITTERS_BACK, STANDS, tankNest, TURRETS, WAY_CROWD, type Moves, type TankNestOptions } from '../../src/routines/tank-nest.ts';
import type { Nest } from '../../src/routines/clear-nest.ts';
import { TANK } from '../../src/drive-path.ts';
import { Cancelled } from '../../src/cancel.ts';
import { MAGAZINE, SHELL, type Foe, type Sight, type TankState } from '../../src/tank.ts';
import { aside, behindOf, clearOf, HALF, inside, lanesTo, loopIn, TURN_AT } from '../../src/routines/tank-room.ts';
import { BLOCK } from '../../src/wayfind.ts';

type Pos = { x: number; y: number };
const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
const land = (solid: (x: number, y: number) => boolean = () => false) => async (bx: number, by: number) => {
  let out = '';
  for (let k = 0; k < BLOCK * BLOCK; k++) out += solid(bx * BLOCK + (k % BLOCK), by * BLOCK + Math.floor(k / BLOCK)) ? '1' : '0';
  return out;
};
const nestAt = (x: number, y: number, n: number, name?: string): Nest[] => Array.from({ length: n }, (_, i) => ({ x: x + (i % 3) * 6, y: y + Math.floor(i / 3) * 6, worm: i % 2 === 1, ...(i % 2 && name ? { name } : {}) }));

test('the size: 30 together are taken, 31 are not, a behemoth worm never', () => {
  assert.equal(refuses(nestAt(0, 0, MOST)), undefined);
  assert.match(refuses(nestAt(0, 0, MOST + 1))!, /too big: 16 spawners and 15 worms, 31 together; .*30 is the limit/);
  assert.equal(refuses(nestAt(0, 0, 4, 'big-worm-turret')), undefined);
  assert.match(refuses(nestAt(0, 0, 4, 'behemoth-worm-turret'))!, /too strong: a behemoth-worm-turret/);
});

test('needs: the full kit from 7 on; what is lacking is named, what the tank holds and the standing block count', () => {
  assert.deepEqual(needs(nestAt(0, 0, 8)), { shells: 50, magazines: 800, turrets: 20, packs: 30 });
  assert.deepEqual(needs(nestAt(0, 0, 6)), { shells: 20, magazines: 500, turrets: 20, packs: 15 });
  const all = [{ name: SHELL, count: 10 }, { name: MAGAZINE, count: 400 }, { name: 'gun-turret', count: 20 }, { name: 'repair-pack', count: 15 }];
  const tank = { where: 'seat' as const, fuel: 60, shells: 10, magazines: 100 };
  assert.deepEqual(lacking(needs(nestAt(0, 0, 6)), { inventory: all, armour: 'heavy-armor', tank }), []);
  const l = lacking(needs(nestAt(0, 0, 6)), { inventory: all.slice(0, 1), armour: 'light-armor', tank: null });
  for (const re of [/a tank within 50 tiles/, /10 more cannon-shell/, /20 more gun-turret/, /500 more piercing/, /15 more repair-pack/, /fuel/, /heavy-armor or better/]) assert.ok(l.some((x) => re.test(x)), String(re));
  assert.deepEqual(lacking(needs(nestAt(0, 0, 8)), { inventory: all.filter((i) => i.name !== 'gun-turret'), armour: 'heavy-armor', tank, standing: 12 }, true), []);
});

test('the block keeps 58 tiles from every known nest, 55 and more from a big worm, and the first target within 82', () => {
  const nest = nestAt(0, 0, 6), other = nestAt(110, 0, 4);
  const l = candidates({ x: -200, y: 0 }, nest, [...nest, ...other]);
  assert.ok(l.length > 20);
  for (const p of l) { assert.ok([...nest, ...other].every((n) => dist(n, p) >= 58), JSON.stringify(p)); assert.ok(Math.min(...nest.map((n) => dist(n, p))) <= FAR_TARGET); }
  assert.equal(slack({ x: 60, y: 0 }, [{ x: 0, y: 0, worm: true, name: 'behemoth-worm-turret' }]), 60 - 65);
  assert.equal(slack({ x: 60, y: 0 }, [{ x: 0, y: 0, worm: true, name: 'big-worm-turret' }]), 2);
});

test('a lane and 20 turrets on free ground; one tree in the lane or too many beside it: no block there', async () => {
  const b = (await fitBlock(cellsOf(land()), { x: 100.4, y: 50.2 }, { x: 1, y: 0 }))!;
  assert.equal(b.spots.length, TURRETS);
  assert.ok(b.spots.every((p) => Math.abs(p.y - 50) >= 4 && dist(p, b.centre) <= 8.3 && Number.isInteger(p.x)));
  assert.equal(new Set(b.spots.map((p) => p.x + ',' + p.y)).size, TURRETS);
  for (const [i, p] of b.spots.entries()) for (const q of b.spots.slice(i + 1)) assert.ok(Math.abs(p.x - q.x) >= 2 || Math.abs(p.y - q.y) >= 2, 'two on one place');
  assert.deepEqual(b.wait, { x: 100 + STANDS[0]!, y: 50 }, 'it waits between its turrets');
  assert.equal(await fitBlock(cellsOf(land((x, y) => x === 102 && y === 51)), { x: 100, y: 50 }, { x: 1, y: 0 }), undefined);
  assert.equal(await fitBlock(cellsOf(land((_, y) => y < 47)), { x: 100, y: 50 }, { x: 1, y: 0 }), undefined);
  assert.equal(await fitBlock(cellsOf(land((x, y) => x === 87 && y === 50)), { x: 100, y: 50 }, { x: 1, y: 0 }), undefined, 'a tree on the last stand');
});

test('no place keeps off all the nests: the one that has to go first is named', async () => {
  const nest = nestAt(0, 0, 4), ring = Array.from({ length: 12 }, (_, i) => nestAt(Math.cos(i * Math.PI / 6) * 95, Math.sin(i * Math.PI / 6) * 95, 1)).flat();
  const r = await findSite(land(), { x: -300, y: 0 }, nest, [...nest, ...ring]);
  assert.ok(!r.ok && r.first && /has to go first/.test(r.reason), JSON.stringify(r));
  const free = await findSite(land(), { x: -300, y: 0 }, nest, nest);
  assert.ok(free.ok && free.off >= 58 && free.off <= 70, JSON.stringify(free.ok || free.reason));
  const wood = await findSite(land((x, y) => (x * 7 + y * 13) % 5 === 0 && Math.hypot(x + 300, y) > 20), { x: -300, y: 0 }, nest, nest);
  assert.ok(!wood.ok && /no free ground/.test(wood.reason));
});

const foe = (x: number, y: number, name = 'medium-biter', kind = 'unit'): Foe => ({ x, y, name, kind, distance: Math.hypot(x, y) });
test('back to the turrets: 6 biters at 24 tiles, not 5, not 6 at 24.1; under 70 % health, not at 70 %', () => {
  const s = (n: number, d: number, health = 2000) => ({ position: { x: 0, y: 0 }, health, maxHealth: 2000, foes: [...Array.from({ length: n }, () => foe(d, 0)), foe(10, 0, 'biter-spawner', 'unit-spawner')] });
  assert.match(goBack(s(CROWD_BACK, 24))!, /6 biters/);
  assert.equal(goBack(s(CROWD_BACK - 1, 24)), undefined);
  assert.equal(goBack(s(CROWD_BACK, 24.1)), undefined);
  assert.equal(goBack(s(0, 0, 1400)), undefined);
  assert.match(goBack(s(0, 0, 1399))!, /health 70 %/);
});

test('3 spitters within 20 tiles send it back, not 2', () => {
  const s = (n: number) => ({ position: { x: 0, y: 0 }, health: 2000, maxHealth: 2000, foes: Array.from({ length: n }, () => foe(20, 0, 'big-spitter')) });
  assert.match(goBack(s(SPITTERS_BACK))!, /3 spitters within 20/);
  assert.equal(goBack(s(SPITTERS_BACK - 1)), undefined);
});

const all = { x0: -150, y0: -150, x1: 150, y1: 150 };
test('a lane is free 9 tiles to either side; the loop in it turns 28 tiles from the target, stays in it and does not stop before home', async () => {
  const clear = await clearOf(land(), all), from = { x: 77, y: 0 }, lane = lanesTo(clear, from, { x: 0, y: 0 }, [])[0]!;
  assert.ok(Math.abs(Math.hypot(lane.to.x, lane.to.y) - TURN_AT) < 0.01 && lane.half >= HALF);
  const gate = { x: 85, y: 0 }, home = { x: 97, y: 0 };
  for (const dir of [1, -1] as const) {
    const way = loopIn(lane, home, gate, home, dir, clear);
    assert.ok(way.slice(0, -3).every((p) => p.v > 2.5), 'it slows to a stand on the way');
    const near = Math.min(...way.map((p) => Math.hypot(p.x, p.y)));
    assert.ok(near >= 26 && near < 29 && dist(way.at(-1)!, home) < 0.1, String(near));
    assert.ok(way.filter((p) => p.x < 77).every((p) => aside(lane, p) <= 7));
    for (let i = 1; i < way.length; i++) assert.ok(way[i - 1]!.v ** 2 <= way[i]!.v ** 2 + 2 * TANK.brake * dist(way[i - 1]!, way[i]!) + 0.01);
  }
  assert.equal(TANK.brake, 5);
});

test('a lane beside water 8 tiles off is no lane, 9 tiles off it is; another side is taken', async () => {
  for (const [y, ok] of [[8, false], [9, true]] as const) {
    const clear = await clearOf(land((_, b) => b === y), all);
    assert.equal(lanesTo(clear, { x: 77, y: 0 }, { x: 0, y: 0 }, []).some((l) => Math.abs(l.to.y) < 0.1 && l.half >= HALF), ok);
  }
});

test('turning for home stays in the lane: from the outer track towards the middle; where there is no room it goes on', async () => {
  const clear = await clearOf(land(), all), lane = { from: { x: 77, y: 0 }, to: { x: 32, y: 0 } }, o = { lane, gate: { x: 85, y: 0 }, clear }, home = { x: 97, y: 0 };
  const way = homeward({ name: 'tank', speed: 6, position: { x: 60, y: 6 }, heading: -Math.PI / 2 }, home, o)!;
  assert.ok(way && way.every((p) => p.x > 77 || aside(lane, p) <= HALF) && dist(way.at(-1)!, home) < 0.1);
  assert.equal(homeward({ name: 'tank', speed: 6, position: { x: 92, y: 0 }, heading: -Math.PI / 2 }, home, o), undefined, 'between its turrets it does not turn');
  const read = inside(land(), lane, home, o.gate), cell = cellsOf(read);
  assert.deepEqual([await cell(50, 0), await cell(50, 12), await cell(20, 0)], ['0', '1', '1'], 'outside the lane all is closed for the way back');
});

test('no side with room: told with the side that came nearest, before anything is loaded or moved; a shore on one side sends the block to another', async () => {
  // Water in stripes: room for the block here and there, none for a lane.
  const stripes = (x: number, y: number) => Math.hypot(x, y) < 52 && Math.abs(y) % 12 === 0;
  const { w, go } = world({}, () => ({ ground: land(stripes) })), r = await go();
  assert.ok(!r.ok && !r.seated && /no side of the nest has room for a tank to turn .*side comes nearest, with a block at .* tiles wide at/.test(r.reason!), JSON.stringify(r));
  assert.ok(r.nearest && r.nearest.half < HALF && /^(north|south|east|west)/.test(r.nearest.side));
  assert.deepEqual(w.log, []);
  const dry = await world({}, () => ({ ground: land(stripes) })).go({ dryRun: true });
  assert.match(dry.advice!, /^not now: no side of the nest has room/);
  const nest = nestAt(0, 0, 4), shore = await findSite(land((x) => x < -20), { x: -10, y: -150 }, nest, nest);
  assert.ok(shore.ok && shore.block.centre.x > -20 && shore.reaches === 4, JSON.stringify(shore.ok || shore.reason));
  const clear = await clearOf(land((x) => x < -20), all);
  for (const n of nest) assert.ok(lanesOf(clear, shore.block, n, nest, nest)[0]!.half >= HALF);
});

test('a side with room behind a way of over 250 tiles: not driven, drive_to is named; a crowd on the way with no turrets down: back where it came from', async () => {
  const far = world({ at: { x: -340, y: 0 } }), r = await far.go();
  assert.ok(!r.ok && !r.seated && /the way to the side with room is \d+ tiles, more than the 250/.test(r.reason!) && /^drive_to -?\d+, -?\d+ with the tank, then the same call/.test(r.next!), JSON.stringify(r));
  assert.deepEqual(far.w.log, []);
  for (const [n, turned] of [[WAY_CROWD, true], [WAY_CROWD - 1, false]] as const) {
    const to: Pos[] = [], c = world({}, (w) => ({ drive: async (p, o) => { to.push(p); w.at = { ...p }; if (to.length === 1) { w.biters = Array.from({ length: n }, () => foe(p.x + 5, p.y)); if (await o.until?.()) { w.biters = []; return { ...OUT, ok: true, ended: true, position: w.at, health: 2000, rounds: { cannon: 0, 'machine gun': 0 } }; } w.biters = []; } return { ...OUT, position: w.at, health: 2000, rounds: { cannon: 0, 'machine gun': 0 } }; } })), q = await c.go();
    assert.equal(!q.ok && /10 biters came at the tank on the way/.test(q.reason ?? ''), turned, JSON.stringify(q));
    if (turned) { assert.deepEqual(to[1], { x: -200, y: 0 }); assert.equal(c.w.turrets.length, 0); }
  }
});

test('the best places lie together behind a wall no tank gets round: another side of the nest is taken', async () => {
  const wall = (x: number, y: number) => (x === -82 && Math.abs(y) <= 32) || (x >= -82 && x < -24 && Math.abs(y) === 32), nest = nestAt(0, 0, 4), from = { x: -100, y: 0 };
  const shut = (p: Pos) => p.x > -82 && p.x < -24 && Math.abs(p.y) < 32;
  assert.ok(candidates(from, nest, nest).slice(0, 6).every(shut));
  const r = await findSite(land(wall), from, nest, nest);
  assert.ok(r.ok && !shut(r.block.centre) && r.reaches === 4, JSON.stringify(r.ok || r));
});

test('the tank comes to a stand beside the place, where no block fits: it drives there again, and the place is only given up after three times', async () => {
  const valley = land((x, y) => x < -25 && Math.abs(y + 0.5) > 11);
  for (const [misses, cleared] of [[1, true], [2, true], [9, false]] as const) {
    let n = 0;
    const c = world({ at: { x: -120, y: 0 } }, (w) => ({ ground: valley, drive: async (to, o) => { w.at = o.off && ++n <= misses ? { x: to.x, y: to.y + (n % 2 ? 6 : -6) } : { ...to }; w.clock += 3000; return { ...STOOD, position: w.at }; } })), said: string[] = [], r = await c.go({ note: (l) => said.push(l) });
    assert.equal(said.filter((l) => /takes no block/.test(l)).length, Math.min(misses, 3), said.join('\n'));
    assert.equal(r.cleared, cleared, JSON.stringify([misses, n, r]));
    if (!cleared) assert.equal(c.w.turrets.length, 0);
  }
});

test('the view is made wide again before the turrets go down, and restored as often', async () => {
  let wide = 0, back = 0, atPlace = 0;
  const c = world({}, (w) => ({ wide: async () => { wide++; return async () => { back++; }; }, place: async (q) => { atPlace ||= wide; w.turrets.push(q); w.bag['gun-turret']!--; return { ok: true }; } })), r = await c.go();
  assert.ok(r.cleared && atPlace === 2 && back === wide, JSON.stringify({ wide, back, atPlace }));
});

test('between the turrets: acid on the tank sends it to the next stand, and at the last one it stays', async () => {
  let hits = 0;
  const c = world({}, (w) => ({
    sweep: async (_l, home, o) => { w.at = o.lane.to; w.nests = w.nests.slice(1); w.shells--; await o.back(); w.at = home; if (hits < 1) w.biters = [{ ...foe(w.at.x + 15, w.at.y, 'big-spitter'), distance: 15 }]; return { ...OUT, position: w.at, health: 2000, rounds: { cannon: 1, 'machine gun': 0 } }; },
    drive: async (to) => { w.at = { ...to }; w.log.push(`to ${to.x},${to.y}`); return { ...OUT, position: w.at, health: 2000, rounds: { cannon: 0, 'machine gun': 0 } }; },
    fire: async (o) => {
      hits++;
      const s = { tick: 1, position: w.at, zoom: 0.3, density: 1, render_mode: 'game', half: { x: 75, y: 45 }, health: 1900, maxHealth: 2000, guns: [], own: [], foes: w.biters, acid: 1 };
      const wet = o.until!(s);
      if (hits > 3 || !wet) w.biters = [];
      return { ok: true, rounds: { cannon: 0, 'machine gun': 5 }, seconds: 1, health: 1900, maxHealth: 2000 };
    },
  }));
  const r = await c.go();
  assert.ok(r.cleared, JSON.stringify(r));
  assert.equal(hits, 3, 'shot from each stand, and to the end at the last');
});

// ---------- the whole call over a fake world ----------

type World = { nests: Nest[]; at: Pos; health: number; turrets: Pos[]; bag: Record<string, number>; shells: number; seated: boolean; log: string[]; released: number; biters: Foe[]; clock: number; /** So many looks from now on fail. */ blind: number; /** Magazines in the machine gun of the tank, and what lies in its trunk. */ mg: number; trunk: Record<string, number>; /** Turrets that show empty. */ dry: Pos[] };
const OUT = { ok: true, tiles: 10, seconds: 5, crashes: 0, maxHealth: 2000 };
function world(over: Partial<World> = {}, moves: (w: World) => Partial<Moves> = () => ({})) {
  const w: World = { nests: nestAt(0, 0, 4), at: { x: -200, y: 0 }, health: 2000, turrets: [], bag: { [SHELL]: 50, [MAGAZINE]: 800, 'gun-turret': 20, 'repair-pack': 30, coal: 50 }, shells: 0, seated: false, log: [], released: 0, biters: [], clock: 0, blind: 0, mg: 100, trunk: {}, dry: [], ...over };
  const tank = (): TankState | null => (w.seated ? { tick: 1, name: 'tank', position: w.at, seated: true, speed: 0, health: w.health, maxHealth: 2000, gun: 'cannon', fuel: [{ name: 'coal', count: 20 }], trunk: Object.entries(w.trunk).map(([name, count]) => ({ name, count })),
    guns: [{ slot: 1, gun: 'tank-cannon', ammo: w.shells ? SHELL : null, count: w.shells, rounds: w.shells }, { slot: 2, gun: 'tank-machine-gun', ammo: w.mg ? MAGAZINE : null, count: w.mg, rounds: w.mg * 10 }] } : null);
  const sight = (): Sight | null => (w.blind > 0 ? (w.blind--, null) : w.seated ? { tick: 1, position: w.at, zoom: 0.3, density: 1, render_mode: 'game', half: { x: 75, y: 45 }, health: w.health, maxHealth: 2000, guns: tank()!.guns, own: [],
    foes: [...w.nests.filter((n) => Math.abs(n.x - w.at.x) < 75 && Math.abs(n.y - w.at.y) < 45).map((n) => ({ ...foe(n.x, n.y, n.worm ? 'small-worm-turret' : 'biter-spawner', n.worm ? 'turret' : 'unit-spawner') })), ...w.biters] } : null);
  const rode = (more = {}) => ({ ...OUT, position: w.at, health: w.health, rounds: { cannon: 0, 'machine gun': 0 }, ...more });
  const m: Moves = {
    now: () => (w.clock += 20),
    me: async () => ({ position: w.at, inventory: Object.entries(w.bag).map(([name, count]) => ({ name, count })), armour: 'heavy-armor', health: 250 }),
    tank: async () => tank(), sight: async () => sight(), close: async () => w.biters.length, turrets: async () => w.turrets, empty: async () => w.dry, people: async () => [], ground: land(),
    parked: async () => [{ name: 'tank', position: w.at, dist: 2, fuel: 10 }], holds: async () => null,
    board: async () => { w.seated = true; w.log.push('board'); return undefined; },
    load: async (o) => { const n = Math.min(o.shells, w.bag[SHELL]!); w.bag[SHELL]! -= n; w.shells += n; return { ok: true, tank: tank()!, gave: {} }; },
    drive: async (to) => { w.at = { ...to }; w.clock += 3000; w.log.push('drive'); return rode(); },
    sweep: async (_l, home, o) => {
      w.log.push('sweep'); w.clock += 8000; w.at = o.lane.to;
      if (await o.back()) { w.at = home; return rode(); }
      w.nests = w.nests.slice(1); w.shells--;
      await o.back(); w.at = home;
      return rode({ rounds: { cannon: 1, 'machine gun': 20 } });
    },
    fire: async () => { w.biters = []; w.clock += 2000; return { ok: true, rounds: { cannon: 0, 'machine gun': 50 }, seconds: 2, health: w.health, maxHealth: 2000 }; },
    mend: async () => { w.log.push('mend'); w.health = 2000; return { ok: true, seated: true, health: 2000, maxHealth: 2000, packs: 2, seconds: 5 }; },
    place: async (q) => { w.turrets.push(q); w.bag['gun-turret']!--; return { ok: true }; },
    fill: async (l) => { w.log.push('fill ' + l.length); return { ok: true }; },
    pick: async (q) => { w.turrets = w.turrets.filter((t) => t !== q); w.bag['gun-turret']!++; return { ok: true }; },
    tidy: async () => {}, face: async () => {}, wide: async () => async () => { w.log.push('zoom back'); }, run: async () => { w.log.push('run'); }, release: async () => { w.released++; }, ...moves(w),
  };
  const go = (o: Partial<TankNestOptions> = {}) => tankNest({} as never, { target: { x: 0, y: 0 }, look: async () => ({ nests: w.nests, turrets: w.turrets }), ...o }, m);
  return { w, go };
}

test('cleared: block down and loaded once, a pass a target, the turrets back in the bag, what was killed is told', async () => {
  const { w, go } = world(), r = await go();
  assert.ok(r.ok && r.cleared, JSON.stringify(r));
  assert.equal(r.killed.length, 4);
  assert.deepEqual([w.turrets.length, w.bag['gun-turret'], r.turrets_lost, r.left_standing], [0, 20, 0, undefined]);
  assert.equal(w.log.filter((l) => l === 'fill 1').length, 20, 'each turret by itself');
  assert.ok(w.released > 0 && w.log.includes('zoom back'));
});

test('what the tank saw die and the map still has under fog does not come back', async () => {
  const c = world(), all = [...c.w.nests], r = await c.go({ look: async () => ({ nests: all, turrets: c.w.turrets }) });
  assert.ok(r.ok && r.cleared && r.killed.length === 4 && !r.left.length, JSON.stringify(r));
});

test('dry run: what stands there, the place, the way; nothing is moved', async () => {
  assert.ok(lacking(needs(nestAt(0, 0, 6)), { inventory: [{ name: 'solid-fuel', count: 19 }], armour: 'heavy-armor', tank: null }).some((l) => /60 coal, 20 solid-fuel or 3 rocket-fuel/.test(l)));
  const { w, go } = world({ bag: { [SHELL]: 5 } }), r = await go({ dryRun: true });
  assert.ok(r.ok && r.dry_run && r.block && r.way && r.lacking!.length > 2, JSON.stringify(r));
  assert.match(r.nest!, /2 spawners and 2 worms/);
  assert.deepEqual(w.log, []);
  const refused = await world({ bag: { [SHELL]: 5 } }).go();
  assert.ok(!refused.ok && /lacking: .*more cannon-shell/.test(refused.reason!));
});

test('under 40 % health, asked to end, out of time, no shells: back between the turrets, still seated, the block left for the next call', async () => {
  const hurt = world({}, (w) => ({ sweep: async (_l, home, o) => { w.health = 700; await o.back(); w.at = home; return { ...OUT, position: w.at, health: 700, rounds: { cannon: 0, 'machine gun': 0 } }; } }));
  const asked = world(), timed = world(), dry = world({ bag: { [SHELL]: 20, [MAGAZINE]: 800, 'gun-turret': 20, 'repair-pack': 30, coal: 50 } }, (w) => ({ sweep: async (_l, home) => { w.shells = 1; w.at = home; return { ...OUT, position: w.at, health: 2000, rounds: { cannon: 5, 'machine gun': 0 } }; } }));
  let n = 0;
  for (const [c, re, o] of [[hurt, /down to 35 % health/, {}], [asked, /a new order or a chat line/, { ask: async () => ++n > 3 }], [timed, /out of time/, { maxSeconds: 25 }], [dry, /shells are used up/, {}]] as const) {
    const r = await c.go(o);
    assert.ok(!r.ok && !r.cleared && r.seated, JSON.stringify(r));
    assert.match(r.reason!, re);
    assert.match(r.next!, /the same call goes on/);
    if (r.standing) assert.ok(dist(c.w.at, r.standing.centre) < 4, 'it stands between its turrets');
  }
});

test('a tank that comes with 35 % health is repaired before its first drive; where that fails the answer names repair_area and why, and nothing is driven', async () => {
  const c = world({ health: 700 }), r = await c.go();
  assert.ok(r.cleared, JSON.stringify(r));
  assert.ok(c.w.log.includes('mend') && c.w.log.indexOf('mend') < c.w.log.indexOf('drive'), c.w.log.join());
  const failing = { mend: async () => ({ ok: false, reason: 'no repair-pack left in your bag', seated: true, health: 700, maxHealth: 2000, packs: 0, seconds: 1 }) };
  const f = world({ health: 700 }, () => failing), no = await f.go();
  assert.match(no.reason!, /down to 35 % health/);
  assert.match(no.next!, /^repair the tank first \(here it was not: no repair-pack left in your bag\): repair-pack in your bag, nothing near, then repair_area at -200, 0 with radius 5; then the same call goes on from here$/);
  assert.ok(!f.w.log.includes('drive'));
  const near = world({ health: 700 }, () => ({ close: async () => 2 })), mob = await near.go();
  assert.match(mob.next!, /here it was not: enemies within 25 tiles\).*repair_area at/);
  assert.ok(!near.w.log.includes('mend'));
});

test('what is used up is named in what comes next', () => {
  for (const [why, next] of [['the cannon shells are used up', /^bring 20 cannon-shell or more in your bag, then/], ['the fuel is used up', /^bring 60 coal, 20 solid-fuel or 3 rocket-fuel in your bag/], ['only 5 of the turrets are left', /^bring 20 gun-turret in all in your bag/]] as const) {
    const a = afterwards(why);
    assert.ok(a.keep);
    assert.match(a.next, next);
  }
});

test('a repair under 85 % health, not from there on; never longer than 60 s nor than the call has left for getting home, and none with under 5 s', async () => {
  const run = async (health: number, maxSeconds?: number, slow = 0) => {
    const asked: { seconds: number; left: number }[] = [];
    const c = world({ health }, (w) => ({ mend: async (s) => { asked.push({ seconds: s, left: (maxSeconds ?? MAX_SECONDS) + HOME_SECONDS - w.clock / 1000 }); return { ok: true, seated: true, health: w.health, maxHealth: 2000, packs: 0, seconds: 0 }; },
      load: async () => { w.shells = 50; w.clock += slow * 1000; return { ok: true, tank: {} as TankState, gave: {} }; } }));
    await c.go(maxSeconds ? { maxSeconds } : {});
    return asked;
  };
  assert.equal((await run(1700)).length, 0);
  const all = await run(1699);
  assert.equal(all[0]!.seconds, 60);
  const late = await run(1000, 30, 40); // 50 s to the very end, 15 of them for getting out and in
  assert.equal(late[0]!.seconds, 34);
  for (const a of [...all, ...late]) assert.ok(a.seconds >= 5 && a.seconds <= a.left - 14.9, JSON.stringify(a));
  assert.equal((await run(1000, 30, 71)).length, 0);
});

test('a dry run far away with things lacking: those first, then drive_to; with the whole kit drive_to', async () => {
  const far = { at: { x: -500, y: 0 } }, r = await world({ ...far, bag: { [SHELL]: 5 } }).go({ dryRun: true });
  assert.match(r.advice!, /^get what is lacking first: 15 more cannon-shell .*20 more gun-turret.*Then drive_to -?\d+, -?\d+ with the tank, then the same call \(the way to the side with room is \d+ tiles/);
  assert.match((await world(far).go({ dryRun: true })).advice!, /^not now: the way to the side with room is .*: drive_to/);
  assert.match((await world({ bag: { [SHELL]: 5 } }).go({ dryRun: true })).advice!, /^get what is lacking first: 15 more cannon-shell/);
});

test('dry run: the time told includes 4 s for each turret that has to be put down', async () => {
  const c = world(), told = (r: { advice?: string }) => Number(/^go: about (\d+) seconds$/.exec(r.advice!)![1]);
  const r = await c.go({ dryRun: true });
  assert.equal(told(r), r.way!.seconds + 160 + 20 * 4);
  const some = c.w.turrets = r.block ? Array.from({ length: 12 }, (_, i) => ({ x: r.block!.x + 3 * i, y: r.block!.y })) : [];
  const again = await c.go({ dryRun: true, again: { centre: r.block!, front: { x: 1, y: 0 }, wait: r.block!, spots: some } as never });
  assert.equal(told(again), again.way!.seconds + 160 + 8 * 4);
});

test('called again: the block that stands is used, nothing is placed twice; when all is dead it is only picked up', async () => {
  const first = world(), r = await first.go({ maxSeconds: 25 });
  assert.ok(r.standing, JSON.stringify(r));
  first.w.log.length = 0;
  const again = await first.go({ again: r.standing! });
  assert.ok(again.ok && again.cleared, JSON.stringify(again));
  assert.ok(!first.w.log.some((l) => l.startsWith('fill')));
  assert.equal(first.w.bag['gun-turret'], 20);
});

test('a dry run over a block that stands names its turrets as the real run does, also when it advises against the attack', async () => {
  const c = world(), first = await c.go({ maxSeconds: 25 }), again = first.standing!;
  assert.equal(first.left_standing?.length, 20, JSON.stringify(first));
  for (const [nests, bag, advice] of [[c.w.nests, c.w.bag, /^go/], [c.w.nests, {}, /^get what is lacking first/], [[], {}, /./]] as const) {
    c.w.nests = [...nests]; c.w.bag = { ...bag }; c.w.log.length = 0;
    const r = await c.go({ dryRun: true, again });
    assert.ok(r.ok && r.dry_run, JSON.stringify(r));
    assert.match(r.advice!, advice);
    assert.deepEqual([r.left_standing, r.standing!.centre, c.w.log], [first.left_standing, again.centre, []]);
  }
  c.w.turrets = [];
  assert.equal((await c.go({ dryRun: true, again })).ok, false, 'no nest and no turret left');
});

const STOOD = { ...OUT, health: 2000, rounds: { cannon: 0, 'machine gun': 0 } };
test('a look that fails in a pass is made again; when none comes the tank drives home to its block, and the reason is told', async () => {
  const run = (fails: number) => world({}, (w) => ({ sweep: async (_l, home, o) => { w.blind = fails; w.at = o.lane.to; await o.back(); w.nests = w.nests.slice(1); await o.back(); w.at = home; return { ...STOOD, position: home }; } }));
  const once = await run(1).go();
  assert.ok(once.ok && once.cleared, JSON.stringify(once));
  const c = run(Infinity), r = await c.go();
  assert.match(r.reason!, /the screen could not be read/);
  assert.ok(dist(c.w.at, r.standing!.wait) < 1 && dist(r.standing!.wait, r.standing!.centre) < 4, `it stands at ${c.w.at.x},${c.w.at.y}`);
  assert.deepEqual([r.seated, r.left_standing!.length], [true, 20]);
  assert.match(r.next!, /between its turrets: the same call goes on/);
});

test('a map that does not open is tried three times, before anything is moved and at the place for the block', async () => {
  for (const [bad, cleared] of [[[1, 2], true], [[2, 3], true], [[1, 2, 3], false], [[2, 3, 4], false]] as const) {
    let n = 0;
    const c = world(), r = await c.go({ look: async () => { if ((bad as readonly number[]).includes(++n)) throw new Error('the map did not open'); return { nests: c.w.nests, turrets: c.w.turrets }; } });
    assert.equal(r.cleared, cleared, JSON.stringify(r));
    if (!cleared) assert.deepEqual([r.reason, r.next, c.w.turrets.length], ['the map did not open', bad[0] === 1 ? undefined : 'no turrets are down: the same call again', 0]);
  }
});

test('fuel: all kinds count by the seconds they drive, and as much of them is loaded as a call needs, a slot for each', async () => {
  const f = (o: Record<string, number>) => Object.entries(o).map(([name, count]) => ({ name, count }));
  assert.deepEqual(fuelPlan(f({ 'solid-fuel': 1, coal: 60 }), []), [{ name: 'coal', count: 50 }, { name: 'coal', count: 10 }]);
  assert.deepEqual(fuelPlan(f({ 'solid-fuel': 5, coal: 45 }), []), [{ name: 'coal', count: 45 }, { name: 'solid-fuel', count: 5 }]);
  assert.deepEqual(fuelPlan(f({ 'solid-fuel': 30, wood: 100 }), f({ wood: 3 })), [{ name: 'solid-fuel', count: 25 }], 'enough for a call in one slot');
  assert.deepEqual(fuelPlan(f({ coal: 20 }), f({ coal: 30 })), [{ name: 'coal', count: 50 }], 'what lies there counts');
  assert.deepEqual(fuelPlan([], []), []);
  let first: { name: string; count: number }[] | undefined;
  const { go } = world({ bag: { [SHELL]: 50, [MAGAZINE]: 800, 'gun-turret': 20, 'repair-pack': 30, 'solid-fuel': 1, coal: 60 } }, (w) => ({ tank: async () => null, parked: async () => [{ name: 'tank', position: w.at, dist: 2, fuel: 0 }], load: async (o) => { first ??= o.fuel; return { ok: false, reason: 'enough seen' }; } }));
  await go();
  assert.equal(first?.reduce((s, x) => s + (x.name === 'coal' ? x.count : 0), 0), 60);
});

test('the block moves: a turret that could not be picked up is named, not counted as lost', async () => {
  let stuck: Pos | undefined;
  const c = world({ at: { x: -120, y: 0 }, nests: [0, 38, 76, 114].map((x) => ({ x, y: 0, worm: false })) }, (w) => ({ pick: async (q) => { if ((stuck ??= q) === q) return { ok: false, reason: 'out of reach' }; w.turrets = w.turrets.filter((t) => t !== q); w.bag['gun-turret']!++; return { ok: true }; } }));
  c.w.bag['gun-turret'] = 21;
  const r = await c.go();
  assert.ok(r.cleared && c.w.log.filter((l) => l.startsWith('fill')).length === 40, JSON.stringify(r));
  assert.deepEqual([r.left_standing, r.turrets_lost], [[stuck], 0]);
  assert.match(r.next!, /pick up the 1 turrets/);
  assert.equal(r.standing, undefined, 'the block there is no more');
});

test('too few turrets down, or none loaded: they are picked up again and the next step is the same call; what stays is named', async () => {
  const few = world({}, (w) => ({ place: async (q) => { if (w.turrets.length >= 10) return { ok: false, reason: 'something is in the way' }; w.turrets.push(q); w.bag['gun-turret']!--; return { ok: true }; } })), empty = world({}, () => ({ fill: async () => ({ ok: false, reason: 'no more in your bag' }) }));
  for (const [c, reason, next] of [[few, /only 10 turrets could be put down/, /^the same call again, with 20 gun-turret/], [empty, /could not be loaded: no more/, /^the same call again, with 400 piercing-rounds-magazine/]] as const) {
    const r = await c.go();
    assert.match(r.reason!, reason);
    assert.match(r.next!, next);
    assert.deepEqual([c.w.turrets.length, c.w.bag['gun-turret'], r.left_standing], [0, 20, undefined]);
  }
  const stays = await world({}, () => ({ fill: async () => ({ ok: false, reason: 'x' }), pick: async () => ({ ok: false, reason: 'out of reach' }) })).go();
  assert.equal(stays.left_standing!.length, 2, 'the second that gets no magazines ends it');
  assert.match(stays.next!, /^pick up the 2 turrets in left_standing, then the same call again/);
});

test('one turret that takes no magazines is picked up again, the block goes on with the others', async () => {
  let n = 0;
  const c = world({}, () => ({ fill: async () => (++n === 5 ? { ok: false, reason: 'not selected' } : { ok: true }) })), r = await c.go();
  assert.ok(r.cleared, JSON.stringify(r));
  assert.deepEqual([n, c.w.turrets.length, c.w.bag['gun-turret'], r.turrets_lost], [20, 0, 20, 0]);
});

test('the call ends in the middle of putting turrets down (time, somebody waits, a stop, a failure): none stands empty', async () => {
  for (const [how, re] of [['time', /out of time/], ['ask', /somebody waits/], ['stop', /./], ['throw', /no answer/]] as const) {
    const full: Pos[] = [], c = world({}, (w) => ({
      place: async (q) => {
        if (w.turrets.length === 9) {
          if (how === 'stop') throw new Cancelled('shutdown');
          if (how === 'throw') throw new Error('no answer from the bridge');
          if (how === 'time') w.clock += MAX_SECONDS * 1000;
        }
        w.turrets.push(q); w.bag['gun-turret']!--; return { ok: true };
      },
      fill: async (l) => { full.push(...l); return { ok: true }; },
    }));
    const r = await c.go(how === 'ask' ? { ask: async () => c.w.turrets.length > 8 } : {});
    assert.match(r.reason!, re);
    assert.ok(c.w.turrets.length >= 9 && c.w.turrets.length < 20, String(c.w.turrets.length));
    assert.ok(c.w.turrets.every((q) => full.includes(q)), how);
    assert.equal(r.left_standing!.length, c.w.turrets.length);
  }
});

test('the trunk: its shells and magazines count for the need, parked or seated, come out for the call and are the last reserve', async () => {
  const state = (seated: boolean, shells: number, trunk: Record<string, number>): TankState => ({ tick: 1, name: 'tank', position: { x: -200, y: 0 }, seated, speed: 0, health: 2000, maxHealth: 2000, gun: 'cannon', fuel: [{ name: 'coal', count: 50 }], trunk: Object.entries(trunk).map(([name, count]) => ({ name, count })), guns: [{ slot: 1, gun: 'tank-cannon', ammo: SHELL, count: shells, rounds: shells }] });
  const bag = { 'gun-turret': 20, 'repair-pack': 15, coal: 20 }, full = { [SHELL]: 15, [MAGAZINE]: 500 };
  for (const seated of [true, false]) for (const [trunk, lack] of [[full, 0], [{ ...full, [SHELL]: 11 }, 0], [{ ...full, [SHELL]: 10 }, 1], [{ ...full, [MAGAZINE]: 499 }, 1]] as const) {
    const s = state(seated, 5, trunk), r = await world({ bag }, () => ({ tank: async () => (seated ? s : null), holds: async () => s })).go({ dryRun: true });
    assert.equal(r.lacking!.length, lack, JSON.stringify(r.lacking));
  }
  assert.deepEqual(loadOf([{ name: MAGAZINE, count: 100 }], state(true, 5, full), { shells: 100, magazines: 200, spare: 400 }), { shells: 20, magazines: 200, fuel: [{ name: 'coal', count: 50 }], unpack: { [SHELL]: 15, [MAGAZINE]: 600 } });
  const loads: { shells: number; unpack: Record<string, number> }[] = [];
  let inGun = 20, inTrunk = 10;
  const c = world({ bag: { ...bag, [SHELL]: 0, [MAGAZINE]: 800 } }, (w) => ({
    tank: async () => (w.seated ? state(true, inGun, { [SHELL]: inTrunk }) : null), holds: async () => state(false, inGun, { [SHELL]: inTrunk }),
    load: async (o) => { loads.push(o); if (loads.length > 1) { inGun += inTrunk; inTrunk = 0; } return { ok: true, gave: {} } as never; },
    sweep: async (_l, home, o) => { inGun = Math.max(2, inGun - 18); w.nests = w.nests.slice(1); w.at = o.lane.to; await o.back(); w.at = home; return { ...STOOD, position: home }; } }));
  const r = await c.go();
  assert.deepEqual([loads.length, loads[1]?.shells, loads[1]?.unpack[SHELL]], [2, 12, 10], JSON.stringify(loads));
  assert.match(r.reason ?? '', /shells are used up/, 'with none in the trunk either');
});

test('a nest that grew too big for a second call: refused, but the block that stands is fetched first, or named', async () => {
  const start = async () => { const c = world(), r = await c.go({ maxSeconds: 25 }); assert.equal(r.left_standing?.length, 20); c.w.nests = nestAt(0, 0, MOST + 1); c.w.log.length = 0; return { ...c, again: r.standing! }; };
  const a = await start(), r = await a.go({ again: a.again });
  assert.match(r.reason!, /too big/);
  assert.deepEqual([a.w.turrets.length, a.w.bag['gun-turret'], r.left_standing, a.w.log.includes('sweep')], [0, 20, undefined, false], JSON.stringify(r));
  const b = await start(), near = nestAt(b.again.centre.x + 30, b.again.centre.y, 3);
  b.w.nests = [...b.w.nests, ...near, ...nestAt(b.again.centre.x + 60 > 0 ? -25 : b.again.centre.x + 60, b.again.centre.y, 1)];
  const n = await b.go({ again: b.again });
  assert.ok(!n.ok && n.left_standing?.length === 20 && n.standing, JSON.stringify(n));
  assert.deepEqual(b.w.log, [], 'a nest beside the block: not driven into');
});

test('what a parked tank holds counts: its shells and magazines, and its fuel by what it drives, not by pieces', async () => {
  const holds = (fuel: number): TankState => ({ tick: 1, name: 'tank', position: { x: -200, y: 0 }, seated: false, speed: 0, health: 2000, maxHealth: 2000, gun: 'cannon', trunk: [], fuel: [{ name: 'solid-fuel', count: fuel }], guns: [{ slot: 1, gun: 'tank-cannon', ammo: SHELL, count: 20, rounds: 20 }, { slot: 2, gun: 'tank-machine-gun', ammo: MAGAZINE, count: 100, rounds: 1000 }] });
  const dry = async (fuel: number) => (await world({ bag: { [MAGAZINE]: 400, 'gun-turret': 20, 'repair-pack': 15 } }, (w) => ({ tank: async () => null, holds: async () => holds(fuel), parked: async () => [{ name: 'tank', position: w.at, dist: 2, fuel }] })).go({ dryRun: true })).lacking!;
  assert.deepEqual(await dry(20), []);
  assert.match((await dry(19)).join(), /^fuel for the tank/);
});

test('the way home has an end: with a tank that never arrives and biters that never go the call is over in 480 s, near its limit too', async () => {
  for (const biters of [[], [foe(-60, 5)]]) {
    const c = world({}, (w) => ({
      sweep: async (_l, _home, o) => { w.at = o.lane.to; w.clock += o.maxMs; w.biters = biters; return { ...STOOD, ok: false, reason: 'out of time', position: w.at }; },
      drive: async (to, o) => { if (w.log.includes('sweep over')) { w.clock += o.maxMs ?? 60_000; return { ...STOOD, ok: false, reason: 'out of time', position: w.at }; } w.at = { ...to }; w.clock += 3000; if (w.turrets.length) w.log.push('sweep over'); return { ...STOOD, position: w.at }; },
      fire: async (o) => { w.clock += o.maxMs ?? 30_000; return { ok: false, reason: 'out of time', rounds: { cannon: 0, 'machine gun': 50 }, seconds: 30, health: 2000, maxHealth: 2000 }; },
    }));
    const r = await c.go();
    assert.ok(!r.ok && c.w.clock <= (MAX_SECONDS + HOME_SECONDS + 5) * 1000, `${c.w.clock} ${JSON.stringify(r)}`);
    assert.equal(r.left_standing!.length, 20);
    assert.match(r.next!, /did not get back between its turrets: it stands at/);
  }
});

test('the tank lost: told, on foot to the turrets; a stop and a sense that throws end it with a reason and every key up', async () => {
  const lost = world({}, (w) => ({ sweep: async () => { w.seated = false; return { ...OUT, ok: false, reason: 'the vehicle was destroyed', lost: true, position: w.at, health: 0, rounds: { cannon: 0, 'machine gun': 0 } }; } }));
  const r = await lost.go();
  assert.ok(!r.ok && r.seated === false && /destroyed/.test(r.reason!) && lost.w.log.at(-1) !== 'mend' && lost.w.log.includes('run'), JSON.stringify(r));
  const stopped = world({}, () => ({ sweep: async () => { throw new Cancelled('shutdown'); } })), s = await stopped.go();
  assert.ok(!s.ok && s.interrupted === 'shutdown' && stopped.w.released > 0);
  const bad = world({}, () => ({ sweep: async () => { throw new Error('no answer from the bridge'); } })), b = await bad.go();
  assert.ok(!b.ok && /no answer/.test(b.reason!) && bad.w.released > 0);
});

test('fuel: filled up again between the turrets before it runs dry; with none in the bag the call ends there', async () => {
  const burn = (bag: Record<string, number>) => { let fuel = 60; return { ...world({ bag: { [SHELL]: 50, [MAGAZINE]: 800, 'gun-turret': 20, 'repair-pack': 30, ...bag } }, (w) => ({
    parked: async () => [{ name: 'tank', position: w.at, dist: 2, fuel }],
    tank: async () => (w.seated ? { tick: 1, name: 'tank', position: w.at, seated: true, speed: 0, health: 2000, maxHealth: 2000, gun: 'cannon', trunk: [], fuel: [{ name: 'coal', count: fuel }], guns: [{ slot: 1, gun: 'tank-cannon', ammo: SHELL, count: 20, rounds: 20 }] } : null),
    load: async (o) => { const n = o.fuel[0]?.count ?? 0; w.log.push('fuel ' + n); fuel = Math.max(fuel, n); return { ok: true, gave: {} } as never; },
    sweep: async (_l, home, o) => { fuel -= 50; w.nests = w.nests.slice(1); w.at = o.lane.to; await o.back(); w.at = home; return { ...OUT, position: home, health: 2000, rounds: { cannon: 1, 'machine gun': 0 } }; } })) }; };
  const full = burn({ coal: 100 }), r = await full.go();
  assert.ok(r.cleared, JSON.stringify(r));
  assert.ok(full.w.log.filter((l) => l === 'fuel 50').length >= 2, full.w.log.join());
  const dry = burn({}), d = await dry.go();
  assert.ok(!d.ok && d.seated && /fuel is used up/.test(d.reason!) && /^bring 60 coal, .* then the same call goes on/.test(d.next!), JSON.stringify(d));
});

/** A call in which the first pass leaves so many magazines in the machine gun and so many in the trunk; the bag gives all it has to the turrets. */
function spender(mg: number, trunk: number) {
  const loads: { magazines: number; unpack: Record<string, number> }[] = [];
  let first = true;
  const c = world({ seated: true, bag: { [SHELL]: 50, [MAGAZINE]: 400, 'gun-turret': 20, 'repair-pack': 30, coal: 50 } }, (w) => ({
    fill: async (l) => { w.bag[MAGAZINE]! -= 20 * l.length; return { ok: true }; },
    load: async (o) => { loads.push(o); const n = Math.max(0, Math.min(o.magazines - w.mg, w.trunk[MAGAZINE] ?? 0)); w.mg += n; w.trunk[MAGAZINE] = (w.trunk[MAGAZINE] ?? 0) - n; w.shells ||= 50; return { ok: true, tank: {} as TankState, gave: {} }; },
    sweep: async (_l, home, o) => { w.at = o.lane.to; if (first) { w.mg = mg; w.trunk[MAGAZINE] = trunk; } first = false; w.nests = w.nests.slice(1); await o.back(); w.at = home; return { ...STOOD, position: home, rounds: { cannon: 1, 'machine gun': 900 } }; } }));
  return { ...c, loads };
}
test('the machine gun under 5 magazines: loaded again between the turrets from the trunk and the call goes on; at 5 it is not', async () => {
  for (const [mg, times] of [[0, 2], [4, 2], [5, 1]] as const) {
    const c = spender(mg, 100), r = await c.go();
    assert.ok(r.ok && r.cleared, JSON.stringify(r));
    assert.equal(c.loads.length, times, `${mg} left`);
    if (times > 1) assert.deepEqual([c.loads[1]!.unpack[MAGAZINE], c.w.mg], [100 - mg, 100]);
  }
});

test('no magazines anywhere: the call ends with that, the block stays and what to bring is named', async () => {
  const c = spender(4, 0), r = await c.go();
  assert.deepEqual([r.ok, r.reason, r.left_standing?.length, c.w.turrets.length, !!r.standing], [false, 'the magazines are used up', 20, 20, true], JSON.stringify(r));
  assert.match(r.next!, /^bring 100 piercing-rounds-magazine or more for the tank and 20 for each empty turret in your bag, then the same call goes on/);
});

test('magazines that do not get into the machine gun: the call ends with that, not after 40 rounds of trying', async () => {
  let loads = 0;
  const f = world({ seated: true, mg: 0, trunk: { [MAGAZINE]: 100 } }, () => ({ load: async () => { loads++; f.w.shells = 50; return { ok: true, tank: {} as TankState, gave: {}, short: ['piercing-rounds-magazine: the window closed'] }; } })), r = await f.go();
  assert.equal(loads, 2);
  assert.match(r.reason!, /^the machine gun could not be loaded: piercing-rounds-magazine: the window closed/);
  assert.deepEqual([r.next, r.left_standing?.length], ['the same call goes on from here', 20]);
});

test('a machine gun that never fires: the call ends with its reason after at most one more pass, the block stays; an empty one is loaded instead', async () => {
  const SILENT = 'the machine gun does not fire, with 1000 rounds in it and big-spitter in reach: the keys were pressed anew 2 times';
  const mute = { ok: false, mute: true, rounds: { cannon: 0, 'machine gun': 0 }, seconds: 5, health: 2000, maxHealth: 2000 };
  for (const kills of [false, true]) {
    let sweeps = 0;
    const c = world({}, (w) => ({ fire: async () => ({ ...mute, reason: SILENT }),
      sweep: async (_l, home, o) => { sweeps++; w.at = o.lane.to; if (kills) w.nests = w.nests.slice(1); await o.back(); w.at = home; w.biters = [{ ...foe(home.x + 15, home.y, 'big-spitter'), distance: 15 }]; return { ...STOOD, position: home }; } })), r = await c.go();
    assert.deepEqual([r.ok, r.reason, r.next, r.left_standing?.length], [false, SILENT, 'the same call goes on from here', 20], JSON.stringify(r));
    assert.ok(sweeps <= 2, String(sweeps));
  }
  const way = world({}, (w) => ({ drive: async (to) => { w.at = { ...to }; w.biters = [foe(to.x + 10, to.y)]; return { ...STOOD, position: w.at }; }, fire: async () => ({ ...mute, reason: SILENT }) })), early = await way.go();
  assert.deepEqual([early.reason, early.next, way.w.turrets.length], [SILENT, 'the same call goes on from here', 0]);
  let bouts = 0;
  const dry = world({}, (w) => ({ fire: async () => { bouts++; w.biters = []; return { ...mute, empty: true, reason: 'no ammunition in the gun' }; },
    sweep: async (_l, home, o) => { w.at = o.lane.to; w.nests = w.nests.slice(1); await o.back(); w.at = home; w.biters = [{ ...foe(home.x + 15, home.y), distance: 15 }]; return { ...STOOD, position: home }; } })), e = await dry.go();
  assert.ok(e.cleared && bouts > 0, JSON.stringify(e));
});

test('called again with 5 of the 20 turrets empty: exactly those are filled, first out of the trunk; with magazines for 2 the other 3 are picked up', async () => {
  for (const [bag, trunk, filled] of [[400, 0, 5], [0, 100, 5], [40, 0, 2]] as const) {
    const full: Pos[] = [], c = world({}, (w) => ({
      fill: async (l) => { full.push(...l); w.bag[MAGAZINE]! -= 20 * l.length; w.dry = w.dry.filter((q) => !l.includes(q)); return { ok: true }; },
      load: async (o) => { const n = Math.min(o.unpack[MAGAZINE] ?? 0, w.trunk[MAGAZINE] ?? 0); if (n > 0) { w.trunk[MAGAZINE]! -= n; w.bag[MAGAZINE]! += n; } w.shells ||= 50; return { ok: true, tank: {} as TankState, gave: {} }; } }));
    const r = await c.go({ maxSeconds: 25 });
    assert.equal(r.left_standing?.length, 20);
    full.length = 0;
    const dry = c.w.dry = [1, 5, 9, 13, 17].map((i) => c.w.turrets[i]!), five = [...dry];
    c.w.bag[MAGAZINE] = bag; c.w.trunk = { [MAGAZINE]: trunk };
    const again = await c.go({ again: r.standing! });
    assert.ok(again.cleared, JSON.stringify(again));
    assert.equal(full.length, filled);
    assert.ok(full.every((q) => five.includes(q)) && new Set(full).size === filled);
    assert.deepEqual([c.w.bag['gun-turret'], again.turrets_lost], [20, 0]);
  }
});

test('magazines of turrets known to be empty do not count for the need', () => {
  const kit = { inventory: [{ name: SHELL, count: 10 }, { name: 'repair-pack', count: 15 }], armour: 'heavy-armor', tank: { where: 'seat' as const, fuel: 60 }, standing: 12 };
  assert.deepEqual(lacking(needs(nestAt(0, 0, 6)), { ...kit, empty: 7 }, true), []);
  assert.match(lacking(needs(nestAt(0, 0, 6)), { ...kit, empty: 8 }, true).join(), /^20 more piercing-rounds-magazine \(you have 80, need 100/);
});

// ---------- large nests: 40 turrets, the tank behind them ----------

test('three sizes: kits and turrets at exactly 8, 9, 14, 15 and 30; a block of an earlier call keeps its size', () => {
  assert.deepEqual(needs(nestAt(0, 0, 8)), { shells: 50, magazines: 800, turrets: 20, packs: 30 });
  assert.deepEqual(needs(nestAt(0, 0, 9)), { shells: 50, magazines: 1000, turrets: 20, packs: 40 });
  assert.deepEqual(needs(nestAt(0, 0, 14)), { shells: 50, magazines: 1000, turrets: 20, packs: 40 });
  assert.deepEqual(needs(nestAt(0, 0, 15)), { shells: 50, magazines: 1300, turrets: 40, packs: 50 });
  assert.deepEqual(needs(nestAt(0, 0, 30)), { shells: 50, magazines: 1300, turrets: 40, packs: 50 });
  assert.deepEqual(needs(nestAt(0, 0, 5), 29), needs(nestAt(0, 0, 29)));
  assert.deepEqual([turretsFor(14), turretsFor(15), secondsFor(14), secondsFor(15)], [20, 40, MAX_SECONDS, LARGE_SECONDS]);
});

const FRONT_EAST = { x: 1, y: 0 };
test('the block of 40: a lane 6 wide, every turret reached from one of three stops, the tank 24 behind the front', async () => {
  const b = (await fitBlock(cellsOf(land()), { x: 100, y: 50 }, FRONT_EAST, 40, 40))!;
  assert.equal(b.spots.length, 40);
  assert.equal(new Set(b.spots.map((p) => p.x + ',' + p.y)).size, 40);
  assert.ok(b.spots.every((p) => Math.abs(p.y - 50) >= 4 && [4, 0, -4].some((a) => dist(p, { x: 100 + a, y: 50 }) <= 8.3)));
  assert.equal(Math.max(...b.spots.map((p) => p.x)), 106, 'the front');
  assert.deepEqual([b.behind, b.wait], [-18, { x: 82, y: 50 }]);
  assert.equal((await fitBlock(cellsOf(land()), { x: 100, y: 50 }, FRONT_EAST))!.behind, undefined, 'a block for 20 small ones waits between');
});

test('the place behind: the nearest free one on the lane; none free, no block', async () => {
  const at = (a: number, s: number) => ({ x: 100 + a, y: 50 + s });
  assert.equal(await behindOf(cellsOf(land()), at, -18, -14, -12), -18);
  const tree = await behindOf(cellsOf(land((x, y) => x === 79 && y === 50)), at, -18, -14, -12);
  assert.ok(tree !== undefined && tree !== -18 && Math.abs(tree + 18) <= 6, String(tree));
  assert.equal(await behindOf(cellsOf(land((x) => x < 90)), at, -18, -14, -12), undefined);
  assert.equal(await fitBlock(cellsOf(land((x, y) => x < 86 && y === 50)), { x: 100, y: 50 }, FRONT_EAST, 40, 40), undefined);
});

const BIG = { [SHELL]: 60, [MAGAZINE]: 1300, 'gun-turret': 40, 'repair-pack': 50, coal: 50 };
const big = (more: (w: World) => Partial<Moves> = () => ({}), n = 24, over: Partial<World> = {}) =>
  world({ nests: nestAt(0, 0, n), bag: { ...BIG }, ...over }, more);

test('a nest of 24: 40 turrets placed from the stops, the passes come home behind the block, all picked up again', async () => {
  const homes: Pos[] = [];
  const c = big((w) => ({ sweep: async (_l, home, o) => { homes.push(home); w.at = o.lane.to; w.nests = w.nests.slice(1); w.shells--; await o.back(); w.at = home; return { ...OUT, position: w.at, health: w.health, rounds: { cannon: 1, 'machine gun': 0 } }; } }));
  let block: Pos | undefined;
  const r = await c.go({ note: (l) => { const m = /block at (-?\d+), (-?\d+)/.exec(l); if (m) block ??= { x: Number(m[1]), y: Number(m[2]) }; } });
  assert.ok(r.ok && r.cleared, JSON.stringify(r));
  assert.equal(c.w.log.filter((l) => l === 'fill 1').length, 40);
  assert.deepEqual([c.w.turrets.length, c.w.bag['gun-turret'], r.turrets_lost], [0, 40, 0]);
  assert.ok(homes.length >= 20 && block && homes.every((h) => dist(h, block!) > 14 && dist(h, block!) < 24), JSON.stringify([block, homes[0]]));
  assert.ok(dist(block!, { x: 0, y: 0 }) >= 60, 'the front keeps 58 tiles');
});

test('turrets that show empty are filled again between two passes when nothing is near; not picked up when no magazines are left', async () => {
  for (const [spare, filled] of [[true, 1], [false, 0]] as const) {
    let dried = false, after = 0;
    const c = big((w) => ({
      sweep: async (_l, home, o) => { w.at = o.lane.to; w.nests = w.nests.slice(1); w.shells--; await o.back(); w.at = home; if (!dried) { dried = true; w.dry = [w.turrets[3]!]; if (!spare) { w.bag[MAGAZINE] = 0; w.trunk = {}; } } return { ...OUT, position: w.at, health: 2000, rounds: { cannon: 1, 'machine gun': 0 } }; },
      fill: async (l) => { if (dried) after += w.dry.length; w.dry = []; w.log.push('fill ' + l.length); return { ok: true }; },
    }), 16);
    const r = await c.go();
    assert.ok(r.cleared, JSON.stringify(r));
    assert.equal(after, filled);
  }
});

test('more than half of the turrets gone, or under 40 % and not repaired: broke off for good, home, the turrets stay', async () => {
  for (const [left, broke] of [[19, true], [20, false]] as const) {
    const c = big((w) => ({ sweep: async (_l, home) => { w.turrets = w.turrets.slice(0, left); w.at = home; if (left === 20) w.nests = []; return { ...OUT, position: w.at, health: 2000, rounds: { cannon: 1, 'machine gun': 0 } }; } }));
    const r = await c.go();
    assert.equal(!!r.broke_off, broke, JSON.stringify(r));
    if (!broke) continue;
    assert.match(r.reason!, /^broke off for good: only 19 of the turrets are left/);
    assert.deepEqual([c.w.turrets.length, r.left_standing!.length, r.standing, c.w.at], [19, 19, undefined, { x: -200, y: 0 }]);
  }
  const hurt = big((w) => ({ sweep: async (_l, home, o) => { w.health = 700; await o.back(); w.at = home; return { ...OUT, position: w.at, health: 700, rounds: { cannon: 0, 'machine gun': 0 } }; }, mend: async () => ({ ok: false, reason: 'no repair-pack left', seated: true, health: 700, maxHealth: 2000, packs: 0, seconds: 1 }) }));
  const r = await hurt.go();
  assert.ok(r.broke_off && /down to 35 % health and could not be repaired \(no repair-pack left\)/.test(r.reason!), JSON.stringify(r));
  assert.deepEqual(hurt.w.at, { x: -200, y: 0 });
});

test('a large call ended while it placed turrets: the next one takes them up, puts 40 down and clears', async () => {
  let n = 0;
  const c = big(), first = await c.go({ ask: async () => c.w.turrets.length >= 12 && ++n > 0 });
  assert.ok(!first.cleared && first.standing && first.standing.placed === undefined && first.standing.of === 24, JSON.stringify(first));
  c.w.log.length = 0;
  const second = await c.go({ again: first.standing! });
  assert.ok(second.ok && second.cleared, JSON.stringify(second));
  assert.equal(c.w.log.filter((l) => l === 'fill 1').length, 40);
});

test('a nest of 6 that shows 16 on arrival: with 20 turrets in the bag none is placed; with 40 a block of 40 goes down', async () => {
  for (const [turrets, more] of [[20, false], [40, true]] as const) {
    let looks = 0;
    const c = world({ nests: nestAt(0, 0, 6), bag: { ...BIG, 'gun-turret': turrets } });
    const r = await c.go({ look: async () => { if (++looks === 2) c.w.nests = nestAt(0, 0, 16); return { nests: c.w.nests, turrets: c.w.turrets }; } });
    const fills = c.w.log.filter((l) => l === 'fill 1').length;
    if (more) assert.ok(r.cleared && fills === 40, JSON.stringify(r));
    else {
      assert.match(r.reason!, /^lacking: 20 more gun-turret/);
      assert.equal(r.next, 'bring what is lacking, then the same call');
      assert.equal(fills, 0);
    }
  }
});

test('a nest of 6 that shows 8 on arrival: as before; one that shows more than 30 is refused', async () => {
  for (const [n, re] of [[8, undefined], [MOST + 1, /^too big/]] as const) {
    let looks = 0;
    const c = world({ nests: nestAt(0, 0, 6) });
    const r = await c.go({ look: async () => { if (++looks === 2) c.w.nests = nestAt(0, 0, n); return { nests: c.w.nests, turrets: c.w.turrets }; } });
    if (!re) assert.ok(r.cleared && c.w.log.filter((l) => l === 'fill 1').length === 20, JSON.stringify(r));
    else { assert.match(r.reason!, re); assert.equal(c.w.turrets.length, 0); }
  }
});

test('interrupted with 32 of 40 turrets down: the next call uses them, and with 10 left it breaks off', async () => {
  let cut = false;
  const c = big((w) => ({ place: async (q) => { if (!cut && w.turrets.length === 32) { cut = true; throw new Cancelled('shutdown'); } w.turrets.push(q); w.bag['gun-turret']!--; return { ok: true }; }, sweep: async (_l, home) => { w.turrets = w.turrets.slice(0, 10); w.at = home; return { ...OUT, position: w.at, health: 2000, rounds: { cannon: 1, 'machine gun': 0 } }; } }));
  const first = await c.go();
  assert.ok(cut && first.standing?.placed === undefined && c.w.turrets.length === 32, JSON.stringify(first));
  const second = await c.go({ again: first.standing! });
  assert.ok(second.broke_off && /only 10 of the turrets are left/.test(second.reason!), JSON.stringify(second));
});

test('hurt to 55 % with enemies always near: above 8 the reason says so, at 8 it stays as it was', async () => {
  for (const [n, re] of [[12, /^enemies stay too near to repair the tank: at 55 % health/], [8, /trees, cliffs or water/]] as const) {
    const c = world({ nests: nestAt(0, 0, n), bag: { ...BIG }, health: 1100 }, (w) => ({ close: async () => 2,
      sweep: async (_l, home, o) => { w.at = o.lane.to; await o.back(); w.at = home; return { ...OUT, position: w.at, health: 1100, rounds: { cannon: 0, 'machine gun': 0 } }; } }));
    const r = await c.go();
    assert.match(r.reason!, re);
  }
});

test('a large call ended early leaves the tank behind its turrets, and the same call goes on from there to the end', async () => {
  const c = big(), first = await c.go({ maxSeconds: 200 });
  assert.ok(!first.cleared && /out of time/.test(first.reason!) && first.standing?.behind !== undefined, JSON.stringify(first));
  assert.equal(first.standing!.of, 24);
  assert.ok(dist(c.w.at, first.standing!.wait) < 4, 'behind the block');
  assert.equal(first.left_standing!.length, c.w.turrets.length);
  c.w.log.length = 0;
  const second = await c.go({ again: first.standing! });
  assert.ok(second.ok && second.cleared, JSON.stringify(second));
  assert.equal(c.w.log.filter((l) => l === 'fill 1').length, 0, 'no second block');
  assert.equal(c.w.turrets.length, 0);
});

const READY = { armour: 'heavy-armor', inventory: [{ name: MAGAZINE, count: 800 }, { name: 'gun-turret', count: 20 }, { name: 'repair-pack', count: 30 }] };
test('the shells are a wish: 42 and 40 of 50 go, 39 and 30 do not and the rest up to 50 is named', () => {
  const lack = (shells: number, going = false) => lacking(needs(nestAt(0, 0, 8)), { ...READY, tank: { where: 'parked', fuel: 60, shells } }, going);
  assert.deepEqual([lack(42), lack(40)], [[], []]);
  assert.deepEqual(lack(39), ['11 more cannon-shell (you have 39, need 50; 40 are enough to go)']);
  assert.match(lack(30).join(), /^20 more cannon-shell/);
  assert.match(lack(9, true).join(), /^1 more cannon-shell/, 'a call that goes on keeps its own least');
});

const FAR_TANK = { position: { x: -200, y: 100 }, holds: { fuel: [{ name: 'solid-fuel', count: 25 }], trunk: [{ name: 'gun-turret', count: 29 }, { name: MAGAZINE, count: 1910 }, { name: 'repair-pack', count: 30 }], guns: [{ slot: 1, gun: 'tank-cannon', ammo: SHELL, count: 42, rounds: 42 }] } };
const afoot = (bag: Record<string, number>, nests = nestAt(0, 0, 8)) => world({ bag, nests }, () => ({ tank: async () => null, parked: async () => [] }));

test('the own tank parked 100 tiles away: what it held is at hand, and the dry run says walk to it', async () => {
  const r = await afoot({}).go({ dryRun: true, away: FAR_TANK });
  assert.deepEqual(r.lacking, [], JSON.stringify(r));
  assert.deepEqual(r.tank, { where: 'away', x: -200, y: 100, tiles: 100, holds: { [SHELL]: 42, 'solid-fuel': 25, 'gun-turret': 29, [MAGAZINE]: 1910, 'repair-pack': 30 } });
  assert.match(r.advice!, /^first walk to your tank, it stands at -200, 100, 100 tiles from you; then the same call$/);
  const less = { ...FAR_TANK, holds: { ...FAR_TANK.holds, guns: [{ ...FAR_TANK.holds.guns[0]!, count: 30 }] } };
  const short = await afoot({}).go({ dryRun: true, away: less });
  assert.deepEqual(short.lacking, ['20 more cannon-shell (you have 30, need 50; 40 are enough to go)']);
  assert.match(short.advice!, /^get what is lacking first: 20 more/);
  assert.deepEqual((await afoot({ [SHELL]: 10 }).go({ dryRun: true, away: less })).lacking, [], 'bag and tank together');
});

test('the tank away: a call without dry_run moves nothing and says where to walk; one nobody looked into is walked to first; without any the tank is lacking', async () => {
  const c = afoot({}), r = await c.go({ away: FAR_TANK });
  assert.deepEqual([r.ok, r.next, c.w.log], [false, 'walk_to -200, 100, then the same call', []]);
  const blind = await afoot({}).go({ dryRun: true, away: { position: FAR_TANK.position } });
  assert.deepEqual([blind.lacking, /^first walk to your tank/.test(blind.advice!), blind.tank!.holds], [[], true, undefined]);
  assert.match((await afoot({}).go({ dryRun: true })).lacking!.join(), /^a tank within 50 tiles or in your bag/);
});

test('turrets, packs and fuel out of the trunk come into the bag for the call', () => {
  const t = { ...FAR_TANK.holds, fuel: [], trunk: [...FAR_TANK.holds.trunk, { name: 'coal', count: 50 }] } as unknown as TankState;
  const l = loadOf([], t, { shells: 100, magazines: 400, spare: 400, turrets: 20, packs: 30 });
  assert.deepEqual([l.unpack['gun-turret'], l.unpack['repair-pack'], l.unpack.coal, l.fuel], [20, 30, 50, [{ name: 'coal', count: 50 }]]);
  assert.equal(loadOf([], t, { shells: 100, magazines: 400, spare: 0, turrets: 0, packs: 0 }).unpack['gun-turret'], undefined);
});
