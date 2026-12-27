// Unit tests for swarm play: options, the processes and environments it builds, the checks, teardown, the watcher's decisions and
// the status text. No game and no network: the checks run on fakes. Secrets are invented.
import { Rulebook } from '../../../agent/src/rulebook.ts';
import { STANDING_RULE } from '../../../agent/src/prompt.ts';
import { capIfSpent, mayStart, seedAgents, seedSpend } from '../../src/play-run.ts';
import { Budget } from '../../../agent/src/budget.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  HANDLES, JEV_KEY_VARS, PLAY_MODEL, STARTUP_GRACE_MS, EMPTY_BEFORE_PAUSE_MS, agentArgs, agentEnv, buildAgents, currentGoal, describeAgent, formatChecks, joinLines,
  jevVarIn, newWatch, restartDecision, RESTART_MAX_PER_HOUR, RESTART_SLOW_MS, parsePlayers, resolvePassword, parseAgents, parseBind, parsePlayStart, runChecks, scrub, secretValues, lastHourSpend, sessionSpend, statusLines, teardown, watchStep,
  type CheckDeps, type PlayOpts, type Session, type StopDeps,
  parseCaps, withCaps, serverLook, SERVER_MISSES,
} from '../../src/play.ts';
import { JEV_KEY_VARS as AGENT_JEV_VARS } from '../../../agent/src/jev.ts';
import { PRICES } from '../../../agent/src/budget.ts';
import { preflight } from '../../src/eval/slots.ts';

const KEY = 'jv-test-SECRET-0123456789';
const opts = (more: string[] = []): PlayOpts => parsePlayStart(['--owner', 'Alexa', ...more]);

test('the owner is required and never guessed; the defaults are two agents, Haiku, the burner-city-2 charter, caps 1 and 3 USD, local bind, auto-pause on', () => {
  assert.throws(() => parsePlayStart([]), /--owner is required/);
  assert.throws(() => parsePlayStart(['--owner', 'bad name!']), /letters, digits/);
  const o = opts();
  assert.deepEqual(o.owners, ['Alexa']);
  assert.deepEqual(o.agents, HANDLES.slice(0, 2));
  assert.equal(o.model, PLAY_MODEL);
  assert.ok(PLAY_MODEL in PRICES, 'the default model has a price, so the cap counts it');
  assert.equal(o.charter, 'burner-city-2');
  assert.deepEqual(o.playbooks, ['burner-city']);
  assert.equal(o.agentCap, 1);
  assert.equal(o.sessionCap, 3);
  assert.deepEqual(o.bind, { mode: 'local', address: '127.0.0.1' });
  assert.equal(o.autoPause, true);
  assert.equal(o.team, true);
  assert.equal(o.jev, true);
  assert.equal(o.name, 'play');
  assert.equal(o.seed, undefined);
});

test('--playbook repeats and replaces the default list; the default session is unchanged; a bad or missing name is refused', () => {
  assert.deepEqual(opts().playbooks, ['burner-city']);
  const o = opts(['--charter', 'burner-city-3', '--playbook', 'burner-city', '--playbook', 'burner-power', '--playbook', 'burner-city']);
  assert.deepEqual(o.playbooks, ['burner-city', 'burner-power']);
  assert.ok(agentArgs(o, 'mira', false).join(' ').includes('--playbook burner-city --playbook burner-power'));
  assert.throws(() => opts(['--playbook']), /--playbook needs a playbook name/);
  assert.throws(() => opts(['--playbook', 'no-such-playbook']), /no-such-playbook: no such playbook, the file .*playbooks.no-such-playbook\.md does not exist/);
  assert.throws(() => opts(['--playbook', '../x']), /--playbook needs a playbook name/);
  assert.throws(() => opts(['--playbook', '--seed', '3']), /--playbook needs a playbook name/);
});

