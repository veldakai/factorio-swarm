// build_layout and the settings of the rows: filter, slots, modules and requests are set after the entities of a group, in that order and
// before the next group; what is right costs no gesture, what cannot be set is named, and the next call goes on.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildLayout, lacks, LAYOUT_SECONDS, loadLayout, parseLayout, type LayoutHands, type LayoutOptions, type LayoutResult, type RowState } from '../../src/routines/build-layout.ts';
import type { PlanEntry, PlanResult } from '../../src/routines/build-plan.ts';
import { Cancelled, endingSoon } from '../../src/cancel.ts';

const key = (e: { name: string; x: number; y: number }) => `${e.name}@${e.x},${e.y}`;
const FILE = { surface: 'nauvis', groups: [
  { name: 'sorting', entities: [{ name: 'passive-provider-chest', x: 3.5, y: 0.5, slots: 2 }, { name: 'fast-inserter', x: 1.5, y: 0.5, direction: 'north', filter: 'ice' }, { name: 'fast-inserter', x: 0.5, y: 0.5, direction: 'north', filter: 'stone' }] },
  { name: 'makers', entities: [{ name: 'requester-chest', x: 9.5, y: 0.5, requests: { ice: 50, stone: 10 } }, { name: 'assembling-machine-2', x: 6.5, y: 0.5, recipe: 'pipe', modules: { 'speed-module': 2 } }] },
  { name: 'belt', entities: [{ name: 'transport-belt', x: 0.5, y: 2.5, direction: 'east' }] },
] };
const PLAN = parseLayout(FILE, 't');
const EVERY = ['filter stone', 'filter ice', 'slots 2', 'modules 2 speed-module', 'request 50 ice', 'request 10 stone'];

/** What stands, how it is set, and what the hands did, in one log. */
function world(o: { bag?: Record<string, number>; standing?: boolean; at?: { x: number; y: number }; walks?: boolean } = {}) {
  const stands = new Set<string>(o.standing ? PLAN.groups.flatMap((g) => g.entities.map(key)) : []), log: string[] = [], bag: Record<string, number> = { 'speed-module': 5, ...o.bag };
  const state = new Map<string, RowState>(PLAN.groups.flatMap((g) => g.entities.map((e): [string, RowState] => [key(e), {
    ...(e.name === 'requester-chest' ? { requests: [] } : {}), ...(e.name === 'assembling-machine-2' ? { modules: { empty: 2, items: [] } } : {}) }])));
  const me = { ...(o.at ?? { x: 0, y: 0 }) }, refuse = new Map<string, string>();
  const did = (what: string, change: () => void) => { log.push(what); const why = refuse.get(what); if (why) return { ok: false, reason: why }; change(); return { ok: true }; };
  const of = (e: { name: string; position: { x: number; y: number } }) => state.get(key({ name: e.name, ...e.position }))!;
  const h = {
    name: 'a1', freeSlots: async () => 5, closeMap: async () => { log.push('close'); return { ok: true }; }, looks: { map: async () => { log.push('map'); return { ok: true }; } },
    self: async () => ({ surface: 'nauvis', position: { ...me }, inventory: Object.entries(bag).map(([name, count]) => ({ name, count })) }),
    walkTo: async (p: { x: number; y: number }) => { log.push('walk'); if (o.walks === false) return { ok: false, reason: 'water all round' }; Object.assign(me, p); return { ok: true }; },
    insertInto: async (e: any, item: string, n: number) => did(`modules ${n} ${item}`, () => { of(e).modules = { empty: of(e).modules!.empty - n, items: [{ name: item, count: 2 - of(e).modules!.empty + n }] }; bag[item]! -= n; }),
  } as unknown as LayoutHands;
  const build = (async (_h: unknown, p: { entities: PlanEntry[]; dryRun?: boolean }) => {
    const res = { placed: [] as any[], already: [] as any[], failed: [], left: 0, missing: {} };
    p.entities.forEach((e, index) => {
      const s = { index, name: e.name, position: { x: e.x, y: e.y } };
      if (stands.has(key(e))) res.already.push(s);
      else if (p.dryRun) res.left++;
      else { stands.add(key(e)); res.placed.push(s); }
    });
    if (res.placed.length) log.push(`build ${res.placed.length}`);
    return { ok: true, ...res } as unknown as PlanResult;
  }) as LayoutOptions['build'];
  const opts: LayoutOptions = {
    name: 't', layout: PLAN, build, beltsAt: async () => [],
    robots: async () => ({ ports: [], networks: [], chests: [], omitted: { ports: 0, chests: 0 } }),
    rows: async (rows) => rows.map((e) => (stands.has(key(e)) ? structuredClone(state.get(key(e))) : undefined)),
    setFilter: async (e, item) => did(`filter ${item}`, () => { of(e).filter = { mode: 'whitelist', items: [item] }; }),
    limit: async (e, n) => did(`slots ${n}`, () => { of(e).limit = n; }),
    request: async (e, item, n) => did(`request ${n} ${item}`, () => { of(e).requests = [...of(e).requests!.filter((r) => r.name !== item), { name: item, count: n }]; }),
  };
  const acts = () => log.filter((l) => !['map', 'close', 'walk'].includes(l));
  return { log, acts, state, stands, refuse, me, bag, opts, run: (more: Partial<LayoutOptions> = {}) => buildLayout(h, { ...opts, ...more }) };
}
const said = (r: LayoutResult) => r.settings as { set?: number; open: number; not_set?: string[] };

