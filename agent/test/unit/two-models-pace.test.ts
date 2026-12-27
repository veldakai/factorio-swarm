// Unit: which model a task gets at each pace level of the plan (two-models.ts).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Board, HUMAN_PREFIX } from '../../src/board.ts';
import { Budget } from '../../src/budget.ts';
import type { Model, ModelRequest } from '../../src/model.ts';
import { CHANGED_ORDER, FIRST_JOB, ORDER_TASK, TRIED_BEFORE, URGENT_ORDER } from '../../src/order-texts.ts';
import { TwoModels } from '../../src/two-models.ts';

const req: ModelRequest = { system: 'S', tools: [], messages: [{ role: 'user', content: 'x' }] };
function rig() {
  const st = { level: 0 as 0 | 1 | 2, made: 0, calls: [] as string[] };
  const fake = (id: string, name = id): Model => ({ id, call: async () => { st.calls.push(name); return { content: [], stopReason: 'end_turn', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, model: id }; } });
  const m = new TwoModels({ every: fake('every'), strong: fake('strong'), budget: new Budget({ capUsdPerHour: 1 }), pace: () => ({ level: st.level, reason: '' }), low: () => { st.made++; return fake('every', 'low'); } });
  const used = async (goal: string, owners: string[] = []) => { m.begin(goal, new Set(owners)); await m.call(req, new AbortController().signal); return st.calls.at(-1); };
  return { st, m, used };
}
const ordinary = `${ORDER_TASK}: "p1: NOW ada: fuel the boilers".`;
const urgent = `${ORDER_TASK}: "p2: NOW ada: URGENT power is out".`;

test('the model of each kind of task at each level', async () => {
  const { st, used } = rig();
  const tasks: [string, string, string[], string, string, string][] = [
    ['urgent order', urgent, [], 'strong', 'strong', 'low'],
    ['urgent notice', `${URGENT_ORDER}: "p2: NOW ada: POWER". It goes first.`, [], 'strong', 'strong', 'low'],
    ['ordinary order', ordinary, [], 'strong', 'every', 'low'],
    ['first job', `${FIRST_JOB}, from the owner's side: "p1: NOW ada: fuel".`, [], 'strong', 'every', 'low'],
    ['changed order', `${CHANGED_ORDER}: "p1: NOW ada: ore".`, [], 'strong', 'every', 'low'],
    ["the owner's own words", ordinary, ['p1'], 'strong', 'strong', 'low'],
    ['failed goal', `${TRIED_BEFORE}, so do not repeat it`, [], 'strong', 'strong', 'low'],
    ['no order', 'Carry wood', ['p1'], 'every', 'every', 'low'],
  ];
  for (const [name, goal, owners, ...want] of tasks) for (const level of [0, 1, 2] as const) {
    st.level = level;
    assert.equal(await used(goal, owners), want[level], `${name} at level ${level}`);
  }
});

test('the low effort process is made only when needed, once, and the level changes only between tasks', async () => {
  const { st, m, used } = rig();
  await used('Carry wood');
  assert.equal(st.made, 0);
  m.begin('Carry wood');
  st.level = 2;
  await m.call(req, new AbortController().signal);
  assert.equal(st.calls.at(-1), 'every');
  await used('Carry wood'); await used('Carry wood');
  assert.equal(st.made, 1);
});

test('the board says who posted each open order, so the owner\'s own are told from the lead\'s', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pace-board-'));
  try {
    const b = new Board(dir);
    await b.addPlan(`${HUMAN_PREFIX}lead`, 'NOW ada: fuel');
    await b.addPlan(`${HUMAN_PREFIX}Olga`, 'NOW ada: ore');
    assert.deepEqual((await b.orderPosters('ada')).map((p) => p.by), ['lead', 'Olga']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