test('options: names, counts, seed, bind, planner, caps, switches', () => {
  assert.deepEqual(parseAgents('ps1,ps2'), ['ps1', 'ps2']);
  assert.deepEqual(parseAgents('3'), HANDLES.slice(0, 3));
  for (const bad of ['0', '5', 'A1', 'a,a', 'a,b,c,d,e']) assert.throws(() => parseAgents(bad), /./, bad);
  assert.deepEqual(parseBind('lan'), { mode: 'lan', address: '0.0.0.0' });
  assert.deepEqual(parseBind('192.168.1.20'), { mode: 'address', address: '192.168.1.20' });
  for (const bad of ['0.0.0', '256.1.1.1', 'localhost', '1.2.3.4:5']) assert.throws(() => parseBind(bad), /--bind/, bad);
  assert.equal(opts(['--seed', '4294967295']).seed, 4294967295);
  for (const bad of ['-1', '4294967296', 'x', '1.5']) assert.throws(() => opts(['--seed', bad]), /--seed/, bad);
  const p = opts(['--planner']);
  assert.equal(p.planner, true);
  assert.equal(p.charter, 'starter-intent');
  assert.equal(opts(['--planner', '--charter', 'burner-city']).charter, 'burner-city');
  assert.equal(opts(['--no-auto-pause', '--no-jev', '--no-team']).autoPause, false);
  assert.equal(opts(['--agent-cap', '0.5', '--session-cap', '0']).sessionCap, 0);
  assert.throws(() => opts(['--agent-cap', '-1']), /dollars/);
  assert.ok(!agentArgs(opts(), 'mira', false).includes('--strong-cap')); // absent: the agent's own default
  assert.match(agentArgs(opts(['--strong-cap', '0']), 'mira', false).join(' '), /--strong-cap 0 /);
  assert.throws(() => opts(['--strong-cap', 'x']), /--strong-cap must be dollars/);
  assert.throws(() => parsePlayStart(['--owner', 'mira', '--agents', '2']), /also an agent name/);
  assert.deepEqual(parsePlayStart(['--owner', 'Alexa,Bo']).owners, ['Alexa', 'Bo']);
});

test('the Jev key variable list equals the agent runtime\'s', () => assert.deepEqual(JEV_KEY_VARS, AGENT_JEV_VARS));

test('one agent process per client: owner, Haiku, burner-city, caps, board; --shadow-jev only when a key variable is set', () => {
  const o = opts();
  const none = buildAgents(o, {});
  assert.equal(none.length, 2);
  assert.deepEqual(none[0].argv.slice(1), ['agent', 'run', 'mira', '--charter', 'burner-city-2', '--stay', '--team', '--model', 'claude-haiku-5-5', '--cap', '1', '--max-steps', '50', '--billing', 'subscription', '--max-share', '50', '--playbook', 'burner-city', '--owner', 'Alexa']);
  assert.ok(!none[0].argv.includes('--shadow-jev'));
  const withKey = buildAgents(o, { JEV_API_KEY: KEY });
  assert.ok(withKey[0].argv.includes('--shadow-jev'));
  assert.ok(!buildAgents(opts(['--no-jev']), { JEV_API_KEY: KEY })[0].argv.includes('--shadow-jev'));
  assert.deepEqual(agentArgs(opts(['--planner']), 'kit', false).slice(0, 6), ['agent', 'run', 'kit', '--charter', 'starter-intent', '--planner']);
});

test('the environment of an agent child: the profile and the board on the child only, the winning Jev key only, no RCON or test roots, nothing else changed', () => {
  const base = { PATH: '/bin', HOME: '/h', JEV_API_KEY_FACTORIO: KEY, TYPESAFE_API_KEY: 'other-key-0000000000', FSWARM_RCON_PASSWORD: 'rcon-pw', FSWARM_SERVERS_ROOT: '/x', FSWARM_LOCKS_ROOT: '/y', ANTHROPIC_PROFILE: 'default', FSWARM_BOARD: 'old' };
  const before = JSON.stringify(base);
  const [a] = buildAgents(opts(['--billing', 'api']), base);
  assert.equal(a.env.ANTHROPIC_PROFILE, 'swarm');
  assert.equal(a.env.FSWARM_BOARD, 'play');
  assert.equal(a.env.JEV_API_KEY_FACTORIO, KEY);
  assert.equal(a.env.TYPESAFE_API_KEY, undefined, 'only the key that wins is passed on');
  for (const k of ['FSWARM_RCON_PASSWORD', 'FSWARM_SERVERS_ROOT', 'FSWARM_LOCKS_ROOT']) assert.equal(a.env[k], undefined, k);
  assert.equal(a.env.PATH, '/bin');
  assert.equal(JSON.stringify(base), before, 'the caller\'s environment is not touched');
  assert.equal(process.env.ANTHROPIC_PROFILE === 'swarm', false, 'the profile is never exported by this process');
  assert.deepEqual(a.envNames, ['ANTHROPIC_PROFILE', 'FSWARM_AGENTS', 'FSWARM_BOARD', 'JEV_API_KEY_FACTORIO']);
  const off = agentEnv(opts(['--no-jev', '--no-team']), base, jevVarIn(base));
  assert.equal(off.JEV_API_KEY_FACTORIO, undefined);
  assert.equal(off.FSWARM_BOARD, undefined);
  assert.equal(jevVarIn({ JEV_API_KEY: '  ' }), undefined, 'a blank value is no key');
});

