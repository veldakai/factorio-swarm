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
import { askNewCode } from '../../src/play-run.ts';
import {
  restartTimers, reloadFailureLine, addReloadStep, adopt, adoptRefusal, handover, parsePlayStart, agentEnv, psAgentPids, reapAgents, reloadRefusal, restartDecision, signalGate, statusLines, stopAgents, stopFlow, strayAgentPids, supervisorsOf, teardown,
  parseCaps, planCheck, reloadChecks, withCaps, type HandoverDeps, type StopFlowDeps, type ReapDeps, type Session, type StopDeps,
} from '../../src/play.ts';

const base = (more: Partial<Session> = {}): Session => ({
  name: 'rl', supervisor: 999_999_1, startedAt: '2026-12-20T10:00:00.000Z', owners: ['Alexa'],
  server: { name: 'rl', port: 34200, seed: 7, bind: { mode: 'local', address: '127.0.0.1' }, autoPause: false, startedByUs: true, created: true },
  clients: [{ name: 'rl1', startedByUs: true }, { name: 'rl2', startedByUs: true }],
  agents: [{ name: 'rl1', pid: 111, state: 'running', restarts: 2 }, { name: 'rl2', pid: 222, state: 'running' }],
  agentCap: 0.5, sessionCap: 2.5, model: 'm', charter: 'c', jev: false, team: true, ownership: 'open',
  paused: false, humans: [], capReached: false, notes: ['10:00:01 old note'],
  opts: parsePlayStart(['--owner', 'Alexa', '--name', 'rl', '--agents', 'rl1,rl2', '--planner', '--no-auto-pause', '--agent-cap', '0.5', '--session-cap', '2.5', '--ownership', 'open']),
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
  const noRl2 = { ...up, clientRunning: (n: string) => n !== 'rl2' };
  assert.equal(adoptRefusal(base(), noRl2), undefined); // ours: the new supervisor brings it back
  assert.match(adoptRefusal(base({ clients: [{ name: 'rl1', startedByUs: true }, { name: 'rl2', startedByUs: false }] }), noRl2)!, /client rl2 is not running/);
  assert.match(fs.readFileSync(new URL('../../src/play-run.ts', import.meta.url), 'utf8'), /adopting && keeper\.missing\(p\.name\)/);
  assert.match(adoptRefusal(base({ opts: undefined }), up)!, /no options/);
  assert.match(adoptRefusal(undefined, up)!, /no session/);
});

