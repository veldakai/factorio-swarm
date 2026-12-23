// Work at a turret block is done from the side away from the attacks, and magazines for the own gun are kept.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Memory } from '../../../rig/src/memory.ts';
import { fromSafeSide, noteAttackSide, OWN_MAGAZINES } from '../../src/safe-side.ts';
import type { Hands, Tool } from '../../src/tools.ts';

type P = { x: number; y: number };
const BLOCK = [{ x: 0, y: 0 }, { x: 2, y: 0 }, { x: 4, y: 0 }];

/** The magazines each turret was asked for, over all calls. */
const given = (ran: Record<string, unknown>[]) => ran.flatMap((i) => Array<number>(1 + ((i.also as string[] | undefined)?.length ?? 0)).fill(i.count as number));

/** A body at `at`, a row of turrets along y = 0, attacks seen from the north unless `foes` says otherwise. */
function world(o: { at?: P; turrets?: P[]; foes?: P[]; alarms?: P[]; nests?: P[]; base?: P[]; bag?: number; gun?: number; walk?: (to: P) => boolean; close?: () => number } = {}) {
  const memory = new Memory();
  let me = o.at ?? { x: 0, y: -4 };
  const walks: P[] = [], ran: Record<string, unknown>[] = [];
  noteAttackSide(memory, { tick: 100, enemies: (o.foes ?? [{ x: 0, y: -30 }]).map((p) => ({ name: 'small-biter', kind: 'unit', count: 1, nearest: p, distance: 30 })), alerts: (o.alarms ?? []).map((p) => ({ ...p, type: 'entity_destroyed' as const, name: 'wall', tick: 100 })) });
  if (o.nests) memory.remember('threats', 'me', { nests: o.nests }, { tick: 100, wall: 0 });
  const hands = {
    self: async () => ({ position: me }),
    nearby: async (_r: number, q: { names?: string[]; types?: string[] }) => (q.names ? (o.turrets ?? BLOCK).map((position) => ({ name: 'gun-turret', position }))
      : q.types?.[0] === 'entity-ghost' ? [] : (o.base ?? []).map((position) => ({ name: 'assembling-machine-1', position }))),
    walkTo: async (to: P) => { walks.push(to); if (o.walk && !o.walk(to)) return { ok: false, reason: 'no path' }; me = to; return { ok: true, position: to }; },
    looks: {
      // the bridge answers the one sense asked here: how many enemies the minimap shows close by
      p: { name: 'tester', bridge: { raw: async () => ({ ok: true, result: JSON.stringify({ close: o.close?.() ?? 0 }) }) } },
      memory,
      inventory: async () => ({ ok: true, value: [{ name: 'firearm-magazine', count: o.bag ?? 100 }] }),
      weapons: async () => ({ guns: [], ammo: o.gun ? [{ name: 'firearm-magazine', count: o.gun }] : [] }),
    },
  } as unknown as Hands;
  const tool = (name: string) => fromSafeSide({ name, async run(_h: Hands, i: Record<string, unknown>) { ran.push(i); return { ok: true }; } } as unknown as Tool);
  const insert = (i: Record<string, unknown> = {}) => tool('insert_into').run(hands, { name: 'gun-turret', x: 0, y: 0, item: 'firearm-magazine', count: 10, also: ['2,0'], ...i }, undefined as never);
  return { walks, ran, tool, hands, insert };
}

test('standing before the first row, it walks behind it, within reach, away from where the enemies were', async () => {
  const w = world();
  const r = await w.insert() as Record<string, unknown>;
  assert.equal(w.walks.length, 1);
  assert.ok(w.walks[0]!.y >= 3 && Math.hypot(w.walks[0]!.x, w.walks[0]!.y) <= 8.5, JSON.stringify(w.walks));
  assert.match(String(r.stood), /behind/);
  await w.insert();
  assert.equal(w.walks.length, 1, 'behind already: the next call takes no step');
});

test('the side comes from the alarms, else the nest on the map, else the base', async () => {
  for (const { 0: name, 1: o } of [['alarm', { foes: [], alarms: [{ x: -40, y: 0 }] }], ['nest', { foes: [], nests: [{ x: -90, y: 0 }] }], ['base', { foes: [], base: [{ x: 30, y: 0 }] }]] as { 0: string; 1: Parameters<typeof world>[0] }[]) {
    const w = world({ ...o, at: { x: -5, y: 0 } });
    await w.insert();
    assert.ok(w.walks[0]!.x > 2, `${name}: ${JSON.stringify(w.walks)}`);
  }
});