test('billing: the subscription unless --billing api; then no API variable reaches an agent; kept in the session, --max-share can change at a reload', () => {
  const base = { PATH: '/bin', CLAUDE_CONFIG_DIR: '/c', ANTHROPIC_API_KEY: 'k', ANTHROPIC_AUTH_TOKEN: 't', ANTHROPIC_PROFILE: 'swarm', ANTHROPIC_BASE_URL: 'u' };
  const [a] = buildAgents(opts(), base);
  assert.deepEqual(Object.keys(a.env).filter((k) => k.startsWith('ANTHROPIC')), []);
  assert.equal(a.env.CLAUDE_CONFIG_DIR, '/c', 'names the login');
  assert.ok(!a.envNames.includes('ANTHROPIC_PROFILE'));
  assert.match(agentArgs(opts(['--billing', 'api']), 'mira', false).join(' '), /--billing api --playbook/);
  assert.match(agentArgs({ ...opts(), billing: undefined, maxShare: undefined }, 'mira', false).join(' '), /--billing subscription --max-share 50/, 'a session saved by older code');
  assert.throws(() => opts(['--billing', 'both']), /--billing must be/);
  for (const bad of ['0', '101', 'x']) assert.throws(() => opts(['--max-share', bad]), /--max-share must be/);
  const s = withCaps({ ...session(), opts: opts(['--max-share', '40']) }, parseCaps(['--max-share', '70']));
  assert.equal(s.opts!.maxShare, 70);
  const now = Date.now(), plan = { at: now, windows: { five_hour: { utilization: 0.8, resetsAt: now / 1000 + 3600, status: 'allowed' } } };
  const lines = (over: Session) => statusLines(over, { plan, grafana: true, goals: {}, spent: 1, alive: () => true, now }).join('\n');
  assert.match(lines(s), /spend .*nominal at list price[\s\S]*billing +Claude subscription \(used: 5 h 80 %; agents stop at 70 %\); STOPPED: .*no calls until/);
  assert.match(lines({ ...s, opts: opts(['--billing', 'api']) }), /billing +API credits/);
});

test('nothing secret appears in any printed line: plan, checks, status, scrubbed errors', async () => {
  const env = { PATH: '/bin', JEV_API_KEY: KEY, ANTHROPIC_API_KEY: 'sk-ant-fake-0123456789' };
  const o = opts();
  const printed: string[] = [...buildAgents(o, env).map(describeAgent)];
  const deps: CheckDeps = { ...fakeDeps(env), listModels: async () => { throw new Error(`401 for key ${KEY} and sk-ant-fake-0123456789`); } };
  const checks = [...await runChecks(o, deps, () => undefined), ...await runChecks(opts(['--billing', 'api']), deps, () => undefined)];
  printed.push(...formatChecks(checks));
  printed.push(...statusLines(session(), { grafana: true, goals: {}, spent: 0, alive: () => true }));
  const all = printed.join('\n');
  assert.ok(!all.includes(KEY) && !all.includes('sk-ant-fake'), all);
  assert.ok(all.includes('JEV_API_KEY'), 'the variable name is shown');
  assert.equal(scrub(`a ${KEY} b`, secretValues(env)), 'a <hidden> b');
  assert.deepEqual(secretValues({ JEV_API_KEY: KEY, SHORT_KEY: 'abc', PATH: '/bin/very/long/path' }), [KEY]);
});

function fakeDeps(env: Record<string, string | undefined> = {}): CheckDeps {
  return {
    env, exists: () => true, version: () => '2.1.28', availableGb: () => 20, load: () => 2, cores: 10, freePorts: async () => ({ port: 34400, rconPort: 27400 }),
    serverExists: () => false, clientRunning: () => false, listModels: async () => '[]', claudeLogin: async () => ({ ok: true, plan: 'max' }), plan: () => undefined, grafana: async () => true, sessionRunning: () => false,
  };
}

test('checks: all green, and each failure is named', async () => {
  const ok = await runChecks(opts(), fakeDeps(), preflight);
  assert.ok(ok.every((c) => c.ok), formatChecks(ok).join('\n'));
  const failing = async (over: Partial<CheckDeps>) => (await runChecks(opts(), { ...fakeDeps(), ...over }, preflight)).filter((c) => !c.ok).map((c) => c.name);
  assert.deepEqual(await failing({ version: () => '2.1.24' }), ['game']);
  assert.deepEqual(await failing({ version: () => undefined }), ['game']);
  assert.deepEqual(await failing({ availableGb: () => 3 }), ['memory']);
  assert.deepEqual(await failing({ load: () => 99 }), ['memory']);
  assert.deepEqual(await failing({ clientRunning: (n) => n === 'kit' }), ['clients']);
  assert.deepEqual(await failing({ sessionRunning: () => true }), ['session']);
  assert.deepEqual(await failing({ claudeLogin: async () => ({ ok: false, why: 'not a subscription' }) }), ['claude login']);
  const api = async (listModels: CheckDeps['listModels']) => runChecks(opts(['--billing', 'api']), { ...fakeDeps(), listModels, claudeLogin: async () => { throw new Error('not asked'); } }, preflight);
  assert.deepEqual((await api(async () => { throw new Error('401 unauthorized'); })).filter((c) => !c.ok).map((c) => c.name), ['claude api']);
  assert.ok((await api(async () => '[]')).every((c) => c.ok));
  assert.deepEqual(await failing({ freePorts: async () => { throw new Error('no free port pair found'); } }), ['server']);
  assert.deepEqual(await failing({ exists: () => false }), ['space age', 'bridge', 'burner-city-2.json', 'burner-city.md']);
  const notes = formatChecks(await runChecks(opts(), fakeDeps({ JEV_API_KEY: KEY }), preflight)).join('\n');
  assert.match(notes, /note  jev: shadow mode on, key variable JEV_API_KEY is set/);
  assert.match(formatChecks(await runChecks(opts(), fakeDeps(), preflight)).join('\n'), /shadow mode off/);
});

