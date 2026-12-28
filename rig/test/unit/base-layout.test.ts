// Unit: base_layout on a small fake world: the list, a dry check that touches nothing, building with rocks mined first, a bag that is
// short, going on with what stands, places it refuses, a sense that fails. The two Lua reads (LAND, GROUND) run in a real interpreter.
import './skip-waits.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { baseLayout, LAND, LATE_MS, type BaseHands } from '../../src/routines/base-layout.ts';
import { keyOf, KIND, type Base } from '../../src/routines/base-plan.ts';
import { GROUND, groundOf, LAVA, mark, routeBelt, TAKEN, type Ground } from '../../src/routines/belt-route.ts';
import { buildPlan } from '../../src/routines/build-plan.ts';
import { Memory } from '../../src/memory.ts';
import { DIR_NUM, type Dir } from '../../src/build.ts';
import { hasLua } from './lua-fake.ts';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { baseTool } from '../../../agent/src/base-tool.ts';
import { Board } from '../../../agent/src/board.ts';
import { guardHands } from '../../../agent/src/hands-guard.ts';
import { Ownership } from '../../../agent/src/ownership.ts';

const P = (x: number, y: number) => ({ x, y });
type Ent = { name: string; x: number; y: number; dir: number; recipe?: string; end?: string };
/** type, half side, machine front (Site.front) */
const TYPES: Record<string, [string, number, ('always' | 'late')?]> = {
  plant: ['assembling-machine', 1.2, 'always'], foundry: ['assembling-machine', 2.2, 'late'], chest: ['container', 0.35], 'electric-mining-drill': ['mining-drill', 1.2],
  substation: ['electric-pole', 0.9], 'big-electric-pole': ['electric-pole', 0.9], rock: ['simple-entity', 0.8], cliff: ['cliff', 1], 'transport-belt': ['transport-belt', 0.4], 'underground-belt': ['underground-belt', 0.4],
};
const box = (e: { name: string; x: number; y: number }) => { const h = TYPES[e.name]![1]; return { left_top: P(e.x - h, e.y - h), right_bottom: P(e.x + h, e.y + h) }; };
const cut = (a: any, b: any) => a.left_top.x < b.right_bottom.x && b.left_top.x < a.right_bottom.x && a.left_top.y < b.right_bottom.y && b.left_top.y < a.right_bottom.y;

