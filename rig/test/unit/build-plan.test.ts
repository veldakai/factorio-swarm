// Unit: build_plan on a small fake world. The fake answers the three read-only queries (prototypes, green or red, what stands) and
// builds what place is asked for, so what counts is what stands afterwards.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bestStand, buildPlan, IDLE_MS, poleGaps, MAX_CLEAR, MAX_ENTRIES, MAX_FAILS_IN_A_ROW, planOverlaps, planSeconds, MAX_MOVED, mismatch, settleFront, workOrder, type Item, type PlanEntry, type PlanHands, type Site } from '../../src/routines/build-plan.ts';
import { boxAt, DIR_NUM, snap, type Dir, type Proto } from '../../src/build.ts';
import { clickable, clickBox } from '../../src/player.ts';
import { magazines, noLoad, placeLoaded, ranOut, share, spare } from '../../src/routines/turret-load.ts';
import { Cancelled, STOP_WORDS, type StopReason } from '../../src/cancel.ts';

const P = (x: number, y: number) => ({ x, y });
type Ent = { name: string; type: string; x: number; y: number; dir: number; end?: 'input' | 'output'; recipe?: string };
const TYPES: Record<string, [type: string, half: number, turns: boolean]> = {
  'stone-furnace': ['furnace', 0.7, true], 'transport-belt': ['transport-belt', 0.4, true], inserter: ['inserter', 0.15, true], 'small-electric-pole': ['electric-pole', 0.15, false],
  'underground-belt': ['underground-belt', 0.4, true], 'assembling-machine-1': ['assembling-machine', 1.2, true], 'wooden-chest': ['container', 0.35, false], 'tree-01': ['tree', 0.2, false], 'big-rock': ['simple-entity', 0.8, false], 'flamethrower-turret': ['fluid-turret', 1, true],
  'gun-turret': ['ammo-turret', 0.7, false],
};
const reach = { build: 10, reach: 10, resource: 2.7 };

function world(o: { bag?: Record<string, number>; ents?: Ent[]; over?: (h: any, st: any) => Record<string, unknown> } = {}) {
  const st = { pos: P(0, 0), ents: [...(o.ents ?? [])], bag: { ...(o.bag ?? {}) } as Record<string, number>, log: [] as [string, ...unknown[]][], releases: 0, lua: [] as string[] };
  const box = (e: { name: string; x: number; y: number }) => { const h = TYPES[e.name][1]; return { left_top: P(e.x - h, e.y - h), right_bottom: P(e.x + h, e.y + h) }; };
  const cut = (a: any, b: any) => a.left_top.x < b.right_bottom.x && b.left_top.x < a.right_bottom.x && a.left_top.y < b.right_bottom.y && b.left_top.y < a.right_bottom.y;
  const same = (e: Ent, name: string, p: any) => e.name === name && Math.abs(e.x - p.x) < 0.1 && Math.abs(e.y - p.y) < 0.1;
  const find = (name: string, p: any) => st.ents.find((e) => same(e, name, p));
  const answer = (code: string): unknown => {
    const A = JSON.parse(code.match(/\[==\[(.*)\]==\]/s)![1]);
    if (code.includes('fluidbox_prototypes')) return Object.fromEntries(A.names.filter((n: string) => TYPES[n] || n === 'fish').map((n: string) => {
      const [, h, turns] = TYPES[n] ?? ['', 0.4, false];
      return [n, { name: n, item: n === 'fish' ? false : n, supports_direction: turns, tile_width: Math.max(1, Math.ceil(2 * h - 0.3)), tile_height: Math.max(1, Math.ceil(2 * h - 0.3)), box: { left_top: P(-h, -h), right_bottom: P(h, h) }, fluidboxes: {}, ...(n === 'underground-belt' ? { max_underground: 5 } : {}) }];
    }));
    if (code.includes('can_place_entity')) return A.list.map((c: any) => { const hit = st.ents.find((e) => cut(box(e), box({ name: c.name, ...c.position }))); return hit ? [false, hit.name] : c.position.x > 500 ? [false, false, true] : [true, false]; });
    if (code.includes('belt_to_ground_type')) return A.list.map((c: any) => {
      const t = find(c.name, c.position);
      const hits = st.ents.filter((e) => e !== t && cut(box(e), c.box)).map((e) => ({ name: e.name, type: e.type, position: P(e.x, e.y), ...(e.name === 'flamethrower-turret' && c.name === e.name ? { faces: e.dir } : {}), natural: e.type === 'tree' || e.type === 'simple-entity' }));
      return { type: TYPES[c.name][0], ...(c.recipe === 'concrete' ? { front: 'late' } : {}), water: false, hits: hits.length ? hits : {}, ...(t ? { there: { name: t.name, direction: t.dir, end: t.end, recipe: t.recipe } } : {}),
        ...(c.recipe ? { recipe: { known: c.recipe !== 'nope', enabled: true, can: true } } : {}) };
    });
    if (code.includes('collision_mask.layers') || code.includes('cm.layers.player')) return {}; // obstacles: open ground
    throw new Error('unexpected lua ' + code.slice(0, 80));
  };
  const hands: any = {
    name: 'a1', window: { w: 1280, h: 720, pxPerPt: 2 }, bridge: { raw: async (r: any) => { st.lua.push(r.code); return { ok: true, result: JSON.stringify(answer(r.code)) }; } },
    self: async () => ({ position: st.pos, reach, render_mode: 'game', scale: 1.25, opened: 'none', cursor: null, inventory: Object.entries(st.bag).map(([name, count]) => ({ name, count })) }),
    view: async () => ({ position: st.pos, zoom: 1.5, render_mode: 'game', density: 2 }), ptsPerTile: () => 48, guiRects: async () => [],
    closeGui: async () => ({ ok: true }), closeMap: async () => ({ ok: true }), clearCursor: async () => ({ ok: true }), releaseAll: async () => { st.releases++; },
    walkTo: async (p: any) => { st.log.push(['walk', p]); st.pos = P(p.x, p.y); return { ok: true, position: p }; },
    mine: async (t: any) => { st.log.push(['mine', t.name]); st.ents = st.ents.filter((e) => !same(e, t.name, t.position)); return { ok: true, gained: {} }; },
    place: async (item: string, p: any, opts: any = {}) => {
      st.log.push(['place', item, p, opts]);
      if (st.ents.some((e) => cut(box(e), box({ name: item, ...p })))) return { ok: false, reason: 'not placed (blocked or out of reach)' };
      if (!st.bag[item]) return { ok: false, reason: 'not in inventory' };
      st.bag[item]--;
      st.ents.push({ name: item, type: TYPES[item][0], x: p.x, y: p.y, dir: DIR_NUM[(opts.direction ?? 'north') as Dir], ...(item === 'underground-belt' ? { end: 'input' as const } : {}) });
      return { ok: true, entity: {} };
    },
    rotateEntity: async (e: any, d: Dir) => {
      st.log.push(['rotate', e.name, d]);
      const t = find(e.name, e.position)!;
      if (t.end && Math.abs(t.dir - DIR_NUM[d]) === 8) t.end = t.end === 'input' ? 'output' : 'input';
      t.dir = DIR_NUM[d];
      return { ok: true, entity: t };
    },
    looks: {
      map: async (a: any) => { st.log.push(['map']); return { ok: true, value: { rect: { left_top: P(a.left_top.x - 1, a.left_top.y - 1), right_bottom: P(a.right_bottom.x + 1, a.right_bottom.y + 1) } } }; },
      setRecipe: async (e: any, r: string) => { st.log.push(['recipe', r]); find(e.name, e.position)!.recipe = r; return { ok: true, recipe: r }; },
    },
  };
  Object.assign(hands, o.over?.(hands, st) ?? {});
  const did = (v: string) => st.log.filter((l) => l[0] === v);
  return { h: hands as PlanHands, st, did, acts: () => st.log.filter((l) => l[0] !== 'map').length };
}
const belts = (n: number, y = 0.5): PlanEntry[] => Array.from({ length: n }, (_, k) => ({ name: 'transport-belt', x: k + 0.5, y, direction: 'east' as const }));
const ent = (name: string, x: number, y: number, dir: Dir = 'north', more: Partial<Ent> = {}): Ent => ({ name, type: TYPES[name][0], x, y, dir: DIR_NUM[dir], ...more });