test('two turrets are no block; no way behind leaves the tool as before', async () => {
  const two = world({ turrets: BLOCK.slice(0, 2), bag: 1 });
  await two.insert();
  assert.equal(two.walks.length, 0);
  assert.equal(two.ran.length, 1);
  const shut = world({ walk: () => false });
  const r = await shut.insert() as Record<string, unknown>;
  assert.equal(r.ok, true);
  assert.equal(shut.ran.length, 1);
  assert.equal(shut.walks.length, 1);
});

test('placing the third turret, ghosts and repair at a block are done from behind too; a dry run is not', async () => {
  for (const [name, input] of [['place', { item: 'gun-turret', x: 4, y: 0 }], ['build_ghosts', { x: 0, y: 0 }], ['repair_area', { x: 0, y: 0 }]] as const) {
    const w = world(name === 'place' ? { turrets: BLOCK.slice(0, 2) } : {});
    await w.tool(name).run(w.hands, input, undefined as never);
    assert.equal(w.walks.length, 1, name);
    assert.ok(w.walks[0]!.y > 0, name);
  }
  const dry = world();
  await dry.tool('build_ghosts').run(dry.hands, { x: 0, y: 0, dry_run: true }, undefined as never);
  assert.equal(dry.walks.length, 0);
});

test(`with ${OWN_MAGAZINES} magazines or fewer in gun and bag none goes into a block, and it says so without walking`, async () => {
  const w = world({ bag: 15, gun: 5 });
  const r = await w.insert() as { ok: boolean; reason: string };
  assert.equal(r.ok, false);
  assert.match(r.reason, /you have 20 magazines .* keep 20/);
  assert.equal(w.ran.length + w.walks.length, 0);
});

test('only what is over 20 goes in, shared over the turrets of the call', async () => {
  const w = world({ bag: 25, gun: 5 });
  const r = await w.insert({ also: ['2,0', '4,0'] }) as unknown as { note: string };
  assert.deepEqual(given(w.ran), [4, 3, 3]);
  assert.match(r.note, /at most 10 given/);
  const one = world({ bag: 21 });
  await one.insert();
  assert.deepEqual([one.ran[0]!.count, one.ran[0]!.also], [1, []]);
  const rich = world({ bag: 40 });
  await rich.insert();
  assert.equal(rich.ran[0]!.count, 10);
});

/** A block of the running game: three columns of gun turrets, y 96 to 120. */
const LIVE: P[] = [-251, -248, -244].flatMap((x) => [96, 104, 112, 120].map((y) => ({ x, y }))).slice(0, 11);
const WEST = [{ x: -285, y: 108 }], EAST = [{ x: -210, y: 108 }];
/** A call for every turret of the block, from the east, attacks from the west. Each tool call notes where the body stood. */
function live(o: { bag?: number; walk?: (to: P) => boolean; count?: number; close?: () => number } = {}) {
  const w = world({ turrets: LIVE, foes: WEST, at: { x: -232, y: 108 }, bag: o.bag, walk: o.walk, close: o.close });
  const stood: { me: P; spots: P[] }[] = [];
  const tool = fromSafeSide({ name: 'insert_into', async run(h: Hands, i: Record<string, unknown>) {
    w.ran.push(i);
    const spots = [{ x: i.x as number, y: i.y as number }, ...(i.also as string[]).map((s) => ({ x: Number(s.split(',')[0]), y: Number(s.split(',')[1]) }))];
    stood.push({ me: (await h.self()).position, spots });
    return { ok: true, moved: spots.length * (i.count as number), turrets: spots.map((p) => ({ ...p, moved: i.count })) };
  } } as unknown as Tool);
  const run = () => tool.run(w.hands, { name: 'gun-turret', ...LIVE[0]!, item: 'firearm-magazine', count: o.count ?? 10, also: LIVE.slice(1).map((p) => `${p.x},${p.y}`) }, undefined as never) as Promise<Record<string, unknown>>;
  return { ...w, stood, run };
}