function world(o: { bag?: Record<string, number>; ents?: Ent[]; lava?: (x: number, y: number) => boolean; guarded?: boolean; uncharted?: boolean; break?: string; surface?: string; /** Every walk ends so. */ noWay?: string; /** What this force can make. */ makes?: string[]; /** Recipes not unlocked, changed by the test. */ locked?: Set<string>; /** ms until the map shows, one a call, the last for good. */ late?: number[] } = {}) {
  const st = { surface: o.surface ?? 'vulcanus', pos: P(0, 0), ents: [...(o.ents ?? [])], bag: { ...(o.bag ?? {}) } as Record<string, number>, log: [] as unknown[][], releases: 0, opened: 0 };
  const same = (e: Ent, n: string, p: any) => e.name === n && Math.abs(e.x - p.x) < 0.1 && Math.abs(e.y - p.y) < 0.1;
  const lavaIn = (b: any) => { for (let x = Math.floor(b.left_top.x); x < b.right_bottom.x; x++) for (let y = Math.floor(b.left_top.y); y < b.right_bottom.y; y++) if (o.lava?.(x, y)) return true; return false; };
  const answer = (code: string): unknown => {
    const A = JSON.parse(code.match(/\[==\[(.*)\]==\]/s)![1]!);
    if (code.includes('get_territory_for_chunk')) {
      const rows = Array.from({ length: A.h }, (_, j) => Array.from({ length: A.w }, (_, i) => (o.uncharted ? '?' : o.guarded ? 'g' : o.lava?.(A.x + i, A.y + j) ? '3' : '0')).join(''));
      const rocks = st.ents.filter((e) => e.name === 'rock').map((e) => ({ name: e.name, x: e.x, y: e.y, box: box(e) }));
      const own = st.ents.filter((e) => e.name !== 'rock' && e.name !== 'cliff' && (A.own === 'all' || A.own.includes?.(e.name))).map((e) => ({ name: e.name, x: e.x, y: e.y, ...(e.name === 'transport-belt' ? { dir: e.dir } : {}) }));
      return { rows, ore: rows.map((r) => '.'.repeat(r.length)), ores: {}, wells: {}, rocks: rocks.length ? rocks : {}, own: own.length ? own : {} };
    }
    if (code.includes('r and r.enabled then o[#o + 1]')) return A.names.filter((n: string) => o.makes?.includes(n));
    if (code.includes('fluidbox_prototypes') && A.names) return Object.fromEntries(A.names.map((n: string) => [n, { name: n, item: n, supports_direction: !!TYPES[n]![2] || n === 'transport-belt', tile_width: Math.ceil(2 * TYPES[n]![1]), tile_height: Math.ceil(2 * TYPES[n]![1]), box: { left_top: P(-TYPES[n]![1], -TYPES[n]![1]), right_bottom: P(TYPES[n]![1], TYPES[n]![1]) }, fluidboxes: {} }]));
    if (code.includes('belt_to_ground_type') && A.list) return A.list.map((c: any) => {
      const t = st.ents.find((e) => same(e, c.name, c.position)), hits = st.ents.filter((e) => e !== t && cut(box(e), c.box)).map((e) => ({ name: e.name, type: TYPES[e.name]![0], position: P(e.x, e.y), natural: e.name === 'rock' }));
      return { type: TYPES[c.name]![0], front: TYPES[c.name]![2], water: lavaIn(c.box), hits: hits.length ? hits : {}, ...(t ? { there: { name: t.name, direction: t.dir, recipe: t.recipe } } : {}), ...(c.recipe ? { recipe: { known: true, enabled: c.recipe !== 'secret' && !o.locked?.has(c.recipe), can: true } } : {}) };
    });
    if (code.includes('can_place_entity') && A.list) return A.list.map((c: any) => {
      if (o.uncharted) return [false, false, true];
      const b = box({ name: c.name, ...c.position }), hit = st.ents.find((e) => cut(box(e), b));
      return hit ? [false, hit.name] : [!lavaIn(b), false];
    });
    if (code.includes('cm.layers.player') || code.includes('collision_mask.layers')) return {}; // obstacles: open ground
    throw new Error('unexpected lua ' + code.slice(0, 60));
  };
  const memory = new Memory();
  const hands: any = {
    name: 'a1', window: { w: 1280, h: 720, pxPerPt: 2 }, bridge: { raw: async (r: any) => { if (o.break && r.code.includes(o.break)) throw new Error('lua broke'); return { ok: true, result: JSON.stringify(answer(r.code)) }; } },
    self: async () => ({ tick: 1, surface: st.surface, position: st.pos, reach: { build: 10, reach: 10, resource: 2.7 }, render_mode: 'game', scale: 1.25, opened: 'none', cursor: null, inventory: Object.entries(st.bag).map(([name, count]) => ({ name, count })) }),
    view: async () => ({ position: st.pos, zoom: 1.5, render_mode: 'game', density: 2 }), ptsPerTile: () => 48, guiRects: async () => [],
    closeGui: async () => ({ ok: true }), closeMap: async () => ({ ok: true }), openMap: async () => { const ms = (o.late?.length ?? 0) > 1 ? o.late!.shift()! : o.late?.[0] ?? 0; st.opened++; if (ms) await new Promise((r) => setTimeout(r, ms)); return { ok: true, render_mode: 'chart' }; }, clearCursor: async () => ({ ok: true }), releaseAll: async () => { st.releases++; },
    walkTo: async (p: any) => { if (o.noWay) return { ok: false, reason: o.noWay, position: st.pos }; st.pos = P(p.x, p.y); return { ok: true, position: p }; },
    mine: async (t: any) => { st.log.push(['mine', t.name]); st.ents = st.ents.filter((e) => !same(e, t.name, t.position)); return { ok: true, gained: {} }; },
    place: async (item: string, p: any, opts: any = {}) => {
      st.log.push(['place', item, opts.direction]);
      if (!st.bag[item]) return { ok: false, reason: 'not in inventory' };
      st.bag[item]!--;
      st.ents.push({ name: item, x: p.x, y: p.y, dir: DIR_NUM[(opts.direction ?? 'north') as Dir] });
      return { ok: true, entity: {} };
    },
    rotateEntity: async (e: any, d: Dir) => {
      const t = st.ents.find((x) => same(x, e.name, e.position))!;
      st.log.push(['rotate', e.name, d]);
      if (TYPES[e.name]![2] === 'late' && !t.recipe) return { ok: false, reason: 'cannot be rotated' };
      t.dir = DIR_NUM[d];
      return { ok: true, entity: t };
    },
    looks: {
      memory, map: async (a: any) => { st.log.push(['map']); return { ok: true, value: { rect: { left_top: P(a.left_top.x - 1, a.left_top.y - 1), right_bottom: P(a.right_bottom.x + 1, a.right_bottom.y + 1) } } }; },
      setRecipe: async (e: any, r: string) => { st.log.push(['recipe', r]); st.ents.find((x) => same(x, e.name, e.position))!.recipe = r; return { ok: true, recipe: r }; },
    },
  };
  return { h: hands as BaseHands, st, acts: () => st.log.filter((l) => l[0] !== 'map') };
}
const BASE: Base = { name: 'small', planet: 'vulcanus', about: 'A small base. More.', anchors: { spot: { is: 'middle of the plant', choose: 'flat' }, other: { is: 'a mine', choose: 'near' } }, stages: [
  { id: 'A', name: 'start', makes: 'things', runs: [{ what: 'transport-belt', from: 'other 1,0', to: 'spot 9,0', why: 'ore' }], groups: [
    { name: 'works', anchor: 'spot', first: '5 coal in the plant at 0,0', rows: [{ name: 'plant', x: 0, y: 0, direction: 'south', recipe: 'acid' }, { name: 'foundry', x: 5, y: 0, direction: 'east', recipe: 'iron' }, { name: 'chest', x: 0, y: 3 }, { name: 'chest', x: 1, y: 3 }] }] },
  { id: 'B', name: 'more', groups: [{ name: 'secret', anchor: 'spot', rows: [{ name: 'plant', x: 0, y: 9, recipe: 'secret' }] }] }] };
const FULL = { plant: 1, foundry: 1, chest: 2 };
const at = P(20.2, 10.9);

