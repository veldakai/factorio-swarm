// swarm play start | status | stop. The supervisor of a play session: starts (or reuses) a named server on the game's default map,
// the agents' clients and one agent process per client, then keeps watch while it runs: pauses the game and the agents when no human
// is online, stops the agents at the session's spend cap. It stops only what it started, by name, on Ctrl-C, SIGTERM or swarm play stop. RCON is used here as an operator tool only: the agents never get it.
import { execFile, spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { randomInt } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { moveSession, treeRestorer } from './candidate.ts';
import { run } from './land.ts';
import { MAIN_ROOT, ROOT, RUNTIME, serverDir, readJson, writeJson } from './paths.ts';
import { flag, isRunning, parseArgs, sleep, withTimeout } from './proc.ts';
import { lockDir, takeLock } from './lock.ts';
import { Rcon } from './rcon.ts';
import { discardServer, mapLine, mapVerdict, notCheckedLine, pickMap, pickMapRefusal, randomSeed, scanServer, tryScan, verdictLine, type MapReport, type NotChecked } from './play-map.ts';
import { createServer, freePorts, loadServer, serverRunning, setAutoPause, setGamePassword, startServer, stopServer } from './server.ts';
import { cleanAtStart, clientRunning, loadClient, setProfile, startClient, stopClient } from './client.ts';
import { startTile } from './obs.ts';
import { nodeBin } from './node-bin.ts';
import { availableGb, preflight, requireRoom, staggerClientStart } from './eval/slots.ts';
import { Board } from '../../agent/src/board.ts';
import { Rulebook } from '../../agent/src/rulebook.ts';
import { STANDING_RULE } from '../../agent/src/prompt.ts';
import { readEffort } from '../../agent/src/effort.ts';
import { DEFAULT_MAX_SHARE, markWeek, paceOn, readPlan } from './plan-limit.ts';
import {
  SAVE_WAIT_MS, STEP_MAX_MS, SUPERVISOR_ARG, USAGE, addReloadStep, clearStopRequest, startOrClean, stopFlow, stopRequested, writeStopRequest, adopt, adoptRefusal, handover, reapAgents, reloadRefusal, signalGate, strayAgentPids, stopAgents, parsePlayers, buildAgents, currentGoal, currentStage, describeAgent, formatChecks, joinLines, newWatch, note, parsePlayStart, readSession, realCheckDeps, resolvePassword, runChecks, scrub,
  restartDecision, restartTimers, RESTART_MAX_PER_HOUR, RESTART_SLOW_MS, reloadFailureLine, secretValues, sessionAlive, sessionDir, lastHourSpend, sessionSpend, statusLines, tracedSpend, teardown, watchStep, writeSession, GRAFANA,
  type PlayOpts, type Session, type StopDeps, type Want,
  billingOf, planCheck, reloadChecks, parseCaps, withCaps, type Caps, clientKeeper, modelLines,
  serverLook, SERVER_MISSES,
  agentChange, agentsRefusal, dropAgent, parseAgents, removeAgents, spendAgents, withAgents, AGENTS_KNOWN, agentList, knowsAgents, parseRemove, putBackPlan, parseStreamFlag, RELOAD_BOOLS, STREAM_KNOWN, streamKeeper, withStream,
} from './play.ts';

const TICK_MS = 5000;
const AGENT_STAGGER_MS = 3000;
const GRACE_MS = 30_000;
/** The names of the connected players, for the pause. Names only: where a human is stays between them and what the agents see. */
const PLAYERS_LUA = 'local o={} for _,p in pairs(game.connected_players) do o[#o+1]=p.name end rcon.print(helpers.table_to_json(o))';

/** A running client whose window OBS cannot capture. */
const hiddenClient = (n: string): boolean => { try { const c = loadClient(n); return c.profile === 'background' && clientRunning(c); } catch { return false; } };

const realStopDeps = (graceMs = 30_000): StopDeps => ({
  alive: (pid, name) => isRunning(pid, `agent run ${name}`), signal: (pid, sig) => process.kill(pid, sig), sleep, graceMs,
  stopClient, stopServer,
});

export async function playCommand(sub: string | undefined, rest: string[]): Promise<void> {
  if (sub === 'start') return startSession(parsePlayStart(rest));
  if (sub === 'map') { const m = await import('./play-map.ts'); return m.mapCommand(m.parseMapArgs(rest)); }
  if (sub === 'order' || sub === 'orders' || sub === 'unorder' || sub === 'zone' || sub === 'role' || sub === 'candidate') return (await import('./lead-cmd.ts')).leadCommand(sub, rest);
  const a = parseArgs(rest, RELOAD_BOOLS);
  const name = flag(a, 'name') ?? 'play';
  const stream = parseStreamFlag(rest);
  if (a.pos.length || (stream !== undefined && sub !== 'reload')) throw new Error(USAGE);
  if (sub === 'status') return statusCommand(name);
  if (sub === 'stop') return stopCommand(name);
  if (sub === 'reload') {
    const list = flag(a, 'agents') === undefined ? undefined : parseAgents(flag(a, 'agents'));
    const to = flag(a, 'to'), remove = parseRemove(rest);
    let agents: string[] | undefined;
    if (list || remove.length) { // decided before --to moves the worktree
      const s = readSession(name), refused = reloadRefusal(s, name);
      if (refused) throw new Error(refused);
      agents = agentList(name, s!.agents.map((x) => x.name), list, remove, to);
    }
    return to === undefined ? reloadCommand(name, parseCaps(rest), ROOT, undefined, agents, stream) : reloadTo(name, to, parseCaps(rest), agents, stream);
  }
  if (sub === 'adopt') return adoptCommand(name, rest.includes('--check'), flag(a, 'login') !== undefined); // internal: started by the old supervisor
  throw new Error(USAGE);
}

const withRcon = async <T>(name: string, fn: (r: Rcon) => Promise<T>): Promise<T> => {
  const info = loadServer(name);
  const rcon = await withTimeout(Rcon.connect('127.0.0.1', info.rconPort, info.rconPassword), 5000, 'rcon connect');
  try { return await fn(rcon); } finally { rcon.close(); }
};
/** Who is connected. The first replies of a fresh server are not always JSON, so it asks up to three times. */
const players = async (name: string): Promise<string[]> => withRcon(name, async (r) => {
  for (let i = 0; ; i++) {
    try {
      return parsePlayers(await withTimeout(r.lua(PLAYERS_LUA), 8000, 'rcon players'));
    } catch (e) {
      if (i >= 2) throw e;
      await sleep(500);
    }
  }
});

/** Agent state files: the standing rule on playing as a teammate (none in ownership mode open), and a new map's chat ticks start again. */
/** Gives a session without a spend seed one, from its agents' traces, and notes it. */
export function seedSpend(s: Session, root?: string, now = Date.now()): void {
  if (s.spendSeed) return;
  s.spendSeed = { usd: tracedSpend(s.agents.map((a) => a.name), Date.parse(s.startedAt), root), at: now };
  note(s, `spend total seeded from the agents' traces since the start: $${s.spendSeed.usd.toFixed(2)}`);
}

/** What a removed agent held goes back to the board. reader: an agent that stays (reading the tasks counts as a sign of life). */
export async function releaseHeld(board: Board, name: string, reader: string): Promise<number> {
  const held = [...(await board.myClaims(name)), ...(await board.allTasks(reader)).filter((t) => t.state === 'claimed' && t.agent === name)];
  let given = 0;
  for (const h of held) if ((await board.release(name, h.id)).ok) given++;
  return given;
}

/** A reload of a session whose spend cap was reached starts no agent: nothing would stop it again. */
export const mayStart = (s: Pick<Session, 'capReached'>): boolean => !s.capReached;
/** Money already at the cap latches it before any agent starts: the first watch tick would be too late. */
export function capIfSpent(s: Pick<Session, 'capReached' | 'sessionCap'>, spent: number): void { if (spent >= s.sessionCap) s.capReached = true; }

export function seedAgents(o: Pick<PlayOpts, 'agents' | 'ownership'>, newMap: boolean, runtime: string = RUNTIME): void {
  for (const n of o.agents) {
    const book = new Rulebook(path.join(runtime, 'agents', n, 'rulebook.json'));
    const rule = o.ownership === 'open' ? undefined : STANDING_RULE;
    if (newMap) { book.resetHeard(); fs.rmSync(path.join(runtime, 'agents', n, 'stage.json'), { force: true }); } // the stage belongs to the old map
    for (const old of book.all()) if (old.speaker === 'play-session' && old.state === 'active' && old.rule !== rule) book.setState(old.id, 'revoked'); // an older wording, or a rule a saved session left
    if (rule && !book.all().some((r) => r.speaker === 'play-session' && r.state === 'active')) book.add({ words: 'play session standing rule', speaker: 'play-session', tick: 0, kind: 'pattern', rule, scope: { kind: 'permanent', value: '' } });
  }
}

export async function startSession(o: PlayOpts, env: Record<string, string | undefined> = process.env, adopted?: Session): Promise<void> {
  const bootAt = Date.now();
  const adopting = adopted !== undefined; // a reload: the server and the clients run already and are not touched
  const secrets = secretValues(env);
  if (adopting) { const pw = readJson<{ game_password?: string }>(path.join(serverDir(o.name), 'server-settings.json'))?.game_password; if (pw) secrets.push(pw); }
  const say = (l: string) => console.log(scrub(l, secrets));
  const sayPlan = adopting ? () => {} : say;
  const deps = realCheckDeps(env, () => availableGb(spawnSync('vm_stat', { encoding: 'utf8', timeout: 5000 }).stdout ?? ''), freePorts, (n) => { try { return clientRunning(loadClient(n)); } catch { return false; } });
  const refusal = adopting ? undefined : pickMapRefusal(o.pickMap, fs.existsSync(path.join(serverDir(o.name), 'server.json')), o.name);
  if (refusal) throw new Error(refusal); // before anything starts
  const checks = adopting ? [] : await runChecks(o, deps, preflight);
  formatChecks(checks).forEach(say);
  const plan = buildAgents(o, env);
  for (const p of plan) p.argv.push(SUPERVISOR_ARG, String(process.pid)); // an orphaned agent of a dead supervisor is recognised by this (reload fallback)
  // test-only hold of the done report: only in the session named rl, once (the supervisor that holds it removes the variable, so nothing it starts inherits it)
  const holdDone = adopting && o.name === 'rl' && env.FSWARM_TEST_HOLD_DONE === '1';
  if (adopting) delete process.env.FSWARM_TEST_HOLD_DONE;
  sayPlan('plan:');
  sayPlan(`  server ${o.name}: default map settings, seed ${o.seed ?? 'random (printed below)'}, bound to ${o.bind.address}, auto-pause ${o.autoPause ? 'on' : 'off'}, autosave on`);
  sayPlan(`  map report: distances from the spawn to water, ores, trees and enemies, read right after a new server is up (not on a saved game), before any client joins${o.pickMap ? `; --pick-map: up to ${o.pickMap} random seeds, the first map that passes is kept` : ''}`);
  sayPlan(`  clients ${o.agents.join(', ')}: ${o.stream ? o.streamProfile : 'background'} profile, parked, never in front`);
  if (o.stream) sayPlan('  stream: control server on 127.0.0.1:4470 for OBS and the Stream Deck (docs/streaming.md); the layout follows this session');
  plan.forEach((p) => sayPlan('  ' + describeAgent(p)));
  sayPlan(`  caps: $${o.agentCap.toFixed(2)} per agent per hour, $${o.sessionCap.toFixed(2)} for the session${billingOf(o) === 'subscription' ? ', nominal at list price' : ''}`);
  sayPlan(`  Claude calls: ${billingOf(o) === 'subscription' ? `your Claude subscription, up to ${o.maxShare ?? DEFAULT_MAX_SHARE} % of a window (--max-share)` : 'API credits, profile swarm (--billing api)'}`);
  if (checks.some((c) => !c.ok)) throw new Error('not starting: fix the FAIL lines above (nothing was started)');
  const password = adopting ? '' : resolvePassword(o, env); // a non-local bind never goes without one; before anything is touched
  if (!o.dryRun && !adopting) cleanAtStart(say);
  if (o.dryRun) { say(o.bind.mode === 'local' ? 'dry run: nothing was started' : 'dry run: nothing was started (a game password would be ' + (o.passwordEnv ? 'read from ' + o.passwordEnv : 'generated') + ')'); return; }
  if (password) secrets.push(password);

  let release = await takeLock(lockDir('play', o.name), { what: `play session ${o.name}`, timeoutMs: adopting ? 20_000 : 2000 });
  const stale = adopting ? undefined : readSession(o.name);
  if (stale && !sessionAlive(stale) && !stale.ended) { say('a session of this name ended without cleaning up: closing what it left'); (await teardown(stale, realStopDeps(5000))).forEach(say); }

  const s: Session = adopting ? adopt(adopted!, process.pid) : {
    name: o.name, supervisor: process.pid, startedAt: new Date().toISOString(), owners: o.owners,
    server: { name: o.name, port: 0, bind: o.bind, autoPause: o.autoPause, startedByUs: false, created: false },
    clients: [], agents: o.agents.map((name) => ({ name, state: 'starting' as const })), agentCap: o.agentCap, sessionCap: o.sessionCap, model: o.model, charter: o.charter,
    jev: plan.some((p) => p.shadowJev), team: o.team, ownership: o.ownership, paused: false, humans: [], capReached: false, notes: [], opts: o, restartHistory: {},
  };
  // A new session counts from its ledger alone. One adopted from code without a ledger is seeded once, now, while no agent of it runs.
  if (!adopting) s.spendSeed = { usd: 0, at: Date.parse(s.startedAt) };
  else seedSpend(s);
  s.root = ROOT;
  let ceded = false; // after the new supervisor took over the file, the old one writes nothing
  const persist = (): void => { if (!ceded) writeSession(s); };
  let reloadHook: () => void = () => say('reload ignored: the session is still starting');
  const children = new Map<string, ChildProcess>();
  let watch = newWatch(Date.now(), GRACE_MS);
  let stopping: Promise<void> | undefined;
  let serverMisses = 0; // failed looks at the server process in a row
  const restarts = restartTimers(); // pending agent restarts: cleared by a hand-over and by shutdown
  // lost clients are started again; the password of an adopted session comes from the server settings
  let clientPassword = '';
  let startOne: (p: (typeof plan)[number]) => void = () => {}; // the launcher of step 3
  const keeper = clientKeeper(s, {
    now: Date.now,
    running: (n) => { try { return clientRunning(loadClient(n)); } catch { return false; } },
    start: async (n) => {
      // memory only: a session that already runs gets its client back on a busy machine too (the first start checks the load)
      requireRoom(o.stream && o.streamProfile === 'stream' ? 3 : 1, Infinity);
      await staggerClientStart();
      if (stopping || ceded || gate.handing) throw new Error('the session is stopping or reloading');
      await startOrClean(n, () => startClient(n, `127.0.0.1:${s.server.port}`, { size: o.size, attached: false, profile: o.stream ? o.streamProfile : 'background', ...(clientPassword ? { password: clientPassword } : {}) }), stopClient);
    },
    stopAgent: async (n) => { (await stopAgents({ ...s, agents: s.agents.filter((a) => a.name === n) }, realStopDeps(GRACE_MS))).forEach(say); },
    startAgent: (n) => { const p = plan.find((x) => x.name === n); if (p && mayStart(s)) startOne(p); },
    mayAct: () => !stopping && !ceded && !gate.handing,
    note: (t) => { note(s, scrub(t, secrets)); say(t); },
    persist: () => persist(),
    giveUp: (n, why, notStopped) => { dropAgent(s, n, scrub(why, secrets), notStopped); say(`agent ${n} not added: ${scrub(why, secrets).slice(0, 160)}; the session goes on without it`); },
  });
  const shutdown = (why: string): Promise<void> => (stopping ??= (async () => {
    note(s, ` stopping: ${why}`);
    restarts.hold();
    clearInterval(timer);
    await Promise.race([keeper.settled(), sleep(60_000)]); // a client that is starting is stopped with the others, not left behind
    await streaming.stop().catch(() => {});
    s.closed = await teardown(s, realStopDeps(30_000));
    s.closed.forEach(say);
    s.ended = why;
    s.ready = false;
    persist();
    release();
  })());
  // A streamed session: the stream control server (in this process, or one that runs already), the tile server and capturable clients.
  const streaming = streamKeeper({
    now: Date.now,
    control: async () => (await import('./stream/run.ts')).controlState(),
    start: async () => (await import('./stream/run.ts')).startStream({ follow: o.name }),
    tile: () => startTile(),
    hidden: () => s.clients.filter((c) => !c.lost && !s.removing?.includes(c.name) && hiddenClient(c.name)).map((c) => c.name),
    toWatch: async (n) => { await withTimeout(setProfile(n, 'watch'), 10_000, `client ${n}: watch profile`); },
    note: (t) => { if (s.reload?.state === 'working') addReloadStep(s, t); note(s, t); say(t); persist(); },
  });
  let timer: ReturnType<typeof setInterval> = setInterval(() => {}, 1 << 30);
  // a stop request while a reload hands the session over would tear the server down under the new supervisor: it waits for the outcome
  const gate = signalGate(o.name, say, (sig) => { say(`${sig}: stopping the session`); void shutdown(sig).finally(() => process.exit(0)); });
  for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => gate.onSignal(sig));
  if (adopting) gate.begin(); // a stop signal while this supervisor takes over waits until it is ready
  process.on('SIGUSR2', () => reloadHook());
  if (!adopting) clearStopRequest(o.name);
  const stopAsked = (): boolean => stopRequested(o.name, s.startedAt);
  persist();

  try {
    if (!adopting) {
    // 1. the server
    let mapReport: MapReport | undefined; let mapKept: string | undefined; let notChecked: string | undefined;
    const dir = serverDir(o.name);
    const marker = path.join(dir, 'play-session.json');
    if (fs.existsSync(path.join(dir, 'server.json'))) {
      if (!fs.existsSync(marker)) throw new Error(`server ${o.name} exists and was not made by swarm play: pick another --name`);
      const info = loadServer(o.name);
      if (o.seed !== undefined && info.seed !== o.seed) throw new Error(`server ${o.name} has seed ${info.seed}, not ${o.seed}: stop the session, remove runtime/servers/${o.name} or pick another --name`);
      if (!serverRunning(info)) { setAutoPause(o.name, o.autoPause); setGamePassword(o.name, password); }
      else if (password) throw new Error('the running server has no game password: stop it first (a non-local bind needs one)');
      else if (readJson<{ auto_pause?: boolean }>(path.join(dir, 'server-settings.json'))?.auto_pause !== o.autoPause) throw new Error('the running server has the other auto-pause setting: stop it first');
      s.server.seed = info.seed;
      notChecked = 'existing game'; // the scan generates chunks: not into a saved world
    } else if (o.pickMap) {
      // --pick-map: each try is a fresh server (no client yet); a hard map is stopped and its save deleted before the next seed
      const openFresh = async (seed: number): Promise<MapReport | NotChecked> => {
        await createServer(o.name, { seed, autoPause: o.autoPause, gamePassword: password });
        writeJson(marker, { by: 'swarm play', seed, created: s.startedAt });
        s.server.seed = seed; s.server.created = true; persist();
        const started = await startServer(o.name, o.bind.mode === 'local' ? false : o.bind.address);
        s.server.startedByUs = true; s.server.port = started.port; persist();
        return tryScan(() => scanServer(o.name)); // a failed scan keeps this server
      };
      const picked = await pickMap(o.pickMap, {
        open: openFresh, seeds: randomSeed, say: (l) => say('map       ' + l),
        close: async () => { await discardServer(o.name, 'play-session.json'); s.server.startedByUs = false; s.server.created = false; persist(); },
      });
      mapReport = picked.report; mapKept = picked.why; notChecked = picked.notChecked;
    } else {
      const seed = o.seed ?? randomInt(1, 2 ** 31 - 1);
      await createServer(o.name, { seed, autoPause: o.autoPause, gamePassword: password });
      writeJson(marker, { by: 'swarm play', seed, created: s.startedAt });
      s.server.seed = seed; s.server.created = true;
    }
    let info = loadServer(o.name);
    if (!serverRunning(info)) { info = await startServer(o.name, o.bind.mode === 'local' ? false : o.bind.address); s.server.startedByUs = true; }
    s.server.port = info.port;
    persist();
    // a session stopped while it was paused leaves the pause in its save, and nobody could walk
    if (!adopting && !s.server.created) await withRcon(o.name, (r) => withTimeout(r.lua('game.tick_paused = false rcon.print("ok")'), 8000, 'rcon resume')).catch((e) => note(s, `resume failed: ${(e as Error).message.slice(0, 80)}`));
    // the map report: operator RCON, read-only, before any client joins; kept in the session file for status, never given to an agent
    if (!mapReport && notChecked === undefined) { const got = await tryScan(() => scanServer(o.name)); if ('notChecked' in got) notChecked = got.notChecked; else mapReport = got; }
    if (notChecked !== undefined) {
      say('map       ' + notCheckedLine(notChecked));
      if (stale?.map && notChecked === 'existing game') { s.map = stale.map; say('map       stored at the start of this world: ' + stale.map.line); say('          ' + stale.map.verdict); persist(); }
    }
    if (mapReport) {
      const v = mapVerdict(mapReport);
      s.map = { line: mapLine(mapReport), verdict: verdictLine(v, !!o.pickMap), ...(mapKept ? { kept: mapKept } : {}) };
      say('map       ' + s.map.line); say('          ' + s.map.verdict); persist();
    }
    say(`server ${o.name} is up, seed ${s.server.seed}, default map`);
    joinLines(o.bind, info.port, undefined, !!password).forEach((l) => say('JOIN  ' + l));
    if (password && !o.passwordEnv) console.log('GAME PASSWORD (shown once, not saved by this command): ' + password);

    // 2. the clients (one at a time, 5 s apart; each needs 2.5 GB free)
    requireRoom(o.stream && o.streamProfile === 'stream' ? o.agents.length * 3 : o.agents.length); // a stream-profile client needs about 4.9 GB, a background one 1.8
    for (const n of o.agents) {
      await staggerClientStart();
      s.clients.push({ name: n, startedByUs: true });
      persist();
      await startClient(n, `127.0.0.1:${info.port}`, { size: o.size, attached: false, profile: o.stream ? o.streamProfile : 'background', ...(password ? { password } : {}) });
      say(`client ${n}: in game (${o.stream ? o.streamProfile : 'background'}, parked)`);
    }

    }
    // 3. the agents
    clientPassword = password || (o.bind.mode === 'local' ? '' : readJson<{ game_password?: string }>(path.join(serverDir(o.name), 'server-settings.json'))?.game_password ?? '');
    if (!adopting) seedAgents(o, s.server.created);
    else { // an added agent starts with the standing rule and no chat or stage of an earlier map
      const added = s.clients.filter((c) => c.lost?.added).map((c) => c.name);
      if (added.length) seedAgents({ agents: added, ownership: o.ownership }, true);
    }
    fs.mkdirSync(sessionDir(o.name), { recursive: true });
    const restartedAt = new Map<string, number[]>(Object.entries(s.restartHistory ?? {}));
    const launch = (p: (typeof plan)[number], again = false): void => {
      const log = fs.createWriteStream(path.join(sessionDir(o.name), `agent-${p.name}.log`), { flags: 'a' });
      const child = spawn(nodeBin(), p.argv, { cwd: ROOT, env: p.env, stdio: ['ignore', 'pipe', 'pipe'] });
      children.set(p.name, child);
      const a = s.agents.find((x) => x.name === p.name)!;
      a.pid = child.pid; a.state = 'running'; delete a.exit; delete a.retry;
      if (a.modelDown) a.modelDown.stale = true;
      let lastSummary = '', lastError = '';
      for (const stream of [child.stdout, child.stderr]) stream.on('data', (d: Buffer) => { const t = scrub(d.toString('utf8'), secrets); log.write(t); const m = t.match(/^summary .*$/gm); if (m) lastSummary = m[m.length - 1]; const e = t.match(/^swarm: .*$/gm); if (e) lastError = e[e.length - 1].slice(7, 200); if (children.get(p.name) === child && modelLines(a, t)) persist(); });
      child.on('exit', (code, sig) => {
        if (children.get(p.name) !== child) { log.end(); return; } // a late exit of a process that was replaced
        if (a.modelDown) a.modelDown.stale = true;
        const stoppedByUs = a.state === 'stopped';
        a.state = stoppedByUs ? 'stopped' : 'exited'; a.exit = sig ?? `code ${code}`; log.end();
        const why = `agent ${p.name} exited (${a.exit})${lastSummary ? ': ' + lastSummary : ''}`;
        if (!stoppedByUs && !stopping && keeper.missing(p.name)) { note(s, `${why}; it waits for its client`); persist(); return; }
        const d = restartDecision(restartedAt.get(p.name) ?? [], Date.now(), { stopping: !!stopping, capReached: s.capReached, stoppedByUs });
        if (!d.restart) { if (!stoppedByUs && !stopping) note(s, `${why}; not restarted: ${d.why}`); persist(); return; }
        restartedAt.set(p.name, d.history);
        s.restartHistory = Object.fromEntries(restartedAt);
        note(s, `${why}; ${d.slow ? `${RESTART_MAX_PER_HOUR} fast restarts used in the last hour, trying again every ${RESTART_SLOW_MS / 1000} s` : 'restarting'} in ${d.delayMs / 1000} s (restart ${(a.restarts ?? 0) + 1})`);
        a.retry = { at: Date.now() + d.delayMs, reason: lastError };
        persist();
        const again = (): void => {
          if (stopping || s.capReached || ceded || gate.handing) return;
          if (a.state === 'running') return; // started meanwhile, with its client
          if (s.paused) { restarts.schedule(p.name, 2000, again); return; } // in a paused game nothing an agent does shows, so its start would fail: it comes back with the game
          delete a.retry;
          if (keeper.missing(p.name)) { if (!d.slow) restartedAt.get(p.name)?.pop(); persist(); return; } // the wait for the client is no restart
          a.restarts = (a.restarts ?? 0) + 1;
          launch(p, true);
          persist();
        };
        restarts.schedule(p.name, d.delayMs, again);
      });
      say(`agent ${p.name}: ${again ? 'restarted' : 'started'} (pid ${child.pid}), log ${path.join(sessionDir(o.name), `agent-${p.name}.log`)}`);
    };
    startOne = (p) => launch(p, true);
    const startAgents = async (): Promise<void> => {
      capIfSpent(s, sessionSpend(spendAgents(s), Date.parse(s.startedAt), s.spendSeed));
      if (!mayStart(s)) { for (const a of s.agents) { a.state = 'stopped'; delete a.pid; } note(s, `session cap $${s.sessionCap.toFixed(2)} was reached before the reload: no agent started (swarm play reload --session-cap raises it)`); persist(); return; }
      for (const p of plan) {
        if (s.clients.some((c) => c.name === p.name && c.lost?.added)) continue; // the watch starts its client, then it
        if (adopting && keeper.missing(p.name)) { const a = s.agents.find((x) => x.name === p.name)!; a.state = 'stopped'; delete a.pid; persist(); continue; } // its client is gone: the keeper starts both
        launch(p);
        const a = s.agents.find((x) => x.name === p.name)!;
        if (adopting && s.paused && a.pid) { try { process.kill(a.pid, 'SIGSTOP'); } catch { /* gone */ } } // the game is paused: the agents wait with it
        if (adopting && s.reload?.stoppedAt) { const l = `agent ${p.name}: running again, away ${((Date.now() - s.reload.stoppedAt) / 1000).toFixed(1)} s`; addReloadStep(s, l); say(l); }
        persist();
        await sleep(AGENT_STAGGER_MS);
      }
    };
    await startAgents();
    // A reload stops the stream control server if it was ours and the new supervisor starts it again; OBS is left as it is (no OBS call here).
    if (o.stream && adopting) await Promise.race([streaming.begin(), sleep(30_000)]); // never throws; what takes longer goes on beside the watch
    else if (o.stream) {
      try { say((await (await import('./stream/launch.ts')).startObs()).split('\n').join('; ')); } catch (e) { say(`OBS not started: ${(e as Error).message} (swarm stream obs)`); }
      await streaming.start();
    }
    say(`watch: ${GRAFANA}/d/swarm-live   status: ./swarm play status --name ${o.name}   stop: Ctrl-C here or ./swarm play stop --name ${o.name}`);
    if (o.autoPause) say(`the game pauses (and the agents wait) while no human is online, after a ${GRACE_MS / 1000} s start-up grace`);

    // 4. watch (the start-up grace counts from here, not from the start of the server and clients)
    watch = newWatch(Date.now(), GRACE_MS);
    watch.paused = s.paused; // a reload keeps a paused game paused
    const since = Date.parse(s.startedAt);
    let busy = false;
    let resolveWatch: () => void = () => {};
    const startTimer = (): void => {
      timer = setInterval(() => {
        if (busy || stopping) return;
        busy = true;
        void tick().catch((e) => note(s, `watch: ${(e as Error).message.slice(0, 120)}`)).finally(() => { busy = false; persist(); if (stopping) resolveWatch(); });
      }, TICK_MS);
    };

    // The old supervisor's side of swarm play reload (SIGUSR2 from the command): hand the session to a new process, or put everything back.
    const doHandover = async (): Promise<void> => {
      if (gate.handing || stopping) return;
      gate.begin();
      const waiting = restarts.hold(); // a crashed agent waiting for its restart is not started by this supervisor while the new one takes over
      let child: ChildProcess | undefined;
      const req = readJson<{ cli?: string; restore?: { tree: string; commit: string } }>(path.join(sessionDir(o.name), 'reload-request.json'));
      const cli = req?.cli ?? path.join(ROOT, 'rig/src/cli.ts');
      s.ready = false;
      s.reload = { startedAt: Date.now(), steps: [], state: 'working' };
      const step = (text: string): void => { addReloadStep(s, text); say(text); persist(); };
      const r = await handover({
        step,
        login: () => askNewCode(cli, o.name, process.env, STEP_MAX_MS.login!),
        restoreTree: treeRestorer(req?.restore),
        pauseWatch: async () => { clearInterval(timer); const end = Date.now() + 15_000; while ((busy || keeper.busy()) && Date.now() < end) await sleep(100); if (busy) throw new Error('a watch step did not finish in 15 s'); if (keeper.busy()) throw new Error('a lost client is being started again: reload when it is in game'); },
        resumeWatch: () => startTimer(),
        stopAgents: async () => { const lines = await stopAgents(s, realStopDeps(GRACE_MS)); s.reload!.stoppedAt = Date.now(); return lines; },
        startAgents: async () => { for (const p of putBackPlan(plan, s)) { launch(p, true); persist(); await sleep(AGENT_STAGGER_MS); } },
        save: () => saveGame(o.name),
        stopStream: () => streaming.stop(),
        startStream: async () => { if (o.stream) await streaming.begin(); },
        spawnNew: async () => {
          release(); // the new supervisor takes the lock of the session
          const out = fs.openSync(path.join(sessionDir(o.name), 'supervisor.log'), 'a');
          const nextEnv = (): NodeJS.ProcessEnv => { const e = { ...process.env }; if (o.name !== 'rl') delete e.FSWARM_TEST_HOLD_DONE; return e; }; // the hold is for the session rl only
          child = spawn(nodeBin(), [cli, 'play', 'adopt', '--name', o.name], { cwd: path.resolve(path.dirname(cli), '../..'), env: nextEnv(), detached: true, stdio: ['ignore', out, out] });
          child.unref();
          ceded = true; // from here the new supervisor owns session.json
        },
        awaitAdopted: async (maxMs) => {
          const end = Date.now() + maxMs;
          while (Date.now() < end) {
            await sleep(300);
            const cur = readSession(o.name);
            if (cur?.reload?.adoptedBy === child!.pid) return;
            if (child!.exitCode !== null || child!.signalCode !== null) throw new Error(`the new supervisor exited (${child!.exitCode ?? child!.signalCode}); see ${path.join(sessionDir(o.name), 'supervisor.log')}`);
          }
          throw new Error(`the new supervisor did not adopt within ${Math.round(maxMs / 1000)} s`);
        },
        awaitDone: async (maxMs) => {
          const end = Date.now() + maxMs;
          while (Date.now() < end) {
            await sleep(300);
            const cur = readSession(o.name);
            if (cur?.reload?.adoptedBy === child!.pid && cur?.reload?.state === 'done') return;
            if (child!.exitCode !== null || child!.signalCode !== null) throw new Error(`the new supervisor exited (${child!.exitCode ?? child!.signalCode}) before it was done; see ${path.join(sessionDir(o.name), 'supervisor.log')}`);
          }
          throw new Error(`the new supervisor was not done within ${Math.round(maxMs / 1000)} s`);
        },
        abandonNew: async () => {
          if (child && child.exitCode === null && child.signalCode === null) { try { process.kill(child.pid!, 'SIGKILL'); } catch { /* gone */ } await sleep(500); }
          // the agents the new supervisor started (its session file, and the process list in case it died before it wrote them) end before the old supervisor starts its own: never two on one client
          ceded = false; // the new supervisor is dead: this one writes the session file again (the steps below reach the reload command)
          const left = readSession(o.name);
          const mine = new Set([...children.values()].map((c) => c.pid));
          const newSup = child?.pid ?? 0;
          const ps = (): string => spawnSync('ps', ['-axww', '-o', 'pid=,ppid=,command='], { encoding: 'utf8', timeout: 5000 }).stdout ?? '';
          try {
            (await reapAgents(o.agents, { pids: (n) => strayAgentPids(left, n, ps(), mine, newSup), alive: (pid, n) => isRunning(pid, `agent run ${n}`), signal: (pid, sig) => process.kill(pid, sig), sleep, graceMs: GRACE_MS + 5000, say: step })).forEach(step);
          } finally { // the lock comes back also when a stray agent would not die (the error then stops the old agents from starting)
            release = await takeLock(lockDir('play', o.name), { what: `play session ${o.name}`, timeoutMs: 5000 });
          }
        },
      });
      if (r.ok) {
        say('handed over: this supervisor exits, the new one keeps the session');
        say(`THIS TERMINAL NO LONGER CONTROLS THE SESSION (Ctrl-C here stops nothing). It continues under supervisor pid ${child!.pid}, log ${path.join(sessionDir(o.name), 'supervisor.log')}; stop with: ./swarm play stop --name ${o.name}`);
        process.exit(0);
      }
      restarts.release();
      if (r.restored) for (const n of waiting) { const p = plan.find((x) => x.name === n), a = s.agents.find((x) => x.name === n); if (p && a && a.state === 'exited' && !keeper.missing(n)) launch(p, true); } // the put-back may not have reached the agents: start the ones still down, once
      s.reload = { ...(s.reload ?? { startedAt: Date.now(), steps: [] }), state: 'failed', error: r.error, restored: r.restored };
      note(s, `reload failed: ${r.error.slice(0, 100)}; ${r.restored ? 'the old supervisor kept the session' : 'RESTORE INCOMPLETE: ' + r.restoreErrors.join('; ').slice(0, 120)}`);
      s.ready = true; persist();
      say(`reload failed, ${r.restored ? 'old state restored' : 'restore incomplete'}`);
      gate.fellBack(); // a stop asked for during the hand-over is honoured now
    };
    reloadHook = () => { void doHandover().catch((e) => { note(s, `reload: ${(e as Error).message.slice(0, 100)}`); s.ready = true; persist(); gate.fellBack(); }); };
    if (holdDone) { say('test hold: waiting 25 s before reporting done'); await sleep(25_000); } // test-only: a window to fail the reload by hand (docs/play.md)
    if (adopting && s.removing?.length) {
      const board = o.team ? new Board(path.join(RUNTIME, 'games', o.name)) : undefined;
      for (const l of await removeAgents(s, { stopClient, release: async (n) => (board ? releaseHeld(board, n, o.agents[0]!) : 0) })) { addReloadStep(s, l); say(l); }
    }
    s.ready = true;
    if (adopting && s.reload) { s.reload.state = 'done'; s.reload.doneAt = Date.now(); addReloadStep(s, 'session running again under the new supervisor'); }
    persist();
    await new Promise<void>((resolve) => {
      resolveWatch = resolve;
      startTimer();
      if (adopting) gate.fellBack(); // a stop signal that came during the take-over is carried out now
      if (stopAsked()) void shutdown('swarm play stop').finally(() => process.exit(0));
      void stopping?.then(resolve);
      for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => { if (!gate.handing) resolve(); });
    });
    await stopping;
    return;

    async function tick(): Promise<void> {
      if (stopAsked()) { await shutdown('swarm play stop'); return; } // asked for while a reload handed the session over
      const srv = loadServer(o.name);
      const running = serverRunning(srv);
      let pidAlive = !!srv.pid;
      if (!running && srv.pid) { try { process.kill(srv.pid, 0); } catch (e) { pidAlive = (e as NodeJS.ErrnoException).code !== 'ESRCH'; } }
      const look = serverLook(serverMisses, running, pidAlive);
      serverMisses = look.misses;
      if (look.end) { await shutdown('the server stopped'); return; }
      if (!running) {
        const line = `server check failed (${serverMisses} of ${SERVER_MISSES}), its process is still there: looking again`;
        note(s, line);
        say(line); // supervisor.log keeps it: the session notes rotate
      }
      if (o.stream) streaming.step(); // never waits
      keeper.step(); // never waits for a client start
      if (!s.planStart && billingOf(o) === 'subscription') { const p = readPlan(); if (p && p.at >= bootAt) s.planStart = markWeek(p); }
      const spent = sessionSpend(spendAgents(s), since, s.spendSeed);
      if (spent >= o.sessionCap && !s.capReached) {
        s.capReached = true;
        note(s, `session cap $${o.sessionCap.toFixed(2)} reached: agents stopped`);
        for (const a of s.agents) if (a.pid && isRunning(a.pid, `agent run ${a.name}`)) { try { process.kill(a.pid, 'SIGCONT'); process.kill(a.pid, 'SIGTERM'); } catch { /* gone */ } }
      }
      let here: string[];
      try { here = await players(o.name); } catch (e) { note(s, `server did not answer: ${(e as Error).message.slice(0, 80)}`); return; }
      const humans = here.filter((n) => !o.agents.includes(n));
      s.humans = humans;
      const step = watchStep(watch, humans, Date.now(), o.autoPause || s.capReached); // no agents left and nobody there: the base must not stand alone against the biters
      watch = step.st;
      for (const w of step.wants) await apply(w);
      s.paused = watch.paused;
    }

    async function apply(w: Want): Promise<void> {
      if (w.kind === 'pause') {
        try { await withRcon(o.name, (r) => withTimeout(r.lua('game.tick_paused = true rcon.print("ok")'), 8000, 'rcon pause')); } catch (e) { watch.paused = false; note(s, `pause failed: ${(e as Error).message.slice(0, 80)}`); return; }
        for (const a of s.agents) if (a.pid && isRunning(a.pid, `agent run ${a.name}`)) { try { process.kill(a.pid, 'SIGSTOP'); } catch { /* gone */ } }
        note(s, 'no human online: game paused, agents stopped');
      } else {
        for (const a of s.agents) if (a.pid && isRunning(a.pid, `agent run ${a.name}`)) { try { process.kill(a.pid, 'SIGCONT'); } catch { /* gone */ } }
        try { await withRcon(o.name, (r) => withTimeout(r.lua('game.tick_paused = false rcon.print("ok")'), 8000, 'rcon resume')); note(s, `${s.humans.length ? 'a human is online' : 'the spend cap was raised'}: game and agents resumed`); } catch (e) { watch.paused = true; note(s, `resume failed: ${(e as Error).message.slice(0, 80)}`); }
      }
    }
  } catch (e) {
    if (adopting) { // a failed adoption must not stop the server and clients: the old supervisor takes the session back
      clearInterval(timer);
      await streaming.stop().catch(() => {});
      release();
      throw e;
    }
    await shutdown(`start failed: ${(e as Error).message.slice(0, 160)}`);
    throw e;
  }
}

