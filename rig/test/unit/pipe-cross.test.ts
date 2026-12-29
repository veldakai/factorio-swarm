// Unit: route_pipe across other fluids' pipes: one pipe-to-ground pair over a row, a pair from the first tile when a foreign pipe is
// right ahead, a standing underground line left alone, and a refusal that names what is in the way. The world is a fake.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BESIDE, groundOf, mark, routeBelt, TAKEN, UNDER_NS, type Route, type RouteHands } from '../../src/routines/belt-route.ts';
import { layPipe, PIPES, WHAT, type PipeOptions } from '../../src/routines/pipe-route.ts';
import { routePipeTool } from '../../../agent/src/tools.ts';
import { DIR_NUM, tileOf } from '../../src/build.ts';
import { Memory } from '../../src/memory.ts';

type T = { x: number; y: number };
const P = (x: number, y: number): T => ({ x, y });
const key = (t: T) => `${t.x},${t.y}`;
const SIDES = [P(0, -1), P(1, 0), P(0, 1), P(-1, 0)];
const add = (a: T, b: T) => P(a.x + b.x, a.y + b.y);
const good = (r: ReturnType<typeof routeBelt>): Route => { assert.ok(r.ok, JSON.stringify(r)); return r; };
const at = (r: Route) => r.entities.map((e) => `${e.name === 'pipe' ? 'p' : 'u'}${key(tileOf(e))}`);

/** A foreign pipe row at y across the whole land, as the look marks it: taken, the tiles above and below beside. */
const row = (g: ReturnType<typeof groundOf>, y: number) => { for (let x = g.x; x < g.x + g.w; x++) { mark(g, P(x, y), TAKEN); mark(g, P(x, y - 1), BESIDE); mark(g, P(x, y + 1), BESIDE); } };

test('a foreign pipe row between start and goal is crossed by one pair', () => {
  const g = groundOf(-10, -10, 21, 21);
  row(g, 0);
  const r = good(routeBelt(P(0, 4), P(0, -4), g, { pipe: true, underground: 9 }));
  assert.equal(r.undergrounds, 1);
  for (const e of r.entities.filter((x) => x.name === 'pipe')) assert.ok(Math.abs(tileOf(e).y) > 1, `plain pipe beside the row: ${at(r)}`);
});

test('a standing underground of another fluid on the same column is not run along', () => {
  const g = groundOf(-10, -10, 21, 21);
  row(g, 0);
  for (let y = -10; y <= 10; y++) mark(g, P(0, y), UNDER_NS);
  const r = good(routeBelt(P(0, 4), P(0, -4), g, { pipe: true, underground: 9 }));
  for (let i = 0; i + 1 < r.entities.length; i++) {
    const a = tileOf(r.entities[i]!), b = tileOf(r.entities[i + 1]!);
    if (Math.abs(a.y - b.y) > 1) assert.notEqual(a.x, 0, `a north-south pair on the taken column: ${at(r)}`);
  }
});

