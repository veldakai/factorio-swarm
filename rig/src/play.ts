// swarm play: the plan of a play session (a human and AI agents on one map): options, the processes and environments it
// starts, the checks before it starts anything, the session file, teardown and the status text. Pure where it can be;
// the supervisor that runs it is play-run.ts. No secret is ever printed: environments are shown by variable name only.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { APP, DYLIB, ROOT, RUNTIME, readJson, requireName, serverDir, validName, writeJson } from './paths.ts';
import { randomBytes } from 'node:crypto';
import { isRunning, parseArgs, flag } from './proc.ts';
import { AGENT_ENV_BLOCKED } from './eval/milestone.ts';
import { claudeEnv, DEFAULT_BILLING, loginStatus, parseBilling, type Billing, type LoginStatus } from './claude-login.ts';
import { DEFAULT_MAX_SHARE, judgeLimit, parseMaxShare, paceLine, planLine, readPlan, weekLine, type PlanMark, type PlanState } from './plan-limit.ts';

export const HANDLES = ['mira', 'kit', 'juno', 'otto'];
export const MAX_AGENTS = HANDLES.length;
export const PLAY_MODEL = 'claude-haiku-5-5';
export const DEFAULT_CHARTER = 'burner-city-2';
export const PLANNER_CHARTER = 'starter-intent';
export const PLAYBOOKS = ['burner-city'];
export const DEFAULT_AGENT_CAP = 1; // USD per agent per hour (the agent's own rolling cap)
export const DEFAULT_SESSION_CAP = 3; // USD for the whole session, all agents together
export const GAME_VERSION = '2.1.28';
export const GRAFANA = 'http://127.0.0.1:3030';
export const LIVE_PAGE = GRAFANA + '/d/swarm-live';
/** The same list as agent/src/jev.ts (a test keeps them equal); rig/ must not import the SDK that file reaches. */
export const JEV_KEY_VARS = ['JEV_API_KEY_FACTORIO', 'TYPESAFE_API_KEY', 'JEV_API_KEY'];
/** The in-game name of an owner: letters, digits, - and _. */
export const HUMAN_RE = /^[A-Za-z0-9_-]{1,40}$/;

export type Bind = { mode: 'local' | 'lan' | 'address'; address: string };
export type PlayOpts = {
  name: string; owners: string[]; agents: string[]; seed?: number; bind: Bind; autoPause: boolean;
  charter: string; planner: boolean; model: string; agentCap: number; sessionCap: number; /** USD per hour and agent for the stronger model (--strong-cap); 0: Haiku only; absent: the agent's own default. */ strongCap?: number;
  /** Stream the session: clients in a capturable profile and the stream control server (docs/streaming.md). */ stream: boolean; /** Client profile with --stream: watch (cheap, default) or stream (full quality). */ streamProfile: 'watch' | 'stream';
  jev: boolean; team: boolean; /** How agents treat others' builds (--ownership, docs/team.md); default norm. */ ownership: 'open' | 'norm'; playbooks: string[]; maxSteps: number; size: string; dryRun: boolean;
  /** Who pays for the Claude calls (--billing); absent in sessions saved by older code: the default. */ billing?: Billing;
  /** The agents stop at this percentage of a subscription window (--max-share). */ maxShare?: number;
  /** --pick-map: how many random seeds to try when the map is hard (operator only; never reaches an agent). */ pickMap?: number;
  /** Name of the environment variable that holds the game password for a non-local bind (else one is generated). */ passwordEnv?: string;
};

export const USAGE = 'usage: swarm play start --owner YOUR_INGAME_NAME [--name play] [--agents 2|name,name] [--seed N | --pick-map [N]] [--bind local|lan|IPV4]\n'
  + '       [--no-auto-pause] [--planner] [--charter NAME] [--playbook NAME]... [--model ID] [--agent-cap USD_PER_HOUR] [--session-cap USD] [--strong-cap USD_PER_HOUR]\n'
  + '       [--billing subscription|api] [--max-share PERCENT]  (Claude calls on your Claude subscription, the default, or on API credits)\n'
  + '       [--max-steps N] [--no-jev] [--no-team] [--ownership open|norm] [--dry-run]\n       [--stream [--stream-profile watch|stream]]  (clients in a capturable profile and the stream control server: docs/streaming.md)\n       [--password-env VAR]  (a non-local bind always has a game password: from VAR, else generated and printed once)\n       swarm play status [--name play]\n       swarm play stop [--name play]\n       swarm play reload [--name play] [--to HASH] [--agents name,name] [--remove NAME] [--stream | --no-stream]  (new agent and supervisor code, same server, clients and map; HASH from candidate;\n           --agents is the whole new list: a new name gets a client and an agent; a playing one is\n           left out only when --remove names it, which also works alone)\n       swarm play order [--name play] AGENT TEXT... [--add] [--alarms "X1,Y1,X2,Y2[;..."]] | order --draw TEXT... | orders | unorder ID\n       swarm play zone [--name play] [on | off | AGENT "x -150..-40, y > 100" | AGENT off]\n       swarm play role [--name play] [AGENT combat|off]\n       swarm play candidate [--name play] [--without ITEM ...]\n       swarm play map --seed N [--seeds N,N,N]  (the map report of those seeds, no session)';

export function parseBind(s: string | undefined): Bind {
  if (s === undefined || s === 'local') return { mode: 'local', address: '127.0.0.1' };
  if (s === 'lan') return { mode: 'lan', address: '0.0.0.0' };
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s);
  if (!m || m.slice(1).some((o) => Number(o) > 255)) throw new Error('--bind must be local, lan or an IPv4 address such as 192.168.1.20');
  return { mode: 'address', address: s };
}

/** --agents 2 (the first two handles) or --agents ada,bob (your names; they become the in-game handles). */
export function parseAgents(s: string | undefined): string[] {
  if (s === undefined) return HANDLES.slice(0, 2);
  if (/^\d+$/.test(s)) {
    if (Number(s) < 1 || Number(s) > MAX_AGENTS) throw new Error(`--agents must be 1 to ${MAX_AGENTS}, or a list of names`);
    return HANDLES.slice(0, Number(s));
  }
  const list = s.split(',').map((x) => x.trim());
  if (list.length > MAX_AGENTS) throw new Error(`give 1 to ${MAX_AGENTS} agents`);
  for (const n of list) requireName('agent', n);
  if (new Set(list).size !== list.length) throw new Error('an agent name is given twice');
  return list;
}

/** New limits given to swarm play reload; what is not given stays as the session has it. */
export type Caps = { agentCap?: number; sessionCap?: number; strongCap?: number; maxShare?: number };
export function parseCaps(rest: string[]): Caps {
  const a = parseArgs(rest, RELOAD_BOOLS), out: Caps = {};
  for (const [f, k] of [['agent-cap', 'agentCap'], ['session-cap', 'sessionCap'], ['strong-cap', 'strongCap']] as const) { const v = flag(a, f); if (v !== undefined) out[k] = dollars('--' + f, v, 0); }
  const share = flag(a, 'max-share');
  if (share !== undefined) out.maxShare = parseMaxShare(share);
  return out;
}
/** The session with new limits: its options (what the agents are started with) and what status prints. A session stopped at its old limit may run on. */
export function withCaps(s: Session, c: Caps): Session {
  if (!s.opts || !Object.keys(c).length) return s;
  return { ...s, opts: { ...s.opts, ...c }, agentCap: c.agentCap ?? s.agentCap, sessionCap: c.sessionCap ?? s.sessionCap, capReached: c.sessionCap !== undefined && c.sessionCap > s.sessionCap ? false : s.capReached };
}
const dollars = (what: string, v: string | undefined, dflt: number): number => {
  const n = Number(v ?? dflt);
  if (!Number.isFinite(n) || n < 0) throw new Error(`${what} must be dollars, 0 or more`);
  return n;
};

/** Options of swarm play start. The owner is required and never guessed. */
export function parsePlayStart(rest: string[]): PlayOpts {
  // --playbook may repeat, so take those out before the one-value-per-flag parse.
  const named: string[] = [];
  const others: string[] = [];
  let pickMap: number | undefined;
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === '--pick-map') { // optional count: --pick-map [N]
      const n = /^\d+$/.test(rest[i + 1] ?? '') ? Number(rest[++i]) : 3;
      if (n < 1 || n > 6) throw new Error('--pick-map N: 1 to 6 tries (default 3)');
      pickMap = n; continue;
    }
    if (rest[i] !== '--playbook') { others.push(rest[i]); continue; }
    const n = rest[++i];
    if (n === undefined || n.startsWith('-') || !validName(n)) throw new Error('--playbook needs a playbook name such as burner-power');
    const file = path.join(ROOT, 'playbooks', n + '.md');
    if (!fs.existsSync(file)) throw new Error(`--playbook ${n}: no such playbook, the file ${file} does not exist`);
    if (!named.includes(n)) named.push(n);
  }
  const a = parseArgs(others, ['no-auto-pause', 'planner', 'no-jev', 'no-team', 'dry-run', 'stream']);
  if (a.pos.length) throw new Error(USAGE);
  const passwordEnv = flag(a, 'password-env');
  if (passwordEnv !== undefined && !/^[A-Z_][A-Z0-9_]*$/i.test(passwordEnv)) throw new Error('--password-env names an environment variable, such as PLAY_PASSWORD');
  const ownerArg = flag(a, 'owner');
  if (!ownerArg) throw new Error('--owner is required: your in-game name (Factorio, top right of the main menu). It is not guessed.\n' + USAGE);
  const owners = ownerArg.split(',').map((x) => x.trim()).filter(Boolean);
  if (!owners.length) throw new Error('--owner needs a name');
  for (const o of owners) if (!HUMAN_RE.test(o)) throw new Error(`--owner ${JSON.stringify(o)}: letters, digits, - and _ only (up to 40)`);
  const name = requireName('play session', flag(a, 'name') ?? 'play');
  const agents = parseAgents(flag(a, 'agents'));
  for (const o of owners) if (agents.some((n) => n.toLowerCase() === o.toLowerCase())) throw new Error(`the owner name ${o} is also an agent name`);
  const seed = flag(a, 'seed');
  if (seed !== undefined && !(/^\d+$/.test(seed) && Number(seed) <= 4294967295)) throw new Error('--seed must be a whole number, 0 to 4294967295');
  if (pickMap !== undefined && seed !== undefined) throw new Error('--pick-map picks a random seed itself: it contradicts --seed (use one of them)');
  const planner = a.flags.planner === true;
  const charter = flag(a, 'charter') ?? (planner ? PLANNER_CHARTER : DEFAULT_CHARTER);
  if (!validName(charter)) throw new Error('--charter must be a charter name such as burner-city-2');
  const ownership = flag(a, 'ownership') ?? 'norm';
  if (ownership !== 'open' && ownership !== 'norm') throw new Error('--ownership must be open or norm');
  const streamProfile = flag(a, 'stream-profile') ?? 'watch';
  if (streamProfile !== 'watch' && streamProfile !== 'stream') throw new Error('--stream-profile must be watch or stream');
  if (a.flags['stream'] !== true && flag(a, 'stream-profile') !== undefined) throw new Error('--stream-profile needs --stream');
  const maxSteps = Number(flag(a, 'max-steps') ?? 50);
  if (!Number.isInteger(maxSteps) || maxSteps < 1) throw new Error('--max-steps must be a whole number, 1 or more');
  return {
    name, owners, agents, ...(seed !== undefined ? { seed: Number(seed) } : {}), bind: parseBind(flag(a, 'bind')), autoPause: a.flags['no-auto-pause'] !== true,
    charter, planner, model: flag(a, 'model') ?? PLAY_MODEL, agentCap: dollars('--agent-cap', flag(a, 'agent-cap'), DEFAULT_AGENT_CAP), sessionCap: dollars('--session-cap', flag(a, 'session-cap'), DEFAULT_SESSION_CAP), ...(flag(a, 'strong-cap') !== undefined ? { strongCap: dollars('--strong-cap', flag(a, 'strong-cap'), 0) } : {}),
    stream: a.flags['stream'] === true, streamProfile, jev: a.flags['no-jev'] !== true, team: a.flags['no-team'] !== true, ownership, playbooks: named.length ? named : PLAYBOOKS, maxSteps, billing: parseBilling(flag(a, 'billing')), maxShare: parseMaxShare(flag(a, 'max-share')), size: '1280x720', dryRun: a.flags['dry-run'] === true, ...(passwordEnv ? { passwordEnv } : {}), ...(pickMap !== undefined ? { pickMap } : {}),
  };
}

