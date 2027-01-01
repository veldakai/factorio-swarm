// Arming from the team's stocks (agent/src/stocks.ts, rig/src/routines/arm.ts), with fake hands over a fake chest.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Memory } from '../../../rig/src/memory.ts';
import { Board } from '../../src/board.ts';
import { STOCKS_EVERY_MS, LOOKS_PER_TRY, armTalk, armer, amongBiters, mergeStocks, share, stockOf, Stocks, towardAttack, ARM_GAP_TICKS, GAVE_TICKS, SKIP_MS } from '../../src/stocks.ts';
import { takeStock, type ArmHands } from '../../../rig/src/routines/arm.ts';
import type { Combat } from '../../../rig/src/combat.ts';

const MAG = 'firearm-magazine';
const at = { x: 60.5, y: 0.5 };

function world(o: { count?: number; space?: number; magazines?: number } = {}) {
  const st = { tick: 10_000, ms: 1_000_000, slots: [] as number[], space: o.space ?? 10_000, walks: 0, enemies: [] as any[], magazines: o.magazines ?? 5, pos: { x: 0, y: 0 } };
  const fill = (n: number) => { st.slots = []; for (let left = n; left > 0; left -= 100) st.slots.push(Math.min(100, left)); };
  fill(o.count ?? 500);
  const chest = () => st.slots.reduce((a, b) => a + b, 0);
  const items = () => st.slots.map((count, i) => ({ slot: i + 1, name: MAG, count })).filter((x) => x.count > 0);
  const hands = {
    self: async () => ({ position: st.pos, opened: 'none', cursor: null, inventory: [] }),
    walkTo: async () => { st.walks++; return { ok: true }; },
    openEntity: async () => ({ ok: true, opened: { inventories: { contents: { items: items(), size: 16 } } } }),
    opened: async () => null,
    pickFromSlot: async (_e: unknown, _r: string, slot: number, n: number) => { st.slots[slot - 1] -= n; st.magazines += n; st.space -= n; return { ok: true, item: MAG, count: n }; },
    clearCursor: async () => ({ ok: true }), closeGui: async () => ({ ok: true }),
    space: async () => st.space,
  } as unknown as ArmHands;
  const combat = async () => ({ health: 250, maxHealth: 250, position: st.pos, magazines: st.magazines, spare: 0, enemies: st.enemies }) as unknown as Combat;
  const see = (m: Memory, count: number, tick = st.tick - 100) => m.remember('at', `iron-chest@${at.x},${at.y}`, { name: 'iron-chest', type: 'container', position: at, contents: count ? [{ name: MAG, count }] : [] }, { tick, wall: 0 });
  const agent = (name: string, board?: Board) => {
    const memory = new Memory();
    const stocks = new Stocks({ agent: name, memory, tick: async () => st.tick, now: () => st.ms, ...(board ? { board } : {}) });
    const arm = armer({ stocks, hands, combat, tick: async () => st.tick, agent: name, memory, look: async () => { see(memory, chest(), st.tick); }, ...(board ? { board } : {}) });
    return { memory, stocks, arm };
  };
  return { st, chest, hands, see, agent };
}
const board = () => new Board(fs.mkdtempSync(path.join(os.tmpdir(), 'stocks-')));
const mover = (x: number, distance: number) => ({ name: 'small-biter', kind: 'unit', nearest: { x, y: 0 }, distance, count: 3 });

test('the share: 200 of a large stock, half of one below 200 but never less than is needed', () => {
  assert.deepEqual([share(500), share(200), share(199), share(1, 60), share(80, 60), share(1)], [200, 200, 99, 1, 60, 0]);
});

