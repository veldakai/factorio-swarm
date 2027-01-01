// Unit tests: ClaudeCliModel, the login and the plan limits against a fake claude program (fake-claude.ts). No real call.
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ClaudeCliModel, askJson, clearTemp, type CliOptions } from '../../src/claude-cli.ts';
import { claudeFor } from '../../src/billing.ts';
import type { TwoModels } from '../../src/two-models.ts';
import { Budget } from '../../src/budget.ts';
import { parseRunArgs } from '../../src/args.ts';
import { ModelError, toolUses, type Message } from '../../src/model.ts';
import { ClaudeLogin, DEFAULT_BILLING, judgeStatus, stripAccount } from '../../../rig/src/claude-login.ts';
import { STRONG_MODEL } from '../../src/defaults.ts';
import { PlanLimit, judgeLimit, markWeek, noteLimit, planLine, readPlan, weekLine } from '../../../rig/src/plan-limit.ts';

const FAKE = fileURLToPath(new URL('./fake-claude.ts', import.meta.url));
const TOOLS = ['look', 'walk'].map((name) => ({ name, description: name, input_schema: { type: 'object', properties: {} } }));
const never = new AbortController().signal;
const use = (name: string, input: object = {}) => ({ type: 'tool_use', name, input });
const text = (t: string) => ({ type: 'text', text: t });