/** The first Jev key variable that holds a value, by the order the agent itself uses; undefined when none does. */
export const jevVarIn = (env: Record<string, string | undefined>): string | undefined => JEV_KEY_VARS.find((k) => (env[k] ?? '').trim());

export type AgentPlan = { name: string; argv: string[]; env: Record<string, string>; envNames: string[]; shadowJev: boolean };

export const billingOf = (o: Pick<PlayOpts, 'billing'> | undefined): Billing => o?.billing ?? DEFAULT_BILLING;

/** Arguments of swarm agent run for one agent (after the script path). */
export function agentArgs(o: PlayOpts, name: string, shadowJev: boolean): string[] {
  return ['agent', 'run', name, '--charter', o.charter, ...(o.planner ? ['--planner'] : []), '--stay', ...(o.team && !o.planner ? ['--team'] : []), ...(o.ownership !== 'norm' ? ['--ownership', o.ownership] : []), '--model', o.model, '--cap', String(o.agentCap), ...(o.strongCap !== undefined ? ['--strong-cap', String(o.strongCap)] : []), '--max-steps', String(o.maxSteps), '--billing', billingOf(o), ...(billingOf(o) === 'subscription' ? ['--max-share', String(o.maxShare ?? DEFAULT_MAX_SHARE)] : []),
    ...o.playbooks.flatMap((p) => ['--playbook', p]), ...o.owners.flatMap((w) => ['--owner', w]), ...(shadowJev ? ['--shadow-jev'] : [])];
}

/**
 * The environment of one agent process: the operator's own, without RCON and test-root settings and without any Jev key but the one
 * that wins, plus the board name. On the subscription nothing of the API gets through: no key, no profile, no token. With --billing api the
 * API profile is added (this child only: never exported, never written to a file, never put in the supervisor's own environment). The key comes only from the environment of this command; no file is read.
 */
export function agentEnv(o: PlayOpts, base: Record<string, string | undefined>, jevVar: string | undefined): Record<string, string> {
  const env: Record<string, string> = {}, api = billingOf(o) === 'api';
  for (const [k, v] of Object.entries(base)) {
    if (!api && k.startsWith('ANTHROPIC_')) continue;
    if (v === undefined || AGENT_ENV_BLOCKED.test(k) || k === 'ANTHROPIC_PROFILE' || k === 'FSWARM_BOARD' || k === 'FSWARM_AGENTS' || k === 'FSWARM_TEST_HOLD_DONE') continue;
    if (JEV_KEY_VARS.includes(k) && !(o.jev && k === jevVar)) continue;
    env[k] = v;
  }
  if (api) env.ANTHROPIC_PROFILE = 'swarm';
  if (o.team) env.FSWARM_BOARD = o.name;
  env.FSWARM_AGENTS = o.agents.join(','); // the session's agents: any other player, whatever client directories exist, is a human
  return env;
}

export function buildAgents(o: PlayOpts, base: Record<string, string | undefined>): AgentPlan[] {
  const jevVar = o.jev ? jevVarIn(base) : undefined;
  return o.agents.map((name) => {
    const env = agentEnv(o, base, jevVar);
    const added = [...(billingOf(o) === 'api' ? ['ANTHROPIC_PROFILE'] : []), 'FSWARM_AGENTS', ...(o.team ? ['FSWARM_BOARD'] : []), ...(jevVar ? [jevVar] : [])];
    return { name, argv: [path.join(ROOT, 'rig/src/cli.ts'), ...agentArgs(o, name, jevVar !== undefined)], env, envNames: added, shadowJev: jevVar !== undefined };
  });
}

/** One printable line for an agent process: the variables it gets by name (never the values) and its command. */
export const describeAgent = (p: AgentPlan): string => `env ${p.envNames.join(' ')} node ${p.argv.map((x, i) => (i === 0 ? path.relative(ROOT, x) : x)).join(' ')}`;

/** Values that must never be printed or logged: the Jev key and anything whose variable name says key, token, secret or password. */
export function secretValues(env: Record<string, string | undefined>): string[] {
  return Object.entries(env).filter(([k, v]) => v && v.trim().length >= 8 && (JEV_KEY_VARS.includes(k) || /(KEY|TOKEN|SECRET|PASSWORD)/i.test(k))).map(([, v]) => v!.trim());
}
export const scrub = (text: string, secrets: string[]): string => secrets.reduce((t, s) => t.split(s).join('<hidden>'), text);

/** The game password: none on the local bind; always one on any other bind (from the named variable, else generated). */
export function resolvePassword(o: PlayOpts, env: Record<string, string | undefined>, generate: () => string = () => randomBytes(6).toString('hex')): string {
  if (o.bind.mode === 'local') return '';
  if (o.passwordEnv) {
    const v = (env[o.passwordEnv] ?? '').trim();
    if (!v) throw new Error(`--password-env ${o.passwordEnv}: that variable is not set in this shell`);
    return v;
  }
  const g = generate();
  if (!g) throw new Error('no game password could be generated');
  return g;
}

// ----- addresses -----
export function lanAddresses(nets: ReturnType<typeof os.networkInterfaces> = os.networkInterfaces()): string[] {
  return Object.values(nets).flatMap((l) => l ?? []).filter((n) => n.family === 'IPv4' && !n.internal).map((n) => n.address);
}

/** What to type in Multiplayer, Connect to address. */
export function joinLines(bind: Bind, port: number, lan: string[] = lanAddresses(), password = false): string[] {
  const l = ['Factorio: Multiplayer > Connect to address, type:'];
  if (bind.mode === 'local') l.push(`  127.0.0.1:${port}     (this Mac only; --bind lan opens it to your network)`);
  else if (bind.mode === 'lan') {
    l.push(`  127.0.0.1:${port}     (this Mac)`);
    for (const a of lan) l.push(`  ${a}:${port}     (another machine on your network)`);
  } else l.push(`  ${bind.address}:${port}`);
  l.push((password ? 'A game password is needed (printed once when the session started; ask for it with --password-env to choose your own). ' : 'No password. ') + 'Your game must be version ' + GAME_VERSION + ' with Space Age on (another version or a missing expansion is refused when you connect).');
  if (bind.mode !== 'local') l.push('The server does no account check: the password is the only gate, so anyone who has it can join under any name.');
  return l;
}

// ----- checks before anything starts -----
export type Check = { name: string; ok: boolean; detail: string; warn?: boolean };
export type CheckDeps = {
  env: Record<string, string | undefined>; exists: (p: string) => boolean; version: () => string | undefined; availableGb: () => number; load: () => number; cores: number;
  freePorts: () => Promise<{ port: number; rconPort: number }>; serverExists: (name: string) => boolean;
  clientRunning: (name: string) => boolean; listModels: (env: Record<string, string>) => Promise<string>; /** Asks the claude program about its login (no model call). */ claudeLogin?: () => Promise<LoginStatus>; /** What the agents last heard about the plan's limits. */ plan?: () => PlanState | undefined; grafana: () => Promise<boolean>; sessionRunning: (name: string) => boolean;
};

/** What the agents are allowed of the plan now; a warning when that means a stop. */
export function planCheck(o: PlayOpts, plan: PlanState | undefined, now = Date.now()): Check {
  const share = o.maxShare ?? DEFAULT_MAX_SHARE;
  return { name: 'claude plan', ok: true, warn: true, detail: planLine(plan, share, now) + (judgeLimit(plan, share, now, o.model).stop ? ': the agents will only stand and wait; give a higher --max-share to let them play' : '') };
}

/** Whether the agents of a session with these options can call Claude from this environment. No model call. */
export async function claudeChecks(o: PlayOpts, d: Pick<CheckDeps, 'env' | 'listModels' | 'claudeLogin' | 'plan'>): Promise<Check[]> {
  if (billingOf(o) === 'subscription') {
    const s = await (d.claudeLogin?.() ?? Promise.resolve<LoginStatus>({ ok: false, why: 'the claude login was not checked' }));
    return [{ name: 'claude login', ok: s.ok, detail: s.ok ? `subscription (${s.plan}): the agents' calls are not billed` : s.why }, planCheck(o, d.plan?.())];
  }
  try {
    await d.listModels(agentEnv(o, d.env, undefined));
    return [{ name: 'claude api', ok: true, detail: 'API credits: profile swarm answered a models list call (free)' }];
  } catch (e) {
    return [{ name: 'claude api', ok: false, detail: scrub(`profile swarm did not answer: ${(e as Error).message.split('\n')[0].slice(0, 160)}; run: ant auth login --profile swarm`, secretValues(d.env)) }];
  }
}

/** Before a reload: the login check as a line, from the environment the new agents inherit. Throws when they would have no login. (The reload command prints the plan itself.) */
export async function reloadChecks(o: PlayOpts, d: Pick<CheckDeps, 'env' | 'listModels' | 'claudeLogin' | 'plan'>): Promise<string[]> {
  const checks = await claudeChecks(o, d), bad = checks.find((c) => !c.ok);
  if (!bad) return checks.filter((c) => !c.warn).map((c) => `${c.name}: ${c.detail}`);
  const where = billingOf(o) === 'subscription' ? `; the agents use the login of the environment the session was started in (${d.env.CLAUDE_CONFIG_DIR ? `CLAUDE_CONFIG_DIR=${d.env.CLAUDE_CONFIG_DIR}` : 'CLAUDE_CONFIG_DIR not set, so ~/.claude'}): sign in there, or stop the session and start it from a shell where the login works` : '';
  throw new Error(`the new agents would have no Claude login: ${bad.detail}${where}`);
}

