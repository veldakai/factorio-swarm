// Unit: ready layouts of platform_build (rig/data/platforms): what is in the way, holes, belts under empty space, how far it is,
// and the rockets that bring the rest. The calls themselves: platform-build.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { FOUNDATION, needs, normalize, type Entry } from '../../src/routines/platform-build.ts';
import { asteroidsOver, counts, due, gaps, holes, inTheWay, layoutNames, missing, mustBeEmpty, PACK_TILES, platesFeed, progress, readLayout, rockets, silent, silentText, stages, takesFromHub, type Layout } from '../../src/routines/platform-layout.ts';
import type { Proto, Surface, Thing } from '../../src/routines/platform-look.ts';
import { playbookPath } from '../../src/playbook-files.ts';

/** Width, height and kilograms on 2.1.28. */
const SIZES: Record<string, [number, number, number]> = {
  'assembling-machine-2': [3, 3, 20], 'asteroid-collector': [3, 3, 100], 'chemical-plant': [3, 3, 100], crusher: [2, 3, 100], 'electric-furnace': [3, 3, 20],
  'fast-inserter': [1, 1, 20], 'gun-turret': [2, 2, 20], inserter: [1, 1, 20], 'long-handed-inserter': [1, 1, 20], pipe: [1, 1, 5], 'solar-panel': [3, 3, 20],
  'storage-tank': [3, 3, 20], thruster: [4, 5, 200], 'transport-belt': [1, 1, 10], 'underground-belt': [1, 1, 20], [FOUNDATION]: [1, 1, 20],
};
const protos = new Map(Object.entries(SIZES).map(([name, [w, h, kg]]): [string, Proto] => [name, {
  name, w, h, item: name, tile: name === FOUNDATION, weight: kg * 1000, refused: null, rotates: !['pipe', 'solar-panel'].includes(name), collector: name === 'asteroid-collector',
  ...(name.endsWith('inserter') ? { reach: { pick: [0, name.startsWith('long') ? -2 : -1], drop: [0, name.startsWith('long') ? 2.2 : 1.2] } as Proto['reach'] } : {}),
}]));
const grams: Record<string, number> = { ...Object.fromEntries(Object.entries(SIZES).map(([n, s]) => [n, s[2] * 1000])), 'firearm-magazine': 10_000, 'repair-pack': 10_000 };
const HUB: Thing = { name: 'space-platform-hub', ghost: false, x: 0, y: 0, dir: 0, w: 8, h: 8 };
const surface = (more: Partial<Surface> = {}): Surface => ({ surface: 'platform-1', hub: { x: 0, y: 0 }, tiles: PACK_TILES, tileGhosts: [], things: [HUB], ...more });
const thing = (e: Entry, more: Partial<Thing> = {}): Thing => { const p = normalize([e], protos).plan.things[0]; return { name: p.name, ghost: false, x: p.x, y: p.y, dir: p.dir, w: p.w, h: p.h, ...(p.recipe ? { recipe: p.recipe } : {}), ...(p.filters ? { filter: { mode: 'whitelist', items: p.filters } as Thing['filter'] } : {}), ...more }; };

const ship = readLayout('vulcanus-ship') as Layout;
const plan = normalize(ship.groups.flatMap((g) => g.rows), protos).plan;
const closed = holes([...PACK_TILES, ...plan.tiles]);
const whole = { ...plan, tiles: [...plan.tiles, ...closed] };
const groups = ship.groups.map((g) => ({ name: g.name, things: normalize(g.rows, protos).plan.things }));
const lack = (s: Surface, stock: Record<string, number>, magazines = 0) => missing(ship, groups, needs(whole, s, protos), (n) => n, stock, s, grams, { 'firearm-magazine': magazines });

test('a wrong name lists the known ones', () => {
  assert.ok(layoutNames().includes('vulcanus-ship'));
  assert.match((readLayout('vulcan') as { error: string }).error, /no layout is called "vulcan"; there is: .*vulcanus-ship/);
  assert.ok('error' in readLayout('../../package'));
});

