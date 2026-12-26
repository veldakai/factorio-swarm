// The `swarm` operator CLI: sets up the runtime, runs servers and per-agent game clients.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { APP, ROOT, DYLIB, MAIN_ROOT, clientDir, requireName, testRootWarning } from './paths.ts';
import { flag, parseArgs, isRunning, withTimeout } from './proc.ts';
import { Bridge } from './bridge.ts';
import { createServer, loadServer, rconCommand, serverRunning, serverStatus, startServer, stopServer } from './server.ts';
import { bridgeRequest, cleanStaleClients, clientStatus, describeClean, loadClient, sockPath, parseBridge, parseProfile, parseSize, screenshot, setProfile, startClient, stopClient, windowRequest } from './client.ts';
import { loadableLine } from './candidate.ts';
import { addItem, allItems, isState, listItems, readMatrix, setItemState, setLoadable, withStatusLock, writeMatrix } from './matrix.ts';
import { guardSet, guardStatus, idleWarnings, land, listTrees, cleanTrees, run as runCmd } from './land.ts';
import { cleanBranches } from './branch-clean.ts';
import { measure, normRunId, priceFor, sumTokens, type Attribution, type Row, type Tokens } from './usage.ts';
import { appendLine, isPhase, isRole, matrixState, readLog, summary, workLogPath, type Summary } from './work.ts';

const HELP = `swarm - operator CLI for factorio-swarm

  swarm setup [--from <factorio.app>]      clone the game (or use $FACTORIO_APP), build the bridge
  swarm server create <name> [--seed N] [--port P] [--map-gen-settings FILE] [--map-settings FILE] [--no-auto-pause]
  swarm server start <name> [--lan]
  swarm server stop <name>
  swarm server rcon <name> <command...>
  swarm client start <agent> (--server <name> | --connect host:port) [--size 1280x720] [--attached]
                 [--profile background|watch|stream] [--bridge exp]
                                         background (default): cheap graphics, window hidden; watch: same,
                                         window parked; stream: full quality for capture;
                                         --bridge exp loads the build of make -C bridge exp (this client only)
  swarm client profile <agent> background|watch|stream
                                         switch at run time (to or from stream restarts the client)
  swarm client stop <agent>               stops it; an ephemeral client's folder is removed (docs/environment.md)
  swarm client clean [--dry-run] [--templates] [--min-idle-min N]
                                         remove folders of stopped, non-durable clients idle for 120 min or more;
                                         --templates also drops the cache templates so they are rebuilt
  swarm client shot <agent> [--out file] [--scale 0.5]
  swarm client window <agent> (--front | --back | --attach | --detach) [--frame x,y,w,h]
                                         front: show above other windows (watching); back: park below
                                         (default); attach: a human takes over; detach: hand back
  swarm reflex eval NAME [--split held|tune|all] [--provider haiku|jev] [--cap USD] [--misses]
                                         run a reflex over its labelled cases (real API calls; prints accuracy, escalation, cost)
  swarm trace RUN|SESSION [NAME] failures|board|goals|runs|timeline [--from S --to S] [--json]
                                         read-only answers from recorded runs: failed tool calls, board events, goal timeline,
                                         runs of a play session, spans in a time window (no game, no credentials)
  swarm flow TRACE [--json]              idle share by cause, model latency, stalls and decision kinds of a recorded run
                                         (TRACE: run id, run directory or agent trace file; no game, no credentials)
  swarm look-back AGENT [--at TIME] [--name GAME] | --team [--at TIME] [--name GAME]
                                         the facts of an agent's (or the team's) last hour from the records: goal and its number, time per kind of
                                         work, the team's repeats of 6 hours by cost, nests near attacked places; TIME: HH:MM (UTC) or
                                         2026-12-26T05:00Z; reads files only (docs/team.md)
  swarm science-gap [--at TIME] [--target N] [--name GAME] [--json]
                                         are the labs on target, which pack is the brake, what is behind it, what runs out next and lies still, from
                                         what the agents saw, with the looks that are missing; --json: lines and facts for a program; reads files only (docs/team.md)
  swarm client call <agent> '<json>'       raw bridge request
  swarm calc ITEM --rate N [--machines burner|basic|electric]   machines, raw inputs, power for a rate per minute
  swarm calc --tech NAME [--upto]        science packs a technology costs; swarm data dump refreshes data/gamedata.json
  swarm eval check | run --level action [--case ID] [--seed N] [--slot ev1] [--keep]
                                         evaluation cases (docs/evaluation.md): validate them, or run a level on a slot
  swarm status
  swarm sense smoke [--client NAME] [name ...]
                                         run the reads of rig/src on a running client (default a1); reads only, exit 1 on a failure
  swarm lab real-save [--run FILE [--only]] [--server first | --save FILE] [--spots 8]
                                         run all reads (and those of FILE, .lua or .ts) on a copy of the newest save with one
                                         client of its own, a full checksum after each; names the read that desyncs (docs/bridge.md)
  swarm agent run <agent> (--goal "text" | --charter NAME) [--model ID] [--cap DOLLARS_PER_HOUR] [--max-steps N] [--playbook NAME]... [--owner PLAYER]... [--billing subscription|api] [--max-share PERCENT]
                                         one model-driven task in the agent's running client (needs credentials)
  swarm play start --owner YOUR_INGAME_NAME [--agents 2] [--seed N | --pick-map [N]] [--bind local|lan] [--no-auto-pause] [--billing subscription|api] [--max-share PERCENT] [--dry-run] [--stream] | status | stop | reload [--to HASH] [--agents name,name] [--remove NAME] [--stream | --no-stream]
  swarm play order|orders|unorder|zone|role|candidate [--name play] ...   orders, zones and the combat role to a running session; the state to load into it (docs/play.md)
  swarm play map --seed N [--seeds N,N,N]  the map report of seeds (distances from spawn; throwaway server pm)
                                         a play session: a server on the default map, AI agents and you (docs/play.md)
  swarm stream serve | status | check | apply | overview | grid | board | focus NAME | add NAME | remove NAME | setup | audio | resolution 1080p|1440p | plugin
                                         OBS scenes and Stream Deck control for a streamed play session (docs/streaming.md)
  swarm land [--dry-run]                 run inside a worktree: rebase onto main, tsc + npm test, fast-forward main,
                                         commit the status files (docs/workforce.md)
  swarm guard [status|set]               report / set the pre-commit guard of the main checkout (core.hooksPath)
  swarm work tree list                   worktrees: branch, commits not landed, uncommitted files, age; warns when idle a day
  swarm work tree clean [--yes] [--unlanded] [--ignored] [--idle-hours N]
                                         remove landed, unused worktrees; shows only, without --yes (docs/workforce.md)
  swarm work branch clean [--yes] [--idle-hours N]
                                         delete stale branches after a bundle backup; shows only, without --yes
  swarm matrix set <item-id> <todo|doing|done|blocked> [--note "text"]
  swarm matrix list [--state <state>]
  swarm matrix add <item-id> --track T --stage S --title "text" [--state todo]
  swarm obs up|down|status|load [--watch]|reset --yes
                                         observability stack in podman, and loading the records into it (docs/observability.md)
  swarm work phase <item-id> <brief|build|review|fix|verify|accepted|committed|blocked>
                 [--agent NAME] [--model ID] [--note "text"] [--commit HASH] [--run AGENT-ID]
                                         log the phase and keep the build matrix in step
  swarm work loadable <item-id> yes|no   reviewer's mark: what main holds of the item may be loaded into a running session
  swarm work spend <item-id> --role <lead|builder|reviewer|council> --tokens N [--ms N] [--agent NAME] [--model ID]
  swarm work link <item-id> --run AGENT-ID [--at ISO-TIME] [--note "text"]
                                         say a sub-agent run worked on an item from that time (for runs that did not record their own phase)
  swarm work usage [--session DIR]       tokens and cost measured from the Claude Code transcripts, per item, role and model
  swarm work list                        phase, time in phase, tokens, estimated cost and time left per item
`;