test('the newest look wins and an emptied chest leaves the list; a look from a later game is dropped', async () => {
  const w = world(), a = w.agent('a');
  w.see(a.memory, 500, 100);
  assert.equal((await a.stocks.sync())[0]!.items[MAG], 500);
  assert.equal(mergeStocks([stockOf('iron-chest', at, [{ name: MAG, count: 7 }], 200)], [stockOf('iron-chest', at, [{ name: MAG, count: 9 }], 100)], 10_000)[0]!.items[MAG], 7);
  w.see(a.memory, 0, 300);
  assert.deepEqual(await a.stocks.sync(), []);
  assert.equal(mergeStocks([stockOf('iron-chest', at, [{ name: MAG, count: 7 }], 20_000)], [], 10_000).length, 0);
});

test('an agent low on magazines takes its share; a teammate that never saw the chest reads it off the board and the rest is right', async () => {
  const w = world(), b = board(), a = w.agent('a', b), c = w.agent('b', b);
  w.see(a.memory, 500);
  const r = await a.arm.duty();
  assert.match(r!.line, /took 200 firearm-magazine/);
  assert.equal(w.chest(), 300);
  assert.match(await c.stocks.line(0), /You carry 0 magazines\. Team stocks: firearm-magazine 300 at 61,1\./);
  w.st.magazines = 0;
  w.st.tick += 1;
  assert.equal(await c.arm.duty(), undefined, 'the chest is claimed by the first agent for a while');
});

test('not above 60, and not twice in two minutes', async () => {
  const w = world({ magazines: 60 }), a = w.agent('a');
  w.see(a.memory, 500);
  assert.equal(await a.arm.duty(), undefined);
  w.st.magazines = 59;
  assert.ok((await a.arm.duty())!.ok);
  w.st.magazines = 0;
  w.st.tick += ARM_GAP_TICKS - 1;
  assert.equal(await a.arm.duty(), undefined);
  w.st.tick += 1;
  assert.ok((await a.arm.duty())!.ok);
});

test('a chest found empty leaves the list; a full bag takes nothing and backs off', async () => {
  const w = world({ count: 0 }), a = w.agent('a');
  w.see(a.memory, 500);
  const r = await a.arm.duty();
  assert.equal(r!.ok, false);
  assert.deepEqual(await a.stocks.sync(), []);
  const full = world({ space: 0 }), b = full.agent('b');
  full.see(b.memory, 500);
  assert.match((await b.arm.duty())!.line, /the bag has no room/);
  assert.equal(full.chest(), 500);
  full.st.tick += ARM_GAP_TICKS;
  assert.ok(await b.arm.duty(), 'the first failure waits one gap');
  full.st.tick += ARM_GAP_TICKS;
  assert.equal(await b.arm.duty(), undefined, 'the second two');
});

test('the bag takes only what fits', async () => {
  const w = world({ space: 30 });
  const r = await takeStock(w.hands, { name: 'iron-chest', position: at }, MAG, share);
  assert.equal(r.taken, 30);
  assert.equal(w.chest(), 470);
});

test('no walk to a stock among biters seen in the last minute, also on the way there', async () => {
  const w = world(), a = w.agent('a');
  w.see(a.memory, 500);
  w.st.enemies = [mover(30, 30)];
  assert.equal(await a.arm.duty(), undefined);
  assert.equal(w.st.walks, 0);
  w.st.enemies = [];
  w.st.ms += 59_000;
  assert.equal(await a.arm.urgent(), undefined);
  w.st.ms += 1000;
  assert.match((await a.arm.urgent())!, /fetched 200/);
  assert.equal(amongBiters([{ x: 30, y: 21, at: 0 }], { x: 0, y: 0 }, at, 0), false);
});

test('before a fight: under 20 and within 80 tiles only, never at close range', async () => {
  const w = world({ magazines: 20 }), a = w.agent('a');
  w.see(a.memory, 500);
  assert.equal(await a.arm.urgent(), undefined, '20 is enough');
  w.st.magazines = 19;
  w.st.pos = { x: -30, y: 0 };
  assert.equal(await a.arm.urgent(), undefined, '90 tiles is too far');
  w.st.pos = { x: 0, y: 0 };
  w.st.enemies = [mover(-8, 8)];
  assert.equal(await a.arm.urgent(), undefined);
  w.st.enemies = [];
  assert.match((await a.arm.urgent())!, /fetched 200/);
});

