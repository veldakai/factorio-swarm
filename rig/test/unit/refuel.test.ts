// Unit tests: the refuel round (routine refuel_round) against a fake world of burner machines.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Memory } from '../../src/memory.ts';
import { Player } from '../../src/player.ts';
import { refuelRound, takeCoalFromChests, rememberedBurners, shortWay, coalChests, refillChests, refillNote, COAL_CHEST_KEEP, COAL_FEED_KEEP, feedsMachine, DRILL_COAL_RATE, EMPTY_WAIT_SECONDS, type CoalHands, type FetchOptions, type RefuelHands } from '../../src/routines/refuel.ts';
import type { Pos } from '../../src/senses.ts';
import { loadGameData } from '../../src/gamedata.ts';
import { Cancelled } from '../../src/cancel.ts';

type M = { name: string; type: string; position: Pos; fuel: number; status: string; plates?: number };
const drill = (x: number, y: number, fuel = 0): M => ({ name: 'burner-mining-drill', type: 'mining-drill', position: { x, y }, fuel, status: fuel ? 'working' : 'no_fuel' });
const furnace = (x: number, y: number, fuel = 0): M => ({ name: 'stone-furnace', type: 'furnace', position: { x, y }, fuel, status: 'working' });

/** A fake player in a fake world. fail names calls that go wrong: walk (reason by machine x), look, insert (by x), throwAt (the nth hover throws). */
function world(machines: M[], o: { coal?: number; me?: Pos; walkFails?: number[]; lookFails?: Record<number, string>; insertFails?: Record<number, string>; throwOnLook?: number } = {}) {
  const memory = new Memory();
  const log: string[] = [];
  let coal = o.coal ?? 200;
  let me = o.me ?? { x: 0, y: 0 };
  let hovers = 0;
  const at = (p: Pos) => machines.find((m) => Math.hypot(m.position.x - p.x, m.position.y - p.y) < 0.5);
  const hands = {
    self: async () => ({ position: me }),
    walkTo: async (p: Pos) => { log.push(`walk ${p.x},${p.y}`); if (o.walkFails?.includes(p.x)) return { ok: false, reason: 'no path' }; me = { ...p }; return { ok: true, position: p }; },
    insertInto: async (e: { position: Pos }, item: string, n?: number) => {
      const m = at(e.position)!;
      log.push(`insert ${m.position.x} ${item} ${n}`);
      if (o.insertFails?.[m.position.x]) return { ok: false, reason: o.insertFails[m.position.x], moved: 0 };
      m.fuel += n!; coal -= n!;
      return { ok: true, moved: n!, requested: n! };
    },
    releaseAll: async () => { log.push('release'); },
    takeFrom: async (e: { position: Pos }, item: string) => {
      const m = at(e.position)!;
      log.push(`take ${m.position.x} ${item} ${m.plates}`);
      const n = m.plates ?? 0; m.plates = 0; m.status = 'working';
      return { ok: true, taken: { [item]: n } };
    },
    looks: {
      memory,
      changed: (kind: string) => { log.push(`changed ${kind}`); memory.invalidate(kind); },
      inventory: async () => ({ ok: true, value: [{ name: 'coal', count: coal }, { name: 'wood', count: 3 }], tick: 1, ageTicks: 0, remembered: false }),
      at: async (t: { position: Pos }) => {
        hovers++;
        if (o.throwOnLook === hovers) throw new Error('character is nil');
        const m = at(t.position);
        if (o.lookFails?.[t.position.x]) return { ok: false, reason: o.lookFails[t.position.x] };
        if (!m) return { ok: false, reason: 'nothing there' };
        const v = { name: m.name, type: m.type, position: m.position, status: m.status, ...(m.fuel ? { fuel: [{ name: 'coal', count: m.fuel }] } : {}), ...(m.plates ? { contents: [{ name: 'iron-plate', count: m.plates }] } : {}) };
        memory.remember('at', `${m.name}@${m.position.x},${m.position.y}`, v, { tick: 100 + hovers, wall: 0 });
        return { ok: true, value: v, tick: 100 + hovers, ageTicks: 0, remembered: false };
      },
    },
  };
  for (const m of machines) memory.remember('at', `${m.name}@${m.position.x},${m.position.y}`, { name: m.name, type: m.type, position: m.position }, { tick: 1, wall: 0 });
  return { hands: hands as unknown as RefuelHands, log, memory, machines, coal: () => coal, addCoal: (n: number) => { coal += n; }, setMe: (p: Pos) => { me = p; } };
}

test('tops every remembered burner machine up to the target, hovers each one, and reports what it held and added', async () => {
  const w = world([drill(10, 0, 5), furnace(20, 0, 20), drill(30, 0)]);
  const r = await refuelRound(w.hands);
  assert.equal(r.ok, true);
  assert.deepEqual(r.machines.map((m) => [m.name, m.had, m.added, m.now]), [['burner-mining-drill', 5, 15, 20], ['stone-furnace', 20, 0, 20], ['burner-mining-drill', 0, 20, 20]]);
  assert.equal(w.coal(), 200 - 35);
  assert.equal(r.left, 165);
  assert.deepEqual(r.unreachable, []);
  // the facts are fresh after the visit: not invalidated by the insert that came before the last hover
  assert.equal(w.memory.recall('at', 'burner-mining-drill@10,0', { tick: 200, wall: 0 })!.stale, false);
  assert.ok(w.log.includes('changed inventory'));
});

test('never spends the reserve; scarce fuel is shared over the machines still to visit, so none is left dry; the boundary', async () => {
  const w = world([drill(10, 0), drill(20, 0), drill(30, 0)], { coal: 40 });
  const r = await refuelRound(w.hands, { target: 20, reserve: 10 });
  assert.deepEqual(r.machines.map((m) => m.added), [10, 10, 10]); // 30 above the reserve over 3 machines, not 20, 10, 0
  assert.equal(w.coal(), 10);
  const plenty = world([drill(10, 0), drill(20, 0)], { coal: 100 });
  assert.deepEqual((await refuelRound(plenty.hands, { target: 20, reserve: 10 })).machines.map((m) => m.added), [20, 20]); // enough: the first still gets a full target
  const none = world([drill(10, 0), drill(20, 0)], { coal: 10 + 1 });
  const n = await refuelRound(none.hands, { target: 20, reserve: 10 });
  assert.deepEqual(n.machines.map((m) => [m.added, m.note]), [[1, undefined], [0, 'kept the reserve']]); // one coal above the reserve: it goes to the first
  // exactly at the boundary: the reserve is all it carries, nothing may move and nobody is visited
  const wb = world([drill(10, 0)], { coal: 10, me: { x: 100, y: 0 } });
  const b = await refuelRound(wb.hands, { reserve: 10 });
  assert.equal(b.ok, false);
  assert.match((b as { reason: string }).reason, /you carry 10 coal, and 10 must stay in the bag as the reserve/);
  assert.deepEqual(wb.log.filter((l) => /^walk|^insert/.test(l)), []);
  assert.equal(b.machines.length, 0);
  // one above the boundary: one coal goes in
  const wa = world([drill(10, 0)], { coal: 11 });
  assert.deepEqual((await refuelRound(wa.hands, { reserve: 10 })).machines.map((m) => m.added), [1]);
});

