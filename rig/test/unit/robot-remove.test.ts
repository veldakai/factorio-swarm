// robot_remove against a fake map: a deconstruction planner that marks what its drag touches, R that turns (or not) on the map.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { robotRemove, INFO, type RobotRemoveOptions } from '../../src/routines/robot-remove.ts';
import type { GhostHands } from '../../src/routines/remove-ghosts.ts';
import { inputStop, stoppable } from '../../src/cancel.ts';

type T = { name: string; x: number; y: number; type?: string; r?: number; dir?: number; items?: number; other?: boolean; recipe?: string; kept?: string[] };
type Op = { op: string; key?: string; down?: boolean; x?: number; y?: number; button?: number };
type Fake = { robots?: number; half?: number; turns?: boolean; slow?: boolean; fails?: () => boolean; sly?: T; fixed?: boolean; onInfo?: (st: { things: T[]; drags: number }) => void };
const boxOf = (t: T) => ({ left_top: { x: t.x - (t.r ?? 1.5), y: t.y - (t.r ?? 1.5) }, right_bottom: { x: t.x + (t.r ?? 1.5), y: t.y + (t.r ?? 1.5) } });

function fake(things: T[], o: Fake = {}) {
  const st = { things: things.map((t) => ({ type: 'assembling-machine', dir: 0, ...t })), marked: [] as T[], mode: 1, hand: false as string | false, mouse: { x: 0, y: 0 }, held: new Set<string>(), drags: 0 };
  const zoom = 8;
  const world = () => ({ x: (st.mouse.x - 640) / zoom, y: (st.mouse.y - 340) / zoom });
  const at = (p: { x: number; y: number }) => st.things.find((t) => Math.abs(t.x - p.x) <= (t.r ?? 1.5) && Math.abs(t.y - p.y) <= (t.r ?? 1.5));
  const reply = (code: string): unknown => {
    const args = () => JSON.parse(code.match(/\[==\[(.*)\]==\]/)![1]!) as { list: T[]; box: { left_top: T; right_bottom: T } };
    if (code.includes('physical_position')) return { health: 300, now: 0, alerts: [] };
    if (code.includes('cursor_ghost')) return { surface: 'nauvis', mode: st.mode, zoom: 1, opened: 0, ghost: null, tick: 1 };
    if (code.includes('supports_direction')) return Object.fromEntries((JSON.parse(code.match(/\[==\[(.*)\]==\]/)![1]!) as { names: string[] }).names.map((n) => [n, { item: n, supports_direction: !o.fixed, box: boxOf({ name: n, x: 0, y: 0 }), tile_width: 3, tile_height: 3 }]));
    if (code.includes('crafting_categories')) { const { recipe } = JSON.parse(code.match(/\[==\[(.*)\]==\]/)![1]!) as { recipe: string }; return recipe === 'nonsense' ? { known: false } : { known: true, enabled: recipe !== 'locked', can: recipe !== 'foreign' }; }
    if (code.includes('get_item_count')) o.onInfo?.(st);
    if (code.includes('get_item_count')) return args().list.map((c) => { const t = at(c); return t && t.name === c.name ? { name: t.name, x: t.x, y: t.y, ours: !t.other, ghost: false, type: t.type, dir: t.dir, items: t.items ?? 0, marked: st.marked.includes(t), ...(t.recipe ? { recipe: t.recipe } : {}), ...(t.kept ? { kept: t.kept } : {}) } : false; });
    if (code.includes('transmitting')) return { platform: false, spots: [], ports: [{ x: 0, y: 0, half: o.half ?? 55, on: true, net: 1 }], nets: [{ id: 1, free: o.robots ?? 10, all: o.robots ?? 10, supply: {} }], poles: [], foes: [], units: 0 };
    if (code.includes('deconstructible-tile-proxy')) {
      if (o.fails?.()) throw new Error('lost');
      return { ghosts: [], stands: st.things.map((t) => ({ name: t.name, x: t.x, y: t.y, box: boxOf(t) })), marked: st.marked.filter((t) => (st.things as T[]).includes(t)).map(({ name, x, y }) => ({ name, x, y })) };
    }
    if (code.includes('cursor_stack')) return { name: st.hand };
    return [];
  };
  let from: { x: number; y: number } | undefined;
  const gate = () => { const s = inputStop(); if (s) throw s; };
  const h = {
    name: 'a', window: { w: 1280, h: 720, pxPerPt: 2 },
    bridge: { raw: async (r: { op: string; code?: string }) => (r.op === 'gui' ? { ok: false, error: 'no' } : { ok: true, result: JSON.stringify(reply(r.code ?? '')) }) },
    openMap: async () => { st.mode = 3; return { ok: true }; }, closeMap: async () => { st.mode = 1; return { ok: true }; }, releaseAll: async () => { st.held.clear(); },
    looks: { map: async () => { st.mode = 3; return { ok: true }; } },
    view: async () => ({ position: { x: 0, y: 0 }, zoom: 1, render_mode: st.mode === 1 ? 'game' : 'chart_zoomed_in', density: 2 }),
    toScreen: (p: { x: number; y: number }) => ({ x: 640 + p.x * zoom, y: 340 + p.y * zoom }),
    moveMouse: async (p: { x: number; y: number }) => { gate(); st.mouse = p; }, type: async () => {}, click: async () => {},
    tap: async (k: string) => {
      gate();
      if (k === 'clear-cursor') st.hand = false;
      const t = at(world());
      if (k === 'rotate' && o.turns && t) t.dir = (t.dir + 4) % 16;
    },
    seq: async (ops: Op[]) => {
      gate();
      for (const q of ops) {
        if (q.op === 'key') { if (q.down) st.held.add(q.key!); else st.held.delete(q.key!); if (q.key === 'D' && q.down && st.held.has('Left Option')) st.hand = 'deconstruction-planner'; }
        if (q.op === 'mouse_move') st.mouse = { x: q.x!, y: q.y! };
        if (q.op !== 'mouse_button') continue;
        const w = world();
        if (q.down) { st.held.add('b'); from = w; continue; }
        st.held.delete('b');
        if (!from || !st.hand) continue;
        const a = from, hit = (t: T) => t.x + (t.r ?? 1.5) >= a.x && t.x - (t.r ?? 1.5) <= w.x && t.y + (t.r ?? 1.5) >= a.y && t.y - (t.r ?? 1.5) <= w.y;
        if (st.held.has('Left Shift')) { st.marked = st.marked.filter((t) => !hit(t)); continue; }
        st.drags++;
        if (o.sly && st.drags === 1) { st.things.push(o.sly as never); st.marked.push(o.sly); }
        st.marked.push(...st.things.filter((t) => hit(t) && !st.marked.includes(t)));
        if (!o.slow) st.things = st.things.filter((t) => !st.marked.includes(t) || t === o.sly);
      }
    },
  };
  return { h: h as unknown as GhostHands, st };
}
const run = async (f: ReturnType<typeof fake>, entities: RobotRemoveOptions['entities'], more: Partial<RobotRemoveOptions> = {}) => {
  const r = await robotRemove(f.h, { entities, watchSeconds: 0, ...more });
  assert.deepEqual([f.st.mode, f.st.hand, [...f.st.held]], [1, false, []], 'the map is closed, the hand empty, nothing held');
  return r;
};
const am = (x: number, y = 0): T => ({ name: 'assembling-machine-2', x, y });
const ask = ({ name, x, y }: T) => ({ name, x, y });