test('with no stock known it hovers a few known chests and arms from what it finds', async () => {
  const w = world(), a = w.agent('a');
  for (let i = 0; i < 5; i++) a.memory.remember('placed', `iron-chest@${i},0`, { name: 'iron-chest', position: { x: 60.5 + i * 0, y: 0.5 + i * 0 } }, { tick: 1, wall: 0 });
  const r = await a.arm.duty();
  assert.match(r!.line, /took 200/);
});

test('a rebuild is supplied with the turrets and magazines it needs, no more', async () => {
  const w = world({ magazines: 0 }), a = w.agent('a');
  w.see(a.memory, 500);
  assert.match((await a.arm.supply({ turrets: 0, magazines: 30 }))!, /30 firearm-magazine/);
  assert.equal(w.chest(), 470);
});

// ----- review of 7ba7ae1..2c44d11 -----

const stockAt = (x: number, n: number, y = 0) => stockOf('iron-chest', { x, y }, [{ name: MAG, count: n }], 1);

test('a stock that cannot bring the agent to 60 loses to a farther one that can; remnants alone are still taken', () => {
  const s = world().agent('a').stocks, from = { x: 0, y: 0 };
  assert.equal(s.nearest([stockAt(5, 1), stockAt(50, 4000)], [MAG], from, { need: 60 })!.stock.x, 50);
  assert.equal(s.nearest([stockAt(5, 60), stockAt(50, 4000)], [MAG], from, { need: 60 })!.stock.x, 5);
  assert.equal(s.nearest([stockAt(5, 59), stockAt(50, 4000)], [MAG], from, { need: 60 })!.stock.x, 50);
  assert.equal(s.nearest([stockAt(5, 1)], [MAG], from, { need: 60 })!.stock.x, 5);
});

test('a failed stock is skipped for 10 minutes and the team sees it', async () => {
  const w = world(), b = board(), a = w.agent('a', b), c = w.agent('b', b);
  w.see(a.memory, 500);
  w.hands.walkTo = (async () => ({ ok: false, reason: 'stuck' })) as ArmHands['walkTo'];
  assert.equal((await a.arm.duty())!.ok, false);
  assert.match(await c.stocks.line(0), /\(a could not get it\)/);
  const list = await a.stocks.sync();
  w.st.ms += SKIP_MS - 1;
  assert.equal(a.stocks.nearest(list, [MAG], w.st.pos), undefined);
  w.st.ms += 1;
  assert.ok(a.stocks.nearest(list, [MAG], w.st.pos));
});

test('a walk held back for an attack near the chest says nothing against the chest', async () => {
  const w = world(), b = board(), a = w.agent('a', b), c = w.agent('b', b);
  w.see(a.memory, 500);
  w.hands.walkTo = (async () => ({ ok: false, reason: 'not walked to 60, 0: an attack 10 tiles from it, at 70, 0, 3 s ago' })) as ArmHands['walkTo'];
  assert.equal((await a.arm.duty())!.ok, false);
  assert.doesNotMatch(await c.stocks.line(0), /could not get it/);
});

test('no stock at, short of or beyond the called attack; an alert of the last minute counts', async () => {
  const from = { x: 0, y: 0 }, attack = { x: 100, y: 0 };
  assert.deepEqual([{ x: 60, y: 0 }, { x: 150, y: 0 }, { x: -60, y: 0 }, { x: 0, y: 60 }].map((p) => towardAttack(attack, from, p)), [true, true, false, false]);
  const w = world({ magazines: 0 }), a = w.agent('a');
  w.see(a.memory, 500);
  assert.equal(await a.arm.urgent(undefined, { x: 75, y: 0 }), undefined);
  assert.equal(w.st.walks, 0);
  a.stocks.note({ enemies: [], tick: 5000, alerts: [{ x: 60, y: 1, tick: 5000 - 59 * 60 } as any] });
  assert.equal(a.stocks.safe(from, at), false);
  w.st.ms += 1000;
  assert.equal(a.stocks.safe(from, at), true);
});