test('holes: a ring is filled, a bay that is open to the side is not', () => {
  const ring: [number, number][] = [[0, 0], [1, 0], [2, 0], [0, 1], [2, 1], [0, 2], [1, 2], [2, 2]];
  assert.deepEqual(holes(ring), [[1, 1]]);
  assert.deepEqual(holes(ring.filter(([x, y]) => x !== 2 || y !== 1)), []);
  assert.deepEqual(holes(ring.filter(([x, y]) => x !== 2 || y !== 2)), [[1, 1]]); // open only over the corner is shut
});

test('the ship: its floor has no holes and leaves open where an inserter throws chunks out', () => {
  assert.deepEqual(closed, []);
  assert.ok(!whole.tiles.some(([x, y]) => x === -2 && y === 5)); // the end of the chunk belt
  assert.deepEqual(inTheWay(whole, surface()), []);
});

test('the ship from nothing: 13 rockets within a ton, the guns first, most magazines last', () => {
  const items = lack(surface(), { [FOUNDATION]: 10 }), list = rockets(items, grams);
  assert.equal(list.reduce((n, r) => n + r.rockets, 0), 13);
  for (const r of list) {
    const kg = r.cargo.reduce((n, c) => n + (c.count * grams[c.item]) / 1000, 0);
    assert.ok(kg <= 1000 && Math.abs(kg - r.kg) < 0.1, JSON.stringify(r));
    assert.equal(new Set(r.cargo.map((c) => c.item)).size, r.cargo.length, 'a kind twice in one rocket');
  }
  // Its guns hang on a belt round the ship: two rockets.
  assert.deepEqual(list[0], { rockets: 1, kg: 1000, cargo: [{ item: FOUNDATION, count: 50 }] });
  assert.deepEqual(Object.fromEntries(list[1].cargo.map((c) => [c.item, c.count])), { [FOUNDATION]: 7, 'gun-turret': 6, 'fast-inserter': 8, 'transport-belt': 28, 'solar-panel': 1, 'firearm-magazine': 28 });
  assert.deepEqual(list.at(-1)!.cargo.map((c) => c.item), ['firearm-magazine']);
  const make = counts(items);
  assert.deepEqual([make[FOUNDATION], make['firearm-magazine'], make['gun-turret'], make.inserter], [319 + 13, 300, 8, 15]);
});

const cargo = readLayout('cargo-ship') as Layout, small = cargo.groups.map((g) => ({ name: g.name, things: normalize(g.rows, protos).plan.things })), cargoPlan = normalize(cargo.groups.flatMap((g) => g.rows), protos).plan;
const cargoLack = (s: Surface, stock: Record<string, number>, danger = false) => missing(cargo, small, needs(cargoPlan, s, protos), (n) => n, stock, s, grams, {}, danger);
const kinds = (l: { name: string }[]) => counts(l.map((p) => ({ item: p.name, count: 1 })));

test('the cargo ship from nothing: 5 rockets for the ship and a sixth with the spares; the first brings all that the guns need', () => {
  assert.deepEqual(holes([...PACK_TILES, ...cargoPlan.tiles]), []);
  assert.deepEqual(inTheWay(cargoPlan, surface()), []);
  const items = cargoLack(surface(), { [FOUNDATION]: 10 }), list = rockets(items, grams);
  assert.equal(list.reduce((n, r) => n + r.rockets, 0), 6);
  assert.ok(list.every((r) => r.kg <= 1000));
  assert.deepEqual(list[0], { rockets: 1, kg: 1000, cargo: [{ item: FOUNDATION, count: 20 }, { item: 'gun-turret', count: 6 }, { item: 'fast-inserter', count: 6 }, { item: 'solar-panel', count: 1 }, { item: 'firearm-magazine', count: 34 }] });
  assert.equal(list.at(-1)!.cargo.find((c) => c.item === 'thruster')!.count, 1);
  assert.deepEqual([counts(items).thruster, counts(items)[FOUNDATION], counts(items)['firearm-magazine']], [2, 167, 34]);
});