test('adopt keeps owners, caps, options, ownership, restart counters and hour history, and adds a reloaded note', () => {
  const s = base();
  const n = adopt(s, 4242, 5000);
  assert.equal(n.supervisor, 4242);
  assert.deepEqual(n.owners, ['Alexa']);
  assert.equal(n.agentCap, 0.5); assert.equal(n.sessionCap, 2.5); assert.equal(n.ownership, 'open'); assert.equal(n.startedAt, s.startedAt);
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

test('adopt: a session started with the removed mode strict and human areas goes on in norm', () => {
  const s = base();
  const old = { ...s, ownership: 'strict', protections: { Alexa: { id: 'c1', rect: { x1: 0, y1: 0, x2: 9, y2: 9 } } }, opts: { ...s.opts!, ownership: 'strict', protectHumans: true } } as unknown as Session;
  const n = adopt(old, 4242, 5000);
  assert.equal(n.ownership, 'norm');
  assert.equal(n.opts!.ownership, 'norm');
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

test('the login of the new agents is asked before anything is stopped: a bad one leaves the old agents running', async () => {
  const { d, log } = fake();
  d.login = async () => { log.push('login'); throw new Error('claude is not signed in'); };
  const r = await handover(d);
  assert.ok(!r.ok && r.restored && /not signed in/.test(r.error));
  assert.deepEqual(log, ['login'], 'no agent, save, stream or watch was touched, so nothing is started again either');
  const good = fake(), said: string[] = [];
  good.d.login = async () => { good.log.push('login'); return ['claude login: subscription (max)']; };
  good.d.step = (l) => said.push(l);
  assert.deepEqual(await handover(good.d), { ok: true });
  assert.deepEqual(good.log.slice(0, 3), ['login', 'pause', 'stopAgents']);
  assert.ok(said.includes('claude login: subscription (max)'));
  assert.match(fs.readFileSync(new URL('../../src/play-run.ts', import.meta.url), 'utf8'), /login: \(\) => askNewCode\(cli, o\.name, process\.env, /, 'the running supervisor asks, with its own environment');
});

test('the login check asks the new code in the given environment, and its refusal says which login was looked at', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ask-new-')), cli = path.join(dir, 'rig/src/cli.ts');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.dirname(cli), { recursive: true });
  fs.writeFileSync(cli, "if (process.env.CLAUDE_CONFIG_DIR !== '/good') { console.error('swarm: no login in ' + process.env.CLAUDE_CONFIG_DIR); process.exit(1); }\nconsole.log('claude login: ' + process.argv.slice(2).join(' ') + '\\nother');\n");
  const env = (d: string) => ({ PATH: process.env.PATH, CLAUDE_CONFIG_DIR: d });
  assert.deepEqual(await askNewCode(cli, 'rl', env('/good'), 20_000), ['claude login: play adopt --name rl --check --login yes']);
  await assert.rejects(askNewCode(cli, 'rl', env('/bad'), 20_000), /^Error: no login in \/bad$/);
  fs.writeFileSync(cli, 'setTimeout(() => {}, 20_000);');
  await assert.rejects(askNewCode(cli, 'rl', env('/good'), 300), /^Error: could not start .+: ETIMEDOUT$/);
  await assert.rejects(askNewCode(cli, 'rl', env('/good'), 20_000, '/gone/node'), /^Error: could not start \/gone\/node: ENOENT$/);
  fs.writeFileSync(cli, 'process.exit(3);');
  await assert.rejects(askNewCode(cli, 'rl', env('/good'), 20_000), /^Error: could not start .+: exit 3$/);

  const o = base().opts!, deps = (ok: boolean, e: Record<string, string> = {}) => ({ env: e, listModels: async () => { throw new Error('401'); }, claudeLogin: async () => (ok ? { ok: true as const, plan: 'max' } : { ok: false as const, why: 'claude is not signed in' }), plan: () => undefined });
  assert.deepEqual(await reloadChecks(o, deps(true)), ["claude login: subscription (max): the agents' calls are not billed"]);
  await assert.rejects(reloadChecks(o, deps(false, { CLAUDE_CONFIG_DIR: '/c' })), /no Claude login: claude is not signed in.*CLAUDE_CONFIG_DIR=\/c/);
  await assert.rejects(reloadChecks(o, deps(false)), /CLAUDE_CONFIG_DIR not set, so ~\/\.claude/);
  await assert.rejects(reloadChecks({ ...o, billing: 'api' }, deps(true)), /profile swarm did not answer: 401/);
});

test('a reload says what the new --max-share means now', () => {
  const now = Date.now(), plan = { at: now, windows: { seven_day: { utilization: 0.52, resetsAt: now / 1000 + 3600, status: 'allowed' } } }, s = base();
  assert.match(planCheck(s.opts!, plan, now).detail, /week 52 %; agents stop at 50 %.*STOPPED.*only stand and wait/);
  assert.doesNotMatch(planCheck(withCaps(s, parseCaps(['--max-share', '60'])).opts!, plan, now).detail, /STOPPED|wait/);
  const lines = statusLines({ ...s, planStart: { at: now - 3600_000, utilization: 0.5, resetsAt: now / 1000 + 3600 } }, { plan, grafana: true, goals: {}, spent: 0, alive: () => true, now }).join('\n');
  assert.match(lines, /\n {10}week: 50 % at .*, now 52 %: 2 % since then \(.*your own use is in it\)/);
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

test('stray pids: only children of the dead new supervisor, or its orphans (listed in the file or marked); a manual or foreign run of the same name is not touched, not rl10', () => {
  const SUP = 900;
  const ps = [
    '  100  1 /usr/bin/node /x/rig/src/cli.ts play start --name rl',
    '  501 900 node /x/rig/src/cli.ts agent run rl1 --model m',        // child of the new supervisor
    '  502 900 node cli.ts agent run rl10 --x',                          // other name
    '  503   1 node cli.ts agent run rl2 --supervisor 900',    // orphan carrying the mark
    '  504   1 node cli.ts agent run rl2 --a FOO=1',                     // orphan of nobody we know: a manual run whose parent died
    '  505 777 node /other/checkout/rig/src/cli.ts agent run rl1 --model m', // a manual run from a shell
    '  506   1 node cli.ts agent run rl1 --supervisor 901',    // orphan of another supervisor (another session)
    '  507   1 node cli.ts agent run rl1 --x',                           // orphan listed in the session file
  ].join('\n');
  assert.deepEqual(psAgentPids(ps, 'rl1', SUP), [501]);
  assert.deepEqual(psAgentPids(ps, 'rl1', SUP, new Set([507])), [501, 507]);
  assert.deepEqual(psAgentPids(ps, 'rl2', SUP), [503]);
  const s = base({ agents: [{ name: 'rl1', pid: 777, state: 'running' }, { name: 'rl2', state: 'running' }] });
  assert.deepEqual(strayAgentPids(s, 'rl1', ps, new Set(), SUP), [777, 501]);
  assert.deepEqual(strayAgentPids(s, 'rl2', ps, new Set([503]), SUP), []);
  assert.deepEqual(strayAgentPids(undefined, 'rl1', '', new Set(), SUP), []);
  assert.ok(!strayAgentPids(undefined, 'rl1', ps, new Set(), SUP).includes(505), 'a manual agent run rl1 is not ours');
});

test('the agents and the next supervisor do not inherit the test hold; the hold names its session', () => {
  const o = parsePlayStart(['--owner', 'Alexa', '--name', 'rl', '--agents', 'rl1']);
  const env = agentEnv(o, { FSWARM_TEST_HOLD_DONE: '1', PATH: '/bin' }, undefined);
  assert.equal(env.FSWARM_TEST_HOLD_DONE, undefined);
  assert.equal(env.PATH, '/bin');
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
  d.awaitAdopted = async (maxMs) => { given = maxMs; await new Promise((r) => setTimeout(r, 900)); }; // outlives the limit, ends on its own a little later
  const t0 = Date.now();
  const r = await handover(d, { limitMs: 600, progressMs: 100, maxMs: { adopted: 60_000 } });
  assert.equal(r.ok, false);
  assert.ok(Date.now() - t0 < 1500);
  if (!r.ok) assert.match(r.error, /took longer than 0\.6 s \(while waiting for the new supervisor to adopt/);
  assert.ok(given <= 600, 'the wait is told the time that is left, not its own full limit');
  assert.ok(steps.filter((x) => /^still waiting for the new supervisor to adopt the server and clients: \d+ s so far, at most \d+ s more/.test(x)).length >= 3, 'a progress line about every progressMs');
  assert.deepEqual(log.slice(-4), ['abandonNew', 'startStream', 'startAgents', 'resume']);
});

test('a step the limit cut off is waited for before the put-back starts agents: no agent starts while a slow stop is still running', async () => {
  const { d, log } = fake();
  d.stopAgents = async () => { log.push('stopAgents-begin'); await new Promise((r) => setTimeout(r, 400)); log.push('stopAgents-end'); return []; };
  const r = await handover(d, { limitMs: 150, settleMs: 3000 });
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.restored, true);
  assert.ok(log.indexOf('stopAgents-end') >= 0 && log.indexOf('stopAgents-end') < log.indexOf('startAgents'), log.join(','));
  assert.ok(log.includes('startAgents'));
});

test('a cut-off step that never ends: the put-back gives up waiting after its own timeout and does not start the old agents', async () => {
  const { d, log } = fake();
  const steps: string[] = [];
  d.step = (x) => steps.push(x);
  d.stopAgents = async () => { await new Promise(() => {}); return []; };
  const t0 = Date.now();
  const r = await handover(d, { limitMs: 100, settleMs: 300 });
  assert.ok(Date.now() - t0 < 1500);
  assert.equal(r.ok, false);
  if (!r.ok) { assert.equal(r.restored, false); assert.match(r.restoreErrors.join(' '), /agents did not end within/); }
  assert.ok(!log.includes('startAgents'), 'two agents on one client must not happen');
  assert.ok(log.includes('resume'));
});

// ----- swarm play stop during a reload: a faked session whose supervisor pid changes during the wait -----
type World = { cur: Session; running: Set<number>; sigs: string[]; log: string[]; request: boolean; forced: Session[]; d: StopFlowDeps; clock: { t: number; n: number } };
function world(script: (w: World, n: number) => void, more: Partial<StopFlowDeps> = {}): World {
  const running = new Set([100, 111, 222]);
  const w = { cur: base({ supervisor: 100, ready: false, reload: { startedAt: 1, steps: [], state: 'working' } }), running, sigs: [] as string[], log: [] as string[], request: false, forced: [] as Session[], clock: { t: 0, n: 0 } } as World;
  w.d = {
    read: () => structuredClone(w.cur), write: (s) => { w.cur = s; }, request: () => { w.request = true; w.log.push('request'); }, clear: () => { w.request = false; w.log.push('clear'); },
    alive: (pid) => w.running.has(pid), signal: (pid, sig) => { w.sigs.push(sig + ' ' + pid); w.log.push(sig + ' ' + pid); if (sig === 'SIGKILL') w.running.delete(pid); },
    sleep: async () => { w.clock.t += 500; w.clock.n++; script(w, w.clock.n); }, now: () => w.clock.t, say: () => {},
    forced: async (s) => {
      w.forced.push(s);
      return teardown(s, { alive: (pid) => w.running.has(pid), signal: (pid, sig) => { if (sig !== 'SIGCONT') { w.log.push(sig + ' ' + pid); w.running.delete(pid); } }, sleep: async () => {}, graceMs: 1,
        stopClient: async (n) => { w.log.push('client ' + n); return 'stopped'; }, stopServer: async (n) => { w.log.push('server ' + n); return 'stopped'; } });
    },
    waitMs: 5000, reloadWaitMs: 10_000, ...more,
  };
  return w;
}
/** The supervisor in charge carries the stop out: it ends the session and its agents. */
const carryOut = (w: World, sup: number): void => { w.running.delete(sup); for (const a of w.cur.agents) if (a.pid) w.running.delete(a.pid); w.cur.ended = 'swarm play stop'; w.cur.closed = ['agent rl1: stopped', 'server rl: stopped']; };
const handedTo200 = (w: World): void => { w.cur = { ...w.cur, supervisor: 200, agents: [{ name: 'rl1', pid: 333, state: 'running' }, { name: 'rl2', pid: 444, state: 'running' }], reload: { ...w.cur.reload!, adoptedBy: 200, from: 100 } }; w.running.add(200); w.running.add(333); w.running.add(444); };

test('stop during a reload that succeeds: the new supervisor is signalled and carries the stop out; nothing is torn down from the stale snapshot', async () => {
  const w = world((w, n) => {
    if (n === 2) handedTo200(w);
    if (n === 3) { w.running.delete(100); w.running.delete(111); w.running.delete(222); w.cur.ready = true; w.cur.reload!.state = 'done'; }
    if (n === 4 && w.request) carryOut(w, 200);
  });
  const lines: string[] = [];
  w.d.say = (l) => lines.push(l);
  await stopFlow(w.d);
  assert.ok(w.sigs.includes('SIGTERM 100') && w.sigs.includes('SIGTERM 200'), w.sigs.join(','));
  assert.ok(!w.sigs.some((x) => x.startsWith('SIGKILL')), 'no force');
  assert.equal(w.forced.length, 0, 'no teardown from a snapshot');
  assert.deepEqual([...w.running], [], 'nothing is left running');
  assert.equal(w.request, false);
  assert.equal(lines.at(-1), 'session rl stopped');
  assert.ok(w.clock.t < 5000);
});

test('stop during a reload that falls back: the old supervisor, back in charge, carries the stop out', async () => {
  const w = world((w, n) => {
    if (n === 2) handedTo200(w);
    if (n === 3) { w.running.delete(200); w.running.delete(333); w.running.delete(444); } // the new one died: the file still names it
    if (n === 4) { w.cur = { ...w.cur, supervisor: 100, ready: true, agents: base().agents, reload: { ...w.cur.reload!, state: 'failed', error: 'x' } }; }
    if (n === 5 && w.request) carryOut(w, 100);
  });
  await stopFlow(w.d);
  assert.deepEqual(supervisorsOf(w.cur, (p) => w.running.has(p)), [], 'ended');
  assert.ok(!w.sigs.some((x) => x.startsWith('SIGKILL')), 'the dead new supervisor in the file did not make the command give up: ' + w.sigs.join(','));
  assert.equal(w.forced.length, 0);
  assert.deepEqual([...w.running], []);
  assert.equal(w.cur.ended, 'swarm play stop');
});

test('stop when nobody carries it out: the forced teardown is built from the fresh session, supervisors first, then agents, clients, server', async () => {
  const w = world((w, n) => { if (n === 2) handedTo200(w); });
  await stopFlow(w.d);
  assert.equal(w.forced.length, 1);
  assert.equal(w.forced[0].supervisor, 200, 'the fresh session, not the one read first');
  assert.deepEqual(w.forced[0].agents.map((a) => a.pid), [333, 444]);
  const at = (x: string): number => w.log.indexOf(x);
  assert.ok(at('SIGKILL 200') >= 0 && at('SIGKILL 100') >= 0);
  assert.ok(Math.max(at('SIGKILL 200'), at('SIGKILL 100')) < at('SIGTERM 333'), 'supervisors before agents');
  assert.ok(at('SIGTERM 444') < at('client rl1') && at('client rl2') < at('server rl'), w.log.join(' | '));
  assert.deepEqual([...w.running].filter((p) => p !== 111 && p !== 222), [], 'supervisors and the agents of the fresh session are gone');
  assert.equal(w.cur.ended, 'swarm play stop');
});

test('a pending restart timer and a successful reload: the old supervisor launches nothing, also when the timer fires late', async () => {
  const launched: string[] = [];
  const r = restartTimers();
  r.schedule('rl1', 30, () => launched.push('rl1')); // a crashed agent waiting for its restart
  assert.deepEqual(r.hold(), ['rl1']); // the hand-over starts
  r.schedule('rl2', 30, () => launched.push('rl2')); // a late schedule while held fires nothing either
  await new Promise((res) => setTimeout(res, 120));
  assert.deepEqual(launched, []);
  assert.equal(r.held, true);
});

test('a pending restart timer and a fallback: the agent is started once, by the put-back', async () => {
  const running = new Map<string, number>();
  const launch = (n: string): void => { running.set(n, (running.get(n) ?? 0) + 1); };
  const r = restartTimers();
  r.schedule('rl1', 30, () => launch('rl1'));
  const waiting = r.hold();
  const startAgents = (): void => { launch('rl1'); launch('rl2'); }; // the put-back starts every agent
  startAgents();
  r.release(); // fallback done
  await new Promise((res) => setTimeout(res, 120));
  assert.equal(running.get('rl1'), 1); // the cleared timer did not start it a second time
  assert.deepEqual(waiting, ['rl1']);
});

test('the same agent scheduled twice keeps one timer; a shutdown hold cancels it', async () => {
  const launched: string[] = [];
  const r = restartTimers();
  r.schedule('rl1', 30, () => launched.push('a'));
  r.schedule('rl1', 30, () => launched.push('b'));
  await new Promise((res) => setTimeout(res, 100));
  assert.deepEqual(launched, ['b']);
  r.schedule('rl1', 30, () => launched.push('c'));
  r.hold();
  await new Promise((res) => setTimeout(res, 100));
  assert.deepEqual(launched, ['b']);
});

test('the reload command says the true state after a failure: not restored means stopped agents and swarm play stop', () => {
  const bad = reloadFailureLine('rl', 'save failed', false, 4242);
  assert.match(bad, /NOT fully restored/);
  assert.match(bad, /agents are stopped/);
  assert.match(bad, /swarm play stop --name rl, then start it again/);
  assert.doesNotMatch(bad, /keeps the session/);
  const ok = reloadFailureLine('rl', 'save failed', true, 4242);
  assert.match(ok, /old supervisor \(pid 4242\) keeps the session and the agents run again/);
});

test('reload takes new limits: they reach the options the agents start with; the rest stays; a session stopped at its old limit may run on', () => {
  assert.deepEqual(parseCaps(['--name', 'rl']), {});
  assert.deepEqual(parseCaps(['--name', 'rl', '--session-cap', '100', '--strong-cap', '2']), { sessionCap: 100, strongCap: 2 });
  assert.throws(() => parseCaps(['--session-cap', 'lots']), /--session-cap must be dollars/);
  const s = base({ capReached: true });
  assert.equal(withCaps(s, {}), s);
  const n = withCaps(s, { sessionCap: 100, strongCap: 2 });
  assert.equal(n.opts!.sessionCap, 100); assert.equal(n.opts!.strongCap, 2); assert.equal(n.opts!.agentCap, 0.5);
  assert.equal(n.sessionCap, 100); assert.equal(n.agentCap, 0.5); assert.equal(n.capReached, false);
  assert.equal(withCaps(s, { sessionCap: 1 }).capReached, true);
});