function run(cmd: string, args: string[]): void {
  const r = spawnSync(cmd, args, { stdio: 'inherit' });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')} failed`);
}

function setup(from: string | undefined): void {
  const versionOf = (app: string): string => JSON.parse(fs.readFileSync(path.join(app, 'Contents/data/base/info.json'), 'utf8')).version;
  if (from && fs.existsSync(APP) && versionOf(from) !== versionOf(APP)) { // an update: the old game stays beside the new one
    const live = spawnSync('pgrep', ['-f', APP], { encoding: 'utf8' }).stdout.trim();
    if (live) throw new Error(`stop the servers and clients first: the game in ${APP} still runs (pid ${live.split('\n').join(', ')})`);
    const old = path.join(path.dirname(APP), `factorio-${versionOf(APP)}.app`);
    fs.rmSync(old, { recursive: true, force: true });
    fs.renameSync(APP, old);
    console.log(`the old game is kept as ${old}`);
  }
  if (!fs.existsSync(APP)) {
    const src = from ?? process.env.FACTORIO_APP;
    if (!src) throw new Error('runtime/factorio.app missing: pass --from <path to factorio.app> or set FACTORIO_APP');
    fs.mkdirSync(path.dirname(APP), { recursive: true });
    run('cp', ['-Rc', src, APP]);
  }
  spawnSync('xattr', ['-dr', 'com.apple.quarantine', APP]);
  run('make', ['-C', path.join(ROOT, 'bridge')]);
  if (!fs.existsSync(DYLIB)) throw new Error('bridge build produced no dylib');
  run(path.join(ROOT, 'bridge/symbols.sh'), [APP, path.dirname(DYLIB)]);
  const info = JSON.parse(fs.readFileSync(path.join(APP, 'Contents/data/base/info.json'), 'utf8'));
  console.log(`factorio ${info.version} ready at ${APP}`);
}

function table(rows: string[][]): string {
  const w = rows[0].map((_, i) => Math.max(...rows.map((r) => r[i].length)));
  return rows.map((r) => r.map((c, i) => c.padEnd(w[i])).join('  ').trimEnd()).join('\n');
}

