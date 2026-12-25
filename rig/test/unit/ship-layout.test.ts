// Unit: the ships of rig/data/platforms (vulcanus-ship, cargo-ship) as platform_build would take them: each fits, hangs together,
// every inserter takes from and gives to what it is meant for, the three fluids stay apart, and the parts list is what the rows add up to.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { FOUNDATION, misfits, normalize, throwers, type Entry, type Placed } from '../../src/routines/platform-build.ts';
import type { Proto, Surface } from '../../src/routines/platform-look.ts';

type Ship = {
  tiles: number; hub: Record<string, number>; spares: Record<string, number>;
  parts: Record<string, { count: number; kg: number; rockets: number }>;
  groups: { name: string; rows: Entry[] }[];
};

/** Width, height and kilograms on 2.1.28 (read from the game's prototypes in the lab). */
const SIZES: Record<string, [number, number, number]> = {
  'assembling-machine-2': [3, 3, 20], 'asteroid-collector': [3, 3, 100], 'chemical-plant': [3, 3, 100], crusher: [2, 3, 100], 'electric-furnace': [3, 3, 20],
  'fast-inserter': [1, 1, 20], 'gun-turret': [2, 2, 20], inserter: [1, 1, 20], 'long-handed-inserter': [1, 1, 20], pipe: [1, 1, 5], 'solar-panel': [3, 3, 20],
  'storage-tank': [3, 3, 20], thruster: [4, 5, 200], 'transport-belt': [1, 1, 10], [FOUNDATION]: [1, 1, 20],
};
const reach = (name: string) => (name === 'long-handed-inserter' ? { pick: [0, -2], drop: [0, 2.2] } : { pick: [0, -1], drop: [0, 1.2] }) as Proto['reach'];
const protos = new Map(Object.entries(SIZES).map(([name, [w, h, kg]]): [string, Proto] => [name, {
  name, w, h, item: name, tile: name === FOUNDATION, weight: kg * 1000, refused: null, rotates: !['pipe', 'solar-panel', 'gun-turret', 'electric-furnace'].includes(name),
  collector: name === 'asteroid-collector', ...(name.endsWith('inserter') ? { reach: reach(name) } : {}),
}]));
const pack: [number, number][] = Array.from({ length: 100 }, (_, i) => [(i % 10) - 5, Math.floor(i / 10) - 5]);
const fresh: Surface = { surface: 'platform-1', hub: { x: 0, y: 0 }, tiles: pack, tileGhosts: [], things: [{ name: 'space-platform-hub', ghost: false, x: 0, y: 0, dir: 0, w: 8, h: 8 }] };

const key = (x: number, y: number) => x + ',' + y;
const tilesOf = (r: Entry) => Array.from({ length: r.w! * r.h! }, (_, i): [number, number] => [r.x + (i % r.w!), r.y + Math.floor(i / r.w!)]);
const beside = ([x, y]: [number, number]): [number, number][] => [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]];
/** Empty tiles that cannot reach open space in 4 directions. The game refuses the tile that would close such a ring, so its ghost stays open for ever. */
const holes = (have: Set<string>) => {
  const xs = [...have].map((k) => Number(k.split(',')[0])), ys = [...have].map((k) => Number(k.split(',')[1]));
  const [x0, x1, y0, y1] = [Math.min(...xs) - 1, Math.max(...xs) + 1, Math.min(...ys) - 1, Math.max(...ys) + 1];
  const open = new Set([key(x0, y0)]), todo: [number, number][] = [[x0, y0]];
  for (let t = todo.pop(); t; t = todo.pop()) for (const [x, y] of beside(t)) if (x >= x0 && x <= x1 && y >= y0 && y <= y1 && !have.has(key(x, y)) && !open.has(key(x, y))) { open.add(key(x, y)); todo.push([x, y]); }
  const shut: string[] = [];
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) if (!have.has(key(x, y)) && !open.has(key(x, y))) shut.push(key(x, y));
  return shut;
};

