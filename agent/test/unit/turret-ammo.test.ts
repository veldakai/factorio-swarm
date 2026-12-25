// The ammunition duty of the turrets (agent/src/turret-ammo.ts), with fake hands over fake turrets and one chest, on a real board.
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Memory } from '../../../rig/src/memory.ts';
import type { Combat } from '../../../rig/src/combat.ts';
import type { AmmoHands } from '../../../rig/src/routines/turret-ammo.ts';
import { ABSENT_MS, Board } from '../../src/board.ts';
import { Stocks, stockOf, type Stock } from '../../src/stocks.ts';
import { DutyBook, dutyChain } from '../../src/duties.ts';
import { createTracer } from '../../src/trace.ts';
import { Trips } from '../../src/trips.ts';
import { inputStop } from '../../../rig/src/cancel.ts';
import { noteAttackSide } from '../../src/safe-side.ts';
import { ALONE_TILES, CLAIM_KEY, CROWD_TILES, ENEMY_TILES, FIGHT_TILES, GAP_TICKS, GUARD_TILES, HANDFUL, HOT_MS, idleMachine, KEPT_FILE, keptChests, LOOK_TICKS, ORDER_TILES, PIERCING as P, PLAIN as F, RESERVE, ROUND_MS, SAY_MS, SOURCE_MIN, squaresOf, tooMany, turretAmmoDuty, WORM_CLEAR, type KnownNest, type Round, type TurretAmmoOptions } from '../../src/turret-ammo.ts';

type T = { x: number; y: number; kind?: string; n: number };
const CHEST = { x: 5, y: 20 };
const PARTS = [{ name: F, amount: 1 }, { name: 'steel-plate', amount: 1 }, { name: 'copper-plate', amount: 5 }];

function world(o: { turrets: T[]; chest?: number; chestPlain?: number; bag?: Record<string, number>; medium?: boolean; noted?: boolean } ) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'turret-ammo-'));
  const st = { ms: 1_800_000_000_000, tick: 1_000_000, pos: { x: 0, y: 0 }, bag: { ...o.bag } as Record<string, number>, chest: { [P]: o.chest ?? 0, [F]: o.chestPlain ?? 0 } as Record<string, number>, foes: [] as { x: number; y: number }[], alerts: [] as unknown[], enemies: [] as unknown[], visited: [] as string[], walks: 0, interrupt: false, medium: o.medium ?? true, nests: [] as KnownNest[], health: 250, gun: 'submachine-gun' as string | null, magazines: 20 };
  const board = new Board(dir, { now: () => st.ms }), memory = new Memory(), log: Round[] = [];
  const hands = {
    self: async () => ({ position: st.pos, opened: 'none', cursor: null, inventory: Object.entries(st.bag).filter(([, n]) => n > 0).map(([name, count]) => ({ name, count })) }),
    walkTo: async (p: { x: number; y: number }) => { st.walks++; st.pos = { x: p.x, y: p.y }; return { ok: true, position: p }; },
    combat: async () => ({ tick: st.tick, health: st.health, maxHealth: 250, position: st.pos, gun: st.gun, magazines: st.magazines, spare: (st.bag[P] ?? 0) + (st.bag[F] ?? 0), enemies: st.enemies, alerts: st.alerts }) as unknown as Combat,
    // as the real one: it looks round the body, as far as the place and tiles beyond it
    enemyAt: async (p: { x: number; y: number }, tiles: number) => st.foes.some((f) => Math.hypot(f.x - st.pos.x, f.y - st.pos.y) <= tiles + Math.hypot(p.x - st.pos.x, p.y - st.pos.y)),
    crowd: async () => ({ count: 0 }),
    turrets: async () => o.turrets.filter((t) => Math.abs(t.x - st.pos.x) <= 24 && Math.abs(t.y - st.pos.y) <= 13).map(({ x, y }) => ({ x, y })),
    load: async (p: { x: number; y: number }, item: string, count: number) => {
      const t = o.turrets.find((q) => q.x === p.x && q.y === p.y);
      if (!t) return { ok: false, reason: 'not found' };
      st.visited.push(`${t.x} ${item === P ? 'P' : 'F'}`);
      const out: Record<string, number> = {};
      if (t.n && t.kind !== item) {
        if (item === F) return { ok: false, reason: 'holds better: left alone' };
        out[t.kind!] = t.n; st.bag[t.kind!] = (st.bag[t.kind!] ?? 0) + t.n; t.n = 0;
      }
      const moved = Math.max(0, count - t.n);
      t.kind = item; t.n += moved; st.bag[item]! -= moved; st.ms += 2000;
      return { ok: true, moved, came_back: out, turrets: [{ x: t.x, y: t.y, moved, holds: t.n }] };
    },
  } as unknown as AmmoHands;
  const stocks = new Stocks({ agent: 'a', memory, tick: async () => st.tick, now: () => st.ms, board });
  if (o.chest || o.chestPlain) memory.remember('at', 'chest', { name: 'iron-chest', type: 'container', position: CHEST, contents: Object.entries(st.chest).filter(([, n]) => n).map(([name, count]) => ({ name, count })) }, { tick: st.tick - 100, wall: 0 });
  const fetches: string[] = [];
  const opts: TurretAmmoOptions = {
    agent: 'a', hands, memory, board, stocks, tick: async () => st.tick, medium: () => st.medium, nests: () => st.nests, kept: () => keptChests(dir), ingredients: () => PARTS,
    fetch: async (s: Stock, item, howMany) => {
      const n = howMany(st.chest[item]!);
      fetches.push(`${item === P ? 'P' : 'F'} ${n}`);
      st.chest[item]! -= n; st.bag[item] = (st.bag[item] ?? 0) + n;
      await stocks.sync([stockOf(s.name, s, Object.entries(st.chest).map(([name, count]) => ({ name, count })), st.tick)]);
      return { taken: n };
    },
    interrupt: async () => st.interrupt, log: (r) => log.push(r), trouble: () => false, now: () => st.ms,
  };
  const note = (list = o.turrets) => board.turretLooks('a', list.map((t) => ({ x: t.x, y: t.y, ammo: t.n, tick: st.tick - 1000, ...(t.kind ? { kind: t.kind } : {}) })));
  return { st, dir, board, memory, log, fetches, opts, note, turrets: o.turrets, duty: turretAmmoDuty(opts) };
}
const row = (n: number, kind = F, count = 10): T[] => Array.from({ length: n }, (_, i) => ({ x: i * 2, y: 0, kind, n: count }));
/** Turrets of the team with piercing rounds along a way: a body goes there by itself. */
const road = async (w: ReturnType<typeof world>, a: { x: number; y: number }, b: { x: number; y: number }) => {
  const n = Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 30), posts = Array.from({ length: n + 1 }, (_, i) => ({ x: a.x + ((b.x - a.x) * i) / n, y: a.y + ((b.y - a.y) * i) / n + 0.5 }));
  await w.board.turretLooks('b', posts.map((p) => ({ ...p, ammo: 10, kind: P, tick: w.st.tick - 1000 })));
  return posts;
};
/** Damage at a place now, over by the time the duty runs. */
const attack = async (w: ReturnType<typeof world>, x: number, y: number) => {
  await w.board.losses('a', (b) => { b.hot = []; });
  const file = path.join(w.dir, 'board.json'), s = JSON.parse(fs.readFileSync(file, 'utf8'));
  s.raids = [...(s.raids ?? []), { x, y, n: 1, times: [w.st.ms] }];
  fs.writeFileSync(file, JSON.stringify(s));
};

const setAttack = (w: ReturnType<typeof world>, x: number, by: string) => {
  const file = path.join(w.dir, 'board.json'), s = JSON.parse(fs.readFileSync(file, 'utf8'));
  s.attacks = [{ x, y: 0, by, at: w.st.ms, hitLast: w.st.ms }];
  fs.writeFileSync(file, JSON.stringify(s));
};

