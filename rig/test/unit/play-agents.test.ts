// Adding and removing one agent of a running play session (swarm play reload --agents).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { Board } from '../../../agent/src/board.ts';
import { adopt, agentChange, agentsRefusal, clientKeeper, dropAgent, parsePlayStart, removeAgents, spendAgents, withAgents, type Session } from '../../src/play.ts';
import { awaitAdded, releaseHeld } from '../../src/play-run.ts';

const base = (): Session => ({
  name: 'pt', supervisor: 100, startedAt: new Date(0).toISOString(), owners: ['Boss'],
  server: { name: 'pt', port: 1, bind: { mode: 'local', address: '127.0.0.1' }, autoPause: true, startedByUs: true, created: true },
  clients: [{ name: 'pax', startedByUs: true }, { name: 'pay', startedByUs: true }],
  agents: [{ name: 'pax', pid: 11, state: 'running', restarts: 2 }, { name: 'pay', pid: 12, state: 'running' }],
  agentCap: 1, sessionCap: 3, model: 'm', charter: 'c', jev: false, team: true, paused: false, humans: [], capReached: false, notes: [],
  opts: parsePlayStart(['--owner', 'Boss', '--name', 'pt', '--agents', 'pax,pay', '--no-jev']),
});

test('agentChange names who comes and who goes', () => {
  assert.deepEqual(agentChange(['pax', 'pay'], ['pax', 'paz']), { added: ['paz'], removed: ['pay'] });
  assert.deepEqual(agentChange(['pax'], ['pax']), { added: [], removed: [] });
});

test('a change is refused for an owner name, a running client or too little memory, asked for the new ones only', () => {
  const asked: number[] = [];
  const d = { clientRunning: (n: string) => n === 'busy' || n === 'pax', room: (n: number) => { asked.push(n); return n > 1 ? 'no room' : undefined; } };
  assert.match(agentsRefusal(base(), ['pax', 'boss'], d)!, /owner name/);
  assert.match(agentsRefusal(base(), ['pax', 'pay', 'busy'], d)!, /already running/);
  assert.equal(agentsRefusal(base(), ['pax', 'pay', 'paz'], d), undefined);
  assert.equal(agentsRefusal(base(), ['pax', 'pay', 'paz', 'paw'], d), 'no room');
  assert.equal(agentsRefusal(base(), ['pax'], d), undefined);
  assert.deepEqual(asked, [1, 2]);
});

test('withAgents: the new one waits for the keeper, the leaving one is marked for removal and its money still counts', () => {
  const s = withAgents(base(), ['pax', 'paz'], 50);
  assert.deepEqual(s.opts!.agents, ['pax', 'paz']);
  assert.deepEqual(s.agents.map((a) => [a.name, a.state, a.restarts]), [['pax', 'running', 2], ['paz', 'stopped', undefined]]);
  assert.deepEqual(s.clients.find((c) => c.name === 'paz')!.lost, { down: true, since: 50, tries: 0, nextAt: 50, owed: true, added: true });
  assert.deepEqual(s.removing, ['pay']);
  assert.deepEqual(spendAgents(s), ['pax', 'paz', 'pay']);
  assert.match(adopt(s, 200).reload!.steps[0]!.text, /clients pax, pay$/);
  assert.equal(withAgents(base(), ['pax', 'pay']).removing, undefined);
});

const keeperFor = (s: Session, start: (n: string) => Promise<void>, running: (n: string) => boolean = () => false) => {
  const started: string[] = [];
  const k = clientKeeper(s, {
    now: () => 100, running, start, stopAgent: async () => assert.fail('no agent to stop'), startAgent: (n) => started.push(n), mayAct: () => true, note: () => {}, persist: () => {},
    giveUp: (n, why) => dropAgent(s, n, why),
  });
  return { k, started };
};

test('an added client that does not come up is tried once and its agent leaves the session; the others are untouched', async () => {
  const s = withAgents(base(), ['pax', 'pay', 'paz'], 0);
  let tries = 0;
  const { k, started } = keeperFor(s, async () => { tries++; throw new Error('did not join in time'); }, (n) => n !== 'paz');
  k.step(); await k.settled(); k.step(); await k.settled();
  assert.equal(tries, 1);
  assert.deepEqual(s.agents.map((a) => a.name), ['pax', 'pay']);
  assert.deepEqual(s.clients.map((c) => c.name), ['pax', 'pay']);
  assert.deepEqual(s.opts!.agents, ['pax', 'pay']);
  assert.match(s.addFailed!.paz!, /did not join/);
  assert.deepEqual(started, []);
});

test('an added client that comes up gets its agent started; a client of that name already running is not taken over', async () => {
  const s = withAgents(base(), ['pax', 'pay', 'paz'], 0);
  const up = new Set(['pax', 'pay']);
  const { k, started } = keeperFor(s, async (n) => { up.add(n); }, (n) => up.has(n));
  k.step(); await k.settled(); k.step();
  assert.deepEqual(started, ['paz']);
  assert.equal(s.clients.find((c) => c.name === 'paz')!.lost!.added, undefined);

  const t = withAgents(base(), ['pax', 'pay', 'paz'], 0);
  const other = keeperFor(t, async () => { throw new Error('client paz is already running'); }, () => true);
  other.k.step(); await other.k.settled();
  assert.equal(t.clients.some((c) => c.name === 'paz'), false);
  assert.deepEqual(other.started, []);
});

test('removing stops only the client of the leaving agent and gives its tasks and claims back to the board', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'play-agents-'));
  try {
    const board = new Board(dir);
    const t = await board.post('build a thing'), other = await board.post('build another');
    await board.claimTask(t.id, 'pay');
    await board.claimTask(other.id, 'pax');
    await board.claimArea('pay', { x1: 0, y1: 0, x2: 2, y2: 2 }, 'mine');
    const stopped: string[] = [];
    const s = withAgents(base(), ['pax']);
    const lines = await removeAgents(s, { stopClient: async (n) => { stopped.push(n); return 'stopped'; }, release: (n) => releaseHeld(board, n, 'pax') });
    assert.deepEqual(stopped, ['pay']);
    assert.match(lines[0]!, /agent pay: removed, client stopped, 2 task/);
    assert.deepEqual(s.clients.map((c) => c.name), ['pax']);
    assert.deepEqual(s.removing, []);
    const tasks = await board.allTasks('pax');
    assert.deepEqual(tasks.map((x) => [x.state, x.agent]), [['open', undefined], ['claimed', 'pax']]);
    assert.deepEqual(await board.myClaims('pay'), []);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a client that cannot be stopped stays in the session, so that stop closes it', async () => {
  const s = withAgents(base(), ['pax']);
  await removeAgents(s, { stopClient: async () => { throw new Error('still alive'); }, release: async () => assert.fail('not released') });
  assert.deepEqual(s.clients.map((c) => c.name), ['pax', 'pay']);
  assert.deepEqual(s.removing, ['pay']);
});

test('the reload command waits for the added agent and fails when it was dropped', async () => {
  const run = async (s: Session) => { const out: string[] = []; await awaitAdded('pt', ['paz'], (l) => out.push(l), { read: () => s, sleep: async () => {}, now: () => 0 }); return out; };
  const ok = withAgents(base(), ['pax', 'pay', 'paz'], 0);
  ok.agents[2]!.state = 'running';
  assert.match((await run(ok)).join('\n'), /agent paz: in the game and its agent runs/);
  const bad = withAgents(base(), ['pax', 'pay', 'paz'], 0);
  dropAgent(bad, 'paz', 'did not join');
  await assert.rejects(run(bad), /paz not added; the session goes on as before/);
});