/**
 * Asks the code a reload would start, in the environment it would inherit, whether its agents will have a Claude login. Its lines about Claude; throws
 * with its reason when not. The value after --login keeps older code, which does not know it, from refusing the flag.
 */
export function askNewCode(cli: string, name: string, env: NodeJS.ProcessEnv, timeoutMs: number, bin: string = nodeBin()): Promise<string[]> {
  return new Promise((resolve, reject) => {
    execFile(bin, [cli, 'play', 'adopt', '--name', name, '--check', '--login', 'yes'], { cwd: path.resolve(path.dirname(cli), '../..'), env, timeout: timeoutMs, encoding: 'utf8' }, (err, out, errOut) => {
      if (!err) return resolve(out.split('\n').filter((l) => l.startsWith('claude ')));
      // A string code (ENOENT, EACCES) is from starting it; a numeric one is its exit code and its output says why.
      const code = err.killed ? 'ETIMEDOUT' : typeof err.code === 'string' ? err.code : !`${errOut}${out}`.trim() ? err.signal ?? `exit ${err.code}` : undefined;
      if (code) return reject(new Error(`could not start ${bin}: ${code}`));
      reject(new Error((errOut || out).trim().split('\n').at(-1)!.replace(/^swarm: /, '').slice(0, 700)));
    });
  });
}