test('the address to type: local only by default, the LAN addresses with --bind lan, a warning when it is open', () => {
  const local = joinLines(parseBind('local'), 34300, ['192.168.1.20']).join('\n');
  assert.match(local, /127\.0\.0\.1:34300/);
  assert.ok(!local.includes('192.168.1.20'));
  assert.match(local, /No password/);
  assert.match(local, /2\.1\.28 with Space Age/);
  assert.ok(!local.includes('Anyone who can reach'));
  const lan = joinLines(parseBind('lan'), 34300, ['192.168.1.20']).join('\n');
  assert.match(lan, /192\.168\.1\.20:34300/);
  assert.match(lan, /the password is the only gate/);
  assert.match(joinLines(parseBind('lan'), 34300, [], true).join('\n'), /A game password is needed/);
  assert.match(joinLines(parseBind('10.0.0.5'), 34300).join('\n'), /10\.0\.0\.5:34300/);
});

test('the watcher: no pause during the start-up grace; pause only after 10 s with nobody (exactly 10 s pauses); resume when a human joins', () => {
  const t0 = 1_000_000;
  const none: string[] = [];
  assert.deepEqual(watchStep(newWatch(t0), none, t0 + STARTUP_GRACE_MS - 1, true).wants, [], 'inside the start-up grace nobody is paused');
  const late = t0 + STARTUP_GRACE_MS + 5000;
  let st = { ...newWatch(t0), emptySince: late };
  assert.deepEqual(watchStep(st, none, late + EMPTY_BEFORE_PAUSE_MS - 1, true).wants, []);
  const r = watchStep(st, none, late + EMPTY_BEFORE_PAUSE_MS, true);
  assert.deepEqual(r.wants, [{ kind: 'pause' }]);
  assert.equal(r.st.paused, true);
  assert.deepEqual(watchStep(r.st, none, late + 60_000, true).wants, [], 'already paused: no second pause');
  const back = watchStep(r.st, ['Alexa'], late + 70_000, true);
  assert.deepEqual(back.wants.map((w) => w.kind), ['resume']);
  assert.equal(back.st.paused, false);
  assert.deepEqual(watchStep(newWatch(0, 0), none, 10_000_000, false).wants, [], 'auto-pause off never pauses');
  const capped = watchStep({ ...newWatch(0, 0), emptySince: 0 }, none, 10_000_000, true).st; // the spend cap was reached with nobody online
  assert.equal(capped.paused, true);
  const raised = watchStep(capped, none, 10_010_000, false); // cap raised, auto-pause off: it goes on without a human
  assert.deepEqual([raised.wants, raised.st.paused], [[{ kind: 'resume' }], false]);
});

test('a human online asks for nothing but the pause rules; --protect-humans and the mode strict are gone; --ownership passes to the agents only when it is not the default', () => {
  assert.deepEqual(watchStep(newWatch(0), ['Alexa'], 1000, true).wants, []);
  assert.throws(() => opts(['--protect-humans']));
  assert.equal(opts().ownership, 'norm');
  for (const bad of ['strict', 'hard']) assert.throws(() => opts(['--ownership', bad]), /open or norm/);
  assert.ok(!agentArgs(opts(), 'mira', false).includes('--ownership'));
  const a = agentArgs(opts(['--ownership', 'open']), 'mira', false);
  assert.deepEqual(a.slice(a.indexOf('--ownership'), a.indexOf('--ownership') + 2), ['--ownership', 'open']);
});

test('the supervisor asks the server for names only: no position of a player is read over RCON', () => {
  const src = fs.readFileSync(new URL('../../src/play-run.ts', import.meta.url), 'utf8');
  assert.match(src, /PLAYERS_LUA = .*p\.name/);
  assert.doesNotMatch(src, /\.position|last_user|find_entities/);
});

function session(over: Partial<Session> = {}): Session {
  return {
    name: 'play', supervisor: 1, startedAt: new Date(Date.now() - 12 * 60_000).toISOString(), owners: ['Alexa'],
    server: { name: 'play', port: 34300, seed: 77, bind: parseBind('local'), autoPause: true, startedByUs: true, created: true },
    clients: [{ name: 'mira', startedByUs: true }, { name: 'kit', startedByUs: false }], agents: [{ name: 'mira', pid: 111, state: 'running' }, { name: 'kit', pid: 222, state: 'running' }],
    agentCap: 1, sessionCap: 3, model: PLAY_MODEL, charter: 'burner-city-2', jev: false, team: true, paused: false, humans: [], capReached: false, notes: [], ...over,
  };
}