test('12 plain turrets, 200 piercing in the chest and 20 in the bag: all changed, 100 stay, the plain ones come to the bag', async () => {
  const w = world({ turrets: row(12), chest: 200, bag: { [P]: 20 } });
  await w.note();
  const r = await w.duty();
  assert.ok(w.turrets.every((t) => t.kind === P && t.n === 10));
  assert.deepEqual([w.fetches, w.st.chest[P]! + w.st.bag[P]!, w.st.bag[F]], [['P 100'], RESERVE, 120]);
  assert.match(r!.line, /^Turret ammunition \(done for you\): 12 turrets changed to piercing-rounds-magazine, 120 piercing and 0 plain rounds used, 24 s\.$/);
  assert.deepEqual(w.log, [{ changed: 12, refilled: 0, rounds: 120, plain: 0, seconds: 24, left_alone: 0 }]);
});

test('with the chest alone the 100 for the own guns stay: 10 of 12 are changed', async () => {
  const w = world({ turrets: row(12), chest: 200 });
  await w.note();
  await w.duty();
  assert.deepEqual([w.turrets.filter((t) => t.kind === P).length, w.st.chest[P]], [10, RESERVE]);
});

test('no medium enemy seen: a plain turret stays as it is and a low one gets plain rounds; seen: the low one gets piercing', async () => {
  for (const medium of [false, true]) {
    const w = world({ turrets: [{ x: 0, y: 0, kind: F, n: 10 }, { x: 4, y: 0, kind: F, n: 1 }], chest: 300, chestPlain: 300, medium });
    await w.note();
    await w.duty();
    assert.deepEqual(w.turrets.map((t) => t.kind), medium ? [P, P] : [F, F]);
    assert.equal(w.turrets[1]!.n, 10);
  }
});

test('a source counts from exactly 50 rounds on: two chests of 49 give none, one of 50 does', async () => {
  for (const n of [SOURCE_MIN - 1, SOURCE_MIN]) {
    const w = world({ turrets: row(1), chest: n });
    await w.note();
    const far = [stockOf('iron-chest', { x: 300, y: 300 }, [{ name: P, count: SOURCE_MIN - 1 }], w.st.tick - 5), stockOf('iron-chest', { x: 320, y: 300 }, [{ name: P, count: SOURCE_MIN - 1 }], w.st.tick - 5)];
    await w.board.stocks('b', (b) => { b.list.push(...far); });
    await w.duty();
    assert.equal(w.turrets[0]!.kind, n === SOURCE_MIN ? P : F, String(n));
  }
});

test('where the team was attacked comes first, then the turrets nearest to a nest; an attack counts for 3 hours', async () => {
  const far = [{ x: 200, y: 0, kind: F, n: 10 }], nest = [{ x: -100, y: 0, kind: F, n: 10 }], quiet = [{ x: 100, y: 100, kind: F, n: 10 }];
  for (const [age, first] of [[HOT_MS, 200], [HOT_MS + 1, -100]] as const) {
    const w = world({ turrets: structuredClone([...quiet, ...nest, ...far]), chest: 500 });
    await w.note();
    w.st.nests = [{ x: -100 - ENEMY_TILES - 1, y: 0 }];
    await road(w, { x: -100, y: 0 }, { x: 200, y: 0 });
    await attack(w, 200, 10);
    w.st.ms += age;
    await w.duty();
    assert.deepEqual(w.st.visited, [`${first} P`], String(age));
  }
});

test('a turret of unknown kind is found out at the turret, one known to hold piercing is not walked to', async () => {
  const w = world({ turrets: [{ x: 0, y: 0, kind: P, n: 10 }, { x: 4, y: 0, kind: F, n: 10 }, { x: 8, y: 0, kind: F, n: 10 }], chest: 500 });
  await w.note([w.turrets[0]!, w.turrets[1]!]); // the third is only seen on the screen
  await w.duty();
  assert.deepEqual(w.st.visited, ['4 P', '8 P']);
  w.st.tick += GAP_TICKS;
  assert.equal(await w.duty(), undefined, 'the kinds are on the board now');
});

test('an enemy within 40 tiles of a turret: it is not touched, the others are', async () => {
  const w = world({ turrets: [{ x: 0, y: 0, kind: F, n: 10 }, { x: 10, y: 0, kind: F, n: 10 }], chest: 500 });
  await w.note();
  w.st.foes = [{ x: -ENEMY_TILES, y: 0 }];
  const r = await w.duty();
  assert.deepEqual([w.st.visited, w.turrets[0]!.kind], [['10 P'], F]);
  assert.match(r!.line, /1 left alone with an enemy near/);
});

test('20 turrets and one enemy within 40 tiles of all: at most one walk, all counted, from beside them and from afar', async () => {
  // left: how many a second round still asks about; the others surely stand near the enemy and rest
  for (const [pos, foe, walks, left] of [[{ x: 0, y: 0 }, { x: 19, y: 30 }, 1, 11], [{ x: -200, y: 0 }, { x: 19, y: 30 }, 1, 17], [{ x: 19, y: 10 }, { x: 19, y: 12 }, 0, 0]] as const) {
    const w = world({ turrets: row(20), bag: { [P]: 500 } });
    await w.note();
    w.st.pos = pos;
    w.st.foes = [foe];
    await road(w, { x: -200, y: 0 }, { x: 0, y: 0 });
    await w.duty();
    assert.deepEqual([w.st.walks, w.st.visited, w.log[0]!.left_alone], [walks, [], 20], `from ${pos.x}`);
    w.st.pos = { x: -200, y: 0 }; w.st.tick += 2 * GAP_TICKS;
    await w.duty();
    assert.equal(w.log[1]?.left_alone ?? 0, left, `second round, from ${pos.x}`);
  }
});

test('a new attack or a new loss in the middle of a round ends it before the next turret', async () => {
  const loss = async (w: ReturnType<typeof world>) => { await w.board.losses('b', (book) => { book.list.push({ name: 'gun-turret', kind: 'ammo-turret', x: 9, y: 9, tick: 1, at: w.st.ms } as never); }); };
  const raid = (x: number, by: string) => async (w: ReturnType<typeof world>) => setAttack(w, x, by);
  // near: 60 tiles from the second turret, which the next walk goes to; elsewhere only one that calls this agent ends the round
  for (const [happens, turrets] of [[undefined, 3], [loss, 1], [raid(2 + FIGHT_TILES, 'b'), 1], [raid(5 + FIGHT_TILES, 'b'), 3], [raid(300, 'b'), 3], [raid(300, 'a'), 1]] as const) {
    const w = world({ turrets: row(3), chest: 500 }), load = w.opts.hands.load;
    await w.note();
    w.opts.hands.load = async (...a) => { const r = await load(...a); if (w.st.visited.length === 1) await happens?.(w); return r; };
    await w.duty();
    assert.equal(w.st.visited.length, turrets, happens?.name);
  }
});

test('a round that finds its turrets full is no failure: the next one comes after the plain gap', async () => {
  const start = async (o: Parameters<typeof world>[0], noted: T[]) => { const w = world(o); await w.note(noted); return w; };
  // the kind is not known to the board; then a turret noted as nearly empty that holds piercing rounds
  const a = await start({ turrets: [{ x: 0, y: 0, kind: P, n: 10 }], chest: 500 }, [{ x: 0, y: 0, n: 10 }]);
  const b = await start({ turrets: [{ x: 0, y: 0, kind: P, n: 10 }], bag: { [F]: 100 }, medium: false }, [{ x: 0, y: 0, kind: F, n: 0 }]);
  for (const w of [a, b]) {
    assert.equal(await w.duty(), undefined);
    assert.deepEqual([w.log[0]!.changed + w.log[0]!.refilled, w.log[0]!.full], [0, 1]);
    w.turrets.push({ x: 4, y: 0, kind: F, n: 1 });
    w.st.tick += GAP_TICKS - 1;
    await w.note([w.turrets[1]!]);
    assert.equal(await w.duty(), undefined);
    w.st.tick += 1;
    assert.ok(await w.duty(), 'after exactly the gap');
    assert.equal(w.turrets[1]!.n, 10);
  }
});

