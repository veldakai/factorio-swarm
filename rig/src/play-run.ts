// swarm play start | status | stop. The supervisor of a play session: starts (or reuses) a named server on the game's default map,
// the agents' clients and one agent process per client, then keeps watch while it runs: pauses the game and the agents when no human
// is online, protects each human's surroundings and builds on the team board, stops the agents at the session's spend cap. It stops
// only what it started, by name, on Ctrl-C, SIGTERM or swarm play stop. RCON is used here as an operator tool only: the agents never get it.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { randomInt } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, RUNTIME, serverDir, readJson, writeJson } from './paths.ts';
import { flag, isRunning, parseArgs, sleep, withTimeout } from './proc.ts';
import { lockDir, takeLock } from './lock.ts';
import { Rcon } from './rcon.ts';
import { createServer, freePorts, loadServer, serverRunning, setAutoPause, setGamePassword, startServer, stopServer } from './server.ts';
import { cleanAtStart, clientRunning, loadClient, startClient, stopClient } from './client.ts';
import { availableGb, preflight, requireRoom, staggerClientStart } from './eval/slots.ts';
import { Board } from '../../agent/src/board.ts';
import { Rulebook } from '../../agent/src/rulebook.ts';
import {
  USAGE, parsePlayers, around, buildAgents, currentGoal, describeAgent, formatChecks, inside, joinLines, newWatch, note, parsePlayStart, readSession, realCheckDeps, resolvePassword, runChecks, scrub,
  restartDecision, secretValues, sessionAlive, sessionDir, sessionSpend, statusLines, teardown, union, watchStep, writeSession, GRAFANA,
  type Human, type PlayOpts, type Rect, type Session, type StopDeps, type Want,
} from './play.ts';

const TICK_MS = 5000;
const AGENT_STAGGER_MS = 3000;
const GRACE_MS = 30_000;
const STANDING_RULE = 'Usually leave other players\' builds alone. Think first: whose is it, what is it for, would changing it improve things? Fix, change or remove another\'s build when it clearly improves things (a missing pole, an obsolete or blocking build) and say why. Never change anything inside an area the board marks as a human\'s.';

const PLAYERS_LUA = "local o={} for _,p in pairs(game.connected_players) do o[#o+1]={name=p.name,x=p.position.x,y=p.position.y} end rcon.print(helpers.table_to_json(o))";
/** The box around everything this human built within 150 tiles of them (last_user is the game's own record of who placed it). Name: letters, digits, - and _ only. */
const boxLua = (name: string): string => `local P=game.get_player('${name}') if not P then rcon.print('{}') return end local n,x1,y1,x2,y2=0 for _,e in pairs(P.surface.find_entities_filtered{position=P.position,radius=150,force=P.force}) do local u=e.last_user if u and u.name==P.name then n=n+1 local p=e.position if not x1 or p.x<x1 then x1=p.x end if not y1 or p.y<y1 then y1=p.y end if not x2 or p.x>x2 then x2=p.x end if not y2 or p.y>y2 then y2=p.y end end end rcon.print(helpers.table_to_json({n=n,x1=x1,y1=y1,x2=x2,y2=y2}))`;

const realStopDeps = (graceMs = 30_000): StopDeps => ({
  alive: (pid, name) => isRunning(pid, `agent run ${name}`), signal: (pid, sig) => process.kill(pid, sig), sleep, graceMs,
  stopClient, stopServer,
});

export async function playCommand(sub: string | undefined, rest: string[]): Promise<void> {
  if (sub === 'start') return startSession(parsePlayStart(rest));
  const a = parseArgs(rest);
  const name = flag(a, 'name') ?? 'play';
  if (a.pos.length) throw new Error(USAGE);
  if (sub === 'status') return statusCommand(name);
  if (sub === 'stop') return stopCommand(name);
  throw new Error(USAGE);
}

