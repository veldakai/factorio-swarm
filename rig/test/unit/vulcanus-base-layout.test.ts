// Unit: rig/data/bases/vulcanus-first.json holds together on paper: known names and recipes, nothing on top of anything else,
// every machine powered, every inserter between two things, no two fluids in one pipe, no rocket heavier than allowed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readBase } from '../../src/routines/base-plan.ts';

type Row = { name: string; x: number; y: number; direction?: 'north' | 'east' | 'south' | 'west'; recipe?: string; type?: 'input' | 'output' };
type Group = { name: string; anchor: string; instead_of?: string; rows: Row[] };
type Run = { what: string; from: string; to: string };
type Base = {
  anchors: Record<string, unknown>; stages: { id: string; groups: Group[]; runs?: Run[] }[];
  cargo: { limits: { kg_per_rocket: number }; trips: { trip: number; rockets: { kg: number; items: Record<string, number> }[] }[] };
};
const base = readBase('vulcanus-first') as unknown as Base;
const groups = base.stages.flatMap((s) => s.groups), runs = base.stages.flatMap((s) => s.runs ?? []);
const replaced = new Map(groups.filter((g) => g.instead_of).map((g) => [g.instead_of!, g]));

/** Tiles wide and high, facing north, on 2.1.28 (read from the game's prototypes in the lab). */
const SIZES: Record<string, [number, number]> = {
  'assembling-machine-2': [3, 3], 'big-electric-pole': [2, 2], 'big-mining-drill': [5, 5], 'bulk-inserter': [1, 1], 'chemical-plant': [3, 3], 'electric-furnace': [3, 3],
  'electric-mining-drill': [3, 3], 'fast-inserter': [1, 1], 'long-handed-inserter': [1, 1], substation: [2, 2], foundry: [5, 5], 'oil-refinery': [5, 5], inserter: [1, 1], 'iron-chest': [1, 1], 'medium-electric-pole': [1, 1], pipe: [1, 1],
  'pipe-to-ground': [1, 1], pumpjack: [3, 3], 'rocket-silo': [9, 9], 'solar-panel': [3, 3], 'steam-engine': [3, 5], 'steam-turbine': [3, 5], 'steel-chest': [1, 1],
  'transport-belt': [1, 1], 'underground-belt': [1, 1],
};
const POLES: Record<string, { supply: number; wire: number }> = { 'medium-electric-pole': { supply: 3.5, wire: 9 }, 'big-electric-pole': { supply: 2, wire: 32 }, substation: { supply: 9, wire: 18 } };
const UNPOWERED = new Set(['big-electric-pole', 'iron-chest', 'medium-electric-pole', 'pipe', 'pipe-to-ground', 'steel-chest', 'substation', 'transport-belt', 'underground-belt']);
/** Machine, fluid in, fluid out of every recipe that a row names (recipe prototypes of 2.1.28). Two fluids in: the first at the machine's first port, the second at its second (read from the lab). */
const RECIPES: Record<string, [machines: string[], into?: string | [string, string], out?: string]> = {
  'acid-neutralisation': [['chemical-plant'], 'sulfuric-acid', 'steam'], 'steam-condensation': [['chemical-plant'], 'steam', 'water'], carbon: [['chemical-plant'], 'sulfuric-acid'],
  'tungsten-carbide': [['assembling-machine-2'], 'sulfuric-acid'], 'empty-lubricant-barrel': [['assembling-machine-2'], undefined, 'lubricant'], concrete: [['assembling-machine-2'], 'water'],
  foundry: [['assembling-machine-2', 'foundry'], 'lubricant'], 'transport-belt': [['assembling-machine-2', 'foundry']], 'tungsten-plate': [['foundry'], 'molten-iron'],
  'molten-iron-from-lava': [['foundry'], 'lava', 'molten-iron'], 'molten-copper-from-lava': [['foundry'], 'lava', 'molten-copper'], 'casting-iron': [['foundry'], 'molten-iron'],
  'casting-steel': [['foundry'], 'molten-iron'], 'casting-iron-gear-wheel': [['foundry'], 'molten-iron'], 'casting-copper': [['foundry'], 'molten-copper'],
  'metallurgic-science-pack': [['foundry'], 'molten-copper'], 'simple-coal-liquefaction': [['oil-refinery'], 'sulfuric-acid', 'heavy-oil'],
  'heavy-oil-cracking': [['chemical-plant'], ['water', 'heavy-oil'], 'light-oil'], 'light-oil-cracking': [['chemical-plant'], ['water', 'light-oil'], 'petroleum-gas'], 'plastic-bar': [['chemical-plant'], 'petroleum-gas'],
  'casting-low-density-structure': [['foundry'], ['molten-iron', 'molten-copper']], 'solid-fuel-from-light-oil': [['chemical-plant'], 'light-oil'], 'rocket-fuel': [['assembling-machine-2'], 'light-oil'],
};
/** kg of one, on 2.1.28. */
const KG: Record<string, number> = {
  'advanced-circuit': 1, 'assembling-machine-2': 20, 'bulk-inserter': 20, 'copper-plate': 1, 'electric-engine-unit': 2.5, 'electric-furnace': 20, 'electronic-circuit': 0.5,
  'iron-gear-wheel': 1, 'iron-plate': 1, 'low-density-structure': 5, 'lubricant-barrel': 10, 'processing-unit': 10 / 3, 'productivity-module-2': 20, 'rocket-fuel': 10, 'solar-panel': 20,
  'solid-fuel': 1, 'steel-plate': 2.5,
};
const STEP = { north: [0, -1], east: [1, 0], south: [0, 1], west: [-1, 0] } as const;
const turned = (r: Row) => r.direction === 'east' || r.direction === 'west';
const size = (r: Row): [number, number] => { const [w, h] = SIZES[r.name]; return turned(r) ? [h, w] : [w, h]; };
const key = (x: number, y: number) => x + ',' + y;
const say = (r: Row) => r.name + ' ' + key(r.x, r.y);
function tiles(r: Row): string[] {
  const [w, h] = size(r), out: string[] = [];
  for (let i = 0; i < w; i++) for (let j = 0; j < h; j++) out.push(key(r.x - (w - 1) / 2 + i, r.y - (h - 1) / 2 + j));
  return out;
}
/** What stands at one anchor when everything is built: with the groups of the default choice, or with the ones that replace them. */
const site = (anchor: string, other: boolean): Row[] => groups.filter((g) => g.anchor === anchor && (other ? !replaced.has(g.name) : !g.instead_of)).flatMap((g) => g.rows);
const sites = Object.keys(base.anchors).flatMap((a) => [false, true].map((other) => ({ what: a + (other ? ' with the other choice' : ''), anchor: a, rows: site(a, other) }))).filter((s) => s.rows.length);
/** Tiles where a run of belts ends or begins at this anchor. */
const runEnds = (anchor: string) => new Set(runs.flatMap((r) => [r.from, r.to]).map((t) => /^(\S+) (-?[\d.]+),(-?[\d.]+)$/.exec(t)).filter((m) => m?.[1] === anchor).map((m) => key(Number(m![2]), Number(m![3]))));