test('an urgent fetch that took nothing backs off', async () => {
  const w = world({ magazines: 0, space: 0 }), a = w.agent('a');
  w.see(a.memory, 500);
  await a.arm.urgent();
  await a.arm.urgent();
  assert.equal(w.st.walks, 1);
});

test('an order or a chat line keeps a walk from starting and ends one under way', async () => {
  const w = world({ magazines: 0 }), a = w.agent('a');
  w.see(a.memory, 500);
  let waiting = true, released = 0;
  const arm = (walk?: () => Promise<unknown>) => armer({ stocks: a.stocks, hands: { ...w.hands, ...(walk ? { walkTo: walk as ArmHands['walkTo'] } : {}) }, combat: async () => ({ health: 250, position: w.st.pos, magazines: 0, spare: 0, enemies: [], alerts: [], tick: 0 }) as unknown as Combat,
    tick: async () => w.st.tick, agent: 'a', memory: a.memory, look: async () => {}, interrupt: async () => waiting, stop: { releaseAll: async () => { released++; } } });
  const first = arm();
  assert.equal(await first.duty(), undefined);
  assert.equal(await first.urgent(), undefined);
  assert.equal(await first.supply({ turrets: 0, magazines: 10 }), undefined);
  assert.equal(w.st.walks, 0);
  waiting = false;
  assert.equal(await arm(async () => { waiting = true; return new Promise(() => {}); }).duty(), undefined);
  assert.equal(released, 1);
  assert.equal(w.chest(), 500);
});

test('a search that a chat line cut short does not double the wait', async () => {
  const w = world({ count: 0 }), a = w.agent('a');
  let looks = 0, waiting = false, cutNext = true;
  for (let i = 0; i < 12; i++) a.memory.remember('placed', `iron-chest@${i},0`, { name: 'iron-chest', position: { x: 10 + i, y: 0 } }, { tick: 1, wall: 0 });
  const walkTo = (async () => { if (!cutNext) return { ok: true }; cutNext = false; waiting = true; return new Promise(() => {}); }) as ArmHands['walkTo'];
  const arm = armer({ stocks: a.stocks, hands: { ...w.hands, walkTo }, combat: async () => ({ health: 250, position: w.st.pos, magazines: 0, spare: 0, enemies: [], alerts: [], tick: 0 }) as unknown as Combat,
    tick: async () => w.st.tick, agent: 'a', memory: a.memory, look: async () => { looks++; }, interrupt: async () => waiting, stop: { releaseAll: async () => {} } });
  await arm.duty(); // cut short
  assert.equal(looks, 0);
  waiting = false;
  w.st.tick += ARM_GAP_TICKS;
  await arm.duty(); // the first search that ran to its end: nothing
  assert.equal(looks, LOOKS_PER_TRY);
  w.st.tick += ARM_GAP_TICKS;
  await arm.duty();
  assert.equal(looks, 2 * LOOKS_PER_TRY);
});

test('without a call the stocks line is read only when due', async () => {
  let ms = 1000, reads = 0;
  const talk = armTalk({ urgent: async () => undefined, place: () => undefined, line: async () => { reads++; return 'stocks'; }, now: () => ms });
  assert.equal(await talk(undefined, []), 'stocks');
  ms += STOCKS_EVERY_MS - 1;
  assert.equal(await talk(undefined, []), undefined);
  assert.equal(reads, 1);
  assert.equal(await talk('Attack at 1, 2: nobody is called.', []), 'stocks'); // a call is news: said at once
  ms += STOCKS_EVERY_MS;
  assert.equal(await talk(undefined, []), 'stocks'); // at exactly the limit
  assert.equal(reads, 3);
});