type Pipe = { fluid: string };
/** Foreign pipes, walls (a name per tile) and one machine port below the start that gives electrolyte. */
function world(pipes: Map<string, Pipe>, walls: Map<string, string>, port: T, plants: { at: T; port: T; fluid: string; name?: string }[] = []) {
  const own = new Map<string, { name: string; d: number }>();
  const machine = { x0: port.x, y0: port.y + 1, x1: port.x, y1: port.y + 1 };
  const taken = (t: T) => pipes.has(key(t)) || plants.some((m) => key(m.at) === key(t)) || walls.has(key(t)) || own.has(key(t)) || key(t) === key(P(machine.x0, machine.y0));
  const piece = (name: string, t: T, fluid: string | undefined, conns: object[], d = 0) => ({ name, type: name, d, x0: t.x, y0: t.y, x1: t.x, y1: t.y, fluid, conns });
  const parse = (k: string) => { const [x, y] = k.split(',').map(Number); return P(x!, y!); };
  const pieces = () => [
    piece('chemical-plant', P(machine.x0, machine.y0), 'electrolyte', [{ at: port, fluid: 'electrolyte', ...(own.has(key(port)) ? { to: port } : {}) }]),
    ...plants.map((m) => piece(m.name ?? 'chemical-plant', m.at, '', [{ at: m.port, fluid: m.fluid }])),
    ...[...pipes].map(([k, p]) => piece('pipe', parse(k), p.fluid, SIDES.map((s) => { const n = add(parse(k), s); return { at: n, ...(pipes.has(key(n)) ? { to: n } : {}) }; }))),
    ...[...own].map(([k, p]) => piece(p.name, parse(k), 'electrolyte', [], p.d)),
  ];
  const ground = (a: any) => Array.from({ length: a.h }, (_, j) => Array.from({ length: a.w }, (_, i) => {
    const t = P(a.x + i, a.y + j);
    if (taken(t)) return '1';
    return !a.ends.some((e: T) => key(e) === key(t)) && SIDES.some((s) => pipes.has(key(add(t, s)))) ? BESIDE.toString(36) : '0';
  }).join(''));
  const h = {
    name: 'a1', looks: { memory: new Memory(), map: async (box: any) => ({ ok: true, value: { rect: box } }), changed: () => {} },
    window: { w: 1280, h: 720, pxPerPt: 2 },
    changed: () => {}, closeMap: async () => ({ ok: true }), closeGui: async () => ({ ok: true }), releaseAll: async () => {}, clearCursor: async () => ({ ok: true }),
    self: async () => ({ tick: 1, render_mode: 'chart', inventory: [{ name: 'pipe', count: 500 }, { name: 'pipe-to-ground', count: 500 }] }),
    view: async () => ({ position: P(0, 0), zoom: 1, render_mode: 'chart', density: 2 }),
    bridge: { raw: async (r: any) => {
      const A = JSON.parse(r.code.match(/\[==\[(.*)\]==\]/s)![1]), code: string = r.code;
      const on = (t: T) => walls.has(key(t)) ? [{ name: walls.get(key(t)), ...t }] : pipes.has(key(t)) ? [{ name: 'pipe', fluid: pipes.get(key(t))!.fluid, box: true, ...t }] : [];
      const answer = code.includes(WHAT.slice(-200)) ? { on: on(A), beside: SIDES.flatMap((s) => on(add(P(A.x, A.y), s))) }
        : code.includes(PIPES.slice(-200)) ? pieces()
        : code.includes('fluidbox_prototypes') ? { 'pipe-to-ground': { name: 'pipe-to-ground', pipe_underground: 10, box: { left_top: P(0, 0), right_bottom: P(1, 1) }, fluidboxes: {} } }
        : code.includes('string.format') ? ground(A)
        : code.includes('iron(') ? [1, 5]
        : {};
      return { ok: true, result: JSON.stringify(answer) };
    } },
  } as unknown as RouteHands;
  const build: PipeOptions['build'] = async (_h, list, o) => {
    for (const e of list) own.set(key(tileOf(e)), { name: e.name, d: e.direction ? DIR_NUM[e.direction] : 0 });
    o.into!.placed.pipe = (o.into!.placed.pipe ?? 0) + list.length;
    return o.into!;
  };
  return { h, own, build };
}
const rowOf = (y: number, fluid: string, from = -40, to = 40) => Array.from({ length: to - from + 1 }, (_, i) => [key(P(from + i, y)), { fluid }] as [string, Pipe]);

test('a start with a foreign pipe directly ahead tunnels under it from the first tile, and is built to the end', async () => {
  // as at juno's electrolyte output: holmium solution right ahead, light oil further on
  const w = world(new Map([...rowOf(-1, 'holmium-solution'), ...rowOf(-6, 'light-oil')]), new Map(), P(0, 0));
  const r = await layPipe(w.h, { from: P(0, 0), to: P(0, -10), build: w.build });
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual(w.own.get('0,0'), { name: 'pipe-to-ground', d: DIR_NUM.south }, 'its mouth to the output');
  for (const [k, p] of w.own) if (p.name === 'pipe') assert.ok(![-2, 0, -5, -7].includes(Number(k.split(',')[1])), `plain pipe beside a foreign row at ${k}`);
});

test('a boxed-in goal: the answer names the tile and what stands there, and that a tunnel was tried', async () => {
  const goal = P(0, -12), walls = new Map<string, string>();
  for (let i = -13; i <= 13; i++) for (const t of [P(i, -13), P(i, 13), P(-13, i), P(13, i)]) walls.set(key(add(goal, t)), 'stone-wall');
  for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) if (dx || dy) walls.set(key(add(goal, P(dx, dy))), 'roboport');
  // and nothing to come up from: every tile in a line with the goal is built on as far as a pair reaches
  for (let n = 1; n <= 11; n++) for (const s of SIDES) walls.set(key(P(goal.x + s.x * n, goal.y + s.y * n)), 'roboport');
  const w = world(new Map(), walls, P(0, 0));
  const r = await layPipe(w.h, { from: P(0, 0), to: goal, dryRun: true });
  assert.ok(!r.ok, JSON.stringify(r));
  assert.match(r.reason, /^no way for a pipe from 0,0 to 0,-12; in the way: roboport at -?\d+,-?\d+\. Pipe-to-ground pairs \(at most 9 tiles between the ends\) were tried\. The last tile 0,-12 is enclosed: every tile beside it is taken \(north something with no fluid, east something with no fluid, south something with no fluid, west something with no fluid\)$/);
});

