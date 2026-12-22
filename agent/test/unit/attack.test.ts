// Who goes to an attack on the base: the board picks one agent, the others are told its name and are called only when it needs them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Alert, Combat } from '../../../rig/src/combat.ts';
import { Memory } from '../../../rig/src/memory.ts';
import { Board, ANSWER_MS, ATTACK_TTL_MS, POSITION_FRESH_MS } from '../../src/board.ts';
import { attackWatch, fightTool } from '../../src/fight-tool.ts';
import { executeRun } from '../../src/run.ts';
import { ScriptedModel, say } from '../../src/model.ts';
import { fakeHands } from './helpers.ts';

const HIT = 'entity_under_attack' as const;
const at = (x: number, y = 0, alive = true) => ({ x, y, alive });

async function withBoard(f: (b: Board, clock: { t: number }) => Promise<void>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'attack-'));
  const clock = { t: 1_000_000 };
  try { await f(new Board(dir, { now: () => clock.t }), clock); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

test('the nearest living agent with a fresh position answers; a tie goes by name; the same place within 40 tiles calls nobody else', () => withBoard(async (b, clock) => {
  await b.standing('mira', at(100));
  await b.standing('juno', at(-100));
  await b.standing('kit', at(10, 0, false)); // dead, though nearest
  assert.deepEqual(await b.answerAttack('mira', { x: 0, y: 0 }, HIT, at(100)), { by: 'juno', call: false, others: true });
  assert.deepEqual(await b.answerAttack('juno', { x: 0, y: 0 }, HIT, at(-100)), { by: 'juno', call: true, others: true });
  // 40 tiles on: the same place, although mira is nearer to it now; 41: a new one
  assert.equal((await b.answerAttack('mira', { x: 40, y: 0 }, HIT, at(100))).by, 'juno');
  assert.equal((await b.answerAttack('mira', { x: 41, y: 0 }, HIT, at(100))).by, 'mira');
  clock.t += ATTACK_TTL_MS; // forgotten: picked anew
  await b.standing('juno', at(-100));
  assert.equal((await b.answerAttack('mira', { x: 0, y: 0 }, HIT, at(5))).by, 'mira');
}));

test('a position older than the limit does not count; at the limit it does', () => withBoard(async (b, clock) => {
  await b.standing('juno', at(1));
  clock.t += POSITION_FRESH_MS;
  assert.equal((await b.answerAttack('mira', { x: 0, y: 0 }, HIT, at(100))).by, 'juno');
  clock.t += 1;
  assert.deepEqual(await b.answerAttack('mira', { x: 500, y: 0 }, HIT, at(100)), { by: 'mira', call: true, others: false });
}));

test('nobody there after 20 s of damage: the others are called; getting there or fighting is an answer', () => withBoard(async (b, clock) => {
  await b.standing('juno', at(100));
  const ask = (x = 0) => b.answerAttack('mira', { x, y: 0 }, HIT, at(x + 200));
  await ask();
  clock.t += ANSWER_MS - 1;
  assert.equal((await ask()).call, false);
  clock.t += 1;
  assert.deepEqual(await ask(), { by: 'juno', call: true, others: true, all: 'no answer' });
  for (const answer of [() => b.standing('juno', at(1040)), () => b.answering('juno', { x: 1000, y: 0 })]) {
    await b.standing('juno', at(1100));
    await ask(1000);
    await answer();
    clock.t += ANSWER_MS;
    assert.equal((await ask(1000)).call, false);
    clock.t += ATTACK_TTL_MS;
  }
}));

test('turrets firing call nobody else, however long; the 20 s count from the first damage', () => withBoard(async (b, clock) => {
  await b.standing('juno', at(100));
  const ask = (kind: Alert['type']) => b.answerAttack('mira', { x: 0, y: 0 }, kind, at(200));
  await ask('turret_fire');
  clock.t += 60_000;
  await b.standing('juno', at(100));
  assert.equal((await ask('turret_fire')).call, false);
  assert.equal((await ask(HIT)).call, false);
  clock.t += ANSWER_MS;
  assert.equal((await ask(HIT)).call, true);
}));

test('the others are called when the one answering dies, asks for help, or a building is destroyed', () => withBoard(async (b, clock) => {
  await b.standing('juno', at(100));
  const ask = (x: number, kind: Alert['type'] = HIT) => b.answerAttack('mira', { x, y: 0 }, kind, at(x + 2000));
  await ask(0);
  await b.standing('juno', at(20, 0, false));
  assert.equal((await ask(0)).all, 'died');
  await b.standing('juno', at(100));
  await ask(1000);
  await b.message('kit', 'all', 'help with the belt');
  assert.equal((await ask(1000)).call, false, 'another asking for help is not the one answering');
  await b.message('juno', 'all', 'need HELP here');
  assert.equal((await ask(1000)).all, 'asked for help');
  clock.t += 1; // the help message above is older than this record
  await ask(2000);
  assert.equal((await ask(2000, 'entity_destroyed')).all, 'destroyed');
}));

const combat = (o: Partial<Combat>): Combat => ({ tick: 10_000, position: { x: 0, y: 0 }, health: 250, maxHealth: 250, gun: 'pistol', ammo: null, magazines: 0, loadedSlot: null, selectedSlot: 1, spare: 0, armour: null, enemies: [], turrets: [], alerts: [], ...o });
const alert = (tick: number, type: Alert['type'] = HIT): Alert => ({ type, name: 'gun-turret', x: 76, y: -12, tick });

test('two watches on one board: one is called and woken, the other reads who answers and works on; a destroyed building then calls it', () => withBoard(async (b) => {
  let clock = 0, list = [alert(10_000)];
  const memories = { mira: new Memory(), juno: new Memory() };
  const watch = (agent: 'mira' | 'juno', x: number) => attackWatch(async () => combat({ position: { x, y: 0 }, alerts: list }), memories[agent], () => (clock += 5000), { board: b, agent });
  await b.standing('juno', at(90));
  const mira = watch('mira', 300), juno = watch('juno', 90);
  assert.equal(await mira.wake(), false);
  assert.equal(await mira.pending(), false);
  assert.equal(await mira.line(), 'Attack at 76, -12: juno answers it. Keep on with your work; you are called if it needs you, and no chat line is wanted.');
  assert.equal(await mira.line(), undefined);
  assert.equal(await juno.wake(), true);
  assert.equal(await juno.line(), 'ATTACK at 76, -12: gun-turret hit 0 s ago. You are the nearest and answer it for the team: go and fight (fight tool). If you need the others, send board_message with the word help.');
  list = [alert(10_000, 'entity_destroyed')];
  assert.equal(await mira.wake(), true);
  assert.equal(await mira.line(), 'ATTACK at 76, -12: gun-turret destroyed 0 s ago. A building was destroyed, so everyone is called: go and fight (fight tool).');
  assert.equal(await mira.line(), undefined);
  assert.equal(await juno.line(), undefined, 'told already');
}));

test('alone on the board the line is the one of a player alone', () => withBoard(async (b) => {
  const w = attackWatch(async () => combat({ alerts: [alert(10_000)] }), new Memory(), () => 0, { board: b, agent: 'mira' });
  assert.equal(await w.wake(), true);
  assert.equal(await w.line(), 'ATTACK at 76, -12: gun-turret hit 0 s ago. Go and fight (fight tool), or say who does.');
}));

test('a board that fails leaves the agent called, as one alone', async () => {
  const board = { answering: async () => {}, answerAttack: async () => { throw new Error('lock'); } } as unknown as Board;
  const w = attackWatch(async () => combat({ alerts: [alert(10_000)] }), new Memory(), () => 0, { board, agent: 'mira' });
  assert.match((await w.line())!, /or say who does/);
});

test('the fight tool notes where it fights, and the watch says it on the board', () => withBoard(async (b, clock) => {
  const memory = new Memory();
  const h = { self: async () => ({ tick: 10_000 }), looks: { memory, changed: () => {} } };
  await fightTool().run(h as never, { x: 76, y: -12, max_seconds: 10 }).catch(() => {}); // the fake hands cannot fight
  await b.standing('juno', at(500));
  await b.answerAttack('juno', { x: 76, y: -12 }, HIT, at(500));
  await attackWatch(async () => combat({ position: { x: 500, y: 0 } }), memory, () => 0, { board: b, agent: 'juno' }).pending();
  clock.t += ANSWER_MS;
  assert.equal((await b.answerAttack('mira', { x: 76, y: -12 }, HIT, at(600))).call, false);
}));

test('a run with a board writes its position and answers through the board', () => withBoard(async (b) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'attack-run-'));
  try {
    await executeRun({ agent: 'a1', goal: 'g', model: 'claude-sonnet-5-5', capUsdPerHour: 1, maxSteps: 5 }, {
      model: new ScriptedModel([say('all done')]), run: 'r1', tracesDir: path.join(dir, 'traces'), spendFile: path.join(dir, 'spend.json'), lockFile: path.join(dir, 'run.lock'), board: b,
      connect: async () => ({ hands: fakeHands().hands, close: () => {}, memory: new Memory(), combat: async () => combat({ position: { x: 7, y: 8 }, alerts: [alert(10_000)] }) }),
    });
    const s = JSON.parse(fs.readFileSync(path.join(b.dir, 'board.json'), 'utf8'));
    assert.deepEqual([s.where.a1.x, s.where.a1.y, s.where.a1.alive], [7, 8, true]);
    assert.equal(s.attacks[0].by, 'a1');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}));