test('one call for 11 turrets: each is filled from its own depth or behind, in reach', async () => {
  const w = live({ bag: 200 });
  const r = await w.run();
  const all = w.stood.flatMap((s) => s.spots.map((t) => ({ t, me: s.me })));
  assert.equal(all.length, 11);
  assert.equal(new Set(all.map((a) => `${a.t.x},${a.t.y}`)).size, 11);
  for (const { t, me } of all) {
    assert.ok(me.x >= t.x, `enemy side: ${JSON.stringify({ t, me })}`);
    assert.ok(Math.hypot(me.x - t.x, me.y - t.y) <= 8.5 && Math.abs(me.y - t.y) <= 5, `reach: ${JSON.stringify({ t, me })}`);
  }
  assert.ok(w.walks.length <= 4, JSON.stringify(w.walks));  assert.deepEqual([r.moved, r.requested, (r.turrets as unknown[]).length], [110, 110, 11]);
});

test('all spare magazines go out, evenly: 40 and 300 for 11 turrets', async () => {
  for (const [bag, count, spare, low] of [[40, 10, 20, 1], [300, 50, 280, 25]] as const) {
    const w = live({ bag, count });
    const r = await w.run();
    const got = given(w.ran);
    assert.equal(got.length, Math.min(11, spare), `${bag}`);
    assert.equal(got.reduce((a, b) => a + b, 0), spare);
    assert.ok(got.every((c) => c === low || c === low + 1), JSON.stringify(got));
    assert.equal(r.moved, spare);
  }
});

test('no way behind: one walk in the call, then all in one call as before', async () => {
  const w = live({ bag: 200, walk: () => false });
  await w.run();
  assert.equal(w.walks.length, 1);
  assert.equal(w.ran.length, 1);
  assert.equal(given(w.ran).length, 11);
});

test('an enemy at 20 tiles after the first place: no second walk, the turrets not filled are named', async () => {
  let loaded = false;
  const w = live({ bag: 200, close: () => (loaded ? 1 : 0) });
  const ran = w.ran.push.bind(w.ran);
  w.ran.push = (...a) => { loaded = true; return ran(...a); };
  const r = await w.run() as { note: string; moved: number; requested: number };
  assert.equal(w.walks.length, 1);
  assert.equal(w.ran.length, 1);
  const filled = w.stood[0]!.spots, left = LIVE.filter((t) => !filled.some((f) => f.x === t.x && f.y === t.y));
  assert.ok(left.length > 0);
  assert.deepEqual([r.moved, r.requested], [filled.length * 10, 110]);
  assert.ok(r.note.includes(`stopped, an enemy is within 40 tiles: ${filled.length} of 11 turrets filled, not filled: ${left.map((t) => `${t.x},${t.y}`).join('; ')}`), r.note);
});

test('newer attacks count more, old ones expire, a repeated one is refreshed', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const see = (w: ReturnType<typeof world>, foes: P[]) => noteAttackSide(w.hands.looks.memory, { tick: 100, alerts: [], enemies: foes.map((p) => ({ name: 'small-biter', kind: 'unit', count: 1, nearest: p, distance: 30 })) });
  const stands = async (w: ReturnType<typeof world>) => { await w.tool('repair_area').run(w.hands, { x: -248, y: 108 }, undefined as never); return w.walks.at(-1); };
  const setup = () => world({ turrets: LIVE.slice(4, 8), foes: [], at: { x: -248, y: 80 } });
  const rows = Array.from({ length: 10 }, (_, k) => ({ x: -210, y: 80 + 4 * k }));

  const westRows = rows.map((p) => ({ x: -285, y: p.y }));
  const column = (x: number, n: number) => Array.from({ length: n }, (_, k) => ({ x, y: 104 + 4 * k }));
  // a lasting change of side: many new ones outweigh many of 10 and 16 min ago, three outweigh those over 30 min old
  for (const [minutes, west] of [[10, westRows], [16, westRows], [31, column(-285, 3)]] as const) {
    const w = setup();
    see(w, rows);
    t.mock.timers.tick(minutes * 60_000);
    see(w, west);
    assert.ok((await stands(w))!.x > -248, `east after ${minutes} min`);
  }
  for (const [n, minutes] of [[8, 8], [3, 30]] as const) {
    const w = setup();
    see(w, column(-285, n));
    t.mock.timers.tick(minutes * 60_000);
    see(w, EAST);
    assert.ok((await stands(w))!.x > -248, `one stray does not turn the side from ${n} of ${minutes} min ago`);
  }
  const both = setup();
  see(both, EAST);
  t.mock.timers.tick(60_000);
  see(both, WEST);
  assert.equal(await stands(both), undefined, 'both sides within minutes: no side, no walk');

  const again = setup();
  see(again, EAST);
  t.mock.timers.tick(10 * 60_000);
  see(again, EAST);
  t.mock.timers.tick(10 * 60_000);
  assert.ok((await stands(again))!.x < -248, 'seen again 10 min ago: still known 20 min after the first');

  const old = setup();
  see(old, EAST);
  t.mock.timers.tick(40 * 60_000 + 1);
  assert.equal(await stands(old), undefined, 'forgotten after 40 min');
});

