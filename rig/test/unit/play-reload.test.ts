// Unit tests for swarm play reload: when it refuses, the order of the handover, what the new supervisor keeps, and that a failure at
// any step puts the old state back. No game, no processes of ours: fakes and a sleeping child that looks like a supervisor.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import {
  addReloadStep, adopt, adoptRefusal, handover, parsePlayStart, reloadRefusal, restartDecision, stopAgents,
  type HandoverDeps, type Session, type StopDeps,
} from '../../src/play.ts';

const base = (more: Partial<Session> = {}): Session => ({
  name: 'rl', supervisor: 999_999_1, startedAt: '2026-12-20T10:00:00.000Z', owners: ['Alexa'],
  server: { name: 'rl', port: 34200, seed: 7, bind: { mode: 'local', address: '127.0.0.1' }, autoPause: false, startedByUs: true, created: true },
  clients: [{ name: 'rl1', startedByUs: true }, { name: 'rl2', startedByUs: true }],
  agents: [{ name: 'rl1', pid: 111, state: 'running', restarts: 2 }, { name: 'rl2', pid: 222, state: 'running' }],
  agentCap: 0.5, sessionCap: 2.5, model: 'm', charter: 'c', jev: false, team: true, ownership: 'strict', protectHumans: false,
  paused: false, humans: [], protections: {}, capReached: false, notes: ['10:00:01 old note'],
  opts: parsePlayStart(['--owner', 'Alexa', '--name', 'rl', '--agents', 'rl1,rl2', '--planner', '--no-auto-pause', '--agent-cap', '0.5', '--session-cap', '2.5', '--ownership', 'strict']),
  ready: true, restartHistory: { rl1: [1000, 2000] }, ...more,
});

/** A process whose command line says cli.ts, so the session counts as running. */
async function withSupervisor<T>(fn: (pid: number) => Promise<T> | T): Promise<T> {
  const c = spawn(process.execPath, ['-e', 'setTimeout(()=>{},20000)', 'cli.ts'], { stdio: 'ignore' });
  await new Promise((r) => setTimeout(r, 300));
  try { return await fn(c.pid!); } finally { c.kill('SIGKILL'); }
}

test('reload refuses with a clear line: no session, supervisor gone, old session without options, still starting, already reloading', async () => {
  assert.match(reloadRefusal(undefined, 'rl')!, /no play session named rl/);
  assert.match(reloadRefusal(base(), 'rl')!, /not running/);
  await withSupervisor((pid) => {
    assert.equal(reloadRefusal(base({ supervisor: pid }), 'rl'), undefined);
    assert.match(reloadRefusal(base({ supervisor: pid, opts: undefined }), 'rl')!, /cannot be reloaded/); // it has no SIGUSR2 handler: a signal would kill it
    assert.match(reloadRefusal(base({ supervisor: pid, ready: false }), 'rl')!, /still starting/);
    assert.match(reloadRefusal(base({ supervisor: pid, reload: { startedAt: 1, steps: [], state: 'working' } }), 'rl')!, /already reloading/);
    assert.equal(reloadRefusal(base({ supervisor: pid, reload: { startedAt: 1, steps: [], state: 'failed', error: 'x' } }), 'rl'), undefined);
    assert.match(reloadRefusal(base({ supervisor: pid, ended: 'SIGTERM' }), 'rl')!, /not running/);
  });
});

test('the new supervisor adopts only when the server and every client run; it touches nothing otherwise', () => {
  const up = { serverRunning: () => true, clientRunning: () => true };
  assert.equal(adoptRefusal(base(), up), undefined);
  assert.match(adoptRefusal(base(), { ...up, serverRunning: () => false })!, /server rl is not running/);
  assert.match(adoptRefusal(base(), { ...up, clientRunning: (n) => n !== 'rl2' })!, /client rl2 is not running/);
  assert.match(adoptRefusal(base({ opts: undefined }), up)!, /no options/);
  assert.match(adoptRefusal(undefined, up)!, /no session/);
});

test('adopt keeps owners, caps, options, ownership, restart counters and hour history, and adds a reloaded note', () => {
  const s = base();
  const n = adopt(s, 4242, 5000);
  assert.equal(n.supervisor, 4242);
  assert.deepEqual(n.owners, ['Alexa']);
  assert.equal(n.agentCap, 0.5); assert.equal(n.sessionCap, 2.5); assert.equal(n.ownership, 'strict'); assert.equal(n.startedAt, s.startedAt);
  assert.equal(n.opts!.planner, true); assert.equal(n.opts!.autoPause, false);
  assert.deepEqual(n.server, s.server); assert.deepEqual(n.clients, s.clients); // same server and clients, same ownership: they are not restarted
  assert.equal(n.agents[0].restarts, 2, 'no restart counted by the reload');
  assert.deepEqual(n.restartHistory, { rl1: [1000, 2000] });
  assert.ok(n.agents.every((a) => a.state === 'stopped'));
  assert.match(n.notes[n.notes.length - 1], /reloaded \(reload 1, supervisor pid 4242\)/);
  assert.equal(n.reload!.adoptedBy, 4242);
  assert.equal(n.ready, false, 'not ready until the agents run again');
  assert.equal(adopt(n, 5, 6000).reloads, 2);
  assert.equal(s.supervisor, 999_999_1, 'the input is not changed');
});