test('a turret that is gone is forgotten once its place was seen empty; one the screen still shows is not', async () => {
  for (const stands of [false, true]) {
    const w = world({ turrets: row(1), chest: 500 }), gone = { x: 30, y: 0 };
    await w.note([...w.turrets, { ...gone, kind: F, n: 10 }]);
    if (stands) { const seen = w.opts.hands.turrets; w.opts.hands.turrets = async () => [...(await seen()), gone]; }
    await w.duty();
    assert.equal(w.st.walks, 1);
    assert.equal((await w.board.turretWork('a', HOT_MS)).turrets.some((t) => t.x === gone.x), stands);
    await w.board.turretLooks('b', [{ ...gone, ammo: 10, tick: w.st.tick - 500, kind: F }]); // an older look of a teammate
    w.st.pos = { x: 0, y: 0 }; w.st.ms += 3_600_000; w.st.tick += 16 * GAP_TICKS;
    await w.duty();
    assert.equal(w.st.walks, stands ? 2 : 1);
  }
});

test('an attack, an open loss, an urgent order or a line of the owner comes first', async () => {
  const start = async () => { const w = world({ turrets: row(1), chest: 500 }); await w.note(); return w; };
  const a = await start(); a.st.alerts = [{ type: 'entity_under_attack', name: 'gun-turret', x: 0, y: 0, tick: a.st.tick }];
  const b = await start(); await b.board.losses('b', (book) => { book.list.push({ name: 'gun-turret', kind: 'ammo-turret', x: 9, y: 9, tick: 1, at: b.st.ms } as never); });
  const c = await start(); c.st.interrupt = true;
  for (const w of [a, b, c]) { assert.equal(await w.duty(), undefined); assert.deepEqual([w.st.visited, w.fetches], [[], []]); }
  await b.board.losses('b', (book) => { for (const l of book.list) l.done = true; });
  b.st.tick += GAP_TICKS;
  assert.ok(await b.duty(), 'and when it is closed the round goes');
});

test('one agent at a time; the claim is let go at the end', async () => {
  const w = world({ turrets: row(1), chest: 500 });
  await w.note();
  await w.board.claimFuel('b', [CLAIM_KEY], 60_000);
  assert.equal(await w.duty(), undefined);
  assert.deepEqual(w.fetches, []);
  w.st.ms += 60_001; w.st.tick += GAP_TICKS;
  assert.ok(await w.duty());
  assert.deepEqual(await w.board.claimFuel('b', [CLAIM_KEY], 1000), [CLAIM_KEY]);
});

test('a claim taken over in the middle ends the round', async () => {
  const w = world({ turrets: row(3), chest: 500 });
  await w.note();
  const load = w.opts.hands.load;
  w.opts.hands.load = async (...a) => { const r = await load(...a); w.st.ms += 3 * 60_000; await w.board.claimFuel('b', [CLAIM_KEY], 60_000_000); return r; };
  await w.duty();
  assert.equal(w.st.visited.length, 1);
});

test('the plain rounds that came out fill a quiet low turret afterwards', async () => {
  const w = world({ turrets: [...row(3), { x: 100, y: 0, kind: F, n: 0 }], chest: 500, bag: { [F]: 30 } });
  await road(w, { x: 0, y: 0 }, { x: 100, y: 0 });
  await w.note();
  await attack(w, 0, 0);
  const r = await w.duty();
  assert.deepEqual([w.st.visited, w.turrets[3]!.kind], [['0 P', '2 P', '4 P', '100 F'], F]);
  assert.match(r!.line, /3 turrets changed .*, 1 nearly empty ones filled, 30 piercing and 10 plain/);
});

test('a teammate with the job of loading turrets keeps the low ones; an absent one does not', async () => {
  const w = world({ turrets: [{ x: 0, y: 0, kind: F, n: 0 }], chestPlain: 300, medium: false });
  await w.note();
  await w.board.turretJob('b', true);
  assert.equal(await w.duty(), undefined);
  w.st.ms += ABSENT_MS + 1; w.st.tick += GAP_TICKS;
  await w.note();
  await w.duty();
  assert.deepEqual(w.st.visited, w.turrets[0]!.n ? ['0 F'] : []);
});

test('an agent with an order of its own goes no further than 60 tiles', async () => {
  for (const x of [ORDER_TILES, ORDER_TILES + 1]) {
    const w = world({ turrets: [{ x, y: 0, kind: F, n: 10 }], chest: 500 });
    await w.note();
    await w.board.addPlan('human:o', 'NOW a: build the wall');
    await w.duty();
    assert.equal(w.st.visited.length, x === ORDER_TILES ? 1 : 0, String(x));
  }
});

test('a chest on the kept list gives nothing and does not count; no list keeps none; a broken one stops the duty and is said', async () => {
  const w = world({ turrets: row(1), chest: 500 });
  await w.note();
  assert.deepEqual(keptChests(w.dir), []);
  fs.writeFileSync(path.join(w.dir, KEPT_FILE), JSON.stringify([`${CHEST.x},${CHEST.y}`]));
  await w.duty();
  assert.deepEqual([w.fetches, w.turrets[0]!.kind], [[], F]);
  fs.writeFileSync(path.join(w.dir, KEPT_FILE), '["by the lab"]');
  w.st.tick += 16 * GAP_TICKS;
  assert.match((await w.duty())!.line, /kept-chests\.json cannot be read.*nothing is taken/);
  assert.deepEqual(w.fetches, []);
});

test('under 100 piercing rounds and a machine that stands still: one line with what it lacks, once in 10 minutes; at 100 none', async () => {
  for (const n of [RESERVE - 1, RESERVE]) {
    const w = world({ turrets: [], chest: n });
    w.memory.remember('at', 'm', { name: 'assembling-machine-2', type: 'assembling-machine', position: { x: 3.5, y: 4.5 }, recipe: P, status: 'item_ingredient_shortage', contents: [{ name: F, count: 4 }, { name: 'copper-plate', count: 4 }] }, { tick: w.st.tick - 10, wall: 0 });
    const r = await w.duty();
    if (n === RESERVE) { assert.equal(r, undefined); continue; }
    assert.equal(r!.line, 'Only 99 piercing-rounds-magazine are left, and the assembling-machine-2 at 3.5, 4.5 that makes them stands still (item ingredient shortage): it lacks steel-plate, copper-plate.');
    assert.ok(!r!.line.includes('\n'));
    w.st.tick += GAP_TICKS;
    w.st.ms += SAY_MS - 1;
    assert.equal(await w.duty(), undefined);
    w.st.tick += GAP_TICKS;
    w.st.ms += 1;
    assert.ok(await w.duty());
  }
});

test('a machine at work, or looked at long ago, is not called idle', () => {
  const m = new Memory(), see = (status: string, tick: number) => m.remember('at', 'm', { name: 'assembling-machine-2', type: 'assembling-machine', position: { x: 0, y: 0 }, recipe: P, status }, { tick, wall: 0 });
  see('working', 200_000);
  assert.equal(idleMachine(m, 200_000, PARTS), undefined);
  see('no_power', 200_000);
  assert.match(idleMachine(m, 200_000 + 30 * 3600, PARTS)!, /no power/);
  assert.equal(idleMachine(m, 200_001 + 30 * 3600, PARTS), undefined);
});

test('a round that got nothing done waits longer; a sense that throws ends it and lets the claim go', async () => {
  const w = world({ turrets: row(1), chest: 500 });
  await w.note();
  w.opts.hands.enemyAt = async () => { throw new Error('no character'); };
  assert.equal(await w.duty(), undefined);
  assert.deepEqual([w.st.visited, await w.board.claimFuel('b', [CLAIM_KEY], 1000)], [[], [CLAIM_KEY]]);
});

test('a chest that has given its share: no turret, no line for the model, one in the log', async () => {
  const w = world({ turrets: row(2), chest: 500 });
  await w.note();
  w.opts.fetch = async () => undefined;
  assert.equal(await w.duty(), undefined);
  assert.deepEqual([w.st.visited, w.log.map((r) => r.changed)], [[], [0]]);
});

test('in the chain of the duties it waits while fuel is brought, and inside a task until its minute is over', async () => {
  const w = world({ turrets: row(1), chest: 500 });
  await w.note();
  let fuelled: object | undefined = { line: 'fuelled.', ran: true, ok: true };
  const book = new DutyBook({ agent: 'a', tracer: createTracer({ sink: () => {} }), now: () => w.st.ms });
  const up = dutyChain({ book, fuel: { step: async () => fuelled } as never, turns: [{ name: 'turret ammunition', run: w.duty }], ordered: async () => false });
  assert.equal((await up.step({ boundary: true }))!.line, 'fuelled.');
  assert.deepEqual(w.st.visited, []);
  book.pass();
  fuelled = undefined;
  await up.step({ boundary: false });
  assert.deepEqual(w.st.visited, []);
  w.st.ms += 60_000;
  await up.step({ boundary: false });
  assert.deepEqual(w.st.visited, ['0 P']);
});

