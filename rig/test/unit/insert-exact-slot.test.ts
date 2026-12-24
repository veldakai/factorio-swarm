// insertInto with a count through slot clicks, on the real Player against a fake bag, hand and slot: whatever goes wrong, never
// more than asked goes into the machine, and the reported count is what went in.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Player } from '../../src/player.ts';

type Click = { at: 'bag' | 'slot'; right: boolean; no: number };
type Over = { bag?: number; on?: (c: Click, w: World) => 'lost' | 'stop' | void };
type World = { bag: number; hand: number; slot: number; put: number; clicks: number };

function fake(over: Over = {}) {
  const w: World = { bag: over.bag ?? 200, hand: 0, slot: 0, put: 0, clicks: 0 };
  const click = (at: 'bag' | 'slot', right: boolean) => {
    const what = over.on?.({ at, right, no: ++w.clicks }, w);
    if (what === 'stop') throw new Error('stopped');
    if (what === 'lost') return;
    if (at === 'bag') {
      if (!w.hand) { const k = right ? Math.ceil(w.bag / 2) : w.bag; w.hand = k; w.bag -= k; }
      else if (right) { w.hand--; w.bag++; }
    } else {
      const k = right ? Math.min(1, w.hand) : w.hand;
      w.hand -= k; w.slot += k; w.put += k;
    }
  };
  const p: any = Object.create(Player.prototype);
  const opened = () => ({ name: 'stone-furnace', type: 'furnace', inventories: { fuel: { size: 1, items: [] } } });
  Object.assign(p, {
    bridge: { raw: async (o: { code: string }) => ({ ok: true, result: o.code.includes('get_main_inventory') ? JSON.stringify(w.bag ? [[1, 'coal', w.bag]] : []) : '{"fuel":true,"stack":100}' }) },
    inReach: async () => ({ ok: true, entity: {} }),
    held: async () => w.bag + w.hand,
    openEntity: async () => ({ ok: true, opened: opened() }),
    closeGui: async () => ({ ok: true }),
    clearCursor: async () => { w.bag += w.hand; w.hand = 0; return { ok: true }; },
    slotOf: async () => ({ ok: true, at: { x: 1, y: 0 }, opened: opened(), item: w.slot ? { name: 'coal', count: w.slot } : null }),
    guiSlot: async () => ({ ok: true, at: { x: 0, y: 0 } }),
    self: async () => ({ cursor: w.hand ? { name: 'coal', count: w.hand } : null }),
    click: async (at: { x: number }, button?: number) => click(at.x ? 'slot' : 'bag', button !== undefined && button !== 1),
    seq: async (ops: any[]) => click(ops[0].x ? 'slot' : 'bag', true),
    until: async (read: () => Promise<any>, ok: (v: any) => boolean) => { const value = await read(); return { held: ok(value), value }; },
  });
  return { w, p, run: (count: number) => p.insertInto({ name: 'stone-furnace', position: { x: 0, y: 0 } }, 'coal', count) };
}

// counts that split every way: a whole stack, a half, a half with put-backs, singles
const COUNTS = [3, 19, 30, 50, 100];

/** Below 20 the count is met exactly, from 20 up to a fifth short. */
function landed(w: World, r: any, count: number) {
  assert.ok(w.put <= count, `${w.put} of ${count}`);
  assert.deepEqual(r, { ok: true, moved: w.put, requested: count });
  assert.equal(w.hand, 0);
}

test('nothing goes wrong: the count lands', async () => {
  for (const count of COUNTS) {
    const f = fake();
    landed(f.w, await f.run(count), count);
    assert.ok(f.w.put >= (count >= 20 ? count - Math.floor(count / 5) : count), `${f.w.put} of ${count}`);
  }
});