const withRcon = async <T>(name: string, fn: (r: Rcon) => Promise<T>): Promise<T> => {
  const info = loadServer(name);
  const rcon = await withTimeout(Rcon.connect('127.0.0.1', info.rconPort, info.rconPassword), 5000, 'rcon connect');
  try { return await fn(rcon); } finally { rcon.close(); }
};
/** Who is connected. The first replies of a fresh server are not always JSON, so it asks up to three times. */
const players = async (name: string): Promise<Human[]> => withRcon(name, async (r) => {
  for (let i = 0; ; i++) {
    try {
      return parsePlayers(await withTimeout(r.lua(PLAYERS_LUA), 8000, 'rcon players'));
    } catch (e) {
      if (i >= 2) throw e;
      await sleep(500);
    }
  }
});

/** Agent state files: the standing rule about the human's things, and a new map's chat ticks start again. */
function seedAgents(o: PlayOpts, newMap: boolean): void {
  for (const n of o.agents) {
    const book = new Rulebook(path.join(RUNTIME, 'agents', n, 'rulebook.json'));
    if (newMap) book.resetHeard();
    for (const old of book.all()) if (old.speaker === 'play-session' && old.state === 'active' && old.rule !== STANDING_RULE) book.setState(old.id, 'revoked'); // the older, stricter wording
    if (!book.all().some((r) => r.speaker === 'play-session' && r.state === 'active')) book.add({ words: 'play session standing rule', speaker: 'play-session', tick: 0, kind: 'pattern', rule: STANDING_RULE, scope: { kind: 'permanent', value: '' } });
  }
}

