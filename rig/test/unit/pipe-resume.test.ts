// Unit: route_pipe going on with a line: a foreign pipe laid across it between two calls, a half-laid line with no remembered path,
// uncharted land in the way, and what a partial result says. The world is a fake; the parts are "built" straight into it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { layPipe, longestWall, PIPES } from '../../src/routines/pipe-route.ts';
import type { RouteHands } from '../../src/routines/belt-route.ts';
import { Memory } from '../../src/memory.ts';
import { DIR_NUM, tileOf } from '../../src/build.ts';

type T = { x: number; y: number };
const P = (x: number, y: number): T => ({ x, y });
const key = (t: T) => `${t.x},${t.y}`;
const STEP: Record<number, T> = { 0: P(0, -1), 4: P(1, 0), 8: P(0, 1), 12: P(-1, 0) };
const add = (a: T, b: T, n = 1) => P(a.x + b.x * n, a.y + b.y * n);

type Thing = { name: 'pipe' | 'pipe-to-ground'; d: number; fluid?: string };
/** A world of pipes. Pipes join their neighbours, a pipe-to-ground its mouth and its pair. */
function world(uncharted: (t: T) => boolean = () => false) {
  const at = new Map<string, Thing>();
  const sides = (t: T, x: Thing) => (x.name === 'pipe' ? [0, 4, 8, 12] : [x.d]).map((d) => add(t, STEP[d]));
  const meets = (t: T, u: T) => { const x = at.get(key(u)); return !!x && sides(u, x).some((s) => key(s) === key(t)); };
  const pair = (t: T, x: Thing): T | undefined => {
    for (let n = 1; n <= 10; n++) {
      const u = add(t, STEP[x.d], -n), y = at.get(key(u));
      if (y?.name === 'pipe-to-ground' && y.d === (x.d + 8) % 16) return u;
    }
    return undefined;
  };
  const pieces = (a: any) => [...at].flatMap(([k, x]) => {
    const [px, py] = k.split(',').map(Number), t = P(px, py);
    if (px < a.x || py < a.y || px >= a.x + a.w || py >= a.y + a.h) return [];
    const under = x.name === 'pipe-to-ground', u = under ? pair(t, x) : undefined;
    return [{ name: x.name, type: x.name, d: x.d, x0: px, y0: py, x1: px, y1: py, fluid: x.fluid,
      conns: [...sides(t, x).map((s) => ({ at: s, ...(meets(t, s) ? { to: s } : {}) })), ...(under ? [{ at: u ?? add(t, STEP[x.d], -10), under: true, ...(u ? { to: u } : {}) }] : [])] }];
  });
  const ground = (a: any) => Array.from({ length: a.h }, (_, j) => Array.from({ length: a.w }, (_, i) => {
    const t = P(a.x + i, a.y + j), own = new Set((a.own ?? []).map(key)), end = a.ends.some((e: T) => key(e) === key(t));
    if (uncharted(t)) return '7';
    if (at.has(key(t))) return '1';
    return !end && [0, 4, 8, 12].some((d) => { const u = add(t, STEP[d]); return at.has(key(u)) && !own.has(key(u)); }) ? '1' : '0';
  }).join(''));
  const h = {
    name: 'a1', looks: { memory: new Memory(), map: async (box: any) => ({ ok: true, value: { rect: box } }) },
    window: { w: 1280, h: 720, pxPerPt: 2 },
    closeGui: async () => ({ ok: true }), releaseAll: async () => {}, clearCursor: async () => ({ ok: true }),
    self: async () => ({ tick: 1, render_mode: 'chart', inventory: [{ name: 'pipe', count: 500 }, { name: 'pipe-to-ground', count: 500 }] }),
    view: async () => ({ position: P(0, 0), zoom: 1, render_mode: 'chart', density: 2 }),
    bridge: { raw: async (r: any) => {
      const A = JSON.parse(r.code.match(/\[==\[(.*)\]==\]/s)![1]), code: string = r.code;
      const answer = code.includes('fluidbox_prototypes') ? { 'pipe-to-ground': { name: 'pipe-to-ground', pipe_underground: 10, box: { left_top: P(0, 0), right_bottom: P(1, 1) }, fluidboxes: {} } }
        : code.includes('string.format') ? ground(A)
        : code.includes('e.ghost') || code.includes('c.under') || code.includes("connection_type == 'underground'") ? pieces(A)
        : code.includes('iron(') ? [1, 5]
        : {};
      return { ok: true, result: JSON.stringify(answer) };
    } },
  } as unknown as RouteHands;
  /** Stands in for buildParts: places up to limit pieces in all, then the call is out of time. */
  const builder = (limit: number) => {
    let n = 0;
    return (async (_h: unknown, part: any[], o: any) => {
      for (const e of part) {
        const t = tileOf(e);
        if (at.has(key(t))) { o.into.already++; continue; }
        if (n >= limit) { o.into.stop = { why: 'time', reason: 'time ran out' }; break; }
        n++; at.set(key(t), { name: e.name, d: e.direction ? DIR_NUM[e.direction as 'east'] : 0 });
        o.into.placed[e.name] = (o.into.placed[e.name] ?? 0) + 1;
      }
      return o.into;
    }) as any;
  };
  const pipes = (fluid: string, ...tiles: T[]) => { for (const t of tiles) at.set(key(t), { name: 'pipe', d: 0, fluid }); };
  return { h, at, builder, pipes };
}
const RUN = { from: P(0, 0), to: P(120, 0) };
const column = (x: number) => Array.from({ length: 11 }, (_, i) => P(x, i - 5));
const lost = (w: ReturnType<typeof world>) => { (w.h.looks as any).memory = new Memory(); };

