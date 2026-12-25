// `swarm lab real-save`: proves Lua reads on a COPY of a real save. A read that desyncs a client often does so only where a grown base
// has things an empty lab has not (robot networks, modules, filters). A throwaway server gets the copy, one client joins, and after every read
// the server asks for a full checksum (game.force_crc). A client that is thrown out joins again and the last reads run one by one, until one is named.
// Operator tool: RCON moves the player about the copy. The original save is only read; its server, clients and RCON are never touched.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { lookAtAttack } from './attack-look.ts';
import { readByHand } from './by-hand.ts';
import { sockPath, startClient, stopClient, loadClient, clientRunning, clientNameRunning, listClients } from './client.ts';
import { onShutdown } from './eval/shutdown.ts';
import { Looks } from './looks.ts';
import { readPlaces } from './order-places.ts';
import { clientDir, readJson, serverDir, writeJson } from './paths.ts';
import { discardServer } from './play-map.ts';
import { Player } from './player.ts';
import { sleep, withTimeout } from './proc.ts';
import { Rcon } from './rcon.ts';
import { readBare, readCell, readMallSite, readMallRoom } from './routines/mall-cell.ts';
import { allSpots, groundOf, SEARCH } from './routines/mall-more.ts';
import { READS, smoke, type Outcome, type SenseRead } from './sense-smoke.ts';
import { createServer, loadServer, serverStatus, startServer } from './server.ts';
import { query, type Pos } from './senses.ts';

const MARKER = 'real-save.json';
/** A failed full checksum was in the log within 2 s (rig/test/live/fresh-map.test.ts). */
export const CRC_MS = 4000;
/** Between two reads: a desync seen after it belongs to one of the reads of the last CRC_MS. */
const PAUSE_MS = 150;
const MAX_SPOTS = 8;

/** One read at one place of the copy. */
export type Step = { name: string; run(): Promise<Outcome> };
export type Lab = {
  /** Asks all peers for a full checksum. */ crc(): Promise<void>;
  /** The log line that says the client was thrown out; undefined while it is in the game. */ dropped(): string | undefined;
  /** Brings the client back to the same place. */ rejoin(): Promise<void>;
  sleep(ms: number): Promise<void>; now(): number; say(line: string): void;
};
export type Found = { name: string; line: string };
export type Hunt = { outcomes: Outcome[]; culprits: Found[]; /** The client dropped out, and none of these did it again alone. */ unsure: { names: string[]; line: string }[] };

/** Waits until a failed checksum would have been seen. */
async function settled(lab: Lab): Promise<string | undefined> {
  await lab.crc();
  for (const end = lab.now() + CRC_MS; lab.now() < end;) { const d = lab.dropped(); if (d) return d; await lab.sleep(200); }
  return lab.dropped();
}

/** Runs the steps with a checksum after each and names the ones that desync. A read already named (skip) is not run again. */
export async function hunt(steps: Step[], lab: Lab, skip = new Set<string>()): Promise<Hunt> {
  const out: Hunt = { outcomes: [], culprits: [], unsure: [] };
  let recent: { step: Step; at: number }[] = [];
  const judge = async (line: string): Promise<void> => {
    const suspects = recent.map((r) => r.step).reverse(); // the last one first
    recent = [];
    lab.say(`the client was thrown out; one by one: ${suspects.map((s) => s.name).join(', ')}`);
    await lab.rejoin();
    let named = false;
    for (const s of suspects) {
      if (skip.has(s.name)) continue;
      await s.run();
      const again = await settled(lab);
      if (!again) continue;
      named = true;
      skip.add(s.name);
      out.culprits.push({ name: s.name, line: again });
      lab.say(`DESYNC by ${s.name}, twice`);
      await lab.rejoin();
    }
    if (!named) out.unsure.push({ names: suspects.map((s) => s.name), line });
  };
  for (const s of steps) {
    if (skip.has(s.name)) continue;
    recent = [...recent.filter((r) => lab.now() - r.at <= CRC_MS), { step: s, at: 0 }];
    out.outcomes.push(await s.run());
    recent.at(-1)!.at = lab.now(); // its checksum is asked for now
    await lab.crc();
    await lab.sleep(PAUSE_MS);
    const d = lab.dropped();
    if (d) await judge(d);
  }
  const d = recent.length ? await settled(lab) : undefined;
  if (d) await judge(d);
  return out;
}

/** The newest whole save of a server (the game writes an autosave beside it first, as .tmp.zip). */
export function newestSave(dir: string): string {
  const all = (fs.existsSync(dir) ? fs.readdirSync(dir) : []).filter((f) => f.endsWith('.zip') && !f.includes('.tmp')).map((f) => path.join(dir, f));
  if (!all.length) throw new Error(`no save in ${dir}`);
  return all.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0]!;
}