async function status(): Promise<void> {
  const yn = (b: boolean) => (b ? 'yes' : 'no');
  console.log(table([['SERVER', 'PORT', 'RCON', 'PID', 'RUNNING'], ...serverStatus().map((s) => [s.name, String(s.port), String(s.rconPort), String(s.pid ?? '-'), yn(s.running)])]));
  console.log();
  const rows: string[][] = [['CLIENT', 'CONNECT', 'PID', 'RUNNING', 'BRIDGE', 'PROFILE']];
  for (const c of await clientStatus()) rows.push([c.agent, c.connect, String(c.pid ?? '-'), yn(c.running), yn(c.bridge), c.profile ?? '-']);
  console.log(table(rows));
}

async function server(sub: string | undefined, rest: string[]): Promise<void> {
  const a = parseArgs(rest, ['lan', 'no-auto-pause']);
  const name = requireName('server', a.pos[0]);
  if (sub === 'create') {
    const seed = flag(a, 'seed');
    const port = flag(a, 'port');
    const info = await createServer(name, {
      seed: seed === undefined ? undefined : Number(seed), port: port === undefined ? undefined : Number(port),
      mapGenSettings: flag(a, 'map-gen-settings'), mapSettings: flag(a, 'map-settings'), autoPause: a.flags['no-auto-pause'] === true ? false : undefined,
    });
    console.log(`created server ${name}: game port ${info.port}/udp, rcon ${info.rconPort}/tcp`);
  } else if (sub === 'start') {
    const info = await startServer(name, a.flags.lan === true);
    console.log(`server ${name} running (pid ${info.pid}, port ${info.port})`);
  } else if (sub === 'stop') {
    console.log(`server ${name}: ${await stopServer(name)}`);
  } else if (sub === 'rcon') {
    if (a.pos.length < 2) throw new Error('usage: swarm server rcon <name> <command...>');
    console.log(await rconCommand(name, a.pos.slice(1).join(' ')));
  } else throw new Error('usage: swarm server create|start|stop|rcon <name>');
}

async function client(sub: string | undefined, rest: string[]): Promise<void> {
  const a = parseArgs(rest, ['attached', 'front', 'back', 'attach', 'detach', 'dry-run', 'templates']);
  if (sub === 'clean') {
    if (a.pos.length) throw new Error('usage: swarm client clean [--dry-run] [--templates] [--min-idle-min N]');
    const mins = flag(a, 'min-idle-min');
    if (mins !== undefined && !(Number(mins) >= 0)) throw new Error('--min-idle-min must be a number of minutes');
    console.log(describeClean(cleanStaleClients({ dryRun: a.flags['dry-run'] === true, templates: a.flags.templates === true, minIdleMs: mins === undefined ? undefined : Number(mins) * 60_000 })));
    return;
  }
  const agent = requireName('agent', a.pos[0]);
  if (sub === 'start') {
    const srv = flag(a, 'server');
    let connect = flag(a, 'connect');
    if (srv) {
      const info = loadServer(srv);
      if (!serverRunning(info)) throw new Error(`server ${srv} is not running`);
      connect = `127.0.0.1:${info.port}`;
    }
    if (!connect) throw new Error('give --server <name> or --connect host:port');
    const profile = parseProfile(flag(a, 'profile'));
    const info = await startClient(agent, connect, { size: parseSize(flag(a, 'size') ?? '1280x720'), attached: a.flags.attached === true, profile, bridge: parseBridge(flag(a, 'bridge')) });
    console.log(`client ${agent} in game (pid ${info.pid}, ${connect}, profile ${profile}${info.bridge === 'exp' ? ', experimental bridge' : ''})`);
  } else if (sub === 'profile') {
    if (!a.pos[1]) throw new Error('usage: swarm client profile <agent> background|watch|stream');
    const r = await setProfile(agent, parseProfile(a.pos[1]));
    console.log(`client ${agent}: profile ${r.info.profile}${r.restarted ? ` (restarted, pid ${r.info.pid})` : ''}`);
  } else if (sub === 'stop') {
    console.log(`client ${agent}: ${await stopClient(agent)}`);
  } else if (sub === 'shot') {
    console.log(await screenshot(agent, flag(a, 'out'), Number(flag(a, 'scale') ?? 0.5)));
  } else if (sub === 'window') {
    loadClient(agent);
    const r = await bridgeRequest(agent, windowRequest(a));
    if (!r.ok) throw new Error(`window failed: ${r.error}`);
    console.log(JSON.stringify(r.window));
  } else if (sub === 'call') {
    if (!a.pos[1]) throw new Error("usage: swarm client call <agent> '<json>'");
    loadClient(agent);
    console.log(JSON.stringify(await bridgeRequest(agent, JSON.parse(a.pos[1]))));
  } else throw new Error('usage: swarm client start|stop|profile|shot|window|call <agent> | clean');
}

