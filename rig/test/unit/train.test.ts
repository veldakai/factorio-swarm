import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scheduleList, schedulePane, trainTree, type Tree, type Widget } from '../../src/layout.ts';
import { listed, setTrainSchedule, wanted } from '../../src/routines/train-schedule.ts';
import { cell, placeTrain, placeTrainStop, type TrainHands } from '../../src/routines/train-place.ts';
import { trainTool, trainToolWith } from '../../../agent/src/train-tool.ts';
import { useNests } from '../../../agent/src/losses-nests.ts';
import { Player } from '../../src/player.ts';
import type { Pos } from '../../src/senses.ts';

/** The locomotive window as recorded on 2.1.28 (1280x720 lab client), the parts the reader uses: TrainGui lies at depth 6, the switch and
 *  the schedule inside it, two stops with a condition each. */
function recorded(): Tree {
  const widgets: Widget[] = [], children: number[][] = [];
  const add = (cls: string, x: number, y: number, w: number, h: number, parent: number, index = 0): number => {
    const i = widgets.length, rect = { x, y, w, h };
    widgets.push({ i, cls, rect, clip: rect, depth: parent < 0 ? 1 : widgets[parent]!.depth + 1, index, parent, toggled: null });
    children.push([]);
    if (parent >= 0) children[parent]!.push(i);
    return i;
  };
  let at = add('agui::TopContainer', 0, 0, 1280, 720, -1);
  for (const cls of ['agui::Window', 'agui::VerticalFlow', 'agui::HorizontalFlow', 'agui::Frame']) at = add(cls, 0, 0, 1280, 720, at);
  const win = add('TrainGui', 8, 25, 1265, 688, at);
  const sw = add('LabeledSwitch', 25, 218, 91, 13, win, 4);
  add('agui::Label', 25, 218, 38, 13, sw, 0);
  add('agui::Label', 88, 218, 28, 13, sw, 2);
  const gui = add('ScheduleGui', 15, 277, 260, 426, win);
  const pane = add('agui::VerticalScrollPane', 20, 280, 250, 421, gui, 1);
  const flow = add('agui::VerticalFlow', 23, 282, 245, 416, pane);
  add('agui::TextButton', 23, 382, 245, 23, flow, 1); // add station
  add('agui::Frame', 23, 407, 245, 23, flow, 2); // interrupts
  return { widgets, children };
}

test('the recorded locomotive window is read as a flight plan only through trainTree', () => {
  const t = recorded();
  assert.equal(schedulePane(t), null);
  const p = schedulePane(trainTree(t))!;
  assert.deepEqual(p.automatic.rect, { x: 25, y: 218, w: 38, h: 13 });
  assert.deepEqual(p.paused.rect, { x: 88, y: 218, w: 28, h: 13 });
  assert.deepEqual(p.add?.rect, { x: 23, y: 382, w: 245, h: 23 });
  assert.equal(p.stops.size, 0);
  assert.equal(scheduleList(t, 'stations'), null);
  assert.equal(t.widgets.find((w) => w.cls === 'TrainGui')!.depth, 6); // the given tree is not changed
});

test('names, conditions, rail cells', () => {
  assert.deepEqual(listed(['b', 'A', 'b']), ['A', 'b']);
  assert.deepEqual(wanted('a', 'b'), [{ station: 'a', conditions: ['full'] }, { station: 'b', conditions: ['empty'] }]);
  assert.deepEqual([cell(1000), cell(1001), cell(1001.9), cell(1002), cell(-1)], [1001, 1001, 1001, 1003, -1]);
});

/** Hands that see no rail and hold nothing: every click or key is a failure. */
const bare = (nearby: unknown[] = [], dead = false) => {
  const calls: string[] = [];
  const h = new Proxy({}, {
    get: (_, k) => {
      if (k === 'bridge' || k === 'name') return 'x';
      return async () => {
        calls.push(String(k));
        if (k === 'nearby') { if (dead) throw new Error('dead'); return nearby; }
        if (k === 'self') return { inventory: [], cursor: null, position: { x: 0, y: 0 }, reach: null };
        return { ok: true };
      };
    },
  }) as unknown as TrainHands;
  return { h, calls };
};