export async function runChecks(o: PlayOpts, d: CheckDeps, preflight: (x: { availableGb: number; load: number; cores: number; newClients: number }) => string | undefined): Promise<Check[]> {
  const out: Check[] = [];
  const add = (name: string, ok: boolean, detail: string, warn = false) => out.push({ name, ok, detail, ...(warn ? { warn } : {}) });
  const v = d.version();
  add('game', v === GAME_VERSION, v ? `Factorio ${v}${v === GAME_VERSION ? '' : ` (this rig is verified on ${GAME_VERSION})`}` : `no game at ${APP} (run: swarm setup)`);
  const sa = d.exists(path.join(APP, 'Contents/data/space-age'));
  add('space age', sa, sa ? 'the Space Age data is in the game copy' : 'no Space Age data in the game copy');
  add('bridge', d.exists(DYLIB), d.exists(DYLIB) ? 'built' : 'missing (run: swarm setup)');
  const running = d.sessionRunning(o.name);
  add('session', !running, running ? `play session ${o.name} is already running (swarm play status / stop)` : `no session named ${o.name} is running`);
  const busy = o.agents.filter((n) => d.clientRunning(n));
  add('clients', busy.length === 0, busy.length ? `client ${busy.join(', ')} is already running: another session or test uses it (pick other names with --agents)` : `${o.agents.join(', ')} are free`);
  const why = preflight({ availableGb: d.availableGb(), load: d.load(), cores: d.cores, newClients: o.agents.length });
  add('memory', why === undefined, why ?? `${d.availableGb().toFixed(1)} GB free for ${o.agents.length} ${o.stream ? o.streamProfile : 'background'} client(s) (about ${o.stream && o.streamProfile === 'stream' ? '4.9' : '1.8'} GB each), load ${d.load().toFixed(1)} on ${d.cores} cores`);
  if (d.serverExists(o.name)) add('server', true, `server ${o.name} exists and is reused`);
  else {
    try { const p = await d.freePorts(); add('server', true, `new server ${o.name}: game port ${p.port}/udp and rcon ${p.rconPort}/tcp are free`); } catch (e) { add('server', false, (e as Error).message); }
  }
  for (const f of [path.join(ROOT, 'charters', o.charter + '.json'), ...o.playbooks.map((p) => path.join(ROOT, 'playbooks', p + '.md'))]) add(path.basename(f), d.exists(f), d.exists(f) ? 'found' : `missing: ${f}`);
  const key = jevVarIn(d.env);
  if (!o.jev) add('jev', true, 'off (--no-jev): nothing is sent to Jev', true);
  else if (key) add('jev', true, `shadow mode on, key variable ${key} is set (value not shown): the chat lines the agents hear are also sent to TypeSafe`, true);
  else add('jev', true, `shadow mode off: none of ${JEV_KEY_VARS.join(', ')} is set in this shell (docs/play.md says how to load it)`, true);
  out.push(...await claudeChecks(o, d));
  add('grafana', true, (await d.grafana()) ? `up: ${LIVE_PAGE}` : 'not running: start it with swarm obs up to watch the agents (the game works without it)', true);
  return out;
}

export const formatChecks = (cs: Check[]): string[] => cs.map((c) => `${c.ok ? (c.warn ? 'note' : 'ok  ') : 'FAIL'}  ${c.name}: ${c.detail}`);

/** The real dependencies of the checks (available memory is filled in by play-run: it needs vm_stat). */
export function realCheckDeps(env: Record<string, string | undefined>, availableGb: () => number, freePorts: CheckDeps['freePorts'], clientRunning: CheckDeps['clientRunning']): CheckDeps {
  return {
    env, availableGb, freePorts, clientRunning,
    exists: (p) => fs.existsSync(p),
    version: () => readJson<{ version?: string }>(path.join(APP, 'Contents/data/base/info.json'))?.version,
    load: () => os.loadavg()[0], cores: os.cpus().length,
    serverExists: (n) => fs.existsSync(path.join(serverDir(n), 'server.json')),
    listModels: (e) => new Promise((resolve, reject) => execFile('ant', ['models', 'list', '--limit', '1'], { env: e, timeout: 20_000, maxBuffer: 1 << 20 }, (err, out, errOut) => (err ? reject(new Error((errOut || err.message).trim())) : resolve(out)))),
    claudeLogin: async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-login-'));
      try { return await loginStatus(claudeEnv(env, dir)); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
    },
    plan: () => readPlan(),
    grafana: async () => { try { return (await fetch(GRAFANA + '/api/health', { signal: AbortSignal.timeout(1500) })).ok; } catch { return false; } },
    sessionRunning: (n) => { const s = readSession(n); return !!s && sessionAlive(s); },
  };
}

// ----- the session file: what status and stop read -----
export type SessionAgent = { name: string; pid?: number; state: 'starting' | 'running' | 'exited' | 'stopped'; exit?: string; /** Times the supervisor started this agent's process again after it exited. */ restarts?: number;
  /** Set while a restart is pending (not saved as a promise across a reload: the new supervisor starts the agent at once): when it fires and the last "swarm:" line the exit printed. */ retry?: { at: number; reason: string };
  /** Its model calls fail: since when, the last failure and its error. stale: said by a process that ended; kept briefly so that the restarted one keeps the "since". */
  modelDown?: { since: number; at: number; error: string; stale?: boolean } };

/** How long after its last failure an ended process's outage still counts as the same one. */
export const SAME_OUTAGE_MS = 5 * 60_000;
/** Applies what an agent printed about its model (agent/src/turn.ts) to its entry; true when the entry changed. */
export function modelLines(a: SessionAgent, text: string, now = Date.now()): boolean {
  let changed = false;
  for (const m of text.matchAll(/^swarm-model (up|down (\{.*\}))\s*$/gm)) {
    changed = true;
    if (!m[2]) { delete a.modelDown; continue; }
    let error = '?';
    try { error = String(JSON.parse(m[2]).error); } catch { /* the line still says down */ }
    const prev = a.modelDown && (!a.modelDown.stale || now - a.modelDown.at < SAME_OUTAGE_MS) ? a.modelDown : undefined;
    a.modelDown = { since: prev?.since ?? now, at: now, error };
  }
  return changed;
}

// ----- clients that were lost: started again -----
/** A client of this session that stopped running. down: it has not been started again yet. owed: its agent waits for it. */
export type ClientLoss = { down: boolean; since: number; tries: number; nextAt: number; error?: string; backAt?: number; owed: boolean; /** A client that is being added (reload --agents): one try, then the agent is dropped. */ added?: boolean };
export const CLIENT_DELAYS_MS = [5000, 15_000, 30_000, 60_000];
/** The longest pause: the session is running and waits for this client. */
export const CLIENT_SLOW_MS = 60_000;
/** A client that stayed up this long after a restart starts from the short pause again. */
export const CLIENT_STABLE_MS = 10 * 60_000;
export const clientDelay = (tries: number): number => CLIENT_DELAYS_MS[tries] ?? CLIENT_SLOW_MS;
/** A refused connection (the server still lists the lost player) is tried again after the short pause, this many tries long. */
export const REFUSED_FAST_TRIES = 4;

/** Starts a client; a failed start is stopped, so that nothing half-started counts as running. One somebody else started is left alone. When the stop fails too, the error says notStopped. */
type StartError = Error & { notStopped?: boolean };
export async function startOrClean(name: string, start: () => Promise<unknown>, stop: (name: string) => Promise<unknown>): Promise<void> {
  try { await start(); } catch (e) {
    if (!(e as Error).message.startsWith(`client ${name} is already running`)) await stop(name).catch((x) => { if (!(x as Error).message.startsWith(`no client named ${name} `)) (e as StartError).notStopped = true; });
    throw e;
  }
}

export type ClientKeeperDeps = {
  now: () => number;
  running: (client: string) => boolean;
  /** Starts the client with the session's options; on failure nothing of it is left running. */
  start: (client: string) => Promise<void>;
  /** Ends the agent's process, on purpose (no crash is counted). */
  stopAgent: (agent: string) => Promise<void>;
  startAgent: (agent: string) => void;
  /** False while the session is stopping, reloading or handed over. */
  mayAct: () => boolean;
  note: (text: string) => void;
  persist: () => void;
  /** An added client did not come up: take its agent out of the session again. */
  giveUp?: (client: string, error: string, notStopped?: boolean) => void;
};

/**
 * Looks after the clients this session started. step() is called by the watch and never waits: a lost client's agent is ended, the
 * client is started again (one at a time, growing pauses, the slow pace for as long as the session runs), and then its agent.
 */
export function clientKeeper(s: Session, d: ClientKeeperDeps) {
  let starting: Promise<void> | undefined;
  const ending = new Map<string, Promise<void>>();
  const ours = (name: string) => s.clients.find((c) => c.name === name && c.startedByUs);
  // One failed ps reads as "not running": a client is gone after two misses in a row.
  const missed = new Set<string>();
  const gone = (name: string): boolean => {
    if (d.running(name)) { missed.delete(name); return false; }
    if (missed.has(name)) return true;
    missed.add(name);
    return false;
  };
  const lose = (c: Session['clients'][number]): void => {
    if (c.lost?.down) return;
    const tries = c.lost?.tries ?? 0, now = d.now();
    c.lost = { down: true, since: now, tries, nextAt: now + clientDelay(tries), owed: true };
    d.note(`client ${c.name} is not running any more: starting it again in ${clientDelay(tries) / 1000} s`);
    ending.set(c.name, d.stopAgent(c.name).catch((e) => d.note(`agent ${c.name}: ${(e as Error).message.slice(0, 80)}`)).finally(() => ending.delete(c.name)));
    d.persist();
  };
  const back = (l: ClientLoss): void => { l.down = false; l.backAt = d.now(); delete l.error; delete l.added; };
  const recover = async (c: Session['clients'][number]): Promise<void> => {
    const l = c.lost!;
    await ending.get(c.name);
    if (!d.mayAct()) return;
    l.tries++;
    d.persist();
    try {
      await d.start(c.name);
      const added = l.added;
      back(l);
      d.note(added ? `client ${c.name}: in the game (added)` : `client ${c.name}: in game again (try ${l.tries})`);
    } catch (e) {
      l.error = (e as Error).message.slice(0, 160);
      if (l.added && d.giveUp) { if (d.mayAct()) { d.giveUp(c.name, l.error, (e as StartError).notStopped); d.persist(); } return; }
      const delay = l.error.startsWith('connection refused') && l.tries <= REFUSED_FAST_TRIES ? CLIENT_DELAYS_MS[0]! : clientDelay(l.tries);
      l.nextAt = d.now() + delay;
      d.note(`client ${c.name}: try ${l.tries} failed, next in ${delay / 1000} s: ${l.error.slice(0, 80)}`);
    }
    d.persist();
  };
  return {
    /** Whether the agent has to wait because its client is gone; marks the loss. */
    missing(name: string): boolean {
      const c = ours(name);
      if (!c) return false;
      if (!c.lost?.down && (d.running(name) || d.running(name))) return false; // twice: one failed ps is no loss
      lose(c);
      return true;
    },
    step(): void {
      if (!d.mayAct()) return;
      for (const c of s.clients.filter((x) => x.startedByUs && !s.removing?.includes(x.name))) { // one that is leaving is not started again
        const l = c.lost;
        if (l?.down) {
          if (starting) continue; // one at a time; a client that is starting counts as running already
          if (!l.added && d.running(c.name)) { back(l); d.persist(); } // an added one that "runs" already is somebody else's
          else if (d.now() >= l.nextAt) starting = recover(c).finally(() => { starting = undefined; });
          continue;
        }
        if (gone(c.name)) { missed.delete(c.name); lose(c); continue; }
        if (missed.has(c.name)) continue;
        if (!l) continue;
        const a = s.agents.find((x) => x.name === c.name);
        if (l.owed && !s.paused && !s.capReached && !ending.has(c.name)) { l.owed = false; if (a && a.state !== 'running') d.startAgent(c.name); d.persist(); }
        else if (!l.owed && d.now() - l.backAt! >= CLIENT_STABLE_MS) { delete c.lost; d.persist(); }
      }
    },
    /** Resolves when no client start is under way. */
    settled: async (): Promise<void> => { await starting; },
    busy: (): boolean => !!starting,
  };
}