test('an order or a line of the owner comes before the fetch; the attack is fetched for at the next step', async () => {
  const calls: unknown[] = [], at = { x: 7, y: 8 };
  let ms = 0; // every step is late enough for the stocks line to be due
  const talk = armTalk({ urgent: async (_s, p) => { calls.push(p); return 'fetched'; }, place: () => at, line: async () => 'stocks', now: () => (ms += STOCKS_EVERY_MS) });
  const CALL = 'ATTACK at 1, 2: go and fight (fight tool).';
  assert.equal(await talk('Attack at 1, 2: the turrets there hold it; nobody is called. Keep on with your work.', []), 'stocks');
  assert.equal(await talk('The attack at 1, 2 is over. When your work allows, refill the turrets there.', []), 'stocks');
  assert.equal(calls.length, 0);
  assert.equal(await talk(CALL, ['New first job', undefined]), 'stocks');
  assert.equal(await talk(undefined, [undefined, 'owner: come here']), 'stocks');
  assert.equal(calls.length, 0);
  assert.equal(await talk(undefined, [undefined, undefined]), 'fetched\nstocks');
  assert.deepEqual(calls, [at]);
  assert.equal(await talk(undefined, []), 'stocks'); // once for each attack
  assert.equal(await talk(CALL, []), 'fetched\nstocks');
  await talk(CALL, ['New first job']);
  await talk('b answers it. Keep on.', []);
  await talk(undefined, []);
  assert.equal(calls.length, 2);
});

test('searches that find nothing back off', async () => {
  const w = world({ count: 0 }), a = w.agent('a');
  let looks = 0;
  for (let i = 0; i < 3; i++) a.memory.remember('placed', `iron-chest@${i},0`, { name: 'iron-chest', position: { x: 10 + i, y: 0 } }, { tick: 1, wall: 0 });
  const arm = armer({ stocks: a.stocks, hands: w.hands, combat: async () => ({ health: 250, position: w.st.pos, magazines: 0, spare: 0, enemies: [], alerts: [], tick: 0 }) as unknown as Combat,
    tick: async () => w.st.tick, agent: 'a', memory: a.memory, look: async () => { looks++; } });
  const times: number[] = [];
  for (let t = 0; t < 3600 * 60; t += 600) { const before = looks; w.st.tick = 100_000 + t; await arm.duty(); if (looks > before) times.push(t / 3600); }
  assert.ok(times.length <= 5, `${times}`);
});