test('a rocket silo gets every one of 30 without options, an assembling machine up to a fifth fewer unless about is false', async () => {
  const into = async (name: string, type: string, opts?: object) => {
    const f = fake();
    const opened = () => ({ name, type, recipe: 'r', inventories: { input: { size: 3, items: [] } } });
    const raw = f.p.bridge.raw;
    f.p.bridge = { raw: async (o: { code: string }) => (o.code.includes('prototypes.recipe') ? { ok: true, result: '{"names":["coal"]}' } : raw(o)) };
    f.p.openEntity = async () => ({ ok: true, opened: opened() });
    f.p.slotOf = async () => ({ ok: true, at: { x: 1, y: 0 }, opened: opened(), item: f.w.slot ? { name: 'coal', count: f.w.slot } : null });
    const r = await f.p.insertInto({ name, position: { x: 0, y: 0 } }, 'coal', 30, opts);
    assert.deepEqual([r.moved, f.w.hand], [f.w.put, 0]);
    return f.w.put;
  };
  assert.equal(await into('rocket-silo', 'rocket-silo'), 30);
  assert.equal(await into('assembling-machine-3', 'assembling-machine', { about: false }), 30);
  assert.equal(await into('assembling-machine-3', 'assembling-machine'), 24);
});

test('stopped at any click: never more than asked in the slot', async () => {
  for (const count of COUNTS) {
    for (let no = 1; ; no++) {
      const f = fake({ on: (c) => (c.no === no ? 'stop' : undefined) });
      const stopped = await f.run(count).then(() => false, (e: Error) => (assert.equal(e.message, 'stopped'), true));
      assert.ok(f.w.put <= count, `stop at click ${no}: ${f.w.put} of ${count}`);
      if (!stopped) break;
      assert.equal(f.w.hand, 0);
    }
  }
});

test('any one click that does not register: never more than asked, and the report is true', async () => {
  for (const count of COUNTS) {
    for (let no = 1; no <= 40; no++) {
      const f = fake({ on: (c) => (c.no === no ? 'lost' : undefined) });
      const r = await f.run(count);
      assert.ok(f.w.put <= count, `lost click ${no}: ${f.w.put} of ${count}`);
      assert.equal(r.moved, f.w.put, `lost click ${no}`);
    }
  }
});

test('a machine that consumes and an inserter that adds change neither the amount put in nor the report', async () => {
  for (const change of [-2, 5]) {
    for (const count of COUNTS) {
      const f = fake({ on: (_c, w) => { w.slot = Math.max(0, w.slot + change); } });
      landed(f.w, await f.run(count), count);
    }
  }
});

test('a bag stack that grows (crafting) before any click: never more than asked', async () => {
  for (const count of [...COUNTS, 40]) {
    for (let no = 1; no <= 25; no++) {
      const f = fake({ bag: count === 40 ? 80 : 200, on: (c, w) => { if (c.no === no) w.bag += 3; } });
      landed(f.w, await f.run(count), count);
    }
  }
});

test('the hand holds more than asked after the pick up: nothing is clicked into the slot, it plans again', async () => {
  const into: number[] = [];
  const f = fake({ bag: 80, on: (c, w) => { if (c.no === 1) w.bag = 83; if (c.at === 'slot') into.push(w.hand); } });
  landed(f.w, await f.run(40), 40);
  assert.ok(into.every((h) => h <= 40), String(into));
});

test('a slow window does not use up the time for counting fuel: the count lands', async (t) => {
  let now = 0;
  t.mock.method(Date, 'now', () => now);
  const f = fake();
  const open = f.p.openEntity;
  f.p.openEntity = async () => { now += 2000; return open(); };
  landed(f.w, await f.run(30), 30);
});

test('one empty cell in the bag: the surplus goes back into it, not to where the stack came from', async () => {
  let hand = 0, main = 2;
  const asked: number[] = [];
  const p: any = Object.create(Player.prototype);
  Object.assign(p, {
    bridge: { raw: async (o: { code: string }) => ({ ok: true, result: o.code.includes('count') ? '[[1,"coal",50]]' : String(main) }) },
    self: async () => ({ cursor: hand ? { name: 'coal', count: hand } : null }),
    guiSlot: async (_o: unknown, _r: string, slot: number) => { asked.push(slot); return { ok: true, at: slot }; },
    click: async (at: unknown) => { if (at === 'slot') hand = 0; else hand = 50; },
    rightClicks: async (_at: unknown, n: number) => { hand -= n; },
    until: async (read: () => Promise<any>) => ({ held: true, value: await read() }),
  });
  const r = await p.putFromBag({}, 'slot', 'coal', 45, 45);
  assert.deepEqual([r.ok, r.count, asked], [true, 45, [1, 2]]);
});