/** A block whose attacks are noted by see(); stands() is the x the body walks to for the next visit. */
function block() {
  const w = world({ turrets: LIVE.slice(4, 8), foes: [], at: { x: -248, y: 80 } });
  const see = (foes: (P & { count?: number })[], alarms: P[] = []) => noteAttackSide(w.hands.looks.memory, { tick: 100, enemies: foes.map((p) => ({ name: 'small-biter', kind: 'unit', count: p.count ?? 1, nearest: p, distance: 30 })), alerts: alarms.map((p) => ({ ...p, type: 'entity_destroyed' as const, name: 'wall', tick: 100 })) });
  const stands = async () => { await w.tool('repair_area').run(w.hands, { x: -248, y: 108 }, undefined as never); return w.walks.at(-1)!.x; };
  return { see, stands };
}
const group = (x: number, count: number) => [{ x, y: 108, count }];

test('one stray seen for a moment does not turn the side: not from eight seen 70 s ago, nor from fresh alarms', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const a = block();
  a.see(group(-285, 8));
  t.mock.timers.tick(70_000);
  a.see(EAST);
  assert.ok(await a.stands() > -248);
  const b = block();
  b.see([], [{ x: -285, y: 108 }]);
  b.see(EAST);
  assert.ok(await b.stands() > -248);
});

test('after ten attacks from the east, one of 8 from the west: the next visit stands on the east side, also minutes later', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const w = block();
  for (let k = 0; k < 10; k++) { w.see(group(-210, 8)); t.mock.timers.tick(120_000); }
  w.see(group(-285, 8));
  t.mock.timers.tick(5 * 60_000);
  assert.ok(await w.stands() > -248);
});

test('an alarm from a new side turns it at once', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const w = block();
  w.see(group(-285, 8));
  t.mock.timers.tick(8 * 60_000);
  w.see([], EAST);
  assert.ok(await w.stands() < -248);
});

/** A live block whose turrets take `takes(t)` of the 10 asked. */
function tally(takes: (t: P) => number, close: () => boolean = () => false) {
  const w = live({ bag: 500 });
  let calls = 0;
  const got: string[] = [];
  const tool = fromSafeSide({ name: 'insert_into', async run(h: Hands, i: Record<string, unknown>) {
    w.ran.push(i);
    const spots = [`${i.x},${i.y}`, ...(i.also as string[])].map((s) => ({ x: Number(s.split(',')[0]), y: Number(s.split(',')[1]) }));
    got.push(...spots.map((p) => `${p.x},${p.y}`));
    return { ok: true, moved: 0, turrets: spots.map((p) => ({ ...p, moved: takes(p) })) };
  } } as unknown as Tool);
  const hands = { ...w.hands, looks: { ...(w.hands.looks as object), p: { name: 'tester', bridge: { raw: async () => ({ ok: true, result: JSON.stringify({ close: close() && w.ran.length > calls ? 1 : 0 }) }) } } } } as unknown as Hands;
  const run = async () => { calls = w.ran.length; got.length = 0; await tool.run(hands, { name: 'gun-turret', ...LIVE[0]!, item: 'firearm-magazine', count: 10, also: LIVE.slice(1).map((p) => `${p.x},${p.y}`) }, undefined as never); return [...got]; };
  return { run };
}
const key = (p: P) => `${p.x},${p.y}`;

test('a turret that shot itself empty is filled by the next call, also when another takes nothing', async () => {
  const w = tally((p) => (key(p) === key(LIVE[10]!) ? 0 : 10));
  await w.run();
  const second = await w.run();
  assert.equal(new Set(second).size, 11);
});

test('a turret that got 3 of 10 comes first in the repeated call', async () => {
  const short = key(LIVE[10]!);
  let enemies = false;
  const w = tally((p) => (key(p) === short ? 3 : 10), () => enemies);
  await w.run();
  enemies = true;
  assert.ok((await w.run()).includes(short));
});