function matrix(sub: string | undefined, rest: string[]): void {
  const a = parseArgs(rest);
  if (sub === 'set') {
    const [id, state] = a.pos;
    if (!id || !state) throw new Error('usage: swarm matrix set <item-id> <todo|doing|done|blocked> [--note "text"]');
    const m = readMatrix();
    const note = flag(a, 'note');
    setItemState(m, id, state, { note });
    writeMatrix(m);
    console.log(`${id}: ${state}`);
  } else if (sub === 'list') {
    const state = flag(a, 'state');
    if (state !== undefined && !isState(state)) throw new Error(`unknown state ${state}`);
    const rows = listItems(readMatrix(), state as never).map((l) => [l.item.id, l.item.state, l.stage, l.track, l.item.title]);
    if (rows.length) console.log(table(rows));
  } else if (sub === 'add') {
    const [id] = a.pos;
    const [track, stage, title] = [flag(a, 'track'), flag(a, 'stage'), flag(a, 'title')];
    if (!id || !track || !stage || title === undefined) throw new Error('usage: swarm matrix add <item-id> --track T --stage S --title "text" [--state todo]');
    const m = readMatrix();
    const item = addItem(m, id, { track, stage, title, state: flag(a, 'state') });
    writeMatrix(m);
    console.log(`${id}: added to ${track}/${stage} as ${item.state}`);
  } else throw new Error('usage: swarm matrix set|list|add');
}

const mins = (ms: number): string => {
  const m = Math.round(Math.abs(ms) / 60_000);
  return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}m`;
};
const usd = (n: number): string => `$${n.toFixed(2)}`;

const tok = (n: number): string => (n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'k' : String(n));
const kinds = (t: Tokens): string[] => [tok(t.input), tok(t.output), tok(t.cacheRead), tok(t.cacheWrite)];
const HEAD = ['IN', 'OUT', 'CACHE-READ', 'CACHE-WRITE', 'COST'];

/** Prints measured usage: per item, per role and model, and the shares that belong to no item. */
function printUsage(att: Attribution, s: Summary): void {
  const u = s.usage!;
  const rowSum = (rows: Row[]) => {
    const t: Tokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
    let c = 0;
    for (const r of rows) { for (const k of Object.keys(t) as (keyof Tokens)[]) t[k] += r.tokens[k]; c += r.costUsd; }
    return { t, c };
  };
  console.log(`session ${att.session}: ${att.linkedRuns} run(s) linked to items, ${att.unlinkedRuns} sub-agent run(s) not named by any phase line`);
  const items = [['ITEM', 'SOURCE', ...HEAD]];
  for (const i of s.items) {
    if (i.costSource === 'measured') items.push([i.item, 'measured', ...kinds(i.tokensByKind!), usd(i.costUsd)]);
    else if (i.costSource === 'estimate') items.push([i.item, 'estimate', '-', '-', '-', '-', usd(i.costUsd)]);
  }
  console.log('\nPER ITEM (measured: from the linked runs; estimate: hand-entered spend, blended rate, tokens ' + 'not split by kind)');
  console.log(items.length > 1 ? table(items) : '(no item has a linked run or hand-entered spend)');
  const groups = new Map<string, Row[]>();
  for (const r of att.rows) groups.set(`${r.role}  ${r.model}`, [...(groups.get(`${r.role}  ${r.model}`) ?? []), r]);
  const roles = [['ROLE', 'MODEL', ...HEAD]];
  for (const [, rows] of [...groups].sort()) { const { t, c } = rowSum(rows); roles.push([rows[0].role, rows[0].model, ...kinds(t), usd(c)]); }
  console.log('\nPER ROLE AND MODEL (measured)');
  console.log(table(roles));
  const all = rowSum(att.rows), lead = rowSum(att.rows.filter((r) => r.role === 'lead'));
  const un = rowSum(att.rows.filter((r) => r.item === null && r.role !== 'lead'));
  console.log(`\nmeasured total:  ${usd(all.c)}  (${tok(sumTokens(all.t))} tokens, session ${new Date(att.first).toISOString().slice(0, 16)}Z to ${new Date(att.last).toISOString().slice(0, 16)}Z)`);
  console.log(`lead's own:      ${usd(lead.c)}  (${all.c ? Math.round((lead.c / all.c) * 100) : 0}% of measured)`);
  console.log(`unattributed:    ${usd(un.c)}  (sub-agent runs no phase line names; link with: swarm work phase ITEM PHASE --run AGENT-ID)`);
  const leadRows = att.rows.filter((r) => r.role === 'lead');
  if (leadRows.length) {
    const byKind = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
    for (const r of leadRows) {
      const p = priceFor(r.model).price;
      for (const k of Object.keys(byKind) as (keyof Tokens)[]) byKind[k] += (r.tokens[k] * p[k]) / 1e6;
    }
    const lt = rowSum(leadRows).t;
    const calls = leadRows.reduce((n, r) => n + r.calls, 0);
    console.log(`\nLEAD: ${calls} model calls, ${usd(lead.c / Math.max(1, calls))} per call on average`);
    console.log(table([['KIND', 'TOKENS', 'COST', 'SHARE'], ...(Object.keys(byKind) as (keyof Tokens)[]).map((k) => [k, tok(lt[k]), usd(byKind[k]), `${lead.c ? Math.round((byKind[k] / lead.c) * 100) : 0}%`])]));
  }
  if (att.loose.length) {
    console.log('\nRUNS NOT LINKED TO AN ITEM (agent type, start, calls, cost; link with: swarm work link ITEM --run ID --at TIME)');
    console.log(table(att.loose.map((r) => [r.id, r.agentType ?? '-', new Date(r.first).toISOString().slice(11, 19) + 'Z', String(r.calls), usd(r.costUsd)])));
  }
  console.log(`hand-entered:    ${usd(u.estimate.costUsd)} counted (before this session), ${usd(u.covered.costUsd)} inside the session not counted again (items without a linked run; estimate)`);
  console.log(`grand total:     ${usd(s.total.costUsd)} = measured + hand-entered counted`);
  if (att.unknownModels.length) console.log(`note: no price for ${att.unknownModels.join(', ')}; billed at the dearest rates`);
}