for (const near of [{ name: '1 magazine', count: 1 }, { name: '40 magazines', count: 40 }, { name: 'unreachable', count: 500, stuck: true }]) {
  test(`one hour, 3 agents, 2 stocks, attacks, near stock ${near.name}: all reach 60, walking under 60 s each`, async () => {
    const clock = { tick: 10_000, ms: 1_000_000 };
    const b = new Board(fs.mkdtempSync(path.join(os.tmpdir(), 'stocks-')), { now: () => clock.ms });
    const chests = [{ x: 15, y: 0, n: near.count }, { x: 60, y: 0, n: 4000 }];
    const agents = ['a', 'b', 'c'].map((name, i) => {
      const st = { pos: { x: 0, y: i }, mags: 0, walked: 0, open: chests[0]! };
      const hands = {
        self: async () => ({ position: st.pos, opened: 'none', cursor: null, inventory: [] }),
        walkTo: async (p: { x: number; y: number }) => {
          const stuck = near.stuck && p.x === 15;
          st.walked += stuck ? 10 : Math.hypot(p.x - st.pos.x, p.y - st.pos.y) / 8.9;
          if (stuck) return { ok: false, reason: 'stuck' };
          st.pos = { x: p.x, y: p.y };
          return { ok: true };
        },
        openEntity: async (e: { position: { x: number } }) => { st.open = chests.find((c) => c.x === e.position.x)!; return { ok: true, opened: { inventories: { contents: { items: st.open.n ? [{ slot: 1, name: MAG, count: st.open.n }] : [] } } } }; },
        pickFromSlot: async (_e: unknown, _r: string, _s: number, k: number) => { st.open.n -= k; st.mags += k; return { ok: true }; },
        clearCursor: async () => ({ ok: true }), closeGui: async () => ({ ok: true }), space: async () => 10_000,
      } as unknown as ArmHands;
      const memory = new Memory();
      for (const c of chests) memory.remember('at', `iron-chest@${c.x},0`, { name: 'iron-chest', position: { x: c.x, y: 0 }, contents: [{ name: MAG, count: c.n }] }, { tick: 1, wall: 0 });
      const stocks = new Stocks({ agent: name, memory, board: b, tick: async () => clock.tick, now: () => clock.ms });
      // biters west of the base, on screen for half a minute every five minutes
      const combat = async () => ({ health: 250, position: st.pos, magazines: st.mags, spare: 0, alerts: [], tick: clock.tick,
        enemies: clock.ms % 300_000 < 30_000 ? [mover(-40, 40)] : [] }) as unknown as Combat;
      return { st, arm: armer({ stocks, hands, combat, tick: async () => clock.tick, agent: name, memory, board: b, look: async () => {} }) };
    });
    for (let s = 0; s < 3600; s += 10) {
      clock.tick += 600; clock.ms += 10_000;
      for (const a of agents) await a.arm.duty();
    }
    for (const a of agents) {
      assert.ok(a.st.mags >= 60, `carries ${a.st.mags}`);
      assert.ok(a.st.walked < 60, `walked ${a.st.walked}`);
    }
  });
}

// ----- chests that feed a machine -----

const inserterAt = (x: number, y: number, direction: number, name = 'inserter') => ({ name, type: 'inserter', position: { x, y }, direction });
/** A screen that shows these things, as look_around remembers it. */
const screen = (m: Memory, entities: unknown[], tick = 5000, key = 'here') => m.remember('around', key, { rect: { left_top: { x: 40, y: -20 }, right_bottom: { x: 80, y: 20 } }, entities, resources: [] }, { tick, wall: 0 });

test('a chest an inserter empties comes after one farther off that none empties, and is counted at a quarter', () => {
  const s = world().agent('a').stocks, from = { x: 0, y: 0 }, fed = (x: number, n: number) => ({ ...stockAt(x, n), feeds: true });
  assert.equal(s.nearest([fed(5, 4000), stockAt(50, 100)], [MAG], from, { need: 60 })!.stock.x, 50);
  assert.equal(s.nearest([fed(5, 4000), stockAt(50, 1)], [MAG], from, { need: 60 })!.stock.x, 50, 'also when the free one holds little');
  assert.equal(s.nearest([fed(5, 239), fed(50, 240)], [MAG], from, { need: 60 })!.stock.x, 50, 'a quarter of 239 does not reach 60');
  assert.equal(s.nearest([fed(5, 4)], [MAG], from, { need: 60 })!.stock.x, 5);
  assert.equal(s.nearest([fed(5, 3)], [MAG], from, { need: 60 }), undefined, 'a quarter of 3 is nothing');
});

test('an inserter on a remembered screen that takes from the chest marks it, for the team too; the arming trip takes a quarter', async () => {
  const w = world({ count: 400 }), b = board(), a = w.agent('a', b), c = w.agent('b', b);
  w.see(a.memory, 400);
  screen(a.memory, [inserterAt(61.5, 0.5, 12)]); // east of the chest, picks up to the west
  assert.equal((await a.stocks.sync())[0]!.feeds, true);
  assert.equal((await c.stocks.sync())[0]!.feeds, true);
  assert.match((await a.arm.duty())!.line, /took 100 firearm-magazine/);
  assert.equal(w.chest(), 300);
});

