// Unit tests for a play session that heals: a lost client is started again, then its agent; status says when a client or the model is
// gone. Fakes only: no game, no processes.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { CLIENT_DELAYS_MS, CLIENT_SLOW_MS, CLIENT_STABLE_MS, REFUSED_FAST_TRIES, SAME_OUTAGE_MS, clientDelay, clientKeeper, startOrClean, modelLines, statusLines, type Session, type SessionAgent } from '../../src/play.ts';
import { connectFailure, processGone } from '../../src/client.ts';
import { preflight } from '../../src/eval/slots.ts';

const session = (): Session => ({
  name: 'rec', supervisor: 1, startedAt: '2026-12-22T10:00:00.000Z', owners: ['Alexa'],
  server: { name: 'rec', port: 1, bind: { mode: 'local', address: '127.0.0.1' }, autoPause: true, startedByUs: true, created: true },
  clients: [{ name: 'ada', startedByUs: true }, { name: 'bob', startedByUs: true }, { name: 'eve', startedByUs: false }],
  agents: ['ada', 'bob', 'eve'].map((name): SessionAgent => ({ name, pid: 7, state: 'running' })),
  agentCap: 1, sessionCap: 3, model: 'm', charter: 'c', jev: false, team: true, paused: false, humans: [], capReached: false, notes: [],
});

function setup() {
  const s = session(), calls: string[] = [];
  const state = { now: 1_000_000, up: new Set(['ada', 'bob', 'eve']), fail: '', act: true, hold: undefined as Promise<void> | undefined };
  const k = clientKeeper(s, {
    now: () => state.now, running: (n) => state.up.has(n),
    start: async (n) => { calls.push('start ' + n); await state.hold; if (state.fail) throw new Error(state.fail); state.up.add(n); },
    stopAgent: async (n) => { calls.push('stop ' + n); s.agents.find((a) => a.name === n)!.state = 'stopped'; },
    startAgent: (n) => { calls.push('agent ' + n); s.agents.find((a) => a.name === n)!.state = 'running'; },
    mayAct: () => state.act, note: () => {}, persist: () => {},
  });
  const step = async (ms = 0) => { state.now += ms; k.step(); await new Promise((r) => setImmediate(r)); await k.settled(); };
  return { s, k, calls, state, step };
}

test('a lost client is started again after a pause, then its agent; a client somebody else started is left alone', async () => {
  const t = setup();
  t.state.up.clear();
  await t.step();
  assert.deepEqual(t.calls, []); // one miss is no loss
  await t.step();
  assert.deepEqual(t.calls, ['stop ada', 'stop bob']);
  await t.step(CLIENT_DELAYS_MS[0]! - 1);
  assert.equal(t.calls.length, 2);
  await t.step(1); // exactly the pause: ada first, one at a time
  await t.step();
  await t.step();
  assert.deepEqual(t.calls.slice(2), ['start ada', 'agent ada', 'start bob', 'agent bob']);
  await t.step(CLIENT_STABLE_MS);
  assert.equal(t.s.clients[0]!.lost, undefined);
});

test('starts that keep failing: growing pauses, then the slow pace for good; status says so', async () => {
  const t = setup();
  t.s.clients = [t.s.clients[0]!];
  t.state.up.delete('ada');
  t.state.fail = 'no window server';
  await t.step();
  await t.step();
  const gaps = [...CLIENT_DELAYS_MS, CLIENT_SLOW_MS, CLIENT_SLOW_MS, CLIENT_SLOW_MS];
  for (const [i, gap] of gaps.entries()) {
    await t.step(gap - 1);
    assert.equal(t.calls.filter((c) => c === 'start ada').length, i);
    await t.step(1);
    assert.equal(t.calls.filter((c) => c === 'start ada').length, i + 1);
  }
  const text = statusLines(t.s, { grafana: false, goals: {}, spent: 0, alive: () => true, now: t.state.now }).join('\n');
  assert.match(text, /client    ada      NOT running since .*7 starts tried.*no window server/);
  assert.match(text, /agent     ada      waiting for its client/);
});

