// Unit tests for swarm play reload: when it refuses, the order of the handover, what the new supervisor keeps, and that a failure at
// any step puts the old state back. No game, no processes of ours: fakes and a sleeping child that looks like a supervisor.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { lockDir, takeLock } from '../../src/lock.ts';
import {
  addReloadStep, adopt, adoptRefusal, handover, parsePlayStart, psAgentPids, reapAgents, reloadRefusal, restartDecision, signalGate, statusLines, stopAgents, strayAgentPids,
  type HandoverDeps, type ReapDeps, type Session, type StopDeps,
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
    spawnNew: call('spawnNew'), awaitAdopted: call('awaitAdopted'), awaitDone: call('awaitDone'), abandonNew: call('abandonNew'),
  };
  return { d, log };
}

test('the handover runs in order: pause, stop agents, save, stop stream, start the new supervisor, wait for adoption; nothing is put back', async () => {
  const { d, log } = fake();
  assert.deepEqual(await handover(d), { ok: true });
  assert.deepEqual(log, ['pause', 'stopAgents', 'save', 'stopStream', 'spawnNew', 'awaitAdopted', 'awaitDone']);
});

test('the old supervisor leaves only when the new one reports done: a crash after adopting but before done runs the fallback', async () => {
  const { d, log } = fake('awaitDone'); // adopted (first persist) happened, then the new supervisor died or timed out
  const r = await handover(d);
  assert.equal(r.ok, false);
  if (!r.ok) { assert.match(r.error, /boom awaitDone/); assert.equal(r.restored, true); }
  assert.deepEqual(log, ['pause', 'stopAgents', 'save', 'stopStream', 'spawnNew', 'awaitAdopted', 'awaitDone', 'abandonNew', 'startStream', 'startAgents', 'resume']);
  const { d: d2, log: log2 } = fake('awaitAdopted'); // not adopted: done is not even waited for
  await handover(d2);
  assert.ok(!log2.includes('awaitDone'));
  const { d: d3, log: log3 } = fake(); // done: no put-back at all, the caller exits
  assert.deepEqual(await handover(d3), { ok: true });
  assert.ok(!log3.some((x) => ['abandonNew', 'startAgents', 'startStream', 'resume'].includes(x)));
});

test('the new supervisor killed by the fallback while it holds the lock: the old one gets the lock back', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'reload-lock-'));
  process.env.FSWARM_LOCKS_ROOT = root;
  try {
    const dir = lockDir('play', 'rl');
    const lockTs = pathToFileURL(path.resolve(import.meta.dirname, '../../src/lock.ts')).href;
    // the new supervisor: a process (own pid) that takes the lock of the session and keeps it
    const child = spawn(process.execPath, ['--input-type=module', '-e', `import { takeLock } from ${JSON.stringify(lockTs)}; await takeLock(${JSON.stringify(dir)}); console.log('held'); setTimeout(() => {}, 30000);`], { env: { ...process.env, FSWARM_LOCKS_ROOT: root }, stdio: ['ignore', 'pipe', 'ignore'] });
    await new Promise<void>((resolve, reject) => { const t = setTimeout(() => reject(new Error('the child did not take the lock')), 8000); child.stdout.once('data', () => { clearTimeout(t); resolve(); }); });
    assert.equal(Number(fs.readFileSync(dir + '/pid', 'utf8')), child.pid);
    await assert.rejects(takeLock(dir, { timeoutMs: 600 }), /locked by pid/, 'while the new one lives, the old one cannot have it');
    child.kill('SIGKILL'); // abandonNew
    await new Promise((r) => child.once('exit', r));
    const release = await takeLock(dir, { timeoutMs: 5000 }); // the old one takes it back (the dead owner's lock is taken over)
    assert.equal(Number(fs.readFileSync(dir + '/pid', 'utf8')), process.pid);
    release();
    assert.ok(!fs.existsSync(dir));
  } finally { delete process.env.FSWARM_LOCKS_ROOT; fs.rmSync(root, { recursive: true, force: true }); }
});

test('status shows that the session was reloaded: count and time of the last reload', () => {
  const now = Date.parse('2026-12-20T12:00:00.000Z');
  const none = statusLines(base(), { grafana: false, goals: {}, spent: 0, alive: () => true, now }).join('\n');
  assert.doesNotMatch(none, /reloaded /);
  const s = base({ reloads: 2, reload: { startedAt: now - 90_000, doneAt: now - 60_000, steps: [], state: 'done' } });
  const line = statusLines(s, { grafana: false, goals: {}, spent: 0, alive: () => true, now }).find((x) => x.startsWith('reloaded'))!;
  assert.match(line, /^reloaded  2 times; last \d\d:\d\d:\d\d \(60 s ago\)$/);
});

