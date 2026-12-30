// An attack at the front that the agent is not to walk to is asked of it once per place and interval, not again and again.
import '../../../rig/test/unit/skip-waits.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Alert, Combat } from '../../../rig/src/combat.ts';
import { Memory } from '../../../rig/src/memory.ts';
import type { AttackVerdict, Board } from '../../src/board.ts';
import { attackWatch } from '../../src/fight-tool.ts';

/** 13 alerts at -20, 350 in 8 minutes, each a new call of the board; one other call elsewhere at the end if asked. */
async function run(x: number, y: number, other = false) {
  let tick = 100_000, clock = 0, alerts: Alert[] = [], id = 0, wakes = 0, tasks = 0;
  const lines: string[] = [];
  const combat = (): Combat => ({ tick, position: { x, y }, health: 250, maxHealth: 250, loadedSlot: 1, gun: 'submachine-gun', magazines: 20, spare: 0, enemies: [], turrets: [], alerts, destroyed: [] } as unknown as Combat);
  const board = { attackLook: async (_n: string, fresh: Alert[]) => ({ calls: [], verdicts: fresh.map((a): AttackVerdict => ({ by: 'otto', call: true, others: true, id: `a${++id}`, ...(a.x === -20 ? { stand: { x: 122, y: 28 } } : {}) })) }) } as unknown as Board;
  const w = attackWatch(async () => combat(), new Memory(), () => (clock += 5000), { board, agent: 'otto' });
  const step = async () => {
    if (await w.wake()) wakes++;
    if (await w.pending()) tasks++;
    const line = await w.line();
    if (line) lines.push(line);
  };
  for (let i = 0; i < 13; i++) {
    tick += i ? 2400 : 0;
    alerts = [{ type: 'entity_under_attack', name: 'laser-turret', x: -20, y: 350, tick }];
    await step(); await step();
  }
  const front = { wakes, tasks, lines: [...lines] };
  if (other) { tick += 2400; alerts = [{ type: 'entity_under_attack', name: 'assembling-machine-2', x: 300, y: 0, tick }]; await step(); }
  return { ...front, last: lines.at(-1)! };
}

test('13 alerts at one front place in 8 minutes: one task, one information line; elsewhere calls as before', async () => {
  const r = await run(122, 28, true);
  assert.deepEqual([r.tasks, r.wakes], [1, 1], r.lines.join('\n'));
  assert.equal(r.lines.length, 2, r.lines.join('\n'));
  assert.match(r.lines[0]!, /^ATTACK at the front, -20, 350: you are called to it\. Do not go there: .*Stand at the roboport at 122, 28, never past it\.$/);
  assert.doesNotMatch(r.lines[0]!, /go and fight/i);
  assert.equal(r.lines[1], 'Front at -20, 350 is under attack again (2 alerts in 1 minute): lasers and robots hold it; nests there are a job for artillery.');
  assert.match(r.last, /^ATTACK at 300, 0: .*go and fight/);
});

test('an agent farther than the reach from the stand gets no task, only the line', async () => {
  const r = await run(500, 28);
  assert.deepEqual([r.tasks, r.wakes, r.lines.length], [0, 0, 1], r.lines.join('\n'));
  assert.match(r.lines[0]!, /^Front at -20, 350 is under attack again/);
});

/** A front place at -20, 350 already asked of the agent; show() then gives the board's next alert or stored call. */
async function atFront() {
  let tick = 100_000, clock = 0, alerts: Alert[] = [], verdict: AttackVerdict, calls: unknown[] = [];
  const combat = (): Combat => ({ tick, position: { x: 122, y: 28 }, health: 250, maxHealth: 250, loadedSlot: 1, gun: 'submachine-gun', magazines: 20, spare: 0, enemies: [], turrets: [], alerts, destroyed: [] } as unknown as Combat);
  const board = { attackLook: async (_n: string, fresh: Alert[]) => ({ calls, verdicts: fresh.map(() => verdict) }) } as unknown as Board;
  const memory = new Memory();
  const w = attackWatch(async () => combat(), memory, () => (clock += 5000), { board, agent: 'otto' });
  const show = async (name: string, x: number, v: AttackVerdict, stored = false) => {
    tick += 4000;
    const alert: Alert = { type: 'entity_under_attack', name, x, y: 350, tick };
    verdict = v;
    alerts = stored ? [] : [alert];
    calls = stored ? [{ alert, verdict: v }] : [];
    return { wake: await w.wake(), pending: await w.pending(), line: await w.line() };
  };
  const front = (id: string): AttackVerdict => ({ by: 'otto', call: true, others: true, id, stand: { x: 122, y: 28 } });
  assert.equal((await show('laser-turret', -20, front('f1'))).wake, true);
  return { show, front, memory, tick: () => tick };
}
const over = (id: string): AttackVerdict => ({ by: 'otto', call: false, others: true, over: true, lost: true, round: true, id: `${id}+round+over` });

test('the round after a base attack 30 tiles from a front place is told; after the front attack itself none', async () => {
  const f = await atFront();
  assert.equal((await f.show('laser-turret', -20, over('f1'), true)).line, undefined);
  assert.match((await f.show('assembling-machine-2', 10, over('b1'), true)).line!, /is over: do one round/);
});

test('a character hit and a call for help at a front place still call', async () => {
  const f = await atFront();
  const hit = await f.show('character', -20, f.front('f2'));
  assert.deepEqual([hit.wake, hit.pending], [true, true], hit.line);
  const help = await f.show('laser-turret', -20, { ...f.front('f3+help'), all: 'asked for help' });
  assert.deepEqual([help.wake, help.pending], [true, true], help.line);
});

test('a base call near the front keeps the memory of the front place', async () => {
  const f = await atFront();
  await f.show('assembling-machine-2', 10, { by: 'otto', call: true, others: true, id: 'b1' });
  assert.equal(f.memory.recall<unknown[]>('attack', 'front', { tick: f.tick(), wall: 0 })?.value?.length, 1);
});
