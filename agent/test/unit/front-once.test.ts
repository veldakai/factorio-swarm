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