export async function startSession(o: PlayOpts, env: Record<string, string | undefined> = process.env): Promise<void> {
  const secrets = secretValues(env);
  const say = (l: string) => console.log(scrub(l, secrets));
  const deps = realCheckDeps(env, () => availableGb(spawnSync('vm_stat', { encoding: 'utf8', timeout: 5000 }).stdout ?? ''), freePorts, (n) => { try { return clientRunning(loadClient(n)); } catch { return false; } });
  const checks = await runChecks(o, deps, preflight);
  formatChecks(checks).forEach(say);
  const plan = buildAgents(o, env);
  say('plan:');
  say(`  server ${o.name}: default map settings, seed ${o.seed ?? 'random (printed below)'}, bound to ${o.bind.address}, auto-pause ${o.autoPause ? 'on' : 'off'}, autosave on`);
  say(`  clients ${o.agents.join(', ')}: ${o.stream ? o.streamProfile : 'background'} profile, parked, never in front`);
  if (o.stream) say('  stream: control server on 127.0.0.1:4470 for OBS and the Stream Deck (docs/streaming.md); the layout follows this session');
  plan.forEach((p) => say('  ' + describeAgent(p)));
  say(`  caps: $${o.agentCap.toFixed(2)} per agent per hour, $${o.sessionCap.toFixed(2)} for the session`);
  if (checks.some((c) => !c.ok)) throw new Error('not starting: fix the FAIL lines above (nothing was started)');
  const password = resolvePassword(o, env); // a non-local bind never goes without one; before anything is touched
  if (!o.dryRun) cleanAtStart(say);
  if (o.dryRun) { say(o.bind.mode === 'local' ? 'dry run: nothing was started' : 'dry run: nothing was started (a game password would be ' + (o.passwordEnv ? 'read from ' + o.passwordEnv : 'generated') + ')'); return; }
  if (password) secrets.push(password);

  const release = await takeLock(lockDir('play', o.name), { what: `play session ${o.name}`, timeoutMs: 2000 });
  const stale = readSession(o.name);
  if (stale && !sessionAlive(stale) && !stale.ended) { say('a session of this name ended without cleaning up: closing what it left'); (await teardown(stale, realStopDeps(5000))).forEach(say); }

  const s: Session = {
    name: o.name, supervisor: process.pid, startedAt: new Date().toISOString(), owners: o.owners,
    server: { name: o.name, port: 0, bind: o.bind, autoPause: o.autoPause, startedByUs: false, created: false },
    clients: [], agents: o.agents.map((name) => ({ name, state: 'starting' as const })), agentCap: o.agentCap, sessionCap: o.sessionCap, model: o.model, charter: o.charter,
    jev: plan.some((p) => p.shadowJev), team: o.team, ownership: o.ownership, protectHumans: o.protectHumans, paused: false, humans: [], protections: {}, capReached: false, notes: [],
  };
  const children = new Map<string, ChildProcess>();
  let streaming: { stop: () => Promise<void> } | undefined;
  let watch = newWatch(Date.now(), GRACE_MS);
  let stopping: Promise<void> | undefined;
  const shutdown = (why: string): Promise<void> => (stopping ??= (async () => {
    note(s, ` stopping: ${why}`);
    clearInterval(timer);
    await streaming?.stop().catch(() => {});
    s.closed = await teardown(s, realStopDeps(30_000));
    s.closed.forEach(say);
    s.ended = why;
    writeSession(s);
    release();
  })());
  let timer: ReturnType<typeof setInterval> = setInterval(() => {}, 1 << 30);
  for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => { say(`${sig}: stopping the session`); void shutdown(sig).finally(() => process.exit(0)); });
  writeSession(s);

  try {
    // 1. the server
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
    } else {
      const seed = o.seed ?? randomInt(1, 2 ** 31 - 1);
      await createServer(o.name, { seed, autoPause: o.autoPause, gamePassword: password });
      writeJson(marker, { by: 'swarm play', seed, created: s.startedAt });
      s.server.seed = seed; s.server.created = true;
    }
    let info = loadServer(o.name);
    if (!serverRunning(info)) { info = await startServer(o.name, o.bind.mode === 'local' ? false : o.bind.address); s.server.startedByUs = true; }
    s.server.port = info.port;
    writeSession(s);
    say(`server ${o.name} is up, seed ${s.server.seed}, default map`);
    joinLines(o.bind, info.port, undefined, !!password).forEach((l) => say('JOIN  ' + l));
    if (password && !o.passwordEnv) console.log('GAME PASSWORD (shown once, not saved by this command): ' + password);

    // 2. the clients (one at a time, 5 s apart; each needs 2.5 GB free)
    requireRoom(o.stream && o.streamProfile === 'stream' ? o.agents.length * 3 : o.agents.length); // a stream-profile client needs about 4.9 GB, a background one 1.8
    for (const n of o.agents) {
      await staggerClientStart();
      s.clients.push({ name: n, startedByUs: true });
      writeSession(s);
      await startClient(n, `127.0.0.1:${info.port}`, { size: o.size, attached: false, profile: o.stream ? o.streamProfile : 'background', ...(password ? { password } : {}) });
      say(`client ${n}: in game (${o.stream ? o.streamProfile : 'background'}, parked)`);
    }

    // 3. the agents
    seedAgents(o, s.server.created);
    fs.mkdirSync(sessionDir(o.name), { recursive: true });
    const restartedAt = new Map<string, number[]>();
    const launch = (p: (typeof plan)[number], again = false): void => {
      const log = fs.createWriteStream(path.join(sessionDir(o.name), `agent-${p.name}.log`), { flags: 'a' });
      const child = spawn(process.execPath, p.argv, { cwd: ROOT, env: p.env, stdio: ['ignore', 'pipe', 'pipe'] });
      children.set(p.name, child);
      const a = s.agents.find((x) => x.name === p.name)!;
      a.pid = child.pid; a.state = 'running'; delete a.exit;
      let lastSummary = '';
      for (const stream of [child.stdout, child.stderr]) stream.on('data', (d: Buffer) => { const t = scrub(d.toString('utf8'), secrets); log.write(t); const m = t.match(/^summary .*$/gm); if (m) lastSummary = m[m.length - 1]; });
      child.on('exit', (code, sig) => {
        const stoppedByUs = a.state === 'stopped';
        a.state = stoppedByUs ? 'stopped' : 'exited'; a.exit = sig ?? `code ${code}`; log.end();
        const why = `agent ${p.name} exited (${a.exit})${lastSummary ? ': ' + lastSummary : ''}`;
        const d = restartDecision(restartedAt.get(p.name) ?? [], Date.now(), { stopping: !!stopping, capReached: s.capReached, stoppedByUs });
        if (!d.restart) { if (!stoppedByUs && !stopping) note(s, `${why}; not restarted: ${d.why}`); writeSession(s); return; }
        restartedAt.set(p.name, d.history);
        note(s, `${why}; restarting in ${d.delayMs / 1000} s (restart ${(a.restarts ?? 0) + 1})`);
        writeSession(s);
        setTimeout(() => {
          if (stopping || s.capReached) return;
          a.restarts = (a.restarts ?? 0) + 1;
          launch(p, true);
          writeSession(s);
        }, d.delayMs);
      });
      say(`agent ${p.name}: ${again ? 'restarted' : 'started'} (pid ${child.pid}), log ${path.join(sessionDir(o.name), `agent-${p.name}.log`)}`);
    };
    for (const p of plan) {
      launch(p);
      writeSession(s);
      await sleep(AGENT_STAGGER_MS);
    }
    if (o.stream) {
      const { startStream } = await import('./stream/run.ts');
      try { say((await (await import('./stream/launch.ts')).startObs()).split('\n').join('; ')); } catch (e) { say(`OBS not started: ${(e as Error).message} (swarm stream obs)`); }
      const st = await startStream({ follow: o.name });
      streaming = st;
      say(st.reused ? `stream control already runs on port ${st.port}: its layout now follows this session` : `stream control on http://127.0.0.1:${st.port}: swarm stream status (OBS must be running; docs/streaming.md)`);
    }
    say(`watch: ${GRAFANA}/d/swarm-live   status: ./swarm play status --name ${o.name}   stop: Ctrl-C here or ./swarm play stop --name ${o.name}`);
    if (o.autoPause) say(`the game pauses (and the agents wait) while no human is online, after a ${GRACE_MS / 1000} s start-up grace`);

    // 4. watch (the start-up grace counts from here, not from the start of the server and clients)
    watch = newWatch(Date.now(), GRACE_MS);
    const board = o.team ? new Board(path.join(RUNTIME, 'games', o.name), { knownAgents: () => o.agents }) : undefined;
    const since = Date.parse(s.startedAt);
    let busy = false;
    await new Promise<void>((resolve) => {
      timer = setInterval(() => {
        if (busy || stopping) return;
        busy = true;
        void tick().catch((e) => note(s, `watch: ${(e as Error).message.slice(0, 120)}`)).finally(() => { busy = false; writeSession(s); if (stopping) resolve(); });
      }, TICK_MS);
      void stopping?.then(resolve);
      process.once('SIGINT', () => resolve());
      process.once('SIGTERM', () => resolve());
    });
    await stopping;
    return;

    async function tick(): Promise<void> {
      if (!serverRunning(loadServer(o.name))) { await shutdown('the server stopped'); return; }
      const spent = sessionSpend(o.agents, since);
      if (spent >= o.sessionCap && !s.capReached) {
        s.capReached = true;
        note(s, `session cap $${o.sessionCap.toFixed(2)} reached: agents stopped`);
        for (const a of s.agents) if (a.pid && isRunning(a.pid, `agent run ${a.name}`)) { try { process.kill(a.pid, 'SIGCONT'); process.kill(a.pid, 'SIGTERM'); } catch { /* gone */ } }
      }
      let here: Human[];
      try { here = await players(o.name); } catch (e) { note(s, `server did not answer: ${(e as Error).message.slice(0, 80)}`); return; }
      const humans = here.filter((p) => !o.agents.includes(p.name));
      s.humans = humans.map((h) => h.name);
      const step = watchStep(watch, humans, Date.now(), o.autoPause, o.protectHumans);
      watch = step.st;
      for (const w of step.wants) await apply(w);
      s.paused = watch.paused;
    }

    async function apply(w: Want): Promise<void> {
      if (w.kind === 'pause') {
        try { await withRcon(o.name, (r) => withTimeout(r.lua('game.tick_paused = true rcon.print("ok")'), 8000, 'rcon pause')); } catch (e) { watch.paused = false; note(s, `pause failed: ${(e as Error).message.slice(0, 80)}`); return; }
        for (const a of s.agents) if (a.pid && isRunning(a.pid, `agent run ${a.name}`)) { try { process.kill(a.pid, 'SIGSTOP'); } catch { /* gone */ } }
        note(s, 'no human online: game paused, agents stopped');
      } else if (w.kind === 'resume') {
        for (const a of s.agents) if (a.pid && isRunning(a.pid, `agent run ${a.name}`)) { try { process.kill(a.pid, 'SIGCONT'); } catch { /* gone */ } }
        try { await withRcon(o.name, (r) => withTimeout(r.lua('game.tick_paused = false rcon.print("ok")'), 8000, 'rcon resume')); note(s, 'a human is online: game and agents resumed'); } catch (e) { watch.paused = true; note(s, `resume failed: ${(e as Error).message.slice(0, 80)}`); }
      } else if (w.kind === 'protect') {
        if (!board) { watch.haveClaim[w.human.name] = true; note(s, 'no team board: the human is not protected (start without --no-team)'); return; }
        for (const r of [16, 8, 4]) {
          const res = await board.protect(w.human.name, around(w.human.x, w.human.y, r), 'human: where they stand', { evictAgents: true });
          if (res.ok) { s.protections[w.human.name] = { id: res.claim.id, rect: res.claim.rect }; watch.haveClaim[w.human.name] = true; watch.protectedAt[w.human.name] = Date.now(); note(s, `protecting ${w.human.name}: ${r * 2} by ${r * 2} tiles around them`); return; }
        }
        note(s, `cannot protect ${w.human.name} yet: trying again`);
      } else {
        const have = s.protections[w.human.name];
        if (!board || !have) return;
        const box = JSON.parse(await withRcon(o.name, (r) => withTimeout(r.lua(boxLua(w.human.name)), 8000, 'rcon box'))) as { n?: number; x1?: number; y1?: number; x2?: number; y2?: number };
        if (!box.n || box.x1 === undefined || box.y1 === undefined || box.x2 === undefined || box.y2 === undefined) return;
        const built: Rect = { x1: Math.floor(box.x1) - 3, y1: Math.floor(box.y1) - 3, x2: Math.ceil(box.x2) + 3, y2: Math.ceil(box.y2) + 3 };
        if (inside(built, have.rect)) return;
        const res = await board.protect(w.human.name, union(have.rect, built), 'human: what they built', { evictAgents: true });
        if (!res.ok) { note(s, `cannot widen ${w.human.name}'s area: ${res.reason.slice(0, 80)}`); return; }
        await board.unprotect(w.human.name, have.id);
        s.protections[w.human.name] = { id: res.claim.id, rect: res.claim.rect };
      }
    }
  } catch (e) {
    await shutdown(`start failed: ${(e as Error).message.slice(0, 160)}`);
    throw e;
  }
}