function work(sub: string | undefined, rest: string[]): void {
  const a = parseArgs(rest);
  const opt = (name: string) => flag(a, name);
  if (sub === 'phase') {
    const [item, phase] = a.pos;
    if (!item || !phase) throw new Error('usage: swarm work phase <item-id> <phase> [--agent NAME] [--model ID] [--note "text"] [--commit HASH] [--run AGENT-ID]');
    if (!isPhase(phase)) throw new Error(`unknown phase ${phase}`);
    const m = readMatrix();
    setItemState(m, item, matrixState(phase), { note: opt('note') }); // throws on an unknown item, before anything is written
    writeMatrix(m); // the matrix first: when it fails, no phase line is logged
    appendLine({ at: new Date().toISOString(), item, phase, agent: opt('agent'), model: opt('model'), note: opt('note'), commit: opt('commit'), run: opt('run') });
    console.log(`${item}: ${phase}`);
    if (phase === 'accepted') {
      const items = allItems(m).map((l) => l.item);
      const mark = loadableLine(MAIN_ROOT, items.find((i) => i.id === item)!, items);
      if (mark) console.log(mark);
    }
  } else if (sub === 'loadable') {
    const [item, yn] = a.pos;
    if (!item || (yn !== 'yes' && yn !== 'no')) throw new Error('usage: swarm work loadable <item-id> yes|no');
    const head = runCmd('git', ['rev-parse', 'HEAD'], MAIN_ROOT);
    if (!head.ok) throw new Error(`git rev-parse failed: ${head.out}`);
    const m = readMatrix();
    setLoadable(m, item, yn === 'yes', head.out);
    writeMatrix(m);
    console.log(`${item}: ${yn === 'yes' ? `cleared for loading at ${head.out.slice(0, 7)}` : 'not cleared for loading'}`);
  } else if (sub === 'spend') {
    const [item] = a.pos;
    const role = opt('role');
    const tokens = Number(opt('tokens'));
    const ms = opt('ms');
    if (!item || !role || opt('tokens') === undefined) throw new Error('usage: swarm work spend <item-id> --role <role> --tokens N [--ms N] [--agent NAME] [--model ID]');
    if (!isRole(role)) throw new Error(`unknown role ${role}`);
    if (!Number.isInteger(tokens) || tokens < 0) throw new Error('--tokens must be a whole number, 0 or more');
    if (ms !== undefined && !(Number(ms) >= 0)) throw new Error('--ms must be a number, 0 or more');
    if (!listItems(readMatrix()).some((l) => l.item.id === item)) throw new Error(`unknown item ${item} (see: swarm matrix list)`);
    appendLine({ at: new Date().toISOString(), item, role, agent: opt('agent'), model: opt('model'), tokens, ms: ms === undefined ? undefined : Number(ms) });
    console.log(`${item}: ${tokens} tokens (${role})`);
  } else if (sub === 'list') {
    const { lines, skipped } = readLog();
    const now = Date.now();
    const s = summary(lines, now, skipped);
    const rows = [['ITEM', 'PHASE', 'IN PHASE', 'TOKENS', 'COST (est)', 'LEFT (est)']];
    for (const i of s.items) {
      const left = i.etaMs === null ? '-' : i.overdue ? `${mins(i.etaMs)} (phase overdue)` : mins(i.etaMs);
      rows.push([i.item, i.phase ?? '-', i.since ? mins(now - Date.parse(i.since)) : '-', String(i.tokens), usd(i.costUsd), left]);
    }
    if (rows.length > 1) console.log(table(rows));
    console.log(`total: ${s.total.tokens} tokens, about ${usd(s.total.costUsd)} (estimate)${s.skipped ? `; ${s.skipped} malformed line(s) skipped in ${workLogPath()}` : ''}`);
  } else if (sub === 'link') {
    const [item] = a.pos;
    const run = opt('run');
    const at = opt('at');
    if (!item || !run) throw new Error('usage: swarm work link <item-id> --run AGENT-ID [--at ISO-TIME] [--note "text"]');
    if (at !== undefined && !Number.isFinite(Date.parse(at))) throw new Error('--at must be a time such as 2026-12-19T14:50:00Z');
    if (normRunId(run).length < 8) throw new Error('--run needs at least 8 characters of the agent id');
    if (!listItems(readMatrix()).some((l) => l.item.id === item)) throw new Error(`unknown item ${item} (see: swarm matrix list)`);
    appendLine({ at: at ? new Date(at).toISOString() : new Date().toISOString(), item, run, link: true, note: opt('note') });
    console.log(`${item}: run ${run} from ${at ?? 'now'}`);
  } else if (sub === 'usage') {
    const { lines } = readLog();
    const att = measure(flag(a, 'session'), lines);
    printUsage(att, summary(lines, Date.now(), 0, att));
  } else throw new Error('usage: swarm work phase|spend|link|usage|list');
}