/** The new supervisor (started by the old one): checks that the server and the clients still run, then takes the session over. */
async function adoptCommand(name: string, check: boolean, login: boolean): Promise<void> {
  const s = readSession(name);
  const why = adoptRefusal(s, { serverRunning: (n) => { try { return serverRunning(loadServer(n)); } catch { return false; } }, clientRunning: (n) => { try { return clientRunning(loadClient(n)); } catch { return false; } } });
  if (why) throw new Error(`not adopting: ${why}`);
  const req = readJson<{ caps?: Caps; agents?: string[]; stream?: boolean }>(path.join(sessionDir(name), 'reload-request.json'));
  const caps = req?.caps ?? {};
  const capped = withCaps(s!, caps);
  const next = withStream(req?.agents ? withAgents(capped, req.agents) : capped, req?.stream);
  // this process has the environment of the old supervisor when that one started it (not when the reload command did): its login is the agents' login
  if (login || !check) (await reloadChecks(next.opts!, realCheckDeps(process.env, () => 0, freePorts, () => false))).forEach((l) => console.log(l));
  if (check) { console.log(`adopt check ok: the options, the server and the clients are there\n${AGENTS_KNOWN}\n${STREAM_KNOWN}`); return; }
  console.log(`adopting session ${name}`);
  if (Object.keys(caps).length) console.log(`new limits: ${JSON.stringify(caps)}`);
  if (req?.stream !== undefined) console.log(`stream: ${req.stream ? 'on' : 'off'}`);
  await startSession(next.opts!, process.env, next);
}