function stopDeps(log: string[], aliveAfter: (pid: number) => boolean = () => false): StopDeps {
  const dead = new Set<number>();
  return {
    alive: (pid) => !dead.has(pid) && (log.some((l) => l === `TERM ${pid}`) ? aliveAfter(pid) : true),
    signal: (pid, sig) => { log.push(`${sig.slice(3)} ${pid}`); if (sig === 'SIGKILL') dead.add(pid); },
    sleep: async () => {}, graceMs: 20,
    stopClient: async (n) => { log.push(`client ${n}`); return 'stopped'; }, stopServer: async (n) => { log.push(`server ${n}`); return 'stopped'; },
  };
}

test('stop: continues then terminates the agents, stops the clients and the server this session started, and leaves what it did not start', async () => {
  const log: string[] = [];
  const s = session();
  const lines = await teardown(s, stopDeps(log));
  assert.deepEqual(log, ['CONT 111', 'TERM 111', 'CONT 222', 'TERM 222', 'client mira', 'server play']);
  assert.ok(!log.includes('client kit'), 'a client this session did not start is left alone');
  assert.deepEqual(s.agents.map((a) => a.state), ['stopped', 'stopped']);
  assert.match(lines.join('\n'), /agent mira: stopped/);
  const reused = await teardown(session({ server: { ...session().server, startedByUs: false } }), stopDeps([]));
  assert.match(reused.join('\n'), /server play: left running \(this session did not start it\)/);
});

test('stop: an agent that ignores SIGTERM is killed after the grace time', async () => {
  const log: string[] = [];
  const lines = await teardown(session(), stopDeps(log, () => true));
  assert.ok(log.includes('KILL 111') && log.includes('KILL 222'));
  assert.match(lines.join('\n'), /agent mira: killed after/);
});

test('stop: a failing client stop does not keep the server from stopping', async () => {
  const log: string[] = [];
  const d = { ...stopDeps(log), stopClient: async () => { throw new Error('no client named mira'); } };
  const lines = await teardown(session(), d);
  assert.ok(log.includes('server play'));
  assert.match(lines.join('\n'), /client mira: no client named mira/);
});

const tmpRoot = () => fs.mkdtempSync(path.join(os.tmpdir(), 'play-spend-'));
const money = (n: number) => Number(n.toFixed(4));
/** One agent's span file of a run, as agent/src/telemetry.ts writes it. */
function trace(root: string, run: string, agent: string, spans: [name: string, atMs: number, usd: number][]): void {
  const d = path.join(root, 'traces', run); fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, agent + '.jsonl'), spans.map(([name, at, usd]) => JSON.stringify({ name, endTimeUnixNano: `${at}000000`, attributes: { 'swarm.cost_usd': usd } })).join('\n') + '\n{"name":"chat cut off","swarm.cost_usd"');
}
const budgetOf = (root: string, agent: string, now: () => number, file = 'spend.json') => new Budget({ capUsdPerHour: 100, now, file: path.join(root, 'agents', agent, file) });