/** swarm sense smoke [--client NAME] [name ...] */
async function senseCmd(sub: string | undefined, rest: string[]): Promise<void> {
  const a = parseArgs(rest);
  if (sub !== 'smoke') throw new Error('usage: swarm sense smoke [--client NAME] [name ...]');
  const name = requireName('client', flag(a, 'client') ?? 'a1');
  const { line, smoke, CALL_MS } = await import('./sense-smoke.ts');
  const b = await withTimeout(Bridge.connect(sockPath(name)), CALL_MS, 'bridge connect');
  try {
    const out = await smoke(b, name, a.pos);
    for (const o of out) console.log(line(o));
    const failed = out.filter((o) => !o.ok).length;
    console.log(`${out.length - failed} ok, ${failed} failed, on client ${name}`);
    if (failed) process.exit(1);
  } finally {
    b.close();
  }
}

/** swarm lab real-save [--run FILE [--only]] [--server first | --save FILE] [--spots 8] */
async function labCmd(sub: string | undefined, rest: string[]): Promise<void> {
  const a = parseArgs(rest, ['only']);
  if (sub !== 'real-save' || a.pos.length) throw new Error('usage: swarm lab real-save [--run FILE [--only]] [--server first | --save FILE] [--spots 8]');
  const { labArgs, realSave } = await import('./real-save.ts');
  if (!(await realSave(labArgs(a.flags)))) process.exit(1);
}

/** swarm work tree list | clean */
function workTree(rest: string[]): void {
  if (rest[0] === 'clean') return treeClean(rest.slice(1));
  if (rest[0] !== 'list') throw new Error('usage: swarm work tree list | clean [--yes] [--unlanded] [--ignored] [--idle-hours N]');
  const rows = listTrees(process.cwd());
  const age = (ms: number): string => (ms ? mins(Date.now() - ms) : '-');
  console.log(table([['WORKTREE', 'BRANCH', 'AHEAD', 'UNCOMMITTED', 'LAST COMMIT', 'IDLE'],
    ...rows.map((r) => [r.isMain ? r.path + ' (main)' : r.path, r.branch, r.ahead === null ? '-' : String(r.ahead), String(r.uncommitted), age(r.lastCommitMs), mins(r.idleMs)])]));
  for (const w of idleWarnings(rows)) console.log(w);
}

/** --idle-hours as given: NaN, which the command refuses, for anything but a number of 0 or more. */
function idleHoursFlag(v: unknown): number | undefined {
  if (v === undefined) return undefined;
  return typeof v === 'string' && /^\s*(\d+(\.\d*)?|\.\d+)\s*$/.test(v) ? Number(v) : NaN;
}

/** swarm work branch clean */
function branchClean(rest: string[]): void {
  const usage = 'usage: swarm work branch clean [--yes] [--idle-hours N]';
  if (rest[0] !== 'clean') throw new Error(usage);
  const a = parseArgs(rest.slice(1), ['yes']);
  if (a.pos.length || Object.keys(a.flags).some((f) => !['yes', 'idle-hours'].includes(f))) throw new Error(usage);
  const { rows, bundle } = cleanBranches({ cwd: process.cwd(), yes: a.flags.yes === true, idleHours: idleHoursFlag(a.flags['idle-hours']) });
  for (const r of rows.filter((x) => x.kind !== 'unlanded')) console.log(`${{ keep: 'keep', remove: 'would remove', removed: 'removed' }[r.action]}  ${r.branch}: ${r.reason}`);
  const unlanded = rows.filter((x) => x.kind === 'unlanded');
  if (unlanded.length) console.log('unlanded work, to finish or drop:');
  for (const r of unlanded) console.log(`  ${r.branch}: ${r.reason}`);
  if (bundle) console.log(`backup: ${bundle}\nrestore one: git fetch ${bundle} refs/heads/NAME:refs/heads/NAME`);
  if (rows.some((x) => x.action === 'removed' && x.reason === 'fully in main')) console.log('a branch that was fully in main is in no bundle: its commit is in main');
  const count = (x: string): number => rows.filter((r) => r.action === x).length;
  console.log(a.flags.yes === true ? `${count('removed')} removed, ${count('keep')} kept` : `${count('remove')} to remove, ${count('keep')} kept; nothing changed (--yes removes)`);
}