test('a chest known to hold 92, last looked into 5 minutes ago, is counted again: it holds 412 by now', async () => {
  for (const age of [LOOK_TICKS - 1, LOOK_TICKS]) {
    const w = world({ turrets: row(12), chest: 92 }), why: string[] = [];
    w.opts.waits = (x) => why.push(x);
    await w.note();
    w.st.chest[P] = 412; w.st.tick += age - 100; // the look was 100 ticks before the start
    await w.duty();
    const seen = age === LOOK_TICKS;
    assert.deepEqual([w.turrets.filter((t) => t.kind === P).length, w.st.chest[P], why], seen ? [12, 292, []] : [0, 412, ['92 piercing rounds known, 100 stay']], String(age));
  }
});

test('a chest that proves emptier than known gives nothing below the 100, and is no failure', async () => {
  const w = world({ turrets: row(12), chest: 300 });
  await w.note();
  w.st.chest[P] = 105; w.st.tick += LOOK_TICKS;
  assert.equal(await w.duty(), undefined);
  assert.deepEqual([w.st.visited, w.st.chest[P]! + (w.st.bag[P] ?? 0)], [[], 105]);
});

test('the place attacked most and last comes first, not the one nearest to a nest', async () => {
  const w = world({ turrets: [{ x: 0, y: 0, kind: F, n: 10 }, { x: 200, y: 0, kind: F, n: 10 }], chest: 500 });
  await w.note();
  await road(w, { x: 0, y: 0 }, { x: 200, y: 0 });
  w.st.nests = [{ x: -60, y: 0 }];
  await attack(w, 0, 0);
  w.st.ms += 2 * 3600_000;
  for (let i = 0; i < 3; i++) { await attack(w, 200, 0); w.st.ms += 300_000; }
  await w.duty();
  assert.deepEqual(w.st.visited, ['200 P']);
});

test('a nest that stands 41 tiles from a turret for good: served from behind; one that is not known there ends the round', async () => {
  for (const known of [true, false]) {
    const w = world({ turrets: [{ x: 0, y: 0, kind: F, n: 10 }, { x: 2, y: 0, kind: F, n: 10 }], chest: 500 }), at: number[] = [];
    await w.note();
    w.st.foes = [{ x: -ENEMY_TILES - 1, y: 0 }];
    if (known) w.st.nests = w.st.foes;
    const load = w.opts.hands.load, walk = w.opts.hands.walkTo;
    w.opts.hands.walkTo = async (p, r = 0, ms) => { const here = w.st.pos, k = Math.hypot(p.x - here.x, p.y - here.y), g = k > r ? (k - r) / k : 0; await walk(p, r, ms); w.st.pos = { x: here.x + (p.x - here.x) * g, y: here.y + (p.y - here.y) * g }; return { ok: true } as never; };
    w.opts.hands.load = async (...a) => { at.push(w.st.pos.x); return load(...a); };
    w.st.pos = { x: -5, y: 0 };
    await w.duty();
    assert.equal(w.turrets.filter((t) => t.kind === P).length, known ? 2 : 0);
    assert.ok(at.every((x) => x > 0), String(at));
  }
});

test('an attack elsewhere, or an alert of one, keeps no round from starting; at the turrets it does, and other turrets are taken', async () => {
  for (const [x, visited] of [[0, ['300 P']], [300, ['0 P']]] as const) {
    const w = world({ turrets: [{ x: 0, y: 0, kind: F, n: 10 }, { x: 300, y: 0, kind: F, n: 10 }], bag: { [P]: 300 } });
    await w.note();
    w.st.pos = { x: 150, y: 0 };
    await road(w, { x: 0, y: 0 }, { x: 300, y: 0 });
    setAttack(w, x, 'b');
    w.st.alerts = [{ type: 'entity_under_attack', name: 'gun-turret', x, y: 0, tick: w.st.tick }];
    await w.duty();
    assert.deepEqual(w.st.visited, visited);
  }
});

test('a teammate at the chest is no failure and nothing to tell: the next try comes after the plain gap', async () => {
  const w = world({ turrets: row(3), chest: 500 }), fetch = w.opts.fetch, notes: unknown[] = [];
  await w.note();
  w.opts.log = (_, d) => notes.push(d.note);
  w.opts.fetch = async () => undefined;
  assert.equal(await w.duty(), undefined);
  assert.match(String(notes[0]), /a teammate is at the chest/);
  w.opts.fetch = fetch;
  w.st.tick += GAP_TICKS;
  assert.ok(await w.duty());
});

test('why no round starts is told once, and the span of a round says where and why turrets were left', async () => {
  const w = world({ turrets: row(3), chest: 500 }), why: string[] = [], details: Record<string, unknown>[] = [];
  w.opts.waits = (x) => why.push(x); w.opts.log = (_, d) => details.push(d);
  await w.note();
  w.st.interrupt = true;
  for (let i = 0; i < 3; i++) { await w.duty(); w.st.tick += GAP_TICKS; }
  assert.deepEqual(why, ['an order or a chat line']);
  w.st.interrupt = false; w.st.foes = [{ x: 0, y: 30 }];
  await w.duty();
  assert.equal(details[0]!.place, '0, 0');
  assert.equal(details[0]!.known, 500);
  assert.match(String(details[0]!.left_why), /^enemy near 0, 0/);
});

test('a chest that holds less than known keeps its 100: only what is above them is taken', async () => {
  const w = world({ turrets: row(12), chest: 300 });
  await w.note();
  w.st.chest[P] = 145;
  await w.duty();
  assert.deepEqual([w.st.chest[P], w.turrets.filter((t) => t.kind === P).length], [RESERVE, 4]);
});

test('a round that has done something ends after a minute', async () => {
  const w = world({ turrets: row(20), bag: { [P]: 500 } }), load = w.opts.hands.load;
  await w.note();
  w.opts.hands.load = async (...a) => { const r = await load(...a); w.st.ms += 3000; return r; }; // 5 s at each turret
  await w.duty();
  assert.equal(w.log[0]!.changed, ROUND_MS / 5000);
});

/** The walks of the fake end where the real ones do: the given tiles short of the place. near: how near the body came to p on its straight ways. */
function walker(w: ReturnType<typeof world>, p: { x: number; y: number }) {
  const r = { near: Infinity };
  w.opts.hands.walkTo = async (to, short = 0) => {
    const a = w.st.pos, k = Math.hypot(to.x - a.x, to.y - a.y), g = k > short ? (k - short) / k : 0, b = { x: a.x + (to.x - a.x) * g, y: a.y + (to.y - a.y) * g };
    for (let i = 0; i <= 400; i++) r.near = Math.min(r.near, Math.hypot(a.x + ((b.x - a.x) * i) / 400 - p.x, a.y + ((b.y - a.y) * i) / 400 - p.y));
    w.st.walks++; w.st.pos = b;
    return { ok: true, position: b } as never;
  };
  return r;
}

test('a turret is left alone when the place behind it is in reach of a worm: a behemoth to 48 tiles from it, a big one or an unknown one never', async () => {
  for (const [name, reach, tiles, served] of [['behemoth-worm-turret', 48, 41, false], ['behemoth-worm-turret', 48, 43, false], ['behemoth-worm-turret', 48, 48, false], ['behemoth-worm-turret', 48, 49, true],
    ['big-worm-turret', 38, 41, true], [undefined, 38, 41, true]] as const) {
    const w = world({ turrets: [{ x: 0, y: 0, kind: F, n: 10 }], bag: { [P]: 300 } }), worm = { x: -tiles, y: 0, worm: true, ...(name ? { name } : {}) }, seen = walker(w, worm);
    await w.note();
    w.st.nests = w.st.foes = [worm]; w.st.pos = { x: 60, y: 0 };
    await w.duty();
    const what = `${name} ${tiles}`;
    assert.equal(w.turrets[0]!.kind, served ? P : F, what);
    assert.equal(w.st.walks, served ? 1 : 0, what);
    if (served) assert.ok(seen.near > reach + WORM_CLEAR, `${what}: ${seen.near}`);
  }
});