test('a stop or a train without straight rail of the right axis is refused, nothing placed', async () => {
  const none = bare();
  const stop = await placeTrainStop(none.h, { rail: { x: 10, y: 10 }, heading: 'east' });
  assert.match((stop as { reason: string }).reason, /no straight ground rail running east-west at 11, 11/);
  const northSouth = bare([{ direction: 0 }]);
  const train = await placeTrain(northSouth.h, { at: { x: 0, y: 1 }, heading: 'west', fuel: 'coal' });
  assert.match((train as { reason: string }).reason, /rail is not straight and whole/);
  for (const c of [...none.calls, ...northSouth.calls]) assert.doesNotMatch(c, /place|tap|click|pickItem/);
});

test('a sense that throws ends as a refusal with the input released', async () => {
  const { h, calls } = bare([], true);
  assert.deepEqual(await placeTrainStop(h, { rail: { x: 1, y: 1 }, heading: 'east' }), { ok: false, reason: 'dead' });
  assert.ok(calls.includes('releaseAll'));
});

test('a schedule needs two different stops', async () => {
  const r = await setTrainSchedule({} as never, { locomotive: { x: 0, y: 0 }, load: 'a', unload: 'a' });
  assert.match((r as { reason: string }).reason, /two different stop names/);
});

test('the tool refuses a call that lacks what its action needs, before any routine', async () => {
  const never = async () => { throw new Error('called'); };
  const tool = trainToolWith({ placeTrainStop: never, placeTrain: never, setTrainSchedule: never, trainStatus: never });
  const run = async (i: Record<string, unknown>) => (await tool.run({} as never, { x: 1, y: 1, heading: '', fuel: '', load: '', unload: '', reason: '', ...i }) as { ok: boolean; reason: string }).reason;
  assert.match(await run({ action: 'drive' }), /action is/);
  assert.match(await run({ action: 'stop' }), /give heading/);
  assert.match(await run({ action: 'train', heading: 'east' }), /give fuel/);
  assert.match(await run({ action: 'schedule', load: 'a', unload: 'a' }), /two different/);
  assert.match(await run({ action: 'status', x: NaN }), /give x and y/);
});

const loco = { name: 'locomotive', position: { x: -192, y: 49 } };
/** A Player beside a locomotive: what the read answers, and each gesture it then makes. */
const fuelling = (o: { speed?: number; fuel?: boolean; room?: number } = {}) => {
  const did: string[] = [];
  // carried: bag and hand together. A whole hand stack that goes in is followed by the next from the bag, as in the game.
  let carried = 80, hand = 0, room = o.room ?? 1000;
  const step = (name: string) => async () => { did.push(name); return { ok: true }; };
  const p = Object.assign(Object.create(Player.prototype) as object, {
    name: 'x',
    bridge: { raw: async () => ({ ok: true, result: JSON.stringify({ speed: o.speed ?? 0, fuel: o.fuel ?? true }) }) },
    startCost() {}, endCost() {}, async returnBorrowed() {}, async releaseAll() {},
    async have() { return carried; }, async held() { return carried; }, async handOut() { return { ok: false }; },
    async self() { return { cursor: hand ? { name: 'solid-fuel', count: hand } : null }; },
    closeGui: step('closeGui'), closeMap: step('closeMap'), openEntity: step('openEntity'),
    async clearCursor() { did.push('clearCursor'); hand = 0; return { ok: true }; },
    async pickItem() { did.push('pickItem'); hand ||= Math.min(50, carried); return { ok: true, count: hand }; },
    async inReach(e: { position: Pos }) { did.push(`at ${e.position.x}`); return { ok: true, entity: { ...loco, position: e.position } }; },
    async dropItems(_e: unknown, _item: string, n: number) { did.push(`drop ${n}`); carried -= n; return { moved: n, why: '' }; },
    async select() { return { ok: true, at: {}, screen: {} }; }, async aim() { return { ok: true, screen: {} }; },
    async ctrlClick() {
      did.push('ctrlClick');
      const went = Math.min(hand, room), whole = went === hand;
      carried -= went; room -= went;
      hand = whole ? Math.min(50, carried) : hand - went;
    },
    async until(read: () => Promise<number>, ok: (n: number) => boolean) { const value = await read(); return { held: ok(value), value }; },
  }) as unknown as Player;
  return { p, did };
};