test('an inserter that fills the chest, one past it and one taken away since leave it free', async () => {
  for (const [name, i, mark] of [['fills', inserterAt(61.5, 0.5, 4), undefined], ['past it', inserterAt(62.5, 0.5, 12), undefined], ['long-handed', inserterAt(62.5, 0.5, 12, 'long-handed-inserter'), true]] as const) {
    const w = world(), a = w.agent('a');
    w.see(a.memory, 400);
    screen(a.memory, [i]);
    assert.equal((await a.stocks.sync())[0]!.feeds, mark, name);
  }
  const w = world(), a = w.agent('a');
  w.see(a.memory, 400);
  screen(a.memory, [inserterAt(61.5, 0.5, 12)], 5000);
  screen(a.memory, [], 6000, 'later');
  assert.equal((await a.stocks.sync())[0]!.feeds, undefined);
});

test('beside the chest the agent sees the inserter itself: at most a quarter though it knew of none, and the mark goes when it is gone', async () => {
  const w = world({ count: 400 }), a = w.agent('a');
  w.see(a.memory, 400);
  let there = true;
  (w.hands as { emptied?: unknown }).emptied = async () => there;
  assert.match((await a.arm.duty())!.line, /took 100 /);
  assert.equal((await a.stocks.sync())[0]!.feeds, true);
  there = false;
  w.st.magazines = 5;
  w.st.tick += GAVE_TICKS; // its quarter is given for that long, then the agent comes again and sees it
  assert.match((await a.arm.duty())!.line, /took 200 /);
  assert.equal((await a.stocks.sync())[0]!.feeds, false);
  // a failed sense leaves what was known
  (w.hands as { emptied?: unknown }).emptied = async () => { throw new Error('senses: gone'); };
  const r = await takeStock(w.hands, { name: 'iron-chest', position: at }, MAG, share, { emptied: true });
  assert.equal(r.taken, 25);
  assert.equal(r.emptied, undefined);
});

test('a chest an inserter empties gives one quarter in ten minutes, to the whole team, and not once a trip', async () => {
  const w = world({ count: 400 }), b = board(), a = w.agent('a', b), c = w.agent('b', b);
  w.see(a.memory, 400);
  screen(a.memory, [inserterAt(61.5, 0.5, 12)]);
  assert.match((await a.arm.duty())!.line, /took 100 /);
  const first = w.st.tick;
  for (const x of [a, c]) {
    w.st.magazines = 20; // not an empty gun: that one is served beyond the quarter
    w.st.tick = first + ARM_GAP_TICKS;
    w.see(x.memory, w.chest(), w.st.tick - 1); // a later look does not make it forget
    assert.equal((await x.arm.duty())?.ran ?? false, false);
    assert.equal(w.chest(), 300);
  }
  w.st.tick = first + GAVE_TICKS - 1;
  assert.equal((await c.stocks.sync()).length, 1);
  assert.equal(c.stocks.nearest(await c.stocks.sync(), [MAG], { x: 0, y: 0 }), undefined);
  w.st.tick++;
  assert.ok(c.stocks.nearest(await c.stocks.sync(), [MAG], { x: 0, y: 0 }));
  // filled up meanwhile: the quarter is of what it would hold, less what was taken
  const r = await takeStock(w.hands, { name: 'iron-chest', position: at }, MAG, share, { emptied: true, gave: 60 });
  assert.equal(r.taken, 30);
});

test('a feeding chest with too little to give does not end the search: the agent looks into the next chest and takes from it', async () => {
  const w = world({ count: 300, magazines: 0 }), a = w.agent('a'), feeder = { x: 10.5, y: 0.5 };
  a.memory.remember('at', `iron-chest@${feeder.x},${feeder.y}`, { name: 'iron-chest', type: 'container', position: feeder, contents: [{ name: MAG, count: 3 }] }, { tick: 9900, wall: 0 });
  screen(a.memory, [inserterAt(11.5, 0.5, 12), { name: 'iron-chest', type: 'container', position: at }]); // the second chest: seen, never looked into
  assert.deepEqual((await a.stocks.sync()).map((s) => [s.items[MAG], s.feeds]), [[3, true]]);
  assert.match((await a.arm.duty())!.line, /took 200 firearm-magazine from the iron-chest at 60.5,0.5/);
  assert.equal(w.chest(), 100);
});