test('names, directions, recipes and half tiles are ones the game knows, and a group that replaces another names a real one', () => {
  for (const g of groups) {
    assert.ok(!g.instead_of || groups.some((o) => o.name === g.instead_of), g.name);
    for (const r of g.rows) {
      assert.ok(SIZES[r.name], 'unknown ' + say(r));
      assert.ok(!r.direction || STEP[r.direction], say(r) + ' ' + r.direction);
      const [w, h] = size(r);
      assert.ok(Number.isInteger(r.x + (w - 1) / 2) && Number.isInteger(r.y + (h - 1) / 2), say(r) + ' is off the grid');
      if (r.recipe) assert.ok(RECIPES[r.recipe]?.[0].includes(r.name), say(r) + ' cannot make ' + r.recipe);
    }
  }
  assert.equal(new Set(groups.map((g) => g.name)).size, groups.length);
});

test('nothing stands on anything else at the same anchor', () => {
  for (const s of sites) {
    const on = new Map<string, Row>();
    for (const r of s.rows) for (const t of tiles(r)) { assert.ok(!on.has(t), s.what + ': ' + say(r) + ' on ' + (on.has(t) ? say(on.get(t)!) : '')); on.set(t, r); }
  }
});

test('every machine is inside the supply area of a pole, and the poles of an anchor are one network', () => {
  for (const s of sites) {
    const poles = s.rows.filter((r) => POLES[r.name]);
    // The silo is joined to the nearest pole by hand.
    if (!poles.length) { assert.ok(s.rows.every((r) => r.name === 'rocket-silo'), s.what); continue; }
    for (const r of s.rows.filter((x) => !UNPOWERED.has(x.name))) {
      const [w, h] = size(r);
      assert.ok(poles.some((p) => { const d = POLES[p.name].supply; return Math.abs(p.x - r.x) < d + w / 2 && Math.abs(p.y - r.y) < d + h / 2; }), s.what + ': no pole reaches ' + say(r));
    }
    const left = new Set(poles.slice(1)), todo = [poles[0]];
    for (let p = todo.pop(); p; p = todo.pop()) for (const q of [...left]) if (Math.hypot(p.x - q.x, p.y - q.y) <= Math.min(POLES[p.name].wire, POLES[q.name].wire)) { left.delete(q); todo.push(q); }
    assert.deepEqual([...left].map(say), [], s.what + ': poles that hang alone');
  }
});