/** The reads of a file: .lua is one query (A.player is set); a module exports a read or a list of them as default ({name, run(sample)}, as in sense-smoke.ts). */
export async function readsOf(file: string): Promise<SenseRead[]> {
  const full = path.resolve(file), name = path.basename(file);
  if (file.endsWith('.lua')) {
    const code = fs.readFileSync(full, 'utf8');
    return [{ name, file: name, run: (s) => query(s.b, code, { player: s.player }) }];
  }
  const got = ((await import(pathToFileURL(full).href)) as { default?: SenseRead | SenseRead[] }).default;
  const list = Array.isArray(got) ? got : got ? [got] : [];
  if (!list.length || list.some((r) => !r?.name || typeof r.run !== 'function')) throw new Error(`${file}: the default export must be a read {name, run(sample)} or a list of them`);
  return list.map((r) => ({ ...r, file: r.file ?? name }));
}

type Place = Pos & { what: string };
/** Where the player stands for the reads: chunks that together hold every kind of own entity, the richest first. */
const PLACES = `local s, f = game.surfaces[1], game.forces.player
local chunks, cells = {}, {}
for _, e in pairs(s.find_entities_filtered{force = f}) do
  if e.type ~= 'character' and e.type ~= 'entity-ghost' then
    local k = math.floor(e.position.x / 32) .. ',' .. math.floor(e.position.y / 32)
    local c = chunks[k] if not c then c = {names = {}, x = math.floor(e.position.x / 32) * 32 + 16, y = math.floor(e.position.y / 32) * 32 + 16} chunks[k] = c end
    c.names[e.name] = true
    if e.type == 'assembling-machine' and #cells < 12 and s.count_entities_filtered{position = e.position, radius = 5, type = 'logistic-container', limit = 1} > 0 then cells[#cells + 1] = {x = e.position.x, y = e.position.y} end
  end
end
local done, l = {}, {}
while #l < MAX do
  local best, most = nil, 0
  for _, c in pairs(chunks) do local n = 0 for k in pairs(c.names) do if not done[k] then n = n + 1 end end if n > most then best, most = c, n end end
  if not best then break end
  for k in pairs(best.names) do done[k] = true end
  l[#l + 1] = {x = best.x, y = best.y, what = most .. ' kinds'}
end
rcon.print(helpers.table_to_json{places = l, cells = cells})`;

export type LabArgs = { save?: string; server: string; run?: string; only: boolean; spots: number };
export function labArgs(flags: Record<string, string | true>): LabArgs {
  const text = (k: string) => (typeof flags[k] === 'string' ? (flags[k] as string) : undefined);
  const spots = Number(text('spots') ?? MAX_SPOTS);
  const extra = Object.keys(flags).find((k) => !['save', 'server', 'run', 'only', 'spots'].includes(k));
  if (extra) throw new Error(`unknown option --${extra}`);
  if (!Number.isInteger(spots) || spots < 1 || spots > MAX_SPOTS) throw new Error(`--spots: 1 to ${MAX_SPOTS}`);
  if (flags.only && !text('run')) throw new Error('--only needs --run FILE');
  return { save: text('save'), server: text('server') ?? 'first', run: text('run'), only: flags.only === true, spots };
}

/** A client being started is stoppable once its record is written; waits for that, or for the start to end. */
export async function recorded(starting: Promise<unknown>, isRecorded: () => boolean, ms = 30_000): Promise<void> {
  let ended = false;
  void starting.catch(() => {}).then(() => { ended = true; });
  for (const end = Date.now() + ms; !ended && !isRecorded() && Date.now() < end;) await sleep(100);
}

export type Sweep = {
  servers(): string[]; clients(): string[];
  /** The marker of a server made by this command; undefined for any other. */ marker(name: string): { owner?: number } | undefined;
  alive(pid: number): boolean; serverRunning(name: string): boolean; clientRunning(name: string): boolean;
  stopClient(name: string): Promise<unknown>; discard(name: string): Promise<unknown>;
};
/** What a run that was killed left: rsv-* names only. A run whose process lives is left alone. When that process is gone, what it started
 *  is stopped and removed; without its pid on record, only what no longer runs is removed. */
