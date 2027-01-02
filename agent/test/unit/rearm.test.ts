// The rearming duty (agent/src/rearm.ts) against a fake body, fake chests and a fake clock: walking, windows and crafting take their time.
import { alertsNear } from '../../../rig/src/combat.ts';
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Board } from '../../src/board.ts';
import { DEATH_KIND } from '../../src/death.ts';
import { say, ScriptedModel } from '../../src/model.ts';
import { executeRun } from '../../src/run.ts';
import { Memory } from '../../../rig/src/memory.ts';
import { fakeHands } from './helpers.ts';
import { inputStop } from '../../../rig/src/cancel.ts';
import { AGAIN_TICKS, beyondTurrets, planWalk, rearmDuty, TRY_MS, withRearm, type RearmOptions } from '../../src/rearm.ts';
import type { ArmourDuty } from '../../src/armour.ts';
import { DutyBook, dutyChain, ORDER_MS } from '../../src/duties.ts';
import { createTracer } from '../../src/trace.ts';
import type { Upkeep } from '../../src/upkeep.ts';
import type { Chest } from '../../src/chests.ts';
import type { ArmHands } from '../../../rig/src/routines/arm.ts';
import type { Pos } from '../../../rig/src/senses.ts';
import { loadGameData } from '../../../rig/src/gamedata.ts';
import type { Gear, Stack } from '../../../rig/src/routines/gear-up.ts';
import { gearBody, stack } from '../../../rig/test/unit/gear-body.ts';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });
const recipes = loadGameData().recipes;
/** The raw material and the seconds of a craft by hand, with the gears in it. */
const COST = { 'submachine-gun': { 'iron-plate': 30, 'copper-plate': 5 }, 'heavy-armor': { 'copper-plate': 100, 'steel-plate': 50 } };
const SECONDS: Record<string, number> = { 'submachine-gun': 15, 'heavy-armor': 8 };
const RUN_TILES_PER_S = 8.9, WINDOW_S = 2;

const T = 8_700_000; // the game tick at which every world starts
const chest = (x: number, y: number, items: Record<string, number>, over: Partial<Chest> = {}): Chest => ({ name: 'iron-chest', x, y, items, tick: T - 600, ...over });
/** Loaded turrets round the base. */
const RING: Pos[] = [{ x: -100, y: -100 }, { x: 100, y: -100 }, { x: 100, y: 200 }, { x: -100, y: 200 }];

type Shared = { chests: Chest[]; claims: Map<string, { by: string; until: number }>; clock: { ms: number } };
const shared = (chests: Chest[]): Shared => ({ chests: chests.map((c) => ({ ...c, items: { ...c.items } })), claims: new Map(), clock: { ms: 0 } });

function world(o: { chests?: Chest[]; of?: Shared; name?: string; bag?: Stack[]; gear?: Partial<Gear>; at?: Pos; over?: Partial<RearmOptions>; /** What the team knows, when it is not what is there. */ known?: Chest[] } = {}) {
  const s = o.of ?? shared(o.chests ?? []), { clock } = s, name = o.name ?? 'juno';
  const b = gearBody(o.bag ?? [], { guns: ['pistol', null, null], ammo: [stack('firearm-magazine', 10), null, null], ...o.gear });
  const pos = { ...(o.at ?? { x: 0, y: 0 }) }, walks: string[] = [], stashed: string[] = [], queue: { item: string; at: number }[] = [];
  const tick = async () => T + Math.round(clock.ms * 60 / 1000);
  const add = (item: string, n: number) => { const x = b.inv.find((i) => i.name === item); if (x) x.count += n; else b.inv.push(stack(item, n)); };
  const drop = (item: string, n: number) => { const i = b.inv.findIndex((x) => x.name === item); if ((b.inv[i]!.count -= n) <= 0) b.inv.splice(i, 1); };
  const craftDone = () => { while (queue.length && queue[0]!.at <= clock.ms) add(queue.shift()!.item, 1); b.g.queued = queue.map((q) => q.item); };
  const gear = b.h.gear, self = b.h.self;
  let polled = -1;
  const hands = { ...b.h,
    gear: async () => { if (queue.length && polled === clock.ms) clock.ms += 2500; polled = clock.ms; craftDone(); return gear(); }, // asked twice at the same time: somebody waits
    self: async () => { craftDone(); return { ...(await self()), position: { ...pos } }; },
    craft: async (item: string) => {
      const cost = COST[item as keyof typeof COST] as Record<string, number>;
      for (const [k, n] of Object.entries(cost)) if (b.has(k) < n) return { ok: false, reason: `missing ${k}` };
      for (const [k, n] of Object.entries(cost)) drop(k, n);
      b.calls.push(`craft ${item}`);
      queue.push({ item, at: Math.max(clock.ms, queue.at(-1)?.at ?? 0) + SECONDS[item]! * 1000 });
      return { ok: true, queued: 1 };
    } } as unknown as RearmOptions['hands'];
  const find = (p: Pos) => s.chests.find((c) => c.x === p.x && c.y === p.y);
  let open: Chest | undefined;
  const take = {
    self: hands.self, clearCursor: async () => ({ ok: true }), closeGui: async () => ({ ok: true }), space: async () => 10_000,
    walkTo: async (p: Pos) => {
      const far = Math.hypot(p.x - pos.x, p.y - pos.y);
      if (far > 6) { walks.push(`${p.x},${p.y}`); clock.ms += (far / RUN_TILES_PER_S) * 1000; pos.x = p.x; pos.y = p.y; }
      return { ok: true, position: p };
    },
    openEntity: async (e: { position: Pos }) => {
      clock.ms += WINDOW_S * 1000;
      open = find(e.position);
      return open ? { ok: true, opened: { inventories: { contents: { items: Object.entries(open.items).filter(([, n]) => n > 0).map(([n, count]) => ({ name: n, count, slot: Object.keys(open!.items).indexOf(n) + 1 })) } } } } : { ok: false, reason: 'not found' };
    },
    pickFromSlot: async (_e: unknown, _r: string, slot: number, n: number) => { const item = Object.keys(open!.items)[slot - 1]!; open!.items[item]! -= n; add(item, n); return { ok: true }; },
  } as unknown as ArmHands;
  const claim = async (keys: string[], ms: number) => {
    const mine = keys.filter((k) => { const c = s.claims.get(k); return !c || c.by === name || c.until <= clock.ms; });
    for (const k of mine) s.claims.set(k, { by: name, until: clock.ms + ms });
    return mine;
  };
  const duty = rearmDuty({ hands, take, tick, claim, turrets: async () => RING, recipes, now: () => clock.ms,
    chests: async () => (o.known ?? s.chests).map((c) => ({ ...c, items: { ...c.items } })),
    stash: async (c, item, n) => { drop(item, n); const t = find(c.position)!; t.items[item] = (t.items[item] ?? 0) + n; stashed.push(`${item} ${c.position.x},${c.position.y}`); return { ok: true, moved: n }; }, ...o.over });
  const worn = () => `${b.g.guns[0]} ${b.g.ammo[0]?.count} ${b.g.ammo[0]?.name} ${b.g.armor}`;
  return { ...b, duty, take, hands, walks, stashed, clock, pos, tick, worn, s, seconds: () => clock.ms / 1000, wait: (ticks: number) => { clock.ms += (ticks / 60) * 1000; } };
}
const ARMED = { guns: ['submachine-gun', null, null], ammo: [stack('piercing-rounds-magazine', 100), null, null], armor: 'heavy-armor' };