test('stopped after the first machine; the round ends ok with the rows so far, interrupted chat, the rest not visited, nothing held', async () => {
  const w = world([drill(10, 0), drill(20, 0), drill(30, 0)]);
  const ctl = new AbortController();
  const insert = w.hands.insertInto;
  const hands = { ...w.hands, insertInto: async (...a: Parameters<typeof insert>) => { const r = await insert(...a); ctl.abort(new Cancelled('chat')); return r; } } as RefuelHands;
  const r = await refuelRound(hands, { target: 10, reserve: 0, signal: ctl.signal });
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal((r as any).interrupted, 'chat');
  assert.equal(r.machines.length, 1);
  assert.equal(r.unreachable.length, 2);
  assert.match(r.unreachable[0].reason, /not visited: a chat line is waiting/);
});

test('stopped inside a machine (the hands throw Cancelled): the row before stands, that machine is not finished, the rest not visited', async () => {
  const w = world([drill(10, 0), drill(20, 0), drill(30, 0)]);
  const ctl = new AbortController();
  const insert = w.hands.insertInto;
  let n = 0;
  const hands = { ...w.hands, insertInto: async (...a: Parameters<typeof insert>) => { if (++n === 2) { ctl.abort(new Cancelled('takeover')); throw new Cancelled('takeover'); } return insert(...a); } } as RefuelHands;
  const r = await refuelRound(hands, { target: 10, reserve: 0, signal: ctl.signal });
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.interrupted, 'takeover');
  assert.deepEqual(r.machines.map((m) => [m.x, m.added]), [[10, 10]]);
  assert.deepEqual(r.unreachable.map((u) => [u.x, u.reason.split(':')[0]]), [[20, 'not finished'], [30, 'not visited']]);
  assert.equal(w.memory.recall('at', 'burner-mining-drill@20,0', { tick: 1, wall: 0 })?.stale, true, 'what it holds now is not known');
});

test('a machine that cannot be reached or looked at is reported, the others are still done', async () => {
  const w = world([drill(10, 0), drill(20, 0), drill(30, 0), drill(40, 0)], { walkFails: [20], lookFails: { 30: 'off screen' }, insertFails: { 40: 'out of reach' } });
  const r = await refuelRound(w.hands);
  assert.equal(r.ok, true);
  assert.deepEqual(r.unreachable.map((u) => [u.x, u.reason]), [[20, 'walk: no path'], [30, 'look: off screen']]);
  assert.deepEqual(r.machines.map((m) => [m.x, m.added, m.note]), [[10, 20, undefined], [40, 0, 'out of reach']]);
});

test('a machine that is gone is reported as gone', async () => {
  const w = world([drill(10, 0)]);
  w.machines.length = 0;
  const r = await refuelRound(w.hands, { machines: [{ name: 'burner-mining-drill', position: { x: 10, y: 0 } }] });
  assert.deepEqual(r.unreachable.map((u) => u.reason), ['nothing there any more']);
});

test('a machine that is gone is forgotten everywhere: its hover and placement facts leave Memory', async () => {
  const w = world([drill(10, 0), drill(30, 0)]);
  w.memory.remember('placed', 'burner-mining-drill@10,0', { name: 'burner-mining-drill', position: { x: 10, y: 0 } }, { tick: 1, wall: 0 });
  w.machines.splice(0, 1); // the first one is gone from the world
  await refuelRound(w.hands);
  assert.deepEqual(w.memory.keys('at'), ['burner-mining-drill@30,0']);
  assert.deepEqual(w.memory.keys('placed'), []);
});

test('walks the short way round, and not at all to a machine already within reach', async () => {
  const w = world([drill(50, 0), drill(5, 0), drill(30, 0), drill(100, 0)], { me: { x: 0, y: 0 } });
  const r = await refuelRound(w.hands);
  assert.deepEqual(r.machines.map((m) => m.x), [5, 30, 50, 100]);
  assert.ok(!w.log.includes('walk 5,0')); // 5 tiles away: in reach
  assert.deepEqual(shortWay({ x: 0, y: 0 }, [{ position: { x: 10, y: 0 } }, { position: { x: 1, y: 0 } }, { position: { x: 5, y: 0 } }]).map((m) => m.position.x), [1, 5, 10]);
  // 2-opt: a nearest-neighbour trap, the path from the origin to 0,10 / 6,6 / 10,0 / 0,-1
  const trap = shortWay({ x: 0, y: 0 }, [{ position: { x: 0, y: 10 } }, { position: { x: 0, y: -1 } }, { position: { x: 6, y: 6 } }, { position: { x: 10, y: 0 } }]);
  const len = (p: { position: Pos }[]) => p.reduce((s, m, i) => s + Math.hypot(m.position.x - (i ? p[i - 1].position.x : 0), m.position.y - (i ? p[i - 1].position.y : 0)), 0);
  assert.ok(len(trap) <= len([{ position: { x: 0, y: -1 } }, { position: { x: 10, y: 0 } }, { position: { x: 6, y: 6 } }, { position: { x: 0, y: 10 } }]) + 1e-9);
});

test('a named list wins over memory; no machines known is a plain failure', async () => {
  const w = world([drill(10, 0), drill(20, 0)]);
  const r = await refuelRound(w.hands, { machines: [{ name: 'burner-mining-drill', position: { x: 20, y: 0 } }] });
  assert.deepEqual(r.machines.map((m) => m.x), [20]);
  const none = await refuelRound(world([]).hands);
  assert.deepEqual([none.ok, (none as { reason: string }).reason], [false, 'no burner machine remembered: look_at your drills and furnaces first, or name them']);
  assert.equal((await refuelRound(w.hands, { target: 0 })).ok, false);
  assert.equal((await refuelRound(w.hands, { reserve: -1 })).ok, false);
});