test('nothing is started while the session is stopping or reloading; a paused game or the spend cap keeps the agent waiting', async () => {
  const t = setup();
  t.state.up.delete('ada');
  t.state.act = false;
  await t.step(CLIENT_SLOW_MS);
  assert.deepEqual(t.calls, []);
  t.state.act = true;
  t.s.paused = true;
  await t.step();
  await t.step();
  await t.step(CLIENT_DELAYS_MS[0]);
  await t.step();
  assert.deepEqual(t.calls, ['stop ada', 'start ada']);
  t.s.paused = false; t.s.capReached = true;
  await t.step();
  assert.equal(t.calls.length, 2);
  t.s.capReached = false;
  await t.step();
  assert.deepEqual(t.calls.at(-1), 'agent ada');
});

test('a start that takes long does not block the watch, and settled() waits for it', async () => {
  const t = setup();
  t.state.up.delete('ada'); t.state.up.delete('bob');
  t.k.step(); t.k.step();
  let release!: () => void;
  t.state.hold = new Promise((r) => { release = r; });
  t.state.now += CLIENT_DELAYS_MS[0]!;
  t.k.step(); t.k.step();
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(t.calls.filter((c) => c.startsWith('start')), ['start ada']);
  assert.equal(t.k.busy(), true);
  release();
  await t.k.settled();
  assert.equal(t.k.busy(), false);
});

test('an agent that exits because its client is gone is told to wait; with its client up it is not', () => {
  const t = setup();
  assert.equal(t.k.missing('ada'), false);
  t.state.up.delete('ada'); t.state.up.delete('eve');
  assert.equal(t.k.missing('ada'), true);
  assert.equal(t.k.missing('eve'), false); // not ours
});

test('model failures: since the first one, over a restart of the process, gone when it answers', () => {
  const a: SessionAgent = { name: 'ada', pid: 7, state: 'running' };
  assert.equal(modelLines(a, 'summary x\nsomething else\n', 0), false);
  assert.equal(modelLines(a, 'swarm-model down {"error":"connection: Connection error."}\n', 1000), true);
  modelLines(a, 'noise\nswarm-model down {"error":"later"}\n', 61_000);
  assert.deepEqual(a.modelDown, { since: 1000, at: 61_000, error: 'later' });
  const status = () => statusLines({ ...session(), agents: [a] }, { grafana: false, goals: { ada: 'iron' }, spent: 0, alive: () => true, now: 301_000 }).join('\n');
  assert.match(status(), /agent     ada      model failing since \d\d:\d\d \(5 min\): later +goal: iron/);
  a.modelDown!.stale = true; // the process ended: the new one has said nothing yet
  assert.match(status(), /agent     ada      running/);
  modelLines(a, 'swarm-model down {"error":"again"}\n', 61_000 + SAME_OUTAGE_MS - 1);
  assert.equal(a.modelDown!.since, 1000);
  a.modelDown!.stale = true;
  modelLines(a, 'swarm-model down {"error":"new"}\n', a.modelDown!.at + SAME_OUTAGE_MS);
  assert.equal(a.modelDown!.since, a.modelDown!.at);
  assert.equal(modelLines(a, 'swarm-model up\n'), true);
  assert.equal(a.modelDown, undefined);
});

test('the supervisor steps the keeper in the watch, and a shutdown waits for a start under way before it stops the clients', () => {
  const src = fs.readFileSync(new URL('../../src/play-run.ts', import.meta.url), 'utf8');
  assert.match(src, /keeper\.step\(\)/);
  assert.ok(src.indexOf('keeper.settled()') < src.indexOf('s.closed = await teardown('));
  assert.match(src, /keeper\.missing\(p\.name\)/);
  assert.match(src, /modelLines\(a, t\)/);
});

test('one miss between two good looks never stops an agent', async () => {
  const t = setup();
  for (let i = 0; i < 3; i++) {
    t.state.up.delete('ada'); await t.step();
    t.state.up.add('ada'); await t.step();
  }
  assert.deepEqual(t.calls, []);
});