/** The game saved and the file written: some save file newer than before, no temporary file left, size steady. */
async function saveGame(name: string): Promise<string> {
  const dir = path.join(serverDir(name), 'saves');
  const files = (): { f: string; m: number; size: number }[] => fs.readdirSync(dir).filter((f) => f.endsWith('.zip')).map((f) => ({ f, m: fs.statSync(path.join(dir, f)).mtimeMs, size: fs.statSync(path.join(dir, f)).size }));
  const newest = (): number => Math.max(0, ...files().filter((x) => !x.f.includes('.tmp.')).map((x) => x.m));
  const before = newest();
  const t0 = Date.now();
  await withRcon(name, (r) => withTimeout(r.lua('game.server_save() rcon.print("ok")'), 15_000, 'rcon save'));
  let last = -1;
  while (Date.now() - t0 < SAVE_WAIT_MS) {
    await sleep(500);
    const fl = files();
    if (newest() > before && !fl.some((x) => x.f.includes('.tmp.'))) {
      const top = fl.filter((x) => x.m === newest())[0];
      if (top.size === last) return `saved ${top.f} (${(top.size / 1e6).toFixed(1)} MB) in ${((Date.now() - t0) / 1000).toFixed(1)} s`;
      last = top.size;
    }
  }
  throw new Error(`the save file was not written within ${SAVE_WAIT_MS / 1000} s`);
}