test('a standing locomotive takes fuel from the hand with no window, the rear one of a train by its own position', async () => {
  const part = fuelling();
  assert.deepEqual(await part.p.insertInto(loco, 'solid-fuel', 20), { ok: true, moved: 20, requested: 20 });
  assert.ok(part.did.includes(`at ${loco.position.x}`) && part.did.includes('drop 20'));
  assert.ok(!part.did.includes('openEntity'));
});

test('a locomotive is filled with all that was asked; took only that much is said when it took no more', async () => {
  const took = 'the locomotive took only that much: the rest stays in your bag';
  for (const [room, count, moved, clicks, why] of [
    [1000, undefined, 80, 2, undefined],
    [1000, 100, 80, 2, undefined],
    [150, 80, 80, 2, undefined],
    [20, undefined, 20, 1, took],
    [50, undefined, 50, 2, took], // a whole stack fits and the next click moves nothing
  ] as const) {
    const f = fuelling({ room });
    assert.deepEqual(await f.p.insertInto(loco, 'solid-fuel', count), { ok: true, moved, requested: count ?? null, ...(why ? { why } : {}) }, `room ${room}, count ${count}`);
    assert.equal(f.did.filter((d) => d === 'ctrlClick').length, clicks);
    assert.ok(!f.did.includes('openEntity'));
  }
});

test('a moving train and a thing that is no fuel are refused with nothing touched; put_in_slot names insert_into', async () => {
  for (const [o, why] of [[{ speed: -0.2 }, /is moving.*when it has stopped/], [{ fuel: false }, /is not a fuel a locomotive burns/]] as const) {
    const f = fuelling(o);
    const r = await f.p.insertInto(loco, 'solid-fuel', 10);
    assert.equal(r.ok, false);
    assert.match((r as { reason: string }).reason, why);
    assert.deepEqual(f.did, []);
  }
  const s = await Player.prototype.putInSlot.call({} as Player, loco, 'fuel', 1, { item: 'solid-fuel' });
  assert.match((s as { reason: string }).reason, /use insert_into/);
});

test('take_from and pick_from_slot refuse a locomotive and point to no tool that empties it', async () => {
  const p = Player.prototype, none = {} as Player;
  for (const r of [await p.takeFrom.call(none, loco), await p.pickFromSlot.call(none, loco, 'fuel', 1)]) {
    assert.match((r as { reason: string }).reason, /nothing is taken out of a locomotive.*insert_into/);
  }
});

