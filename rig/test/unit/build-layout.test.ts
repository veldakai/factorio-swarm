// build_layout: the real plan file loads, standing entries are skipped, a failure stops the call, the next call goes on.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildLayout, layoutLine, loadLayout, parseLayout, ranges, type LayoutOptions } from '../../src/routines/build-layout.ts';
import type { PlanEntry, PlanHands, PlanResult } from '../../src/routines/build-plan.ts';
import { endingSoon, endWanted } from '../../src/cancel.ts';

const NAME = 'liquefaction-nauvis';
const layout = loadLayout(NAME)!;
const key = (e: PlanEntry) => `${e.name}@${e.x},${e.y}`;

/** A stand-in for build_plan and the body: what stands is a set; an entry named in refuse is not built. */
function world(o: { bag?: Record<string, number>; standing?: PlanEntry[]; belts?: { x: number; y: number }[] } = {}) {
  const stands = new Set((o.standing ?? []).map(key));
  const bag = { ...o.bag };
  const refuse = new Set<string>();
  const log: string[] = [];
  let belts = (o.belts ?? []).map((p) => ({ name: 'transport-belt', position: p, direction: 8 }));
  const h = {
    name: 'a1', self: async () => ({ surface: 'nauvis', inventory: Object.entries(bag).map(([name, count]) => ({ name, count })) }),
    closeMap: async () => ({ ok: true }), mine: async (t: any) => { log.push(`mine ${t.position.x},${t.position.y}`); belts = belts.filter((b) => b.position !== t.position); return { ok: true }; },
  } as unknown as PlanHands;
  const build = (async (_h: unknown, p: { entities: PlanEntry[]; dryRun?: boolean }) => {
    const res = { placed: [] as any[], already: [] as any[], rotated: [], failed: [] as any[], left: 0, missing: {}, clear: {}, started: !p.dryRun, seconds: 0 };
    p.entities.forEach((e, index) => {
      const s = { index, name: e.name, position: { x: e.x, y: e.y }, direction: null };
      if (stands.has(key(e))) res.already.push(s);
      else if (p.dryRun) res.left++;
      else if (refuse.has(key(e))) res.failed.push({ ...s, reason: 'water in the way' });
      else { stands.add(key(e)); res.placed.push(s); log.push(`build ${key(e)}`); }
    });
    return (res.failed.length ? { ok: false, reason: 'some not built', ...res } : { ok: true, ...res }) as unknown as PlanResult;
  }) as LayoutOptions['build'];
  const run = (more: Partial<LayoutOptions> = {}) => buildLayout(h, { name: NAME, build, beltsAt: async () => belts, ...more });
  return { run, stands, refuse, log, build };
}
const entries = (...k: number[]) => k.flatMap((i) => layout.groups[i]!.entities);

test('the real plan loads: every entry, underground ends as build_plan reads them', () => {
  assert.equal(layout.groups.length, 29);
  assert.equal(layout.groups.flatMap((g) => g.entities).length, 344);
  assert.ok(layout.groups.flatMap((g) => g.entities).filter((e) => /underground-belt/.test(e.name)).every((e) => e.underground));
  assert.match(layoutLine(layout), /liquefaction-nauvis: on nauvis, runs coal-liquefaction.*344 entities in 29 groups/);
});

test('a faulty plan is refused with the place of the fault', () => {
  const of = (e: object) => () => parseLayout({ surface: 'nauvis', groups: [{ name: 'g', entities: [e] }] }, 't');
  assert.throws(of({ name: 'pipe', x: 0.3, y: 1 }), /group 1, entry 1: x and y/);
  assert.throws(of({ name: 'pipe', x: 1, y: 1, direction: 'up' }), /direction/);
  assert.throws(of({ name: 'pipe', x: 1, y: 1, recipe: 3 }), /recipe/);
  assert.throws(of({ name: 'underground-belt', x: 1, y: 1, direction: 'east' }), /type input or output/);
});

test('standing entries and groups are skipped; groups limits the call', async () => {
  const w = world({ standing: [...entries(0), layout.groups[1]!.entities[0]!] });
  const r = await w.run({ groups: 2 });
  assert.deepEqual([r.ok, r.standing, r.open, r.next!.group], [true, '1-3', '4-29', 4], JSON.stringify(r));
  assert.ok(!w.log.includes(`build ${key(layout.groups[1]!.entities[0]!)}`));
  assert.equal(w.log.length, layout.groups[1]!.entities.length - 1 + layout.groups[2]!.entities.length);
});