// the chests of 24 December round 09:13 as the board had them: plates only in chests an inserter empties, the gun and armour stock used up
const MORNING = () => [
  chest(-2.5, 112.5, { 'copper-plate': 3172 }, { feeds: true }), chest(50.5, 90.5, { 'iron-plate': 1920 }, { feeds: true }),
  chest(34.5, 101.5, { 'iron-plate': 1, 'steel-plate': 986 }, { feeds: true, tick: T - 41 * 3600 }), chest(40.5, 101.5, { 'firearm-magazine': 1478, 'piercing-rounds-magazine': 567 }),
];

test('the morning again: a pistol, no spare gun or armour, plates in three chests that feed machines: all on within 60 game seconds, one walk past four chests', async () => {
  const w = world({ chests: MORNING(), at: { x: 0, y: 60 }, over: { died: () => T - 60 } });
  const r = await w.duty.step();
  assert.equal(w.worn(), 'submachine-gun 100 piercing-rounds-magazine heavy-armor');
  assert.equal(r!.ok, true);
  assert.ok('reminder' in r!);
  assert.equal(w.walks.length, 3, `the two chests beside each other are one stop: ${w.walks.join(' ')}`);
  assert.ok(w.seconds() <= 60, `${w.seconds()} s`);
  assert.deepEqual(w.calls.filter((c) => c.startsWith('craft')), ['craft submachine-gun', 'craft heavy-armor']);
  assert.match(r!.line, /crafted submachine-gun, .*crafted heavy-armor, .*put on submachine-gun, .*put on heavy-armor/);
  assert.match(r!.line, /^Arming: after your death done for you: .*105 copper-plate from the iron-chest at -2\.5, 112\.5.*You have submachine-gun with 100 piercing-rounds-magazine, heavy-armor\.$/);
  assert.equal(await w.duty.step(), undefined, 'and then nothing more');
  assert.equal(w.duty.going(), false);
  assert.deepEqual([...w.s.claims.values()].filter((c) => c.until > w.clock.ms), [], 'nothing stays claimed');
});

test('a gun and armour that lie ready are taken, not made; the best armour comes first', async () => {
  const w = world({ chests: [chest(20, 0, { 'submachine-gun': 1, 'heavy-armor': 2, 'modular-armor': 1, 'firearm-magazine': 300 }), ...MORNING().slice(0, 3)] });
  await w.duty.step();
  assert.equal(w.worn(), 'submachine-gun 100 firearm-magazine modular-armor');
  assert.deepEqual(w.calls.filter((c) => c.startsWith('craft')), []);
  assert.deepEqual(w.walks, ['20,0']);
});