function setup(t: TestContext, script: object, o: Partial<CliOptions> = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-claude-'));
  fs.writeFileSync(path.join(dir, 'script.json'), JSON.stringify(script));
  const base = { PATH: process.env.PATH, HOME: '/home/owner', TMPDIR: process.env.TMPDIR, ANTHROPIC_API_KEY: 'k', ANTHROPIC_PROFILE: 'swarm', ANTHROPIC_AUTH_TOKEN: 't', CLAUDE_CONFIG_DIR: '/owner/config', CLAUDE_CODE_OAUTH_TOKEN: 'x', JEV_API_KEY: 'j' };
  const login = new ClaudeLogin({ configDir: path.join(dir, 'config'), base, command: [process.execPath, FAKE, dir] });
  const limit = new PlanLimit({ file: path.join(dir, 'plan.json'), maxShare: 50 });
  const model = new ClaudeCliModel({ model: 'claude-haiku-5-5', login, limit, ...o });
  t.after(() => { model.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  // No file yet: on a busy machine a program can be ended before it has written its first line.
  const log = (): any[] => (fs.existsSync(path.join(dir, 'log.jsonl')) ? fs.readFileSync(path.join(dir, 'log.jsonl'), 'utf8') : '').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  return { dir, login, limit, model, log, starts: () => log().filter((l) => l.start), requests: () => log().filter((l) => l.request !== undefined) };
}
const ask = (m: ClaudeCliModel, messages: Message[], signal = never, tools = TOOLS) => m.call({ system: 'SYS', tools, messages }, signal);
const results = (content: any[], ...more: any[]): Message => ({ role: 'user', content: [...toolUses(content).map((u) => ({ type: 'tool_result', tool_use_id: u.id, content: `{"did":"${u.name}"}` })), ...more] } as Message);
const kind = (k: string, re?: RegExp) => (e: unknown) => e instanceof ModelError && e.kind === k && (!re || re.test(e.message));
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const until = async (f: () => boolean, ms = 5000) => { for (const end = Date.now() + ms; Date.now() < end;) { if (f()) return true; await new Promise((r) => setTimeout(r, 50)); } return f(); };

test('one process for a conversation: tool calls come back at once, results and a text in the middle go in with the next call', async (t) => {
  const s = setup(t, { answers: [{ content: [{ type: 'thinking', thinking: 'h', signature: 's' }, text('two'), use('look', { a: 1 }), use('walk')] }, { content: [use('look')] }, { content: [text('done')] }, { content: [text('again')] }] });
  const messages: Message[] = [{ role: 'user', content: 'go' }];
  const a = await ask(s.model, messages);
  assert.equal(a.stopReason, 'tool_use');
  assert.deepEqual(a.content.map((b) => b.type), ['thinking', 'text', 'tool_use', 'tool_use']);
  assert.deepEqual(toolUses(a.content).map((u) => u.name), ['look', 'walk'], 'the names are the game\'s own');
  assert.deepEqual(a.usage, { input: 3, output: 20, cacheRead: 700, cacheWrite: 40 });
  messages.push({ role: 'assistant', content: a.content }, results(a.content), { role: 'user', content: 'you are under attack' });
  const b = await ask(s.model, messages);
  messages.push({ role: 'assistant', content: b.content }, results(b.content));
  const c = await ask(s.model, messages);
  assert.equal(c.stopReason, 'end_turn');
  messages.push({ role: 'assistant', content: c.content }, { role: 'user', content: 'go on' });
  assert.equal((await ask(s.model, messages)).content[0]!.text, 'again');
  assert.deepEqual(s.model.stats, { calls: 4, started: 1, replayed: 0 });
  const [, second, third, fourth] = s.requests();
  assert.deepEqual(second.input.results.map((r: any) => r.text), ['{"did":"look"}', '{"did":"walk"}']);
  assert.deepEqual(second.input.texts, ['you are under attack']);
  assert.equal(third.input.texts, undefined);
  assert.deepEqual(fourth.input, [text('go on')]);
});

test('the program is started without settings, built-in tools, keys or personal data', async (t) => {
  const s = setup(t, {});
  await ask(s.model, [{ role: 'user', content: 'go' }]);
  const [{ start, env, account, system, cwdFiles }] = s.starts();
  for (const [f, v] of [['--tools', ''], ['--setting-sources', ''], ['--permission-mode', 'dontAsk'], ['--model', 'claude-haiku-5-5']]) assert.equal(start[start.indexOf(f) + 1], v, f);
  for (const f of ['--strict-mcp-config', '--no-session-persistence', '--disable-slash-commands']) assert.ok(start.includes(f), f);
  assert.ok(!env.some((k: string) => /^ANTHROPIC_|OAUTH|JEV/.test(k)), env.join());
  assert.equal(s.login.env.CLAUDE_SECURESTORAGE_CONFIG_DIR, '/owner/config');
  for (const k of ['CLAUDE_CODE_DISABLE_ENVIRONMENT_INFO', 'CLAUDE_CODE_DISABLE_CURRENT_DATE', 'CLAUDE_CODE_DISABLE_ATTACHMENTS', 'CLAUDE_CODE_DISABLE_CLAUDE_MDS']) assert.ok(env.includes(k), k);
  assert.match(account, /accountUuid/);
  assert.doesNotMatch(account, /owner|Owner/, 'the email address and the names are out before the program reads them');
  assert.equal(system, 'SYS');
  assert.deepEqual(cwdFiles, []);
  const cfg = path.join(s.dir, 'config'), entry = () => JSON.parse(fs.readFileSync(path.join(cfg, '.claude.json'), 'utf8')).oauthAccount;
  assert.equal(stripAccount(cfg, Date.now() + 2 * 3600_000), false, 'an old entry would be fetched again by the next process, address included');
  assert.equal(entry(), undefined);
  await Promise.all([s.login.prepare(), s.login.prepare()]);
  assert.deepEqual(Object.keys(entry()), ['accountUuid', 'profileFetchedAt']);
});

test('a login that could be billed, an API key in the init message and an account that cannot be cleaned stop everything before a request', async (t) => {
  const go = [{ role: 'user', content: 'go' }] as Message[];
  for (const [login, re] of [[{ loggedIn: false }, /not signed in/], [{ loggedIn: true, authMethod: 'oauth_token' }, /not a subscription/], [{ loggedIn: true, authMethod: 'api_key', subscriptionType: 'max' }, /not a subscription/]] as const) {
    const s = setup(t, { login });
    await assert.rejects(ask(s.model, go), kind('auth', re));
    assert.ok(!fs.existsSync(path.join(s.dir, 'log.jsonl')), 'not even started');
  }
  const key = setup(t, { keySource: 'ANTHROPIC_API_KEY', answers: [{ delayMs: 300 }] });
  await assert.rejects(ask(key.model, go), kind('auth', /not the subscription/));
  assert.deepEqual(key.model.pids(), []);
  assert.doesNotMatch((judgeStatus(JSON.stringify({ loggedIn: true, authMethod: 'console', email: 'owner@example.com' })) as { why: string }).why, /owner@/);
  const bare = setup(t, { noAccount: true });
  await assert.rejects(ask(bare.model, go), kind('auth', /email address cannot be kept out/));
  const none = new ClaudeLogin({ configDir: path.join(key.dir, 'gone'), base: { PATH: process.env.PATH }, command: ['/no/such/claude'] });
  await assert.rejects(none.prepare(), /not found/);
});

test('a history that is no continuation starts a new process with the whole history', async (t) => {
  const s = setup(t, { answers: [{ content: [use('look')] }, { content: [use('walk')] }, { content: [text('fresh')] }] });
  const first: Message[] = [{ role: 'user', content: 'go' }];
  const a = await ask(s.model, first);
  const [old] = s.model.pids();
  const pruned: Message[] = [{ role: 'user', content: 'go (shortened)' }, { role: 'assistant', content: a.content }, results(a.content), { role: 'user', content: 'hurry' }];
  const b = await ask(s.model, pruned);
  assert.deepEqual(toolUses(b.content).map((u) => u.name), ['walk']);
  assert.deepEqual(s.model.stats, { calls: 2, started: 2, replayed: 1 });
  assert.ok(await until(() => !alive(old!)), 'the old process is gone');
  assert.deepEqual(s.log().filter((l) => l.replayUser).map((l) => l.replayUser), [[text('go (shortened)')]]);
  assert.equal(s.log().find((l) => l.replay).replay[0].name, 'mcp__g__look');
  assert.deepEqual(s.requests()[1].input.map((x: any) => x.type), ['tool_result', 'text']);
  // a new task: no history, so nothing to replay
  await ask(s.model, [{ role: 'user', content: 'another task' }]);
  assert.deepEqual(s.model.stats, { calls: 3, started: 3, replayed: 1 });
});

test('a side question with other tools leaves the conversation of the task alone', async (t) => {
  const s = setup(t, { answers: [{ content: [use('look')] }, { content: [text('hello')] }, { content: [text('done')] }] });
  const messages: Message[] = [{ role: 'user', content: 'go' }];
  const a = await ask(s.model, messages);
  await ask(s.model, [{ role: 'user', content: 'say hello' }], never, [TOOLS[0]!]);
  assert.equal((await ask(s.model, [...messages, { role: 'assistant', content: a.content }, results(a.content)])).content[0]!.text, 'done');
  assert.deepEqual(s.model.stats, { calls: 3, started: 2, replayed: 0 });
});

test('abort, no answer in time, a cut answer, a program that goes on by itself: no process is left, and the next call works', async (t) => {
  const go = [{ role: 'user', content: 'go' }] as Message[];
  const s = setup(t, { answers: [{ delayMs: 5000 }, { delayMs: 5000 }, { content: [text('half')], stop: 'max_tokens' }, { content: [text('x')], onItsOwn: true }, {}, { content: [text('fine')] }] });
  const ctl = new AbortController();
  setTimeout(() => ctl.abort(), 400);
  await assert.rejects(ask(s.model, go, ctl.signal), kind('aborted'));
  assert.deepEqual(s.model.pids(), []);
  assert.ok(await until(() => s.starts().every((l) => !alive(l.pid))));
  await until(() => s.requests().length >= 1);
  const slow = new ClaudeCliModel({ model: 'm', login: s.login, timeoutMs: 1500 });
  if (s.requests().length < 1) fs.appendFileSync(path.join(s.dir, 'log.jsonl'), '{"request":0}\n');
  await assert.rejects(ask(slow, go), kind('connection', /no answer/));
  assert.equal((await ask(s.model, go)).stopReason, 'max_tokens');
  assert.deepEqual(s.model.pids(), []);
  assert.equal((await ask(s.model, go)).stopReason, 'end_turn');
  assert.ok(await until(() => s.model.pids().length === 0), 'a request nobody asked for ends the program');
  assert.equal((await ask(s.model, go)).content[0]!.text, 'fine');
});

test('errors of the program become model errors the loop knows', async (t) => {
  for (const [error, k] of [['authentication_failed', 'auth'], ['billing_error', 'billing'], ['rate_limit', 'rate_limit'], ['overloaded', 'overloaded'], ['invalid_request', 'bad_request'], ['server_error', 'api'], ['strange', 'unknown']] as const) {
    const s = setup(t, { answers: [{ error }] });
    await assert.rejects(ask(s.model, [{ role: 'user', content: 'go' }]), kind(k));
  }
  const s = setup(t, { dropTool: true, answers: [{ delayMs: 300 }] });
  await assert.rejects(ask(s.model, [{ role: 'user', content: 'go' }]), kind('connection', /1 of the 2 game tools/));
});

test('a typed question: the answer is the JSON of the structured output, in a process of its own', async (t) => {
  const s = setup(t, { answers: [{ content: [use('StructuredOutput', { yes: true })] }] });
  const r = await askJson({ model: 'm', login: s.login, think: false }, { system: 'S', user: 'U', schema: { type: 'object' } }, never);
  assert.deepEqual([r.text, r.stopReason, r.usage.output], ['{"yes":true}', 'end_turn', 20]);
  const [{ start, env, pid }] = s.starts();
  assert.equal(start[start.indexOf('--json-schema') + 1], '{"type":"object"}');
  assert.ok(env.includes('MAX_THINKING_TOKENS'));
  assert.ok(await until(() => !alive(pid)));
});

test('an agent process that is killed takes its claude program with it', async (t) => {
  const s = setup(t, { answers: [{ content: [use('look')] }] });
  const f = path.join(s.dir, 'parent.ts');
  fs.writeFileSync(f, `import { ClaudeCliModel } from '${fileURLToPath(new URL('../../src/claude-cli.ts', import.meta.url))}';
const m = new ClaudeCliModel({ model: 'm', login: { env: ${JSON.stringify(s.login.env)}, command: ${JSON.stringify(s.login.command)}, prepare: async () => {} } });
await m.call({ system: 'S', tools: ${JSON.stringify(TOOLS)}, messages: [{ role: 'user', content: 'go' }] }, new AbortController().signal);
process.kill(process.pid, 'SIGKILL');`);
  fs.mkdirSync(s.login.env.CLAUDE_CONFIG_DIR!, { recursive: true });
  const r = spawnSync(process.execPath, [f], { encoding: 'utf8', timeout: 20_000 });
  assert.equal(r.signal, 'SIGKILL', r.stderr);
  const [{ pid }] = s.starts();
  assert.ok(await until(() => !alive(pid)), 'the program is still running');
});

const HOUR = 3600, NOW = 1_800_000_000_000, sec = NOW / 1000;
const info = (five: number, week: number, o: object = {}) => ({ status: 'allowed', rateLimitType: 'five_hour', resetsAt: sec + HOUR, unifiedWindows: { five_hour: { utilization: five, resetsAt: sec + HOUR, status: 'allowed' }, seven_day: { utilization: week, resetsAt: sec + 50 * HOUR, status: 'allowed' } }, ...o });

test('plan limits: the share of every window stops the agents until its reset; a warning only slows them', () => {
  const s = noteLimit(undefined, info(0.2, 0.4), NOW);
  assert.deepEqual(judgeLimit(s, 50, NOW), { slow: false });
  assert.equal(judgeLimit(s, 20, NOW).stop!.untilMs, NOW + 50 * HOUR * 1000, 'the latest reset counts');
  assert.match(judgeLimit(s, 30, NOW).stop!.reason, /40 % of the week window is used.*up to 30 %.*no calls until/);
  assert.equal(judgeLimit(noteLimit(undefined, info(0.6, 0.1), NOW), 50, NOW + HOUR * 1000).stop, undefined, 'opens by itself at the reset');
  const warned = noteLimit(undefined, { status: 'allowed_warning', rateLimitType: 'seven_day', resetsAt: sec + HOUR }, NOW);
  assert.deepEqual(judgeLimit(warned, 89, NOW), { slow: true });
  assert.match(planLine(warned, 89, NOW), /half pace/);
  assert.deepEqual(judgeLimit(warned, 90, NOW), { slow: false }, 'the owner wants the plan used up');
  assert.doesNotMatch(planLine(warned, 95, NOW), /half pace/);
  assert.match(planLine(s, 50, NOW), /used: 5 h 20 %, week 40 %; agents stop at 50 %/);
});

test('plan limits: a refusal and paid extra usage shut the gate; only a normal answer lifts a refusal, nothing lifts extra usage before the reset', () => {
  const no = noteLimit(undefined, info(0.1, 0.1, { status: 'rejected' }), NOW);
  assert.match(judgeLimit(no, 100, NOW).stop!.reason, /plan limit is reached \(5 h\)/);
  assert.equal(judgeLimit(noteLimit(no, info(0.1, 0.1), NOW), 100, NOW).stop, undefined);
  const paid = noteLimit(undefined, info(0.1, 0.1, { isUsingOverage: true }), NOW);
  assert.match(judgeLimit(paid, 100, NOW).stop!.reason, /paid extra usage/);
  assert.ok(judgeLimit(noteLimit(paid, info(0.1, 0.1), NOW), 100, NOW).stop);
});

test('over the limit no call is made and the loop\'s budget check says until when; near it the pace halves', async (t) => {
  const at = Math.round(Date.now() / 1000) + 600;
  const s = setup(t, { answers: [{ limit: { status: 'allowed', unifiedWindows: { five_hour: { utilization: 0.55, resetsAt: at, status: 'allowed' } } } }] });
  await ask(s.model, [{ role: 'user', content: 'go' }]);
  await assert.rejects(ask(s.model, [{ role: 'user', content: 'more' }]), kind('rate_limit', /55 %/));
  assert.equal(s.requests().length, 1);
  const c = new Budget({ capUsdPerHour: 1, hold: s.limit.hold }).check();
  assert.ok(!c.ok && c.resumeAtMs === at * 1000 && /subscription/.test(c.reason));
  let now = 5_000_000;
  const p = new PlanLimit({ file: path.join(s.dir, 'p2.json'), now: () => now });
  p.answered(); now += 4000;
  assert.equal(p.paceMs(1000), 0);
  p.note({ status: 'allowed_warning', rateLimitType: 'five_hour', resetsAt: now / 1000 + 600 });
  assert.equal(p.paceMs(1000), 5000, 'the time since the last answer and the length of that answer, once more');
});

test('billing: the options of an agent run, and one choice for all models of the run', (t) => {
  const run = (...more: string[]) => parseRunArgs(['a1', '--goal', 'x', ...more]);
  assert.equal(run().billing, undefined, 'absent: runAgentCommand takes the subscription');
  assert.equal(DEFAULT_BILLING, 'subscription');
  assert.deepEqual([run('--billing', 'api').billing, run('--max-share', '80').maxShare], ['api', 80]);
  assert.throws(() => run('--billing', 'x'), /--billing must be/);
  const s = setup(t, {});
  const c = claudeFor({ agent: 'x', billing: 'subscription', maxShare: 50, model: 'claude-haiku-5-5', runtime: s.dir, stay: true, planner: true, login: s.login, limit: s.limit });
  const now = Date.now() / 1000;
  assert.equal(c.hold!(), undefined);
  s.limit.note({ status: 'allowed', usageScopes: { claimed: { usage_scope: 'own', utilization: 0.9, resets_at: now + 600 } } }, STRONG_MODEL);
  assert.equal(c.hold!(), undefined, 'the limit of the stronger model does not stop the agent');
  s.limit.note({ status: 'allowed', usageScopes: { claimed: { usage_scope: 'own', utilization: 0.9, resets_at: now + 600 } } }, 'claude-haiku-5-5');
  assert.match(c.hold!()!.reason, /own limit for claude-haiku-5-5/);
  assert.ok(c.planModel);
  assert.equal(c.reflexes.id, 'claude-haiku-5-5');
  assert.deepEqual(c.lines(), []);
});

const report = (five: number, at = Math.round(Date.now() / 1000) + 600) => ({ status: 'allowed', unifiedWindows: { five_hour: { utilization: five, resetsAt: at, status: 'allowed' } } });
const five = (s: { dir: string }) => readPlan(path.join(s.dir, 'plan.json'))?.windows.five_hour?.utilization;

test('the usage report that follows an answer is kept, also from a one-question process, and the caller does not wait for it', async (t) => {
  const q = { system: 'S', user: 'U', schema: {} };
  const s = setup(t, { answers: [{ content: [text('a')], limitAfter: report(0.2), limitAfterMs: 400 }, { content: [text('b')] }, { content: [text('c')], limitAfter: report(0.4), limitAfterMs: 3000 }] });
  const o = { model: 'claude-haiku-5-5', login: s.login, limit: s.limit };
  assert.equal((await askJson(o, q, never)).text, 'a');
  assert.equal(five(s), undefined, 'the answer came first');
  assert.ok(await until(() => five(s) === 0.2), 'and the report was still taken');
  assert.ok(await until(() => !alive(s.starts()[0].pid), 500), 'then the process is ended at once');
  for (const i of [1, 2]) { // no report, or one that comes too late
    await askJson(o, q, never);
    const from = Date.now(), { pid } = s.starts()[i];
    assert.ok(alive(pid));
    assert.ok(await until(() => !alive(pid), 2500) && Date.now() - from > 700, 'it waits about a second, not longer');
  }
  assert.equal(five(s), 0.2);
});

test('a long process: every rise it reports after an answer counts for the next call', async (t) => {
  const s = setup(t, { answers: [{ content: [text('a')], limitAfter: report(0.49) }, { content: [text('b')], limitAfter: report(0.5) }] });
  const messages: Message[] = [{ role: 'user', content: 'go' }];
  const a = await ask(s.model, messages);
  assert.ok(await until(() => five(s) === 0.49));
  messages.push({ role: 'assistant', content: a.content }, { role: 'user', content: 'on' });
  const b = await ask(s.model, messages);
  assert.ok(await until(() => five(s) === 0.5));
  await assert.rejects(ask(s.model, [...messages, { role: 'assistant', content: b.content }, { role: 'user', content: 'on' }]), kind('rate_limit', /50 %/), 'exactly at the share is a stop');
  assert.equal(s.model.stats.started, 1);
});

test('a limit that some models have to themselves counts for the calls of those models only', () => {
  const at = sec + HOUR, claimed = (utilization: number, o: object = {}) => ({ usageScopes: { claimed: { x1: { utilization, resets_at: at, at_limit: false, ...o } }, others: { x2: { utilization: 0.9, resets_at: at, at_limit: false } } } });
  const s = noteLimit(undefined, info(0.1, 0.1, claimed(0.6)), NOW, 'big');
  assert.match(judgeLimit(s, 60, NOW, 'big').stop!.reason, /^subscription: 60 % of the plan's own limit for big is used.*up to 60 %.*no calls until/);
  for (const [share, now, model] of [[61, NOW, 'big'], [60, NOW, 'small'], [60, NOW, undefined], [60, at * 1000, 'big']] as const) assert.equal(judgeLimit(s, share, now, model).stop, undefined);
  assert.match(planLine(s, 60, NOW), /a limit of models the agents have not used 90 %, own limit of big 60 %; agents stop at 60 %\); no calls to big: 60 %/);
  // another model's answer refreshes the number and does not change whose limit it is; an answer that counts toward none ends it
  const later = noteLimit(s, info(0.1, 0.1, { usageScopes: { others: { x1: { utilization: 0.7, resets_at: at } } } }), NOW, 'small');
  assert.match(judgeLimit(later, 65, NOW, 'big').stop!.reason, /70 %/);
  assert.equal(judgeLimit(noteLimit(later, info(0.1, 0.1, { usageScopes: { others: { x1: { utilization: 0.7, resets_at: at } } } }), NOW, 'big'), 65, NOW, 'big').stop, undefined);
  // refused by the limit of this model alone: the others play on
  const no = noteLimit(undefined, info(0.1, 0.1, { status: 'rejected', ...claimed(1, { at_limit: true }) }), NOW, 'big');
  assert.match(judgeLimit(no, 100, NOW, 'big').stop!.reason, /own limit for big is reached/);
  assert.equal(judgeLimit(no, 100, NOW, 'small').stop, undefined);
  // claimed as one entry with its id, and without one
  for (const id of [{ usage_scope: 'x9' }, {}]) assert.ok(judgeLimit(noteLimit(undefined, info(0, 0, { usageScopes: { claimed: { ...id, utilization: 0.5, resets_at: at } } }), NOW, 'big'), 50, NOW, 'big').stop);
});

test('a scope that is null, or no object, is skipped and the rest of the report still counts', () => {
  const at = sec + HOUR, scope = { utilization: 0.6, resets_at: at };
  const odd = (usageScopes: unknown) => noteLimit(undefined, info(0.1, 0.52, { usageScopes: usageScopes as never }), NOW, 'big');
  const s = odd({ claimed: { x0: null, x1: scope }, others: { x2: null, x3: 7, x4: 'full', x5: scope } });
  assert.deepEqual(Object.keys(s.scopes!).sort(), ['x1', 'x5']);
  assert.equal(s.scopeOf!.big, 'x1');
  for (const none of [{ claimed: null, others: null }, { claimed: { x1: null } }, { claimed: 3, others: [null] }, null]) {
    const r = odd(none);
    assert.equal(r.windows.seven_day!.utilization, 0.52);
    assert.equal(r.scopes, undefined);
  }
});

test('the week since the start of the session: whole percentages of two reports, and a reset in between is said', () => {
  const s0 = noteLimit(undefined, info(0.1, 0.52), NOW), from = markWeek(s0);
  assert.match(weekLine(from, noteLimit(s0, info(0.2, 0.55), NOW + 60_000), NOW + 60_000), /^week: 52 % at \d\d:\d\d, now 55 %: 3 % since then \(report of \d\d:\d\d; your own use is in it\)$/);
  const next = noteLimit(s0, { status: 'allowed', unifiedWindows: { seven_day: { utilization: 0.02, resetsAt: sec + 218 * HOUR } } }, NOW);
  assert.match(weekLine(from, next, NOW), /reset since .*; 2 % of the new week used/);
  assert.equal(weekLine(undefined, s0, NOW), 'week: no report of the agents yet');
});

test('temporary directories: the next start of an agent removes those of its killed runs, no others', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-tmp-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const gone = spawnSync(process.execPath, ['-e', '']).pid;
  const mine = `swarm-claude-kit-${gone}-AbC123`, others = [`swarm-claude-kit-${process.pid}-AbC123`, `swarm-claude-kit-2-${gone}-AbC123`, `swarm-claude-mira-${gone}-AbC123`, 'swarm-claude-AbC123', `swarm-claude-kit-${gone}-AbC123-notes`];
  for (const d of [mine, ...others]) fs.mkdirSync(path.join(root, d, 'work'), { recursive: true });
  assert.deepEqual(clearTemp('kit', root), [mine]);
  assert.deepEqual(fs.readdirSync(root).sort(), [...others].sort());
  // the names a running conversation really uses, and none left after it
  const s = setup(t, {}, { agent: 'fake-kit' }), left = () => fs.readdirSync(os.tmpdir()).filter((d) => d.startsWith(`swarm-claude-fake-kit-${process.pid}-`));
  await ask(s.model, [{ role: 'user', content: 'go' }]);
  assert.equal(left().length, 1);
  assert.deepEqual(clearTemp('fake-kit'), []);
  s.model.close();
  assert.deepEqual(left(), []);
});

test('billing: the effort setting changes the next task\'s process, a bad value falls back, and pace still lowers it', async (t) => {
  const s = setup(t, { answers: Array.from({ length: 4 }, () => ({ content: [text('ok')] })) });
  const put = (dir: string, text_: string) => { fs.mkdirSync(path.join(s.dir, dir), { recursive: true }); fs.writeFileSync(path.join(s.dir, dir, 'settings.json'), text_); };
  const planState = path.join(s.dir, 'pace-plan.json');
  const c = claudeFor({ agent: 'x', billing: 'subscription', maxShare: 95, model: 'claude-haiku-5-5', runtime: s.dir, stay: true, gameDir: s.dir, planState, login: s.login, limit: s.limit });
  t.after(() => c.close());
  const model = c.model as TwoModels;
  const task = async (goal: string) => { model.begin(goal); await model.call({ system: 'SYS', tools: TOOLS, messages: [{ role: 'user', content: goal }] }, never); };
  const efforts = () => s.starts().map((l) => l.start[l.start.indexOf('--effort') + 1]);
  put('effort', '{"everyday":"high"}');
  await task('one');
  put('effort', '{"everyday":"huge"}');
  await task('two');
  put('effort', '{"everyday":"max"}');
  fs.writeFileSync(planState, JSON.stringify({ windows: { five_hour: { utilization: 0.95, resetsAt: Math.round(Date.now() / 1000) + 3 * 3600 } }, at: Date.now() }));
  await task('three');
  assert.equal(model.pace.level, 2);
  assert.deepEqual(efforts(), ['high', 'medium', 'low']);
});