test('without a group: stages, groups, what for, the rule, the parts and what the bag lacks; nothing is touched', async () => {
  const w = world({ bag: { plant: 1, chest: 1 } }), r = await baseLayout(w.h, { base: BASE });
  assert.equal(r.ok, true);
  const [a] = r.stages as any[];
  assert.deepEqual([a.stage, a.for, a.makes, a.groups[0].group, a.groups[0].parts, a.groups[0].bag], ['A', 'start', 'things', 'works', '1 plant, 1 foundry, 2 chest', 'lacks 1 foundry, 1 chest']);
  assert.equal((r.stages as any[])[1].groups[0].bag, 'has all');
  assert.deepEqual(r.notes, ['spot: middle of the plant; flat']);
  assert.equal(r.cargo, undefined);
  const ship: Base = { ...BASE, cargo: { trips: [{ trip: 1, reaches: 'stage A', rockets: [{ kg: 900, items: { plant: 2, chest: 5 } }, { kg: 10, items: { foundry: 1 } }] }] } };
  assert.deepEqual((await baseLayout(world({ surface: 'nauvis' }).h, { base: ship })).cargo, ['trip 1, rocket 1 (900 kg): 2 plant, 5 chest. Reaches stage A', 'trip 1, rocket 2 (10 kg): 1 foundry']);
  assert.deepEqual(w.acts(), []);
  assert.match((await baseLayout(w.h, { base: BASE, stage: 'Q' })).reason!, /no stage "Q"; there is: A \(start\), B \(more\)/);
  assert.equal(((await baseLayout(w.h, { base: BASE, stage: 'b' })).stages as any[]).length, 1);
});

test('a dry call checks and names rocks, missing parts and lines, and changes nothing', async () => {
  const w = world({ bag: { plant: 1 }, ents: [{ name: 'rock', x: 21, y: 11, dir: 0 }] }), r = await baseLayout(w.h, { base: BASE, stage: 'A', group: 'works', at, dryRun: true });
  assert.deepEqual([r.ok, r.at, r.stands, r.finished, r.to_clear, r.missing], [true, P(20.5, 10.5), '0 of 4', false, { rock: 1 }, { foundry: 1, chest: 2 }], JSON.stringify(r));
  assert.deepEqual(r.lines, [{ why: 'ore', with: 'route_belt', from: 'other 1,0 (other has no place yet)', to: '29.5, 10.5' }]);
  assert.match(r.next!, /get 1 foundry, 2 chest, then the same call again with dry_run false/);
  assert.deepEqual(w.acts(), []);
});

test('it mines the rock, places everything, sets recipes, and turns the foundry only after its recipe', async () => {
  const w = world({ bag: FULL, ents: [{ name: 'rock', x: 21, y: 11, dir: 0 }] }), r = await baseLayout(w.h, { base: BASE, group: 'works', at });
  assert.deepEqual([r.ok, r.finished, r.stands, r.cleared, r.placed], [true, true, '4 of 4', { rock: 1 }, { chest: 2, foundry: 1, plant: 1 }], JSON.stringify(r));
  assert.deepEqual(w.st.ents.filter((e) => e.recipe).map((e) => [e.name, e.dir, e.recipe]).sort(), [['foundry', 4, 'iron'], ['plant', 8, 'acid']]);
  const log = w.acts().map((l) => l.join(' '));
  assert.equal(log[0], 'mine rock');
  assert.ok(log.includes('place plant south') && log.includes('place foundry '), log.join('; '));
  assert.ok(log.indexOf('rotate foundry east') > log.indexOf('recipe iron'), log.join('; '));
  assert.equal(r.next, 'by hand: 5 coal in the plant at 20.5, 10.5; then the lines');
  assert.ok(w.st.releases > 0);
});

test('a filter in the file is set when it is not there yet, and a filter that fails is named', async () => {
  const b: Base = { ...BASE, stages: [{ id: 'A', name: 'start', groups: [{ name: 'sorter', anchor: 'spot', rows: [{ name: 'chest', x: 0, y: 0, filters: ['stone'] }] }] }] };
  const w = world({ bag: { chest: 1 } }), shown = { items: [] as string[] }, asked: unknown[] = [];
  let works = false;
  (w.h.looks as any).at = async () => ({ ok: true, value: { filter: { mode: 'whitelist', items: shown.items } } });
  const setFilter = (async (_h: unknown, e: any, wish: any) => { asked.push([e.name, e.position, wish.items]); if (works) shown.items = wish.items; return works ? { ok: true } : { ok: false, reason: 'no box' }; }) as any;
  const call = () => baseLayout(w.h, { base: b, group: 'sorter', at, setFilter });
  const r = await call();
  assert.deepEqual([r.ok, r.finished], [false, false], JSON.stringify(r));
  assert.match(r.reason!, /its filter was not set: no box/);
  works = true;
  assert.equal((await call()).finished, true);
  assert.equal((await call()).finished, true);
  assert.deepEqual(asked, Array(2).fill(['chest', P(20.5, 10.5), ['stone']]));
});

test('a short bag: it builds what it has and names the rest; the same call without a place goes on there', async () => {
  const w = world({ bag: { plant: 1, chest: 1 } }), r = await baseLayout(w.h, { base: BASE, group: 'works', at });
  assert.deepEqual([r.ok, r.finished, r.stands, r.missing], [true, false, '2 of 4', { foundry: 1, chest: 1 }], JSON.stringify(r));
  assert.match(r.next!, /^get 1 foundry, 1 chest, then the same call again$/);
  Object.assign(w.st.bag, { foundry: 1, chest: 1 });
  const before = w.st.log.length, again = await baseLayout(w.h, { base: BASE, group: 'works' });
  assert.deepEqual([again.finished, again.at, again.placed], [true, P(20.5, 10.5), { foundry: 1, chest: 1 }], JSON.stringify(again));
  assert.ok(!w.st.log.slice(before).some((l) => l[1] === 'plant'), 'what stands is left alone');
  const third = await baseLayout(w.h, { base: BASE, group: 'works' });
  assert.deepEqual([third.finished, third.placed, w.st.log.filter((l) => l[0] === 'place').length], [true, undefined, 4]);
});