test('a failure at any step puts the old state back in reverse order and says so', async () => {
  const order = ['pause', 'stopAgents', 'save', 'stopStream', 'spawnNew', 'awaitAdopted', 'awaitDone'];
  const undo: Record<string, string> = { pause: 'resume', stopAgents: 'startAgents', stopStream: 'startStream', spawnNew: 'abandonNew' };
  for (const failAt of order) {
    const { d, log } = fake(failAt);
    const r = await handover(d);
    assert.equal(r.ok, false, failAt);
    if (!r.ok) { assert.match(r.error, new RegExp('boom ' + failAt)); assert.equal(r.restored, true); }
    const ran = order.slice(0, order.indexOf(failAt) + 1);
    const back = ['awaitAdopted', 'awaitDone'].includes(failAt) ? ran.slice(0, ran.indexOf('awaitAdopted')) : ran; // the waits have no put-back of their own: abandonNew covers them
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

// ----- the fallback never leaves two agent processes on one client -----

/** A fake process table: each agent has a pid; it dies when it is terminated after `diesAfterMs` (never: null), or at once on SIGKILL. A paused one (stopped) takes no TERM until continued. */
function table(agents: Record<number, { name: string; diesAfterMs: number | null; paused?: boolean; immortal?: boolean }>, log: string[], startedAt = Date.now()) {
  const term: Record<number, number> = {}, dead = new Set<number>(), paused = new Set(Object.entries(agents).filter(([, a]) => a.paused).map(([p]) => Number(p)));
  const refresh = (): void => { for (const [p, a] of Object.entries(agents)) { const pid = Number(p); if (term[pid] !== undefined && a.diesAfterMs !== null && Date.now() - term[pid] >= a.diesAfterMs) dead.add(pid); } };
  const d = (graceMs: number, say: string[] = []): ReapDeps => ({
    pids: (name) => Object.entries(agents).filter(([, a]) => a.name === name).map(([p]) => Number(p)),
    alive: (pid) => { refresh(); return !dead.has(pid); },
    signal: (pid, sig) => {
      log.push(`${sig} ${agents[pid].name}`);
      if (sig === 'SIGCONT') paused.delete(pid);
      else if (sig === 'SIGTERM' && !paused.has(pid)) term[pid] = Date.now();
      else if (sig === 'SIGKILL' && !agents[pid].immortal) dead.add(pid);
    },
    sleep: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 20))), graceMs, killWaitMs: 300, progressMs: 200, say: (l) => say.push(l),
  });
  return { d };
}

test('abandoning the new supervisor: an agent that outlives SIGTERM for a while is waited for, and the old agents start only after it is gone', async () => {
  const log: string[] = [];
  const t = table({ 501: { name: 'rl1', diesAfterMs: 900, paused: true }, 502: { name: 'rl2', diesAfterMs: 300 } }, log);
  const say: string[] = [];
  const { d, log: hlog } = fake('awaitDone');
  d.abandonNew = async () => { (await reapAgents(['rl1', 'rl2'], t.d(5000, say))).forEach((l) => hlog.push('line:' + l)); hlog.push('strays gone'); };
  d.startAgents = async () => { hlog.push('startAgents'); assert.ok(log.length >= 4); };
  const t0 = Date.now();
  const r = await handover(d);
  assert.equal(r.ok, false);
  assert.ok(Date.now() - t0 >= 800, 'it waited for the slow agent');
  assert.ok(hlog.indexOf('strays gone') < hlog.indexOf('startAgents'), 'startAgents only after the strays are gone');
  assert.ok(log.indexOf('SIGCONT rl1') < log.indexOf('SIGTERM rl1'), 'a paused agent is continued before SIGTERM');
  assert.ok(!log.includes('SIGKILL rl1'), 'no kill needed');
  assert.ok(say.some((l) => /still waiting for the stray agents to stop: rl1/.test(l)), 'progress is printed while it waits');
});