test('without steel the gun and the magazines are fetched all the same; one line says what is missing, and the next try is after 10 minutes', async () => {
  const w = world({ chests: [...MORNING().slice(0, 2), MORNING()[3]!, chest(10, 90, { 'steel-plate': 29 })] });
  const r = await w.duty.step();
  assert.equal(w.worn(), 'submachine-gun 100 piercing-rounds-magazine null');
  assert.match(r!.line, /You have submachine-gun .*, no armour\. Missing: heavy-armor needs 21 more steel-plate than the team's chests can give\. Tried again by itself in 10 minutes\.$/);
  assert.ok(!r!.line.includes('\n'));
  assert.equal(w.has('steel-plate'), 0, 'what does not make a set stays where it is');
  const gaveUp = await w.tick();
  w.s.chests[3]!.items['steel-plate'] = 50;
  w.wait(AGAIN_TICKS - 60);
  assert.equal(await w.duty.step(), undefined);
  w.wait(gaveUp + AGAIN_TICKS - (await w.tick()));
  assert.equal((await w.duty.step())!.ok, true);
  assert.equal(w.g.armor, 'heavy-armor');
});

test('material that comes into the bag meanwhile is used at once', async () => {
  const w = world();
  assert.match((await w.duty.step())!.line, /submachine-gun needs/);
  w.inv.push(stack('copper-plate', 105), stack('steel-plate', 50), stack('iron-plate', 30));
  await w.duty.step();
  assert.match(w.worn(), /^submachine-gun .* heavy-armor$/);
});

test('one thing spread over two chests is fetched from both in one walk', async () => {
  const w = world({ gear: { ...ARMED, armor: null }, chests: [chest(20, 0, { 'copper-plate': 79, 'steel-plate': 78 }), chest(40, 0, { 'copper-plate': 30 })] });
  await w.duty.step();
  assert.equal(w.g.armor, 'heavy-armor');
  assert.deepEqual(w.walks, ['20,0', '40,0']);
});

test('the shortest walk: one chest with all of it before two nearer ones; not to be had is undefined', () => {
  const free = (c: Chest, i: string) => c.items[i] ?? 0, near = [chest(20, 0, { a: 9 }), chest(-20, 0, { b: 9 })], all = chest(30, 0, { a: 9, b: 9 });
  assert.deepEqual(planWalk({ a: 5, b: 5 }, { x: 0, y: 0 }, [...near, all], T, free)!.map((s) => s.chest), [all]);
  assert.equal(planWalk({ a: 5, b: 5 }, { x: 0, y: 0 }, near, T, free)!.length, 2);
  assert.equal(planWalk({ a: 10 }, { x: 0, y: 0 }, near, T, free), undefined);
});

test('a chest that feeds a machine gives a quarter at most, and one the owner keeps gives nothing', async () => {
  for (const [n, armor] of [[200, 'heavy-armor'], [199, null]] as const) {
    const w = world({ gear: { ...ARMED, armor: null }, chests: [chest(20, 0, { 'copper-plate': 400 }, { feeds: true }), chest(25, 0, { 'steel-plate': n }, { feeds: true })] });
    await w.duty.step();
    assert.equal(w.g.armor, armor, String(n));
  }
  const w = world({ gear: { ...ARMED, armor: null }, chests: [chest(20, 0, { 'heavy-armor': 1 })], over: { kept: () => [{ x: 20, y: 0 }] } });
  assert.equal((await w.duty.step())!.ok, false);
  assert.deepEqual(w.walks, []);
});

test('the quarter counts for all visits together: a feeding chest gives no second one, the rest comes from the next chest', async () => {
  const w = world({ gear: { ...ARMED, armor: null }, chests: [chest(20, 0, { 'steel-plate': 120, 'copper-plate': 400 }, { feeds: true }), chest(45, 0, { 'steel-plate': 80 }, { feeds: true })] });
  await w.duty.step();
  assert.deepEqual(w.s.chests.map((c) => c.items['steel-plate']), [90, 60]);
  assert.equal(w.s.chests[0]!.items['copper-plate'], 300);
  assert.equal(w.g.armor, 'heavy-armor');
});

test('what was taken counts against the quarter for ten game minutes, also when the chest was filled up again', async () => {
  for (const [ticks, armor] of [[AGAIN_TICKS - 1, null], [AGAIN_TICKS, 'heavy-armor']] as const) {
    let died: number | undefined, from = 0;
    const w = world({ gear: { ...ARMED, armor: null }, chests: [chest(3, 0, { 'steel-plate': 240, 'copper-plate': 480 }, { feeds: true })], over: { died: () => died, look: async () => { from ||= await w.tick(); } } });
    await w.duty.step();
    assert.equal(w.g.armor, 'heavy-armor');
    w.g.armor = null;
    w.wait(from + ticks - (await w.tick()));
    died = await w.tick();
    Object.assign(w.s.chests[0]!, { items: { 'steel-plate': 240, 'copper-plate': 480 }, tick: died });
    await w.duty.step();
    assert.equal(w.g.armor, armor, String(ticks));
    assert.equal(w.s.chests[0]!.items['steel-plate'], armor ? 190 : 240);
  }
});

test('a chest known as feeding gives a quarter of what is really in it, also when its inserter is not seen at the visit', async () => {
  const items = { 'steel-plate': 1000, 'copper-plate': 400 };
  for (const emptied of [undefined, async () => { throw new Error('not on the screen'); }]) {
    const w = world({ gear: { ...ARMED, armor: null }, known: [chest(20, 0, items, { feeds: true })], chests: [chest(20, 0, { ...items, 'steel-plate': 160 }, { feeds: true })] });
    if (emptied) w.take.emptied = emptied;
    await w.duty.step();
    assert.equal(w.s.chests[0]!.items['steel-plate'], 120);
  }
});

test('what was taken counts at the chest too, when a newer word of the team says that it holds much more', async () => {
  const items = { 'steel-plate': 1000, 'copper-plate': 400 }, known = [chest(20, 0, items, { feeds: true })];
  const w = world({ gear: { ...ARMED, armor: null }, known, chests: [chest(20, 0, { ...items, 'steel-plate': 160 }, { feeds: true })], over: { look: async () => { w.wait(60); known[0]!.tick = await w.tick(); } } });
  await w.duty.step();
  assert.equal(w.s.chests[0]!.items['steel-plate'], 120);
});

test('material in more chests than one walk goes to: the rest is fetched all the same, armour is given up first, then the gun', async () => {
  const eight = (items: Record<string, number>) => Array.from({ length: 8 }, (_, i) => chest(20 + 3 * i, 0, items, { feeds: true }));
  const w = world({ chests: [chest(10, 0, { 'submachine-gun': 1, 'piercing-rounds-magazine': 500 }), chest(12, 0, { 'copper-plate': 200 }), ...eight({ 'steel-plate': 28 })] });
  const r = await w.duty.step();
  assert.equal(w.worn(), 'submachine-gun 100 piercing-rounds-magazine null');
  assert.match(r!.line, /Missing: heavy-armor needs 100 more copper-plate, 50 more steel-plate, spread over more than 6 chests\. Tried again/);
  assert.deepEqual(w.walks, ['10,0'], 'no plates for half an armour');
  const gun = world({ chests: [chest(10, 0, { 'heavy-armor': 1, 'copper-plate': 5 }), ...eight({ 'iron-plate': 16 })] });
  const g = await gun.duty.step();
  assert.equal(gun.g.armor, 'heavy-armor');
  assert.match(g!.line, /submachine-gun needs 30 more iron-plate, 5 more copper-plate, spread over more than 6 chests/);
  const both = world({ chests: [chest(10, 0, { 'copper-plate': 500, 'iron-plate': 500 }), ...eight({ 'steel-plate': 28 })] });
  await both.duty.step();
  assert.deepEqual([both.g.guns[0], both.g.armor], ['submachine-gun', null], 'the material of the gun is still fetched');
});

test('magazines spread over many chests do not keep it from the gun', async () => {
  const w = world({ gear: { armor: 'heavy-armor' }, chests: [chest(10, 0, { 'submachine-gun': 1 }), ...Array.from({ length: 12 }, (_, i) => chest(14 + 2 * i, 0, { 'piercing-rounds-magazine': 9 }))] });
  await w.duty.step();
  assert.equal(w.worn(), 'submachine-gun 100 piercing-rounds-magazine heavy-armor');
});

test('a chest that gave nothing is not visited again in the same try', async () => {
  const w = world({ gear: { ...ARMED, armor: null }, chests: [chest(20, 0, { 'heavy-armor': 1 }), chest(40, 0, { 'heavy-armor': 1 })] }), open = w.take.openEntity;
  w.take.openEntity = (async (e: { position: Pos }) => (e.position.x === 20 ? { ok: false, reason: 'something stands in the way' } : open(e as never))) as never;
  await w.duty.step();
  assert.deepEqual(w.walks, ['20,0', '40,0']);
  assert.equal(w.g.armor, 'heavy-armor');
});

test('two agents: only one goes for the only gun, the other makes one; what a teammate has claimed is left to it', async () => {
  const s = shared([chest(20, 0, { 'submachine-gun': 1, 'firearm-magazine': 1000 }), chest(-20, 0, { 'iron-plate': 100, 'copper-plate': 100 })]), gear = { armor: 'heavy-armor' };
  const juno = world({ of: s, name: 'juno', gear }), otto = world({ of: s, name: 'otto', gear });
  // otto's step runs while juno is on her way
  const walk = juno.take.walkTo;
  let other: Promise<unknown> | undefined;
  juno.take.walkTo = (async (...a: Parameters<typeof walk>) => { other ??= otto.duty.step(); await other; return walk(...a); }) as typeof walk;
  await juno.duty.step();
  assert.deepEqual([juno, otto].map((w) => [w.g.guns[0], w.calls.filter((c) => c.startsWith('craft')).length]), [['submachine-gun', 0], ['submachine-gun', 1]]);
});

test('two agents and plates for one: the second does not take what the first is on its way to', async () => {
  const s = shared([chest(20, 0, { 'copper-plate': 150, 'steel-plate': 70 })]), gear = { ...ARMED, armor: null };
  s.claims.set('rearm:steel-plate@iron-chest@20,0#1', { by: 'juno', until: 60_000 });
  const otto = world({ of: s, name: 'otto', gear });
  assert.equal((await otto.duty.step())!.ok, false);
  assert.deepEqual(otto.walks, []);
});

test('it stays inside the outermost loaded turrets, whatever lies beyond them', async () => {
  assert.equal(beyondTurrets({ x: 0, y: 50 }, RING), false, 'the middle of a wide base is in range of no turret and still inside');
  assert.equal(beyondTurrets({ x: 0, y: 206 }, RING), false, 'beside the line');
  assert.equal(beyondTurrets({ x: 0, y: 207 }, RING), true);
  const w = world({ gear: { ...ARMED, armor: null }, at: { x: 0, y: 150 }, chests: [chest(0, 230, { 'heavy-armor': 1 })] });
  assert.match((await w.duty.step())!.line, /Missing: heavy-armor/);
  assert.deepEqual(w.walks, []);
  const behind = world({ gear: { ...ARMED, armor: null }, chests: [chest(20, 0, { 'heavy-armor': 1 })], over: { safe: () => false } });
  await behind.duty.step();
  assert.deepEqual(behind.walks, [], 'nor past biters');
});

test('two chests that give nothing end the try', async () => {
  const known = [1, 2, 3].map((i) => chest(20 * i, 0, { 'heavy-armor': 1 }));
  const w = world({ gear: { ...ARMED, armor: null }, chests: known.map((c) => ({ ...c, items: {} })), known });
  const r = await w.duty.step();
  assert.deepEqual(w.walks, ['20,0', '40,0']);
  assert.match(r!.line, /the iron-chest at 40, 0: no heavy-armor in it.*Tried again by itself in 10 minutes/);
  assert.equal(await w.duty.step(), undefined);
});

test('three minutes of work end the try, over several steps', async () => {
  const w = world({ chests: MORNING() });
  w.take.walkTo = (async () => { w.clock.ms += 50_000; return { ok: true, position: { x: 0, y: 0 } }; }) as never;
  const from = w.clock.ms;
  let r = await w.duty.step(), steps = 1;
  while (/The rest follows/.test(r!.line)) { assert.equal(w.duty.going(), true); r = await w.duty.step(); steps++; }
  assert.ok(steps > 1);
  assert.match(r!.line, /Tried again by itself in 10 minutes/);
  assert.ok(w.clock.ms - from >= TRY_MS && w.clock.ms - from < TRY_MS + 60_000, String(w.clock.ms - from));
  assert.equal(await w.duty.step(), undefined);
});

test('stopped on the way (an urgent order, an attack): no failed try, and the next step goes on with what is in the bag', async () => {
  const w = world({ chests: MORNING() }), stop = new AbortController(), walk = w.take.walkTo;
  let n = 0;
  w.take.walkTo = (async (...a: Parameters<typeof walk>) => { if (++n === 2) stop.abort(); return walk(...a); }) as typeof walk;
  const r = await w.duty.step(stop.signal);
  assert.match(r!.line, /so far: .* The rest follows by itself/);
  assert.equal(w.g.armor, null);
  assert.equal(await w.duty.step(stop.signal), undefined, 'a stopped step begins nothing');
  await w.duty.step();
  assert.equal(w.worn(), 'submachine-gun 100 piercing-rounds-magazine heavy-armor');
});

test('not now: a biter near, an open window, a fight just over; right after a respawn the fight that killed it does not count', async () => {
  const no = async (over: Partial<RearmOptions>) => { const w = world({ chests: MORNING(), over }); assert.equal(await w.duty.step(), undefined); assert.deepEqual(w.walks, []); assert.equal(w.duty.going(), true, 'asked again at the next step'); };
  await no({ danger: async () => true });
  await no({ trouble: () => true });
  await no({ trouble: () => true, died: () => T - AGAIN_TICKS });
  const w = world({ chests: MORNING(), over: { trouble: () => true, died: () => T - AGAIN_TICKS + 1 } });
  assert.equal((await w.duty.step())!.ok, true);
  const open = world({ chests: MORNING() }), self = open.hands.self;
  open.hands.self = (async () => ({ ...(await self()), opened: 'entity' })) as typeof self;
  assert.equal(await open.duty.step(), undefined);
});

test('a second death ends the wait of ten minutes', async () => {
  let died = T - 60;
  const w = world({ over: { died: () => died } });
  assert.equal((await w.duty.step())!.ok, false);
  assert.equal(await w.duty.step(), undefined);
  w.wait(600);
  died = await w.tick();
  w.s.chests.push(...MORNING());
  w.wait(60);
  assert.equal((await w.duty.step())!.ok, true);
});

test('an attack in reach of loaded turrets ends the walk, one farther out waits; armed, every call counts', async () => {
  const w = world({ chests: MORNING() }), walk = w.take.walkTo, seen: boolean[] = [];
  w.take.walkTo = (async (...a: Parameters<typeof walk>) => { if (!seen.length) for (const p of [[{ x: 100, y: 218 }], [{ x: 100, y: 219 }], []]) seen.push(await w.duty.yields(async () => p)); return walk(...a); }) as typeof walk;
  await w.duty.step();
  assert.deepEqual(seen, [true, false, false]);
  assert.equal(await w.duty.yields(async () => []), true);
});

test('dead, or a sense that fails: no error comes out; a failure is told and tried again after 10 minutes', async () => {
  const dead = world(), no = world();
  dead.hands.gear = async () => { throw new Error('there is no character (dead or in remote view)'); };
  assert.equal(await dead.duty.step(), undefined);
  const gear = no.hands.gear, kept = world({ chests: MORNING(), over: { kept: () => { throw new Error('not a list'); } } });
  assert.ok(gear);
  assert.match((await kept.duty.step())!.line, /^Arming: it failed: not a list\. Tried again by itself in 10 minutes\.$/);
  assert.equal(await kept.duty.step(), undefined);
});

test('a spare set: no gun or armour in any chest, and a quiet time: one is made and put where the magazines are; not again while it lies there', async () => {
  const w = world({ gear: ARMED, chests: MORNING() });
  const r = await w.duty.spareSet();
  assert.deepEqual(w.stashed, ['submachine-gun 40.5,101.5', 'heavy-armor 40.5,101.5']);
  assert.match(r!.line, /^Arming: a spare submachine-gun and heavy-armor made and put into the iron-chest at 40\.5, 101\.5/);
  assert.equal(w.worn(), 'submachine-gun 100 piercing-rounds-magazine heavy-armor');
  w.wait(AGAIN_TICKS);
  assert.equal(await w.duty.spareSet(), undefined);
  w.s.chests[3]!.items['heavy-armor'] = 0;
  w.wait(AGAIN_TICKS);
  await w.duty.spareSet();
  assert.deepEqual(w.stashed.slice(2), ['heavy-armor 40.5,101.5'], 'only what is lacking, beside the gun');
});

test('a chest that refuses the spare gun for what it feeds: said once, that chest is left alone, the gun goes to the next one', async () => {
  const asked: string[] = [], why = 'the iron-chest at 40.5,101.5 feeds 2 labs';
  const w = world({ gear: ARMED, chests: [...MORNING(), chest(60.5, 101.5, { 'firearm-magazine': 50 })],
    over: { stash: async (c) => { asked.push(`${c.position.x}`); return c.position.x === 40.5 ? { ok: false, reason: why, moved: 0, foreign: true } : { ok: true, moved: 1 }; } } });
  const r = await w.duty.spareSet();
  assert.deepEqual(asked, ['40.5']);
  assert.match(r!.line, /a spare submachine-gun made, it is in your bag: the iron-chest at 40\.5,101\.5 feeds 2 labs\. That chest is not tried again\./);
  w.wait(AGAIN_TICKS);
  assert.match((await w.duty.spareSet())!.line, /put into the iron-chest at 60\.5, 101\.5/);
  assert.ok(!asked.slice(1).includes('40.5'), String(asked));
  const only = world({ gear: ARMED, chests: MORNING(), over: { stash: async () => ({ ok: false, reason: why, moved: 0, foreign: true }) } });
  assert.ok(await only.duty.spareSet());
  for (let i = 0; i < 3; i++) { only.wait(AGAIN_TICKS); assert.equal(await only.duty.spareSet(), undefined, 'no other chest: nothing more is said'); }
});

test('no spare set: with an order open, with too little material, while a teammate makes it, or while the agent itself lacks something', async () => {
  const none = async (o: Parameters<typeof world>[0], before?: (w: ReturnType<typeof world>) => unknown) => { const w = world({ gear: ARMED, chests: MORNING(), ...o }); await before?.(w); assert.equal(await w.duty.spareSet(), undefined); assert.deepEqual(w.walks, []); assert.deepEqual(w.stashed, []); };
  await none({ over: { quiet: async () => false } });
  await none({ chests: MORNING().slice(1) });
  await none({}, (w) => w.s.claims.set('rearm:spare', { by: 'otto', until: 60_000 }));
  await none({ gear: {}, chests: [] }, (w) => w.duty.step());
});

test('a spare set and alerts: a raid at the chest holds it back, one far off does not', async () => {
  for (const [x, y, made] of [[40.5, 101.5, false], [900, 900, true]] as const) {
    const alerts = [{ type: 'entity_destroyed' as const, name: 'stone-wall', x, y, tick: 0 }];
    const w = world({ gear: ARMED, chests: MORNING(), over: { quiet: async (at) => !alertsNear({ position: { x: 0, y: 0 }, alerts }, at ? [at] : []).length } });
    assert.equal(!!await w.duty.spareSet(), made, `alert at ${x}, ${y}`);
  }
});

test('a gun the game puts into a free slot of the maker goes to the chest too', async () => {
  const w = world({ gear: ARMED, chests: [...MORNING(), chest(41.5, 101.5, { 'heavy-armor': 1 })] }), gear = w.hands.gear;
  w.hands.gear = async () => { await gear(); const i = w.inv.findIndex((s) => s.name === 'submachine-gun'); if (i >= 0 && !w.g.guns[1] && !w.stashed.length && !w.calls.includes('gun 1 null')) { w.inv.splice(i, 1); w.g.guns[1] = 'submachine-gun'; } return gear(); };
  await w.duty.spareSet();
  assert.deepEqual(w.stashed, ['submachine-gun 41.5,101.5']);
  assert.deepEqual(w.g.guns, ['submachine-gun', null, null]);
});

/** The coded duties with rearming first, as run.ts makes them; ordered: an order is open and its two minutes in ten are spent. */
function chainOf(w: ReturnType<typeof world>, asked: string[], ordered = false) {
  const armour = { tools: (r: unknown) => r, step: async () => { asked.push('armour'); return undefined; } } as unknown as ArmourDuty, all = withRearm(armour, w.duty);
  const book = new DutyBook({ agent: 'juno', tracer: createTracer({ sink: () => {} }), now: () => w.clock.ms });
  if (ordered) { const from = w.clock.ms; w.clock.ms += ORDER_MS; book.count('fuel', from, true, true); }
  return dutyChain({ book, first: { name: 'armour', run: (s) => all.step(s), pressing: all.going }, fuel: { step: async () => { asked.push('fuel'); return undefined; } } as unknown as Upkeep, turns: [], ordered: async () => ordered });
}

test('with the older duties: rearming comes first and goes on inside a task; the armour duty keeps off the chests until then', async () => {
  const w = world({ chests: MORNING(), over: { quiet: async () => false } }), asked: string[] = [], up = chainOf(w, asked);
  w.take.walkTo = (async () => { w.clock.ms += 40_000; return { ok: true }; }) as never;
  assert.match((await up.step({ boundary: true }))!.line, /The rest follows/);
  const at = w.clock.ms;
  await up.step({ boundary: false });
  assert.ok(w.clock.ms > at, 'it went on inside the task, less than a minute later');
  assert.deepEqual(asked, ['fuel', 'fuel']);
  const fine = world({ gear: ARMED, over: { quiet: async () => false } });
  await chainOf(fine, asked).step({ boundary: true });
  assert.deepEqual(asked.slice(2), ['armour', 'fuel']);
});

test('a death inside a task and under an order whose two minutes are spent: it arms at the next step; armed, the limit holds again', async () => {
  let died: number | undefined;
  const w = world({ chests: MORNING(), gear: ARMED, over: { died: () => died, quiet: async () => false } }), asked: string[] = [], up = chainOf(w, asked, true);
  await up.step({ boundary: true });
  assert.deepEqual([asked, w.duty.going()], [[], false]);
  Object.assign(w.g, { guns: ['pistol', null, null], ammo: [stack('firearm-magazine', 10), null, null], armor: null });
  w.wait(60);
  died = await w.tick();
  assert.match((await up.step({ boundary: false }))!.line, /^Arming: after your death done for you/);
  assert.equal(w.worn(), 'submachine-gun 100 piercing-rounds-magazine heavy-armor');
  assert.equal(w.duty.going(), false);
});

/** A run after a death, up to its first model call: what the hands did before it, the prompt and the trace. */
async function firstCall(o: { order?: string; /** Chests the team knows. */ chests?: Chest[]; kept?: string[]; calls?: number; /** Before that model call. */ at?: (call: number, moveTo: (surface: string) => void) => void;
  /** The way takes that long, and from its start on these alerts are on. */ walkMs?: number; alerts?: object[]; turrets?: Pos[] } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rearm-')), ctl = new AbortController(), board = new Board(dir), memory = new Memory(), did: string[] = [], prompts: string[] = [], keys: string[] = [];
  dirs.push(dir);
  fs.writeFileSync(path.join(dir, 'c.json'), JSON.stringify({ name: 'c', version: 1, text: 'x', profile: {}, goals: [{ id: 'wood', title: 'Carry wood', kind: 'task', check: { kind: 'state', is: 'inventory_at_least', item: 'wood', count: 2 } }] }));
  await board.chests('otto', () => o.chests ?? [chest(30, 0, { 'copper-plate': 3172, 'steel-plate': 684, 'iron-plate': 400 }, { feeds: true })]); // seen by a teammate
  if (o.kept) fs.writeFileSync(path.join(dir, 'kept-chests.json'), JSON.stringify(o.kept));
  if (o.turrets) await board.turretLooks('otto', o.turrets.map((p) => ({ ...p, ammo: 10, kind: 'firearm-magazine', tick: T - 600 })));
  if (o.order) await board.addPlan('human:lead', o.order);
  const claimFuel = board.claimFuel.bind(board);
  board.claimFuel = async (a, k, ms) => { if (ms) keys.push(...k); return claimFuel(a, k, ms); };
  memory.remember(DEATH_KIND, 'me', { tick: T - 60, at: { x: 0, y: 0 }, enemies: {}, cause: 'cause unknown', corpse: null }, { tick: T - 60, wall: 0 });
  const gear = { guns: ['pistol', false, false], ammo: [{ name: 'firearm-magazine', count: 10 }, false, false], armor: false, selected: 1, known: { gun: true, armor: true }, queued: [], knows: {}, making: {} };
  const bridge = { raw: async (r: any) => { const code = JSON.stringify(r); if (code.includes('character_armor')) return { ok: true, result: JSON.stringify(gear) }; if (code.includes('get_filter')) return { ok: true, result: '1000' }; throw new Error('no answer'); } };
  const items = [{ name: 'copper-plate', count: 3172, slot: 1 }, { name: 'steel-plate', count: 684, slot: 2 }, { name: 'iron-plate', count: 400, slot: 3 }], bag: Stack[] = [];
  const hands = { ...fakeHands().hands, name: 'juno', bridge, self: async () => ({ tick: T, position: pos, inventory: bag, cursor: null, opened: 'none' }), nearby: async () => [],
    openEntity: async () => ({ ok: true, opened: { inventories: { contents: { items } } } }),
    walkTo: async (p: Pos) => {
      if (p.x === pos.x && p.y === pos.y) return { ok: true, position: p };
      did.push(`walk ${p.x},${p.y}`);
      alerts = o.alerts ?? [];
      for (const end = Date.now() + (o.walkMs ?? 0); Date.now() < end;) { if (inputStop()) { did.push('stopped'); return { ok: false, reason: 'stopped' }; } await new Promise((r) => setTimeout(r, 50)); }
      pos = p;
      return { ok: true, position: p };
    },
    pickFromSlot: async (_e: unknown, _r: string, slot: number, n: number) => { bag.push(stack(items[slot - 1]!.name, n)); return { ok: true }; }, craft: async () => ({ ok: false, reason: 'the fake crafts nothing' }), closeGui: async () => ({ ok: true }), clearCursor: async () => ({ ok: true }) };
  const scripted = new ScriptedModel(Array.from({ length: o.calls ?? 1 }, () => say('ok')));
  let alerts: object[] = [], n = 0, pos: Pos = { x: 0, y: 0 }, moved: (p: { surface: string }) => void = () => {};
  const model = { id: scripted.id, call: async (...a: Parameters<typeof scripted.call>) => { did.push('model'); prompts.push(JSON.stringify(a[0])); o.at?.(++n, (surface) => moved({ surface })); if (prompts.length >= (o.calls ?? 1)) ctl.abort(); return scripted.call(...a); } } as never;
  await executeRun({ agent: 'juno', charter: 'c', stay: true, team: true, model: 'claude-sonnet-5-5', capUsdPerHour: 1, maxSteps: 2 }, {
    model, run: 'r1', tracesDir: path.join(dir, 'traces'), spendFile: path.join(dir, 's.json'), lockFile: path.join(dir, 'l.lock'), chartersDir: dir, signal: ctl.signal, board,
    connect: async () => ({ hands: hands as never, close: () => {}, memory, tick: async () => T,
      ...(o.at ? { place: async () => ({ surface: 'nauvis' }), onPlace: (f: typeof moved) => { moved = f; } } : {}),
      combat: (async () => ({ tick: T, position: { x: 0, y: 0 }, health: 250, maxHealth: 250, gun: 'pistol', loadedSlot: 1, magazines: 80, spare: 0, armour: null, enemies: [], turrets: [], alerts })) as never }) });
  const traces = fs.readdirSync(path.join(dir, 'traces'), { recursive: true }).map(String).filter((f) => f.endsWith('.jsonl') && !f.includes('.model.')).map((f) => fs.readFileSync(path.join(dir, 'traces', f), 'utf8')).join('');
  return { did: did.slice(0, did.indexOf('model') + 1), bag: bag.map((s) => `${s.name} ${s.count}`).sort(), keys, prompt: prompts[0] ?? '', traces };
}
const PLATES = ['copper-plate 105', 'iron-plate 30', 'steel-plate 50'];

test('a run: after a death the agent goes to the chest the team knows before its first model call, claims what it takes, and the prompt and the trace say so', async () => {
  const r = await firstCall();
  assert.equal(r.did[0], 'walk 30,0');
  assert.equal(r.did.at(-1), 'model');
  assert.deepEqual(r.bag, PLATES);
  assert.ok(r.keys.includes('rearm:copper-plate@iron-chest@30,0#1'), r.keys.join());
  assert.match(r.prompt, /Arming: after your death done for you: .*could not craft submachine-gun: the fake crafts nothing/);
  assert.match(r.traces, /"swarm\.trip":"arming after a respawn"/);
});

test('a run: an order waits until the agent is armed, unless it says that it is urgent', async () => {
  assert.deepEqual((await firstCall({ order: 'NOW juno: build a wall at 5, 5' })).bag, PLATES);
  const r = await firstCall({ order: 'NOW juno: URGENT build a wall at 5, 5' });
  assert.deepEqual([r.did, r.bag], [['model'], []]);
});

test('a run: a call to a far attack out of reach of the loaded turrets does not end the arming walk, one in their reach does', { timeout: 60_000 }, async () => {
  const alerts = [{ type: 'entity_destroyed', name: 'stone-furnace', x: 140, y: 0, tick: T - 10 }], at = (y: number) => firstCall({ walkMs: 5000, alerts, turrets: [{ x: 140, y }] }); // near enough that one with a pistol is called
  const [out, within] = [await at(40), await at(17)];
  assert.deepEqual([out.did.includes('stopped'), out.bag], [false, PLATES]);
  assert.ok(within.did.includes('stopped'), within.did.join());
});

test('a run: a chest on the list of those the owner keeps is not gone to', async () => {
  const far = { 'copper-plate': 3172, 'steel-plate': 684, 'iron-plate': 400 }, chests = [chest(30, 0, far), chest(60, 0, far)];
  assert.equal((await firstCall({ chests })).did[0], 'walk 30,0');
  assert.deepEqual((await firstCall({ chests, kept: ['30,0'] })).did.filter((d) => d.startsWith('walk')), ['walk 60,0']);
});

test('a run: on another surface the duty starts fresh, it does not wait out the ten minutes of the last one', async () => {
  const tries = async (move: boolean) => (await firstCall({ chests: [], calls: 3, at: (n, moveTo) => { if (n === 2 && move) moveTo('vulcanus'); } })).traces.split('"swarm.trip":"arming').length - 1;
  assert.deepEqual([await tries(false), await tries(true)], [1, 2]);
});