test('the named machines are marked and taken, a neighbour between them keeps no cross', async () => {
  const f = fake([am(-6), am(-3), am(0)]), r = await run(f, [ask(am(-6)), ask(am(0))]);
  assert.deepEqual([r.ok, r.counts, f.st.things.map((t) => t.x), f.st.marked.map((t) => t.x)], [true, { gone: 2, marked: 0, turned: 0, refused: 0 }, [-3], [-6, 0]], r.reason);
});

test('each refusal comes before anything is marked', async () => {
  const cases: [T, Fake, RegExp][] = [
    [{ ...am(0), other: true }, {}, /not ours/],
    [am(0), { half: -1 }, /outside the building area/],
    [am(0), { robots: 0 }, /no construction robots/],
    [{ ...am(0), items: 3 }, {}, /3 items lie in it/],
    ...(['ammo-turret', 'wall', 'roboport', 'rocket-silo', 'cargo-landing-pad', 'reactor', 'electric-pole'] as const).map((type): [T, Fake, RegExp] => [{ ...am(0), type }, {}, /reason that names it/]),
  ];
  for (const [t, o, why] of cases) {
    const f = fake([t], o), r = await run(f, [ask(t)]);
    assert.equal(r.ok, false);
    assert.match(r.reason!, why);
    assert.equal(f.st.drags, 0);
  }
  const f = fake([]), r = await run(f, [ask(am(0))]);
  assert.match(r.reason!, /no such thing/);
  const g = fake([am(0)]), refused = await run(g, [ask(am(0))], { may: async () => ({ reason: 'claimed by another' }) });
  assert.match(refused.reason!, /claimed by another/);
  assert.equal(g.st.drags, 0);
});

test('a reason that names the kind lets it go; a chest with content goes on the second call', async () => {
  const f = fake([{ ...am(0), type: 'wall' }, { ...am(10), items: 5 }]);
  assert.equal((await run(f, [ask(am(0))], { reason: 'the old wall is in the way' })).ok, true);
  assert.equal((await run(f, [ask(am(10))])).ok, false);
  assert.equal((await run(f, [ask(am(10))])).ok, true);
  assert.equal(f.st.things.length, 0);
});