test('a turret is left alone when the way to it lies in reach of a worm; one of an unknown kind counts as a big one', async () => {
  for (const [name, reach] of [['behemoth-worm-turret', 48], ['big-worm-turret', 38], ['small-worm-turret', 25], [undefined, 38]] as const) for (const off of [WORM_CLEAR, WORM_CLEAR + 1]) {
    const w = world({ turrets: [{ x: 0, y: 0, kind: F, n: 10 }], bag: { [P]: 300 } });
    await w.note();
    await road(w, { x: 0, y: 0 }, { x: 200, y: 0 });
    w.st.nests = [{ x: 100, y: reach + off, worm: true, ...(name ? { name } : {}) }]; w.st.pos = { x: 200, y: 0 };
    await w.duty();
    assert.deepEqual([w.turrets[0]!.kind, w.st.walks], off > WORM_CLEAR ? [P, 1] : [F, 0], `${name} ${off}`);
  }
});

test('the body stands behind the turret, seen from where attacks came, else from the nearest nest, however far; with neither it goes the short way', async () => {
  const stand = async (o: { attack?: { x: number; y: number }; nest?: { x: number; y: number }; from?: { x: number; y: number } }) => {
    const w = world({ turrets: [{ x: 0, y: 0, kind: F, n: 10 }], bag: { [P]: 300 } });
    await w.note();
    if (o.attack) noteAttackSide(w.memory, { tick: w.st.tick, enemies: [], alerts: [{ type: 'entity_under_attack', name: 'gun-turret', ...o.attack, tick: w.st.tick }] });
    // the memory of attacks goes by the real clock
    w.st.ms = Date.now();
    await w.note();
    w.st.nests = o.nest ? [o.nest] : []; w.st.pos = o.from ?? { x: 0, y: 20 };
    await w.duty();
    assert.equal(w.turrets[0]!.kind, P);
    return { x: Math.round(w.st.pos.x), y: Math.round(w.st.pos.y) };
  };
  assert.deepEqual(await stand({ attack: { x: 40, y: 0 } }), { x: -4, y: 0 });
  assert.deepEqual(await stand({ nest: { x: 0, y: 200 } }), { x: 0, y: -4 });
  assert.deepEqual(await stand({ attack: { x: 40, y: 0 }, nest: { x: 0, y: 200 } }), { x: -4, y: 0 }, 'what was seen counts more');
  assert.deepEqual(await stand({ attack: { x: 40, y: 0 }, from: { x: 5, y: 0 } }), { x: -4, y: 0 }, 'near enough, but on the wrong side');
  assert.deepEqual(await stand({ attack: { x: 40, y: 0 }, from: { x: -5, y: 0 } }), { x: -5, y: 0 }, 'behind it already');
  assert.deepEqual(await stand({}), { x: 0, y: 0 });
});

test('no rounds are fetched for a turret in reach of a worm from every side', async () => {
  const w = world({ turrets: [{ x: 0, y: 0, kind: F, n: 10 }], chest: 500 });
  await w.note();
  w.st.nests = [{ x: 0, y: -43, worm: true, name: 'behemoth-worm-turret' }]; w.st.pos = { x: 0, y: 40 };
  await w.duty();
  assert.deepEqual([w.fetches, w.st.walks], [[], 0]);
});

test('a walk that goes round something and ends in reach of a worm: the turret is not touched', async () => {
  const w = world({ turrets: [{ x: 0, y: 0, kind: F, n: 10 }], bag: { [P]: 300 } });
  await w.note();
  w.st.nests = [{ x: 0, y: -53, worm: true, name: 'behemoth-worm-turret' }]; w.st.pos = { x: 0, y: 60 };
  w.opts.hands.walkTo = async () => { w.st.walks++; w.st.pos = { x: 0, y: -2 }; return { ok: true } as never; };
  await w.duty();
  assert.deepEqual([w.st.walks, w.st.visited], [1, []]);
});

type Spot = { x: number; y: number };
const far = (a: Spot, b: Spot) => Math.hypot(a.x - b.x, a.y - b.y);
/**
 * The fake walks step by step (10 tiles/s) and can be stopped, and a group stands at p: on the screen from 13 tiles, as a client in the
 * background shows it, on the minimap from farther. move: where the group is after a step of the body; undefined: nowhere yet. track: where
 * the body was, and how far from the group.
 */
function group(w: ReturnType<typeof world>, p: Spot | undefined, count = 60, move: (p: Spot | undefined, body: Spot, step: number) => Spot | undefined = (p) => p) {
  const track: (Spot & { off: number })[] = [], off = () => (p ? far(p, w.st.pos) : Infinity), combat = w.opts.hands.combat;
  w.opts.watchMs = 0;
  w.opts.hands.combat = async () => ({ ...(await combat()), turrets: [], enemies: off() <= 13 ? [{ name: 'medium-biter', kind: 'unit', count, nearest: p, distance: off() }] : [] }) as never;
  w.opts.hands.crowd = async (tiles) => (p && off() <= tiles ? { count, nearest: p } : { count: 0 });
  w.opts.hands.walkTo = async (to, short = 0) => {
    w.st.walks++;
    for (;;) {
      const a = w.st.pos, k = far(to, a);
      if (k <= short + 0.01) return { ok: true, position: a } as never;
      await new Promise((r) => setTimeout(r, 2));
      const why = inputStop();
      if (why) return { ok: false, reason: why.message } as never;
      const g = Math.min(1, 2 / k, Math.max(0.001, (k - short) / k));
      w.st.pos = { x: a.x + (to.x - a.x) * g, y: a.y + (to.y - a.y) * g }; w.st.ms += 200;
      p = move(p, w.st.pos, track.length);
      track.push({ ...w.st.pos, off: off() });
    }
  };
  return track;
}
const JUNO = { x: -324, y: 150 }, FAR = { x: -18, y: -78 }, HORDE = { x: -134, y: -7 };

test('380 tiles over land where nothing of the team stands: no round starts, for the turret or for the chest', async () => {
  const w = world({ turrets: [{ ...FAR, kind: F, n: 10 }], bag: { [P]: 300 } }), track = group(w, HORDE);
  await w.note(); await attack(w, FAR.x, FAR.y);
  w.st.pos = JUNO;
  await w.duty();
  assert.deepEqual([w.st.walks, w.st.pos, track], [0, JUNO, []]);
  const c = world({ turrets: [{ x: JUNO.x + 10, y: JUNO.y, kind: F, n: 10 }], chest: 500 });
  await c.note();
  c.st.pos = JUNO;
  await c.duty();
  assert.deepEqual([c.st.walks, c.fetches], [0, []]);
});

test('an outpost 150 tiles beyond the line gets its rounds over open land, by an agent with 60 magazines of its own, good armour and ten quiet minutes; else it is said what is missing', async () => {
  const LINE = [0, 12, 24, 36], out = Array.from({ length: 49 }, (_, i): T => ({ x: 190 + (i % 7) * 4, y: Math.floor(i / 7) * 4, kind: F, n: 10 }));
  const run = async (o: { armour?: string; own?: number; enemy?: boolean }) => {
    const w = world({ turrets: out.map((t) => ({ ...t })), bag: { [P]: 300, [F]: (o.own ?? 60) - 20 } }), waits: string[] = [], combat = w.opts.hands.combat;
    w.opts.hands.combat = async () => ({ ...await combat(), tick: w.st.tick, armour: o.armour ?? null }) as unknown as Combat;
    await w.note();
    await w.board.turretLooks('b', LINE.flatMap((x) => [0, 20].map((y) => ({ x, y, ammo: 10, kind: P, tick: 1 }))));
    const loaded = async () => (await w.board.turretWork('a', HOT_MS)).turrets.filter((t) => t.ammo > 0).map(({ x, y }) => ({ x, y }));
    const trips = new Trips({ agent: 'a', tracer: createTracer({ sink: () => {} }), hands: {}, now: () => w.st.ms, read: w.opts.hands.combat, turrets: loaded, leash: Infinity, nests: () => [{ x: 100, y: 120 }] });
    if (o.enemy) { trips.note({ tick: 1, alerts: [], enemies: [{ name: 'small-biter', kind: 'unit', count: 1, nearest: { x: 110, y: 20 } }] } as never); w.st.ms += 9 * 60_000; }
    trips.guard(w.opts.hands);
    await trips.run('turret ammunition', turretAmmoDuty({ ...w.opts, crossing: () => trips.crossing(), delivers: (n) => trips.delivers(n), waits: (why) => waits.push(why) }));
    return { changed: w.turrets.filter((t) => t.kind === P).length, walks: w.st.walks, waits };
  };
  const good = await run({ armour: 'heavy-armor' });
  assert.ok(good.changed >= 10, JSON.stringify(good));
  // of the 300 piercing in the bag 200 at most are for the turrets: 100 stay its own
  for (const [o, lacks] of [[{ armour: 'light-armor' }, /missing for the way: heavy armour or better \(you wear light-armor\)$/], [{ armour: 'heavy-armor', enemy: true }, /missing for the way: ten quiet minutes on the way \(enemies at 110, 20 9 min ago\)$/]] as const) {
    const bad = await run(o);
    assert.deepEqual([bad.changed, bad.walks], [0, 0]);
    assert.match(bad.waits.at(-1)!, lacks);
  }
});