/** swarm play reload --to HASH: moves the session worktree to the candidate, then reloads from it. A reload that leaves the old supervisor in charge puts the worktree back. */
async function reloadTo(name: string, to: string, caps: Caps, agents?: string[], stream?: boolean): Promise<void> {
  const s = readSession(name);
  const refused = reloadRefusal(s, name);
  if (refused) throw new Error(refused);
  const { candidatePath, treeOf } = await import('./lead-cmd.ts');
  const tree = treeOf(s!);
  const before = moveSession(tree, MAIN_ROOT, readJson<{ hash: string }>(candidatePath(name))?.hash, to);
  console.log(`session worktree ${tree}: ${before.slice(0, 7)} -> ${to}`);
  try {
    await reloadCommand(name, caps, tree, { tree, commit: before }, agents, stream); // the supervisor puts it back before it restarts agents
  } catch (e) {
    if (readSession(name)?.supervisor === s!.supervisor) {
      const back = run('git', ['checkout', '-q', '--detach', before], tree);
      console.log(back.ok ? `session worktree put back to ${before.slice(0, 7)}` : `could not put the session worktree back to ${before}: ${back.out}`);
    }
    throw e;
  }
}

/** swarm play reload: asks the running supervisor to hand the session to a new process with the code on disk, and prints each step. */
async function reloadCommand(name: string, caps: Caps = {}, root: string = ROOT, restore?: { tree: string; commit: string }, agents?: string[], stream?: boolean): Promise<void> {
  const t0 = Date.now();
  const out = (l: string): void => console.log(`[+${((Date.now() - t0) / 1000).toFixed(1)}s] ${l}`);
  const s = readSession(name);
  const refused = reloadRefusal(s, name);
  if (refused) throw new Error(refused);
  const change = agents ? agentChange(s!.agents.map((a) => a.name), agents) : { added: [], removed: [] };
  if (agents) {
    const no = agentsRefusal(s!, agents, {
      clientRunning: (n) => { try { return clientRunning(loadClient(n)); } catch { return false; } },
      room: (n) => preflight({ availableGb: availableGb(spawnSync('vm_stat', { encoding: 'utf8', timeout: 5000 }).stdout ?? ''), load: os.loadavg()[0], cores: os.cpus().length, newClients: n }),
    });
    if (no) throw new Error(`not reloading, nothing was touched: ${no}`);
    out(`agents: ${agents.join(', ')}${change.added.length ? `; new: ${change.added.join(', ')}` : ''}${change.removed.length ? `; leaving: ${change.removed.join(', ')}` : ''}`);
  }
  out(`session ${name}: supervisor pid ${s!.supervisor}; checking that the code on disk loads and the server and clients are there`);
  const here = path.join(root, 'rig/src/cli.ts');
  const chk = spawnSync(nodeBin(), [here, 'play', 'adopt', '--name', name, '--check'], { cwd: root, encoding: 'utf8', timeout: 40_000 });
  if (chk.status !== 0) throw new Error(`not reloading, nothing was touched: ${((chk.stderr || chk.stdout || 'the check did not finish') + '').trim().split('\n').slice(-3).join(' | ')}`);
  if (agents && !knowsAgents(chk.stdout)) throw new Error('not reloading, nothing was touched: the code to be loaded does not know --agents or --remove; reload without them, or load newer code');
  if (stream !== undefined && !chk.stdout.split('\n').includes(STREAM_KNOWN)) throw new Error('not reloading, nothing was touched: the code to be loaded does not know --stream or --no-stream; reload without them, or load newer code');
  if (stream !== undefined) out(`stream option: ${stream ? 'on' : 'off'}`);
  fs.mkdirSync(sessionDir(name), { recursive: true });
  writeJson(path.join(sessionDir(name), 'reload-request.json'), { cli: here, restore, at: new Date().toISOString(), ...(Object.keys(caps).length ? { caps } : {}), ...(agents ? { agents } : {}), ...(stream !== undefined ? { stream } : {}) });
  const opts = withCaps(s!, caps).opts;
  if (opts && billingOf(opts) === 'subscription') out(planCheck(opts, readPlan()).detail);
  process.kill(s!.supervisor, 'SIGUSR2');
  const seen = new Set<string>();
  const end = Date.now() + 5 * 60_000;
  let lastSup = s!.supervisor;
  while (Date.now() < end) {
    await sleep(300);
    const cur = readSession(name);
    if (!cur) continue;
    lastSup = cur.supervisor;
    for (const st of cur.reload?.steps ?? []) { const k = st.at + st.text; if (!seen.has(k) && st.at >= t0 - 2000) { seen.add(k); out(st.text); } }
    if (cur.reload?.state === 'done' && cur.reload.startedAt >= t0 - 5000) {
      out(`done: supervisor pid ${s!.supervisor} -> ${cur.supervisor}, server and ${change.removed.length ? 'other ' : ''}clients untouched`);
      if (change.added.length) await awaitAdded(name, change.added, out);
      return;
    }
    if (cur.reload?.state === 'failed' && cur.reload.startedAt >= t0 - 5000) throw new Error(reloadFailureLine(name, cur.reload.error, cur.reload.restored, cur.supervisor));
  }
  throw new Error(`no end in 5 minutes: look at ./swarm play status --name ${name} (supervisor pid ${lastSup}) and runtime/play/${name}/supervisor.log`);
}