test('a neighbour that comes under the drag loses its cross again', async () => {
  const f = fake([am(0)], { sly: am(1) }), r = await run(f, [ask(am(0))]);
  assert.equal(f.st.marked.length, 0);
  assert.match(r.refused![0]!, /came under the drag; the crosses are off again/);
});

test('robots not there yet: still marked, and the second call goes on', async () => {
  const f = fake([am(0)], { slow: true }), r = await run(f, [ask(am(0))]);
  assert.equal(r.counts!.marked, 1);
  f.st.things.length = 0;
  const again = await run(f, [ask(am(0))]);
  assert.deepEqual([again.ok, again.counts!.gone, f.st.drags], [true, 1, 1], again.reason);
});

test('a turn the map does is made with R, nothing is marked', async () => {
  const f = fake([am(0)], { turns: true }), r = await run(f, [{ ...ask(am(0)), direction: 'south' }]);
  assert.deepEqual([r.ok, r.counts!.turned, f.st.drags, f.st.things[0]!.dir], [true, 1, 0, 8], r.reason);
});

test('a turn the map does not do: taken down and drawn anew', async () => {
  const f = fake([am(0)]), drawn: unknown[] = [];
  const build = (async (_h: unknown, o: { entities: unknown[] }) => { drawn.push(...o.entities); return { ok: true }; }) as unknown as RobotRemoveOptions['build'];
  const r = await run(f, [{ ...ask(am(0)), direction: 'east' }], { build });
  assert.deepEqual([r.ok, drawn], [true, [{ name: 'assembling-machine-2', x: 0, y: 0, direction: 'east' }]], r.reason);
});

test('a read that fails after the drag still puts the planner away and closes the map', async () => {
  let n = 0;
  const f = fake([am(0)], { fails: () => ++n > 1 }), r = await run(f, [ask(am(0))]);
  assert.equal(r.ok, false);
  assert.match(r.reason!, /lost/);
});

test('a stop during the watch: the planner is away, the map closed, the next call goes on', async () => {
  const f = fake([am(0)], { slow: true });
  const r = await stoppable(() => run(f, [ask(am(0))], { watchSeconds: 30 }), { hands: f.h as never, limitMs: 60_000, watch: async () => (f.st.drags ? 'chat' : undefined) });
  assert.equal(r.why, 'chat');
  assert.deepEqual([f.st.mode, f.st.hand, [...f.st.held]], [1, false, []]);
  f.st.things.length = 0;
  const again = await run(f, [ask(am(0))]);
  assert.deepEqual([again.ok, again.counts!.gone, f.st.drags], [true, 1, 1], again.reason);
});

test('a dry run marks nothing', async () => {
  const f = fake([am(0)]), r = await run(f, [ask(am(0))], { dryRun: true });
  assert.deepEqual([r.ok, f.st.drags], [true, 0], r.reason);
});

/** A robot_build that only notes what it was asked to draw. */
const noted = () => {
  const drawn: unknown[] = [];
  const build = (async (_h: unknown, o: { entities: unknown[] }) => { drawn.push(...o.entities); return { ok: true }; }) as unknown as RobotRemoveOptions['build'];
  return { drawn, build };
};

test('a recipe or direction the redraw would refuse: nothing is marked', async () => {
  const cases: [RobotRemoveOptions['entities'][number], Fake, RegExp][] = [
    [{ ...ask(am(0)), recipe: 'locked' }, {}, /not researched/],
    [{ ...ask(am(0)), recipe: 'nonsense' }, {}, /no recipe/],
    [{ ...ask(am(0)), recipe: 'foreign' }, {}, /cannot make/],
    [{ ...ask(am(0)), direction: 'east' }, { fixed: true }, /cannot be turned/],
  ];
  for (const [e, o, why] of cases) {
    const f = fake([am(0)], o), r = await run(f, [e]);
    assert.match(r.reason!, why);
    assert.equal(f.st.drags, 0);
  }
});

test('a recipe change the map does not make: taken down and drawn anew with it', async () => {
  const f = fake([{ ...am(0), recipe: 'iron-gear-wheel' }]), { drawn, build } = noted();
  const r = await run(f, [{ ...ask(am(0)), recipe: 'pipe' }], { build });
  assert.deepEqual([r.ok, drawn], [true, [{ name: 'assembling-machine-2', x: 0, y: 0, direction: 'north', recipe: 'pipe' }]], r.reason);
});