test('what does not fit is named and nothing is built: lava, a cliff, uncharted land, a demolisher area, a recipe not researched', async () => {
  const other = /^another place: find true names some$/, chest = { name: 'chest', x: 25.5, y: 10.5, dir: 0 }, belt = { name: 'transport-belt', x: 20.5, y: 13.5, dir: 0 };
  const cases: [Parameters<typeof world>[0], RegExp, RegExp][] = [
    [{ lava: (x) => x === 27 }, /foundry at 25.5, 10.5, lava in the way/, other], [{ ents: [{ name: 'cliff', x: 20, y: 13, dir: 0 }] }, /chest at 20.5, 13.5, cliff at 20, 13 in the way/, other],
    [{ guarded: true }, /in the area of a living demolisher/, other],
    [{ uncharted: true }, /land not charted: walk there first/, /^walk to 20.5, 10.5: the land there is not charted yet, then the same call again$/],
    // Only own things: they are named, each once. With lava as well, picking them up would not help.
    [{ ents: [chest, belt] }, /foundry at 25.5, 10.5, chest at 25.5, 10.5 in the way/, /^pick up chest at 25.5, 10.5, transport-belt at 20.5, 13.5 \(mine; ask first when a teammate built it\), then the same call again$/],
    [{ ents: [chest], lava: (x) => x === 19 }, /plant at 20.5, 10.5, lava in the way/, other],
  ];
  for (const [o, why, next] of cases) {
    const w = world({ bag: FULL, ...o }), r = await baseLayout(w.h, { base: BASE, group: 'works', at });
    assert.equal(r.ok, false);
    assert.match(r.reason!, why);
    assert.match(r.reason!, /^nothing was built/);
    assert.match(r.next!, next);
    assert.deepEqual(w.h.looks.memory!.keys('base'), []);
    assert.deepEqual(w.acts(), []);
  }
  assert.match((await baseLayout(world({ bag: FULL }).h, { base: BASE, group: 'secret', at })).reason!, /recipe secret is not researched/);
});

test('a chest on the ground of a group that stands in part: the rest is built, the blocked part is named', async () => {
  const w = world({ bag: FULL, ents: [{ name: 'plant', x: 20.5, y: 10.5, dir: 8, recipe: 'acid' }, { name: 'transport-belt', x: 20.5, y: 13.5, dir: 0 }] }), r = await baseLayout(w.h, { base: BASE, group: 'works', at });
  assert.deepEqual([r.ok, r.stands], [false, '3 of 4'], JSON.stringify(r));
  assert.match(r.problems![0]!, /chest at 20.5, 13.5: transport-belt at 20.5, 13.5 in the way/);
  assert.match(r.next!, /^pick up transport-belt at 20.5, 13.5 .*, then the same call again$/);
});

/** The client is gone after so many parts: every look and every hand fails from then on. */
const dies = (w: ReturnType<typeof world>, after: number) => {
  const h = w.h as any, place = h.place, gone = () => w.st.log.filter((l) => l[0] === 'place').length >= after;
  const ask = h.bridge.raw, self = h.self;
  h.place = async (...a: unknown[]) => { if (gone()) throw new Error('bridge closed'); return place(...a); };
  h.bridge = { raw: async (r: unknown) => { if (gone()) throw new Error('bridge closed'); return ask(r); } };
  h.self = async () => { if (gone()) throw new Error('bridge closed'); return self(); };
};

test('a call that dies after three parts: a new process with the saved memory goes on with 0, 0, and a search names the place first', async () => {
  const w = world({ bag: FULL });
  dies(w, 3);
  const r = await baseLayout(w.h, { base: BASE, group: 'works', at });
  assert.deepEqual([r.ok, w.st.ents.length], [false, 3], JSON.stringify(r));
  assert.match(r.reason!, /bridge closed/);
  const next = world({ bag: w.st.bag, ents: w.st.ents }), memory = new Memory();
  memory.restore(JSON.parse(JSON.stringify(w.h.looks.memory!.snapshot())));
  (next.h.looks as any).memory = memory;
  const found = await baseLayout(world({ ents: w.st.ents }).h, { base: BASE, group: 'works', find: true, at }); // one that remembers nothing
  assert.deepEqual([found.places![0]!.x, found.places![0]!.y], [20.5, 10.5], JSON.stringify(found));
  assert.match(found.places![0]!.why, /^3 parts of the groups of this place stand there already, the rest fits/);
  const on = await baseLayout(next.h, { base: BASE, group: 'works' });
  assert.deepEqual([on.finished, on.at, next.st.log.filter((l) => l[0] === 'place').length], [true, P(20.5, 10.5), 1], JSON.stringify(on));
});

test('a call that ends with nothing standing leaves the place as it was known before', async () => {
  const w = world({ bag: FULL, noWay: 'no path' });
  assert.equal((await baseLayout(w.h, { base: BASE, group: 'works', at })).stands, '0 of 4');
  assert.deepEqual(w.h.looks.memory!.keys('base'), []);
  w.h.looks.memory!.remember('base', 'vulcanus|small|spot', P(60.5, 60.5), { tick: 1, wall: 1 }); // another group stands there
  assert.equal((await baseLayout(w.h, { base: BASE, group: 'works', at })).stands, '0 of 4');
  assert.deepEqual(w.h.looks.memory!.recall('base', 'vulcanus|small|spot', { tick: 1, wall: 1 })!.value, P(60.5, 60.5));
});