test('an enclosed start is named, with the kinds beside it', async () => {
  const walls = new Map(SIDES.map((s) => [key(s), 'stone-wall'] as [string, string]));
  walls.delete('0,1'); // the port machine stands there
  for (let n = 2; n <= 12; n++) walls.set(key(P(0, -n + 1)), 'stone-wall'); // and nowhere to come up
  const r = await layPipe(world(new Map([['1,0', { fluid: 'water' }]]), walls, P(0, 0)).h, { from: P(0, 0), to: P(0, -12), dryRun: true });
  assert.ok(!r.ok, JSON.stringify(r));
  assert.match(r.reason, /\. The first tile 0,0 is enclosed: every tile beside it is taken \(north something with no fluid, east pipe holding water, south chemical-plant holding electrolyte, west something with no fluid\)$/);
});

test('a boxed start that a tunnel can leave is not called enclosed', async () => {
  const walls = new Map(SIDES.map((s) => [key(s), 'stone-wall'] as [string, string]));
  walls.delete('0,1'); // the port machine stands there: a pipe-to-ground may leave northward and come up at 0,-2
  for (let y = -6; y >= -16; y--) for (let x = -90; x <= 90; x++) walls.set(key(P(x, y)), 'stone-wall');
  const r = await layPipe(world(new Map(), walls, P(0, 0)).h, { from: P(0, 0), to: P(0, -24), dryRun: true });
  assert.ok(!r.ok, JSON.stringify(r));
  assert.match(r.reason, /^no way for a pipe from 0,0 to 0,-24/);
  assert.doesNotMatch(r.reason, /enclosed/);
});

test('a band of another fluid wider than a pair reaches is named', async () => {
  const w = world(new Map(Array.from({ length: 10 }, (_, i) => rowOf(-3 - i, 'water', -90, 90)).flat()), new Map(), P(0, 0));
  const r = await layPipe(w.h, { from: P(0, 0), to: P(0, -16), dryRun: true });
  assert.ok(!r.ok, JSON.stringify(r));
  assert.match(r.reason, /leave them standing.*\. The lines of other fluids across the way \(water\) are wider than a pipe-to-ground reaches \(9 tiles between its ends\)$/);
});

test('route_pipe marks the same refusal for the same call as such, and not once the answer changed', async () => {
  const walls = new Map([['0,-8', 'roboport']]);
  const w = world(new Map(), walls, P(0, 0)), tool = routePipeTool();
  const call = { from_x: 0.5, from_y: 0.5, to_x: 0.5, to_y: -7.5, fluid: '', dry_run: true, reason: '' };
  const run = async (more: object = {}) => String((await tool.run(w.h as never, { ...call, ...more }) as { reason?: string }).reason);
  const first = await run();
  assert.match(first, /^the last tile 0,-8 is taken; in the way: roboport/);
  for (const n of [2, 3, 4]) assert.match(await run(), /^nothing changed since your last call \(\d+ s ago\): the same answer\. the last tile 0,-8 is taken/, `call ${n}`);
  walls.set('0,-8', 'stone-wall');
  assert.match(await run(), /^the last tile 0,-8 is taken; in the way: stone-wall/, 'the land changed');
  assert.match(await run({ dry_run: false }), /^the last tile/, 'another call');
  await run();
  assert.equal(await run({ to_x: 5.5, to_y: 0.5 }), 'undefined', 'a different call that succeeds');
  assert.match(await run(), /^the last tile 0,-8 is taken/, 'no longer the last call');
});

test('an end that is taken says by what, and a dry run lists its tunnels', async () => {
  const taken = world(new Map(), new Map([['0,-8', 'roboport']]), P(0, 0));
  const r = await layPipe(taken.h, { from: P(0, 0), to: P(0, -8), dryRun: true });
  assert.ok(!r.ok && /the last tile 0,-8 is taken; in the way: roboport at 0,-8\. Next: /.test(r.reason), JSON.stringify(r));
  const d = await layPipe(world(new Map(rowOf(-4, 'water')), new Map(), P(0, 0)).h, { from: P(0, 0), to: P(0, -8), dryRun: true });
  assert.ok(d.ok && d.tunnels?.length === 1 && /^0,-\d to 0,-\d$/.test(d.tunnels[0]!), JSON.stringify(d));
});

test('a lone stub with no port is joined', async () => {
  const w = world(new Map([['0,-8', { fluid: '' }]]), new Map(), P(0, 0));
  const r = await layPipe(w.h, { from: P(0, 0), to: P(0, -8), build: w.build });
  assert.ok(r.ok, JSON.stringify(r));
  assert.ok(w.own.has('0,-7'), 'the run comes up to the pipe');
});