test('placed machines count, ore tiles and chests do not; a hover that shows a fuel slot counts', () => {
  const m = new Memory();
  m.remember('placed', 'stone-furnace@1,1', { name: 'stone-furnace', position: { x: 1, y: 1 } }, { tick: 1, wall: 0 });
  m.remember('placed', 'wooden-chest@2,2', { name: 'wooden-chest', position: { x: 2, y: 2 } }, { tick: 1, wall: 0 });
  m.remember('at', 'stone-furnace@1,1', { name: 'stone-furnace', type: 'furnace', position: { x: 1, y: 1 } }, { tick: 2, wall: 0 }); // the same one, hovered
  m.remember('at', 'coal@5,5', { name: 'coal', type: 'resource', position: { x: 5, y: 5 } }, { tick: 2, wall: 0 });
  m.remember('at', 'x@6,6', { name: 'modded-burner', type: 'furnace', position: { x: 6, y: 6 }, fuel: [{ name: 'coal', count: 1 }] }, { tick: 2, wall: 0 });
  assert.deepEqual(rememberedBurners(m).map((x) => x.name).sort(), ['modded-burner', 'stone-furnace']);
});

test('a sense that throws mid-round ends it as ok false with the rows so far, and lets go of input', async () => {
  const w = world([drill(10, 0), drill(20, 0), drill(30, 0)], { throwOnLook: 5 }); // the third machine's first hover
  const r = await refuelRound(w.hands);
  assert.equal(r.ok, false);
  assert.match((r as { reason: string }).reason, /character is nil/);
  assert.equal(r.machines.length, 2);
  assert.ok(w.log.includes('release'));
  assert.equal(w.log.filter((l) => l === 'changed inventory').pop(), 'changed inventory'); // the inventory fact is stale at the end
});

test('time runs out: the machines not reached are listed', async () => {
  let t = 0;
  const w = world([drill(10, 0), drill(20, 0), drill(30, 0)]);
  const r = await refuelRound(w.hands, { maxSeconds: 5, now: () => (t += 3000) });
  assert.ok(r.machines.length < 3);
  assert.ok(r.unreachable.some((u) => u.reason === 'out of time'));
});

test('lookOnly: walks and hovers every machine, needs no coal, inserts nothing, reads no inventory', async () => {
  const w = world([drill(10, 0, 5), furnace(30, 0)], { coal: 0 });
  const r = await refuelRound(w.hands, { lookOnly: true });
  assert.equal(r.ok, true);
  assert.deepEqual(r.machines.map((m) => [m.x, m.added, m.had, m.status]), [[10, 0, 5, 'working'], [30, 0, 0, 'working']]);
  assert.deepEqual(w.log.filter((l) => /^insert/.test(l)), []);
});

test('collect: a furnace whose output is above half a stack is emptied and looked at again; exactly half is left alone', async () => {
  const full = { ...furnace(10, 0, 5), plates: 100, status: 'full_output' };
  const half = { ...furnace(20, 0, 5), plates: 50 };
  const over = { ...furnace(30, 0, 5), plates: 51 };
  const w = world([full, half, over], { coal: 200 });
  const r = await refuelRound(w.hands, { collect: { items: ['iron-plate'], above: 50 }, lookOnly: true });
  assert.equal(r.ok, true);
  assert.deepEqual(r.machines.map((m) => [m.x, m.took, m.status]), [[10, { 'iron-plate': 100 }, 'working'], [20, undefined, 'working'], [30, { 'iron-plate': 51 }, 'working']]);
  assert.deepEqual(w.log.filter((l) => /^take/.test(l)), ['take 10 iron-plate 100', 'take 30 iron-plate 51']);
  // not asked to collect: nothing is taken
  const none = world([{ ...furnace(10, 0, 5), plates: 100 }]);
  await refuelRound(none.hands, { lookOnly: true });
  assert.deepEqual(none.log.filter((l) => /^take/.test(l)), []);
});

test('priority machines are visited first and filled to the target; the rest share what is left', async () => {
  const w = world([drill(10, 0), drill(20, 0), drill(80, 0)], { coal: 40 });
  const r = await refuelRound(w.hands, { target: 25, reserve: 0, priority: [{ name: 'burner-mining-drill', position: { x: 80, y: 0 } }] });
  assert.equal(r.ok, true);
  assert.deepEqual(r.machines.map((m) => [m.x, m.added]), [[80, 25], [20, 8], [10, 7]]); // the far priority drill first, 25; then 15 shared over two
});

test('priority: a sense that throws mid-round still ends it as ok false with the rows so far', async () => {
  const w = world([drill(10, 0), drill(80, 0)], { coal: 40, throwOnLook: 3 });
  const r = await refuelRound(w.hands, { target: 25, reserve: 0, priority: [{ name: 'burner-mining-drill', position: { x: 80, y: 0 } }] });
  assert.equal(r.ok, false);
  assert.equal(r.machines[0].x, 80);
  assert.ok(w.log.includes('release'));
});

// ---- fetch: a short bag goes to a coal source ----
const chestAt = (w: ReturnType<typeof world>, x: number, coal: number | undefined, name = 'wooden-chest') =>
  w.memory.remember('at', `${name}@${x},0`, { name, type: 'container', position: { x, y: 0 }, ...(coal ? { contents: [{ name: 'coal', count: coal }] } : {}) }, { tick: 1, wall: 0 });
/** Hands of the fetch over a fake chest: take_from takes all of its coal (refused when it is not ours), put-back returns some. */
function fetchHands(w: ReturnType<typeof world>, chest: { held: number; refuse?: string; full?: boolean }, calls: string[] = []): CoalHands {
  let me: Pos = { x: 0, y: 0 };
  return {
    position: async () => me,
    carried: async () => w.coal(),
    walkTo: async (p) => { calls.push(`walk ${p.x}`); me = p; w.setMe(p); return { ok: true }; },
    takeFrom: async (e, item) => {
      calls.push(`take ${e.position.x} ${item}`);
      if (chest.refuse) return { ok: false, refused: true, reason: chest.refuse };
      const n = chest.held; chest.held = 0; w.addCoal(n);
      return { ok: true, taken: { coal: n } };
    },
    putBack: async (e, item, n) => { calls.push(`putback ${e.position.x} ${n}`); chest.held += n; w.addCoal(-n); return { ok: true }; },
    // a Ctrl+click on whole bag stacks: no slot is named, whatever the chest holds elsewhere; a full chest takes nothing
    putStacks: async (e, item, n) => {
      calls.push(`stacks ${e.position.x} ${n}`);
      if (chest.full) return { ok: false, moved: 0, reason: 'chest is full: the stack stayed in the bag' };
      const moved = Math.min(n, Math.floor(w.coal() / 50) * 50);
      chest.held += moved; w.addCoal(-moved);
      return { ok: true, moved };
    },
    clearCursor: async () => { calls.push('clearCursor'); },
    changed: () => {},
  };
}