test('abandoning the new supervisor: an agent that never dies is killed after the grace time, and only then do the old agents start', async () => {
  const log: string[] = [];
  const t = table({ 601: { name: 'rl1', diesAfterMs: null } }, log);
  const { d, log: hlog } = fake('awaitAdopted');
  d.abandonNew = async () => { const lines = await reapAgents(['rl1', 'rl2'], t.d(700)); hlog.push(...lines.map((l) => 'line:' + l)); hlog.push('strays gone'); };
  const t0 = Date.now();
  await handover(d);
  assert.ok(Date.now() - t0 >= 650);
  assert.deepEqual(log, ['SIGCONT rl1', 'SIGTERM rl1', 'SIGKILL rl1']);
  assert.match(hlog.find((x) => x.startsWith('line:'))!, /killed after/);
  assert.ok(hlog.indexOf('strays gone') < hlog.indexOf('startAgents'));
});

test('a stray that survives SIGKILL: the old agents are not started, the failure is reported', async () => {
  const log: string[] = [];
  const t = table({ 701: { name: 'rl1', diesAfterMs: null, immortal: true } }, log);
  const { d, log: hlog } = fake('awaitDone');
  d.abandonNew = async () => { await reapAgents(['rl1'], t.d(300)); };
  const r = await handover(d);
  assert.equal(r.ok, false);
  if (!r.ok) { assert.equal(r.restored, false); assert.match(r.restoreErrors.join(), /still alive after SIGKILL/); }
  assert.ok(!hlog.includes('startAgents'));
  assert.ok(hlog.includes('resume'), 'the watch still resumes');
});

test('stray pids: from the session file as the new supervisor wrote it and from the process list when it died before persisting; not the old supervisor\'s own, not rl10', () => {
  const ps = ['  100 /usr/bin/node /x/rig/src/cli.ts play start --name rl', '  501 node /x/rig/src/cli.ts agent run rl1 --model m', ' 502 node cli.ts agent run rl10 --x', '  503 node cli.ts agent run rl2', '  504 node cli.ts agent run rl2 --a'].join('\n');
  assert.deepEqual(psAgentPids(ps, 'rl1'), [501]);
  assert.deepEqual(psAgentPids(ps, 'rl2'), [503, 504]);
  const s = base({ agents: [{ name: 'rl1', pid: 777, state: 'running' }, { name: 'rl2', state: 'running' }] }); // rl2 has no pid: the new supervisor died before persisting
  assert.deepEqual(strayAgentPids(s, 'rl1', ps, new Set()), [777, 501]);
  assert.deepEqual(strayAgentPids(s, 'rl2', ps, new Set([504])), [503]);
  assert.deepEqual(strayAgentPids(undefined, 'rl1', '', new Set()), []);
});

test('SIGINT or SIGTERM during the hand-over does not stop the session: one line, and the stop is honoured only after a fallback', () => {
  const said: string[] = [], stopped: string[] = [];
  const g = signalGate('rl', (l) => said.push(l), (s) => stopped.push(s));
  g.onSignal('SIGINT'); assert.deepEqual(stopped, ['SIGINT'], 'outside a hand-over a signal stops at once');
  stopped.length = 0;
  g.begin();
  g.onSignal('SIGINT'); g.onSignal('SIGTERM');
  assert.deepEqual(stopped, [], 'nothing is torn down during the hand-over');
  assert.deepEqual(said, ['reload in progress: stop with swarm play stop --name rl when it has finished'], 'one line only');
  g.fellBack();
  assert.deepEqual(stopped, ['SIGTERM'], 'after the fallback the stop request is honoured');
  const none: string[] = [];
  const g2 = signalGate('rl', () => {}, (s) => none.push(s));
  g2.begin(); g2.fellBack(); assert.equal(none.length, 0, 'no request, nothing to honour');
});

test('the whole reload has a limit: a wait that never ends is cut, the fallback runs, and every wait prints progress', async () => {
  const { d, log } = fake();
  const steps: string[] = [];
  d.step = (x) => steps.push(x);
  let given = 0;
  d.awaitAdopted = async (maxMs) => { given = maxMs; await new Promise(() => {}); }; // never returns
  const t0 = Date.now();
  const r = await handover(d, { limitMs: 600, progressMs: 100, maxMs: { adopted: 60_000 } });
  assert.equal(r.ok, false);
  assert.ok(Date.now() - t0 < 1500);
  if (!r.ok) assert.match(r.error, /took longer than 0\.6 s \(while waiting for the new supervisor to adopt/);
  assert.ok(given <= 600, 'the wait is told the time that is left, not its own full limit');
  assert.ok(steps.filter((x) => /^still waiting for the new supervisor to adopt the server and clients: \d+ s so far, at most \d+ s more/.test(x)).length >= 3, 'a progress line about every progressMs');
  assert.deepEqual(log.slice(-4), ['abandonNew', 'startStream', 'startAgents', 'resume']);
});