test('an entry in reach is built from where the body stands, although that is no spot to choose (a building against the body)', async () => {
  const w = world({ bag: { 'transport-belt': 1 } });
  w.st.pos = P(2.9, 0.5);
  w.st.ents.push(ent('stone-furnace', 3.8, 0.5));
  const r = await buildPlan(w.h, { entities: [{ name: 'transport-belt', x: 0.5, y: 2.5, direction: 'east' }] });
  assert.deepEqual([r.ok, w.did('walk').length, w.did('place').length], [true, 0, 1], JSON.stringify(r));
});

test('a walk that gets nowhere is tried twice, then that entry is left out with the reason and the next ones are built', async () => {
  const w = world({ bag: { 'transport-belt': 2 }, over: () => ({ walkTo: async () => ({ ok: false, reason: 'stuck' }) }) });
  const r = await buildPlan(w.h, { entities: [{ name: 'transport-belt', x: 1.5, y: 0.5 }, { name: 'transport-belt', x: 40.5, y: 0.5 }] });
  assert.deepEqual([r.ok, r.placed.length, r.failed.map((f) => [f.index, f.reason]), r.left], [false, 1, [[1, 'stuck']], 0], JSON.stringify(r));
});

test('with no part placed and no step made for 10 s the call ends', async () => {
  let t = 0;
  const w = world({ bag: { 'transport-belt': 3 }, over: () => ({ walkTo: async () => { t += IDLE_MS / 2; return { ok: false, reason: 'stuck' }; } }) });
  const r = await buildPlan(w.h, { entities: [40, 41, 42].map((x) => ({ name: 'transport-belt', x: x + 0.5, y: 0.5 })), now: () => t });
  assert.ok(!r.ok && /no part placed and no step made for 10 s/.test(r.reason) && t <= IDLE_MS, JSON.stringify([t, r]));
});

test('a walk of 12 s that got there, then one failed placement: it is tried again and every part is built', async () => {
  let t = 0, fails = 1;
  const w = world({ bag: { 'transport-belt': 3 }, over: (h: any, st: any) => {
    const walk = h.walkTo, place = h.place;
    return {
      walkTo: async (p: any) => { t += 12_000; return walk(p); },
      place: async (...a: any[]) => (fails-- > 0 ? { ok: false, reason: 'not placed (blocked or out of reach)' } : place(...a)),
    };
  } });
  const r = await buildPlan(w.h, { entities: [40, 41, 42].map((x) => ({ name: 'transport-belt', x: x + 0.5, y: 0.5 })), now: () => t, tries: 2, maxSeconds: 60 });
  assert.deepEqual([r.ok, r.placed.length, r.failed], [true, 3, []], JSON.stringify(r));
});

test('build_plan: a belt into the side of an underground of the plan is built as asked and said', async () => {
  const w = world({ over: (h: any) => { const raw = h.bridge.raw; return { bridge: { raw: async (r: any) => (r.code.includes("type = {'transport-belt', 'underground-belt'}, position") ? { ok: true, result: '{}' } : raw(r)) } }; } });
  const r = await buildPlan(w.h, { entities: [{ name: 'transport-belt', x: 0.5, y: 0.5, direction: 'east' }, { name: 'underground-belt', x: 1.5, y: 0.5, direction: 'north', underground: 'input' }], dryRun: true });
  assert.match(r.side_feeds![0]!, /the belt at 0\.5, 0\.5 runs into the side of the underground at 1\.5, 0\.5/);
});

test('order at one spot: the item with most entries first, one direction after the other, along the row, underground inputs before outputs last', () => {
  const e = (name: string, x: number, direction?: Dir, underground?: string) => ({ name, position: P(x, 0), direction, underground });
  const got = workOrder([e('underground-belt', 1, 'east', 'output'), e('pole', 9), e('belt', 3, 'north'), e('underground-belt', 0, 'east', 'input'), e('belt', 2, 'east'), e('belt', 1, 'north')]);
  assert.deepEqual(got.map((i) => i.name + i.position.x), ['belt2', 'belt1', 'belt3', 'pole9', 'underground-belt0', 'underground-belt1']);
});