/** Failed looks at the server process in a row after which a session takes its server for gone while the process is still there. */
export const SERVER_MISSES = 6;
/**
 * One look of the watch at the server: the new count of failed looks in a row, and whether the session ends. A good look resets the
 * count. One failed or slow ps on a busy machine also reads as "not running", so the session ends at once only when the process is
 * gone (pidAlive false: no pid, or ESRCH), else after SERVER_MISSES failed looks in a row.
 */
export function serverLook(misses: number, running: boolean, pidAlive: boolean): { misses: number; end: boolean } {
  if (running) return { misses: 0, end: false };
  return { misses: misses + 1, end: !pidAlive || misses + 1 >= SERVER_MISSES };
}

export const RESTART_MAX_PER_HOUR = 5;
export const RESTART_BASE_MS = 5000;
/** After the fast restarts are used up an agent that exits is tried again this often, for as long as the session runs. */
export const RESTART_SLOW_MS = 120_000;
/**
 * Whether the supervisor starts an agent process again after it exited: not when the session is stopping, the spend cap is the
 * reason, or it was stopped on purpose. The first 5 restarts in an hour wait 5 s, 10 s, 20 s ...; after that it is tried every
 * RESTART_SLOW_MS (slow: true), so an agent whose client needs a person to look at it comes back by itself once the client is fine
 * and the session never loses a player for the rest of a stream. history: when it restarted this agent before (slow tries are not added).
 */
export function restartDecision(history: number[], now: number, ctx: { stopping: boolean; capReached: boolean; stoppedByUs: boolean }): { restart: false; why: string } | { restart: true; delayMs: number; history: number[]; slow: boolean } {
  if (ctx.stopping) return { restart: false, why: 'the session is stopping' };
  if (ctx.capReached) return { restart: false, why: 'the spend cap was reached' };
  if (ctx.stoppedByUs) return { restart: false, why: 'it was stopped on purpose' };
  const recent = history.filter((t) => now - t < 3_600_000);
  if (recent.length >= RESTART_MAX_PER_HOUR) return { restart: true, delayMs: RESTART_SLOW_MS, history: recent, slow: true };
  return { restart: true, delayMs: RESTART_BASE_MS * 2 ** recent.length, history: [...recent, now], slow: false };
}
export type Session = {
  name: string; supervisor: number; startedAt: string; owners: string[];
  server: { name: string; port: number; seed?: number; bind: Bind; autoPause: boolean; startedByUs: boolean; created: boolean };
  clients: { name: string; startedByUs: boolean; lost?: ClientLoss }[]; agents: SessionAgent[];
  agentCap: number; sessionCap: number; model: string; charter: string; jev: boolean; team: boolean; ownership?: string;
  paused: boolean; humans: string[]; capReached: boolean; notes: string[]; ended?: string; closed?: string[];
  /** Where the spend total starts from (sessionSpend). Absent: the session was started by code without a ledger. */ spendSeed?: SpendSeed;
  /** The options of the start, so a reload can run the same session again (no secret in it: the password comes from the server settings). */ opts?: PlayOpts;
  /** True once the supervisor watches and the agents run: only then can a reload hand it over. */ ready?: boolean;
  /** When the supervisor started each agent again after an exit (the hourly cap counts these); kept across a reload. */ restartHistory?: Record<string, number[]>;
  reload?: ReloadState; reloads?: number;
  /** reload --agents: names that left (their spend still counts), agents whose clients are still to be stopped, and why an added one was dropped. */
  pastAgents?: string[]; removing?: string[]; addFailed?: Record<string, string>;
  /** The week of the Claude plan at the first report since the agents play on it. */ planStart?: PlanMark;
  /** The checkout the supervisor runs from. Absent: started by code without it. */ root?: string;
  /** The map report of the start (lines for the owner; read only by swarm play status). */ map?: { line: string; verdict: string; kept?: string };
};

// ----- reload: replace the supervisor, keep the server, the clients and the map -----
export type ReloadState = { startedAt: number; steps: { at: number; text: string }[]; state: 'working' | 'done' | 'failed'; error?: string; /** after a failure: whether the put-back was complete */ restored?: boolean; /** pid of the new supervisor, written once it adopted the server and clients */ adoptedBy?: number; /** pid of the old supervisor, which takes the session back when the new one dies */ from?: number; /** when the agents were stopped (ms) */ stoppedAt?: number; /** when the new supervisor had the agents (and the stream control server) running again (ms) */ doneAt?: number };
/** The last line of a failed reload command: the true state of the session and what to do. */
export function reloadFailureLine(name: string, error: string | undefined, restored: boolean | undefined, supervisor: number): string {
  return restored === false
    ? `reload failed: ${error}; NOT fully restored: the agents are stopped and the session is not playing. Run: ./swarm play stop --name ${name}, then start it again`
    : `reload failed: ${error}; the old supervisor (pid ${supervisor}) keeps the session and the agents run again`;
}
export const ADOPT_WAIT_MS = 60_000;
/** After adopting, the new supervisor starts the agents 3 s apart and the stream control server: the old one waits this long for "done". */
export const DONE_WAIT_MS = 120_000;
export const SAVE_WAIT_MS = 60_000;

/** Why a reload cannot start (a line for the owner), or undefined. A session started before reload existed has no options in its file and no signal handler: signalling it would kill it. */
export function reloadRefusal(s: Session | undefined, name: string): string | undefined {
  if (!s) return `no play session named ${name}: nothing to reload (start one: ./swarm play start --owner YOUR_NAME)`;
  if (!sessionAlive(s)) return `play session ${name} is not running (its supervisor is gone): run swarm play stop --name ${name} first`;
  if (!s.opts) return `play session ${name} was started by code that cannot be reloaded: stop it and start it again once`;
  if (!s.ready) return `play session ${name} is still starting (or handing over): try again in a moment`;
  if (s.reload?.state === 'working') return `play session ${name} is already reloading`;
  return undefined;
}

/** Whether a new supervisor may take over: its server and every client it did not start itself must still run (its own it brings back). Refusing here changes nothing. */
export function adoptRefusal(s: Session | undefined, d: { serverRunning: (name: string) => boolean; clientRunning: (name: string) => boolean }): string | undefined {
  if (!s) return 'no session file';
  if (!s.opts) return 'the session file has no options';
  if (!d.serverRunning(s.server.name)) return `server ${s.server.name} is not running: nothing to adopt`;
  const gone = s.clients.filter((c) => !c.startedByUs && !d.clientRunning(c.name)).map((c) => c.name);
  if (gone.length) return `client ${gone.join(', ')} is not running: nothing to adopt`;
  return undefined;
}

export function addReloadStep(s: Session, text: string, now = Date.now()): void {
  s.reload ??= { startedAt: now, steps: [], state: 'working' };
  s.reload.steps.push({ at: now, text });
}

/** The state a new supervisor continues from: same session, new pid, restart counters and hour history kept, a 'reloaded' note. Agents show as stopped until it starts them. */
export function adopt(s: Session, pid: number, now = Date.now()): Session {
  const next: Session = { ...s, supervisor: pid, ready: false, reloads: (s.reloads ?? 0) + 1, agents: s.agents.map((a) => ({ ...a, state: 'stopped' as const })) };
  if (s.opts) { // a session started before the mode strict was removed goes on in norm
    const ownership = s.opts.ownership === 'open' ? 'open' : 'norm';
    next.ownership = ownership; next.opts = { ...s.opts, ownership };
  }
  next.reload = { ...(s.reload ?? { startedAt: now, steps: [], state: 'working' as const }), adoptedBy: pid, from: s.supervisor, state: 'working' };
  addReloadStep(next, `new supervisor (pid ${pid}) adopted server ${s.server.name} and client${s.clients.length === 1 ? '' : 's'} ${s.clients.filter((c) => !c.lost?.added).map((c) => c.name).join(', ')}`, now);
  note(next, `reloaded (reload ${next.reloads}, supervisor pid ${pid})`);
  return next;
}

// ----- adding and removing agents (reload --agents) -----
export const agentChange = (now: string[], next: string[]): { added: string[]; removed: string[] } => ({ added: next.filter((n) => !now.includes(n)), removed: now.filter((n) => !next.includes(n)) });

/** --remove NAME, repeatable or a comma list. */
export const parseRemove = (rest: string[]): string[] => rest.flatMap((a, i) => (rest[i - 1] === '--remove' ? a.split(',').map((n) => n.trim()).filter(Boolean) : []));

/**
 * The new list of agents from reload --agents and --remove, or undefined when neither was given. An agent leaves only when --remove
 * names it (exactly those who leave), so that a typo in --agents takes no playing agent out. Throws with the reason.
 */
export function agentList(session: string, now: string[], list: string[] | undefined, remove: string[], to?: string): string[] | undefined {
  if (!list && !remove.length) return undefined;
  const no = (why: string): never => { throw new Error(`not reloading, nothing was touched: ${why}`); };
  const unknown = remove.filter((n) => !now.includes(n));
  if (unknown.length) no(`--remove ${unknown.join(', ')}: not an agent of this session (playing: ${now.join(', ')})`);
  const next = list ?? now.filter((n) => !remove.includes(n));
  if (!next.length) no('that would leave no agent: stop the session with swarm play stop');
  const leaving = agentChange(now, next).removed;
  const stays = remove.filter((n) => next.includes(n));
  if (stays.length) no(`--remove ${stays.join(', ')}, but --agents still lists ${stays.join(', ')}`);
  if (leaving.some((n) => !remove.includes(n))) no(`--agents ${next.join(',')} would remove ${leaving.join(', ')}, which ${leaving.length === 1 ? 'is' : 'are'} playing. If that is meant: ./swarm play reload --name ${session}${to === undefined ? '' : ` --to ${to}`} --agents ${next.join(',')} --remove ${leaving.join(',')}`);
  return next;
}