/** Crushers beside the belt: each takes only its own chunks; what needs the filter is the way out: the chunk that is left over, not the ore. */
const CRUSHERS = Object.fromEntries(['oxide', 'carbonic', 'metallic'].flatMap((k) => [['inserter: transport-belt > crusher ' + k + '-asteroid-crushing', 1], ['inserter: crusher ' + k + '-asteroid-crushing > transport-belt only ' + k + '-asteroid-chunk', 1]]));
/** bare: tiles that carry nothing. ammo, chunks: where each belt begins (ammo null: the hub feeds the turrets without one). end: the last belt of the chunks. */
type Want = { name: string; bare: number; ammo: [number, number] | null; chunks: [number, number]; end: string; moves: Record<string, number> };
const WANTS: Want[] = [
  {
    name: 'vulcanus-ship', bare: 32, ammo: [5.5, 3.5], chunks: [-12.5, -3.5], end: '-3.5,5.5', moves: {
      ...CRUSHERS,
      'fast-inserter: hub > transport-belt only firearm-magazine': 2,
      'fast-inserter: transport-belt > gun-turret': 6,
      'inserter: asteroid-collector > transport-belt': 2,
      'inserter: crusher metallic-asteroid-crushing > electric-furnace': 2,
      'inserter: electric-furnace > assembling-machine-2 firearm-magazine': 2,
      'inserter: transport-belt > space': 1,
      'long-handed-inserter: crusher oxide-asteroid-crushing > chemical-plant ice-melting': 1,
      'long-handed-inserter: crusher carbonic-asteroid-crushing > chemical-plant thruster-fuel': 1,
      'long-handed-inserter: crusher metallic-asteroid-crushing > chemical-plant thruster-oxidizer': 1,
      'long-handed-inserter: assembling-machine-2 firearm-magazine > hub': 1,
    },
  },
  {
    name: 'cargo-ship', bare: 7, ammo: null, chunks: [-3.5, 4.5], end: '3.5,4.5', moves: {
      ...CRUSHERS,
      'fast-inserter: hub > gun-turret only firearm-magazine': 6,
      'inserter: asteroid-collector > transport-belt': 1,
      'inserter: transport-belt > space': 1,
      'inserter: crusher oxide-asteroid-crushing > chemical-plant ice-melting': 1,
      'inserter: crusher carbonic-asteroid-crushing > chemical-plant thruster-fuel': 1,
      'inserter: crusher metallic-asteroid-crushing > chemical-plant thruster-oxidizer': 1,
      'inserter: crusher metallic-asteroid-crushing > electric-furnace': 1,
      'long-handed-inserter: electric-furnace > assembling-machine-2 firearm-magazine': 1,
      'inserter: assembling-machine-2 firearm-magazine > hub': 1,
      'inserter: hub > assembling-machine-2 firearm-magazine only iron-plate': 1,
    },
  },
];