test('what a new ghost would lose is not taken down for a turn, but may be taken down', async () => {
  const kept: T = { ...am(0), kept: ['modules', 'circuit wires'] };
  const f = fake([kept]), { drawn, build } = noted(), r = await run(f, [{ ...ask(kept), direction: 'east' }], { build });
  assert.match(r.refused![0]!, /modules, circuit wires/);
  assert.deepEqual([f.st.drags, drawn.length, f.st.things.length], [0, 0, 1]);
  const g = fake([{ ...am(0), type: 'underground-belt' }]), u = await run(g, [{ ...ask(am(0)), direction: 'east' }], { build });
  assert.match(u.refused![0]!, /underground/);
  assert.equal(g.st.drags, 0);
  assert.equal((await run(f, [ask(kept)])).counts!.gone, 1);
});

test('finished entries are remembered: the same call again reports them and goes on', async () => {
  const f = fake([am(0), am(10)], { slow: true }), list = [ask(am(0)), ask(am(10))];
  await run(f, list);
  f.st.things.splice(0, 1);
  assert.equal((await run(f, list)).counts!.gone, 1);
  const again = await run(f, list);
  assert.deepEqual([again.ok, again.counts!.gone, again.counts!.marked], [true, 1, 1], again.reason);
  const g = fake([am(0)]), { drawn, build } = noted(), turn = [{ ...ask(am(0)), direction: 'east' as const }];
  await run(g, turn, { build });
  g.st.things.push({ type: 'entity-ghost', dir: 4, ...am(0) });
  const repeat = await run(g, turn, { build });
  assert.deepEqual([repeat.ok, drawn.length, repeat.turned?.length], [true, 1, 1], repeat.reason);
});

test('every way out names what is marked and what is still to be drawn anew', async () => {
  const turn = [{ ...ask(am(0)), direction: 'east' as const }], spot = 'assembling-machine-2 at 0, 0';
  const late = await run(fake([am(0)], { slow: true }), turn);
  assert.deepEqual([late.marked, late.redraw], [[spot], [spot]], late.reason);
  const f = fake([am(0)], { slow: true });
  const stopped = await stoppable(() => run(f, turn, { watchSeconds: 30 }), { hands: f.h as never, limitMs: 60_000, watch: async () => (f.st.drags ? 'chat' : undefined) });
  const r = stopped.value!;
  assert.deepEqual([r.ok, r.marked, r.redraw], [false, [spot], [spot]]);
  assert.match(r.reason!, /still to be drawn anew/);
});

test('somebody marked it already: the team is asked before it is drawn anew', async () => {
  const f = fake([am(0)], { slow: true }), { drawn, build } = noted();
  f.st.marked.push(f.st.things[0]!);
  const r = await run(f, [{ ...ask(am(0)), direction: 'east' }], { build, may: async () => ({ reason: 'claimed by another' }) });
  assert.match(r.reason!, /claimed by another/);
  assert.equal(drawn.length, 0);
});

test('a turn on the map is told to the team first', async () => {
  const f = fake([am(0)], { turns: true }), said: string[] = [];
  const r = await run(f, [{ ...ask(am(0)), direction: 'south' }], { may: async () => ({ before: async () => { said.push(`before ${f.st.things[0]!.dir}`); }, turned: async () => { said.push('turned'); } }) });
  assert.deepEqual([r.ok, said], [true, ['before 0', 'turned']], r.reason);
});

test('a machine gone between the last two reads is counted gone and drawn anew', async () => {
  let looks = 0; // after the drag: the watch sees it, the last read does not
  const f = fake([am(0)], { slow: true, onInfo: (st) => { if (st.drags && ++looks === 2) st.things.length = 0; } }), { drawn, build } = noted();
  const r = await run(f, [{ ...ask(am(0)), direction: 'east' }], { build });
  assert.deepEqual([r.ok, r.counts!.gone, r.counts!.refused, drawn], [true, 1, 0, [{ name: 'assembling-machine-2', x: 0, y: 0, direction: 'east' }]], r.reason);
});

test('a mirrored machine is not taken down to be drawn anew', async () => {
  // the Lua does not run here: this holds it to naming the mirroring as a thing a new ghost would lose
  assert.match(INFO, /e\.mirroring then kept\[#kept\+1\] = 'a mirrored layout'/);
  const f = fake([{ ...am(0), kept: ['a mirrored layout'] }]), { drawn, build } = noted();
  const r = await run(f, [{ ...ask(am(0)), direction: 'east' }], { build });
  assert.match(r.refused![0]!, /it has a mirrored layout, which a new ghost would not have/);
  assert.deepEqual([f.st.drags, drawn.length, f.st.things.length], [0, 0, 1]);
});

test('a thing the robots take before the second look is recorded once', async () => {
  const f = fake([am(0)]);
  let after = 0;
  const r = await run(f, [ask(am(0))], { may: async () => ({ after: async () => { after++; } }) });
  assert.deepEqual([r.ok, f.st.things.length, after], [true, 0, 1], r.reason);
});