/** The machines were last looked at holding what they hold now (the fake world remembers them without fuel). */
function seen(w: ReturnType<typeof world>) {
  for (const m of w.machines) w.memory.remember('at', `${m.name}@${m.position.x},${m.position.y}`, { name: m.name, type: m.type, position: m.position, status: m.status, ...(m.fuel ? { fuel: [{ name: 'coal', count: m.fuel }] } : {}) }, { tick: 1, wall: 0 });
}

test('fetch: bag with no coal and an own coal chest: one call takes coal, fuels all three, the chest keeps its goal', async () => {
  const w = world([drill(10, 0, 5), drill(12, 0, 5), furnace(14, 0, 5)], { coal: 0 }); // running, not dry
  seen(w);
  chestAt(w, 15, 40);
  const calls: string[] = [];
  const chest = { held: 40 };
  const r = await refuelRound(w.hands, { reserve: 0, fetch: { hands: fetchHands(w, chest, calls) } });
  assert.equal(r.ok, true);
  assert.ok(r.machines.every((m) => m.added > 0), 'every machine got fuel');
  assert.equal(chest.held, COAL_CHEST_KEEP, 'the chest was not drained below its goal');
  assert.equal(w.coal(), 0); // 40 taken, 10 put back, 30 burned in
  assert.ok(calls.some((c) => c === 'putback 15 10'));
  assert.ok(r.fetch?.some((l) => /took 30 coal/.test(l)));
});

test('fetch: a teammate exclusive chest is not taken from; the message says whose it is', async () => {
  const w = world([drill(10, 0)], { coal: 0 });
  chestAt(w, 15, 40);
  const chest = { held: 40, refuse: 'refused: take_from the wooden-chest at 15, 0: it is not yours (placed by nova)' };
  const r = await refuelRound(w.hands, { reserve: 0, fetch: { hands: fetchHands(w, chest) } });
  assert.equal(r.ok, false);
  assert.ok(!r.ok && /placed by nova/.test(r.reason), r.ok ? '' : r.reason);
  assert.equal(chest.held, 40);
  assert.equal(w.log.filter((l) => l.startsWith('insert')).length, 0);
});

test('fetch: a chest holding no more than the goal keeps is not taken from', async () => {
  const w = world([drill(10, 0, 5)], { coal: 0 }); // running, not dry
  seen(w);
  chestAt(w, 15, COAL_CHEST_KEEP); // exactly the boundary
  const calls: string[] = [];
  const r = await refuelRound(w.hands, { reserve: 0, fetch: { hands: fetchHands(w, { held: COAL_CHEST_KEEP }, calls) } });
  assert.equal(r.ok, false);
  assert.ok(!calls.some((c) => c.startsWith('take')));
  assert.ok(!r.ok && /holds 10 coal, the chest goal keeps 10/.test(r.reason));
});

test('fetch: a dry drill and a chest at the goal (10) that the guard skips as off limits: the failure says nothing was tried, not that the take failed', async () => {
  const w = world([drill(10, 0)], { coal: 0 });
  chestAt(w, 15, COAL_CHEST_KEEP);
  const hands: CoalHands = { ...fetchHands(w, { held: COAL_CHEST_KEEP }), takeFrom: async () => ({ ok: false, reason: 'off limits to you (refused before, or inside a human area): skipped' }) };
  const r = await refuelRound(w.hands, { reserve: 0, fetch: { hands } });
  assert.ok(!r.ok && /did not try to take coal from the wooden-chest at 15, 0 \(it held 10\): it is off limits to you/.test(r.reason) && !/could not take/.test(r.reason), r.ok ? '' : r.reason);
});

test('fetch: no source: the failure names what was looked for and the nearest known coal', async () => {
  const w = world([drill(10, 0)], { coal: 0 });
  w.memory.remember('map', 'a', { patches: [{ resource: 'coal', centroid: { x: 300, y: 0 } }] }, { tick: 1, wall: 0 });
  const r = await refuelRound(w.hands, { reserve: 10, fetch: { hands: fetchHands(w, { held: 0 }), gather: async () => ({ ok: true, gathered: 0 }) } });
  assert.equal(r.ok, false);
  assert.ok(!r.ok && /looked for coal/.test(r.reason) && /300, 0/.test(r.reason) && /60/.test(r.reason), r.ok ? '' : r.reason);
  const bare = await refuelRound(world([drill(10, 0)], { coal: 0 }).hands, { reserve: 10, fetch: { hands: fetchHands(world([]), { held: 0 }) } });
  assert.ok(!bare.ok && /no remembered chest holds coal; no coal patch charted/.test(bare.reason));
});

test('fetch: no chest and a patch within 60 tiles: hand-mines the amount, then fuels', async () => {
  const w = world([drill(10, 0)], { coal: 0 });
  w.memory.remember('map', 'a', { patches: [{ resource: 'coal', centroid: { x: 40, y: 0 } }] }, { tick: 1, wall: 0 });
  let asked = 0;
  const fetch: FetchOptions = { hands: fetchHands(w, { held: 0 }), gather: async (n) => { asked = n; w.addCoal(n); return { ok: true, gathered: n }; } };
  const r = await refuelRound(w.hands, { reserve: 0, fetch });
  assert.equal(r.ok, true);
  assert.equal(asked, 20);
  assert.equal(r.machines[0].added, 20);
});

test('fetch: a chat line during the fetch ends the call ok with interrupted chat and nothing fuelled', async () => {
  const w = world([drill(10, 0)], { coal: 0 });
  chestAt(w, 15, 40);
  const calls: string[] = [];
  const r = await refuelRound(w.hands, { reserve: 0, fetch: { hands: fetchHands(w, { held: 40 }, calls) }, signal: AbortSignal.abort(new Cancelled('chat')) });
  assert.equal(r.ok, true);
  assert.equal(r.ok && r.interrupted, 'chat');
  assert.deepEqual(calls, []);
  assert.equal(r.machines.length, 0);
  assert.ok(r.unreachable[0].reason.includes('chat line'));
});

test('fetch: without fetch options a short bag still fails at once, as before', async () => {
  const r = await refuelRound(world([drill(10, 0)], { coal: 10 }).hands, { reserve: 10 });
  assert.ok(!r.ok && /you carry 10 coal, and 10 must stay in the bag as the reserve/.test(r.reason));
});

test('fetch: dry drill and a chest with 12: the drill is fuelled first and the chest keeps what is left', async () => {
  const w = world([drill(10, 0)], { coal: 10 });
  chestAt(w, 15, 12);
  const chest = { held: 12 };
  const calls: string[] = [];
  const r = await refuelRound(w.hands, { reserve: 0, fetch: { hands: fetchHands(w, chest, calls) } });
  assert.equal(r.ok, true);
  assert.equal(r.machines[0].now, 20, 'the drill holds its target');
  assert.equal(chest.held, 2, 'the chest keeps what the drill did not need');
  assert.ok(calls.includes('putback 15 2'));
});