export const ADD_WAIT_MS = 6 * 60_000;
/** After the reload: the watch starts each added client and then its agent. Says how that went; throws when one was not added. */
export async function awaitAdded(name: string, added: string[], out: (l: string) => void, d: { read: () => ReturnType<typeof readSession>; sleep: (ms: number) => Promise<unknown>; now: () => number } = { read: () => readSession(name), sleep, now: Date.now }): Promise<void> {
  const open = new Set(added), failed: string[] = [], end = d.now() + ADD_WAIT_MS;
  out(`starting the client of ${added.join(', ')}; the other agents play on`);
  while (open.size && d.now() < end) {
    await d.sleep(1000);
    const s = d.read();
    if (!s || s.ended) throw new Error('the session ended while the new client was starting');
    for (const n of [...open]) {
      const why = s.addFailed?.[n], a = s.agents.find((x) => x.name === n), c = s.clients.find((x) => x.name === n);
      const inGame = !!c && !c.lost?.down;
      if (why) { out(`agent ${n}: NOT added: ${why}`); failed.push(n); }
      else if (a?.state === 'running') out(`agent ${n}: in the game and its agent runs`);
      else if (inGame && (s.paused || s.capReached)) out(`agent ${n}: its client is in the game; the agent starts ${s.capReached ? 'when the session cap is raised' : 'when the game runs again'}`);
      else continue;
      open.delete(n);
    }
  }
  if (failed.length) throw new Error(`${failed.join(', ')} not added; the session goes on as before`);
  if (open.size) throw new Error(`${[...open].join(', ')} not up after ${ADD_WAIT_MS / 60_000} min: see ./swarm play status --name ${name}`);
}

