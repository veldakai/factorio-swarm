// Unit: the Fulgora science cell (rig/data/bases/fulgora-science-cell.json): nothing overlaps, each fluid reaches the ports of its machine
// and no two fluids touch.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { connections, DIRS, target, vec, type Dir, type Proto } from '../../src/build.ts';
import { readBase, type Base, type Row } from '../../src/routines/base-plan.ts';

const SIDE: Record<string, number> = { 'electromagnetic-plant': 4, substation: 2 };
// The plant's pipe_connections as the game defines them (2.1.28, data/space-age/prototypes/entity/entities.lua, "electromagnetic-plant"),
// facing north, in the order of its fluid boxes: two inputs, then two outputs.
const port = (x: number, y: number, dir: Dir) => ({
  production: '', conns: [{ positions: [{ x, y }, { x: -y, y: x }, { x: -x, y: -y }, { x: y, y: -x }], dir, flow: 'input-output' }],
});
const PLANT = { fluidboxes: [port(-1.5, 0.5, 'west'), port(1.5, -0.5, 'east'), port(0.5, 1.5, 'south'), port(-0.5, -1.5, 'north')] } as unknown as Proto;
// A recipe's fluids take the boxes in the recipe's order.
const FLUIDS: Record<string, (string | undefined)[]> = {
  electrolyte: ['heavy-oil', 'holmium-solution', 'electrolyte', undefined],
  'electromagnetic-science-pack': ['electrolyte', 'holmium-solution', undefined, undefined],
};

const base = readBase('fulgora-science-cell') as Base;
const rows = base.stages.flatMap((s) => s.groups.flatMap((g) => g.rows));
const key = (x: number, y: number) => `${x},${y}`;
const tiles = (r: Row): string[] => {
  const n = SIDE[r.name] ?? 1, out: string[] = [];
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) out.push(key(r.x - (n - 1) / 2 + i, r.y - (n - 1) / 2 + j));
  return out;
};
const taken = new Set(rows.flatMap(tiles));
const pipes = new Map(rows.filter((r) => r.name === 'pipe' || r.name === 'pipe-to-ground').map((r) => [key(r.x, r.y), r]));
const ports = rows.filter((r) => r.recipe).flatMap((r) => connections(PLANT, r, r.direction!).map((c) => ({ ...c, fluid: FLUIDS[r.recipe!]![c.fluidbox], recipe: r.recipe! })));
const open = (r: Row): Dir[] => (r.name === 'pipe' ? DIRS : [r.direction!]);
const step = (r: { x: number; y: number }, d: Dir) => key(r.x + vec(d).x, r.y + vec(d).y);
const back = (d: Dir): Dir => DIRS[(DIRS.indexOf(d) + 2) % 4]!;
/** The other end of an underground pair: the first pipe-to-ground behind it that faces the other way. */
const partner = (r: Row): Row | undefined => {
  for (let i = 1; i <= 10; i++) {
    const o = pipes.get(key(r.x - vec(r.direction!).x * i, r.y - vec(r.direction!).y * i));
    if (o?.name === 'pipe-to-ground' && o.direction === back(r.direction!)) return o;
  }
  return undefined;
};

/** The fluid of every pipe: spread from the machines' ports along what is joined. */
function fluids(): Map<string, string> {
  const of = new Map<string, string>();
  const put = (k: string, fluid: string) => {
    const r = pipes.get(k)!;
    if (of.has(k)) return assert.equal(of.get(k), fluid, `two fluids in the pipe at ${k}`);
    of.set(k, fluid);
    for (const d of open(r)) { const o = pipes.get(step(r, d)); if (o && open(o).includes(back(d))) put(step(r, d), fluid); }
    if (r.name === 'pipe-to-ground') { const o = partner(r); assert.ok(o, `no other end for the pipe-to-ground at ${k}`); put(key(o.x, o.y), fluid); }
  };
  for (const p of ports) {
    const t = target(p), k = key(t.x, t.y), r = pipes.get(k);
    if (p.fluid && r && open(r).includes(back(p.dir))) put(k, p.fluid);
  }
  return of;
}

test('the cell loads, is for Fulgora and holds only its parts', () => {
  assert.equal(base.planet, 'fulgora');
  assert.deepEqual(rows.flatMap((r) => r.recipe ?? []).sort(), ['electrolyte', 'electromagnetic-science-pack']);
  for (const [name, n] of Object.entries({ substation: 1, 'lightning-rod': 1, 'fast-inserter': 4, 'requester-chest': 3, 'passive-provider-chest': 1 }))
    assert.equal(rows.filter((r) => r.name === name).length, n, name);
});

test('no two entities overlap', () => {
  const all = rows.flatMap(tiles);
  assert.equal(new Set(all).size, all.length);
});

test('each machine gets and gives its fluids at its own ports, and every pipe carries one', () => {
  const of = fluids();
  assert.equal(of.size, pipes.size, 'a pipe joined to no machine');
  for (const p of ports) {
    const t = target(p), k = key(t.x, t.y), r = pipes.get(k);
    if (!p.fluid) { assert.ok(!r || !open(r).includes(back(p.dir)), `a pipe at an unused port, ${k}`); continue; }
    assert.ok(r && open(r).includes(back(p.dir)), `${p.recipe}: no pipe for ${p.fluid} at ${k}`);
    assert.equal(of.get(k), p.fluid, `${p.recipe} at ${k}`);
  }
});

test('no plain pipe lies beside a pipe or a port of another fluid', () => {
  const of = fluids();
  for (const [k, r] of pipes) {
    if (r.name !== 'pipe') continue;
    for (const d of DIRS) {
      const n = step(r, d), other = of.get(n);
      if (other) assert.equal(other, of.get(k), `pipes at ${k} and ${n}`);
      for (const p of ports) if (p.fluid && key(p.tile.x, p.tile.y) === n) assert.equal(p.fluid, of.get(k), `pipe at ${k} beside a port at ${n}`);
    }
  }
});

test('holmium-solution and heavy-oil have an inlet whose open end faces out to free ground', () => {
  const of = fluids();
  for (const [k, fluid, dir] of [['0,2', 'holmium-solution', 'south'], ['-6,0', 'heavy-oil', 'west']] as const) {
    const r = pipes.get(k)!;
    assert.deepEqual([r.name, r.direction, of.get(k)], ['pipe-to-ground', dir, fluid]);
    for (let x = r.x + vec(dir).x, y = r.y + vec(dir).y; Math.abs(x) <= 8 && Math.abs(y) <= 6; x += vec(dir).x, y += vec(dir).y)
      assert.ok(!taken.has(key(x, y)), `${key(x, y)} is in the way of the ${fluid} line`);
  }
});