test('fetch: a dry drill and a chest at the goal (10): the chest is emptied for it', async () => {
  const w = world([drill(10, 0)], { coal: 0 });
  chestAt(w, 15, COAL_CHEST_KEEP);
  const chest = { held: COAL_CHEST_KEEP };
  const r = await refuelRound(w.hands, { reserve: 0, fetch: { hands: fetchHands(w, chest) } });
  assert.equal(r.ok, true);
  assert.equal(chest.held, 0);
  assert.equal(r.machines[0].added, 10);
});

test('fetch: nothing dry and a chest with 12: only 2 are taken, the chest keeps 10', async () => {
  const w = world([drill(10, 0, 10)], { coal: 0 }); // holds half its target: running
  seen(w);
  chestAt(w, 15, 12);
  const chest = { held: 12 };
  const r = await refuelRound(w.hands, { reserve: 0, fetch: { hands: fetchHands(w, chest) } });
  assert.equal(chest.held, COAL_CHEST_KEEP);
  assert.equal(r.machines[0].added, 2);
  // and a chest at the goal is left alone while nothing is dry
  const w2 = world([drill(10, 0, 10)], { coal: 0 });
  seen(w2);
  chestAt(w2, 15, COAL_CHEST_KEEP);
  const calls: string[] = [];
  await refuelRound(w2.hands, { reserve: 0, fetch: { hands: fetchHands(w2, { held: COAL_CHEST_KEEP }, calls) } });
  assert.ok(!calls.some((c) => c.startsWith('take')));
});

test('fetch: the put-back throws: the coal stays in the bag, the result says how much and where, the chest fact is stale', async () => {
  const w = world([drill(10, 0, 10)], { coal: 0 });
  seen(w);
  chestAt(w, 15, 40);
  const hands = { ...fetchHands(w, { held: 40 }), putBack: async () => { throw new Error('bridge lost'); } };
  const r = await refuelRound(w.hands, { reserve: 0, fetch: { hands } });
  const line = r.fetch?.find((l) => /could not put 10 back/.test(l)); // under 50 over the need: no whole stack goes; the chest keep amount (10) is a single-click return
  assert.ok(line && /bridge lost/.test(line) && /10 coal that belongs in the chest at 15, 0 is still in the bag/.test(line), String(r.fetch));
  assert.equal(w.memory.recall('at', 'wooden-chest@15,0', { tick: 1, wall: 0 })?.stale, true);
});

test('fetch: stopped right after the take: the hands refuse the put-back, and the result says how much coal in the bag belongs in the chest', async () => {
  const w = world([drill(10, 0)], { coal: 0 });
  chestAt(w, 15, 40);
  const chest = { held: 40 };
  const calls: string[] = [];
  const ctl = new AbortController();
  const f = fetchHands(w, chest, calls);
  const no = async () => { throw new Cancelled('chat'); }; // what every input of the real Player does after the stop
  const hands: CoalHands = { ...f, takeFrom: async (e, item) => { const t = await f.takeFrom(e, item); ctl.abort(new Cancelled('chat')); return t; }, putBack: no, putStacks: no, clearCursor: no, look: no, carried: async (item) => (ctl.signal.aborted ? no() : f.carried(item)) };
  const r = await refuelRound(w.hands, { reserve: 0, fetch: { hands }, signal: ctl.signal });
  assert.equal(r.ok && r.interrupted, 'chat');
  assert.match(String(r.fetch), /10 coal that belongs in the chest at 15, 0 is still in the bag/);
  assert.equal(r.machines.length, 0);
});


test('a chest take, taken or refused, voids only that chest\'s look: the looks at machines elsewhere stay fresh', async () => {
  for (const refuse of [undefined, 'refused: take_from the wooden-chest at 15, 0: it is not yours (placed by nova)']) {
    const w = world([drill(10, 0, 5), furnace(60, 0, 8)], { coal: 0 });
    seen(w);
    chestAt(w, 15, 40);
    const chest = { held: 40, ...(refuse ? { refuse } : {}) };
    const hands: CoalHands = { ...fetchHands(w, chest), changed: (k) => w.memory.invalidate(k) }; // as the real hands: the invalidation reaches Memory
    await takeCoalFromChests(hands, w.memory, { now: { tick: 50, wall: 0 }, need: 20, left: () => 60000 });
    const stale = (key: string) => w.memory.recall('at', key, { tick: 50, wall: 0 })!.stale;
    assert.equal(stale('burner-mining-drill@10,0'), false, `the drill's look, ${refuse ? 'refused' : 'taken'}`);
    assert.equal(stale('stone-furnace@60,0'), false, "the far furnace's look");
    assert.equal(stale('wooden-chest@15,0'), true, "the chest's own look");
  }
});

test('a round over the named machines leaves the look of a machine it did not visit fresh, and the fuelled ones hold the values after the fuel', async () => {
  const w = world([drill(10, 0, 5), drill(12, 0, 5), furnace(60, 0, 8)], { coal: 100 });
  seen(w);
  const r = await refuelRound(w.hands, { target: 20, reserve: 0, machines: [{ name: 'burner-mining-drill', position: { x: 10, y: 0 } }, { name: 'burner-mining-drill', position: { x: 12, y: 0 } }] });
  assert.equal(r.ok, true);
  const f = (key: string) => w.memory.recall<any>('at', key, { tick: 150, wall: 0 })!;
  for (const k of ['burner-mining-drill@10,0', 'burner-mining-drill@12,0']) {
    assert.equal(f(k).stale, false, k);
    assert.equal(f(k).value.fuel[0].count, 20, `${k} holds what the world holds after the fuel`);
  }
  assert.equal(f('stone-furnace@60,0').stale, false);
  assert.deepEqual(r.machines.map((m) => m.now), [20, 20]);
});

test('need 15 of 300 in the chest: the bag gains 15, the chest keeps the rest, the line says so', async () => {
  const w = world([drill(10, 0, 5)], { coal: 0 });
  seen(w);
  chestAt(w, 15, 300);
  const chest = { held: 300 };
  const calls: string[] = [];
  const r = await refuelRound(w.hands, { reserve: 0, fetch: { hands: fetchHands(w, chest, calls) } });
  assert.equal(r.ok, true);
  assert.equal(chest.held, 250, 'whole stacks only: no single-item return');
  assert.equal(w.coal(), 35, 'the bag kept one whole stack (50), 15 burned in');
  assert.ok(!calls.some((c) => c.startsWith('putback')), 'no single clicks');
  assert.deepEqual(calls.filter((c) => c.startsWith('stacks')), ['stacks 15 250']);
  assert.ok(r.fetch?.some((l) => /took 50 coal from the wooden-chest at 15, 0 \(it held 300, 250 went back\), left 250 in it/.test(l)), String(r.fetch));
});