test('it stops at the first group with a failure and the same call goes on after it', async () => {
  const w = world();
  const bad = layout.groups[1]!.entities[2]!;
  w.refuse.add(key(bad));
  const r = await w.run({ groups: 4 });
  assert.deepEqual([r.ok, r.at_group!.group, r.failed!.map((f) => [f.index, f.reason]), r.standing, r.open], [false, 2, [[2, 'water in the way']], '1', '2-29'], JSON.stringify(r));
  assert.ok(!w.log.includes(`build ${key(layout.groups[2]!.entities[0]!)}`));
  w.refuse.clear();
  w.log.length = 0;
  const again = await w.run({ groups: 1 });
  assert.deepEqual([again.ok, again.standing, w.log], [true, '1-2', [`build ${key(bad)}`]], JSON.stringify(again));
});

test('dry_run builds nothing and lists what the bag is short of for all open groups', async () => {
  const w = world({ standing: entries(0), bag: { pipe: 1000, boiler: 0, 'oil-refinery': 1 } });
  const r = await w.run({ dryRun: true });
  assert.deepEqual([r.standing, r.open, w.log.length], ['1', '2-29', 0]);
  const parts = Object.fromEntries(r.parts!.map((p) => [p.item, [p.count, p.have]]));
  assert.equal(parts.pipe, undefined);
  assert.equal(parts.substation, undefined);
  assert.deepEqual(parts['oil-refinery'], [2, 1]);
});

test('from takes a number or a name; a wrong one is refused', async () => {
  const w = world();
  await w.run({ from: 'boiler', groups: 1 });
  assert.equal(w.log.length, layout.groups.find((g) => g.name === 'boiler')!.entities.length);
  assert.equal((await w.run({ from: '30' })).ok, false);
});

test('an unknown name answers the layouts there are', async () => {
  const r = await world().run({ name: '../secrets' });
  assert.equal(r.ok, false);
  assert.match(r.layouts!.join(), /liquefaction-nauvis: .*coal-liquefaction/);
});

const split = layout.groups.findIndex((g) => g.entities.some((e) => e.name === 'fast-splitter'));
const before = layout.groups.slice(0, split).flatMap((g) => g.entities);

test('a splitter in a standing belt: the belt is taken up, then the splitter set first', async () => {
  const w = world({ standing: before, bag: { 'fast-splitter': 1 }, belts: [{ x: -150.5, y: 66.5 }] });
  const r = await w.run({ groups: 1 });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(w.log.slice(0, 2), ['mine -150.5,66.5', 'build fast-splitter@-150,66.5']);
  assert.ok(w.stands.has(key(layout.groups[split]!.entities.at(-1)!)));
});

test('with no splitter in the bag the belt is not touched; a splitter that is refused gets the belt laid again', async () => {
  const none = world({ standing: before, belts: [{ x: -150.5, y: 66.5 }] });
  const r = await none.run({ groups: 1 });
  assert.deepEqual([r.ok, none.log], [false, []]);
  const w = world({ standing: before, bag: { 'fast-splitter': 1 }, belts: [{ x: -150.5, y: 66.5 }] });
  w.refuse.add('fast-splitter@-150,66.5');
  const q = await w.run({ groups: 1 });
  assert.match(q.reason!, /water in the way; the belt was laid again/);
  assert.deepEqual(w.log, ['mine -150.5,66.5', 'build transport-belt@-150.5,66.5']);
});

/** A roboport's square over the whole plan (or up to east of it), with robots and the stock given. */
const view = (items: Record<string, number> = {}, east = 1000) => ({
  ports: [{ name: 'roboport', position: { x: -188, y: 80 }, construction: 0, logistic: 25, network: 1, on: true }].map((p) => ({ ...p, construction: east })),
  chests: [], omitted: { ports: 0, chests: 0 },
  networks: [{ id: 1, construction: { free: 5, all: 5 }, logistic: { free: 0, all: 0 }, items: Object.entries(items).map(([name, count]) => ({ name, count })) }],
});
/** A stand-in for robot_build: what it is given is drawn; with builds it stands at once. */
function robots(w: ReturnType<typeof world>, builds: boolean) {
  const calls: PlanEntry[][] = [];
  const draw = (async (_h: unknown, p: { entities: PlanEntry[] }) => {
    calls.push(p.entities);
    w.log.push(`draw ${p.entities.length}`);
    if (builds) for (const e of p.entities) w.stands.add(key(e));
    return { ok: true, placed: { x: p.entities.length }, built: builds ? p.entities : [] };
  }) as LayoutOptions['draw'];
  return { calls, draw };
}