test('a refused connection is tried again after the short pause, a limited number of times', async () => {
  const t = setup();
  t.s.clients = [t.s.clients[0]!];
  t.state.up.delete('ada');
  t.state.fail = 'connection refused: UserWithThatNameAlreadyInGame';
  await t.step(); await t.step();
  await t.step(CLIENT_DELAYS_MS[0]);
  for (let i = 1; i <= REFUSED_FAST_TRIES; i++) assert.equal(t.s.clients[0]!.lost!.tries, i), await t.step(CLIENT_DELAYS_MS[0]);
  assert.equal(t.s.clients[0]!.lost!.tries, REFUSED_FAST_TRIES + 1);
  assert.equal(t.s.clients[0]!.lost!.nextAt - t.state.now, clientDelay(REFUSED_FAST_TRIES + 1));
});

test('the join fails at once on what the game logs for a refused connection; a join under way does not', () => {
  const line = (x: string) => `  13.539 Info ClientMultiplayerManager.cpp:610: UpdateTick(1) changing state from(Connecting) to(${x})\n`;
  assert.equal(connectFailure('  13.539 Error ClientMultiplayerManager.cpp:86: MultiplayerManager failed: "Could not establish network communication with server."\n' + line('InitializationFailed')), 'Could not establish network communication with server.');
  assert.equal(connectFailure(line('InitializationFailed')), 'from(Connecting) to(InitializationFailed)');
  assert.equal(connectFailure('   4.171 Connection refused\n' + line('Disconnected')), 'Connection refused'); // what a name still in the game gets
  assert.equal(connectFailure(line('Disconnected')), 'from(Connecting) to(Disconnected)');
  assert.equal(connectFailure(line('Connecting')), undefined);
  const src = fs.readFileSync(new URL('../../src/client.ts', import.meta.url), 'utf8');
  assert.match(src, /const why = connectFailure\(text\);\s*if \(why\) throw/);
});

test('a failed start is cleaned up; a client somebody else had just started is not stopped', async () => {
  const stopped: string[] = [], stop = async (n: string) => { stopped.push(n); };
  await assert.rejects(startOrClean('ada', async () => { throw new Error('client ada is already running (pid 4)'); }, stop), /already running/);
  assert.deepEqual(stopped, []);
  await assert.rejects(startOrClean('ada', async () => { throw new Error('connection refused: x'); }, stop), /refused/);
  assert.deepEqual(stopped, ['ada']);
});

test('recovery ignores the load but not the memory; a first start still checks both', () => {
  const busy = { availableGb: 8, load: 68, cores: 18, newClients: 1 };
  assert.equal(preflight({ ...busy, loadFraction: Infinity }), undefined);
  assert.match(preflight({ ...busy, availableGb: 1, loadFraction: Infinity })!, /GB free/);
  assert.match(preflight(busy)!, /load average/);
  const src = fs.readFileSync(new URL('../../src/play-run.ts', import.meta.url), 'utf8');
  assert.match(src, /requireRoom\(o\.stream && o\.streamProfile === 'stream' \? 3 : 1, Infinity\)/);
  assert.match(src, /o\.agents\.length \* 3 : o\.agents\.length\);/);
});

test('no pause for a lost client is longer than a minute', () => {
  for (let tries = 0; tries < 20; tries++) assert.ok(clientDelay(tries) <= 60_000);
});

test('a ps that failed is not a client that is gone', () => {
  const fail = (x: object) => () => { throw Object.assign(new Error('ps'), x); };
  assert.equal(processGone(4, '/c/ada', () => 'factorio -c /c/ada/config.ini'), false);
  assert.equal(processGone(4, '/c/ada', () => 'something else'), true);
  assert.equal(processGone(4, '/c/ada', fail({ status: 1, stderr: '' })), true);
  assert.equal(processGone(4, '/c/ada', fail({ status: null })), false); // timed out
  assert.equal(processGone(4, '/c/ada', fail({ code: 'EAGAIN' })), false); // could not start
  assert.equal(processGone(spawnSync('true').pid!, '/c/ada'), true); // the real ps
  const src = fs.readFileSync(new URL('../../src/client.ts', import.meta.url), 'utf8');
  assert.match(src, /existing\?\.pid && !processGone\(existing\.pid, dir\)/);
  assert.match(src, /\(\) => !processGone\(pid, dir\)/);
});