test('where to stand: the nearest entry is always clickable, few stops for a long row, never on a spot that is taken', () => {
  const box = clickBox({ w: 1280, h: 720 }, 48, []);
  const row = Array.from({ length: 30 }, (_, k) => P(k + 0.5, 0.5));
  const free = (p: { x: number; y: number }) => Math.abs(p.y - 0.5) > 0.85;
  let left = row, from = P(-3, 3), stops = 0;
  while (left.length) {
    const s = bestStand(from, left, box, 10, free)!;
    assert.ok(s && free(s) && clickable(P(left[0].x - s.x, left[0].y - s.y), box, 10));
    left = left.filter((t) => !clickable(P(t.x - s.x, t.y - s.y), box, 10));
    from = s; stops++;
  }
  assert.ok(stops <= 3, stops + ' stops');
  assert.equal(bestStand(P(0, 0), [P(1, 0)], box, 10, () => false), null);
});

test('overlaps: the later entry is named with the earlier one; touching bodies do not overlap', () => {
  const proto = { box: { left_top: P(-0.7, -0.7), right_bottom: P(0.7, 0.7) } } as Proto;
  const at = (x: number, y: number) => boxAt(proto, P(x, y), 'north');
  assert.deepEqual([...planOverlaps([at(0, 0), at(2, 0), at(3, 0), at(0, 0)])], [[2, 1], [3, 0]]);
});

test('every footprint sits where the game puts it: an even side on a whole number, an odd side on .5, swapped when turned', () => {
  const at = (tileWidth: number, tileHeight: number, dir: Dir = 'north') => snap({ tileWidth, tileHeight, supportsDirection: true } as Proto, dir, P(3.2, 4.2));
  const C = P(3.5, 4.5), K = P(3, 4);
  assert.deepEqual([at(1, 1), at(2, 2), at(3, 3)], [C, K, C]);
  assert.deepEqual([at(2, 1), at(2, 1, 'east')], [P(3, 4.5), P(3.5, 4)], 'splitter');
  assert.deepEqual([at(3, 2), at(3, 2, 'west')], [P(3.5, 4), P(3, 4.5)], 'boiler');
  assert.deepEqual([at(3, 5), at(3, 5, 'east')], [C, C], 'steam engine');
  assert.deepEqual([at(1, 2), at(1, 2, 'east')], [P(3.5, 4), P(3, 4.5)], 'pump');
});

test('an entry moved to the grid is listed with where it was asked for, at most MAX_MOVED', async () => {
  const w = world();
  const r = await buildPlan(w.h, { entities: [{ name: 'stone-furnace', x: 2.5, y: 3 }, { name: 'transport-belt', x: 8.5, y: 0.5 }], dryRun: true });
  assert.deepEqual(r.moved, [{ name: 'stone-furnace', asked: P(2.5, 3), at: P(3, 3) }]);
  const many = await buildPlan(w.h, { entities: Array.from({ length: MAX_MOVED + 3 }, (_, k) => ({ name: 'transport-belt', x: k, y: 0.5 })), dryRun: true });
  assert.equal(many.moved!.length, MAX_MOVED);
});

test('a mixed plan is built, verified by what stands; the same call again acts on nothing', async () => {
  const w = world({ bag: { 'transport-belt': 5, 'stone-furnace': 1, inserter: 1, 'assembling-machine-1': 1, 'underground-belt': 2 } });
  const plan: PlanEntry[] = [...belts(5), { name: 'stone-furnace', x: 2, y: 3 }, { name: 'inserter', x: 2.5, y: 1.5, direction: 'south' }, { name: 'assembling-machine-1', x: 7.5, y: 4.5, direction: 'east', recipe: 'iron-gear-wheel' },
    { name: 'underground-belt', x: 5.5, y: 0.5, direction: 'east', underground: 'input' }, { name: 'underground-belt', x: 9.5, y: 0.5, direction: 'east', underground: 'output' }];
  const r = await buildPlan(w.h, { entities: plan, anchor: P(1, 1) });
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual([r.placed.length, r.left, r.failed.length], [10, 0, 0]);
  const out = w.st.ents.find((e) => e.name === 'underground-belt' && e.x === 10.5)!;
  assert.deepEqual([out.dir, out.end], [4, 'output']);
  assert.equal(w.st.ents.find((e) => e.name === 'assembling-machine-1')!.recipe, 'iron-gear-wheel');
  const before = w.st.log.length;
  const again = await buildPlan(w.h, { entities: plan, anchor: P(1, 1) });
  assert.deepEqual([again.ok, again.placed.length, again.already.length, again.started, w.st.log.length], [true, 0, 10, false, before]);
});

test('a partial plan is finished: what stands is skipped, a wrong direction is turned, only the rest is counted against the bag', async () => {
  const w = world({ bag: { 'transport-belt': 2 }, ents: [ent('transport-belt', 0.5, 0.5, 'east'), ent('transport-belt', 1.5, 0.5, 'north')] });
  const r = await buildPlan(w.h, { entities: belts(4) });
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual([r.placed.map((s) => s.index), r.rotated.map((s) => s.index), r.already.map((s) => s.index)], [[2, 3], [1], [0]]);
  assert.deepEqual([w.did('rotate').length, w.did('place').length], [1, 2]);
  assert.ok(w.st.ents.every((e) => e.dir === 4));
});

test('a machine with a fluid recipe is turned after its recipe is set, and a standing one that faces wrong is turned', async () => {
  const w = world({ bag: { 'assembling-machine-1': 1 } });
  const plan: PlanEntry[] = [{ name: 'assembling-machine-1', x: 2.5, y: 2.5, direction: 'east', recipe: 'concrete' }];
  const r = await buildPlan(w.h, { entities: plan });
  assert.deepEqual([r.ok, r.placed[0]?.direction], [true, 'east'], JSON.stringify(r));
  assert.deepEqual(w.st.log.filter((l) => l[0] === 'recipe' || l[0] === 'rotate').map((l) => l[0]), ['recipe', 'rotate']);
  w.st.ents[0]!.dir = 0;
  const again = await buildPlan(w.h, { entities: plan });
  assert.deepEqual([again.ok, again.rotated.length, w.st.ents[0]!.dir], [true, 1, 4], JSON.stringify(again));
});