test('robot groups: power and undergrounds by hand before the first ghost, the rest drawn in few calls', async () => {
  const w = world();
  const r = robots(w, true);
  const out = await w.run({ robots: async () => view(), draw: r.draw });
  assert.deepEqual([out.ok, out.standing, out.open], [true, '1-29', 'none'], JSON.stringify(out));
  assert.equal(w.log[0], `build ${key(layout.groups[0]!.entities[0]!)}`);
  const first = w.log.findIndex((l) => l.startsWith('draw'));
  assert.ok(first > 0 && w.log.slice(first).every((l) => l.startsWith('draw')));
  assert.ok(r.calls.every((c) => c.length <= 60 && c.every((e) => !/underground|pipe-to-ground|splitter|boiler|roboport/.test(e.name))));
  assert.ok(r.calls.length < 14, `${r.calls.length} calls`);
  assert.ok(r.calls.flat().some((e) => e.recipe === 'coal-liquefaction'));
});

test('ghosts that do not stand yet: the groups are said as drawn and stay open', async () => {
  const w = world();
  const out = await w.run({ robots: async () => view(), draw: robots(w, false).draw });
  assert.equal(out.ok, true);
  assert.match(out.drawn!, /^2/);
  assert.match(out.reason!, /call again/);
});

test('dry_run: two lists, the network for what the robots draw, the bag for the rest', async () => {
  const w = world({ standing: entries(0), bag: {} });
  const out = await w.run({ dryRun: true, robots: async () => view({ 'oil-refinery': 2 }) });
  const names = (l?: { item: string }[]) => (l ?? []).map((p) => p.item);
  assert.ok(names(out.network).includes('pipe') && !names(out.network).includes('oil-refinery'), JSON.stringify(out));
  assert.ok(names(out.parts).includes('pipe-to-ground') && !names(out.parts).includes('pipe'));
});

test('a splitter that is cut by a new order still gets the belt laid again', async () => {
  const w = world({ standing: before, bag: { 'fast-splitter': 1 }, belts: [{ x: -150.5, y: 66.5 }] });
  let asked = false;
  const wanted: boolean[] = [];
  const out = await endingSoon(() => asked, () => w.run({ groups: 1, build: (async (h: unknown, p: any) => {
    wanted.push(endWanted());
    if (!p.dryRun && p.entities[0].name === 'fast-splitter') { asked = true; return { ok: true, interrupted: 'takeover', placed: [], already: [], failed: [], left: 1, missing: {} }; }
    return w.build!(h as any, p);
  }) as LayoutOptions['build'] }));
  assert.match(out.reason!, /the belt was laid again/);
  assert.deepEqual(w.log.at(-1), 'build transport-belt@-150.5,66.5');
  assert.equal(wanted.at(-1), false);
});

test('a failed look is tried once more, then the group is said as not seen and left alone', async () => {
  const w = world();
  let fails = 0;
  const bad = layout.groups[1]!.entities;
  const out = await w.run({ groups: 2, build: (async (h: unknown, p: any) => {
    if (p.dryRun && p.entities === bad) { fails++; return { ok: false, reason: 'the map did not open', already: [] }; }
    return w.build!(h as any, p);
  }) as LayoutOptions['build'] });
  assert.deepEqual([fails, out.ok, out.not_seen, out.standing], [2, true, '2', '1, 3'], JSON.stringify(out));
});

test('the priming groups are left out when both refineries work, and built when they do not', async () => {
  const prime = layout.groups.flatMap((g, k) => (/priming pipe/.test(g.name) ? [k] : []));
  const rest = layout.groups.flatMap((g, k) => (prime.includes(k) ? [] : g.entities));
  const w = world({ standing: rest });
  const out = await w.run({ working: async () => true });
  assert.deepEqual([out.left_out, out.open, w.log.length], ['23-24', 'none', 0]);
  const off = await world({ standing: rest }).run({ working: async () => false });
  assert.equal(off.standing, '1-29');
});

test('ranges', () => assert.equal(ranges([1, 2, 3, 5, 7, 8]), '1-3, 5, 7-8'));