/** Four agents without armour, 12 turrets with n magazines 350 tiles off, and near ones they can serve; every minute each has its turn. */
async function outpost(o: { kind: string; n?: number; near?: number; minutes: number; restart?: boolean; loader?: boolean }) {
  const far12 = Array.from({ length: 12 }, (_, i): T => ({ x: 350 + (i % 4) * 9, y: Math.floor(i / 4) * 9, kind: o.kind, n: o.n ?? 0 }));
  const w = world({ turrets: [...far12, ...Array.from({ length: o.near ?? 0 }, (_, i): T => ({ x: (i % 20) * 3, y: 10 + Math.floor(i / 20) * 3, kind: F, n: 10 }))], bag: { [P]: 2600, [F]: 20 } });
  const names = ['a', 'b', 'c', 'd'], waits: string[] = [], details: Record<string, string | number>[] = [], lines: string[] = [], combat = w.opts.hands.combat;
  w.opts.hands.combat = async () => ({ ...await combat(), tick: w.st.tick, armour: null }) as unknown as Combat;
  const make = (agent: string, memory: Memory) => {
    const loaded = async () => (await w.board.turretWork(agent, HOT_MS)).turrets.filter((t) => t.ammo > 0).map(({ x, y }) => ({ x, y }));
    const trips = new Trips({ agent, tracer: createTracer({ sink: () => {} }), hands: {}, now: () => w.st.ms, read: w.opts.hands.combat, turrets: loaded, nests: () => [{ x: 200, y: 120 }] });
    return { memory, duty: turretAmmoDuty({ ...w.opts, agent, memory, stocks: new Stocks({ agent, memory, tick: w.opts.tick, now: () => w.st.ms, board: w.board }), crossing: () => trips.crossing(), delivers: (n) => trips.delivers(n), waits: (why) => waits.push(why), log: (_, d) => details.push(d) }) };
  };
  await w.note();
  let agents = names.map((n) => make(n, new Memory()));
  for (let m = 0; m < o.minutes; m++) {
    if (o.restart && m === 30) agents = names.map((n, i) => { const memory = new Memory(); memory.restore(agents[i]!.memory.snapshot()); return make(n, memory); });
    for (const [i, a] of agents.entries()) { w.st.pos = { x: i * 8, y: 5 }; const r = await a.duty(); if (r) lines.push(r.line); }
    const s = w.st.ms; w.st.ms = Math.max(s, 1_800_000_000_000 + (m + 1) * 60_000); w.st.tick = 1_000_000 + Math.round((w.st.ms - 1_800_000_000_000) * 0.06);
  }
  const messages = (JSON.parse(fs.readFileSync(path.join(w.dir, 'board.json'), 'utf8')).messages as { from: string; to: string; text: string; quiet?: boolean }[]).filter((m) => /open land/.test(m.text));
  return { messages, waits, details, lines, served: w.turrets.slice(12).filter((t) => t.kind === P).length };
}

test('12 empty turrets 350 tiles off and four agents without armour, 4 hours: the team is told once an hour, whatever rounds they held, also when others are served', async () => {
  for (const kind of [F, P]) for (const near of [0, 200]) {
    const r = await outpost({ kind, near, minutes: 240 }), what = `${kind}, ${near} near`;
    assert.ok(r.messages.length >= 1 && r.messages.length <= 4, `${what}: ${r.messages.length}`);
    const m = r.messages[0]!;
    assert.deepEqual([m.to, m.quiet], ['all', true]);
    assert.match(m.text, /^12 gun turrets near 350, 0 have few or no magazines left \(12 empty when last looked at\)\. I cannot bring any over the open land there; missing: heavy armour or better \(I wear none\)\.$/, what);
    assert.ok(r.lines.some((l) => l.includes(m.text)), 'its own model reads it too');
    if (near) assert.ok(r.lines.some((l) => /turrets changed to/.test(l) && l.includes(m.text)), 'told by the very round that served the others');
    if (near) assert.ok(r.served >= 150 && r.details.some((d) => /^open land to 350, 0, missing for the way: heavy armour/.test(String(d.open_land))), `${what}: ${r.served}`);
    else assert.match(r.waits.at(-1)!, /^open land to 350, 0, missing for the way: heavy armour/, what);
  }
});

test('turrets with 2 magazines behind open land are told of, with 3 not; a restart within the hour says nothing again', async () => {
  assert.match((await outpost({ kind: P, n: 2, minutes: 3 })).messages[0]!.text, /\(0 empty when last looked at\)/);
  assert.equal((await outpost({ kind: P, n: 3, minutes: 3 })).messages.length, 0);
  assert.equal((await outpost({ kind: P, minutes: 59, restart: true })).messages.length, 1);
});

test('two turrets of one place share a square of it, two places never do', () => {
  const shares = (a: { x: number; y: number }, b: { x: number; y: number }) => squaresOf([a]).some((s) => squaresOf([b]).includes(s));
  for (let x = -100; x <= 100; x += 7) for (const [dx, dy, yes] of [[40, 0, true], [28, 28, true], [81, 0, false], [0, 81, false]] as const) assert.equal(shares({ x, y: x / 3 }, { x: x + dx, y: x / 3 + dy }), yes, `${x} ${dx},${dy}`);
});

test('how far a body goes by itself: 80 tiles anywhere, farther only with a loaded turret of the team within 40 tiles all along', async () => {
  for (const [x, posts, goes] of [[ALONE_TILES, [], true], [ALONE_TILES + 1, [], false], [3 * GUARD_TILES, [GUARD_TILES], true], [3 * GUARD_TILES + 20, [GUARD_TILES], false]] as const) {
    const w = world({ turrets: [{ x, y: 0, kind: F, n: 10 }], bag: { [P]: 300 } });
    await w.note();
    await w.board.turretLooks('b', posts.map((p) => ({ x: p, y: 0, ammo: 10, kind: P, tick: 1 })));
    await w.duty();
    assert.equal(w.st.visited.length, goes ? 1 : 0, String(x));
  }
});

test('poles, belts, chests, empty turrets, turrets nobody looked into and destroyed ones cover no long way; loaded turrets do', async () => {
  for (const what of ['things', 'empty', 'unknown', 'destroyed', 'loaded'] as const) {
    const w = world({ turrets: [{ x: 200, y: 0, kind: F, n: 10 }], bag: { [P]: 300 } }), posts = [0, 30, 60, 90, 120, 150, 180].map((x) => ({ x, y: 5 }));
    await w.note();
    if (what === 'things') {
      for (const [i, position] of posts.entries()) w.memory.remember('placed', `p${i}`, { name: ['medium-electric-pole', 'transport-belt', 'gun-turret'][i % 3], position }, { tick: 1, wall: 0 });
      await w.board.stocks('b', (b) => { b.list.push(...posts.map((p) => stockOf('iron-chest', p, [{ name: 'coal', count: 5 }], w.st.tick - 5))); });
    } else if (what === 'unknown') w.opts.hands.turrets = async () => posts;
    else await w.board.turretLooks('b', posts.map((p) => ({ ...p, ammo: what === 'empty' ? 0 : 10, kind: P, tick: 1, ...(what === 'destroyed' ? { dead: true } : {}) })));
    await attack(w, 200, 0); // the place the round would go to first
    await w.duty();
    assert.equal(w.st.visited.includes('200 P'), what === 'loaded', what);
    if (what !== 'loaded') assert.ok(w.st.pos.x <= ALONE_TILES, what);
  }
});