/** A locomotive facing east and its wagon stand on straight rail; the bag holds iron plates. */
const standing = (o: { fuel: number; pick?: boolean }) => {
  const calls: string[] = [];
  const bridge = {
    raw: async ({ code }: { code: string }) => ({
      ok: true,
      result: JSON.stringify(code.includes('get_fuel_inventory') ? { fuel: o.fuel, burning: false } : { orientation: 0.25, carriages: 2, x: 0, y: 1 }),
    }),
  };
  const h = new Proxy({}, {
    get: (_, k) => {
      if (k === 'bridge') return bridge;
      if (k === 'name') return 'x';
      return async () => {
        calls.push(String(k));
        if (k === 'nearby') return [{ direction: 4 }];
        if (k === 'self') return { inventory: [{ name: 'iron-plate', count: 10 }], cursor: null, position: { x: 0, y: 0 }, reach: null };
        if (k === 'pickItem') return o.pick === false ? { ok: false, reason: 'no such slot' } : { ok: true };
        if (k === 'hover') return { ok: true, selected: { name: 'locomotive' }, screen: { x: 0, y: 0 } };
        return { ok: true };
      };
    },
  }) as unknown as TrainHands;
  return { h, calls };
};
const train = { at: { x: 0, y: 1 }, heading: 'east' as const, fuel: 'iron-plate', back: false };

test('a locomotive with no fuel after fuelling is refused; a fuelled one is ok', async () => {
  const empty = await placeTrain(standing({ fuel: 0 }).h, train);
  assert.equal(empty.ok, false);
  assert.match((empty as { reason: string }).reason, /has no fuel: no iron-plate went in/);
  assert.equal((await placeTrain(standing({ fuel: 5 }).h, train)).ok, true);
});

test('the inventory window a failing pickItem leaves is closed', async () => {
  const { h, calls } = standing({ fuel: 0, pick: false });
  assert.match((await placeTrain(h, train) as { reason: string }).reason, /no such slot/);
  const after = calls.slice(calls.lastIndexOf('pickItem'));
  assert.ok(after.includes('closeGui') && after.includes('closeMap'));
});

test("rewriting another schedule follows the claim rule and goes on the board", async () => {
  const bridge = {
    raw: async ({ code }: { code: string }) => ({
      ok: true,
      result: JSON.stringify(code.includes('get_train_stops')
        ? { stops: [{ name: 'a', x: 0, y: 0, rail: true }, { name: 'b', x: 9, y: 0, rail: true }] }
        : { records: [{ station: 'c', conditions: ['full'] }], manual: false, state: 'on_the_path', speed: 0, position: { x: 3, y: 1 } }),
    }),
  };
  const run = async (claimed: boolean, reason: string) => {
    const memory = {}, noted: Record<string, unknown>[] = [], checks: unknown[] = [], calls: string[] = [];
    useNests(memory as never, {
      check: async (...a: unknown[]) => { checks.push(a[3]); return claimed ? { ok: false, reason: 'refused: claimed by kit' } : { ok: true }; },
      noted: async (_agent: string, kind: string, f: Record<string, unknown>) => { noted.push({ kind, ...f }); },
    } as never, 'juno');
    const h = new Proxy({}, {
      get: (_, k) => {
        if (k === 'bridge') return bridge;
        if (k === 'name') return 'juno';
        if (k === 'window') return { pxPerPt: 1 };
        if (k === 'looks') return { memory, changed: () => {} };
        if (typeof k === 'symbol' || k === 'act' || k === 'then') return undefined;
        return async () => { calls.push(String(k)); return k === 'self' ? { position: { x: 0, y: 0 }, reach: null } : { ok: true }; };
      },
      ownKeys: () => [],
    });
    const r = await trainTool.run(h as never, { action: 'schedule', x: 3, y: 1, heading: '', fuel: '', load: 'a', unload: 'b', reason }) as { ok: boolean; reason: string };
    return { r, noted, checks, calls };
  };
  const held = await run(true, '');
  assert.equal(held.r.reason, 'refused: claimed by kit');
  assert.deepEqual(held.checks, [{}]);
  assert.equal(held.noted.length, 0);
  assert.ok(!held.calls.includes('click'));
  const open = await run(false, 'my line');
  assert.deepEqual(open.checks, [{ help: { additive: true } }]);
  assert.deepEqual(open.noted, [{ kind: 'touch', act: 'set_schedule', group: 'changing', mode: 'norm', entity: 'locomotive', x: 3, y: 1, owner: 'unknown', reason: 'my line' }]);
});