test('without a direction, what stands is right whichever way it faces', async () => {
  const w = world({ ents: [ent('inserter', 0.5, 0.5, 'west')] });
  const r = await buildPlan(w.h, { entities: [{ name: 'inserter', x: 0.5, y: 0.5 }] });
  assert.deepEqual([r.ok, r.already.length, w.acts()], [true, 1, 0]);
});

test('missing items are counted by item and nothing is started; partial builds as far as the bag goes', async () => {
  const plan = [...belts(4), { name: 'stone-furnace', x: 2, y: 3 }];
  const w = world({ bag: { 'transport-belt': 3 } });
  const r = await buildPlan(w.h, { entities: plan });
  assert.deepEqual([r.ok, r.missing, r.started, w.acts()], [false, { 'transport-belt': 1, 'stone-furnace': 1 }, false, 0]);
  assert.match((r as any).reason, /^not started: the bag is short of 1 transport-belt, 1 stone-furnace$/);
  const some = await buildPlan(w.h, { entities: plan, partial: true });
  assert.deepEqual([some.ok, some.placed.length, some.failed.map((f) => [f.index, f.reason])], [false, 3, [[3, 'no transport-belt left in the bag'], [4, 'no stone-furnace left in the bag']]]);
});

test('impossible entries are each named with the reason and nothing is touched; a building in the way is never replaced; a free shift is found', async () => {
  const w = world({ bag: { 'transport-belt': 9, 'stone-furnace': 2, 'assembling-machine-1': 1, 'underground-belt': 1 }, ents: [ent('wooden-chest', 1.5, 0.5)] });
  const bad: PlanEntry[] = [...belts(2), { name: 'warp-core', x: 0.5, y: 3 }, { name: 'fish', x: 3.5, y: 3.5 }, { name: 'stone-furnace', x: 5, y: 3 }, { name: 'stone-furnace', x: 6, y: 3 },
    { name: 'transport-belt', x: 0.5, y: 5.5, direction: 'up' as Dir }, { name: 'underground-belt', x: 2.5, y: 5.5, direction: 'east' }, { name: 'assembling-machine-1', x: 5.5, y: 6.5, recipe: 'nope' }];
  const r = await buildPlan(w.h, { entities: bad });
  assert.equal(r.ok, false);
  assert.deepEqual(r.failed.map((f) => [f.index, f.reason]), [[1, 'wooden-chest at 1.5, 0.5 in the way'], [2, 'no entity of that name exists'], [3, 'cannot be built by hand'], [5, 'overlaps the stone-furnace at 5, 3 of this plan'],
    [6, 'unknown direction "up"'], [7, 'say underground: input or output'], [8, 'unknown recipe nope']]);
  assert.deepEqual([w.acts(), r.started, r.shift], [0, false, undefined]);
  const row = await buildPlan(w.h, { entities: belts(3) });
  assert.equal(Math.hypot(row.shift!.x, row.shift!.y), 1, JSON.stringify(row.shift));
  assert.equal(w.st.ents.length, 1);
});

test('a standing 45 degree turret asked for a side way is not called in the way: the next step is named', async () => {
  const w = world({ bag: { 'flamethrower-turret': 1 }, ents: [ent('flamethrower-turret', 2.5, 2.5)] });
  const r = await buildPlan(w.h, { entities: [{ name: 'flamethrower-turret', x: 3, y: 3, direction: 'east' }] });
  assert.deepEqual([r.ok, r.failed.map((f) => f.reason), w.acts()], [false, ['flamethrower-turret faces north, not east: R only flips a built one by 180 degrees (done when you ask for south); '
    + 'for east, first look that no enemy is near and accept that its oil is lost, then pick_up_entity and place it with direction east'], 0]);
});

test('a dry run reports and touches nothing, also when all of it fits', async () => {
  const w = world({ bag: { 'transport-belt': 3 }, ents: [ent('tree-01', 1.5, 0.5)] });
  const r = await buildPlan(w.h, { entities: belts(3), dryRun: true });
  assert.deepEqual([r.ok, r.left, r.clear, r.started, w.acts()], [true, 3, { 'tree-01': 1 }, false, 0]);
});

test('trees and rocks: exactly the limit is cleared and said, one more is reported', async () => {
  const trees = (n: number) => Array.from({ length: n }, (_, k) => ent(k % 2 ? 'big-rock' : 'tree-01', k * 2 + 0.5, 0.5));
  const plan = (n: number): PlanEntry[] => Array.from({ length: n }, (_, k) => ({ name: 'transport-belt', x: k * 2 + 0.5, y: 0.5, direction: 'east' as const }));
  const w = world({ bag: { 'transport-belt': 20 }, ents: trees(MAX_CLEAR) });
  const r = await buildPlan(w.h, { entities: plan(MAX_CLEAR) });
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual([r.clear, w.did('mine').length], [{ 'tree-01': 5, 'big-rock': 5 }, 10]);
  const many = world({ bag: { 'transport-belt': 20 }, ents: trees(MAX_CLEAR + 1) });
  const no = await buildPlan(many.h, { entities: plan(MAX_CLEAR + 1) });
  assert.deepEqual([no.ok, no.failed.length, many.acts()], [false, 11, 0]);
  assert.match(no.failed[0].reason, /11 trees and rocks on the site are more than 10/);
});

test('the list is limited to exactly the maximum', async () => {
  const w = world({ bag: { 'transport-belt': 99 } });
  assert.equal((await buildPlan(w.h, { entities: belts(MAX_ENTRIES), dryRun: true })).ok, true);
  assert.match((await buildPlan(w.h, { entities: belts(MAX_ENTRIES + 1), dryRun: true }) as any).reason, /at most 60/);
  assert.match((await buildPlan(w.h, { entities: [] }) as any).reason, /empty/);
  assert.equal(planSeconds(belts(60)), 150);
});