test('an end on a pipe of another fluid is refused with the fluid and what to do', async () => {
  const w = world(new Map([['0,-8', { fluid: 'water' }]]), new Map(), P(0, 0));
  const r = await layPipe(w.h, { from: P(0, 0), to: P(0, -8), dryRun: true });
  assert.ok(!r.ok, JSON.stringify(r));
  assert.match(r.reason, /last tile 0,-8 holds water, this line carries electrolyte: never joined\. Next: pick up the pipe at 0,-8 \(pick_up_entity\), then call route_pipe with the same ends$/);
});

/** An end on the stub at 0,-8, with what else stands round it. */
const onStub = async (more: [string, Pipe][] = [], plants: Parameters<typeof world>[3] = []) => {
  const w = world(new Map([['0,-8', { fluid: '' }], ...more]), new Map(), P(0, 0), plants);
  return { w, r: await layPipe(w.h, { from: P(0, 0), to: P(0, -8), build: w.build }) };
};
const ELSE = 'and end the pipe elsewhere, at a port or pipe of your own fluid';
const NEVER = `never joined. The pipe there is part of a line: leave it standing ${ELSE}`;

test('a lone empty stub at a port of the line fluid, or of none, is joined', async () => {
  for (const fluid of ['electrolyte', '']) {
    const { w, r } = await onStub([], [{ at: P(1, -8), port: P(0, -8), fluid }]);
    assert.ok(r.ok, JSON.stringify(r));
    assert.ok(w.own.has('0,-7'), 'the run comes up to the stub');
  }
});

test('a stub with a second pipe behind it is refused, naming that pipe', async () => {
  const { w, r } = await onStub([['1,-8', { fluid: '' }]]);
  assert.ok(!r.ok, JSON.stringify(r));
  assert.equal(r.reason, `the pipe on the last tile 0,-8 is joined to the pipe at 1,-8: ${NEVER}`);
  assert.equal(w.own.size, 0);
});

test('a stub beside a storage tank is refused', async () => {
  const { w, r } = await onStub([], [{ at: P(1, -8), port: P(0, -8), fluid: '', name: 'storage-tank' }]);
  assert.ok(!r.ok, JSON.stringify(r));
  assert.equal(r.reason, `the pipe on the last tile 0,-8 is joined to the storage-tank at 1,-8: ${NEVER}`);
  assert.equal(w.own.size, 0);
});

test('a stub at a port of another fluid is refused, naming the machine', async () => {
  const { w, r } = await onStub([], [{ at: P(1, -8), port: P(0, -8), fluid: 'holmium-solution' }]);
  assert.ok(!r.ok, JSON.stringify(r));
  assert.equal(r.reason, "the pipe on the last tile 0,-8 leads to a port of the chemical-plant at 1,-8 for holmium-solution, this line carries electrolyte: never joined. The line there belongs to holmium-solution: leave it standing " + ELSE);
  assert.equal(w.own.size, 0);
});

test('with no remembered path, a joined start pipe of a dry line of one fluid is ended on only by naming it', async () => {
  const w = world(new Map([['0,0', { fluid: '' }]]), new Map(), P(0, 0), [{ at: P(1, 0), port: P(0, 0), fluid: '', name: 'storage-tank' }]);
  const r = await layPipe(w.h, { from: P(0, 0), to: P(0, -8), build: w.build });
  assert.ok(!r.ok, JSON.stringify(r));
  assert.equal(r.reason, 'the pipe on the first tile 0,0 is joined to the storage-tank at 1,0: never joined. Next: call route_pipe with the same ends and fluid "electrolyte": it ends on that pipe');
  assert.equal(w.own.size, 0);
});

test('no way between foreign lines: the blocking pipes are named, with a next step', async () => {
  const walls = new Map<string, string>();
  for (let n = 2; n <= 11; n++) for (const s of SIDES) walls.set(key(P(s.x * n, -12 + s.y * n)), 'roboport');
  const ring = SIDES.map((s) => [key(add(P(0, -12), s)), { fluid: 'water' }] as [string, Pipe]);
  const w = world(new Map(ring), walls, P(0, 0));
  const r = await layPipe(w.h, { from: P(0, 0), to: P(0, -12), dryRun: true });
  assert.ok(!r.ok, JSON.stringify(r));
  assert.match(r.reason, /^no way for a pipe from 0,0 to 0,-12\. Blocking: (pipe at -?\d+,-?\d+ \(water\)(, )?){1,4}\. Those are lines of other fluids: leave them standing\. If this line is to carry that fluid, call again with fluid set to it\. The last tile 0,-12 is enclosed: every tile beside it is taken \(north pipe holding water, east pipe holding water, south pipe holding water, west pipe holding water\)$/);
});