test('the stages: guns with what reloads them, then what makes magazines, then the rest; each floor hangs together and has no hole', () => {
  const [guns, line, rest] = stages(cargoPlan.things);
  assert.deepEqual(kinds(guns), { 'gun-turret': 6, 'fast-inserter': 6, 'solar-panel': 1 });
  assert.deepEqual(kinds(line), { 'assembling-machine-2': 1, inserter: 7, 'long-handed-inserter': 1, 'electric-furnace': 1, crusher: 1, 'transport-belt': 8, 'asteroid-collector': 1, 'solar-panel': 2 });
  assert.equal(line.find((p) => p.name === 'crusher')!.recipe, 'metallic-asteroid-crushing');
  assert.equal(guns.length + line.length + rest.length, cargoPlan.things.length);
  assert.deepEqual(kinds(stages(whole.things)[0]), { 'gun-turret': 6, 'fast-inserter': 8, 'transport-belt': 28, 'solar-panel': 1 });
  for (const p of [cargoPlan, whole]) {
    let s = surface();
    for (let i = 0; i < 2; i++) {
      const now = due(p.tiles, p.things, s), have = new Set(PACK_TILES.map(String));
      assert.ok(now.tiles.length < p.tiles.length && now.things.length < p.things.length);
      for (let n = -1; n !== have.size;) { n = have.size; for (const [x, y] of now.tiles) if ([[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]].some((t) => have.has(String(t)))) have.add(String([x, y])); }
      assert.ok(now.tiles.every((t) => have.has(String(t))), 'a floor that touches nothing');
      assert.deepEqual(holes([...PACK_TILES, ...now.tiles]), []);
      assert.ok(now.tiles.every((t) => p.tiles.some((u) => String(u) === String(t)) || PACK_TILES.some((u) => String(u) === String(t))), 'floor that the plan has not');
      const last = now.tiles.findLast((t) => ![...PACK_TILES, ...s.tiles].some((u) => String(u) === String(t)))!, short = [...PACK_TILES, ...now.tiles.filter((t) => t !== last)];
      assert.equal(due(p.tiles, p.things, { ...s, tiles: short }).things.length, now.things.length, 'one tile short');
      s = { ...s, tiles: [...PACK_TILES, ...now.tiles] };
    }
    assert.equal(due(p.tiles, p.things, s).things.length, p.things.length);
  }
  const plain = cargoPlan.things.filter((p) => p.name !== 'gun-turret');
  assert.deepEqual(due(cargoPlan.tiles, plain, surface()), { tiles: cargoPlan.tiles, things: plain }); // no guns: all at once
});

test('a ship half built over Vulcanus, hub empty: the next load is what the guns lack, counted from what stands', () => {
  // As on 2026-12-25: 241 tiles, two turrets, six fast inserters, the thruster, one chemical plant, no panel.
  const stands = cargoPlan.things.filter((p, _, all) => p.name === 'fast-inserter' || p.name === 'thruster' || all.filter((q) => q.name === p.name).indexOf(p) < (({ 'gun-turret': 2, 'chemical-plant': 1 } as Record<string, number>)[p.name] ?? 0));
  const s = surface({ tiles: [...PACK_TILES, ...cargoPlan.tiles.slice(0, 141)], tileGhosts: cargoPlan.tiles.slice(141), things: [HUB, ...cargoPlan.things.map((p) => ({ name: p.name, ghost: !stands.includes(p), x: p.x, y: p.y, dir: p.dir, w: p.w, h: p.h }))] });
  assert.equal(s.tiles.length, 241);
  const list = rockets(cargoLack(s, {}, true), grams), first = counts(list[0].cargo);
  assert.deepEqual([first['gun-turret'], first['solar-panel'], first['firearm-magazine'], first['fast-inserter'], first.thruster], [4, 1, 20, undefined, undefined]);
  assert.ok(list.every((r) => r.kg <= 1000));
  assert.equal(counts(cargoLack(s, { 'firearm-magazine': 19 }, true))['firearm-magazine'], 1);
  assert.equal(counts(cargoLack(s, { 'firearm-magazine': 20 }, true))['firearm-magazine'], undefined);
  assert.equal(counts(cargoLack(s, {}))['firearm-magazine'], undefined); // over nauvis none are shot away
});