test('each setting is set after the entities of its group and before the next group, filters first and requests last', async () => {
  const w = world();
  const r = await w.run();
  assert.deepEqual(w.acts(), ['build 3', ...EVERY.slice(0, 3), 'build 2', ...EVERY.slice(3), 'build 1'], JSON.stringify(r));
  assert.deepEqual([r.ok, r.open, r.reason, r.settings], [true, 'none', undefined, { set: 6, open: 0 }]);
});

test('what is right already costs no gesture: the second call only looks', async () => {
  const w = world();
  await w.run();
  w.log.length = 0;
  const r = await w.run();
  assert.deepEqual([w.log, r.settings, r.reason], [['map', 'close'], { open: 0 }, undefined]);
});

test('settings on entities that stand from before are set too, only the ones that differ', async () => {
  const w = world({ standing: true });
  w.state.get('passive-provider-chest@3.5,0.5')!.limit = 2;
  w.state.get('fast-inserter@0.5,0.5')!.filter = { mode: 'whitelist', items: ['stone'] };
  w.state.get('fast-inserter@1.5,0.5')!.filter = { mode: 'blacklist', items: ['ice'] };
  w.state.get('requester-chest@9.5,0.5')!.requests = [{ name: 'ice', count: 20 }, { name: 'stone', count: 10 }];
  w.state.get('assembling-machine-2@6.5,0.5')!.modules = { empty: 1, items: [{ name: 'speed-module', count: 1 }] };
  const r = await w.run();
  assert.deepEqual(w.acts(), ['filter ice', 'modules 1 speed-module', 'request 50 ice'], JSON.stringify(r));
});

test('lacks: full slots count as right, a missing tick for buffer chests does not', () => {
  const m = { entry: 0, kind: 'modules', item: 'speed-module', count: 2 } as const, q = { entry: 0, kind: 'requests', item: 'ice', count: 50 } as const;
  assert.equal(lacks(m, { modules: { empty: 0, items: [{ name: 'speed-module-2', count: 2 }] } }), 0);
  assert.equal(lacks(m, { modules: { empty: 1, items: [{ name: 'speed-module-2', count: 1 }] } }), 1);
  assert.equal(lacks(q, { requests: [{ name: 'ice', count: 50 }] }), 0);
  assert.equal(lacks(q, { requests: [{ name: 'ice', count: 50 }], no_tick: true }), 1);
  assert.equal(lacks({ entry: 0, kind: 'slots', count: 0 }, {}), 1);
  assert.equal(lacks({ entry: 0, kind: 'slots', count: 0 }, { limit: 0 }), 0);
});