test('every inserter takes from something and gives to something, and inserters come last in their group', () => {
  for (const s of sites) {
    const on = new Map(s.rows.flatMap((r) => tiles(r).map((t): [string, Row] => [t, r]))), ends = runEnds(s.anchor);
    for (const r of s.rows.filter((x) => x.name.endsWith('inserter'))) {
      const [dx, dy] = STEP[r.direction!]; // the side it takes from
      for (const t of [key(r.x + dx, r.y + dy), key(r.x - dx, r.y - dy)]) {
        const o = on.get(t);
        assert.ok(ends.has(t) || (o && !POLES[o.name] && !/inserter|pipe|engine|turbine|panel/.test(o.name)), s.what + ': ' + say(r) + ' finds nothing at ' + t);
      }
    }
  }
  // An inserter that stands before its chest drops the first item on the ground, and the chest cannot be placed on it.
  for (const g of groups) { const first = g.rows.findIndex((r) => r.name.endsWith('inserter')); if (first >= 0) assert.ok(g.rows.slice(first).every((r) => r.name.endsWith('inserter')), g.name); }
});

/** Tiles just outside a machine where its fluids go in and out, facing north (fluid boxes of 2.1.28). */
const PORTS: Record<string, { into: [number, number][]; out: [number, number][] }> = {
  'chemical-plant': { into: [[-1, -2], [1, -2]], out: [[-1, 2], [1, 2]] }, 'assembling-machine-2': { into: [[0, -2]], out: [[0, 2]] },
  foundry: { into: [[-1, 3], [1, 3]], out: [[-1, -3], [1, -3]] }, 'oil-refinery': { into: [[-1, 3], [1, 3]], out: [[-2, -3]] }, // the refinery's other outputs are shut with simple-coal-liquefaction
};
const rotate = ([x, y]: [number, number], d: Row['direction']): [number, number] => (d === 'east' ? [-y, x] : d === 'south' ? [-x, -y] : d === 'west' ? [y, -x] : [x, y]);
function ports(r: Row): { fluid: string; tiles: string[] }[] {
  const at = (list: [number, number][]) => list.map((p) => rotate(p, r.direction)).map(([x, y]) => key(r.x + x, r.y + y));
  if (r.name === 'pumpjack') return [{ fluid: 'sulfuric-acid', tiles: at([[1, -2]]) }];
  if (/^steam-/.test(r.name)) return [{ fluid: 'steam', tiles: at([[0, -3], [0, 3]]) }];
  const [, into, out] = RECIPES[r.recipe ?? ''] ?? [[]], p = PORTS[r.name];
  return [...(Array.isArray(into) ? into.map((fluid, i) => ({ fluid, tiles: at([p.into[i]!]) })) : into ? [{ fluid: into, tiles: at(p.into) }] : []), ...(out ? [{ fluid: out, tiles: at(p.out) }] : [])];
}