test('a place is needed once; find needs a group; no rule finds free ground', async () => {
  const w = world({ bag: FULL });
  assert.match((await baseLayout(w.h, { base: BASE, group: 'works' })).reason!, /where\? x, y is the spot/);
  assert.match((await baseLayout(w.h, { base: BASE, find: true })).reason!, /find needs a group/);
  const r = await baseLayout(w.h, { base: BASE, group: 'works', find: true, at });
  assert.deepEqual([r.ok, r.places![0]!.x, r.places![0]!.y, w.acts().length], [true, 20.5, 10.5, 0], JSON.stringify(r));
});

test('on another planet the list works; a search, a check and a build are refused, and nothing is placed or remembered', async () => {
  const w = world({ bag: FULL, surface: 'nauvis' });
  const list = await baseLayout(w.h, { base: BASE });
  assert.deepEqual([list.ok, list.next], [true, 'you are on nauvis: it can be built only on vulcanus']);
  for (const more of [{ find: true }, { dryRun: true }, {}]) {
    const r = await baseLayout(w.h, { base: BASE, group: 'works', at, ...more });
    assert.deepEqual([r.ok, r.places, r.at], [false, undefined, undefined]);
    assert.match(r.reason!, /small is a base for vulcanus and you are on nauvis/);
    assert.match(r.next!, /^travel to vulcanus first/);
  }
  assert.deepEqual([w.st.log, w.h.looks.memory.keys('base')], [[], []]);
  w.st.surface = 'vulcanus';
  assert.match((await baseLayout(w.h, { base: BASE, group: 'works' })).reason!, /where\? x, y is the spot/);
  assert.equal((await baseLayout(w.h, { base: BASE, group: 'works', at })).finished, true);
  assert.deepEqual(w.h.looks.memory.keys('base'), ['vulcanus|small|spot']);
});

test('through the tool and the guarded hands: a claim over half the group stops the check and the build, with its owner named and nothing built', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'baseclaim-'));
  try {
    const w = world({ bag: FULL, ents: [{ name: 'rock', x: 21, y: 11, dir: 0 }] }), board = new Board(dir);
    const claim = await board.claimArea('a2', { x1: 24, y1: 5, x2: 40, y2: 20 }, 'copper line'); // the foundry, not the plant and the chests
    assert.ok(claim.ok);
    Object.assign(w.h.looks, { changed: () => {} });
    const h = guardHands(w.h as any, { board, agent: 'a1', own: new Ownership(dir, 'a1'), mode: 'norm' });
    const tool = baseTool(undefined, (x, o) => baseLayout(x, { ...o, base: BASE }));
    const call = (dry_run: boolean): Promise<any> => tool.run(h, { layout: '', stage: '', group: 'works', x: at.x, y: at.y, find: false, dry_run });
    for (const dry of [true, false, false]) {
      const r = await call(dry);
      assert.deepEqual([r.ok, r.owner, r.stands, r.finished], [false, 'a2', '0 of 4', false], JSON.stringify(r));
      assert.match(r.reason, dry ? /^refused: .* claimed by a2 for "copper line"/ : /^nothing was built, refused: .* claimed by a2/);
      assert.match(r.next, /^ask a2 on the board .*, then the same call again/);
    }
    assert.deepEqual([w.acts(), h.spots!.count(), w.h.looks.memory.keys('base')], [[], 0, []]);
    await board.release('a2', claim.claim.id);
    assert.equal((await call(false)).finished, true);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a claim that comes while it builds: the refused part is named and next asks the owner; what stands needs no claim check', async () => {
  const w = world({ bag: FULL }), asked: string[][] = [], place = w.h.place;
  w.h.place = (async (item: string, ...a: any[]) => (item === 'foundry' ? { ok: false, reason: 'refused: (1,1)-(2,2) is inside (0,0)-(9,9), claimed by a2 for "copper". Ask a2' } : (place as any)(item, ...a))) as any;
  const claimed = async (parts: { name: string }[]) => { asked.push(parts.map((p) => p.name)); return undefined; };
  const r = await baseLayout(w.h, { base: BASE, group: 'works', at, claimed });
  assert.deepEqual([r.ok, r.stands], [false, '3 of 4'], JSON.stringify(r));
  assert.match(r.next!, /^ask a2 on the board .*, then the same call again$/);
  w.h.place = place;
  assert.equal((await baseLayout(w.h, { base: BASE, group: 'works', claimed })).finished, true);
  assert.equal((await baseLayout(w.h, { base: BASE, group: 'works', claimed })).finished, true);
  assert.deepEqual(asked, [['plant', 'foundry', 'chest', 'chest'], ['foundry']]);
});

// Two groups for the same place: small engines, or big ones that need a later technology. The chest is the same in both.
const TWO: Base = { ...BASE, unlock: { late: 'dig one gem' }, stages: [{ id: 'A', name: 'start', groups: [
  { name: 'small', anchor: 'spot', rows: [{ name: 'plant', x: 0, y: 0 }, { name: 'plant', x: 4, y: 0 }, { name: 'chest', x: 0, y: 3 }] },
  { name: 'big', anchor: 'spot', instead_of: 'small', rows: [{ name: 'foundry', x: 0, y: 0 }, { name: 'chest', x: 0, y: 3 }] },
  { name: 'shop', anchor: 'spot', first: '5 coal by hand', rows: [{ name: 'foundry', x: 0, y: 10, direction: 'east', recipe: 'late', later: true }, { name: 'chest', x: 0, y: 14 }] }] }] };