test('silent guns: no magazine or no power, only with a turret that stands and only over a planet with asteroids', () => {
  const t = thing({ name: 'gun-turret', x: 6, y: -4 }), i = thing({ name: 'fast-inserter', x: 4.5, y: -3.5 }), sun = thing({ name: 'solar-panel', x: 5.5, y: -1.5 });
  assert.deepEqual(silent(surface({ things: [HUB, t, i] }), {}), { magazines: true, power: true });
  assert.deepEqual(silent(surface({ things: [HUB, t, i, { ...sun, ghost: true }] }), { 'firearm-magazine': 1 }), { magazines: false, power: true });
  assert.deepEqual(silent(surface({ things: [HUB, t, i, sun] }), {}, { 'firearm-magazine': 3 }), { magazines: false, power: false });
  assert.deepEqual(silent(surface({ things: [HUB, { ...t, ghost: true }, i] }), {}), { magazines: false, power: false });
  assert.deepEqual(['nauvis', 'vulcanus', null].map(asteroidsOver), [false, true, false]);
  assert.equal(silentText({ magazines: true, power: true }, 'nauvis'), '');
  assert.equal(silentText({ magazines: false, power: true }, 'vulcanus'), 'the guns fall silent and asteroids come over vulcanus: no power for the inserters');
});

test('what the hub holds comes off; spares count only beyond what the open parts take', () => {
  const small: Layout = { name: 's', hub: {}, spares: { inserter: 2 }, groups: [] };
  const need = { inserter: 3 };
  const of = (stock: number) => counts(missing(small, [], need, (n) => n, { inserter: stock }, surface(), grams)).inserter ?? 0;
  assert.deepEqual([0, 3, 4, 5].map(of), [5, 2, 1, 0]);
});

test('magazines on the belt and in the turrets are not sent twice; the few in the hands of inserters are no rocket', () => {
  const at = groups[1].things.filter((p) => takesFromHub(p, surface()));
  assert.deepEqual(at.map((p) => p.name), ['fast-inserter', 'fast-inserter']);
  const mags = (s: Surface, stock: number, belts = 0) => counts(lack(s, { 'firearm-magazine': stock }, belts))['firearm-magazine'] ?? 0;
  const works = surface({ things: [HUB, thing({ name: 'gun-turret', x: 6, y: -8 }), thing(ship.groups[1].rows.find((r) => r.name === 'fast-inserter')!)] });
  assert.equal(mags(surface(), 130), 170);
  assert.equal(mags(works, 6), 294); // the first few of a mixed load are not all of them
  assert.equal(mags(works, 130, 60), 100); // 10 in the turret
  assert.deepEqual([mags(works, 130, 141), mags(works, 130, 140)], [0, 20]);
  assert.equal(mags(works, 0), 300);
});