test('uncharted ground is said, a site off the screen is looked at on the map first', async () => {
  const w = world({ bag: { 'transport-belt': 1 } });
  const r = await buildPlan(w.h, { entities: [{ name: 'transport-belt', x: 600.5, y: 0.5 }] });
  assert.match(r.failed[0].reason, /not charted yet/);
  assert.equal(w.did('map').length, 1);
});

test('a waiting chat line stops between two entities; the call after it builds only the rest', async () => {
  const w = world({ bag: { 'transport-belt': 5 } });
  const ctl = new AbortController();
  const place = w.h.place;
  w.h.place = async (...a) => { const r = await place(...a); if (w.did('place').length >= 2) ctl.abort(new Cancelled('chat')); return r; };
  const r = await buildPlan(w.h, { entities: belts(5), signal: ctl.signal });
  w.h.place = place;
  assert.ok(r.ok && r.interrupted === 'chat', JSON.stringify(r));
  assert.deepEqual([r.placed.length, r.left, w.did('place').length], [2, 3, 2]);
  assert.match(r.next!, /the same list for the 3 not built/);
  assert.ok(w.st.releases >= 1);
  const rest = await buildPlan(w.h, { entities: belts(5) });
  assert.deepEqual([rest.ok, rest.placed.length, rest.already.length], [true, 3, 2]);
});

test('out of time: what stands is a success with how to go on, nothing built is a failure', async () => {
  const w = world({ bag: { 'transport-belt': 5 } });
  const r = await buildPlan(w.h, { entities: belts(5), maxSeconds: 10, now: () => w.did('place').length * 6000 });
  assert.deepEqual([r.ok, r.placed.length, r.left], [true, 2, 3]);
  const none = await buildPlan(world({ bag: { 'transport-belt': 5 } }).h, { entities: belts(5), maxSeconds: 10, now: (() => { let t = 0; return () => (t += 11000); })() });
  assert.deepEqual([none.ok, (none as any).reason], [false, 'timeout: nothing was built']);
});