test('enemies 35 tiles off for an hour: repeated calls fill all 11, again and again, though one takes nothing', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const w = tally((p) => (key(p) === key(LIVE[0]!) ? 0 : 10), () => true);
  let seen = new Set<string>(), rounds = 0;
  for (let n = 0; n < 60; n++) {
    for (const k of await w.run()) seen.add(k);
    if (seen.size === 11) { rounds++; seen = new Set(); }
    t.mock.timers.tick(60_000);
  }
  assert.ok(rounds >= 10, `${rounds}`);
});

test('every turret not filled is named: a failed one, a refused call, and one the spare magazines did not reach', async () => {
  const w = live({ bag: 200 });
  const failing = fromSafeSide({ name: 'insert_into', async run(_h: Hands, i: Record<string, unknown>) {
    const spots = [`${i.x},${i.y}`, ...(i.also as string[])].map((s) => ({ x: Number(s.split(',')[0]), y: Number(s.split(',')[1]) }));
    if (spots.some((p) => p.x === -251)) return { ok: false, reason: 'out of reach' };
    return { ok: true, moved: 10, turrets: spots.map((p, k) => ({ ...p, moved: k ? 0 : 10 })) };
  } } as unknown as Tool);
  const r = await failing.run(w.hands, { name: 'gun-turret', ...LIVE[0]!, item: 'firearm-magazine', count: 10, also: LIVE.slice(1).map((p) => `${p.x},${p.y}`) }, undefined as never) as unknown as { note: string; turrets: { x: number; y: number; moved: number }[] };
  const got = r.turrets.filter((p) => p.moved > 0);
  const named = /not filled: ([^a-z]*)$/.exec(r.note)![1]!.split('; ');
  assert.deepEqual([...named].sort(), LIVE.filter((p) => !got.some((g) => g.x === p.x && g.y === p.y)).map((p) => `${p.x},${p.y}`).sort());

  const short = live({ bag: 21 });
  const s = await short.run() as { note: string };
  assert.equal(/not filled: ([^a-z]*);/.exec(s.note)![1]!.split('; ').length, 10, s.note);
});

/** Whether the straight way from a to b passes between the turrets of the row along y = 0. */
const through = (a: P, b: P) => a.y * b.y < 0 && ((x) => x > -1 && x < 5)(a.x + (b.x - a.x) * (a.y / (a.y - b.y)));

test('8 enemies in the west and one stray of the kind in the east: it stands east, away from the eight', async () => {
  const w = world({ at: { x: -3, y: -4 }, foes: [] });
  noteAttackSide((w.hands.looks as { memory: Memory }).memory, { tick: 100, alerts: [], enemies: [{ name: 'small-biter', kind: 'unit', count: 9, nearest: { x: 20, y: 0 }, mean: { x: -35, y: 0 }, distance: 18 }] });
  await w.insert();
  assert.ok(w.walks.at(-1)!.x > 4, JSON.stringify(w.walks));
});

test('attacks from north and south 90 s apart: it stays on the side it stands on, and goes round when that is the latest', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const see = (w: ReturnType<typeof world>, y: number) => noteAttackSide((w.hands.looks as { memory: Memory }).memory, { tick: 100, alerts: [], enemies: [{ name: 'small-biter', kind: 'unit', count: 5, nearest: { x: 2, y }, distance: 30 }] });
  const stays = world({ at: { x: 2, y: -5 }, foes: [] });
  see(stays, -30);
  t.mock.timers.tick(90_000);
  see(stays, 30);
  await stays.insert();
  assert.equal(stays.walks.length, 0, 'north of the row, the latest attack is south');
  const moves = world({ at: { x: 2, y: 5 }, foes: [] });
  see(moves, -30);
  t.mock.timers.tick(90_000);
  see(moves, 30);
  await moves.insert();
  assert.ok(moves.walks.at(-1)!.y < 0, JSON.stringify(moves.walks));
  [{ x: 2, y: 5 }, ...moves.walks].reduce((a, b) => { assert.ok(!through(a, b), JSON.stringify(moves.walks)); return b; });
});

test('turrets seen full a moment ago cost no walk; only the others are loaded', async () => {
  const full = new Set(['0,0', '2,0']);
  const w = world();
  (w.hands.looks as unknown as { p: Record<string, unknown> }).p.turretHeld = (p: P) => (full.has(`${p.x},${p.y}`) ? 10 : undefined);
  await w.insert();
  assert.equal(w.walks.length, 0);
  full.delete('2,0');
  await w.insert();
  assert.deepEqual([w.ran.at(-1)!.x, w.ran.at(-1)!.also], [2, []]);
});