test('of two groups that replace each other the list names the one to build and why: parts in the bag, else what is researched', async () => {
  const says = async (o: Parameters<typeof world>[0]) => ((await baseLayout(world(o).h, { base: TWO })).stages as any[])[0].groups.map((g: any) => g.choice);
  assert.deepEqual(await says({ makes: ['plant'] }), ['build this one, not big: foundry is not researched', 'leave it out, small stands for it: foundry is not researched', undefined]);
  assert.deepEqual(await says({ makes: ['plant', 'foundry'] }), ['leave it out, big stands for it: foundry is researched', 'build this one, not small: foundry is researched', undefined]);
  assert.match((await says({ makes: ['plant', 'foundry'], bag: { plant: 1 } }))[0], /^build this one, not big: the bag has plant and no foundry/);
  assert.match((await says({ makes: ['plant'], bag: { foundry: 1 } }))[1], /^build this one, not small: the bag has foundry/);
});

test('the group that cannot be built names the other one; the second is refused when the first stands, also in part', async () => {
  const w = world({ makes: ['plant'], bag: { plant: 2, chest: 1 } });
  for (const more of [{ dryRun: true }, { find: true }, {}]) {
    const r = await baseLayout(w.h, { base: TWO, group: 'big', at, ...more });
    assert.deepEqual([r.ok, r.next, w.acts()], [false, 'the same call with group small', []], JSON.stringify(r));
    assert.match(r.reason!, /only one is built: small, because foundry is not researched/);
  }
  assert.equal((await baseLayout(w.h, { base: TWO, group: 'small', at })).finished, true);
  w.st.ents = w.st.ents.filter((e) => e.x !== 24.5); // one plant is lost
  const other = world({ makes: ['plant', 'foundry'], bag: { foundry: 1, chest: 1 }, ents: w.st.ents }); // researched since, and another agent's memory
  for (const dryRun of [true, false]) {
    const r = await baseLayout(other.h, { base: TWO, group: 'big', at, dryRun });
    assert.equal(r.ok, false);
    assert.match(r.reason!, /^small stands there \(1 of 2 parts\) and big is for the same place: only one of the two is built/);
  }
  assert.deepEqual(other.acts(), []);
  // The agent that built it is told so in the list too.
  assert.match(((await baseLayout(w.h, { base: TWO })).stages as any[])[0].groups[1].choice, /^leave it out, small stands for it: it stands already/);
});

test('a machine whose recipe this base itself unlocks is placed without it; the same call sets it later; other locked recipes say what unlocks them', async () => {
  const locked = new Set(['late']), w = world({ bag: { foundry: 1, chest: 1 }, locked });
  const r = await baseLayout(w.h, { base: TWO, group: 'shop', at });
  assert.deepEqual([r.ok, r.finished, r.stands], [true, false, '2 of 2'], JSON.stringify(r));
  assert.match(r.next!, /^5 coal by hand; then dig one gem, which unlocks the recipe late; then the same call again: it sets the recipe$/);
  assert.match(r.notes!.join(), /foundry at 20.5, 20.5 stands without its recipe late/);
  assert.ok(!w.acts().some((l) => l[0] === 'recipe'));
  locked.clear();
  const s = await baseLayout(w.h, { base: TWO, group: 'shop' });
  assert.deepEqual([s.finished, w.st.ents.find((e) => e.name === 'foundry')!.recipe, w.st.ents.find((e) => e.name === 'foundry')!.dir], [true, 'late', 4], JSON.stringify(s));
  const strict: Base = { ...TWO, stages: [{ id: 'A', name: 'a', groups: [{ name: 'g', anchor: 'spot', rows: [{ name: 'plant', x: 0, y: 0, recipe: 'late' }] }] }] };
  const n = await baseLayout(world({ bag: { plant: 1 }, locked: new Set(['late']) }).h, { base: strict, group: 'g', at });
  assert.match(n.reason!, /the recipe late is not researched; what unlocks it: dig one gem/);
  assert.match(n.next!, /^dig one gem, then the same call again/);
});

test('a game that shows input late is waited for before anything is placed', async () => {
  const w = world({ bag: FULL, late: [LATE_MS + 100, 0] }), r = await baseLayout(w.h, { base: BASE, group: 'works', at });
  assert.deepEqual([r.finished, w.st.opened], [true, 2], JSON.stringify(r));
  assert.equal((await baseLayout(w.h, { base: BASE, group: 'works', at, dryRun: true })).ok, true);
  assert.equal(w.st.opened, 2);
});

test('through the tool: a search leaves out what others claim, and names the claim when nothing else is left', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'basefind-'));
  try {
    const w = world({ bag: FULL }), board = new Board(dir);
    Object.assign(w.h.looks, { changed: () => {} });
    const tool = baseTool(undefined, (x, o) => baseLayout(x, { ...o, base: BASE })), h = guardHands(w.h as any, { board, agent: 'a1', own: new Ownership(dir, 'a1'), mode: 'norm' });
    const find = async (): Promise<any> => tool.run(h, { layout: '', stage: '', group: 'works', x: at.x, y: at.y, find: true, dry_run: true });
    assert.deepEqual([(await find()).places[0].x, (await find()).places[0].y], [20.5, 10.5]);
    assert.ok((await board.claimArea('a1', { x1: 0, y1: 0, x2: 10, y2: 5 }, 'mine')).ok); // its own claim closes nothing
    assert.ok((await board.claimArea('a2', { x1: 15, y1: 5, x2: 40, y2: 20 }, 'copper line')).ok);
    const r = await find(), before = JSON.stringify(r.places);
    assert.ok(r.places.length > 0 && r.places.every((p: any) => p.x + 8 < 15 || p.x - 2 > 40 || p.y + 4 < 5 || p.y - 3 > 20), before);
    assert.equal(h.touches!().refusals, 0);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a walk that finds no way: next says to come from another side, not the same call alone', async () => {
  for (const noWay of ['no path', 'enclosed at 0.0,0.0 by cliff', 'cannot be reached on foot from here: water in between']) {
    const w = world({ bag: FULL, noWay }), r = await baseLayout(w.h, { base: BASE, group: 'works', at });
    assert.deepEqual([r.ok, r.stands], [false, '0 of 4'], JSON.stringify(r));
    assert.match(r.next!, /^walk to \d+(\.\d)?, \d+(\.\d)? from another side, then the same call again$/);
  }
});