function treeClean(rest: string[]): void {
  const a = parseArgs(rest, ['yes', 'unlanded', 'ignored']);
  const unknown = Object.keys(a.flags).filter((f) => !['yes', 'unlanded', 'ignored', 'idle-hours'].includes(f));
  if (a.pos.length || unknown.length) throw new Error('usage: swarm work tree clean [--yes] [--unlanded] [--ignored] [--idle-hours N]');
  const rows = cleanTrees({ cwd: process.cwd(), yes: a.flags.yes === true, unlanded: a.flags.unlanded === true, ignored: a.flags.ignored === true, idleHours: idleHoursFlag(a.flags['idle-hours']) });
  const label = { keep: 'keep', remove: 'would remove', removed: 'removed', failed: 'FAILED' };
  for (const r of rows) console.log(`${label[r.action]}  ${path.basename(r.path)}: ${r.reason}`);
  const count = (x: string): number => rows.filter((r) => r.action === x).length;
  console.log(a.flags.yes === true ? `${count('removed')} removed, ${count('keep')} kept, ${count('failed')} failed` : `${count('remove')} to remove, ${count('keep')} kept; nothing changed (--yes removes)`);
  if (count('failed')) process.exitCode = 1;
}

/** swarm land [--dry-run] */
async function landCmd(rest: string[]): Promise<void> {
  const a = parseArgs(rest, ['dry-run']);
  if (a.pos.length) throw new Error('usage: swarm land [--dry-run]');
  const r = await land({ cwd: process.cwd(), dryRun: a.flags['dry-run'] === true, log: (l) => console.log(`swarm land: ${l}`) });
  for (const n of r.notes) console.log(`swarm land: ${n}`);
  if (!r.ok) {
    console.error(`swarm land: refused: ${r.reason}`);
    for (const f of r.files ?? []) console.error(`  ${f}`);
    process.exit(1);
  }
  if (r.range) console.log(`swarm land: landed ${r.range}\n${(r.commits ?? []).map((c) => '  ' + c).join('\n')}`);
}

/** swarm guard [status|set] */
function guardCmd(sub: string | undefined): void {
  const g = sub === 'set' ? guardSet(MAIN_ROOT) : sub === undefined || sub === 'status' ? guardStatus(MAIN_ROOT) : null;
  if (!g) throw new Error('usage: swarm guard [status|set]');
  console.log(g.message);
  if (sub !== 'set' && !g.set) process.exitCode = 1;
}

async function agentCmd(sub: string | undefined, rest: string[]): Promise<void> {
  if (sub !== 'run') throw new Error('usage: swarm agent run <agent> (--goal "text" | --charter NAME) [--model ID] [--cap DOLLARS_PER_HOUR] [--max-steps N] [--playbook NAME]... [--owner PLAYER]... [--shadow-jev] [--billing subscription|api] [--max-share PERCENT]');
  const { runAgentCommand } = await import('../../agent/src/run.ts');
  await runAgentCommand(rest);
}

/** swarm reflex eval NAME [--split held|tune|all] [--provider haiku|jev] [--cap USD] [--misses] */
async function reflexCmd(sub: string | undefined, rest: string[]): Promise<void> {
  const usage = 'usage: swarm reflex eval NAME [--split held|tune|all] [--provider haiku|jev] [--cap USD] [--misses]';
  if (sub !== 'eval') throw new Error(usage);
  const a = parseArgs(rest, ['misses']);
  const name = a.pos[0];
  if (!name || a.pos.length > 1) throw new Error(usage);
  const split = flag(a, 'split') ?? 'held';
  const provider = flag(a, 'provider') ?? 'haiku';
  if (!['held', 'tune', 'all'].includes(split) || !['haiku', 'jev'].includes(provider)) throw new Error(usage);
  const cap = Number(flag(a, 'cap') ?? 0.5);
  if (!Number.isFinite(cap) || cap < 0) throw new Error('--cap must be dollars, 0 or more');
  const { runReflexEval } = await import('../../agent/src/reflex-cli.ts');
  for (const line of await runReflexEval({ name, split: split as 'held', provider: provider as 'haiku', capUsd: cap, misses: a.flags.misses === true })) console.log(line);
}

/** swarm flow TRACE [--json] */
async function flowCmd(target: string | undefined, rest: string[]): Promise<void> {
  const a = parseArgs(rest, ['json']);
  if (!target || a.pos.length) throw new Error('usage: swarm flow TRACE [--json]');
  const { flowCommand } = await import('../../agent/src/flow.ts');
  const { loadGameData } = await import('./gamedata.ts');
  const times = Object.fromEntries(Object.values(loadGameData().recipes).map((r) => [r.name, r.time]));
  for (const line of flowCommand(target, { json: a.flags.json === true, times, tracesDir: path.join(MAIN_ROOT, 'runtime', 'traces') })) console.log(line);
}

