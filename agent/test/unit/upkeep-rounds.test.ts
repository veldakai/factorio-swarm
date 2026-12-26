// Unit: two upkeeps on one board share fuel rounds (claims and what each saw), with a fake clock and bodies.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Memory } from '../../../rig/src/memory.ts';
import type { Hovered, Pos } from '../../../rig/src/senses.ts';
import type { Burn, RefuelResult } from '../../../rig/src/routines/refuel.ts';
import { Board } from '../../src/board.ts';
import { makeUpkeep, boardRoundTeam, CLAIM_SLACK_SECONDS, MAX_SECONDS, QUICK_GAP_TICKS, type RoundTeam, type UpkeepHands } from '../../src/upkeep.ts';

// A drill burns 100 kW and an item of fuel is 2.4 MJ: one item lasts 24 s.
const burn: Burn = { watts: (n) => (n === 'burner-mining-drill' ? 100000 : undefined), joules: () => 2.4e6 };
const P: Pos = { x: 10, y: 10 }, Q: Pos = { x: 30, y: 10 };
const clock = { ms: 0 };
const newBoard = () => new Board(fs.mkdtempSync(path.join(os.tmpdir(), 'rounds-board-')), { now: () => clock.ms });
const see = (m: Memory, position: Pos, count: number, tick: number) =>
  m.remember('at', `burner-mining-drill@${position.x},${position.y}`, { name: 'burner-mining-drill', type: 'mining-drill', position, status: 'working', fuel: count ? [{ name: 'coal', count }] : [] } as Hovered, { tick, wall: 0 });

const game = { tick: 1000 };
function agent(name: string, team?: RoundTeam, o: { carried?: number; during?: () => Promise<void> } = {}) {
  const memory = new Memory(), rounds: number[][] = [];
  const hands: UpkeepHands = {
    guiOpen: async () => false, cursor: async () => null, position: async () => ({ x: 0, y: 0 }), carried: async () => o.carried ?? 100,
    walkTo: async () => ({ ok: true }), takeFrom: async () => ({ ok: false, reason: 'no' }), changed: () => {},
    round: async (r) => {
      rounds.push(r.machines.map((m) => m.position.x));
      await o.during?.();
      return { ok: true, item: 'coal', target: r.target, reserve: 0, carried: 100, left: 50, unreachable: [], seconds: 1, routine: 'refuel', version: 1,
        machines: r.machines.map((m) => ({ name: m.name, x: m.position.x, y: m.position.y, had: 0, added: 25, now: 25, status: 'working' })) } as RefuelResult;
    },
  };
  return { memory, rounds, up: makeUpkeep({ memory, tick: async () => game.tick, hands, burn, now: () => 0, ...(team ? { roundTeam: team } : {}) }) };
}
const pair = (board: Board) => [agent('a', boardRoundTeam(board, 'a')), agent('b', boardRoundTeam(board, 'b'))] as const;
const low = (...list: { memory: Memory }[]) => { game.tick = 1000; for (const x of list) { see(x.memory, P, 1, 1000); see(x.memory, Q, 1, 1000); } };

test('both due at the same tick: each machine is walked to once', async () => {
  const [a, b] = pair(newBoard());
  low(a, b);
  await Promise.all([a.up.step(), b.up.step()]);
  assert.deepEqual([...a.rounds, ...b.rounds].flat().sort(), [10, 30]);
});

test("a partner's fill is trusted and runs out by the normal reckoning; it never becomes this agent's own look", async () => {
  const board = newBoard(), a = agent('a', boardRoundTeam(board, 'a'), { during: async () => { game.tick += 60; } }), b = agent('b', boardRoundTeam(board, 'b'));
  low(a, b);
  await a.up.step();
  const before = JSON.stringify(b.memory.recall('at', 'burner-mining-drill@10,10', { tick: 1000, wall: 0 }));
  game.tick += 1;
  assert.equal(await b.up.step(), undefined);
  assert.deepEqual(b.rounds, []);
  assert.equal(JSON.stringify(b.memory.recall('at', 'burner-mining-drill@10,10', { tick: 1000, wall: 0 })), before); // goal checks read Memory: unchanged
  game.tick = 1060 + 25 * 24 * 60 - 119 * 60; // 25 coal from tick 1060, under the floor of 120 s
  await b.up.step();
  assert.deepEqual(b.rounds, [[10, 30]]);
});

test("an own look newer than the partner's word wins", async () => {
  const [a, b] = pair(newBoard());
  low(a, b);
  await a.up.step();
  game.tick = 2000;
  see(b.memory, P, 1, 2000);
  await b.up.step();
  assert.deepEqual(b.rounds, [[10]]);
});