test('a sense that throws ends as a reason with the keys released', async () => {
  for (const what of ['get_territory_for_chunk', 'belt_to_ground_type']) {
    const w = world({ bag: FULL, break: what }), r = await baseLayout(w.h, { base: BASE, group: 'works', at });
    assert.equal(r.ok, false);
    assert.match(r.reason!, /lua broke/);
    assert.ok(w.st.releases > 0);
  }
});

test('a stop before the first part: ok, interrupted, and the same call again', async () => {
  const w = world({ bag: FULL }), c = new AbortController();
  c.abort();
  const r = await baseLayout(w.h, { base: BASE, group: 'works', at, signal: c.signal });
  assert.deepEqual([r.ok, !!r.interrupted, w.st.log.filter((l) => l[0] === 'place').length], [true, true, 0], JSON.stringify(r));
  assert.match(r.next!, /the same call again/);
});

test('build_plan turns a plant as asked when it places it, and mends a foundry without its recipe', async () => {
  const w = world({ bag: { plant: 1 }, ents: [{ name: 'foundry', x: 5.5, y: 0.5, dir: 0 }] });
  const r = await buildPlan(w.h as any, { entities: [{ name: 'plant', x: 0.5, y: 0.5, direction: 'west', recipe: 'acid' }, { name: 'foundry', x: 5.5, y: 0.5, direction: 'south', recipe: 'iron' }] });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(w.st.ents.map((e) => [e.name, e.dir, e.recipe]).sort(), [['foundry', 8, 'iron'], ['plant', 12, 'acid']]);
});

// ---------- lava and the routes ----------

const lavaBand = (bits: number): Ground => { const g = groundOf(-5, -5, 40, 12); for (let y = -5; y < 7; y++) for (const x of [10, 11]) mark(g, P(x, y), bits); return g; };
test('no underground belt or pipe under lava, under water it goes', () => {
  for (const o of [{ underground: 4 }, { underground: 9, pipe: true }]) {
    assert.ok(routeBelt(P(0, 0), P(25, 0), lavaBand(TAKEN), o).ok);
    const r = routeBelt(P(0, 0), P(25, 0), lavaBand(LAVA), o);
    assert.ok(!r.ok && /no way for a belt/.test(r.reason), JSON.stringify(r));
  }
});

/** The chunks 0 and 1 beside each other (x 0 to 63, y 0 to 31): lava at 1,1, water at 3,1, a rock on 5,1, a geyser at 7,1, calcite at 9,1; the same at x + 32. */
const lua = (code: string, args: object, chunk1: string, territory = '{}'): any => JSON.parse(execFileSync('lua', ['-'], { encoding: 'utf8', timeout: 10_000, input: `
local function bits(a, b, f) local r, p = 0, 1 while a > 0 or b > 0 do if f(a % 2, b % 2) then r = r + p end a, b, p = a // 2, b // 2, p * 2 end return r end
bit32 = {bor = function(a, b) return bits(a, b, function(x, y) return x + y > 0 end) end, band = function(a, b) return bits(a, b, function(x, y) return x + y == 2 end) end}
local function enc(v) if type(v) == 'table' then local o = {} if #v > 0 then for _, x in ipairs(v) do o[#o+1] = enc(x) end return '[' .. table.concat(o, ',') .. ']' end
  for k, x in pairs(v) do o[#o+1] = string.format('%q', k) .. ':' .. enc(x) end return '{' .. table.concat(o, ',') .. '}' elseif type(v) == 'string' then return string.format('%q', v) end return tostring(v) end
helpers = {table_to_json = enc} defines = {build_check_type = {manual = 1}}
local A = {player = 'a1'${Object.entries(args).map(([k, v]) => `, ${k} = ${JSON.stringify(v)}`).join('')}}
local neutral, ents = {name = 'neutral'}, {}
local function ent(name, type, x, y, more) local e = {name = name, type = type, position = {x = x, y = y}, force = neutral, minable = true, direction = 0, fluids_count = 0, bounding_box = {left_top = {x = x - 0.4, y = y - 0.4}, right_bottom = {x = x + 0.4, y = y + 0.4}},
  prototype = {collision_mask = {layers = {object = true}}, infinite_resource = more ~= nil, normal_resource_amount = 1000}, amount = more} ents[#ents+1] = e end
for _, x in ipairs{0, 32} do ent('rock', 'simple-entity', x + 5.5, 1.5) ent('geyser', 'resource', x + 7.5, 1.5, 2400) ent('calcite', 'resource', x + 9.5, 1.5) end
local s = {find_tiles_filtered = function(q) local o = {} for _, x in ipairs{0, 32} do o[#o+1] = {position = {x = x + 1, y = 1}} if q.collision_mask == 'player' then o[#o+1] = {position = {x = x + 3, y = 1}} end if q.collision_mask == 'water_tile' then o[#o+1] = {position = {x = x + 13, y = 1}} end end return o end,
  find_entities_filtered = function(q) local o = {} for _, e in ipairs(ents) do if not q.type or q.type == e.type then o[#o+1] = e end end return o end, can_place_entity = function() return true end,
  get_territory_for_chunk = function(c) return (${territory})[c[1]] end}
local mine = {name = 'player', is_chunk_charted = function(_, c) return c[1] == 0 or ${chunk1} end, is_chunk_visible = function() return true end}
for _, x in ipairs{0, 32} do for _, t in ipairs{{'chest', 'container', 20.5}, {'belt', 'transport-belt', 22.5}} do ent(t[1], t[2], x + t[3], 1.5) ents[#ents].force = mine end end
game = {get_player = function() return {surface = s, force = mine} end}
local function read()
${code}
end
io.write(read())` }));