test('the bag reserve is fetched too: need 15 plus the reserve of 10 leave the chest as one whole stack', async () => {
  const w = world([drill(10, 0, 5)], { coal: 0 });
  seen(w);
  chestAt(w, 15, 300);
  const chest = { held: 300 };
  await refuelRound(w.hands, { reserve: 10, fetch: { hands: fetchHands(w, chest) } });
  assert.equal(w.coal(), 50 - 15, 'the bag holds the stack, less the 15 burned in');
  assert.equal(chest.held, 250, 'need 25 rounded up to one stack of 50 left the chest');
});

test('dry machine and a chest of 8: the urgent rule still takes below the keep', async () => {
  const w = world([drill(10, 0, 0)], { coal: 0 });
  seen(w);
  chestAt(w, 15, 8);
  const chest = { held: 8 };
  const r = await refuelRound(w.hands, { reserve: 0, fetch: { hands: fetchHands(w, chest) } });
  assert.equal(chest.held, 0);
  assert.equal(r.machines[0].added, 8);
});

test('the bag already holds enough: no take', async () => {
  const w = world([drill(10, 0, 5)], { coal: 40 });
  seen(w);
  chestAt(w, 15, 300);
  const calls: string[] = [];
  await refuelRound(w.hands, { reserve: 10, fetch: { hands: fetchHands(w, { held: 300 }, calls) } });
  assert.ok(!calls.some((c) => c.startsWith('take')));
});

test('a chest with other items in its first slot: the coal still goes back, by stacks, no slot named', async () => {
  const w = world([drill(10, 0, 10)], { coal: 0 });
  seen(w);
  chestAt(w, 15, 300);
  const calls: string[] = [];
  const chest = { held: 300 };
  const hands: CoalHands = { ...fetchHands(w, chest, calls), putBack: async () => ({ ok: false, reason: 'slot holds iron-plate' }) }; // slot-bound singles would fail here
  const r = await refuelRound(w.hands, { reserve: 0, fetch: { hands } });
  assert.equal(chest.held, 250);
  assert.ok(r.fetch?.some((l) => /250 went back/.test(l)), String(r.fetch));
});

test('coal taken out goes back marked as a put-back', async () => {
  const w = world([drill(10, 0, 10)], { coal: 0 });
  seen(w);
  chestAt(w, 15, 300);
  const f = fetchHands(w, { held: 300 }), marks: unknown[] = [];
  await refuelRound(w.hands, { reserve: 0, fetch: { hands: { ...f, putStacks: async (e, item, n, back) => { marks.push(back); return f.putStacks!(e, item, n); } } } });
  assert.deepEqual(marks, [true]);
});

test('a full chest: the stacks stay in the bag, the line says how many, the cursor is cleared', async () => {
  const w = world([drill(10, 0, 10)], { coal: 0 });
  seen(w);
  chestAt(w, 15, 300);
  const calls: string[] = [];
  const chest = { held: 300, full: true };
  const r = await refuelRound(w.hands, { reserve: 0, fetch: { hands: fetchHands(w, chest, calls) } });
  const line = r.fetch?.find((l) => /could not put 250 back: chest is full/.test(l));
  assert.ok(line && /250 coal that belongs in the chest at 15, 0 is still in the bag/.test(line), String(r.fetch));
  assert.ok(calls.includes('clearCursor'), 'the routine clears the hand itself');
  assert.equal(w.coal(), 290, 'nothing lost: 300 in the bag, 10 burned in');
});

test('stacks that go partway: what went is counted, the rest is reported as still in the bag', async () => {
  const w = world([drill(10, 0, 10)], { coal: 0 });
  seen(w);
  chestAt(w, 15, 300);
  const base = fetchHands(w, { held: 300 });
  const hands: CoalHands = { ...base, putStacks: async (e, item, n) => { w.addCoal(-100); return { ok: false, moved: 100, reason: 'chest is full' }; } };
  const r = await refuelRound(w.hands, { reserve: 0, fetch: { hands } });
  assert.ok(r.fetch?.some((l) => /could not put 150 back after 100: chest is full; 150 coal/.test(l)), String(r.fetch));
});

test('the cursor is cleared after a put-back that throws', async () => {
  const w = world([drill(10, 0, 10)], { coal: 0 });
  seen(w);
  chestAt(w, 15, 300);
  const calls: string[] = [];
  const hands: CoalHands = { ...fetchHands(w, { held: 300 }, calls), putStacks: async () => { throw new Error('bridge lost'); } };
  await refuelRound(w.hands, { reserve: 0, fetch: { hands } });
  assert.ok(calls.includes('clearCursor'));
});

// --- a chest a coal drill fills, looked at empty: reckoned to refill (the estimate), so it is a coal source again ---
const CH = { x: 15, y: 40 }, DR = { x: 13, y: 40 };
/** A wooden chest looked at empty at tick `at`, and the coal drill that drops into it looked at the same tick (status and fuel as given). */
function drillChest(w: ReturnType<typeof world>, at: number, d: { status?: string; fuel?: number; drillAt?: number } = {}, chestPos = CH) {
  w.memory.remember('at', `wooden-chest@${chestPos.x},${chestPos.y}`, { name: 'wooden-chest', type: 'container', position: chestPos, contents: [] }, { tick: at, wall: 0 });
  w.memory.remember('at', 'burner-mining-drill@coal', { name: 'burner-mining-drill', type: 'mining-drill', position: DR, status: d.status ?? 'working', ...(d.fuel === 0 ? {} : { fuel: [{ name: 'coal', count: d.fuel ?? 20 }] }), mining_target: { name: 'coal', position: DR }, drop_target: { name: 'wooden-chest', position: chestPos } }, { tick: d.drillAt ?? at, wall: 0 });
}
const T0 = 1000, secs = (s: number) => ({ tick: T0 + s * 60, wall: 0 });
const take = (w: ReturnType<typeof world>, chest: { held: number }, s: number, need = 20, calls: string[] = []) =>
  takeCoalFromChests(fetchHands(w, chest, calls), w.memory, { now: secs(s), need, left: () => 60_000 });

test('the rate in use is the game data speed of a burner mining drill on coal, halved', () => {
  const d = loadGameData().drills['burner-mining-drill'];
  assert.equal(DRILL_COAL_RATE, d.speed * 0.5);
});