test('a hurt body, one without a gun or with fewer than 10 magazines for it starts no round', async () => {
  for (const [set, why] of [[{ health: 124.9 }, 'under half health'], [{ health: 125 }], [{ gun: null }, 'no gun'], [{ magazines: 9 }, 'too few magazines for the gun'], [{ magazines: 10 }], [{ magazines: 0, spare: 10 }]] as const) {
    const w = world({ turrets: row(1), chest: 500, bag: { [F]: 'spare' in set! ? set.spare : 0 } }), said: string[] = [];
    await w.note();
    Object.assign(w.st, set);
    w.opts.waits = (x) => said.push(x);
    await w.duty();
    assert.deepEqual([w.st.visited.length, w.fetches.length, said], why ? [0, 0, [why]] : [1, 1, []], JSON.stringify(set));
  }
});

test('a crowd only the minimap shows, behind, beside or ahead of the body: it runs away from it, to the loaded turrets on the other side', async () => {
  // the way goes from 0 to 70; turrets stand on the side of the group and on the other, and the group comes up when the body is at 30
  for (const [side, crowd, safe, wrong] of [['behind', { x: -10, y: 0 }, { x: 60, y: 0 }, { x: 10, y: 0 }], ['beside', { x: 30, y: -40 }, { x: 30, y: 30 }, { x: 30, y: -20 }], ['beside', { x: 30, y: 40 }, { x: 30, y: -30 }, { x: 30, y: 20 }], ['ahead', { x: 70, y: 0 }, { x: 0, y: 0 }, { x: 50, y: 0 }]] as const) {
    const w = world({ turrets: [{ x: 70, y: 0, kind: F, n: 10 }], bag: { [P]: 300 } }), track = group(w, undefined, 60, (p, body) => p ?? (body.x >= 30 ? crowd : undefined));
    await w.note();
    await w.board.turretLooks('b', [safe, wrong].map((p) => ({ ...p, ammo: 10, kind: P, tick: 1 })));
    await w.duty();
    const seen = track.findIndex((q) => q.off < Infinity), what = `${side} ${JSON.stringify(w.st.pos)}`;
    assert.ok(track.slice(seen + 4).every((q, i) => q.off >= track[seen + 3 + i]!.off - 0.01), `${what}: never nearer to it`);
    assert.ok(far(w.st.pos, safe) <= 11, what);
    assert.deepEqual(w.st.visited, [], what);
  }
});

test('the flight is watched: the crowd cuts off the turrets it runs to, so it takes others', async () => {
  const near = { x: 0, y: 50 }, other = { x: -50, y: -10 };
  for (const cuts of [false, true]) {
    const w = world({ turrets: [{ x: 70, y: 0, kind: F, n: 10 }], bag: { [P]: 300 } });
    // it comes up north of the body, which runs south; then it runs round and stands before the turrets there
    group(w, undefined, 60, (p, body) => (!p ? (body.x >= 10 ? { x: 10, y: -45 } : undefined) : cuts && body.y >= 12 ? { x: 20, y: 45 } : p));
    await w.note();
    await w.board.turretLooks('b', [near, other].map((p) => ({ ...p, ammo: 10, kind: P, tick: 1 })));
    await w.duty();
    assert.ok(far(w.st.pos, cuts ? other : near) <= 11, `${cuts} ${JSON.stringify(w.st.pos)}`);
  }
});

test('no loaded turret to reach: it runs away as long as the crowd is near, then stops; self-defence or a stop of the call ends the flight', async () => {
  for (const ends of ['lost', 'follows', 'trouble', 'stop'] as const) {
    const w = world({ turrets: [{ x: 70, y: 0, kind: F, n: 0 }], bag: { [P]: 300 } }), ctl = new AbortController();
    let fight = false, fled = 0;
    const track = group(w, undefined, 60, (p, body) => {
      if (!p) return body.x >= 20 ? { x: 65, y: 0 } : undefined;
      if (++fled === 10) { if (ends === 'trouble') { fight = true; ctl.abort(); } if (ends === 'stop') ctl.abort(); }
      const k = far(p, body), step = ends === 'lost' ? 0 : 1.9; // it follows a little slower than the body runs
      return { x: p.x + ((body.x - p.x) * step) / k, y: p.y + ((body.y - p.y) * step) / k };
    });
    w.opts.trouble = () => fight;
    await w.note();
    await w.duty(ctl.signal);
    const seen = track.findIndex((q) => q.off < Infinity), n = track.length - seen;
    assert.ok(track.slice(seen + 4).every((q, i) => q.off >= track[seen + 3 + i]!.off - 0.01), ends);
    if (ends === 'lost') assert.ok(track.at(-1)!.off > CROWD_TILES && n < 60, `${n} ${track.at(-1)!.off}`);
    else if (ends === 'follows') assert.ok(n > 60 && n <= 170, String(n)); // 30 s at most
    else assert.ok(n <= 14, `${ends} ${n}`);
    assert.deepEqual(w.st.visited, []);
  }
});

test('under an order the time of the duties runs out in the middle of a flight: it still ends at its place, and the line says where the body stands', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  let on = true;
  void (async () => { while (on) { await new Promise((r) => setImmediate(r)); if (on) mock.timers.tick(200); } })(); // a step of the body: 200 ms
  try {
    for (const [cut, stop] of [['time', false], ['stop', true]] as const) {
      const w = world({ turrets: [{ x: 70, y: 0, kind: F, n: 10 }], bag: { [P]: 300 } }), ctl = new AbortController(), book = new DutyBook({ agent: 'a', tracer: createTracer({ sink: () => {} }), now: () => w.st.ms });
      let seen = 0, held = false;
      group(w, undefined, 60, (p, body) => { held ||= book.held(); if (p && stop && ++seen === 5) ctl.abort(); return p ?? (body.x >= 30 ? { x: 70, y: 0 } : undefined); });
      w.opts.flight = () => book.hold();
      await w.note();
      await w.board.turretLooks('b', [{ x: 0, y: 0, ammo: 10, kind: P, tick: 1 }]);
      book.count('earlier', w.st.ms - 39_000, true, true); // 5 s are left: 3 for the way there, more than 3 for the way back
      const from = w.st.ms, r = await dutyChain({ book, fuel: { step: async () => undefined } as never, turns: [{ name: 'turret ammunition', run: w.duty }], ordered: async () => true }).step({ signal: ctl.signal });
      const at = w.st.pos, line = r?.line ?? '';
      assert.ok(held && !book.held(), cut);
      if (stop) { assert.ok(at.x > 5, JSON.stringify(at)); assert.match(line, new RegExp(`the way back was broken off at ${Math.round(at.x)}, ${Math.round(at.y)}\\b`)); continue; }
      assert.ok(w.st.ms - from > 5000, String(w.st.ms - from));
      assert.ok(far(at, { x: 0, y: 0 }) <= 11, JSON.stringify(at));
      assert.match(line, new RegExp(`went back to ${Math.round(at.x)}, ${Math.round(at.y)}\\b`));
    }
  } finally { on = false; mock.timers.reset(); }
});

test('a crowd on the way ends the walk; the round and the next ones leave that way', async () => {
  const w = world({ turrets: [{ ...FAR, kind: F, n: 10 }, { x: 30, y: -100, kind: F, n: 10 }], bag: { [P]: 300 } }), track = group(w, HORDE);
  await w.note(); await attack(w, FAR.x, FAR.y);
  const posts = await road(w, JUNO, FAR);
  w.st.pos = JUNO;
  const r = await w.duty();
  assert.ok(Math.min(...track.map((p) => p.off)) > 50, 'it did not walk on');
  assert.ok(Math.min(...posts.map((p) => far(p, w.st.pos))) <= 11, JSON.stringify(w.st.pos));
  assert.deepEqual([w.st.walks, w.st.visited], [2, []]);
  assert.match(r!.line, /enemies in sight near -134, -7: went back to/);
  w.st.pos = JUNO; w.st.ms += 5 * 60_000; w.st.tick += 16 * GAP_TICKS;
  await w.duty();
  assert.equal(w.st.walks, 2);
});