test('a walk that does not arrive twice is named, and the other entries are still built', async () => {
  const walks: unknown[] = [];
  const w = world({ bag: { 'transport-belt': 2 }, over: () => ({ walkTo: async (p: unknown) => { walks.push(p); return { ok: false, reason: 'timeout' }; } }) });
  const r = await buildPlan(w.h, { entities: [{ name: 'transport-belt', x: 1.5, y: 0.5 }, { name: 'transport-belt', x: 25.5, y: 0.5 }], partial: true });
  assert.deepEqual([walks.length, r.placed.length, r.failed.length], [2, 1, 1], JSON.stringify(r));
  assert.match(r.failed[0].reason, /^could not walk there: the walk did not arrive, stopped \d+ tiles short at /);
  let t = 0;
  const late = world({ bag: { 'transport-belt': 2 }, over: () => ({ walkTo: async () => { t = 60_000; return { ok: false, reason: 'timeout' }; } }) });
  const none = await buildPlan(late.h, { entities: [{ name: 'transport-belt', x: 25.5, y: 0.5 }, { name: 'transport-belt', x: 27.5, y: 0.5 }], partial: true, maxSeconds: 30, now: () => t });
  assert.match((none as any).reason, /^timeout: nothing was built \(transport-belt at .*: could not walk there/);
});

test('a place behind a detour: its walk times out, the others are built, the second walk gets there', async () => {
  let walks = 0;
  const w = world({ bag: { 'transport-belt': 2 }, over: (h, st) => { const walk = h.walkTo; return { walkTo: async (p: { x: number; y: number }) => {
    if (walks++) return walk(p);
    st.pos = { x: st.pos.x, y: 8 };
    return { ok: false, reason: 'timeout' };
  } }; } });
  const r = await buildPlan(w.h, { entities: [{ name: 'transport-belt', x: 20.5, y: 0.5 }, { name: 'transport-belt', x: -25.5, y: 0.5 }] });
  assert.deepEqual([r.ok, r.placed.length, r.failed.length], [true, 2, 0], JSON.stringify(r));
  assert.deepEqual(w.did('place').map((l) => (l[2] as { x: number }).x), [-25.5, 20.5]);
});

for (const why of ['chat', 'timeout', 'died'] as StopReason[]) for (const during of [false, true]) {
  test(`stopped with ${why} ${during ? 'during a placement' : 'between two entities'}: ok with what stands, the reason named; the same call again finishes`, async () => {
    const ctl = new AbortController();
    const w = world({ bag: { 'transport-belt': 5 }, over: (h) => { const place = h.place; return { place: async (...a: any[]) => {
      const n = w.did('place').length;
      if (during && n === 2 && !ctl.signal.aborted) { ctl.abort(new Cancelled(why)); throw new Cancelled(why); } // the gate refuses the input
      const r = await place(...a);
      if (!during && n === 1) ctl.abort(new Cancelled(why));
      return r;
    } }; } });
    const r = await buildPlan(w.h, { entities: belts(5), signal: ctl.signal });
    assert.ok(r.ok, JSON.stringify(r));
    assert.deepEqual([r.interrupted, r.placed.length, r.left, r.failed.length], [why, 2, 3, 0]);
    assert.match(r.next!, /the same list for the 3 not built/);
    if (why === 'chat') assert.match(r.next!, /answer it/);
    else { assert.ok(r.next!.includes(STOP_WORDS[why])); assert.doesNotMatch(r.next!, /chat|answer/); }
    const rest = await buildPlan(w.h, { entities: belts(5) });
    assert.deepEqual([rest.ok, rest.placed.length, rest.already.length], [true, 3, 2]);
  });
}

test('a sense that throws in the middle (a dead character does this) ends as a result with what stands; input is released', async () => {
  const w = world({ bag: { 'transport-belt': 5 }, over: (h, st) => { const place = h.place; return { place: async (...a: any[]) => { if (st.log.filter((l: any) => l[0] === 'place').length >= 2) throw new Error('senses: lua: character is nil'); return place(...a); } }; } });
  const r = await buildPlan(w.h, { entities: belts(5) });
  assert.deepEqual([r.ok, (r as any).reason, w.st.releases, r.placed.length, r.left], [false, 'no character', 1, 2, 2]);
  assert.equal((await buildPlan(w.h, { entities: belts(5) })).already.length, 2, 'the next call sees what was built');
});

test('a chat line between building and the recipes: the machine is named as standing without one, the next call sets it', async () => {
  const w = world({ bag: { 'assembling-machine-1': 1 } });
  const plan: PlanEntry[] = [{ name: 'assembling-machine-1', x: 2.5, y: 4.5, recipe: 'iron-gear-wheel' }];
  const ctl = new AbortController();
  const place = w.h.place;
  w.h.place = async (...a) => { const x = await place(...a); ctl.abort(new Cancelled('chat')); return x; };
  const r = await buildPlan(w.h, { entities: plan, signal: ctl.signal });
  w.h.place = place;
  assert.deepEqual([r.ok, (r as any).interrupted, r.failed[0]?.reason], [true, 'chat', 'stands, but its recipe is not set']);
  assert.equal((await buildPlan(w.h, { entities: plan })).ok, true);
  assert.deepEqual([w.did('place').length, w.did('recipe').length], [1, 1]);
});

test('a death reported by place stops the call at once', async () => {
  const w = world({ bag: { 'transport-belt': 5 }, over: (_h, st) => ({ place: async () => { st.log.push(['place']); return { ok: false, reason: 'you are dead: respawning in 9 s' }; } }) });
  const r = await buildPlan(w.h, { entities: belts(5) });
  assert.deepEqual([r.ok, w.did('place').length, r.left], [false, 1, 4]);
  assert.match((r as any).reason, /you are dead/);
});

test('failures one after another are capped; the entries not tried are counted as left', async () => {
  const w = world({ bag: { 'transport-belt': 9 }, over: (_h, st) => ({ place: async () => { st.log.push(['place']); return { ok: false, reason: 'refused: claimed by a2' }; } }) });
  const r = await buildPlan(w.h, { entities: belts(9) });
  assert.deepEqual([w.did('place').length, r.failed.length, r.left], [MAX_FAILS_IN_A_ROW, MAX_FAILS_IN_A_ROW, 9 - MAX_FAILS_IN_A_ROW]);
  assert.match(r.failed[0].reason, /claimed by a2/);
});

test('an assembler that makes something else is not changed, one without a recipe gets it', async () => {
  const plan: PlanEntry[] = [{ name: 'assembling-machine-1', x: 2.5, y: 2.5, recipe: 'iron-gear-wheel' }];
  const other = world({ ents: [ent('assembling-machine-1', 2.5, 2.5, 'north', { recipe: 'copper-cable' })] });
  const r = await buildPlan(other.h, { entities: plan });
  assert.match(r.failed[0].reason, /makes copper-cable, not iron-gear-wheel/);
  assert.equal(other.acts(), 0);
  const bare = world({ ents: [ent('assembling-machine-1', 2.5, 2.5)] });
  assert.equal((await buildPlan(bare.h, { entities: plan })).ok, true);
  assert.deepEqual([bare.did('recipe').length, bare.did('place').length], [1, 0]);
});

test('the site query keeps to what the map shows and writes nothing', async () => {
  const w = world({ bag: { 'transport-belt': 1 } });
  await buildPlan(w.h, { entities: belts(1), dryRun: true });
  const lua = w.st.lua.find((c) => c.includes('belt_to_ground_type'))!;
  assert.match(lua, /if shown\(e\) and not skip/);
  assert.match(lua, /if charted\(t\.position\.x, t\.position\.y\) then o\.water/);
  assert.ok(!/create_entity|destroy|teleport|insert\(|set_recipe|storage/.test(lua));
});

test('poles too far apart: 6 over and 4 down joins, 7 over and 3 down is named; exactly the reach joins', () => {
  const w = (x: number, y: number, standing = false) => ({ position: P(x, y), wire: 7.5, standing });
  assert.deepEqual(poleGaps([w(0.5, 0.5), w(6.5, 4.5)]), []);
  assert.deepEqual(poleGaps([w(4.5, -45.5), w(11.5, -42.5)]), ['the poles at 11.5, -42.5 and 4.5, -45.5 are 7.62 tiles apart, the wire reaches 7.5: they will not join, put one between']);
  assert.deepEqual(poleGaps([w(0, 0), w(7.5, 0)]), []);
  assert.deepEqual(poleGaps([w(0, 0), w(7, 0), w(0, 7), w(7, 7)]), [], 'two rows');
  assert.match(poleGaps([w(11.5, -42.5), w(17.5, -39.5), w(4.5, -45.5, true)])[0], /7\.62 tiles apart \(one stands already\)/);
  assert.deepEqual(poleGaps([w(0, 0), w(20, 0), w(7, 0, true), w(13.5, 0, true)]), [], 'both join a standing line');
  assert.deepEqual(poleGaps([w(0, 0)]), [], 'a first pole');
});

test('a dry run and a build warn about poles that will not join; the plan is still built', async () => {
  const poles: PlanEntry[] = [{ name: 'small-electric-pole', x: 0.5, y: 0.5 }, { name: 'small-electric-pole', x: 7.5, y: 3.5 }];
  const raw = (h: any) => { const r = h.bridge.raw; return { nearby: async () => [], bridge: { raw: async (q: any) => { if (q.code.includes('find_entities_filtered') && !q.code.includes('belt_to_ground_type') && !q.code.includes('can_place_entity') && !q.code.includes('cm.layers.player')) return { ok: true, result: '[]' }; const a = await r(q); if (!q.code.includes('fluidbox_prototypes')) return a; const o = JSON.parse(a.result); for (const k of Object.keys(o)) if (/pole/.test(k)) o[k].wire = 7.5; return { ok: true, result: JSON.stringify(o) }; } } }; };
  for (const dryRun of [true, false]) {
    const w = world({ bag: { 'small-electric-pole': 2 }, over: raw });
    const r = await buildPlan(w.h, { entities: poles, dryRun });
    assert.ok(r.ok, JSON.stringify(r));
    assert.match(r.warnings?.[0] ?? '', /7\.62 tiles apart/);
    assert.equal(r.placed.length, dryRun ? 0 : 2);
  }
});

test('what a teammate built meanwhile from the same drawing counts as standing, however many in a row', async () => {
  const w = world({ bag: { 'transport-belt': 12 }, over: (_h, st) => ({ place: async (item: string, p: any) => {
    st.ents.push({ name: item, type: TYPES[item][0], x: p.x, y: p.y, dir: DIR_NUM.east }); // the teammate was faster
    return { ok: false, reason: `occupied by an existing ${item}` };
  } }) });
  const r = await buildPlan(w.h, { entities: belts(12), anchor: P(0, 0) });
  assert.deepEqual([r.ok, r.placed.length, r.failed.length], [true, 12, 0]);
});

test('a map that opens over the work is closed and the same entry built again', async () => {
  let open = true, closed = 0;
  const w = world({ bag: { 'transport-belt': 3 }, over: (h) => { const place = h.place; return {
    closeMap: async () => { closed++; open = false; return { ok: true }; },
    place: async (...a: any[]) => (open ? { ok: false, reason: 'not in game view' } : place(...a)),
  }; } });
  const r = await buildPlan(w.h, { entities: belts(3), anchor: P(0, 0) });
  assert.deepEqual([r.ok, r.placed.length, closed], [true, 3, 1]);
});

test('a recycler is a furnace that turns: 2 x 4 tiles have a front, a square furnace has none', () => {
  const entry = (name: string, w: number, l: number) => ({ index: 0, name, x: 0, y: 0, direction: 'east', turns: true, position: P(0, 0), box: { left_top: P(-w / 2, -l / 2), right_bottom: P(w / 2, l / 2) }, proto: { name, item: name, supportsDirection: true, tileWidth: w, tileHeight: l, fluidboxes: [] } }) as unknown as Item;
  const site = { type: 'furnace' } as unknown as Site, north = (name: string) => ({ name, direction: DIR_NUM.north });
  const recycler = entry('recycler', 2, 4), furnace = entry('stone-furnace', 2, 2);
  for (const i of [recycler, furnace]) settleFront(i, site);
  assert.deepEqual([recycler.turns, mismatch(recycler, north('recycler'))], [true, 'turn']);
  assert.deepEqual([furnace.turns, mismatch(furnace, north('stone-furnace'))], [false, null]);
});

/** Turrets in a row, a bag, and an insertInto that takes from it. */
const gunWorld = (mags: Record<string, number>) => {
  const w = world({ bag: { 'gun-turret': 4, ...mags }, over: (_h: any, st: any) => ({
    insertInto: async (e: any, item: string, count: number) => { st.log.push(['load', e.position.x, item, count]); const moved = Math.min(count, st.bag[item] ?? 0); st.bag[item] -= moved; return { ok: true, moved, requested: count }; },
  }) });
  return w;
};
const guns = [0, 1, 2, 3].map((k) => ({ name: 'gun-turret', x: k * 3 + 1, y: 4 }));
const gunActs = (w: ReturnType<typeof world>) => w.st.log.filter((l) => l[0] === 'load' || l[0] === 'place').map((l) => l[0]);

test('gun turrets: each is loaded right after it is put down, before the next, with the best magazines', async () => {
  const w = gunWorld({ 'firearm-magazine': 100, 'piercing-rounds-magazine': 100 });
  const r = await buildPlan(w.h, { entities: guns });
  assert.deepEqual(gunActs(w), ['place', 'load', 'place', 'load', 'place', 'load', 'place', 'load'], JSON.stringify(r));
  assert.deepEqual(w.did('load').map((l) => [l[2], l[3]]), Array(4).fill(['piercing-rounds-magazine', 20]));
  assert.deepEqual([r.ok, r.loaded!.map((t) => t.magazines), r.turrets], [true, [20, 20, 20, 20], undefined]);
});

test('gun turrets: with magazines for two of four only two are put down, and the answer says it', async () => {
  const w = gunWorld({ 'firearm-magazine': 23 });
  const r = await buildPlan(w.h, { entities: guns });
  assert.deepEqual([w.did('place').length, w.did('load').map((l) => l[3]), r.turrets, r.failed.length, r.ok],
    [2, [11, 12], 'placed and loaded 2 of 4: the bag held 23 magazines at the start, 10 a turret needed; get 20 more and call again', 2, false], JSON.stringify(r));
  assert.equal(r.failed[0]!.reason, 'not placed, no magazines for it: 2 of 4 turrets loaded, no magazines left to load with: 10 more of one kind needed for the next turret, 10 for each after');
});

test('gun turrets: with fewer than 10 magazines none is put down, with exactly 10 one is', async () => {
  const none = gunWorld({ 'firearm-magazine': 9 }), one = gunWorld({ 'firearm-magazine': 10 });
  const r = await buildPlan(none.h, { entities: guns });
  await buildPlan(one.h, { entities: guns });
  assert.deepEqual([none.did('place').length, one.did('place').length, one.did('load').length], [0, 1, 1]);
  assert.equal(r.turrets, 'placed and loaded 0 of 4: the bag held 9 magazines at the start, 10 a turret needed; get 40 more and call again');
});

test('gun turrets: after a load that fails no further turret is put down', async () => {
  const w = world({ bag: { 'gun-turret': 4, 'firearm-magazine': 80 }, over: () => ({ insertInto: async () => ({ ok: false, reason: 'out of reach', moved: 0 }) }) });
  const r = await buildPlan(w.h, { entities: guns });
  assert.equal(w.did('place').length, 1, JSON.stringify(r));
  assert.match(r.turrets!, /^placed and loaded 0 of 4: the turret at .* stands empty \(0 firearm-magazine went in: out of reach\)$/);
});

test('gun turrets: one that stands although its placing failed is loaded, one not seen is said', async () => {
  const bag = { 'gun-turret': 1, 'firearm-magazine': 20 };
  const load = async (_e: unknown, _i: string, count: number) => ({ ok: true, moved: count });
  const failing = (stands: boolean) => world({ bag, over: (_h: any, st: any) => ({ insertInto: load, place: async (name: string, p: any) => {
    if (stands) st.ents.push(ent(name, p.x, p.y));
    return { ok: false, reason: 'not placed (blocked or out of reach)' };
  } }) });
  const there = await buildPlan(failing(true).h, { entities: [guns[0]!] });
  assert.deepEqual([there.loaded?.map((t) => t.magazines), there.turrets], [[20], undefined], JSON.stringify(there));
  const not = await buildPlan(failing(false).h, { entities: [guns[0]!] });
  assert.deepEqual([not.loaded, not.turrets], [undefined, 'a gun-turret may stand empty at 1,4: look and load it'], JSON.stringify(not));
  const h = { self: async () => ({ inventory: [{ name: 'firearm-magazine', count: 20 }] }), clearCursor: async () => ({ ok: true }), insertInto: load } as any;
  const one = await placeLoaded(h, P(1, 4), async () => ({ ok: false, reason: 'no' }));
  assert.deepEqual(one, { ok: false, reason: 'no', not_loaded: 'a gun-turret may stand empty at 1,4: look and load it' });
});

test('place of one gun turret: not put down without magazines, else loaded at once', async () => {
  const acts: string[] = [];
  const hands = (n: number) => ({ self: async () => ({ inventory: [{ name: 'firearm-magazine', count: n }] }), clearCursor: async () => ({ ok: true }),
    insertInto: async (_e: unknown, _i: string, count: number) => { acts.push('load'); return { ok: true, moved: count }; } }) as any;
  const put = async () => { acts.push('place'); return { ok: true, entity: { position: P(1, 1) } }; };
  assert.deepEqual(await placeLoaded(hands(9), P(1, 1), put), { ok: false, reason: 'not placed: 9 firearm-magazine to load with (a turret takes 10 of one kind): 1 more of one kind needed (firearm-magazine)' });
  const r = await placeLoaded(hands(50), P(1, 1), put) as { loaded?: unknown };
  assert.deepEqual([acts, r.loaded], [['place', 'load'], { x: 1, y: 1, ammo: 'firearm-magazine', magazines: 20 }]);
});

const slotted = (inventory: number, slot: number, gun = true) => ({ inventory: [{ name: 'firearm-magazine', count: inventory }],
  ammo: [{ name: 'firearm-magazine', count: slot }], guns: gun ? [{ name: 'submachine-gun', count: 1 }] : [] });

test('magazines in the ammo slots load turrets, but 10 of a kind stay with a carried gun', () => {
  const count = (me: ReturnType<typeof slotted>) => magazines(spare(me));
  assert.deepEqual([count(slotted(0, 20)), count(slotted(0, 19)), count(slotted(5, 15)), count(slotted(0, 10)), count(slotted(0, 10, false)), count(slotted(12, 0))],
    [10, 9, 10, 0, 10, 12]);
  const two = spare({ inventory: [], guns: slotted(0, 0).guns, ammo: [{ name: 'firearm-magazine', count: 20 }, { name: 'piercing-rounds-magazine', count: 94 }] });
  assert.deepEqual([share(two, 1), magazines(two)], [{ item: 'piercing-rounds-magazine', count: 20 }, 94]);
});

test('place of one gun turret with magazines only in the ammo slots: loaded, or refused with what is missing', async () => {
  const hands = (slot: number) => ({ self: async () => slotted(0, slot), clearCursor: async () => ({ ok: true }),
    insertInto: async (_e: unknown, _i: string, count: number) => ({ ok: true, moved: count }) }) as any;
  const put = async () => ({ ok: true, entity: { position: P(1, 1) } });
  const r = await placeLoaded(hands(20), P(1, 1), put) as { loaded?: { magazines: number } };
  assert.equal(r.loaded?.magazines, 10);
  assert.deepEqual(await placeLoaded(hands(19), P(1, 1), put), { ok: false, reason: 'not placed: 9 firearm-magazine to load with (a turret takes 10 of one kind): 1 more of one kind needed (firearm-magazine)'
    + '; you carry 19 in your gun\'s ammo slots and 0 in the bag, and your own gun keeps 10 of a kind' });
});

test('gun turrets of a plan count the ammo slots, and say so when they are too few', async () => {
  const w = gunWorld({});
  const self = w.h.self;
  w.h.self = async () => ({ ...await self(), ammo: slotted(0, 25).ammo, guns: slotted(0, 25).guns }) as any;
  w.h.insertInto = async (_e: unknown, _i: string, count: number) => ({ ok: true, moved: count }) as any; // the real one moves them out of the slots
  const r = await buildPlan(w.h, { entities: guns });
  assert.equal(w.did('place').length, 1, JSON.stringify(r));
  assert.match(r.turrets!, /^placed and loaded 1 of 4: your bag and ammo slots held 15 magazines to spare at the start/);
});

test('gun turrets: 9 of 30 loaded and then out is said with what is left', () => {
  const loaded = Array.from({ length: 9 }, () => ({ x: 0, y: 0, ammo: 'piercing-rounds-magazine', magazines: 10 }));
  assert.equal(ranOut([{ name: 'piercing-rounds-magazine', count: 94 }], loaded, 30),
    '9 of 30 turrets loaded, 4 piercing-rounds-magazine left to load with: 6 more of one kind needed (piercing-rounds-magazine) for the next turret, 10 for each after');
});

test('gun turrets: with no gun carried no gun is named', () => {
  assert.equal(noLoad({ inventory: [], ammo: [{ name: 'firearm-magazine', count: 4 }], guns: [] }),
    '4 firearm-magazine to load with (a turret takes 10 of one kind): 6 more of one kind needed (firearm-magazine)');
});

test('gun turrets: magazines split over kinds are named by kind', () => {
  assert.equal(noLoad({ inventory: [{ name: 'firearm-magazine', count: 9 }, { name: 'piercing-rounds-magazine', count: 9 }] }),
    '9 piercing-rounds-magazine, 9 firearm-magazine to load with (a turret takes 10 of one kind): 1 more of one kind needed (piercing-rounds-magazine)');
});