/** What the adopt check prints when this code knows --agents; older code loaded with --to would ignore them without a word. */
export const AGENTS_KNOWN = 'adopt knows: agents';
export const knowsAgents = (checkOutput: string): boolean => checkOutput.split('\n').includes(AGENTS_KNOWN);

/** --stream or --no-stream of swarm play reload; undefined: the session keeps its own. */
export function parseStreamFlag(rest: string[]): boolean | undefined {
  const on = rest.includes('--stream'), off = rest.includes('--no-stream');
  if (on && off) throw new Error('--stream and --no-stream contradict each other');
  return on ? true : off ? false : undefined;
}
/** The flags of swarm play reload that take no value. */
export const RELOAD_BOOLS = ['check', 'stream', 'no-stream'];
/** The session with the stream option set. The agents, the clients and OBS are not touched by it. */
export const withStream = (s: Session, stream: boolean | undefined): Session => (stream === undefined || !s.opts || s.opts.stream === stream ? s : { ...s, opts: { ...s.opts, stream, streamProfile: s.opts.streamProfile ?? 'watch' } });
/** What the adopt check prints when this code knows --stream; older code loaded with --to would ignore it without a word. */
export const STREAM_KNOWN = 'adopt knows: stream';

export const STREAM_LOOK_MS = 30_000;
/** A client that would not change its profile is asked this often. */
export const STREAM_PROFILE_TRIES = 5;
export type StreamKeeperDeps = {
  /** The control server on its port (ours or one started by hand), and whether it reaches OBS; undefined: none answers. */ control: () => Promise<{ obs: boolean } | undefined>;
  /** Reuses a control server that runs, else starts one in this process. */ start: () => Promise<{ port: number; reused: boolean; stop: () => Promise<void> }>;
  /** Starts the tile server when it is gone and says what it did. */ tile: () => string;
  /** The names of the clients in the background profile: OBS cannot capture their windows. */ hidden: () => string[];
  /** Puts a client into the watch profile; the game goes on. */ toWatch: (name: string) => Promise<void>;
  note: (text: string) => void; now: () => number;
};
/**
 * What a streamed session keeps up, looked at every half minute: the control server, the tile server, and once the profile of the clients
 * that were hidden. Nothing here throws into the session: a failure is a note, said once until it changes. It never starts OBS, never
 * starts or stops a stream and switches no scene.
 */
export function streamKeeper(d: StreamKeeperDeps) {
  let own: { stop: () => Promise<void> } | undefined; // the control server that lives in this process
  let work: Promise<void> | undefined, at = -Infinity, held = false;
  const said = new Map<string, string>(), tries = new Map<string, number>();
  const say = (key: string, text: string | undefined): void => { if (said.get(key) === text) return; if (text === undefined) said.delete(key); else { said.set(key, text); d.note(text); } };
  const why = (e: unknown): string => (e instanceof Error ? e.message : String(e)).slice(0, 100);
  const begin = async (): Promise<void> => {
    const st = await d.start();
    if (!st.reused) own = st;
    said.delete('control');
    d.note(st.reused ? `stream control already runs on port ${st.port}: its layout follows this session` : `stream control on http://127.0.0.1:${st.port}`);
  };
  const profiles = async (): Promise<void> => {
    const done: string[] = [];
    for (const n of d.hidden()) {
      const t = (tries.get(n) ?? 0) + 1;
      if (held || t > STREAM_PROFILE_TRIES) continue;
      tries.set(n, t);
      try { await d.toWatch(n); done.push(n); say('client ' + n, undefined); } catch (e) { say('client ' + n, `client ${n} is still hidden from OBS: ${why(e)}`); }
    }
    if (done.length) d.note(`client ${done.join(', ')}: watch profile, OBS can capture it (no restart)`);
  };
  const look = async (first: boolean): Promise<void> => {
    try { const l = d.tile(); if (l.startsWith('tile started')) d.note(`stream: ${l}`); } catch (e) { say('tile', `stream: the tile server did not start: ${why(e)}`); }
    try {
      const c = await d.control();
      if (held) return;
      if (c) say('obs', c.obs ? undefined : 'stream: OBS is closed or does not answer; the control server connects by itself when it is back');
      if (first || (!c && !own)) await begin(); // the first time also when one runs: its layout is to follow this session
    } catch (e) { say('control', `stream control server did not start: ${why(e)} (tried again every ${STREAM_LOOK_MS / 1000} s)`); }
    try { await profiles(); } catch (e) { say('clients', `stream: the clients were not looked at: ${why(e)}`); }
  };
  const run = (first = false): Promise<void> => { at = d.now(); return (work ??= look(first).finally(() => { work = undefined; })); };
  return {
    /** The first look, awaited (a reload says what came of it). Never throws. */
    begin: (): Promise<void> => { held = false; return run(true); },
    /** The control server of a new session: the start fails when it cannot run. */
    start: begin,
    /** Every tick of the watch; does not wait. */
    step: (): void => { if (!held && !work && d.now() - at >= STREAM_LOOK_MS) void run(); },
    /** Waits for a look under way, then stops the control server if it is ours. */
    stop: async (): Promise<void> => { held = true; await work; const o = own; own = undefined; await o?.stop(); },
  };
}

/** The agent processes to start again when a reload is put back: not one that was dropped, nor one still being added (the watch starts it). */
export const putBackPlan = <T extends { name: string }>(plan: T[], s: Pick<Session, 'agents' | 'clients'>): T[] =>
  plan.filter((p) => s.agents.some((a) => a.name === p.name) && !s.clients.some((c) => c.name === p.name && c.lost?.added));

/** Every agent that played in this session: the session cap counts the money of those who left too. */
export const spendAgents = (s: Pick<Session, 'agents' | 'pastAgents'>): string[] => [...new Set([...s.agents.map((a) => a.name), ...(s.pastAgents ?? [])])];

/** Why the agents of a session may not be changed to this list (nothing is touched then), or undefined. */
export function agentsRefusal(s: Session, next: string[], d: { clientRunning: (name: string) => boolean; room: (newClients: number) => string | undefined }): string | undefined {
  const { added } = agentChange(s.agents.map((a) => a.name), next);
  const owner = next.find((n) => s.owners.some((o) => o.toLowerCase() === n.toLowerCase()));
  if (owner) return `the owner name ${owner} is also an agent name`;
  const busy = added.filter((n) => d.clientRunning(n));
  if (busy.length) return `client ${busy.join(', ')} is already running: another session or test uses it (pick another name)`;
  return added.length ? d.room(added.length) : undefined;
}

/**
 * The session with a new list of agents. An added one gets a client marked as lost and added: the client keeper starts it and then its
 * agent, after the others run again. A removed one leaves the agents at once; its client is in removing until it is stopped.
 */
export function withAgents(s: Session, next: string[], now = Date.now()): Session {
  if (!s.opts) return s;
  const { added, removed } = agentChange(s.agents.map((a) => a.name), next);
  if (!added.length && !removed.length) return s;
  const addFailed = { ...s.addFailed };
  for (const n of added) delete addFailed[n];
  return {
    ...s, addFailed, opts: { ...s.opts, agents: [...next] },
    agents: next.map((name) => s.agents.find((a) => a.name === name) ?? { name, state: 'stopped' as const }),
    clients: [...s.clients.filter((c) => !added.includes(c.name)), ...added.map((name) => ({ name, startedByUs: true, lost: { down: true, since: now, tries: 0, nextAt: now, owed: true, added: true } }))],
    pastAgents: [...new Set([...(s.pastAgents ?? []), ...removed])],
    removing: [...new Set([...(s.removing ?? []), ...removed])].filter((n) => !next.includes(n)),
  };
}

/**
 * Takes an added agent whose client did not come up out of the session again. Changes s and its options in place (the supervisor holds both).
 * A client that would not stop (notStopped) stays in clients and is marked in removing: no agent, no restart, and a later reload or stop ends it.
 */
export function dropAgent(s: Session, name: string, why: string, notStopped?: boolean): void {
  const names = s.opts?.agents;
  if (names && names.includes(name)) names.splice(names.indexOf(name), 1);
  s.agents = s.agents.filter((a) => a.name !== name);
  const kept = notStopped ? s.clients.find((c) => c.name === name) : undefined;
  if (kept) { delete kept.lost; s.removing = [...new Set([...(s.removing ?? []), name])]; note(s, `client ${name} could not be stopped: the next reload or stop tries again`); }
  else s.clients = s.clients.filter((c) => c.name !== name);
  s.addFailed = { ...s.addFailed, [name]: why };
  note(s, `agent ${name} not added: ${why.slice(0, 100)}`);
}

/** Stops the clients of removed agents (only those this session started; stopClient ends them by their pid) and gives back what they held on the board. */
export async function removeAgents(s: Session, d: { stopClient: (name: string) => Promise<string>; release: (name: string) => Promise<number> }): Promise<string[]> {
  const lines: string[] = [];
  for (const n of s.removing ?? []) {
    const c = s.clients.find((x) => x.name === n);
    let client = 'left running (this session did not start it)';
    if (c?.startedByUs) try { client = await d.stopClient(n); } catch (e) {
      if (!(e as Error).message.startsWith(`no client named ${n} `)) { lines.push(`agent ${n}: client not stopped: ${(e as Error).message.slice(0, 100)}`); continue; } // stays in the session: stop closes it
      client = 'not running (its client.json is gone)';
    }
    s.clients = s.clients.filter((x) => x.name !== n);
    s.removing = s.removing!.filter((x) => x !== n);
    let given = '';
    try { given = `, ${await d.release(n)} task(s) and claim(s) given back to the board`; } catch (e) { given = `, board not updated: ${(e as Error).message.slice(0, 80)}`; }
    lines.push(`agent ${n}: removed, client ${client}${given}`);
  }
  return lines;
}

export type HandoverDeps = {
  step: (text: string) => void;
  /** Whether the new agents will have a login, asked before anything is stopped; its lines are printed. */ login?: () => Promise<string[]>;
  pauseWatch: () => Promise<void>; resumeWatch: () => void;
  stopAgents: () => Promise<string[]>; startAgents: () => Promise<void>;
  save: () => Promise<string>;
  stopStream: () => Promise<void>; startStream: () => Promise<void>;
  /** The two waits get the longest they may take (their own limit, cut to what is left of the whole reload). */
  spawnNew: () => Promise<void>; awaitAdopted: (maxMs: number) => Promise<void>; awaitDone: (maxMs: number) => Promise<void>; abandonNew: () => Promise<void>;
  /** reload --to only: puts the session worktree back (treeRestorer in candidate.ts), before any agent is started again. */
  restoreTree?: () => string;
};
export type HandoverResult = { ok: true } | { ok: false; error: string; restored: boolean; restoreErrors: string[] };
/** The whole reload, up to the put-back, gives up after this long. */
export const RELOAD_LIMIT_MS = 180_000;
export const PROGRESS_MS = 10_000;
/** After the limit, the put-back waits this long for a cut-off step to end. */
export const SETTLE_MS = 30_000;
/** The longest each step may take on its own (ms); the whole reload limit cuts it further. */
export const STEP_MAX_MS: Record<string, number> = { login: 30_000, watch: 15_000, agents: 36_000, save: 75_000, stream: 15_000, new: 5000, adopted: ADOPT_WAIT_MS, done: DONE_WAIT_MS };