test('stopping the agents for a reload marks them stopped before the signal, so the exit is not a crash and is not restarted', async () => {
  const s = base();
  const seen: string[] = [];
  const d: StopDeps = {
    alive: (pid) => pid === 111 || pid === 222 ? !seen.includes('term' + pid) || false : false,
    signal: (pid, sig) => { if (sig === 'SIGTERM') seen.push('term' + pid, 'state:' + s.agents.find((a) => a.pid === pid)!.state); },
    sleep: async () => {}, stopClient: async () => { throw new Error('a reload never stops a client'); }, stopServer: async () => { throw new Error('a reload never stops the server'); }, graceMs: 100,
  };
  const lines = await stopAgents(s, d);
  assert.deepEqual(seen.filter((x) => x.startsWith('state:')), ['state:stopped', 'state:stopped']);
  assert.deepEqual(lines, ['agent rl1: stopped', 'agent rl2: stopped']);
  const d2 = restartDecision([], Date.now(), { stopping: false, capReached: false, stoppedByUs: s.agents[0].state === 'stopped' });
  assert.equal(d2.restart, false);
});

/** Fake deps that log what was called, in order; failAt names the call that throws. */
function fake(failAt?: string): { d: HandoverDeps; log: string[] } {
  const log: string[] = [];
  const call = (n: string) => async () => { log.push(n); if (n === failAt) throw new Error('boom ' + n); };
  const d: HandoverDeps = {
    step: () => {}, pauseWatch: call('pause'), resumeWatch: () => { log.push('resume'); },
    stopAgents: async () => { await call('stopAgents')(); return ['agent rl1: stopped']; }, startAgents: call('startAgents'),
    save: async () => { await call('save')(); return 'saved'; }, stopStream: call('stopStream'), startStream: call('startStream'),
    spawnNew: call('spawnNew'), awaitAdopted: call('awaitAdopted'), abandonNew: call('abandonNew'),
  };
  return { d, log };
}

test('the handover runs in order: pause, stop agents, save, stop stream, start the new supervisor, wait for adoption; nothing is put back', async () => {
  const { d, log } = fake();
  assert.deepEqual(await handover(d), { ok: true });
  assert.deepEqual(log, ['pause', 'stopAgents', 'save', 'stopStream', 'spawnNew', 'awaitAdopted']);
});

test('a failure at any step puts the old state back in reverse order and says so', async () => {
  const order = ['pause', 'stopAgents', 'save', 'stopStream', 'spawnNew', 'awaitAdopted'];
  const undo: Record<string, string> = { pause: 'resume', stopAgents: 'startAgents', stopStream: 'startStream', spawnNew: 'abandonNew' };
  for (const failAt of order) {
    const { d, log } = fake(failAt);
    const r = await handover(d);
    assert.equal(r.ok, false, failAt);
    if (!r.ok) { assert.match(r.error, new RegExp('boom ' + failAt)); assert.equal(r.restored, true); }
    const ran = order.slice(0, order.indexOf(failAt) + 1);
    const back = ['awaitAdopted'].includes(failAt) ? ran.slice(0, -1) : ran; // awaitAdopted has no put-back of its own: abandonNew covers it
    const expected = [...ran, ...back.reverse().map((k) => undo[k]).filter(Boolean)];
    assert.deepEqual(log, expected, failAt);
    assert.equal(log.at(-1), 'resume', 'the watch always resumes last: ' + failAt);
  }
});

test('a failing put-back is reported as not restored, and the other put-backs still run', async () => {
  const { d, log } = fake('awaitAdopted');
  d.startAgents = async () => { log.push('startAgents'); throw new Error('no agent would start'); };
  const r = await handover(d);
  assert.equal(r.ok, false);
  if (!r.ok) { assert.equal(r.restored, false); assert.match(r.restoreErrors.join(), /agents: no agent would start/); }
  assert.ok(log.includes('resume'), 'the watch resumes even when the agents did not');
});

test('reload steps are recorded with their time', () => {
  const s = base();
  addReloadStep(s, 'one', 1000); addReloadStep(s, 'two', 2500);
  assert.deepEqual(s.reload!.steps, [{ at: 1000, text: 'one' }, { at: 2500, text: 'two' }]);
});
