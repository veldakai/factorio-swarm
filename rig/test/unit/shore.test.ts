// Unit: the choice of pump spots to offer (nearest first, a standing tile each, no touching neighbours) and the standing tiles.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chooseSpots, clipBox, standCandidates, searchShore, SPOT_GAP, SHORE_SPOTS, SEARCH_RADII, SEARCH_GAP, REACH_CHECKS, REACH_LIMIT, SPOTS_OFFERED, UNREACHABLE_LISTED, type ShoreView, type SearchDeps } from '../../src/shore.ts';
import type { ShoreSpot } from '../../src/build.ts';

const spot = (x: number, y: number, direction: ShoreSpot['direction'] = 'south'): ShoreSpot => ({ position: { x, y }, direction });
const yes = () => true;

test('stand tiles lie inland, away from the water the pump faces, nearest first', () => {
  assert.deepEqual(standCandidates(spot(10.5, 20.5, 'south')), [{ x: 10.5, y: 18.5 }, { x: 10.5, y: 17.5 }, { x: 10.5, y: 16.5 }]);
  assert.deepEqual(standCandidates(spot(10.5, 20.5, 'east'))[0], { x: 8.5, y: 20.5 });
  assert.deepEqual(standCandidates(spot(10.5, 20.5, 'north'))[0], { x: 10.5, y: 22.5 });
});

test('spots come nearest first with their facing, stand tile and distance', () => {
  const r = chooseSpots([spot(40.5, 0.5), spot(5.5, 0.5, 'west'), spot(20.5, 0.5)], yes, { x: 0, y: 0 });
  assert.deepEqual(r.map((s) => s.position.x), [5.5, 20.5, 40.5]);
  assert.equal(r[0].direction, 'west');
  assert.deepEqual(r[0].stand, { x: 7.5, y: 0.5 });
  assert.equal(r[0].distance, 5.5);
});

test('a spot with no free standing tile is left out; the next free candidate is used', () => {
  const blocked = new Set(['10.5,18.5']);
  const r = chooseSpots([spot(10.5, 20.5), spot(30.5, 20.5)], (p) => !blocked.has(p.x + ',' + p.y) && p.x !== 30.5, { x: 10, y: 20 });
  assert.equal(r.length, 1);
  assert.deepEqual(r[0].stand, { x: 10.5, y: 17.5 });
});

test('neighbours closer than SPOT_GAP are one choice; exactly SPOT_GAP apart are two', () => {
  const r = chooseSpots([spot(0.5, 0.5), spot(0.5 + SPOT_GAP - 1, 0.5), spot(0.5 + SPOT_GAP, 0.5)], yes, { x: 0, y: 0 });
  assert.deepEqual(r.map((s) => s.position.x), [0.5, 0.5 + SPOT_GAP]);
});

test('at most SHORE_SPOTS (or the limit) come back; nothing in, nothing out', () => {
  const many = Array.from({ length: 30 }, (_, i) => spot(0.5 + i * SPOT_GAP, 0.5));
  assert.equal(chooseSpots(many, yes, { x: 0, y: 0 }).length, SHORE_SPOTS);
  assert.equal(chooseSpots(many, yes, { x: 0, y: 0 }, 2).length, 2);
  assert.deepEqual(chooseSpots([], yes, { x: 0, y: 0 }), []);
});

test('clipBox: the read box never reaches beyond what the gesture showed', () => {
  const B = (a: number, b: number, c: number, d: number) => ({ left_top: { x: a, y: b }, right_bottom: { x: c, y: d } });
  assert.deepEqual(clipBox(B(-40, -40, 40, 40), B(-30, -20, 50, 20)), B(-30, -20, 40, 20)); // 80 box, smaller view
  assert.deepEqual(clipBox(B(0, 0, 10, 10), B(-5, -5, 20, 20)), B(0, 0, 10, 10)); // inside: unchanged
  assert.equal(clipBox(B(0, 0, 10, 10), B(10, 0, 20, 10)), null); // only touches: nothing shown
  assert.equal(clipBox(B(0, 0, 10, 10), B(50, 50, 60, 60)), null);
});

// ---------- the search ----------

const view = (spots: [number, number][], water = 100): ShoreView => ({
  area: { left_top: { x: 0, y: 0 }, right_bottom: { x: 1, y: 1 } }, water,
  spots: spots.map(([x, y]) => ({ position: { x, y }, direction: 'south' as const, stand: { x, y: y - 2 }, distance: Math.hypot(x, y) })),
});
/** A search over a script: `steps[i]` is what the map shows at the i-th zoom step; `ways` says the walk (tiles, or null) to a stand tile by its x. */
function rig(steps: ShoreView[], ways: (x: number) => number | null, over: Partial<SearchDeps> = {}) {
  const looked: { radius: number; avoid: { x: number; y: number }[] }[] = [], reached: number[] = [];
  const deps: SearchDeps = {
    from: { x: 0, y: 0 }, centre: { x: 0, y: 0 },
    look: async (radius, avoid) => { looked.push({ radius, avoid: [...avoid] }); return { ok: true, view: steps[Math.min(looked.length - 1, steps.length - 1)] }; },
    reach: async (s) => { reached.push(s.x); return ways(s.x); },
    edge: async () => ({ direction: 'east', tiles: 64 }),
    ...over,
  };
  return { deps, looked, reached };
}