test('an older save is loaded: a note from the game that was left does not come back later', async () => {
  const [a, b] = pair(newBoard());
  low(a, b);
  game.tick = 100000; see(a.memory, P, 1, 100000); see(a.memory, Q, 1, 100000);
  await a.up.step(); // notes 25 coal at tick 100000
  game.tick = 90000; see(b.memory, P, 25, 90000); see(b.memory, Q, 25, 90000);
  await b.up.step();
  assert.deepEqual(b.rounds, []);
  game.tick = 90000 + 25 * 24 * 60 + 10000; // past the note, b's own coal is burnt
  await b.up.step();
  assert.deepEqual(b.rounds, [[10, 30]]);
});

test('a claim of a dead agent holds until it lapses, then the machine is served', async () => {
  const board = newBoard(), b = agent('b', boardRoundTeam(board, 'b'));
  clock.ms = 0;
  await board.claimFuel('a', ['burner-mining-drill@10,10'], (MAX_SECONDS + CLAIM_SLACK_SECONDS) * 1000);
  game.tick = 1000; see(b.memory, P, 0, 1000);
  assert.equal(await b.up.step(), undefined);
  clock.ms = (MAX_SECONDS + CLAIM_SLACK_SECONDS) * 1000 - 1;
  await board.heartbeat('a'); // activity does not extend it
  assert.equal(await b.up.step(), undefined);
  clock.ms += 1;
  assert.ok((await b.up.step())?.ran);
  assert.deepEqual(b.rounds, [[10]]);
});

test('an agent with no coal lets its claim go; a round that throws does too', async () => {
  const board = newBoard(), a = agent('a', boardRoundTeam(board, 'a'), { carried: 0 }), b = agent('b', boardRoundTeam(board, 'b'));
  low(a, b);
  await a.up.step();
  await b.up.step();
  assert.deepEqual(b.rounds, [[10, 30]]);
  const fresh = newBoard(), e = agent('e', boardRoundTeam(fresh, 'e'), { during: async () => { throw new Error('character is nil'); } }), f = agent('f', boardRoundTeam(fresh, 'f'));
  low(e, f);
  await e.up.step();
  await f.up.step();
  assert.deepEqual(f.rounds, [[10, 30]]);
});

test('the final supply visits all, also what a teammate holds, and tells what it saw', async () => {
  const board = newBoard(), b = agent('b', boardRoundTeam(board, 'b'));
  low(b);
  await board.claimFuel('a', ['burner-mining-drill@10,10'], 60_000);
  await b.up.supply();
  assert.deepEqual(b.rounds, [[10, 30]]);
  assert.equal((await board.teamFuel('a')).length, 2);
  assert.deepEqual(await board.claimFuel('a', ['burner-mining-drill@30,10'], 1000), ['burner-mining-drill@30,10']);
});

test('no board, or a board that fails: the round goes as without a team', async () => {
  const fail = async (): Promise<never> => { throw new Error('lock timeout'); };
  for (const x of [agent('solo'), agent('a', { claim: fail, done: fail, facts: fail })]) {
    low(x);
    assert.ok((await x.up.step())?.ran);
    assert.deepEqual(x.rounds, [[10, 30]]);
    game.tick += QUICK_GAP_TICKS;
  }
});

test('a fuel round is in the ledger of what is carried by hand; the third one opens a project', async () => {
  const board = newBoard(), was = clock.ms;
  let ms = 0;
  const memory = new Memory(), hands = agent('x').up && ({
    guiOpen: async () => false, cursor: async () => null, position: async () => ({ x: 0, y: 0 }), carried: async () => 100, walkTo: async () => ({ ok: true }), takeFrom: async () => ({ ok: false, reason: 'no' }), changed: () => {},
    round: async (r: { machines: { name: string; position: Pos }[]; target: number }) => { ms += 30_000; return { ok: true, item: 'coal', target: r.target, reserve: 0, carried: 100, left: 50, unreachable: [], seconds: 30, routine: 'refuel', version: 1, machines: r.machines.map((m) => ({ name: m.name, x: m.position.x, y: m.position.y, had: 0, added: 25, now: 25, status: 'working' })) }; },
  } as unknown as UpkeepHands);
  const up = makeUpkeep({ memory, tick: async () => game.tick, hands, burn, now: () => ms, roundTeam: boardRoundTeam(board, 'a') });
  const jobs = async () => board.projects().filter((t) => t.goal.startsWith('End the carrying of coal'));
  for (let i = 0; i < 3; i++) {
    assert.equal((await jobs()).length, 0);
    game.tick = 100_000 * (i + 1); clock.ms += 10 * 60_000;
    see(memory, P, 1, game.tick); see(memory, Q, 1, game.tick);
    assert.equal((await up.step())?.ran, true);
  }
  clock.ms = was;
  const [job, ...more] = await jobs();
  assert.equal(more.length, 0);
  assert.match(job!.goal, /coal to burner-mining-drill .*3 loads by hand in the last hour, 150 items, 90 s/);
  assert.match((await board.carryJob('a', true))!.text, /1\. electric-mining-drill/);
});