test('a group in sight on the way to the chest ends that too', async () => {
  const w = world({ turrets: row(3), chest: 500 }), track = group(w, { x: 5, y: 70 });
  await w.note();
  w.opts.fetch = async (s, _i, _n, p) => { for (let i = 0; i < 1000 && !p.signal!.aborted; i++) { await new Promise((r) => setTimeout(r, 2)); w.st.pos = { x: 0, y: Math.min(CHEST.y, w.st.pos.y + 1) }; } return undefined; };
  await w.duty();
  assert.deepEqual([w.st.walks, w.st.visited], [1, []]);
  assert.ok(track.length > 0 && w.st.pos.y <= 2, JSON.stringify(w.st.pos)); // back by the turrets
});

test('nests the team knows are no crowd on the minimap; one round the body before it set out: no turret, away from it', async () => {
  for (const [known, extra, walks] of [[9, HANDFUL, 1], [9, HANDFUL + 1, 0], [0, 9, 0]] as const) {
    const w = world({ turrets: [{ x: 60, y: 0, kind: F, n: 10 }], bag: { [P]: 300 } });
    group(w, undefined);
    w.opts.hands.crowd = async (tiles) => ({ count: extra + w.st.nests.filter((n) => far(n, w.st.pos) <= tiles).length, nearest: { x: 20, y: -20 } });
    await w.note();
    w.st.nests = Array.from({ length: known }, (_, i) => ({ x: i, y: -30, worm: false }));
    await w.duty();
    assert.equal(w.st.visited.length, walks, `${known} ${extra}`);
    if (!walks) assert.ok(far(w.st.pos, { x: 20, y: -20 }) > CROWD_TILES, JSON.stringify(w.st.pos));
  }
});

test('what ends a walk: more than 5 that move, or one big one; worms and nests do not', () => {
  const see = (name: string, count: number, kind = 'unit') => tooMany({ health: 250, position: { x: 0, y: 0 }, enemies: [{ name, kind, count, nearest: { x: 9, y: 0 }, distance: 9 }] } as unknown as Combat);
  assert.deepEqual([see('small-biter', HANDFUL), see('small-biter', HANDFUL + 1), see('big-biter', 1), see('big-worm-turret', 9, 'turret')], [undefined, { x: 9, y: 0 }, { x: 9, y: 0 }, undefined]);
});

/** Lets the duties run for so many minutes, each once a minute; the minutes at which the chest was gone to. */
async function idle(w: ReturnType<typeof world>, minutes: number, duties = [w.duty]) {
  const at: number[] = [], start = w.st.tick;
  for (let m = 0; m < minutes; m++, w.st.tick += 3600, w.st.ms += 60_000) for (const duty of duties) {
    const n = w.fetches.length;
    await duty();
    if (w.fetches.length > n) at.push((w.st.tick - start) / 3600);
    w.st.pos = { x: 0, y: 0 };
  }
  return at;
}

test('a chest that is never refilled is gone to at most 3 times in an hour, by one agent or by three', async () => {
  for (const [chest, team] of [[92, 1], [130, 1], [300, 1], [92, 3]] as const) {
    const w = world({ turrets: row(60), chest });
    await w.note();
    const at = await idle(w, 60, [w.duty, ...['b', 'c'].slice(0, team - 1).map((agent) => turretAmmoDuty({ ...w.opts, agent }))]);
    assert.ok(at.length >= 2 && at.length <= 3, `${chest}, ${team}: ${at}`);
  }
});

test('with nothing to give by what is known only a chest that is due is gone to, not a nearer one', async () => {
  const w = world({ turrets: row(60), chest: 55 }), gone: number[] = [], fetch = w.opts.fetch;
  await w.note();
  await w.board.stocks('b', (b) => { b.list.push(stockOf('iron-chest', { x: 60, y: 20 }, [{ name: P, count: 30 }], w.st.tick - LOOK_TICKS)); });
  w.opts.fetch = async (s, ...a) => { gone.push(s.x); return fetch(s, ...a); };
  await w.duty();
  assert.deepEqual(gone, [60]);
});

test('the looks at a chest start again at 5 minutes when it had filled, when a teammate notes more, and in a new process; else 40', async () => {
  // three looks in vain: the next one is due 40 minutes after the last
  const start = async () => { const w = world({ turrets: row(60), chest: 92 }); await w.note(); assert.equal((await idle(w, 38)).length, 3); return w; };
  const same = await start(), [next] = await idle(same, 60);
  assert.ok(next! >= 30, String(next));
  const filled = await start();
  filled.st.chest[P] = 99; // more than known, nothing to give yet
  const at = await idle(filled, 60);
  assert.ok(at[0]! >= 30 && at[1]! - at[0]! <= 7, String(at));
  const told = await start();
  told.st.chest[P] = 95;
  await told.board.stocks('b', (b) => { b.list = [stockOf('iron-chest', CHEST, [{ name: P, count: 95 }], told.st.tick)]; });
  assert.ok((await idle(told, 60))[0]! <= 7);
  const fresh = await start();
  assert.ok((await idle(fresh, 60, [turretAmmoDuty(fresh.opts)]))[0]! <= 7);
});

test('a trip that loaded turrets is one load in the ledger of the team', async () => {
  const w = world({ turrets: row(3), chest: 300 });
  await w.note();
  await w.duty();
  const { cells } = JSON.parse(fs.readFileSync(path.join(w.dir, 'board.json'), 'utf8')).carry as { cells: { item: string; to: string; rows: number[][] }[] };
  assert.deepEqual(cells.map((c) => [c.item, c.to, c.rows[0]!.slice(1)]), [[P, 'gun-turret', [1, 30, 6]]]);
});

test('a turret that refused the rounds is shared: no agent walks to it again before it may have fired', async () => {
  const w = world({ turrets: [{ x: 0, y: 0, kind: F, n: 1 }], chestPlain: 300, bag: { [F]: 60 }, medium: false });
  await w.note();
  w.opts.hands.load = (async () => { w.st.visited.push('0'); return { ok: false, reason: 'nothing moved (full, or it does not take this item)', moved: 0 }; }) as unknown as AmmoHands['load'];
  await turretAmmoDuty(w.opts)();
  assert.equal(w.st.visited.length, 1);
  w.st.tick += 10 * GAP_TICKS;
  await turretAmmoDuty({ ...w.opts, agent: 'b' })(); // another agent, a process of its own
  assert.equal(w.st.visited.length, 1);
  await w.board.attackLook('b', [{ x: 5, y: 0, name: 'gun-turret', type: 'turret_fire', tick: w.st.tick }], { x: 200, y: 0, alive: true, armed: true });
  w.st.ms += HOT_MS / 10; w.st.tick += 10 * GAP_TICKS;
  await w.board.turretLooks('b', [{ x: 0, y: 0, ammo: 1, kind: F, tick: w.st.tick }]);
  await turretAmmoDuty({ ...w.opts, agent: 'c' })();
  assert.equal(w.st.visited.length, 2);
});

test('turrets a trip may not go to are not ranked: a low one 90 tiles off is served behind two hot groups far off', async () => {
  const w = world({ turrets: [{ x: 300, y: 0, kind: F, n: 1 }, { x: 0, y: 300, kind: F, n: 1 }, { x: 90, y: 0, kind: F, n: 1 }], chest: 300 });
  await w.note();
  await attack(w, 300, 0);
  await attack(w, 0, 300);
  const trips = new Trips({ agent: 'a', tracer: createTracer({ sink: () => {} }), hands: {}, read: () => w.opts.hands.combat(), now: () => w.st.ms });
  trips.guard(w.opts.hands);
  await trips.run('turret ammunition', turretAmmoDuty({ ...w.opts, crossing: async () => () => undefined, may: (list) => trips.may(list) }));
  assert.deepEqual(w.turrets.map((t) => t.kind), [F, F, P]);
});