test('not reachable: every open setting is named with the reason, the group counts as built, no belt follows, the next call tries again', async () => {
  const w = world({ at: { x: 100, y: 0 }, walks: false });
  const r = await w.run();
  assert.deepEqual([r.ok, r.open, said(r).open, w.log.filter((l) => l === 'walk').length], [false, '2-3', 6, 2], JSON.stringify(r));
  assert.match(said(r).not_set!.join('\n'), /^fast-inserter at 1\.5, 0\.5: filter ice \(not reached: water all round\)$/m);
  assert.match(said(r).not_set!.join('\n'), /^passive-provider-chest at 3\.5, 0\.5: limit 2 slots \(not reached\)$/m);
  assert.match(r.reason!, /^fast-inserter at 1\.5, 0\.5: filter ice \(not reached: water all round\)/);
  Object.assign(w.me, { x: 5, y: 0 });
  assert.deepEqual((await w.run()).settings, { set: 6, open: 0 });
});

test('no modules in the bag: named, no walk for them, all else is set', async () => {
  const w = world({ bag: { 'speed-module': 0 } });
  const r = await w.run();
  assert.deepEqual(r.settings, { set: 5, open: 1, not_set: ['assembling-machine-2 at 6.5, 0.5: 2 speed-module (none in your bag: bag_request)'] });
  assert.equal(r.open, 'none');
  w.bag['speed-module'] = 1; // fewer than asked: what there is goes in, the rest is named
  assert.deepEqual((await w.run()).settings, { open: 1, not_set: ['assembling-machine-2 at 6.5, 0.5: 1 speed-module (only 1 in your bag: bag_request)'] });
  w.bag['speed-module'] = 1;
  assert.deepEqual((await w.run()).settings, { set: 1, open: 0 });
});

test('a gesture that fails, and one that says ok but does not show, are both named as open', async () => {
  const w = world();
  w.refuse.set('filter ice', 'ice was not found in the selection window');
  const r = await w.run({ limit: async () => ({ ok: true }) });
  assert.deepEqual(said(r).not_set, ['passive-provider-chest at 3.5, 0.5: limit 2 slots (it does not show after it was set)', 'fast-inserter at 1.5, 0.5: filter ice (ice was not found in the selection window)']);
  assert.equal(r.open, '2-3');
});

test('stopped half way by a new order: it says so, builds nothing more, and the next call does only the rest', async () => {
  const w = world();
  const r = await endingSoon(() => w.log.includes('filter ice'), () => w.run());
  assert.deepEqual([w.acts(), r.ok, r.interrupted, r.open, said(r).set, said(r).open], [['build 3', 'filter stone', 'filter ice'], true, 'takeover', '2-3', 2, 4], JSON.stringify(r));
  w.log.length = 0;
  await w.run();
  assert.deepEqual(w.acts(), ['slots 2', 'build 2', ...EVERY.slice(3), 'build 1']);
});

test('an aborted signal ends it with its reason', async () => {
  const w = world(), stop = new AbortController();
  const r = await w.run({ signal: stop.signal, limit: async () => { stop.abort(new Cancelled('chat')); return { ok: false, reason: 'stopped: a chat line is waiting' }; } });
  assert.deepEqual([r.interrupted, r.open, said(r).open], ['chat', '2-3', 4], JSON.stringify(r));
  assert.ok(!w.acts().includes('build 2'));
});

test('the time limit ends it between two settings with a clear reason; nothing further is built', async () => {
  const w = world();
  let t = 0;
  const r = await w.run({ now: () => t, setFilter: async (e, item) => { t += (LAYOUT_SECONDS - 14) * 1000; return w.opts.setFilter!(e, item); } });
  assert.deepEqual([w.acts(), r.open, said(r).open], [['build 3', 'filter stone'], '2-3', 5], JSON.stringify(r));
  assert.match(r.reason!, /time for one call is used up: call again/);
});

test('dry_run sets nothing, says how many are open and counts the modules among the parts', async () => {
  const w = world({ bag: { 'speed-module': 1 } });
  const r = await w.run({ dryRun: true });
  assert.deepEqual([w.acts(), r.settings], [[], { open: 6 }]);
  assert.deepEqual(r.parts!.find((p) => p.item === 'speed-module'), { item: 'speed-module', count: 2, have: 1 });
});