async function statusCommand(name: string): Promise<void> {
  const s = readSession(name);
  if (!s) { console.log(`no play session named ${name}. Start one: ./swarm play start --owner YOUR_NAME`); return; }
  let online: string[] | undefined;
  try { if (serverRunning(loadServer(s.server.name))) online = await players(s.server.name); } catch { /* unknown */ }
  const since = Date.parse(s.startedAt);
  const grafana = await fetch(GRAFANA + '/api/health', { signal: AbortSignal.timeout(1500) }).then((r) => r.ok, () => false);
  const lines = statusLines(s, { plan: readPlan(), paceOn: paceOn(path.join(RUNTIME, 'games', s.server.name)), effort: readEffort(path.join(RUNTIME, 'games', s.server.name)), online, grafana, spent: sessionSpend(spendAgents(s), since, s.spendSeed), lastHour: lastHourSpend(spendAgents(s), since), goals: Object.fromEntries(s.agents.map((a) => [a.name, currentGoal(a.name, since)])), stages: Object.fromEntries(s.agents.map((a) => [a.name, currentStage(a.name, since)])), alive: (a) => !!a.pid && isRunning(a.pid, `agent run ${a.name}`) });
  const [{ zoneLines, roleLines }, { Board }] = await Promise.all([import('./lead-cmd.ts'), import('../../agent/src/board.ts')]);
  const board = Board.forServer(MAIN_ROOT, s.server.name);
  lines.push(...zoneLines(board).map((z) => 'zone      ' + z), ...roleLines(board).map((r) => 'role      ' + r));
  const secrets = secretValues(process.env);
  lines.forEach((l) => console.log(scrub(l, secrets)));
  if (s.closed?.length) s.closed.forEach((l) => console.log('closed    ' + l));
}

async function stopCommand(name: string): Promise<void> {
  await stopFlow({
    read: () => readSession(name), write: writeSession, request: () => writeStopRequest(name), clear: () => clearStopRequest(name),
    alive: (pid) => isRunning(pid, 'cli.ts'), signal: (pid, sig) => process.kill(pid, sig), sleep, now: Date.now, say: (l) => console.log(l),
    forced: (s) => teardown(s, realStopDeps(15_000)), // supervisors are killed before this: agents, clients, server follow in that order
  });
}
