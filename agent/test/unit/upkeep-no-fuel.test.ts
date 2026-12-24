// Unit: hours of play without fuel (upkeep.ts): no walk without coal to bring, the shortage said once, and a round soon after coal is back.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Memory } from '../../../rig/src/memory.ts';
import type { Hovered, Pos } from '../../../rig/src/senses.ts';
import type { Burn, RefuelResult } from '../../../rig/src/routines/refuel.ts';
import { makeUpkeep, type UpkeepHands } from '../../src/upkeep.ts';

// 90 kW and 4 MJ, as a stone furnace on coal: 25 coal last 18 min.
const burn: Burn = { watts: (n) => (/furnace$|drill$/.test(n) ? 90_000 : undefined), joules: () => 4e6 };
const MINUTE = 3600, START = 100_000;
type Chest = { position: Pos; seen: number; held: number; gone?: boolean };

/** Twelve hand-fed furnaces (or fewer), eight near and four far off, a step every 5 s of game time. */
function hour(o: { bag?: number; from?: Pos; chests?: Chest[]; furnaces?: number; drill?: boolean | 'no target'; blocked?: boolean; at?: (minute: number, w: { bag: number; chests: Chest[] }) => void } = {}) {
  const memory = new Memory(), fuel = new Map<string, number>(), st = { tick: START, bag: o.bag ?? 0, pos: o.from ?? { x: 0, y: 0 } };
  const chests = o.chests ?? [], walks: { minute: number; to: string }[] = [], lines: string[] = [], fuelled: number[] = [];
  const minute = () => (st.tick - START) / MINUTE;
  const furnaces: Pos[] = Array.from({ length: o.furnaces ?? 12 }, (_, i) => ({ x: i < 8 ? 10 + 2 * i : 200 + 2 * i, y: 10 }));
  const key = (n: string, p: Pos) => `${n}@${p.x},${p.y}`;
  const seeMachine = (name: string, p: Pos, more: Partial<Hovered> = {}) => { const n = fuel.get(key(name, p)) ?? 0; memory.remember('at', key(name, p), { name, type: 'furnace', position: p, status: n ? 'working' : 'no_fuel', fuel: n ? [{ name: 'coal', count: n }] : undefined, ...more } as Hovered, { tick: st.tick, wall: 0 }); };
  const seeChest = (c: Chest, held: number) => memory.remember('at', key('wooden-chest', c.position), { name: 'wooden-chest', type: 'container', position: c.position, contents: held ? [{ name: 'coal', count: held }] : undefined } as Hovered, { tick: st.tick, wall: 0 });
  const DRILL = { x: 30, y: 30 };
  for (const p of furnaces) seeMachine('stone-furnace', p);
  if (o.drill) seeMachine('burner-mining-drill', DRILL, o.drill === true ? { mining_target: { name: 'coal', position: DRILL } } as Partial<Hovered> : {});
  for (const c of chests) seeChest(c, c.seen);
  const go = (p: Pos, to: string) => { if (Math.hypot(p.x - st.pos.x, p.y - st.pos.y) > 6) walks.push({ minute: minute(), to }); st.pos = { ...p }; };
  const hands: UpkeepHands = {
    guiOpen: async () => false, cursor: async () => null, position: async () => ({ ...st.pos }), carried: async () => st.bag, changed: () => {},
    walkTo: async (p) => { go(p, 'chest'); return { ok: true }; },
    takeFrom: async (e) => {
      const c = chests.find((x) => x.position.x === e.position.x && x.position.y === e.position.y);
      if (!c || c.gone) return { ok: false, reason: 'not found' };
      if (!c.held) return { ok: false, reason: 'item not in the entity' };
      const coal = c.held; c.held = 0; st.bag += coal;
      return { ok: true, taken: { coal } };
    },
    look: async (e) => { const c = chests.find((x) => x.position.x === e.position.x && x.position.y === e.position.y); if (c && !c.gone) seeChest(c, c.held); },
    round: async (r) => {
      const machines = r.machines.map((m) => {
        go(m.position, m.name);
        const had = fuel.get(key(m.name, m.position)) ?? 0, added = o.blocked ? 0 : Math.max(0, Math.min(st.bag, r.target - had));
        st.bag -= added; fuel.set(key(m.name, m.position), had + added); if (added) fuelled.push(minute());
        seeMachine(m.name, m.position, m.name === 'burner-mining-drill' ? { mining_target: { name: 'coal', position: DRILL } } as Partial<Hovered> : {});
        return { name: m.name, x: m.position.x, y: m.position.y, had, added, now: had + added, status: had + added ? 'working' : 'no_fuel' };
      });
      return { ok: true, item: 'coal', target: r.target, reserve: 0, carried: st.bag, left: st.bag, machines, unreachable: [], seconds: 1, routine: 'refuel_round', version: 1 } as RefuelResult;
    },
  };
  const up = makeUpkeep({ memory, tick: async () => st.tick, hands, burn, now: () => 0 });
  return (async () => {
    for (let k = 0; k < 720; k++) {
      const w = { bag: st.bag, chests };
      o.at?.(minute(), w); st.bag = w.bag;
      const r = await up.step();
      if (r && !r.quiet && !/^Biter check/.test(r.line)) lines.push(r.line); // the reminder to look for nests is another duty's
      st.tick += 300;
    }
    return { walks, lines, fuelled, rounds: up.rounds() };
  })();
}