test('a teammate\'s ground is left alone and named', async () => {
  const w = world({ standing: true });
  const r = await w.run({ claimed: async (l) => (l[0]!.name === 'requester-chest' ? { owner: 'a2' } : undefined) });
  assert.ok(!w.acts().some((a) => a.startsWith('request')));
  assert.match(said(r).not_set!.join(), /request 50 ice \(a teammate's ground: a2\)/);
});

test('settings that cannot be read are not touched, and the answer says why', async () => {
  const w = world();
  const r = await w.run({ rows: async () => { throw new Error('no key get_bar'); } });
  assert.deepEqual([w.acts(), r.settings], [['build 3'], { not_read: 'no key get_bar' }]);
  assert.deepEqual([r.ok, r.open, r.at_group?.group], [false, '2-3', 1]);
  assert.match(r.reason!, /^fast-inserter at 1\.5, 0\.5; fast-inserter at 0\.5, 0\.5: group 1 has filters that could not be read: no key get_bar/);
});

test('the read fails only after the filters were set: they are not known to be right, so nothing follows', async () => {
  const w = world();
  const r = await w.run({ rows: async (rows) => { if (w.log.includes('filter ice')) throw new Error('gone'); return w.opts.rows!(rows); } });
  assert.deepEqual([w.acts(), r.ok, r.open], [['build 3', ...EVERY.slice(0, 3)], false, '2-3'], JSON.stringify(r));
  assert.match(r.reason!, /^fast-inserter .* could not be read: gone/);
});

test('settings that cannot be read hold up no plan without filters, but the reason says it', async () => {
  const w = world(), layout = { ...PLAN, groups: PLAN.groups.slice(1) }, rows = async () => { throw new Error('no key get_bar'); };
  const r = await w.run({ layout, rows });
  assert.deepEqual([w.acts(), r.ok, r.open, r.reason], [['build 2', 'build 1'], true, 'none', 'the settings could not be read: no key get_bar'], JSON.stringify(r));
  assert.equal((await w.run({ layout, rows, dryRun: true })).reason, 'the settings could not be read: no key get_bar');
});

test('a filter that fails: no later group is built by hand, the reason starts with the inserter, and the call after goes on', async () => {
  const w = world();
  w.refuse.set('filter ice', 'the window did not open');
  const r = await w.run();
  assert.deepEqual([w.acts(), r.ok, r.open, r.at_group?.group], [['build 3', ...EVERY.slice(0, 3)], false, '2-3', 1], JSON.stringify(r));
  assert.match(r.reason!, /^fast-inserter at 1\.5, 0\.5: filter ice \(the window did not open\)\. .*group 2 was not begun/);
  w.refuse.clear();
  w.log.length = 0;
  assert.equal((await w.run()).open, 'none');
  assert.deepEqual(w.acts(), ['filter ice', 'build 2', ...EVERY.slice(3), 'build 1']);
});

test('the other settings hold up nothing: a request that fails is named and the belt is built', async () => {
  const w = world();
  for (const s of ['request 50 ice', 'slots 2']) w.refuse.set(s, 'no window');
  const r = await w.run();
  assert.deepEqual([r.ok, r.open, said(r).open], [true, 'none', 2], JSON.stringify(r));
  assert.match(r.reason!, /settings/);
});

test('from a later group: requests open on an earlier group that stands are set', async () => {
  const w = world();
  await w.run({ groups: 1 });
  for (const e of PLAN.groups[1]!.entities) w.stands.add(key(e)); // the robots finished it after the call
  w.log.length = 0;
  const r = await w.run({ from: '3' });
  assert.deepEqual([w.acts(), r.open, r.settings, r.reason], [[...EVERY.slice(3), 'build 1'], 'none', { set: 3, open: 0 }, undefined], JSON.stringify(r));
});

test('from a later group: an earlier group with filters that does not stand, was not seen or is claimed holds it up; settings of standing groups go on', async () => {
  const w = world();
  for (const e of PLAN.groups[1]!.entities) w.stands.add(key(e));
  const none = await w.run({ from: '3' });
  assert.deepEqual([w.acts(), none.ok, none.open], [EVERY.slice(3), false, '1, 3'], JSON.stringify(none));
  assert.match(none.reason!, /^fast-inserter at 1\.5, 0\.5; .*: group 1 does not stand yet\. .*call again with from "1"$/);
  const blind = world();
  const seen = await blind.run({ build: (async (h: never, p: { entities: PlanEntry[] }) => { if (p.entities.length === 3) throw new Error('no picture'); return blind.opts.build!(h, p as never); }) as LayoutOptions['build'] });
  assert.deepEqual([blind.acts(), seen.ok, seen.not_seen], [[], false, '1'], JSON.stringify(seen));
  assert.match(seen.reason!, /^fast-inserter .*: group 1 was not seen/);
  const theirs = world();
  for (const e of PLAN.groups[0]!.entities) theirs.stands.add(key(e));
  const r = await theirs.run({ from: 'makers', claimed: async (l) => (l.some((e) => e.x < 5 && e.y < 1) ? { owner: 'a2' } : undefined) });
  assert.deepEqual([theirs.acts(), r.ok], [[], false], JSON.stringify(r));
  assert.match(r.reason!, /^fast-inserter .*filter ice \(a teammate's ground: a2\)/);
});

test('the time limit is kept with the walk counted: a slow walk and a slow gesture still end in time', async () => {
  for (let used = LAYOUT_SECONDS - 60; used <= LAYOUT_SECONDS; used += 5) {
    const w = world({ standing: true, at: { x: 100, y: 0 } });
    let t = 0;
    const slow = <A extends unknown[], R>(f: (...a: A) => R) => (...a: A): R => { t += 45_000; return f(...a); }; // 30 s of walk, 15 s of gesture
    const r = await w.run({ now: () => t, rows: async (rows) => { t ||= used * 1000; return w.opts.rows!(rows); }, setFilter: slow(w.opts.setFilter!), limit: slow(w.opts.limit!) });
    assert.ok(t <= LAYOUT_SECONDS * 1000, `${used}: ${t}`);
    assert.equal(w.acts().length, used <= LAYOUT_SECONDS - 45 ? 1 : 0, `${used}`);
    assert.match(r.reason!, /time for one call is used up/);
  }
});

/** The robots reach everything. builds: what is drawn stands when the call looks at it. */
function robots(w: ReturnType<typeof world>, builds: () => boolean) {
  const watched: number[] = [];
  const more: Partial<LayoutOptions> = {
    robots: async () => ({ ports: [{ name: 'roboport', position: { x: 0, y: 0 }, construction: 1000, logistic: 25, network: 1, on: true }], chests: [], omitted: { ports: 0, chests: 0 },
      networks: [{ id: 1, construction: { free: 5, all: 5 }, logistic: { free: 0, all: 0 }, items: [] }] }) as never,
    draw: (async (_h: unknown, p: { entities: PlanEntry[]; watchSeconds: number }) => {
      w.log.push(`draw ${p.entities.length}`);
      watched.push(p.watchSeconds);
      if (builds()) for (const e of p.entities) w.stands.add(key(e));
      return { ok: true, placed: { x: p.entities.length }, built: builds() ? p.entities : [] };
    }) as LayoutOptions['draw'],
  };
  return { more, watched };
}

test('robots: a group with filters is waited for, and no later group is drawn before its filters are set', async () => {
  const w = world();
  let up = false;
  const r = robots(w, () => up);
  const first = await w.run(r.more);
  assert.deepEqual([w.acts(), first.drawn, r.watched[0]! > 0], [['draw 3'], '1', true], JSON.stringify(first));
  assert.match(first.reason!, /the robots build group 1, its filters come before the next groups: call again/);
  up = true;
  w.log.length = 0;
  const second = await w.run(r.more);
  assert.deepEqual(w.acts(), ['draw 3', ...EVERY.slice(0, 3)]);
  assert.match(second.reason!, /the filters of group 1 came first: call again/);
  w.log.length = 0;
  const third = await w.run(r.more);
  assert.deepEqual([w.acts(), third.open, third.settings], [['draw 3', ...EVERY.slice(3)], 'none', { set: 3, open: 0 }], JSON.stringify(third));
});

test('robots: a filter that fails, or cannot be read, and no later group is drawn, in this call and the next', async () => {
  const w = world(), r = robots(w, () => true);
  w.refuse.set('filter ice', 'the window did not open');
  for (const acts of [['draw 3', ...EVERY.slice(0, 3)], ['filter ice']]) {
    w.log.length = 0;
    const got = await w.run(r.more);
    assert.deepEqual([w.acts(), got.ok, got.open], [acts, false, '2-3'], JSON.stringify(got));
    assert.match(got.reason!, /^fast-inserter at 1\.5, 0\.5: filter ice \(the window did not open\)/);
  }
  const u = world(), blind = await u.run({ ...robots(u, () => true).more, rows: async () => { throw new Error('no key get_bar'); } });
  assert.deepEqual([u.acts(), blind.ok, blind.open], [['draw 3'], false, '2-3'], JSON.stringify(blind));
  assert.match(blind.reason!, /^fast-inserter .*could not be read: no key get_bar/);
});

test('robots: a claimed group with filters holds up the groups after it', async () => {
  const w = world(), r = await w.run({ ...robots(w, () => true).more, claimed: async (l) => (l.some((e) => e.x < 5 && e.y < 1) ? { owner: 'a2' } : undefined) });
  assert.deepEqual([w.acts(), r.ok], [[], false], JSON.stringify(r));
  assert.match(r.reason!, /^fast-inserter .*: group 1 is a teammate's ground: a2/);
});

test('a plan without settings is not read for any and its answer has no settings', async () => {
  const plain = parseLayout({ surface: 'nauvis', groups: FILE.groups.map((g) => ({ name: g.name, entities: g.entities.map(({ name, x, y }) => ({ name, x, y })) })) }, 'p');
  const w = world();
  const r = await w.run({ layout: plain, rows: async () => assert.fail('read') });
  assert.deepEqual([w.log, 'settings' in r, r.open], [['build 3', 'build 2', 'build 1'], false, 'none']);
});

test('the fields of the files: rows, and the lists of a whole file by place and by machine', () => {
  const scrap = loadLayout('fulgora-scrap')!, science = loadLayout('fulgora-science')!;
  const kinds = (l: typeof scrap) => l.groups.flatMap((g) => g.settings ?? []).reduce<Record<string, number>>((n, s) => ({ ...n, [s.kind]: (n[s.kind] ?? 0) + 1 }), {});
  assert.deepEqual(kinds(scrap), { filter: 12, requests: 1, slots: 1 });
  assert.equal(kinds(science).slots, 4);
  assert.deepEqual(kinds(loadLayout('foundry-iron-nauvis')!), { requests: 4 });
  assert.ok(kinds(science).requests! >= 13);
  assert.deepEqual(kinds(loadLayout('red-circuits-belt-nauvis')!), { modules: 35, slots: 3, requests: 9 });
  const listed = parseLayout({ surface: 'nauvis', chest_requests: [{ x: 1.5, y: 0.5, request: { ice: 200 } }], chest_limits: [{ x: 0.5, y: 0.5, slots: 2 }], modules: { 'assembling-machine-2': { 'productivity-module': 2 } },
    groups: [{ name: 'g', entities: [{ name: 'passive-provider-chest', x: 0.5, y: 0.5 }, { name: 'requester-chest', x: 1.5, y: 0.5 }, { name: 'assembling-machine-2', x: 5.5, y: 0.5 }] }] }, 't');
  assert.deepEqual(listed.groups[0]!.settings, [{ entry: 0, kind: 'slots', count: 2 }, { entry: 1, kind: 'requests', item: 'ice', count: 200 }, { entry: 2, kind: 'modules', item: 'productivity-module', count: 2 }]);
  assert.equal(parseLayout({ surface: 'nauvis', chest_requests: 'none: coal comes by belt', groups: [{ name: 'g', entities: [{ name: 'pipe', x: 1, y: 1 }] }] }, 't').groups[0]!.settings, undefined);
});

test('a faulty setting is refused with its place', () => {
  const of = (e: object, more: object = {}) => () => parseLayout({ surface: 'nauvis', ...more, groups: [{ name: 'g', entities: [{ x: 1, y: 1, ...e }] }] }, 't');
  assert.throws(of({ name: 'fast-inserter', filter: ['ice'] }), /group 1, entry 1: filter/);
  assert.throws(of({ name: 'pipe', filter: 'ice' }), /filter/);
  assert.throws(of({ name: 'pipe', slots: 2 }), /slots/);
  assert.throws(of({ name: 'steel-chest', slots: -1 }), /slots/);
  assert.throws(of({ name: 'steel-chest', requests: { ice: 1 } }), /requests/);
  assert.throws(of({ name: 'requester-chest', requests: { ice: 0 } }), /requests/);
  assert.throws(of({ name: 'lab', modules: { ice: 1 } }), /modules/);
  assert.throws(of({ name: 'pipe' }, { chest_limits: [{ x: 1, y: 1, slots: 2 }] }), /no chest is planned/);
});