async function statusCommand(name: string): Promise<void> {
  const s = readSession(name);
  if (!s) { console.log(`no play session named ${name}. Start one: ./swarm play start --owner YOUR_NAME`); return; }
  let online: string[] | undefined;
  try { if (serverRunning(loadServer(s.server.name))) online = (await players(s.server.name)).map((p) => p.name); } catch { /* unknown */ }
  const since = Date.parse(s.startedAt);
  const grafana = await fetch(GRAFANA + '/api/health', { signal: AbortSignal.timeout(1500) }).then((r) => r.ok, () => false);
  const lines = statusLines(s, { online, grafana, spent: sessionSpend(s.agents.map((a) => a.name), since), goals: Object.fromEntries(s.agents.map((a) => [a.name, currentGoal(a.name, since)])), alive: (a) => !!a.pid && isRunning(a.pid, `agent run ${a.name}`) });
  const secrets = secretValues(process.env);
  lines.forEach((l) => console.log(scrub(l, secrets)));
  if (s.closed?.length) s.closed.forEach((l) => console.log('closed    ' + l));
}

async function stopCommand(name: string): Promise<void> {
  const s = readSession(name);
  if (!s) { console.log(`no play session named ${name}: nothing to stop`); return; }
  if (sessionAlive(s)) {
    process.kill(s.supervisor, 'SIGTERM');
    const end = Date.now() + 120_000;
    while (Date.now() < end && sessionAlive(readSession(name) ?? s)) await sleep(500);
    const after = readSession(name);
    if (after && !sessionAlive(after)) { (after.closed ?? ['stopped']).forEach((l) => console.log(l)); console.log(`session ${name} stopped`); return; }
    console.log('the supervisor did not finish in 120 s: killing it and closing what it started');
    try { process.kill(s.supervisor, 'SIGKILL'); } catch { /* gone */ }
  }
  const lines = await teardown(s, realStopDeps(15_000));
  s.ended = 'swarm play stop'; s.closed = lines;
  writeSession(s);
  lines.forEach((l) => console.log(l));
  console.log(`session ${name} stopped`);
}