test('drill-fed chest seen empty 300 s ago: a source again with an estimate of 37; the take walks there and takes by the usual gesture', async () => {
  const w = world([], { coal: 0 });
  drillChest(w, T0);
  const list = coalChests(w.memory, secs(300), { x: 0, y: 0 });
  assert.deepEqual(list.map((c) => [c.name, c.position, c.known, c.estimate]), [['wooden-chest', CH, undefined, { count: 37, ageSeconds: 300 }]]);
  const chest = { held: 40 }, calls: string[] = [];
  const r = await take(w, chest, 300, 20, calls);
  assert.ok(calls.includes('take 15 coal'), calls.join());
  assert.ok(r.took.some((l) => /^took/.test(l)), r.took.join());
  assert.equal(chest.held, COAL_CHEST_KEEP, 'the chest keeps its goal; the fetch takes only what it needs');
});

test('seen empty 20 s ago: not yet a source; the note says it is an estimate, and nothing is walked to', async () => {
  const w = world([], { coal: 0 });
  drillChest(w, T0);
  assert.deepEqual(coalChests(w.memory, secs(20), { x: 0, y: 0 }), []);
  const chest = { held: 40 }, calls: string[] = [];
  const r = await take(w, chest, 20, 20, calls);
  assert.deepEqual(calls, []);
  assert.deepEqual(r.took, ['the chest at 15, 40 that your coal drill fills probably holds about 2 coal by now (empty 20 s ago): too little yet']);
});

test('the source threshold is the smaller of what the fetch needs and 10: 3 needed, 3 estimated (24 s) is a source, 23 s is not', () => {
  const w = world([], { coal: 0 });
  drillChest(w, T0);
  assert.equal(coalChests(w.memory, secs(24), { x: 0, y: 0 }, 3).length, 1); // 0.125 * 24 = 3
  assert.equal(coalChests(w.memory, secs(23), { x: 0, y: 0 }, 3).length, 0);
  assert.equal(coalChests(w.memory, secs(79), { x: 0, y: 0 }, 50).length, 0); // need 50: threshold 10 = 80 s
  assert.equal(coalChests(w.memory, secs(80), { x: 0, y: 0 }, 50).length, 1);
});

test('the coal drill seen with no fuel: the chest is not a source; the note says to fuel the drill first', async () => {
  const w = world([], { coal: 0 });
  drillChest(w, T0, { status: 'no_fuel', fuel: 0 });
  assert.deepEqual(coalChests(w.memory, secs(900), { x: 0, y: 0 }), []);
  const r = await take(w, { held: 40 }, 900);
  assert.equal(r.took.length, 1);
  assert.match(r.took[0], /coal drill at 13, 40 has no fuel/);
  assert.match(r.took[0], /gather a little coal by hand and fuel the coal drill first/);
});

test('the drill runs only as long as the fuel its last look showed: 2 coal last 53 s, so a look long ago adds 6 coal and no more', () => {
  const w = world([], { coal: 0 });
  drillChest(w, T0, { fuel: 2 });
  const r = refillChests(w.memory, secs(3000))[0];
  assert.equal(r.estimate, 6); // 53.3 s * 0.125
  assert.equal(r.source, false);
  assert.equal(r.why, 'few');
});

test('two empty visits in a row: the chest waits 5 minutes, then it is a source again', async () => {
  const w = world([], { coal: 0 });
  drillChest(w, T0);
  const chest = { held: 0 };
  await take(w, chest, 300); // visit 1: empty (nothing taken)
  drillChest(w, T0 + 300 * 60); // the look after the take: empty again, estimate restarts
  assert.equal(coalChests(w.memory, secs(300 + 100), { x: 0, y: 0 }).length, 1, 'after one empty visit the estimate may still bring it back');
  await take(w, chest, 400); // visit 2: empty
  drillChest(w, T0 + 400 * 60);
  const calls: string[] = [];
  const r = await take(w, chest, 400 + 200, 20, calls); // estimate 25, but the chest waits
  assert.deepEqual(calls, []);
  assert.match(r.took[0], /found empty 2 times in a row: it waits 5 minutes/);
  assert.equal(coalChests(w.memory, secs(400 + EMPTY_WAIT_SECONDS - 1), { x: 0, y: 0 }).length, 0);
  assert.equal(coalChests(w.memory, secs(400 + EMPTY_WAIT_SECONDS), { x: 0, y: 0 }).length, 1, 'the wait ends at exactly 300 s');
});

test('a visit that gave coal clears the count', async () => {
  const w = world([], { coal: 0 });
  drillChest(w, T0);
  await take(w, { held: 0 }, 300);
  const got = await take(w, { held: 40 }, 310);
  assert.ok(got.took.some((l) => /^took/.test(l)));
  assert.equal(w.memory.recall('coalvisit', '15,40', secs(320)), undefined);
});

test('a plain chest (no drill) seen empty is never a source, as before; a chest a drill fills but never looked at still is', async () => {
  const w = world([], { coal: 0 });
  w.memory.remember('at', 'wooden-chest@15,40', { name: 'wooden-chest', type: 'container', position: CH, contents: [] }, { tick: T0, wall: 0 });
  assert.deepEqual(coalChests(w.memory, secs(5000), { x: 0, y: 0 }), []);
  assert.deepEqual(refillChests(w.memory, secs(5000)), []);
  const w2 = world([], { coal: 0 });
  w2.memory.remember('at', 'd', { name: 'burner-mining-drill', type: 'mining-drill', position: DR, status: 'working', fuel: [{ name: 'coal', count: 5 }], mining_target: { name: 'coal', position: DR }, drop_target: { name: 'wooden-chest', position: CH } }, { tick: T0, wall: 0 });
  assert.equal(coalChests(w2.memory, secs(0), { x: 0, y: 0 }).length, 1);
});

test('a chest that held coal by its last look is unchanged: known count, the keep rule still skips it at 10', async () => {
  const w = world([], { coal: 0 });
  drillChest(w, T0);
  w.memory.remember('at', 'wooden-chest@15,40', { name: 'wooden-chest', type: 'container', position: CH, contents: [{ name: 'coal', count: 10 }] }, { tick: T0, wall: 0 });
  const list = coalChests(w.memory, secs(900), { x: 0, y: 0 });
  assert.deepEqual(list.map((c) => [c.known, c.estimate]), [[10, undefined]]);
  const calls: string[] = [];
  const r = await take(w, { held: 10 }, 900, 20, calls);
  assert.deepEqual(calls, []);
  assert.match(r.took[0], /holds 10 coal, the chest goal keeps 10/);
});