test('the land read: lava, water, rock, ore and yield of charted land; nothing at all of the rest', { skip: !hasLua }, () => {
  const r = lua(LAND, { x: 0, y: 0, w: 64, h: 3 }, 'false');
  assert.equal(r.rows[1].slice(0, 12), '030208000000');
  assert.equal(r.rows[1].slice(32), '?'.repeat(32));
  assert.deepEqual([r.wells, r.rocks.length, r.ore[1].replaceAll('.', '')], [[{ name: 'geyser', x: 7.5, y: 1.5, yield: 240 }], 1, 'a']);
  assert.equal(lua(LAND, { x: 0, y: 0, w: 64, h: 3 }, 'true').wells.length, 2);
});

test('the land read: liquid that can be waded but not built on is not free', { skip: !hasLua }, () => {
  assert.equal(lua(LAND, { x: 0, y: 0, w: 64, h: 3 }, 'false').rows[1][13], '2');
});

test('a base of one group that makes no power is linked to the nearest powered pole; without one it says so', async () => {
  const b: Base = { name: 'cell', planet: 'fulgora', about: 'A cell.', anchors: { spot: { is: 'a pole', choose: 'flat' } }, stages: [{ id: 'A', name: 'cell', groups: [{ name: 'cell', anchor: 'spot', rows: [{ name: 'substation', x: 0, y: 0 }] }] }] };
  const own = { name: 'substation', position: P(21, 11), network: 1 }, dead = { name: 'substation', position: P(31, 11), network: 2 }, live = { name: 'substation', position: P(51, 11), network: 3 };
  const call = async (poles: object[], sources: object[], group?: string) => {
    const w = world({ surface: 'fulgora', ents: [{ name: 'substation', x: 21, y: 11, dir: 0 }] }), bridge = (w.h as any).bridge, ask = bridge.raw;
    bridge.raw = async (r: any) => {
      if (r.code.includes('boilers')) return { ok: true, result: JSON.stringify({ poles, engines: {}, boilers: {} }) };
      const res = await ask(r);
      return r.code.includes('get_territory_for_chunk') && r.code.includes('lightning-collector') ? { ok: true, result: JSON.stringify({ ...JSON.parse(res.result), own: sources }) } : res;
    };
    if (!group) return baseLayout(w.h, { base: b, group: 'cell', at: P(21, 11), dryRun: true });
    w.h.looks.memory!.remember(KIND, keyOf(b, 'spot'), P(21, 11), { tick: 1, wall: 0 });
    return baseLayout(w.h, { base: b, stage: 'A' });
  };
  const none = await call([own, dead], []);
  assert.equal(none.power, 'not seen: no powered pole within 130 tiles of its poles', JSON.stringify(none));
  assert.match(none.next!, /run big-electric-pole from the standing network .* lightning-rod and accumulator/);
  const rod = { name: 'lightning-rod', x: 51, y: 14, network: 3 };
  assert.equal((await call([{ ...own, network: 3 }, live], [rod])).power, 'its poles are in the network of the base');
  const checked = await call([own, dead, live], [rod], 'check');
  assert.ok(checked.check, JSON.stringify(checked));
  assert.match((checked.check![0] as any).power, /^no: .*not in the network of the substation at 51, 11/, JSON.stringify(checked));
});

test('the land read: own things on charted land, those asked for or all, with the facing of a belt only', { skip: !hasLua }, () => {
  const own = (o: object, charted = 'false') => lua(LAND, { x: 0, y: 0, w: 64, h: 3, ...o }, charted).own;
  const chest = { name: 'chest', x: 20.5, y: 1.5 }, belt = { name: 'belt', x: 22.5, y: 1.5, dir: 0 };
  assert.deepEqual([own({}), own({ own: 'all' }), own({ own: 'all' }, 'true').length], [{}, [chest, belt], 4]);
});

test('the land read: only the areas the map draws, with a living demolisher and charted', { skip: !hasLua }, () => {
  const area = (when: string, units: number) => `{visibility_condition = '${when}', get_segmented_units = function() return {${units ? '{}' : ''}} end}`;
  const row = (t: string, charted = 'true') => { const r = lua(LAND, { x: 0, y: 0, w: 64, h: 1 }, charted, `{[1] = ${t}}`).rows[0]; return [r[0], r[40]].join(''); };
  assert.equal(row(area('has-unit', 1)), '0g');
  assert.equal(row(area('has-unit', 0)), '00');
  assert.equal(row(area('never', 1)), '00');
  assert.equal(row(area('has-unit', 1), 'false'), '0?');
});

test('the route look marks lava as closed below too, other liquid only on the surface', { skip: !hasLua }, () => {
  const rows = lua(GROUND, { x: 0, y: 0, w: 12, h: 3, belt: 'transport-belt', under: 'underground-belt' }, 'true');
  assert.deepEqual([parseInt(rows[1][1], 36), parseInt(rows[1][3], 36), parseInt(rows[1][2], 36)], [LAVA, TAKEN, 0]);
});