test('no pipe carries two fluids, and every machine that needs a fluid has a pipe at its port', () => {
  for (const s of sites) {
    const pipes = s.rows.filter((r) => r.name === 'pipe' || r.name === 'pipe-to-ground'), at = new Map(pipes.map((p) => [key(p.x, p.y), p])), ends = runEnds(s.anchor);
    // A pipe-to-ground opens to the side it faces and runs under the ground to the other side (10 tiles from end to end).
    const next = (p: Row): Row[] => {
      const sides = p.name === 'pipe' ? Object.values(STEP) : [STEP[p.direction!]];
      const out = sides.map(([dx, dy]) => at.get(key(p.x + dx, p.y + dy))).filter((q): q is Row => !!q && (q.name === 'pipe' || (q.x + STEP[q.direction!][0] === p.x && q.y + STEP[q.direction!][1] === p.y)));
      if (p.name === 'pipe-to-ground') {
        const [dx, dy] = STEP[p.direction!];
        for (let i = 1; i <= 10; i++) { const q = at.get(key(p.x - dx * i, p.y - dy * i)); if (q?.name === 'pipe-to-ground' && STEP[q.direction!][0] === -dx && STEP[q.direction!][1] === -dy) { out.push(q); break; } }
      }
      return out;
    };
    const net = new Map<Row, number>(), carries: Set<string>[] = [];
    for (const p of pipes) if (!net.has(p)) { const n = carries.push(new Set()) - 1, todo = [p]; net.set(p, n); for (let q = todo.pop(); q; q = todo.pop()) for (const o of next(q)) if (!net.has(o)) { net.set(o, n); todo.push(o); } }
    const steamAt = new Set(s.rows.filter((r) => /^steam-/.test(r.name)).flatMap(tiles));
    for (const r of s.rows) for (const port of ports(r)) {
      const [w, h] = size(r);
      const touching = port.tiles.filter((t) => { const p = at.get(t); if (!p) return false; if (p.name === 'pipe') return true; const [dx, dy] = STEP[p.direction!]; return Math.abs(p.x + dx - r.x) < w / 2 && Math.abs(p.y + dy - r.y) < h / 2; });
      for (const t of touching) carries[net.get(at.get(t)!)!].add(port.fluid);
      assert.ok(touching.length || port.tiles.some((t) => ends.has(t)) || (port.fluid === 'steam' && port.tiles.some((t) => steamAt.has(t))), s.what + ': ' + say(r) + ' has no pipe for ' + port.fluid);
    }
    for (const [i, c] of carries.entries()) assert.ok(c.size <= 1, s.what + ': ' + [...c].join(' and ') + ' in one pipe, at ' + [...net].filter(([, n]) => n === i).slice(0, 4).map(([p]) => say(p)).join('; '));
  }
});

test('every pipe-to-ground has its other end within reach: 10 tiles from end to end', () => {
  for (const s of sites) {
    const ends = s.rows.filter((r) => r.name === 'pipe-to-ground'), at = new Map(ends.map((r) => [key(r.x, r.y), r]));
    const other = (r: Row): Row | undefined => { const [dx, dy] = STEP[r.direction!]; for (let i = 1; i <= 10; i++) { const q = at.get(key(r.x - dx * i, r.y - dy * i)); if (q && STEP[q.direction!][0] === -dx && STEP[q.direction!][1] === -dy) return q; } return undefined; };
    for (const r of ends) { const q = other(r); assert.ok(q && other(q) === r, s.what + ': ' + say(r) + ' ends nowhere'); }
  }
});

test('a line begins and ends on a tile that no part of its anchor takes: route_belt and route_pipe want it free', () => {
  for (const r of runs) for (const [end, text] of [['from', r.from], ['to', r.to]] as const) {
    const m = /^(\S+) (-?[\d.]+),(-?[\d.]+)$/.exec(text);
    if (!m || r.what === 'big-electric-pole') continue;
    assert.ok(m[1]! in base.anchors, text);
    for (const other of [false, true]) assert.ok(!site(m[1]!, other).some((x) => tiles(x).includes(key(Number(m[2]), Number(m[3])))), r.what + ' ' + end + ' ' + text + ' is taken');
  }
});