test('in the way: another machine, the same one elsewhere, floor before a collector and behind the thruster; not the layout\'s own parts', () => {
  const own = surface({ things: [HUB, thing({ name: 'crusher', x: -8, y: 8.5 }, { recipe: 'other' }), thing({ name: 'gun-turret', x: 6, y: -8 }, { ghost: true })] });
  assert.deepEqual(inTheWay(whole, own), []);
  const other = surface({ things: [HUB, thing({ name: 'crusher', x: 6, y: -2.5 }), thing({ name: 'electric-furnace', x: -2.5, y: 6.5 }, { ghost: true }), thing({ name: 'solar-panel', x: 14.5, y: 0.5 })] });
  const way = inTheWay(whole, other);
  assert.equal(way.length, 2);
  assert.match(way[0], /^crusher 6,-2.5 where transport-belt goes$/);
  assert.match(way[1], /^electric-furnace -2.5,6.5 \(a ghost\) where /);
  assert.match(inTheWay(whole, surface({ tiles: [...PACK_TILES, [-17, -4]] }))[0], /1 foundation \(the first at -17,-4\) where asteroid-collector needs empty space/);
  assert.match(inTheWay(whole, surface({ tileGhosts: [[-6, 25]] }))[0], /where thruster needs empty space/);
  assert.deepEqual(inTheWay(whole, surface({ tiles: [...PACK_TILES, [-9, 25]] })), []);
});

test('what must stay empty: ahead of a collector whichever way it faces', () => {
  for (const [direction, tile] of [['north', '0,-5'], ['south', '0,5'], ['east', '5,0'], ['west', '-5,0']] as const) {
    const [p] = normalize([{ name: 'asteroid-collector', x: 0.5, y: 0.5, direction }], protos).plan.things;
    const all = mustBeEmpty(p).map((t) => t.join());
    assert.equal(all.length, 12);
    assert.ok(all.includes(tile.replace('5', '4')) && !all.includes(tile), direction);
  }
});

test('an underground belt across empty space is refused, over floor and at its longest it is not', () => {
  const pair = (y: number, floor: [number, number][] = []) => gaps(normalize([{ name: 'underground-belt', x: 4.5, y: 4.5, direction: 'south' }, { name: 'underground-belt', x: 4.5, y, direction: 'south' }], protos).plan, surface({ tiles: [...PACK_TILES, ...floor] }));
  assert.match(pair(7.5)[0], /^underground-belt 4.5,4.5 to 4.5,7.5: .*no foundation at 4,5/);
  assert.equal(pair(9.5).length, 1); // 5 tiles: its reach
  assert.deepEqual(pair(10.5), []); // two belts that never meet
  assert.deepEqual(pair(7.5, [[4, 5], [4, 6]]), []);
  assert.deepEqual(pair(5.5), []);
  // The way out of one pair and the way into the next are no pair.
  const two = [3.5, 4.5, 7.5, 8.5].map((y) => ({ name: 'underground-belt', x: 4.5, y, direction: 'south' as const }));
  assert.deepEqual(gaps(normalize(two, protos).plan, surface()), []);
  // With one that stands already.
  const stands = surface({ things: [HUB, thing({ name: 'underground-belt', x: 4.5, y: 7.5, direction: 'south' })] });
  assert.equal(gaps(normalize([{ name: 'underground-belt', x: 4.5, y: 4.5, direction: 'south' }], protos).plan, stands).length, 1);
});

test('progress: built, ghosts and what is not as the file says, by name', () => {
  const s = surface({
    tiles: [...PACK_TILES, [5, -9]], tileGhosts: [[5, -8]],
    things: [HUB, thing({ name: 'crusher', x: -8, y: 8.5 }), thing({ name: 'crusher', x: -5, y: 8.5, recipe: 'oxide-asteroid-crushing' }), thing({ name: 'asteroid-collector', x: -15.5, y: 3.5, direction: 'west' }, { ghost: true, dir: 0 }),
      thing({ name: 'gun-turret', x: 6, y: -8 }, { dir: 4 }), thing({ name: 'inserter', x: -10.5, y: 6.5, direction: 'south' })],
  });
  const r = progress(groups, whole.tiles, s);
  assert.match(r.line, /^foundation 1 of 329 \(1 ghosts\), filtered-inserters 1 of 5, machines-belts-pipes 3 of 84 \(1 ghosts\), other-inserters 0 of 20$/);
  assert.equal(r.bare, 327);
  assert.deepEqual(r.wrong, [
    'inserter -10.5,6.5 lacks its filters (oxide-asteroid-chunk)',
    'asteroid-collector -15.5,3.5 faces north, it needs west',
    'crusher -8,8.5 has no recipe, it needs carbonic-asteroid-crushing',
    'crusher -5,8.5 has recipe oxide-asteroid-crushing, it needs metallic-asteroid-crushing',
  ]); // a gun turret that turned to shoot is as it should be
});