test('an hour without any fuel: no walk, and the shortage is said once with the machines that stand still', async () => {
  const r = await hour();
  assert.deepEqual([r.walks.length, r.rounds, r.lines.length], [0, 0, 1], r.lines.join('\n'));
  assert.match(r.lines[0]!, /^Fuel upkeep: stone-furnace at 10, 10 \(no fuel\); .* and 4 more runs low but you carry no coal and no remembered chest holds any\. Get coal now/);
});

test('an hour with a handful of coal in the bag, too little for one machine: no walk, one line that names the amount; 10 is enough', async () => {
  const r = await hour({ bag: 9 });
  assert.deepEqual([r.walks.length, r.lines.length], [0, 1], r.lines.join('\n'));
  assert.match(r.lines[0]!, /you carry only 9 coal and no remembered chest holds enough/);
  assert.ok((await hour({ bag: 10 })).fuelled[0]! < 0.1);
});

test('an hour with four chests remembered with coal, two of them gone and two empty: each is walked to once', async () => {
  const chests = [{ x: 0, y: 40, gone: true }, { x: 0, y: 60 }, { x: 0, y: 80, gone: true }, { x: 0, y: 100 }].map(({ x, y, gone }): Chest => ({ position: { x, y }, seen: 200, held: 0, ...(gone ? { gone } : {}) }));
  const r = await hour({ chests });
  assert.deepEqual([r.walks.length, r.rounds, r.lines.length], [4, 0, 1], JSON.stringify([r.walks, r.lines]));
});

test('an hour of rounds that move nothing although the bag is full: five rounds, each after a longer wait', async () => {
  const r = await hour({ bag: 500, blocked: true });
  assert.ok(r.rounds <= 5, `${r.rounds} rounds`);
});

test('fuel comes back after 20 minutes, in the bag or in a chest looked at: the round starts within 3 minutes', async () => {
  const bag = await hour({ at: (m, w) => { if (m === 20) w.bag += 400; } });
  assert.equal(bag.walks.filter((w) => w.minute < 20).length, 0);
  assert.ok(bag.fuelled[0]! >= 20 && bag.fuelled[0]! <= 23, `first fuelled at ${bag.fuelled[0]} min`);
  // after walks to empty chests, when the wait has grown
  const chests: Chest[] = [{ position: { x: 0, y: 40 }, seen: 200, held: 0 }, { position: { x: 0, y: 60 }, seen: 200, held: 0, gone: true }];
  const after = await hour({ chests, at: (m, w) => { if (m === 20) w.bag += 400; } });
  assert.ok(after.fuelled[0]! >= 20 && after.fuelled[0]! <= 23, `first fuelled at ${after.fuelled[0]} min`);
  assert.equal(after.walks.filter((w) => w.minute < 20).length, 2);
});

test('no fuel and every machine far off: the shortage once; when coal is back the model hears which machines wait for it', async () => {
  const back = (minute: number) => hour({ from: { x: 105, y: 100 }, at: (m, w) => { if (m === minute) w.bag += 400; } });
  assert.deepEqual((await back(99)).lines.map((l) => /you carry no coal/.test(l)), [true]);
  const r = await back(20);
  assert.match(r.lines[1]!, /12 hand-fed machines wait for coal, too far to walk for/);
  assert.equal(r.walks.length, 0);
});

test('a dry coal drill is the source of all fuel: with 5 coal the walk goes there, and only there', async () => {
  const r = await hour({ bag: 5, drill: true });
  assert.deepEqual(r.walks.map((w) => w.to), ['burner-mining-drill']);
});

test('a dry drill whose look shows no target counts as a coal drill: 5 coal go to it, alone and with three empty furnaces', async () => {
  for (const furnaces of [0, 3]) {
    const r = await hour({ bag: 5, drill: 'no target', furnaces });
    assert.deepEqual([r.walks.map((w) => w.to), r.fuelled.length], [['burner-mining-drill'], 1], `${furnaces} furnaces`);
    assert.ok(r.fuelled[0]! < 0.1);
  }
});

test('12 coal and two empty furnaces: one round, which fills what it can', async () => {
  const r = await hour({ bag: 12, furnaces: 2 });
  assert.deepEqual([r.rounds, r.fuelled.length], [1, 1], r.lines.join('\n'));
  assert.ok(r.fuelled[0]! < 0.1);
});