/** swarm trace RUN [NAME] SUBCOMMAND [--from S --to S] [--json] */
async function traceCmd(target: string | undefined, rest: string[]): Promise<void> {
  const a = parseArgs(rest, ['json']);
  const usage = 'usage: swarm trace RUN|SESSION [NAME] failures|board|goals|runs|timeline [--from S --to S] [--json]';
  const { traceQuery, SUBCOMMANDS } = await import('../../agent/src/trace-query.ts');
  const sub = a.pos.find((p) => (SUBCOMMANDS as readonly string[]).includes(p));
  const name = a.pos.find((p) => p !== sub);
  if (!target || !sub || a.pos.length > 2) throw new Error(usage);
  const num = (k: string) => (flag(a, k) === undefined ? undefined : Number(flag(a, k)));
  for (const line of traceQuery(target, sub, { name, json: a.flags.json === true, from: num('from'), to: num('to'), tracesDir: path.join(MAIN_ROOT, 'runtime', 'traces'), playDir: path.join(MAIN_ROOT, 'runtime', 'play') })) console.log(line);
}

/** swarm look-back AGENT [--at TIME] [--team] [--name GAME] */
async function lookBackCmd(rest: string[]): Promise<void> {
  const a = parseArgs(rest, ['team']), team = a.flags.team === true;
  if (a.pos.length !== (team ? 0 : 1) || Object.keys(a.flags).some((k) => !['team', 'at', 'name'].includes(k))) throw new Error('usage: swarm look-back AGENT [--at TIME] [--name GAME] | --team [--at TIME] [--name GAME]');
  const { lookBack } = await import('../../agent/src/look-back-read.ts');
  for (const line of await lookBack({ agent: a.pos[0], team, at: flag(a, 'at'), name: flag(a, 'name'), runtime: path.join(MAIN_ROOT, 'runtime') })) console.log(line);
}

/** swarm science-gap [--at TIME] [--target N] [--name GAME] [--json] */
async function scienceGapCmd(rest: string[]): Promise<void> {
  const a = parseArgs(rest, ['json']);
  if (a.pos.length || Object.keys(a.flags).some((k) => !['at', 'target', 'name', 'json'].includes(k))) throw new Error('usage: swarm science-gap [--at TIME] [--target N] [--name GAME] [--json]');
  const { scienceGap } = await import('../../agent/src/science-gap-read.ts');
  const { lines, facts, unread } = await scienceGap({ at: flag(a, 'at'), target: flag(a, 'target'), name: flag(a, 'name'), runtime: path.join(MAIN_ROOT, 'runtime') });
  console.log(a.flags.json === true ? JSON.stringify({ lines, facts, unread }) : lines.join('\n'));
}

async function main(argv: string[]): Promise<void> {
  const warn = testRootWarning();
  if (warn) console.error(warn);
  const [cmd, sub, ...rest] = argv;
  if (cmd === 'setup') setup(flag(parseArgs(argv.slice(1)), 'from'));
  else if (cmd === 'server') await server(sub, rest);
  else if (cmd === 'client') await client(sub, rest);
  else if (cmd === 'status') await status();
  else if (cmd === 'sense') await senseCmd(sub, rest);
  else if (cmd === 'lab') await labCmd(sub, rest);
  else if (cmd === 'matrix') await withStatusLock(() => matrix(sub, rest));
  else if (cmd === 'work' && sub === 'tree') workTree(rest);
  else if (cmd === 'work' && sub === 'branch') branchClean(rest);
  else if (cmd === 'work') await withStatusLock(() => work(sub, rest));
  else if (cmd === 'land') await landCmd(sub ? [sub, ...rest] : rest);
  else if (cmd === 'guard') guardCmd(sub);
  else if (cmd === 'agent') await agentCmd(sub, rest);
  else if (cmd === 'reflex') await reflexCmd(sub, rest);
  else if (cmd === 'flow') await flowCmd(sub, rest);
  else if (cmd === 'look-back') await lookBackCmd(argv.slice(1));
  else if (cmd === 'science-gap') await scienceGapCmd(argv.slice(1));
  else if (cmd === 'trace') await traceCmd(sub, rest);
  else if (cmd === 'play') await (await import('./play-run.ts')).playCommand(sub, rest);
  else if (cmd === 'calc') (await import('./calccmd.ts')).calcCommand(argv.slice(1));
  else if (cmd === 'data') (await import('./calccmd.ts')).dataCommand(sub);
  else if (cmd === 'eval') await (await import('./eval/cli.ts')).evalCommand(sub, rest);
  else if (cmd === 'obs') await (await import('./obs.ts')).obsCommand(sub, rest);
  else if (cmd === 'stream') await (await import('./stream/run.ts')).streamCommand(sub, rest);
  else if (!cmd || cmd === 'help' || cmd === '--help') console.log(HELP);
  else throw new Error(`unknown command ${cmd} (try: swarm help)`);
}

main(process.argv.slice(2)).then(
  () => process.exit(process.exitCode ?? 0),
  (e: Error) => {
    console.error(`swarm: ${e.message}`);
    process.exit(1);
  },
);
