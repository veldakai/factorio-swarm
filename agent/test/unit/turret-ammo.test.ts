// The ammunition duty of the turrets (agent/src/turret-ammo.ts), with fake hands over fake turrets and one chest, on a real board.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Memory } from '../../../rig/src/memory.ts';
import type { Combat } from '../../../rig/src/combat.ts';
import type { AmmoHands } from '../../../rig/src/routines/turret-ammo.ts';
import { ABSENT_MS, Board } from '../../src/board.ts';
import { Stocks, stockOf, type Stock } from '../../src/stocks.ts';
import { withRepair } from '../../src/repair.ts';
import { CLAIM_KEY, ENEMY_TILES, GAP_TICKS, HOT_MS, idleMachine, KEPT_FILE, keptChests, ORDER_TILES, PIERCING as P, PLAIN as F, RESERVE, SAY_MS, SOURCE_MIN, turretAmmoDuty, type Round, type TurretAmmoOptions } from '../../src/turret-ammo.ts';

type T = { x: number; y: number; kind?: string; n: number };
const CHEST = { x: 5, y: 20 };
const PARTS = [{ name: F, amount: 1 }, { name: 'steel-plate', amount: 1 }, { name: 'copper-plate', amount: 5 }];

function world(o: { turrets: T[]; chest?: number; chestPlain?: number; bag?: Record<string, number>; medium?: boolean; noted?: boolean } ) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'turret-ammo-'));
  const st = { ms: 1_800_000_000_000, tick: 1_000_000, pos: { x: 0, y: 0 }, bag: { ...o.bag } as Record<string, number>, chest: { [P]: o.chest ?? 0, [F]: o.chestPlain ?? 0 } as Record<string, number>, foes: [] as { x: number; y: number }[], alerts: [] as unknown[], enemies: [] as unknown[], visited: [] as string[], walks: 0, interrupt: false, medium: o.medium ?? true, nests: [] as { x: number; y: number }[] };
  const board = new Board(dir, { now: () => st.ms }), memory = new Memory(), log: Round[] = [];
  const hands = {
    self: async () => ({ position: st.pos, opened: 'none', cursor: null, inventory: Object.entries(st.bag).filter(([, n]) => n > 0).map(([name, count]) => ({ name, count })) }),
    walkTo: async (p: { x: number; y: number }) => { st.walks++; st.pos = { x: p.x, y: p.y }; return { ok: true, position: p }; },
    combat: async () => ({ tick: st.tick, health: 250, maxHealth: 250, position: st.pos, magazines: 20, spare: (st.bag[P] ?? 0) + (st.bag[F] ?? 0), enemies: st.enemies, alerts: st.alerts }) as unknown as Combat,
    // as the real one: it looks round the body, as far as the place and tiles beyond it
    enemyAt: async (p: { x: number; y: number }, tiles: number) => st.foes.some((f) => Math.hypot(f.x - st.pos.x, f.y - st.pos.y) <= tiles + Math.hypot(p.x - st.pos.x, p.y - st.pos.y)),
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
/** Damage at a place now, over by the time the duty runs. */
const attack = async (w: ReturnType<typeof world>, x: number, y: number) => {
  await w.board.losses('a', (b) => { b.hot = []; });
  const file = path.join(w.dir, 'board.json'), s = JSON.parse(fs.readFileSync(file, 'utf8'));
  s.raids = [...(s.raids ?? []), { x, y, n: 1, times: [w.st.ms] }];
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
    await w.duty();
    assert.deepEqual([w.st.walks, w.st.visited, w.log[0]!.left_alone], [walks, [], 20], `from ${pos.x}`);
    w.st.pos = { x: -200, y: 0 }; w.st.tick += 2 * GAP_TICKS;
    await w.duty();
    assert.equal(w.log[1]?.left_alone ?? 0, left, `second round, from ${pos.x}`);
  }
});

test('a new attack or a new loss in the middle of a round ends it before the next turret', async () => {
  const loss = async (w: ReturnType<typeof world>) => { await w.board.losses('b', (book) => { book.list.push({ name: 'gun-turret', kind: 'ammo-turret', x: 9, y: 9, tick: 1, at: w.st.ms } as never); }); };
  const raid = async (w: ReturnType<typeof world>) => {
    const file = path.join(w.dir, 'board.json'), s = JSON.parse(fs.readFileSync(file, 'utf8'));
    s.attacks = [{ x: 300, y: 0, by: 'b', at: w.st.ms, hitLast: w.st.ms }];
    fs.writeFileSync(file, JSON.stringify(s));
  };
  for (const [happens, turrets] of [[undefined, 3], [loss, 1], [raid, 1]] as const) {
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

test('it runs behind the other duties, at the boundary only', async () => {
  const w = world({ turrets: row(1), chest: 500 });
  await w.note();
  const busy = { step: async () => ({ line: 'fuelled.', ran: true, ok: true }) } as never;
  assert.equal((await withRepair(busy, w.duty).step({ boundary: true }))!.line, 'fuelled.');
  await withRepair({ step: async () => undefined } as never, w.duty).step({ boundary: false });
  assert.deepEqual(w.st.visited, []);
});