/**
 * The old supervisor's side of a reload, in order: pause the watch, stop the agents, save, stop the stream server, start the new
 * supervisor, wait until it adopted and until it reports done (agents and stream started). A failure at any step, or the overall limit,
 * puts back what was done (reverse order), so the old state keeps running. A wait prints a line every progressMs saying what it
 * waits for. Nothing here touches the server or the clients.
 */
export async function handover(d: HandoverDeps, o: { limitMs?: number; progressMs?: number; maxMs?: Record<string, number>; settleMs?: number } = {}): Promise<HandoverResult> {
  const limitMs = o.limitMs ?? RELOAD_LIMIT_MS, progressMs = o.progressMs ?? PROGRESS_MS, maxMs = o.maxMs ?? STEP_MAX_MS, settleMs = o.settleMs ?? SETTLE_MS;
  const abandoned: { key: string; work: Promise<unknown>; done: boolean }[] = []; // steps the limit cut off: they may still be running
  const t0 = Date.now();
  const left = (): number => Math.max(0, limitMs - (Date.now() - t0));
  const tried: string[] = []; // a step that failed half way is put back too (some agents may be stopped, the spawn may have happened)
  const run = async (key: string, text: string, what: string, fn: (maxMs: number) => Promise<unknown>): Promise<void> => {
    d.step(text); tried.push(key);
    const own = Math.min(maxMs[key] ?? limitMs, left());
    if (own <= 0) throw new Error(`the reload took longer than ${limitMs / 1000} s`);
    const s0 = Date.now();
    let tick: ReturnType<typeof setInterval> | undefined;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      tick = setInterval(() => d.step(`still waiting for ${what}: ${Math.round((Date.now() - s0) / 1000)} s so far, at most ${Math.max(0, Math.round((own - (Date.now() - s0)) / 1000))} s more (the whole reload gives up in ${Math.round(left() / 1000)} s)`), progressMs);
      const work = fn(own);
      const rec = { key, work, done: false };
      work.then(() => { rec.done = true; }, () => { rec.done = true; }); // a step that outlives the limit must not leave an unhandled rejection
      abandoned.push(rec);
      await Promise.race([work, new Promise<never>((_, rej) => { timeout = setTimeout(() => rej(new Error(`the reload took longer than ${limitMs / 1000} s (while waiting for ${what})`)), left()); })]);
    } finally { clearInterval(tick); clearTimeout(timeout); }
  };
  try {
    if (d.login) await run('login', 'checking the Claude login the new agents will use', 'the login check', async () => { (await d.login!()).forEach((l) => d.step(l)); });
    await run('watch', 'pausing the watch', 'the watch step to finish', d.pauseWatch);
    await run('agents', 'stopping the agents at a safe point', 'the agents to stop', async () => { (await d.stopAgents()).forEach((l) => d.step(l)); });
    await run('save', 'saving the game', 'the save file', async () => { d.step(await d.save()); });
    await run('stream', 'stopping the stream control server (if this supervisor runs it)', 'the stream control server to stop', d.stopStream);
    await run('new', 'starting the new supervisor', 'the new supervisor to start', d.spawnNew);
    await run('adopted', 'waiting until the new supervisor adopted the server and clients', 'the new supervisor to adopt the server and clients', d.awaitAdopted);
    await run('done', 'waiting until the new supervisor runs the agents (and the stream control server) again', 'the new supervisor to report done (agents and stream running)', d.awaitDone); // only then does the old one leave
    return { ok: true };
  } catch (e) {
    const error = (e as Error).message;
    d.step(`reload failed: ${error}: putting the old state back`);
    const restoreErrors: string[] = [];
    // a step the limit cut off is not cancelled: the put-back waits for it to end (or for settleMs), or it could start agents while it still stops them
    const running = abandoned.filter((a) => !a.done);
    if (running.length) {
      d.step(`waiting for ${running.map((a) => a.key).join(', ')} to end before putting back (at most ${Math.round(settleMs / 1000)} s)`);
      let t: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([Promise.all(running.map((a) => a.work.catch(() => {}))), new Promise<void>((r) => { t = setTimeout(r, settleMs); })]);
      clearTimeout(t);
    }
    const unsettled = abandoned.filter((a) => !a.done).map((a) => a.key);
    if (unsettled.length) restoreErrors.push(`${unsettled.join(', ')} did not end within ${Math.round(settleMs / 1000)} s`);
    const undo = async (key: string, fn: () => Promise<unknown> | void): Promise<void> => {
      if (!tried.includes(key)) return;
      try { await fn(); } catch (x) { restoreErrors.push(`${key}: ${(x as Error).message}`); }
    };
    await undo('new', d.abandonNew); // also when it failed half way: the spawn may have happened
    let strays = restoreErrors.length > 0; // a step still running or an agent of the new supervisor still alive: starting the old ones would put two on one client
    if (strays) d.step('not starting the old agents: a step or a stray agent of the new supervisor may still be alive; run swarm play stop and start again');
    if (d.restoreTree) { // reload --to: the code goes back before anything is started from it
      try { d.step(d.restoreTree()); } catch (x) {
        restoreErrors.push(`worktree: ${(x as Error).message}`); strays = true;
        d.step('not starting the old agents: the session worktree is still at the new code');
      }
    }
    await undo('stream', d.startStream);
    if (!strays) await undo('agents', d.startAgents);
    await undo('watch', d.resumeWatch);
    return { ok: false, error, restored: restoreErrors.length === 0, restoreErrors };
  }
}

/**
 * The pending agent restarts of a supervisor. A reload or a shutdown holds them: pending timers are cleared and a timer that fires
 * while held launches nothing, so a crashed agent is never started by a supervisor that no longer owns the clients (never two on one client).
 */
export function restartTimers(): { schedule: (name: string, delayMs: number, fn: () => void) => void; hold: () => string[]; release: () => void; readonly held: boolean } {
  const pending = new Map<string, ReturnType<typeof setTimeout>>();
  let held = false;
  return {
    schedule(name, delayMs, fn) {
      clearTimeout(pending.get(name));
      pending.set(name, setTimeout(() => { pending.delete(name); if (!held) fn(); }, delayMs));
    },
    hold() { held = true; const names = [...pending.keys()]; pending.forEach((t) => clearTimeout(t)); pending.clear(); return names; },
    release() { held = false; },
    get held() { return held; },
  };
}

/** A stop request (SIGINT, SIGTERM) during a hand-over must not tear the session down under the new supervisor: it is noted, and honoured only if the hand-over falls back. */
export function signalGate(name: string, say: (l: string) => void, stop: (sig: string) => void): { readonly handing: boolean; begin: () => void; onSignal: (sig: string) => void; fellBack: () => void } {
  let handing = false, pending: string | undefined, told = false;
  return {
    get handing() { return handing; },
    begin: () => { handing = true; },
    onSignal: (sig) => {
      if (!handing) { stop(sig); return; }
      pending = sig;
      if (!told) { told = true; say(`reload in progress: stop with swarm play stop --name ${name} when it has finished`); }
    },
    fellBack: () => { handing = false; const p = pending; pending = undefined; if (p) stop(p); },
  };
}

/** The argument that tells which supervisor started an agent process (the agent command ignores it; `ps` shows it, the environment it does not): the proof an orphan belongs to that supervisor. */
export const SUPERVISOR_ARG = '--supervisor';
/**
 * The agent processes of NAME that the supervisor SUP started, in a `ps -axwwo pid=,ppid=,command=` listing. Not any process whose
 * command line holds "agent run NAME" (that could be a manual run or another checkout): its parent must be SUP, or it must be an orphan
 * (parent 1) that carries SUP's mark in its arguments or whose pid the session file lists.
 */
export function psAgentPids(ps: string, name: string, sup: number, listed: Set<number> = new Set()): number[] {
  const re = new RegExp(`\\bagent run ${name.replace(/[^A-Za-z0-9_-]/g, '')}( |$)`);
  const out: number[] = [];
  for (const line of ps.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (!m || !re.test(m[3])) continue;
    const pid = Number(m[1]), ppid = Number(m[2]);
    const words = m[3].split(' '), at = words.indexOf(SUPERVISOR_ARG);
    if (ppid === sup || (ppid === 1 && (listed.has(pid) || (at >= 0 && words[at + 1] === String(sup))))) out.push(pid);
  }
  return out;
}
/** Agents of NAME the new supervisor (pid SUP) may have started: the pids in the session file as it wrote them plus its processes in the list (it may have died before it wrote them). */
export function strayAgentPids(s: Session | undefined, name: string, ps: string, mine: Set<number | undefined>, sup: number): number[] {
  const fromFile = (s?.agents ?? []).filter((a) => a.name === name && a.pid).map((a) => a.pid!);
  return [...new Set([...fromFile, ...psAgentPids(ps, name, sup, new Set(fromFile))])].filter((p) => !mine.has(p));
}

export type ReapDeps = {
  pids: (name: string) => number[]; alive: (pid: number, name: string) => boolean; signal: (pid: number, sig: NodeJS.Signals) => void; sleep: (ms: number) => Promise<void>;
  graceMs: number; say: (l: string) => void; progressMs?: number; killWaitMs?: number;
};
/** Ends the stray agent processes of the new supervisor and returns only when none is alive: continue, terminate, wait up to graceMs (a line every progressMs), then kill and wait for them to go. */
export async function reapAgents(names: string[], d: ReapDeps): Promise<string[]> {
  const found = new Map<number, string>();
  for (const n of names) for (const p of d.pids(n)) found.set(p, n);
  const live = (): [number, string][] => [...found].filter(([p, n]) => d.alive(p, n));
  const lines: string[] = [];
  const first = live();
  if (!first.length) return lines;
  for (const [p, n] of first) { d.say(`stray agent ${n} (pid ${p}) from the new supervisor: stopping it`); try { d.signal(p, 'SIGCONT'); d.signal(p, 'SIGTERM'); } catch { /* gone */ } } // a paused process takes no signal until continued
  const t0 = Date.now(), progress = d.progressMs ?? PROGRESS_MS;
  let said = t0;
  while (live().length && Date.now() - t0 < d.graceMs) {
    await d.sleep(300);
    if (Date.now() - said >= progress) { said = Date.now(); d.say(`still waiting for the stray agents to stop: ${live().map(([p, n]) => n + ' pid ' + p).join(', ')}; ${Math.round((Date.now() - t0) / 1000)} s so far, at most ${Math.max(0, Math.round((d.graceMs - (Date.now() - t0)) / 1000))} s more, then they are killed`); }
  }
  for (const [p, n] of live()) { try { d.signal(p, 'SIGKILL'); } catch { /* gone */ } lines.push(`stray agent ${n} (pid ${p}): killed after ${Math.round((Date.now() - t0) / 1000)} s`); }
  const k0 = Date.now();
  while (live().length && Date.now() - k0 < (d.killWaitMs ?? 5000)) await d.sleep(100);
  const still = live();
  if (still.length) throw new Error(`stray agent still alive after SIGKILL: ${still.map(([p, n]) => n + ' pid ' + p).join(', ')}`);
  return lines;
}