test('short of magazines, the emptiest of 25 turrets get what they miss to the count, as far as the bag reaches', async () => {
  const turrets: P[] = Array.from({ length: 25 }, (_, k) => ({ x: (k % 5) * 2, y: Math.floor(k / 5) * 2 }));
  for (const bag of [100, 500]) {
    const holds = turrets.map((_, k) => [0, 3, 12, 20, 60][k % 5]!);
    const missing = holds.reduce((n, h) => n + Math.max(0, 20 - h), 0);
    const w = world({ turrets, bag });
    const tool = fromSafeSide({ name: 'insert_into', async run(_h: Hands, i: Record<string, unknown>) {
      const spots = [`${i.x},${i.y}`, ...(i.also as string[])].map((s) => turrets.findIndex((t) => `${t.x},${t.y}` === s));
      const listed = spots.map((k) => { const moved = Math.max(0, (i.count as number) - holds[k]!); holds[k]! += moved; return { ...turrets[k]!, moved, holds: holds[k]! }; });
      return { ok: true, moved: listed.reduce((n, l) => n + l.moved, 0), turrets: listed };
    } } as unknown as Tool);
    const before = [...holds];
    const r = await tool.run(w.hands, { name: 'gun-turret', ...turrets[0]!, item: 'firearm-magazine', count: 20, also: turrets.slice(1).map((p) => `${p.x},${p.y}`) }, undefined as never) as unknown as { moved: number; turrets: unknown[] };
    const placed = holds.reduce((n, h, k) => n + h - before[k]!, 0);
    assert.deepEqual([placed, r.moved, r.turrets.length], [Math.min(missing, bag - OWN_MAGAZINES), placed, 25], `${bag}`);
    const got = holds.filter((h, k) => h > before[k]!), rest = holds.filter((h) => h < 20);
    if (rest.length) assert.ok(Math.max(...got) - Math.min(...rest) <= 1, JSON.stringify(holds)); // the emptiest first
  }
});

test('one turret, short of magazines: it gets what it misses, not the spare as a level', async () => {
  const w = world({ bag: 25 });
  let holds = 4;
  const tool = fromSafeSide({ name: 'insert_into', async run(_h: Hands, i: Record<string, unknown>) {
    const moved = Math.max(0, (i.count as number) - holds);
    holds += moved;
    return { ok: true, moved, turrets: [{ x: 0, y: 0, moved, holds }] };
  } } as unknown as Tool);
  const r = await tool.run(w.hands, { name: 'gun-turret', x: 0, y: 0, item: 'firearm-magazine', count: 20 }, undefined as never) as unknown as { moved: number };
  assert.equal(r.moved, 5);
});

test('north and south in one read: two attacks, and neither side is walked to', async () => {
  const w = world({ at: { x: 2, y: 5 }, foes: [], base: [{ x: 2, y: -30 }] });
  const memory = (w.hands.looks as { memory: Memory }).memory;
  noteAttackSide(memory, { tick: 100, alerts: [], enemies: [{ name: 'small-biter', kind: 'unit', count: 10, nearest: { x: 2, y: 30 }, mean: { x: 2, y: 0 }, distance: 30, groups: [{ x: 2, y: -30, count: 5 }, { x: 2, y: 30, count: 5 }] }] });
  assert.equal(memory.recall<{ attacks: unknown[] }>('attack_from', 'me', { tick: 0, wall: Date.now() })!.value.attacks.length, 2);
  await w.insert();
  assert.equal(w.walks.length, 0);
});

test('8 west and 1 east in places apart: the side is the west', async () => {
  const w = world({ at: { x: -3, y: -4 }, foes: [] });
  noteAttackSide((w.hands.looks as { memory: Memory }).memory, { tick: 100, alerts: [], enemies: [{ name: 'small-biter', kind: 'unit', count: 9, nearest: { x: 20, y: 0 }, distance: 18, groups: [{ x: -35, y: 0, count: 8 }, { x: 20, y: 0, count: 1 }] }] });
  await w.insert();
  assert.ok(w.walks.at(-1)!.x > 4, JSON.stringify(w.walks));
});

test('seen full, but an enemy is near: the turrets are opened', async () => {
  const w = world({ close: () => 1 });
  (w.hands.looks as unknown as { p: Record<string, unknown> }).p.turretHeld = () => 60;
  await w.insert();
  assert.ok(w.ran.length);
});