test('chemistry: coal and calcite come in from both sides of the first belt, so each keeps its own lane', () => {
  const rows = site('chem', false), belt = (x: number, y: number) => rows.find((r) => r.name === 'transport-belt' && r.x === x && r.y === y)?.direction;
  assert.deepEqual([belt(2, -16), belt(3, -16), belt(4, -16), belt(3, -17)], ['east', 'south', 'west', undefined]); // a belt behind the first would make two more side feeds of these
  const into = (why: string) => base.stages.find((s) => s.id === 'D')!.runs!.find((r) => (r as { why?: string }).why === why)!.to;
  assert.deepEqual([into('coal'), into('calcite')], ['chem 1,-16', 'chem 5,-16']);
});

test('stage D stands without what is not researched yet: no turbine, no big drill, no recipe of tungsten', () => {
  for (const g of base.stages.find((s) => s.id === 'D')!.groups) for (const r of g.rows) assert.ok(!/turbine|big-mining-drill/.test(r.name) && !/tungsten|metallurgic|^coal-liquefaction/.test(r.recipe ?? ''), g.name + ': ' + say(r));
});

test('no rocket is heavier than allowed and the kilograms add up', () => {
  for (const t of base.cargo.trips) for (const [i, r] of t.rockets.entries()) {
    for (const item of Object.keys(r.items)) assert.ok(KG[item], 'no weight for ' + item);
    const kg = Object.entries(r.items).reduce((sum, [item, n]) => sum + n * KG[item], 0);
    assert.ok(kg <= base.cargo.limits.kg_per_rocket + 0.01, 'trip ' + t.trip + ' rocket ' + (i + 1) + ': ' + kg);
    assert.ok(Math.abs(kg - r.kg) < 1, 'trip ' + t.trip + ' rocket ' + (i + 1) + ' says ' + r.kg + ', items weigh ' + kg);
  }
});

test('plastic block: a cell has the machines for 60 plastic a minute, its belts and pipe go through it, and three stand one below the other', () => {
  const rows = groups.find((g) => g.name === 'plastic-cell-1')!.rows, at = (n: string, x: number, y: number) => rows.find((r) => r.name === n && r.x === x && r.y === y)?.direction;
  // Crafts a minute of one machine at speed 1 (recipes of 2.1.28): refinery 12, both crackers 30, plastic 60, water 60, steam 120.
  const count = (recipe: string) => rows.filter((r) => r.recipe === recipe).length, heavy = count('simple-coal-liquefaction') * 12 * 50;
  const light = Math.min(heavy / 40, count('heavy-oil-cracking') * 30) * 30, gas = Math.min(light / 30, count('light-oil-cracking') * 30) * 20, water = (heavy / 40 + light / 30) * 30;
  assert.deepEqual([heavy, light, gas, gas / 20 * 2], [1200, 900, 600, 60]);
  assert.ok(count('plastic-bar') * 60 >= gas / 20 && count('steam-condensation') * 60 * 90 >= water && count('acid-neutralisation') * 120 * 1000 >= water / 90 * 1000);
  for (let y = 0; y < 18; y++) assert.deepEqual([at('transport-belt', 0, y), at('transport-belt', 1, y), at('transport-belt', -7, y)], ['south', 'south', 'north'], String(y));
  assert.ok(rows.some((r) => r.name === 'pipe' && r.x === 8 && r.y === 0) && rows.some((r) => r.name === 'pipe' && r.x === 8 && r.y === 17));
  const on = new Set<string>();
  for (const dy of [0, 18, 36]) for (const r of rows) for (const t of tiles({ ...r, y: r.y + dy })) { assert.ok(!on.has(t), say(r)); on.add(t); }
  // Drills of 30 a minute: 270 coal and 68 calcite for a cell, three mines on one belt of 900.
  const drills = (g: string) => groups.find((x) => x.name === g)!.rows.filter((r) => r.name === 'electric-mining-drill').length * 30;
  assert.ok(drills('cell-coal-1') >= 270 && drills('cell-coal-1') * 3 <= 900 && drills('cell-calcite') >= 3 * 68);
});