export const sessionDir = (name: string): string => path.join(RUNTIME, 'play', name);
export const sessionPath = (name: string): string => path.join(sessionDir(name), 'session.json');
export const readSession = (name: string): Session | undefined => readJson<Session>(sessionPath(name));
export function writeSession(s: Session): void {
  fs.mkdirSync(sessionDir(s.name), { recursive: true });
  const tmp = sessionPath(s.name) + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(s, null, 2) + '\n');
  fs.renameSync(tmp, sessionPath(s.name));
}
/** True when the supervisor process of the session is still there. */
export const sessionAlive = (s: Session): boolean => isRunning(s.supervisor, 'cli.ts') && !s.ended;
export const note = (s: Session, line: string): void => { s.notes = [...s.notes, `${new Date().toISOString().slice(11, 19)} ${line}`].slice(-8); };

// ----- stop: also while a reload hands the session over -----
export const stopRequestPath = (name: string): string => path.join(sessionDir(name), 'stop-request.json');
/** Records that swarm play stop was run: the supervisor in charge when a hand-over ends carries it out (a signal alone may reach the wrong one). A file of its own: the supervisors rewrite the whole session file. */
export function writeStopRequest(name: string, now = Date.now()): void { fs.mkdirSync(sessionDir(name), { recursive: true }); writeJson(stopRequestPath(name), { at: now }); }
export const clearStopRequest = (name: string): void => { try { fs.rmSync(stopRequestPath(name), { force: true }); } catch { /* none */ } };
/** A stop request made since this session started (an old one of an earlier session does not count). */
export function stopRequested(name: string, startedAt: string): boolean {
  const r = readJson<{ at?: number }>(stopRequestPath(name));
  return !!r?.at && r.at >= Date.parse(startedAt);
}

export type StopFlowDeps = {
  read: () => Session | undefined; write: (s: Session) => void; request: () => void; clear: () => void;
  alive: (pid: number) => boolean; signal: (pid: number, sig: NodeJS.Signals) => void; sleep: (ms: number) => Promise<void>; now: () => number;
  /** The forced teardown, built from the session as it is read at that moment: agents, clients, server. */
  forced: (s: Session) => Promise<string[]>; say: (l: string) => void;
  waitMs?: number; reloadWaitMs?: number;
};
/** The supervisors that may be in charge: the one in the file, and during a reload the old one that takes the session back when the new one dies. */
export function supervisorsOf(s: Session, alive: (pid: number) => boolean): number[] {
  return [...new Set([s.supervisor, ...(s.reload?.state === 'working' && s.reload.from ? [s.reload.from] : [])])].filter(alive);
}
/**
 * swarm play stop. Records the request, then in every turn reads the session again and signals the supervisor that is current (one
 * may take over from the other during a reload): whoever is in charge when the hand-over ends carries the stop out. Only when none
 * does within the wait, it kills the supervisors and stops agents, clients and server from the fresh session, in that order.
 */
export async function stopFlow(d: StopFlowDeps): Promise<void> {
  let s = d.read();
  if (!s) { d.say('no play session of that name: nothing to stop'); return; }
  const name = s.name;
  const done = (lines: string[]): void => { lines.forEach((l) => d.say(l)); d.say(`session ${name} stopped`); d.clear(); };
  if (s.ended) { done(s.closed ?? ['stopped']); return; }
  if (!supervisorsOf(s, d.alive).length) { // a supervisor that died without cleaning up
    const lines = await d.forced(s);
    s.ended = 'swarm play stop'; s.closed = lines; d.write(s); done(lines); return;
  }
  d.request();
  const signalled = new Set<number>();
  const t0 = d.now();
  let reloading = false;
  for (;;) {
    s = d.read() ?? s;
    if (s.ended || !supervisorsOf(s, d.alive).length) break;
    if (s.reload?.state === 'working') reloading = true;
    for (const pid of supervisorsOf(s, d.alive)) if (!signalled.has(pid)) { signalled.add(pid); try { d.signal(pid, 'SIGTERM'); } catch { /* gone */ } }
    if (d.now() - t0 > (reloading ? (d.reloadWaitMs ?? 270_000) : (d.waitMs ?? 120_000))) break;
    await d.sleep(500);
  }
  const after = d.read() ?? s;
  if (after.ended) { done(after.closed ?? ['stopped']); return; }
  d.say(`the supervisor did not finish in ${Math.round((d.now() - t0) / 1000)} s (or ended without cleaning up): killing it and closing what it started`);
  for (const pid of supervisorsOf(after, d.alive)) { try { d.signal(pid, 'SIGKILL'); } catch { /* gone */ } }
  await d.sleep(300);
  const fresh = d.read() ?? after; // the supervisors are gone: nothing writes the file now
  const lines = await d.forced(fresh);
  fresh.ended = 'swarm play stop'; fresh.closed = lines; d.write(fresh); done(lines);
}

// ----- teardown: stops what this session started, by name, and nothing else -----
export type StopDeps = {
  alive: (pid: number, name: string) => boolean; signal: (pid: number, sig: NodeJS.Signals) => void; sleep: (ms: number) => Promise<void>;
  stopClient: (name: string) => Promise<string>; stopServer: (name: string) => Promise<string>; graceMs: number;
};

/** Stops the agent processes: continue (a paused one takes no signal), terminate, wait the grace time, then kill. Marks each stopped first, so the supervisor does not count the exit as a crash. */
export async function stopAgents(s: Session, d: StopDeps): Promise<string[]> {
  const lines: string[] = [];
  const mine = s.agents.filter((a) => a.pid && d.alive(a.pid, a.name));
  for (const a of mine) a.state = 'stopped'; // before the signal: the exit handler must see it was on purpose
  for (const a of mine) { try { d.signal(a.pid!, 'SIGCONT'); d.signal(a.pid!, 'SIGTERM'); } catch { /* gone */ } } // a stopped process takes no signal until continued
  const end = Date.now() + d.graceMs;
  while (mine.some((a) => d.alive(a.pid!, a.name)) && Date.now() < end) await d.sleep(300);
  for (const a of mine) {
    if (d.alive(a.pid!, a.name)) { try { d.signal(a.pid!, 'SIGKILL'); } catch { /* gone */ } lines.push(`agent ${a.name}: killed after ${Math.round(d.graceMs / 1000)} s`); } else lines.push(`agent ${a.name}: stopped`);
    a.state = 'stopped';
  }
  return lines;
}

export async function teardown(s: Session, d: StopDeps): Promise<string[]> {
  const lines = await stopAgents(s, d);
  for (const c of s.clients.filter((x) => x.startedByUs)) { try { lines.push(`client ${c.name}: ${await d.stopClient(c.name)}`); } catch (e) { lines.push(`client ${c.name}: ${(e as Error).message}`); } }
  if (s.server.startedByUs) { try { lines.push(`server ${s.server.name}: ${await d.stopServer(s.server.name)}`); } catch (e) { lines.push(`server ${s.server.name}: ${(e as Error).message}`); } }
  else lines.push(`server ${s.server.name}: left running (this session did not start it)`);
  return lines;
}

// ----- the watcher's decisions: pause with no human (pure) -----
export const EMPTY_BEFORE_PAUSE_MS = 10_000;
export const STARTUP_GRACE_MS = 60_000;
export type WatchState = { paused: boolean; emptySince: number | null; graceUntil: number };
export type Want = { kind: 'pause' } | { kind: 'resume' };

export const newWatch = (now: number, graceMs = STARTUP_GRACE_MS): WatchState => ({ paused: false, emptySince: null, graceUntil: now + graceMs });

/** What to do now, given the names of the humans online. Returns the changed state; the caller applies the wants. */
export function watchStep(st: WatchState, humans: string[], now: number, autoPause: boolean): { st: WatchState; wants: Want[] } {
  const next: WatchState = { ...st };
  const wants: Want[] = [];
  if (humans.length) next.emptySince = null; else next.emptySince ??= now;
  if (autoPause) {
    if (!next.paused && humans.length === 0 && now >= next.graceUntil && now - (next.emptySince ?? now) >= EMPTY_BEFORE_PAUSE_MS) { next.paused = true; wants.push({ kind: 'pause' }); }
    else if (next.paused && humans.length > 0) { next.paused = false; wants.push({ kind: 'resume' }); }
  } else if (next.paused) { next.paused = false; wants.push({ kind: 'resume' }); } // paused at the spend cap, which was raised since: without auto-pause nobody has to come online
  return { st: next, wants };
}

/** The server's player list: a JSON array of names, or {} for nobody (Lua cannot tell an empty array from an empty object). Anything else is an error, never an empty list (an empty list would pause the game on a connected player). */
export function parsePlayers(text: string): string[] {
  let j: unknown;
  try { j = JSON.parse(text); } catch { throw new Error('the player list was not JSON'); }
  if (j && typeof j === 'object' && !Array.isArray(j) && Object.keys(j).length === 0) return [];
  if (!Array.isArray(j)) throw new Error('the player list was not an array');
  if (!j.every((n) => typeof n === 'string')) throw new Error('the player list has a malformed entry');
  return j as string[];
}

// ----- spend and goal, read from the agents' own files -----
// The agent's spend.json is pruned to one hour (its own cap), so a total comes from the ledger it appends to beside it
// (agent/src/budget.ts). spend.json already holds the planner's and the strong model's calls: their own files are not added.

/** What a session had spent before its agents kept a ledger: that sum, and from when on the ledger counts. */
export type SpendSeed = { usd: number; at: number };

/** Whole {"at":..,"usd":..} objects only: a line cut off by a crash counts for nothing and does not spoil the next one. */
const LEDGER_ROW = /\{"at":(\d+),"usd":([0-9.eE+-]+)\}/g;

/** Dollars this session's agents spent since it started. Without a seed (a session started by code with no ledger) it is what their traces hold. */
export function sessionSpend(agents: string[], sinceMs: number, seed?: SpendSeed, root: string = RUNTIME): number {
  if (!seed) return tracedSpend(agents, sinceMs, root);
  const from = Math.max(sinceMs, seed.at);
  let total = seed.usd;
  for (const a of agents) {
    const f = path.join(root, 'agents', a, 'spend.ledger.jsonl');
    if (!fs.existsSync(f)) continue;
    for (const m of fs.readFileSync(f, 'utf8').matchAll(LEDGER_ROW)) if (Number(m[1]) >= from) total += Number(m[2]) || 0;
  }
  return total;
}