test('refuel_round end to end: bag empty, two dry furnaces, a drill-fed chest seen empty 300 s ago: it fetches from the chest and fuels, no hand-mining', async () => {
  const w = world([furnace(40, 0), furnace(42, 0)], { coal: 0 });
  seen(w);
  drillChest(w, T0);
  const chest = { held: 60 }, calls: string[] = [];
  const hands = { ...w.hands, self: async () => ({ position: (await w.hands.self()).position, tick: T0 + 300 * 60 }) } as unknown as RefuelHands;
  let gathered = 0;
  const r = await refuelRound(hands, { reserve: 0, fetch: { hands: fetchHands(w, chest, calls), gather: async () => { gathered++; return { ok: true, gathered: 0 }; } } });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(gathered, 0);
  assert.ok(r.machines.every((m) => m.added > 0), JSON.stringify(r.machines));
  assert.ok(calls.includes('take 15 coal'));
});

test('refillNote: the words say it is an estimate', () => {
  const w = world([], { coal: 0 });
  drillChest(w, T0);
  assert.equal(refillNote(refillChests(w.memory, secs(300))[0]), 'the chest at 15, 40 that your coal drill fills probably holds about 37 coal by now (empty 300 s ago)');
});

test('collect takes the output slot only: the iron plates a steel furnace holds as input stay, its steel comes out', async () => {
  const w = world([{ ...furnace(10, 0, 5), name: 'steel-furnace' }]);
  const slots: Record<string, { slot: number; name: string; count: number }[]> = { fuel: [{ slot: 1, name: 'coal', count: 5 }], input: [{ slot: 1, name: 'iron-plate', count: 100 }], output: [{ slot: 1, name: 'steel-plate', count: 60 }] };
  const bag: Record<string, number> = {};
  let pointed = '';
  // the real takeFrom over a fake window: a Ctrl+click on a slot moves that slot's stack to the bag
  const player = Object.assign(Object.create(Player.prototype), {
    inReach: async () => ({ ok: true, entity: {} }), clearCursor: async () => ({ ok: true }), closeGui: async () => ({ ok: true }),
    self: async () => ({ inventory: Object.entries(bag).map(([name, count]) => ({ name, count })) }),
    openEntity: async () => ({ ok: true, opened: { name: 'steel-furnace', inventories: Object.fromEntries(Object.entries(slots).map(([k, items]) => [k, { size: 1, items }])) } }),
    ammoSlots: async () => [],
    loadGun: async () => ({ ok: true, loaded: 0 }),
    guiSlot: async (_o: unknown, role: string) => { pointed = role; return { ok: true, at: { x: 0, y: 0 } }; },
    ctrlClick: async () => { for (const s of slots[pointed]) bag[s.name] = (bag[s.name] ?? 0) + s.count; slots[pointed] = []; },
    until: async (f: () => Promise<unknown>, held: (v: any) => boolean) => { const value = await f(); return { held: held(value), value }; },
  }) as Player;
  w.hands.takeFrom = player.takeFrom.bind(player);
  const look = w.hands.looks.at;
  w.hands.looks.at = (async (...a: Parameters<typeof look>) => { const r = await look(...a); if (r.ok) r.value.contents = [...slots.input, ...slots.output].map(({ name, count }) => ({ name, count })); return r; }) as typeof look;
  const r = await refuelRound(w.hands, { collect: { items: ['iron-plate', 'steel-plate'], above: 50 }, lookOnly: true });
  assert.equal(r.ok, true);
  assert.deepEqual(r.machines[0].took, { 'steel-plate': 60 });
  assert.equal(slots.input[0].count, 100);
  assert.deepEqual(bag, { 'steel-plate': 60 });
});

// ---- a chest that feeds a machine through an inserter ----
/** A coal chest at 15,0 with an inserter at 16,0 and a furnace beyond it. */
function feeding(coal: number, machines: M[] = []) {
  const w = world(machines, { coal: 0 });
  chestAt(w, 15, coal);
  w.memory.remember('placed', 'burner-inserter@16,0', { name: 'burner-inserter', position: { x: 16, y: 0 } }, { tick: 1, wall: 0 });
  w.memory.remember('at', 'stone-furnace@17.5,0.5', { name: 'stone-furnace', type: 'furnace', position: { x: 17.5, y: 0.5 } }, { tick: 1, wall: 0 });
  return w;
}
const fetch = (w: ReturnType<typeof world>, chest: { held: number }, more: { urgent?: number; boiler?: number } = {}) =>
  takeCoalFromChests(fetchHands(w, chest), w.memory, { now: { tick: 50, wall: 0 }, need: 100, left: () => 60000, ...more });

test('a chest that feeds a machine keeps 20; a plain chest keeps 10', async () => {
  const chest = { held: 60 };
  await fetch(feeding(60), chest);
  assert.equal(chest.held, COAL_FEED_KEEP);
  const plain = { held: 60 }, w = world([], { coal: 0 });
  chestAt(w, 15, 60);
  await fetch(w, plain);
  assert.equal(plain.held, COAL_CHEST_KEEP);
});

test('a feeding chest holding exactly 20 is left alone, also for a dry drill', async () => {
  const chest = { held: COAL_FEED_KEEP };
  const r = await fetch(feeding(COAL_FEED_KEEP), chest, { urgent: 40 });
  assert.equal(chest.held, 20);
  assert.match(r.took.join(), /feeds a machine through an inserter: 20 stay in it/);
});

test('the own boiler going dark is the one reason to take a feeding chest under 20, and it is said', async () => {
  const chest = { held: 30 };
  const r = await fetch(feeding(30), chest, { urgent: 40, boiler: 25 });
  assert.equal(chest.held, 5);
  assert.match(r.took.join(), /your boiler would go dark/);
  // through the round: a dry boiler is what makes it urgent
  const w = feeding(30, [{ name: 'boiler', type: 'boiler', position: { x: 3, y: 0 }, fuel: 0, status: 'no_fuel' }]);
  const c = { held: 30 };
  const rr = await refuelRound(w.hands, { reserve: 0, machines: [w.machines[0]], fetch: { hands: fetchHands(w, c) } });
  assert.equal(c.held, 10); // the boiler's target is 20 coal: that much leaves, and no more
  assert.match(rr.fetch!.join(), /your boiler would go dark/);
});

test('feedsMachine: only a straight inserter line from the chest to a machine counts', () => {
  const w = feeding(60);
  assert.equal(feedsMachine(w.memory, { tick: 50, wall: 0 }, { x: 15, y: 0 }), true);
  assert.equal(feedsMachine(w.memory, { tick: 50, wall: 0 }, { x: 15, y: 1 }), false);
  w.memory.forget('at', 'stone-furnace@17.5,0.5');
  assert.equal(feedsMachine(w.memory, { tick: 50, wall: 0 }, { x: 15, y: 0 }), false);
});