export async function sweep(io: Sweep, say: (l: string) => void): Promise<void> {
  const servers = io.servers(), clients = io.clients();
  for (const name of new Set([...servers, ...clients].filter((n) => /^rsv-[a-z0-9]+$/.test(n)))) {
    const marker = servers.includes(name) ? io.marker(name) : undefined;
    if (servers.includes(name) && !marker) continue;
    if (marker?.owner !== undefined && io.alive(marker.owner)) continue;
    const ownerGone = marker?.owner !== undefined;
    try {
      if (clients.includes(name)) {
        if (!ownerGone && io.clientRunning(name)) continue;
        await io.stopClient(name);
        say(`left over from an earlier run: client ${name} removed`);
      }
      if (marker && (ownerGone || !io.serverRunning(name))) {
        await io.discard(name);
        say(`left over from an earlier run: server ${name} removed`);
      }
    } catch (e) { say(`left over from an earlier run: ${name} not removed: ${(e as Error).message}`); }
  }
}
const sweepIo = (): Sweep => ({
  servers: () => serverStatus().map((s) => s.name),
  clients: () => listClients().map((c) => c.agent),
  marker: (n) => readJson<{ owner?: number }>(path.join(serverDir(n), MARKER)),
  alive: (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; } },
  serverRunning: (n) => serverStatus().some((s) => s.name === n && s.running),
  clientRunning: clientNameRunning,
  stopClient,
  discard: (n) => discardServer(n, MARKER),
});