test('search: steps go outward in SEARCH_RADII order and stop at the first with a spot a player can walk to', async () => {
  const r = rig([view([]), view([[60.5, 0.5]]), view([[60.5, 0.5], [90.5, 0.5]])], () => 80);
  const out = await searchShore(r.deps);
  assert.ok(out.ok);
  assert.deepEqual(r.looked.map((l) => l.radius), SEARCH_RADII.slice(0, 2));
  assert.equal(out.search.steps, 2);
  assert.equal(out.search.radius, SEARCH_RADII[1]);
  assert.deepEqual(out.search.spots.map((s) => [s.position.x, s.walk]), [[60.5, 80]]);
  assert.equal(out.search.advice, undefined);
});

test('search: at most SEARCH_RADII.length steps, REACH_CHECKS tests of the way, SPOTS_OFFERED reachable spots', async () => {
  const many = view(Array.from({ length: 20 }, (_, i) => [10.5 + i * SEARCH_GAP, 0.5] as [number, number]));
  const r = rig([many], () => 30);
  const out = await searchShore(r.deps);
  assert.ok(out.ok);
  assert.equal(r.reached.length, REACH_CHECKS);
  assert.equal(out.search.spots.length, SPOTS_OFFERED);
  assert.deepEqual(out.search.spots.map((s) => s.position.x), [10.5, 10.5 + SEARCH_GAP, 10.5 + 2 * SEARCH_GAP]);
  const dry = rig([view([], 0)], () => 1);
  await searchShore(dry.deps);
  assert.equal(dry.looked.length, SEARCH_RADII.length);
});

test('search: a shore with no way on foot is listed last, marked, and its water is skipped in the next step', async () => {
  // the nearest pond (x 8) is fenced off; the lake at x 70 is not
  const r = rig([view([[8.5, 0.5], [20.5, 0.5]]), view([[70.5, 0.5]])], (x) => (x < 30 ? null : 90));
  const out = await searchShore(r.deps);
  assert.ok(out.ok);
  assert.deepEqual(out.search.spots.map((s) => [s.position.x, s.walk]), [[70.5, 90], [8.5, null], [20.5, null]].slice(0, 1 + UNREACHABLE_LISTED));
  assert.deepEqual(r.looked[1].avoid.map((a) => a.x), [8.5, 20.5], 'the fenced shores are not read again');
  assert.equal(out.search.steps, 2);
});

test('search: only unreachable shores found says so in one line and lists them', async () => {
  const r = rig([view([[8.5, 0.5]])], () => null);
  const out = await searchShore(r.deps);
  assert.ok(out.ok);
  assert.equal(out.search.spots.length, 1);
  assert.equal(out.search.spots[0].walk, null);
  assert.match(out.search.advice!, /no shore there can be walked to/);
  assert.ok(!out.search.advice!.includes('\n'));
});

test('search: no water charted gives one line with the way to the nearest uncharted land', async () => {
  const r = rig([view([], 0)], () => 1);
  const out = await searchShore(r.deps);
  assert.ok(out.ok && out.search.spots.length === 0);
  assert.match(out.search.advice!, /^no water charted within 150 tiles of 0,0: walk east \(uncharted land begins about 64 tiles away\)/);
  assert.ok(/ask a teammate/.test(out.search.advice!) && !out.search.advice!.includes('\n'));
  const noEdge = await searchShore(rig([view([], 0)], () => 1, { edge: async () => null }).deps);
  assert.ok(noEdge.ok && /walk toward uncharted land/.test(noEdge.search.advice!));
});

test('search: a spot exactly REACH_LIMIT away (either axis) is tested, one tile further is not', async () => {
  const at = (d: number) => ({ ...view([[0.5, 0.5]]), spots: [{ position: { x: 0, y: 0 }, direction: 'south' as const, stand: { x: d, y: 0 }, distance: d }] });
  const edge = rig([at(REACH_LIMIT)], () => 5);
  await searchShore(edge.deps);
  assert.equal(edge.reached.length, 1);
  const past = rig([at(REACH_LIMIT + 1)], () => 5);
  const out = await searchShore(past.deps);
  assert.equal(past.reached.length, 0);
  assert.ok(out.ok && !out.search.spots.length && /within 160 tiles of you/.test(out.search.advice!), JSON.stringify(out));
});

test('search: no new step starts after the time bound (exactly at the bound it still does)', async () => {
  let t = 0;
  const steps = [view([]), view([]), view([])];
  const slow = rig(steps, () => 1, { now: () => t, maxMs: 1000 });
  const base = slow.deps.look;
  slow.deps.look = async (r, a) => { const v = await base(r, a); t += 500; return v; };
  await searchShore(slow.deps);
  assert.equal(slow.looked.length, 3, 'elapsed 0, 500, 1000: the third step starts at exactly the bound');
  let u = 0;
  const slower = rig(steps, () => 1, { now: () => u, maxMs: 1000 });
  const base2 = slower.deps.look;
  slower.deps.look = async (r, a) => { const v = await base2(r, a); u += 501; return v; };
  await searchShore(slower.deps);
  assert.equal(slower.looked.length, 2);
});

test('search: a failed first step fails the search; a wider square that does not fit ends it with what was found', async () => {
  const bad = rig([], () => 1, { look: async () => ({ ok: false, reason: 'map would not open' }) });
  const f = await searchShore(bad.deps);
  assert.ok(!f.ok && f.reason === 'map would not open');
  let n = 0;
  const wide = rig([], () => null, { look: async () => (++n === 1 ? { ok: true as const, view: view([[8.5, 0.5]]) } : { ok: false as const, reason: 'area does not fit the map window' }) });
  const w = await searchShore(wide.deps);
  assert.ok(w.ok && w.search.steps === 2 && w.search.spots.length === 1);
});