test('a platform that makes science packs is no place for the ship', () => {
  const rows = fs.readFileSync(playbookPath('rocket-and-platform'), 'utf8').split('\n').filter((l) => /^\| [a-z0-9-]+ \| -?[\d.]+ \|/.test(l)).map((l) => {
    const [name, x, y, more] = l.split('|').slice(1, -1).map((c) => c.trim());
    return { name, x: Number(x), y: Number(y), ...(/^(north|east|south|west)$/.test(more) ? { direction: more as Entry['direction'] } : {}) };
  }).filter((r) => r.name !== FOUNDATION);
  const way = inTheWay(whole, surface({ things: [HUB, ...rows.map((r) => thing(r))] }));
  assert.ok(way.some((w) => w.startsWith('assembling-machine-2 1.5,6.5')) && way.some((w) => w.startsWith('crusher 6,-2.5')), way.join('; '));
});

/** A layout as it stands on the platform, icons and all. */
const standing = (p: typeof plan): Thing[] => [HUB, ...p.things.map((t) => ({ name: t.name, ghost: false, x: t.x, y: t.y, dir: t.dir, w: t.w, h: t.h, ...(t.recipe ? { recipe: t.recipe } : {}), ...(t.filters ? { filter: { mode: 'whitelist' as const, items: t.filters } } : {}) }))];

test('plates from the hub become magazines: only with an inserter that stands, faces the hub and lets plates pass, and an assembler with that recipe', () => {
  const rows = cargo.groups.flatMap((g) => g.rows), feed = rows.find((r) => r.x === 4.5 && r.y === 1.5)!, maker = rows.find((r) => r.recipe === 'firearm-magazine')!;
  assert.deepEqual([platesFeed(standing(cargoPlan)), platesFeed(standing(plan))], [true, false]); // vulcanus-ship has no such inserter
  assert.equal(platesFeed([HUB, thing(feed), thing(maker)]), true);
  assert.equal(platesFeed([HUB, thing(feed, { filter: undefined }), thing(maker)]), true);
  assert.equal(platesFeed([HUB, thing(feed, { ghost: true }), thing(maker)]), false);
  assert.equal(platesFeed([HUB, thing(feed), thing(maker, { recipe: 'iron-stick' })]), false);
  assert.equal(platesFeed([HUB, thing(feed, { dir: 4 }), thing(maker)]), false); // carries into the hub
  assert.equal(platesFeed([HUB, thing(feed, { filter: { mode: 'whitelist', items: ['pipe'] } }), thing(maker)]), false);
});

test('a cargo ship that stands without the inserter for plates: only that is open, one inserter goes up, nothing is in the way', () => {
  const s = surface({ tiles: [...PACK_TILES, ...cargoPlan.tiles], things: standing(cargoPlan).filter((t) => !(t.x === 4.5 && t.y === 1.5)) });
  assert.deepEqual(inTheWay(cargoPlan, s), []);
  const p = progress(small, cargoPlan.tiles, s);
  assert.deepEqual([p.open.map((x) => `${x.name} ${x.x},${x.y}`), p.wrong], [['inserter 4.5,1.5'], []]);
  assert.ok(due(cargoPlan.tiles, cargoPlan.things, s).things.some((x) => x.x === 4.5 && x.y === 1.5)); // its turn has come
  assert.deepEqual(cargoLack(s, { ...cargo.spares, 'firearm-magazine': 800 }).map((x) => [x.item, x.count]), [['inserter', 1]]);
  assert.deepEqual(cargoLack(s, { ...cargo.spares, inserter: 3, 'firearm-magazine': 800 }), []);
});