test('the quarter of ten minutes is no refusal for an empty gun: under 20 magazines an agent is brought to 60', async () => {
  for (const [have, took] of [[0, 60], [19, 41], [20, 0], [30, 0]] as const) {
    const w = world({ count: 800 }), b = new Board(fs.mkdtempSync(path.join(os.tmpdir(), 'stocks-')), { now: () => w.st.ms });
    const a = w.agent('a', b), c = w.agent('b', b);
    w.see(a.memory, 800);
    screen(a.memory, [inserterAt(61.5, 0.5, 12)]);
    assert.match((await a.arm.duty())!.line, /took 200 /);
    w.st.tick += 3600; // a minute of the game
    w.st.ms += 91_000; // the first agent's claim has run out
    w.st.magazines = have;
    const r = await c.arm.duty();
    assert.equal(w.chest(), 600 - took, `carrying ${have}`);
    assert.equal(r?.ran ?? false, took > 0);
    assert.equal((await c.stocks.sync())[0]!.gave![MAG]!.n, 200 + took);
  }
});

test('three empty guns at one feeding chest: half of it stays for ten minutes, and no trip past the quarter is for less than 20', async () => {
  for (const count of [800, 400, 200]) {
    const w = world({ count }), b = new Board(fs.mkdtempSync(path.join(os.tmpdir(), 'stocks-')), { now: () => w.st.ms });
    const team = ['a', 'b', 'c'].map((name) => ({ ...w.agent(name, b), magazines: 0 }));
    for (const x of team) {
      w.see(x.memory, count);
      screen(x.memory, [inserterAt(61.5, 0.5, 12)]);
    }
    let trips = 0;
    for (const start = w.st.tick; w.st.tick - start < GAVE_TICKS;) {
      for (const x of team) {
        for (const go of [() => x.arm.urgent(), () => x.arm.duty()]) {
          w.st.tick += 100; // no two takes of the chest in one tick
          w.st.ms += 1700;
          if (w.st.tick - start >= GAVE_TICKS) break;
          w.st.magazines = x.magazines;
          const before = w.chest();
          await go();
          if (w.chest() < before) {
            trips++;
            if (count - w.chest() > count / 4) assert.ok(w.st.magazines >= 20, `${count}: a trip past the quarter left ${w.st.magazines}`);
          }
          x.magazines = 0; // all of it fired
        }
      }
    }
    assert.ok(trips > 1, `${count}: ${trips} trips`);
    assert.ok(w.chest() >= count / 2, `${count}: ${w.chest()} left`);
  }
});

test('a chest that feeds no turrets serves an empty gun, whatever was taken while it did', async () => {
  const w = world({ count: 100, magazines: 0 }), a = w.agent('a');
  await a.stocks.sync([{ ...stockOf('iron-chest', at, [{ name: MAG, count: 100 }], w.st.tick, false), gave: { [MAG]: { n: 200, tick: w.st.tick } } }]);
  assert.match((await a.arm.duty())!.line, /took 60 /);
  assert.equal(w.chest(), 40);
});

test('past the quarter the half of a feeding chest bounds an empty gun, and less than brings it to 20 is nothing', () => {
  const s = world().agent('a').stocks, from = { x: 0, y: 0 };
  const given = (n: number) => ({ ...stockAt(5, n), feeds: true, gave: { [MAG]: { n: 200, tick: 0 } } });
  assert.ok(s.nearest([given(240)], [MAG], from, { have: 0 }), 'half of 440 leaves exactly 20 to give');
  assert.equal(s.nearest([given(239)], [MAG], from, { have: 0 }), undefined, '19 would leave it under 20');
  assert.ok(s.nearest([given(239)], [MAG], from, { have: 1 }), '1 carried and 19 make 20');
});