/** Starts the copy with one client, runs the reads, and takes both away again. True when nothing desynced and nothing failed. */
export async function realSave(o: LabArgs, say: (l: string) => void = console.log): Promise<boolean> {
  const save = o.save ? path.resolve(o.save) : newestSave(path.join(serverDir(o.server), 'saves'));
  if (!fs.existsSync(save)) throw new Error(`no save ${save}`);
  const given = o.run ? await readsOf(o.run) : [];
  const id = Date.now().toString(36).slice(-6), server = `rsv-${id}`, agent = `rsv-${id}`;
  await sweep(sweepIo(), say);
  let player: Player | undefined, rcon: Rcon | undefined, made = false, closing: Promise<void> | undefined, starting: Promise<unknown> | undefined;
  const close = () => (closing ??= (async () => {
    player?.close(); rcon?.close();
    if (starting) await recorded(starting, () => fs.existsSync(path.join(clientDir(agent), 'client.json')));
    if (fs.existsSync(path.join(clientDir(agent), 'client.json'))) await stopClient(agent).catch((e: Error) => say(`client ${agent} not stopped: ${e.message}`));
    if (made) await discardServer(server, MARKER).catch((e: Error) => say(`server ${server} not removed: ${e.message}`));
  })());
  const off = onShutdown(close);
  try {
    fs.mkdirSync(serverDir(server), { recursive: true });
    writeJson(path.join(serverDir(server), MARKER), { by: 'swarm lab real-save', save, owner: process.pid });
    made = true;
    await createServer(server, { save });
    const info = await startServer(server, false);
    say(`server ${server}: a copy of ${save} (${fs.statSync(save).mtime.toLocaleTimeString()})`);
    rcon = await withTimeout(Rcon.connect('127.0.0.1', info.rconPort, info.rconPassword), 10_000, 'rcon connect');
    const truth = async (lua: string) => { const t = await rcon!.lua(lua); try { return JSON.parse(t); } catch { throw new Error(`rcon: ${t.slice(0, 200)}`); } };
    for (let i = 0; i < 4 && (await rcon.lua('rcon.print(1)')).trim() !== '1'; i++) await sleep(500); // the first command of a game can be lost
    const serverLog = path.join(serverDir(server), 'server.out');
    let from = 0, at: Pos | undefined;
    const dropped = () => {
      const lines = fs.readFileSync(serverLog).subarray(from).toString('utf8').split('\n').filter((l) => /playerDesynced/.test(l)); // the moment itself: what the server says of a client thrown out before may come later
      return lines[0] ?? (clientRunning(loadClient(agent)) ? undefined : 'the client process ended');
    };
    const stand = async (p: Pos) => {
      at = p;
      const got = await truth(`local P = game.get_player('${agent}') P.teleport(P.surface.find_non_colliding_position('character', {${p.x}, ${p.y}}, 64, 1) or {${p.x}, ${p.y}}, game.surfaces[1]) if P.character then P.character.destructible = false end rcon.print(helpers.table_to_json{x = P.position.x, y = P.position.y})`);
      for (const end = Date.now() + 10_000; Date.now() < end; await sleep(200)) { const me = await player!.self(); if (Math.hypot(me.position.x - got.x, me.position.y - got.y) < 1) return; }
      throw new Error('the client does not see the player at its new place');
    };
    const join = async () => {
      player?.close();
      if (readJson(path.join(clientDir(agent), 'client.json'))) await stopClient(agent);
      from = fs.statSync(serverLog).size;
      if (closing) throw new Error('stopped');
      await (starting = startClient(agent, `127.0.0.1:${loadServer(server).port}`, { size: '1280x720', attached: false }));
      player = await Player.connect(sockPath(agent), agent);
      const up = await player.ready();
      if (!up.ok) throw new Error(up.reason);
      if (at) await stand(at);
    };
    await join();
    const lab: Lab = { crc: async () => { await rcon!.lua('game.force_crc()'); }, dropped, rejoin: join, sleep, now: Date.now, say };
    const still = await settled(lab);
    if (still) throw new Error(`the client drops out of this copy before any read: ${still}`);
    const found = await truth(PLACES.replace('MAX', String(o.spots)).replace(/\n/g, ' ')) as { places: Place[]; cells: Pos[] };
    const places = Array.isArray(found.places) ? found.places : [], cells = Array.isArray(found.cells) ? found.cells : [];
    if (!places.length) throw new Error('nothing of the players stands on this save');
    const step = (r: SenseRead): Step => ({ name: r.name, run: async () => (await smoke(player!.bridge, agent, [], [r]))[0]! });
    const wide: SenseRead[] = [
      { file: 'order-places.ts', name: 'readPlaces everywhere', run: (s) => readPlaces(s.b, s.player, places.map(({ x, y }) => ({ x, y, before: '' }))) },
      ...cells.flatMap((c): SenseRead[] => [
        { file: 'routines/mall-cell.ts', name: `readCell at ${c.x}, ${c.y}`, run: (s) => readCell({ bridge: s.b, name: s.player } as Player, c) },
        { file: 'routines/mall-cell.ts', name: `readMallSite at ${c.x}, ${c.y}`, run: (s) => readMallSite({ bridge: s.b, name: s.player } as Player, 'inserter', c) },
        { file: 'routines/mall-cell.ts', name: `readMallRoom at ${c.x}, ${c.y}`, run: (s) => readMallRoom({ bridge: s.b, name: s.player } as Player, c, allSpots(c, SEARCH, [c])) },
        { file: 'routines/mall-cell.ts', name: `readBare at ${c.x}, ${c.y}`, run: (s) => readBare({ bridge: s.b, name: s.player } as Player, [groundOf(c), groundOf({ x: c.x + 5, y: c.y })]) },
      ]),
    ];
    const big = (p: Pos): SenseRead => ({ file: 'by-hand.ts', name: 'readByHand, 160 tiles', run: (s) => readByHand(s.b, s.player, { left_top: { x: p.x - 80, y: p.y - 80 }, right_bottom: { x: p.x + 80, y: p.y + 80 } }) });
    /** The look a team takes at an attacked place: opens the map there and closes it. */
    const attack = (p: Pos): Step => ({ name: 'lookAtAttack', run: async () => {
      const t0 = Date.now(), note = 'moves the map';
      try { await lookAtAttack({ looks: new Looks(player!), closeMap: () => player!.closeMap() }, p); return { name: 'lookAtAttack', ok: true, ms: Date.now() - t0, bytes: 0, note }; }
      catch (e) { return { name: 'lookAtAttack', ok: false, ms: Date.now() - t0, bytes: 0, error: (e as Error).message, note }; }
    } });
    const named = new Set<string>(), all: Hunt = { outcomes: [], culprits: [], unsure: [] };
    for (const [i, p] of (o.only ? places.slice(0, 1) : places).entries()) {
      await stand(p);
      const steps = [...given.map(step), ...(o.only ? [] : [...(i ? [] : wide.map(step)), ...READS.map(step), step(big(p)), attack(p)])];
      const r = await hunt(steps, lab, named);
      const bad = r.outcomes.filter((x) => !x.ok), slow = [...r.outcomes].sort((a, b) => b.ms - a.ms)[0];
      say(`at ${p.x}, ${p.y} (${p.what}): ${r.outcomes.length} reads, ${r.culprits.length + r.unsure.length} desyncs, ${bad.length} failed; slowest ${slow?.name} ${slow?.ms} ms`);
      for (const x of bad) say(`  FAIL ${x.name}: ${x.error}`);
      for (const x of r.outcomes.filter((x) => given.some((g) => g.name === x.name))) say(`  ${x.name}: ${x.ok ? 'ok' : 'FAIL'}, ${x.ms} ms, ${x.bytes} B`);
      all.outcomes.push(...r.outcomes); all.culprits.push(...r.culprits); all.unsure.push(...r.unsure);
    }
    for (const c of all.culprits) say(`DESYNC ${c.name}: ${c.line.trim().slice(0, 200)}`);
    for (const u of all.unsure) say(`DESYNC after one of ${u.names.join(', ')}; none did it again alone: ${u.line.trim().slice(0, 200)}`);
    const failed = all.outcomes.filter((x) => !x.ok).length;
    say(`${all.outcomes.length} reads on the copy: ${all.culprits.length + all.unsure.length} desyncs, ${failed} failed`);
    return !all.culprits.length && !all.unsure.length && !failed;
  } finally {
    await close();
    off();
  }
}