test('the session total keeps what pruning, a reload and a restart drop from the spend files; the hourly cap is unchanged', () => {
  const root = tmpRoot();
  try {
    let t = 1_000_000;
    const now = () => t, seed = { usd: 0, at: t };
    const first = budgetOf(root, 'mira', now);
    first.spend(2);
    t += 2 * 3_600_000;
    first.spend(0.5);
    assert.equal(first.spent(), 0.5); // pruned to the hour
    assert.equal(money(sessionSpend(['mira'], 1_000_000, seed, root)), 2.5);
    budgetOf(root, 'mira', now).spend(0.25); // the process that replaced it
    budgetOf(root, 'kit', now).spend(1);
    assert.equal(money(sessionSpend(['mira', 'kit'], 1_000_000, seed, root)), 3.75);
    assert.equal(money(lastHourSpend(['mira', 'kit'], 1_000_000, t, root)), 1.75);
    assert.ok(sessionSpend(['mira', 'kit'], 1_000_000, seed, root) >= 3, 'a cap of 3 dollars is reached though the last hour holds less');
    assert.equal(sessionSpend(['mira'], t, seed, root), 0.75, 'a row exactly at the start counts, older ones are another session');
    assert.equal(sessionSpend(['nobody'], 0, seed, root), 0);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('the session total counts a planner call once, and a ledger line cut off by a crash loses only itself', () => {
  const root = tmpRoot();
  try {
    const now = () => 5000, seed = { usd: 0, at: 0 };
    const agent = budgetOf(root, 'mira', now), planner = budgetOf(root, 'mira', now, 'planner-spend.json');
    planner.spend(0.1); agent.spend(0.1); // what Planner does with budget and agentBudget
    assert.equal(money(sessionSpend(['mira'], 0, seed, root)), 0.1);
    fs.appendFileSync(path.join(root, 'agents', 'mira', 'spend.ledger.jsonl'), '{"at":5000,"us');
    agent.spend(0.2);
    assert.equal(money(sessionSpend(['mira'], 0, seed, root)), 0.3);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('a session without a ledger is seeded once from its chat spans, and nothing counts twice', () => {
  const root = tmpRoot();
  try {
    const start = Date.parse('2026-01-01T10:00:00Z');
    trace(root, 'r1', 'mira', [['chat claude-haiku-5-5', start - 1, 9], ['chat claude-haiku-5-5', start, 1], ['chat claude-sonnet-5-6', start + 1000, 2], ['task', start + 1000, 3], ['charter', start + 1000, 3]]);
    trace(root, 'r2', 'kit', [['chat jev-1.16.0', start + 2000, 0.5]]);
    const s = session({ startedAt: new Date(start).toISOString() });
    assert.equal(money(sessionSpend(['mira', 'kit'], start, undefined, root)), 3.5);
    const at = start + 10_000;
    seedSpend(s, root, at);
    assert.equal(money(s.spendSeed!.usd), 3.5);
    assert.match(s.notes.join('\n'), /seeded from the agents' traces since the start: \$3\.50/);
    budgetOf(root, 'mira', () => at + 1000).spend(0.25);
    trace(root, 'r3', 'mira', [['chat claude-haiku-5-5', at + 1000, 0.25]]); // the same call, as traced
    seedSpend(s, root, at + 5000);
    assert.equal(s.notes.length, 1);
    assert.equal(money(sessionSpend(['mira', 'kit'], start, s.spendSeed, root)), 3.75);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('status: the last hour, and when the session cap is reached at that rate', () => {
  const now = Date.parse('2026-01-01T10:00:00');
  const s = session({ startedAt: new Date(now - 2 * 3_600_000).toISOString(), sessionCap: 93 });
  const text = (live: { spent: number; lastHour: number }, over: Session = s) => statusLines(over, { grafana: true, goals: {}, alive: () => true, now, ...live }).join('\n');
  assert.match(text({ spent: 9, lastHour: 7 }), /rate      \$7\.00 in the last hour; at this rate the session cap is reached at 2026-01-01 22:00 \(in 12 h 0 min\)|rate      \$7\.00 in the last hour; at this rate the session cap is reached at 22:00 \(in 12 h 0 min\)/);
  assert.match(text({ spent: 9, lastHour: 0 }), /no estimate/);
  assert.match(text({ spent: 93, lastHour: 7 }), /the session cap is reached$/m);
  // a session 30 minutes old: the sum is of 30 minutes, not of an hour
  assert.match(text({ spent: 3, lastHour: 3 }, { ...s, startedAt: new Date(now - 1_800_000).toISOString(), sessionCap: 9 }), /at 11:00 \(in 1 h 0 min\)/);
});

test('the current goal is read from the newest task request in the model log', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'play-'));
  try {
    const dir = path.join(root, 'traces', '20261220-000001');
    fs.mkdirSync(dir, { recursive: true });
    const req = (from: number, goal: string) => JSON.stringify({ step: 1, request: { from, messages: [{ role: 'user', content: `Charter x.\nYour goal now: ${goal}\nIt counts as done when` }] } });
    fs.writeFileSync(path.join(dir, 'mira.model.jsonl'), [req(0, 'Place 2 burner mining drills'), req(3, 'ignored: a later step of the same task'), req(0, 'Fuel the furnaces')].join('\n') + '\n');
    assert.equal(currentGoal('mira', 0, root), 'Fuel the furnaces');
    assert.equal(currentGoal('kit', 0, root), undefined);
    assert.equal(currentGoal('mira', Date.now() + 60_000, root), undefined, 'a log from before the session is not this session');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('status: server, address, who is online, each agent with its goal, spend against the caps, the Grafana page', () => {
  const s = session({ paused: true, humans: ['Alexa'] });
  const text = statusLines(s, { online: ['Alexa', 'mira'], grafana: false, goals: { mira: 'Fuel the furnaces' }, spent: 0.42, alive: (a) => a.name === 'mira' }).join('\n');
  assert.match(text, /server    play  seed 77  default map settings  port 34300\/udp  bound to 127\.0\.0\.1/);
  assert.match(text, /127\.0\.0\.1:34300/);
  assert.match(text, /PAUSED now/);
  assert.match(text, /online    Alexa \(human\), mira \(agent\)/);
  assert.match(text, /agent     mira .*paused .*goal: Fuel the furnaces/);
  assert.match(text, /agent     kit .*not running .*goal: \(none seen yet\)/);
  assert.match(text, /spend     \$0\.42 of \$3\.00 session cap; agent cap \$1\.00 per hour each/);
  assert.match(text, /http:\/\/127\.0\.0\.1:3030\/d\/swarm-live  \(Grafana not running/);
  assert.match(text, /mode      charter burner-city-2, team board on, Jev shadow off, ownership norm$/m);
  assert.match(statusLines(s, { grafana: true, goals: {}, spent: 0, alive: () => true }).join('\n'), /online    unknown/);
  assert.match(statusLines(session({ capReached: true }), { grafana: true, goals: {}, spent: 3.1, alive: () => true }).join('\n'), /REACHED/);
});

test('status: an agent playing a chain of charters shows its stage; one charter shows none', () => {
  const s = session();
  const text = statusLines(s, { grafana: true, goals: { mira: 'Fuel the furnaces' }, stages: { mira: { stage: 2, of: 2, charter: 'science-line-1' } }, spent: 0, alive: () => true }).join('\n');
  assert.match(text, /agent     mira .*goal: Fuel the furnaces  \[stage 2 of 2: science-line-1\]/);
  assert.doesNotMatch(text.split('\n').find((l) => /^agent     kit/.test(l)) ?? '', /stage/);
});

test('a non-local bind never goes without a game password; the local bind has none', () => {
  const gen = () => 'abc123def456';
  assert.equal(resolvePassword(opts(), {}, gen), '');
  for (const bind of ['lan', '192.168.1.20']) {
    const o = opts(['--bind', bind]);
    assert.equal(resolvePassword(o, {}, gen), 'abc123def456');
    assert.throws(() => resolvePassword(o, {}, () => ''), /no game password/);
    assert.ok(resolvePassword(o, {}).length >= 8, 'the real generator gives a usable password');
  }
  const named = opts(['--bind', 'lan', '--password-env', 'PLAY_PW']);
  assert.equal(resolvePassword(named, { PLAY_PW: ' hunter22 ' }, gen), 'hunter22');
  assert.throws(() => resolvePassword(named, {}, gen), /not set/);
  assert.throws(() => resolvePassword(named, { PLAY_PW: '  ' }, gen), /not set/);
  assert.throws(() => opts(['--password-env', 'bad name']), /environment variable/);
});

test('the player list must be a JSON array of players: anything else is an error, never an empty list', () => {
  assert.deepEqual(parsePlayers('["Alexa","mira"]'), ['Alexa', 'mira']);
  assert.deepEqual(parsePlayers('[]'), []);
  assert.deepEqual(parsePlayers('{}'), []); // an empty Lua table encodes as an object: an empty server
  for (const bad of ['', 'null', 'ok', '{"name":"a"}', '[{"name":"a","x":1,"y":2}]', '[1]']) assert.throws(() => parsePlayers(bad), /player list/, JSON.stringify(bad));
});

test('the start-up grace starts when the watch phase starts, after the server and clients', () => {
  const src = fs.readFileSync(new URL('../../src/play-run.ts', import.meta.url), 'utf8');
  const watchPhase = src.indexOf('// 4. watch');
  assert.ok(watchPhase > 0);
  assert.ok(src.lastIndexOf('watch = newWatch(Date.now(), GRACE_MS)') > watchPhase, 'the grace timer is set in the watch phase');
  assert.ok(src.indexOf('await startClient(') < watchPhase);
});

test('restart policy: after 5 s, doubling for 5 an hour, then every 2 minutes for as long as the session runs (slow tries are not counted), never on stop, cap or a stop of ours', () => {
  const ok = { stopping: false, capReached: false, stoppedByUs: false };
  let h: number[] = [];
  const t0 = 1_000_000;
  const delays: number[] = [];
  for (let i = 0; i < RESTART_MAX_PER_HOUR; i++) {
    const d = restartDecision(h, t0 + i * 60_000, ok);
    assert.equal(d.restart, true);
    if (d.restart) { delays.push(d.delayMs); h = d.history; }
  }
  assert.deepEqual(delays, [5000, 10_000, 20_000, 40_000, 80_000]);
  const sixth = restartDecision(h, t0 + 5 * 60_000, ok);
  assert.deepEqual(sixth, { restart: true, delayMs: RESTART_SLOW_MS, history: h, slow: true });
  assert.equal(RESTART_SLOW_MS, 120_000);
  // the slow tries go on and on, and never grow the history
  let hh = h;
  for (let i = 0; i < 20; i++) { const d = restartDecision(hh, t0 + 6 * 60_000 + i * 120_000, ok); assert.deepEqual(d.restart && [d.slow, d.delayMs], [true, 120_000]); if (d.restart) hh = d.history; }
  assert.deepEqual(hh, h);
  const edge = restartDecision(h, t0 + 3_600_000 - 1, ok); // the first restart is 3599999 ms old: still counted
  assert.equal(edge.restart && edge.slow, true);
  const later = restartDecision(h, t0 + 3_600_000, ok); // exactly an hour old: it no longer counts, fast again
  assert.equal(later.restart && later.slow, false);
  assert.deepEqual(restartDecision([], t0, { ...ok, stopping: true }), { restart: false, why: 'the session is stopping' });
  assert.deepEqual(restartDecision([], t0, { ...ok, capReached: true }), { restart: false, why: 'the spend cap was reached' });
  assert.deepEqual(restartDecision([], t0, { ...ok, stoppedByUs: true }), { restart: false, why: 'it was stopped on purpose' });
});

test('status names a pending retry: client not ready, when the next try is, and the reason', () => {
  const s = session({});
  const now = Date.now();
  s.agents[0].state = 'exited'; s.agents[0].exit = 'code 1';
  s.agents[0].retry = { at: now + 90_000, reason: 'player mira: the game does not answer mouse moves at normal speed after 90 s' };
  const text = statusLines(s, { grafana: false, goals: {}, spent: 0, alive: () => true, now }).join('\n');
  assert.match(text, /agent {5}mira {5}client not ready, next try in 90 s: player mira: the game does not answer mouse moves at normal speed after 90 s/);
  s.agents[0].retry = { at: now + 5000, reason: 'player mira: something else broke' };
  assert.match(statusLines(s, { grafana: false, goals: {}, spent: 0, alive: () => true, now }).join('\n'), /agent {5}mira {5}exited \(code 1\), next try in 5 s: player mira: something else broke/);
  s.agents[0].state = 'running'; // started again: no stale retry line
  assert.doesNotMatch(statusLines(s, { grafana: false, goals: {}, spent: 0, alive: () => true, now }).join('\n'), /next try/);
});

test('the supervisor keeps the failure reason of an exited agent and clears it at the next start', () => {
  const src = fs.readFileSync(new URL('../../src/play-run.ts', import.meta.url), 'utf8');
  assert.match(src, /a\.retry = \{ at: Date\.now\(\) \+ d\.delayMs, reason: lastError \}/);
  assert.match(src, /delete a\.exit; delete a\.retry;/);
});

test('status shows how often an agent was restarted; every play agent is started with --stay', () => {
  const s = session({});
  s.agents[0].restarts = 2;
  assert.match(statusLines(s, { grafana: false, goals: {}, spent: 0, alive: () => true }).join('\n'), /restarted 2 times/);
  s.agents[0].restarts = 1;
  assert.match(statusLines(s, { grafana: false, goals: {}, spent: 0, alive: () => true }).join('\n'), /restarted 1 time(?!s)/);
});

test('a new map forgets the stage of the old one; a saved game keeps it; a session at its spend cap starts no agent', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'seed-')), f = path.join(dir, 'agents', 'a1', 'stage.json');
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, '{}');
  seedAgents({ agents: ['a1'], ownership: 'norm' }, false, dir);
  assert.equal(fs.existsSync(f), true);
  seedAgents({ agents: ['a1'], ownership: 'norm' }, true, dir);
  assert.equal(fs.existsSync(f), false);
  fs.rmSync(dir, { recursive: true, force: true });
  assert.equal(mayStart({ capReached: true }), false);
  assert.equal(mayStart({ capReached: false }), true);
});

test('spend at or over the session cap latches it before the agents start', () => {
  for (const [spent, start] of [[2.99, true], [3, false], [3.01, false]] as const) {
    const s = { capReached: false, sessionCap: 3 };
    capIfSpent(s, spent);
    assert.equal(mayStart(s), start, `spent ${spent}`);
  }
});

test('ownership open: no standing teammate rule, and one left by a saved session is withdrawn; norm adds it once', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'seed-'));
  const active = () => new Rulebook(path.join(dir, 'agents', 'a1', 'rulebook.json')).all().filter((r) => r.state === 'active').map((r) => r.rule);
  seedAgents({ agents: ['a1'], ownership: 'open' }, true, dir);
  assert.deepEqual(active(), []);
  seedAgents({ agents: ['a1'], ownership: 'norm' }, false, dir);
  seedAgents({ agents: ['a1'], ownership: 'norm' }, false, dir);
  assert.deepEqual(active(), [STANDING_RULE]);
  seedAgents({ agents: ['a1'], ownership: 'open' }, false, dir);
  assert.deepEqual(active(), []);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the server is looked at: a good look resets the count, a dead process ends at once, the fifth miss goes on, the sixth ends', () => {
  assert.equal(SERVER_MISSES, 6);
  assert.deepEqual(serverLook(5, true, true), { misses: 0, end: false });
  assert.deepEqual(serverLook(0, false, false), { misses: 1, end: true });
  assert.deepEqual(serverLook(4, false, true), { misses: 5, end: false });
  assert.deepEqual(serverLook(5, false, true), { misses: 6, end: true });
});