/** The model calls in the agents' traces since sinceMs. Only the chat spans: the task and charter spans repeat the same money. */
export function tracedSpend(agents: string[], sinceMs: number, root: string = RUNTIME): number {
  const dir = path.join(root, 'traces');
  if (!fs.existsSync(dir)) return 0;
  let total = 0;
  for (const run of fs.readdirSync(dir)) for (const a of agents) {
    const f = path.join(dir, run, a + '.jsonl');
    if (!fs.existsSync(f) || fs.statSync(f).mtimeMs < sinceMs) continue;
    for (const l of fs.readFileSync(f, 'utf8').split('\n')) {
      if (!l.includes('"swarm.cost_usd"')) continue;
      try {
        const s = JSON.parse(l);
        if (s.name.startsWith('chat ') && Number(s.endTimeUnixNano) / 1e6 >= sinceMs) total += Number(s.attributes['swarm.cost_usd']) || 0;
      } catch { /* a line cut off mid-write */ }
    }
  }
  return total;
}

/** Dollars of the last hour (since the start when that is less): the spend files hold just that. */
export function lastHourSpend(agents: string[], sinceMs: number, now: number = Date.now(), root: string = RUNTIME): number {
  const from = Math.max(sinceMs, now - 3_600_000);
  let total = 0;
  for (const a of agents) {
    const rows = readJson<{ at: number; usd: number }[]>(path.join(root, 'agents', a, 'spend.json'));
    if (Array.isArray(rows)) total += rows.filter((e) => typeof e?.at === 'number' && e.at >= from).reduce((n, e) => n + (Number(e.usd) || 0), 0);
  }
  return total;
}

/** The goal text of the agent's newest task, from the tail of its newest model log (the first request of a task carries it). */
export function currentGoal(agent: string, sinceMs: number, root: string = RUNTIME): string | undefined {
  const dir = path.join(root, 'traces');
  if (!fs.existsSync(dir)) return undefined;
  const runs = fs.readdirSync(dir).map((r) => path.join(dir, r, agent + '.model.jsonl')).filter((f) => fs.existsSync(f) && fs.statSync(f).mtimeMs >= sinceMs).sort();
  const f = runs[runs.length - 1];
  if (!f) return undefined;
  const size = fs.statSync(f).size;
  const fd = fs.openSync(f, 'r');
  try {
    const len = Math.min(size, 1_500_000);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    for (const l of buf.toString('utf8').split('\n').reverse()) {
      if (!/"from":0\b/.test(l)) continue;
      const m = /Your goal (?:now|after that): ([^\\\n]{1,160})/.exec(l);
      if (m) return m[1].trim();
      // An order: the words after its number, the NOW mark and the agent's name (the text is JSON in the log: \" is a quote).
      const o = /(?:Your task now is this order,|Your FIRST job, before your goal,|A new order) from the owner's side: \\"(?:p\d+: )?(?:NOW )?(?:\w+: ){0,2}([^\\\n]{1,160})/.exec(l);
      if (o) return o[1].trim();
      if (/"content":"(?:[^"\\]|\\.){0,400}do the most useful thing there is to do on this planet/.test(l)) return 'the most useful thing on this planet';
    }
  } finally { fs.closeSync(fd); }
  return undefined;
}

// ----- status text -----
/** The stage an agent plays (agent/src/resume.ts writeStage), from its stage file when it was written in this session; undefined for a one-charter run. */
export function currentStage(agent: string, sinceMs: number, root: string = RUNTIME): { stage: number; of: number; charter: string } | undefined {
  const f = path.join(root, 'agents', agent, 'stage.json');
  try {
    if (fs.statSync(f).mtimeMs < sinceMs) return undefined;
    const j = JSON.parse(fs.readFileSync(f, 'utf8'));
    return Number.isInteger(j?.stage) && Number.isInteger(j?.of) && j.of > 1 && typeof j.charter === 'string' ? { stage: j.stage, of: j.of, charter: j.charter } : undefined;
  } catch { return undefined; }
}

export type Live = { /** What the agents last heard about the subscription's limits. */ plan?: PlanState; /** pace/settings.json of the game. */ paceOn?: boolean; online?: string[]; grafana: boolean; goals: Record<string, string | undefined>; /** Stage of each agent playing a chain of charters. */ stages?: Record<string, { stage: number; of: number; charter: string } | undefined>; spent: number; lastHour?: number; alive: (a: SessionAgent) => boolean; now?: number };
const age = (ms: number) => { const m = Math.round(ms / 60_000); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`; };

/** The last hour's spend and, at that rate, when the session cap is reached (local time). */
function rateLine(s: Session, spent: number, lastHour: number, now: number): string {
  const span = Math.min(3_600_000, now - Date.parse(s.startedAt));
  const head = `rate      $${lastHour.toFixed(2)} in the last hour`;
  if (s.capReached || spent >= s.sessionCap) return head + '; the session cap is reached';
  if (lastHour <= 0 || span < 60_000) return head + '; no estimate of when the session cap is reached';
  const left = ((s.sessionCap - spent) / lastHour) * span;
  if (left > 30 * 86_400_000) return head + '; at this rate the session cap is more than 30 days away';
  const at = new Date(now + left), day = at.toDateString() === new Date(now).toDateString() ? '' : `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')} `;
  return `${head}; at this rate the session cap is reached at ${day}${at.toTimeString().slice(0, 5)} (in ${age(left)})`;
}

export function statusLines(s: Session, live: Live): string[] {
  const up = sessionAlive(s);
  const l: string[] = [];
  l.push(`play session ${s.name}: ${up ? `running, supervisor pid ${s.supervisor}, up ${age((live.now ?? Date.now()) - Date.parse(s.startedAt))}` : 'NOT running (the supervisor is gone: run swarm play stop ' + s.name + ' to clean up)'}`);
  l.push(`server    ${s.server.name}  seed ${s.server.seed ?? '?'}  default map settings  port ${s.server.port}/udp  bound to ${s.server.bind.address}  autosave every 10 min`);
  if (s.map) { l.push('map       ' + s.map.line); l.push('          ' + s.map.verdict + (s.map.kept ? ` (${s.map.kept})` : '')); }
  joinLines(s.server.bind, s.server.port, undefined, s.server.bind.mode !== 'local').forEach((j, i) => l.push((i === 0 ? 'join      ' : '          ') + j));
  l.push(`game      auto-pause ${s.server.autoPause ? 'on' : 'off'}; ${s.paused ? 'PAUSED now (no human online; the agents wait)' : 'running'}`);
  const names = new Set(s.agents.map((a) => a.name));
  const now = live.now ?? Date.now();
  const since = (t: number) => `since ${new Date(t).toTimeString().slice(0, 5)} (${age(now - t)})`;
  for (const c of s.clients) if (c.lost?.down) l.push(`client    ${c.name.padEnd(8)} NOT running ${since(c.lost.since)}; ${c.lost.tries} start${c.lost.tries === 1 ? '' : 's'} tried, next in ${Math.max(0, Math.round((c.lost.nextAt - now) / 1000))} s or under way${c.lost.error ? ': ' + c.lost.error : ''}`);
  l.push(`online    ${live.online ? (live.online.length ? live.online.map((n) => `${n} (${names.has(n) ? 'agent' : 'human'})`).join(', ') : 'nobody') : 'unknown (the server did not answer)'}`);
  for (const a of s.agents) {
    const lost = s.clients.find((c) => c.name === a.name)?.lost?.down;
    const down = a.modelDown && !a.modelDown.stale && a.state === 'running' && !s.paused && live.alive(a) ? `model failing ${since(a.modelDown.since)}: ${a.modelDown.error}` : undefined;
    const state = (lost ? 'waiting for its client' : down ?? (a.state === 'exited' ? `exited (${a.exit ?? '?'})` : a.state === 'stopped' ? 'stopped' : !live.alive(a) ? 'not running' : s.paused ? 'paused' : a.state)) + (a.restarts ? `, restarted ${a.restarts} time${a.restarts > 1 ? 's' : ''}` : '');
    if (a.retry && a.state === 'exited' && !lost) {
      const wait = Math.max(0, Math.round((a.retry.at - (live.now ?? Date.now())) / 1000));
      const notReady = /not ready|does not answer|still open/.test(a.retry.reason);
      l.push(`agent     ${a.name.padEnd(8)} ${notReady ? 'client not ready' : state}, next try in ${wait} s${a.retry.reason ? ': ' + a.retry.reason : ''}`);
      continue;
    }
    l.push(`agent     ${a.name.padEnd(8)} ${state.padEnd(14)} goal: ${live.goals[a.name] ?? '(none seen yet)'}${live.stages?.[a.name] ? `  [stage ${live.stages[a.name]!.stage} of ${live.stages[a.name]!.of}: ${live.stages[a.name]!.charter}]` : ''}`);
  }
  l.push(`spend     $${live.spent.toFixed(2)} of $${s.sessionCap.toFixed(2)} session cap${s.capReached ? ' (REACHED: agents stopped)' : ''}; agent cap $${s.agentCap.toFixed(2)} per hour each; model ${s.model}${billingOf(s.opts) === 'subscription' ? '; nominal at list price, not billed' : ''}`);
  l.push(`billing   ${billingOf(s.opts) === 'subscription' ? planLine(live.plan, s.opts?.maxShare ?? DEFAULT_MAX_SHARE, now) : 'API credits (profile swarm)'}`);
  if (billingOf(s.opts) === 'subscription') l.push(`          ${weekLine(s.planStart, live.plan, now)}`, `pace      ${paceLine(live.plan, live.paceOn ?? true, now)}`);
  if (live.lastHour !== undefined) l.push(rateLine(s, live.spent, live.lastHour, live.now ?? Date.now()));
  l.push(`mode      charter ${s.charter}, team board ${s.team ? 'on' : 'off'}, Jev shadow ${s.jev ? 'on' : 'off'}, ownership ${s.ownership ?? 'norm'}${s.opts?.stream ? ', stream on' : ''}`);
  l.push(`watch     ${LIVE_PAGE}  (Grafana ${live.grafana ? 'up' : 'not running: swarm obs up'})`);
  if (s.reloads) {
    const at = s.reload?.doneAt ?? s.reload?.startedAt;
    l.push(`reloaded  ${s.reloads} time${s.reloads > 1 ? 's' : ''}; last ${at ? new Date(at).toTimeString().slice(0, 8) + ' (' + Math.max(0, Math.round(((live.now ?? Date.now()) - at) / 1000)) + ' s ago)' : 'time unknown'}${s.reload?.state === 'failed' ? ' (a later reload FAILED: ' + (s.reload.error ?? '?').slice(0, 60) + ')' : ''}`);
  }
  for (const n of s.notes.slice(-3)) l.push('note      ' + n);
  return l;
}