test('the sense the fake answers is the pipes one', () => assert.match(PIPES, /connection_type == 'underground'/));

test('a partial result says how many tiles are left and where the same call goes on', async () => {
  const w = world(), r = await layPipe(w.h, { ...RUN, build: w.builder(10) });
  assert.ok(r.ok && r.next, JSON.stringify(r));
  assert.match(r.next, /^time ran out, \d+ tiles left: call route_pipe again with the same ends, it goes on from \d+,0$/);
  const [, left, x] = r.next.match(/(\d+) tiles left.*from (\d+),0/)!;
  assert.equal(Number(left) + Number(x), 120);
  assert.ok(w.at.has(`${x},0`));
});

test('a long run is pairs: the dry run says the surface tiles, and no stretch walls a player in', async () => {
  const w = world(), r = await layPipe(w.h, { from: P(0, 0), to: P(270, 0), dryRun: true });
  assert.ok(r.ok && r.surface_tiles! <= 60 && r.longest_wall! <= 3, JSON.stringify(r));
  assert.equal(longestWall([{ name: 'pipe', x: 0.5, y: 0.5 }, { name: 'pipe', x: 1.5, y: 0.5 }, { name: 'pipe', x: 9.5, y: 0.5 }]), 2);
});

test('a teammate water pipe laid across between two calls is not joined: a new way goes round it', async () => {
  const w = world(), first = await layPipe(w.h, { ...RUN, build: w.builder(10) });
  assert.ok(first.ok && first.next, JSON.stringify(first));
  w.pipes('water', ...column(80));
  const r = await layPipe(w.h, { ...RUN, build: w.builder(999) });
  assert.ok(r.ok && !r.next, JSON.stringify(r));
  for (const t of column(80)) assert.deepEqual(w.at.get(key(t)), { name: 'pipe', d: 0, fluid: 'water' });
  // nothing of ours beside the water
  for (const t of column(80)) for (const dx of [-1, 1]) assert.equal(w.at.has(`${t.x + dx},${t.y}`), false, `ours at ${t.x + dx},${t.y}`);
  assert.ok(w.at.has('120,0'));
});

test('a foreign pipe already joined to the line stops the call and is named', async () => {
  const w = world(), first = await layPipe(w.h, { ...RUN, build: w.builder(1) });
  assert.ok(first.ok, JSON.stringify(first));
  w.pipes('water', P(0, 1), P(0, 2));
  const r = await layPipe(w.h, { ...RUN, build: w.builder(999) });
  assert.ok(!r.ok && /holding water at 0,1.*not of this line/.test(r.reason), JSON.stringify(r));
});

test('a wall of foreign pipe too wide to pass is named', async () => {
  const w = world(), first = await layPipe(w.h, { ...RUN, build: w.builder(1) });
  assert.ok(first.ok, JSON.stringify(first));
  for (let x = 60; x <= 75; x++) for (let y = -90; y <= 90; y++) w.pipes('water', P(x, y));
  const r = await layPipe(w.h, { ...RUN, build: w.builder(999) });
  assert.ok(!r.ok && /the pipe.* holding water at \d+,-?\d+ is across the way/.test(r.reason), JSON.stringify(r));
});

for (const limit of [3, 10, 11]) {
  test(`with no remembered path the half-laid line of ${limit} pieces is followed and finished`, async () => {
    const w = world(), first = await layPipe(w.h, { ...RUN, build: w.builder(limit) });
    assert.ok(first.ok && first.next, JSON.stringify(first));
    const had = w.at.size;
    lost(w);
    const r = await layPipe(w.h, { ...RUN, build: w.builder(999) });
    if (!r.ok) { assert.match(r.reason, /pipe-to-ground without its pair at \d+,0: pick it up/); return; }
    assert.ok(!r.next && w.at.size > had && w.at.has('120,0'), JSON.stringify(r));
  });
}

test('uncharted land in the middle is said, with the tile', async () => {
  const w = world((t) => t.x >= 50 && t.x < 70), r = await layPipe(w.h, { ...RUN, dryRun: true });
  assert.ok(!r.ok && /50,0 on the way is not charted/.test(r.reason), JSON.stringify(r));
});