for (const want of WANTS) {
  const ship = JSON.parse(fs.readFileSync(new URL('../../data/platforms/' + want.name + '.json', import.meta.url), 'utf8')) as Ship;
  const group = (name: string) => ship.groups.find((g) => g.name === name)!.rows;
  const rows = ship.groups.flatMap((g) => g.rows);
  const { plan, faults } = normalize(rows, protos);

  const boxes = [...plan.things, { name: 'hub', x: 0, y: 0, w: 8, h: 8 } as Placed];
  const on = (x: number, y: number) => boxes.find((b) => Math.abs(x - b.x) < b.w / 2 && Math.abs(y - b.y) < b.h / 2);
  const at = (name: string) => plan.things.filter((t) => t.name === name);

  test(want.name + ': the groups come in the order that must be kept, and platform_build finds nothing wrong with the rows', () => {
    assert.deepEqual(ship.groups.map((g) => g.name), ['foundation', 'filtered-inserters', 'machines-belts-pipes', 'other-inserters']);
    assert.deepEqual(faults, []);
    assert.deepEqual(misfits(plan, fresh), []);
    assert.deepEqual(throwers(plan, fresh), []);
  });

  test(want.name + ': foundation: connected in the order of the rows, never a hole, nothing spare, nothing behind the thruster', () => {
    const have = new Set(pack.map(([x, y]) => key(x, y)));
    for (const r of group('foundation')) {
      const mine = tilesOf(r);
      assert.ok(mine.some((t) => beside(t).some(([x, y]) => have.has(key(x, y)))), JSON.stringify(r) + ' touches nothing');
      for (const [x, y] of mine) { assert.ok(!have.has(key(x, y)), key(x, y) + ' twice'); have.add(key(x, y)); }
      assert.deepEqual(holes(have), [], JSON.stringify(r) + ' closes a ring around open tiles');
    }
    assert.equal(have.size, ship.tiles);
    const bare = [...have].map((k) => k.split(',').map(Number)).filter(([x, y]) => !on(x + 0.5, y + 0.5) && !pack.some(([a, b]) => a === x && b === y));
    // The only tiles that carry nothing are those without which the floor would have holes.
    const carrying = new Set([...have].filter((k) => !bare.some(([x, y]) => key(x, y) === k)));
    assert.equal(bare.length, want.bare);
    assert.deepEqual(bare.map(([x, y]) => key(x, y)).sort(), holes(carrying).sort());
    const [thruster] = at('thruster');
    assert.deepEqual([...have].map((k) => k.split(',').map(Number)).filter(([x, y]) => y >= thruster.y + thruster.h / 2 && x >= thruster.x - 2 && x < thruster.x + 2), []);
  });

  test(want.name + ': every inserter takes from and gives to what it is meant for', () => {
    const turn = ([x, y]: [number, number], dir: number) => (dir === 4 ? [-y, x] : dir === 8 ? [-x, -y] : dir === 12 ? [y, -x] : [x, y]);
    const what = (t?: Placed) => (t ? t.name + (t.recipe ? ' ' + t.recipe : '') : 'space');
    const moves: Record<string, number> = {};
    for (const t of plan.things.filter((x) => x.reach)) {
      const [from, to] = [t.reach!.pick, t.reach!.drop].map((v) => { const [dx, dy] = turn(v, t.dir); return on(Math.floor(t.x + dx) + 0.5, Math.floor(t.y + dy) + 0.5); });
      const line = t.name + ': ' + what(from) + ' > ' + what(to) + (t.filters ? ' only ' + t.filters.join() : '');
      moves[line] = (moves[line] ?? 0) + 1;
    }
    assert.deepEqual(moves, want.moves);
  });

  test(want.name + ': belts that never meet: magazines past every turret (or straight from the hub), chunks past the crushers and overboard', () => {
    const step: Record<number, [number, number]> = { 0: [0, -1], 4: [1, 0], 8: [0, 1], 12: [-1, 0] };
    const belts = new Map(at('transport-belt').map((b) => [key(b.x, b.y), b]));
    const follow = (x: number, y: number) => { const path: string[] = []; for (let b = belts.get(key(x, y)); b && !path.includes(key(b.x, b.y)); b = belts.get(key(b.x + step[b.dir][0], b.y + step[b.dir][1]))) path.push(key(b.x, b.y)); return path; };
    const ammo = want.ammo ? follow(...want.ammo) : [], chunks = follow(...want.chunks);
    assert.equal(ammo.length + chunks.length, belts.size);
    assert.deepEqual(ammo.filter((k) => chunks.includes(k)), []);
    if (want.ammo) for (const t of plan.things.filter((x) => x.y === -6.5)) assert.ok(ammo.includes(key(t.x, -5.5)), 'no magazines pass ' + t.x);
    assert.equal(chunks.at(-1), want.end);
  });

  test(want.name + ': water, fuel and oxidizer are three networks and each reaches its machines', () => {
    // The tile outside each port on 2.1.28, from the middle of the thing as it stands here (read in the lab).
    const plant = (x: number, s: number) => [[x - 1, s], [x + 1, s]] as [number, number][];
    const ports: Record<string, { fluid: string; tiles: [number, number][] }[]> = {
      'chemical-plant ice-melting': [{ fluid: 'water', tiles: plant(0, -2) }],
      'chemical-plant thruster-fuel': [{ fluid: 'water', tiles: plant(0, -2) }, { fluid: 'fuel', tiles: plant(0, 2) }],
      'chemical-plant thruster-oxidizer': [{ fluid: 'water', tiles: plant(0, -2) }, { fluid: 'oxidizer', tiles: plant(0, 2) }],
      'storage-tank 4': [{ fluid: 'fuel', tiles: [[2, -1], [-2, 1], [1, -2], [-1, 2]] }],
      'storage-tank 0': [{ fluid: 'oxidizer', tiles: [[-2, -1], [2, 1], [-1, -2], [1, 2]] }],
      thruster: [{ fluid: 'fuel', tiles: [[-2.5, -2], [2.5, 0]] }, { fluid: 'oxidizer', tiles: [[2.5, -2], [-2.5, 0]] }],
    };
    // Joints: a pipe with its neighbours, a port with the pipe on the tile outside it, and two ports that look at each other.
    type Port = { of: string; fluid: string; x: number; y: number; outside: string };
    const pipes = new Set(at('pipe').map((p) => key(p.x, p.y)));
    const all: Port[] = plan.things.flatMap((t) => (ports[t.recipe ? t.name + ' ' + t.recipe : t.name === 'storage-tank' ? t.name + ' ' + t.dir : t.name] ?? []).flatMap((p) => p.tiles.map(([dx, dy]) => {
      const inside = (d: number, size: number) => Math.sign(d) * Math.min(Math.abs(d), (size - 1) / 2);
      return { of: t.name + ' ' + t.x + ' ' + p.fluid, fluid: p.fluid, x: t.x + inside(dx, t.w), y: t.y + inside(dy, t.h), outside: key(t.x + dx, t.y + dy) };
    })));
    const joined = new Map<string, Set<string>>(), join = (a: string, b: string) => { for (const [p, q] of [[a, b], [b, a]]) joined.set(p, (joined.get(p) ?? new Set()).add(q)); };
    for (const k of pipes) { const [x, y] = k.split(',').map(Number); for (const n of [key(x + 1, y), key(x, y + 1)]) if (pipes.has(n)) join(k, n); }
    for (const p of all) {
      if (pipes.has(p.outside)) join(p.of, p.outside);
      for (const q of all) if (q.of !== p.of && q.outside === key(p.x, p.y) && p.outside === key(q.x, q.y)) join(p.of, q.of);
    }
    const left = new Set([...all.map((p) => p.of), ...pipes]), carries: Set<string>[] = [], reached: Record<string, number> = {};
    while (left.size) {
      const carried = new Set<string>(), todo = [[...left][0]];
      for (let k = todo.pop(); k; k = todo.pop()) {
        if (!left.delete(k)) continue;
        const port = all.find((p) => p.of === k);
        if (port) { carried.add(port.fluid); reached[port.fluid] = (reached[port.fluid] ?? 0) + 1; }
        todo.push(...joined.get(k) ?? []);
      }
      carries.push(carried);
    }
    assert.deepEqual(carries.map((c) => [...c].join()).sort(), ['fuel', 'oxidizer', 'water']);
    assert.deepEqual(reached, { water: 3, fuel: 3, oxidizer: 3 });
  });

  test(want.name + ': the parts list: what the rows add up to beyond the starter pack, its weight, and rockets of one kind each', () => {
    const count: Record<string, number> = { [FOUNDATION]: plan.tiles.length - 10 }; // the pack lays 100 and brings 10
    for (const t of plan.things) count[t.name] = (count[t.name] ?? 0) + 1;
    const parts = Object.fromEntries(Object.entries(count).map(([n, c]) => [n, { count: c, kg: c * SIZES[n][2], rockets: Math.ceil((c * SIZES[n][2]) / 1000) }]));
    assert.deepEqual(ship.parts, parts);
  });
}
