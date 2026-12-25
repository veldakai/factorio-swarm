// An evaluation slot: one server (ev1..ev4) with its own client (e11, e21, ...). Brings them up or reuses them,
// holds the slot lock and the client lock while in use, and stops only what it started.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { ROOT, RUNTIME, serverDir } from '../paths.ts';
import { sleep, waitFor, withTimeout } from '../proc.ts';
import { lockDir, takeLock } from '../lock.ts';
import { NoTurnError } from '../lab-turns.ts';
import { createServer, loadServer, serverRunning, startServer, stopServer, type ServerInfo } from '../server.ts';
import { clientRunning, loadClient, sockPath, startClient, stopClient } from '../client.ts';
import { Player } from '../player.ts';
import { Rcon } from '../rcon.ts';
import { readJson } from '../paths.ts';
import { requireNotHeldOut } from './seeds.ts';
import { onShutdown } from './shutdown.ts';
import { requireFreshSave, zipPath } from './saves.ts';

export const MAP_GEN = path.join(ROOT, 'eval/maps/eval-gen.json');
export const MAP_SETTINGS = path.join(ROOT, 'eval/maps/eval-settings.json');
export const MIN_FREE_GB_PER_CLIENT = 2.5;
export const MAX_SLOTS = 8;
export const STAGGER_MS = 5000;

/** The map a server is made with. default: the game's own settings (no map files), the standard for every level 3 and 4 run
 *  and for development. peaceful: eval/maps files (peaceful mode, no enemy bases, expansion off), only for a hand-level case
 *  whose fixture needs a character that cannot be attacked; the case file asks for it and says why. */
export type MapProfile = 'default' | 'peaceful';
export const mapFiles = (map: MapProfile): { mapGenSettings?: string; mapSettings?: string } => (map === 'peaceful' ? { mapGenSettings: MAP_GEN, mapSettings: MAP_SETTINGS } : {});
/** The slot marker of a server made before profiles existed has no map: those were all peaceful. */
export const profileOf = (made: { map?: MapProfile } | undefined): MapProfile => made?.map ?? 'peaceful';
/** Whether what the running game reports (expansion enabled, peaceful mode) is the profile's. */
export const mapMatches = (map: MapProfile, expansion: unknown, peaceful: unknown): boolean => (map === 'peaceful' ? expansion === false && peaceful === true : expansion === true && peaceful === false);

/** Slot ev1 plays as client e11, ev2 as e21, and so on (the evaluation plan's names). */
export function slotNames(slot: string): { server: string; client: string } {
  const m = new RegExp(`^ev([1-${MAX_SLOTS}])$`).exec(slot);
  if (!m) throw new Error(`slot must be ev1 to ev${MAX_SLOTS}, got "${slot}"`);
  return { server: slot, client: `e${m[1]}1` };
}

/** --slots N (ev1..evN) or a list "ev1,ev3". At most MAX_SLOTS, no repeats. */
export function expandSlots(spec: string): string[] {
  const list = /^\d+$/.test(spec.trim()) ? Array.from({ length: Number(spec) }, (_, i) => `ev${i + 1}`) : spec.split(',').map((s) => s.trim());
  if (!list.length || list.length > MAX_SLOTS) throw new Error(`give 1 to ${MAX_SLOTS} slots, got ${list.length}`);
  if (new Set(list).size !== list.length) throw new Error('a slot is named twice');
  for (const s of list) slotNames(s);
  return list;
}

/** The runner starts a client only while the 1-minute load average plus LOAD_PER_SLOT for each slot it already runs stays under
 *  this share of the cores (8 parallel slots peaked at a load of 57 on 18 cores and the game clients' timing suffered). The
 *  environment value FSWARM_EVAL_LOAD_FRACTION replaces it, for measuring the ceiling. */
export const LOAD_FRACTION = ((): number => { const v = Number(process.env.FSWARM_EVAL_LOAD_FRACTION); return v > 0 ? v : 0.6; })();
/** Load one running slot (client, server, agent) adds that the 1-minute average may not show yet. */
export const LOAD_PER_SLOT = 2;
/** What a run with no --slots uses. */
export const DEFAULT_SLOTS = 3;

/** Why new clients may not start now, or undefined: 2.5 GB free per new client, and the 1-minute load average (plus `running` times
 *  `loadPerSlot`) not above `loadFraction` of the cores (the whole core count when not given). */
export function preflight(o: { availableGb: number; load: number; cores: number; newClients: number; running?: number; loadPerSlot?: number; loadFraction?: number }): string | undefined {
  const need = o.newClients * MIN_FREE_GB_PER_CLIENT;
  if (o.availableGb < need) return `${o.availableGb.toFixed(1)} GB free, ${o.newClients} new client(s) need ${need.toFixed(1)} GB (${MIN_FREE_GB_PER_CLIENT} each)`;
  const share = o.loadFraction ?? 1, limit = share * o.cores, extra = (o.running ?? 0) * (o.loadPerSlot ?? 0);
  if (o.load + extra > limit + 1e-9) { // the epsilon: 0.6 * 18 is not exactly 10.8 in floating point
    return share === 1 && !extra ? `load average ${o.load.toFixed(1)} is above the ${o.cores} cores`
      : `load average ${o.load.toFixed(1)} plus ${extra.toFixed(1)} for ${o.running ?? 0} running slot(s) is above ${Math.round(share * 100)}% of the ${o.cores} cores (${limit.toFixed(1)})`;
  }
  return undefined;
}

/** Client starts are spaced STAGGER_MS apart across all slots of this process. */
let nextClientStart = 0;
export async function staggerClientStart(now: () => number = Date.now, wait: (ms: number) => Promise<void> = sleep): Promise<void> {
  const at = Math.max(now(), nextClientStart);
  nextClientStart = at + STAGGER_MS;
  if (at > now()) await wait(at - now());
}
export const resetStagger = (): void => { nextClientStart = 0; };

/** Gigabytes the machine can give a new process: free, inactive and speculative pages from vm_stat's text. */
export function availableGb(vmStat: string): number {
  const size = Number(/page size of (\d+) bytes/.exec(vmStat)?.[1] ?? 16384);
  const pages = (k: string) => Number(new RegExp(`Pages ${k}:\\s+(\\d+)`).exec(vmStat)?.[1] ?? 0);
  return ((pages('free') + pages('inactive') + pages('speculative')) * size) / 2 ** 30;
}

export const machine = () => ({ availableGb: availableGb(spawnSync('vm_stat', { encoding: 'utf8', timeout: 5000 }).stdout ?? ''), load: os.loadavg()[0], cores: os.cpus().length });

/** Refuses at once when the machine cannot take `newClients` more clients (a run's pre-flight). */
export function requireRoom(newClients: number, loadFraction?: number): void {
  const why = preflight({ ...machine(), newClients, loadFraction });
  if (why) throw new Error(`not enough room to start ${newClients} client(s): ${why}`);
}

/** The machine had no room for one more client within the wait: not a fault of the case, the runner may use fewer slots. */
export class NoRoomError extends Error {}

/** A client's memory is still growing for this long after its start, so free memory read in that time does not yet show it. */
export const RAMP_MS = 15_000;
const recentStarts: number[] = [];
/** Clients this process started and has not closed: each counts LOAD_PER_SLOT against the load limit. */
let activeClients = 0;
export const resetStarts = (): void => { recentStarts.length = 0; activeClients = 0; };

/** Highest 1-minute load average seen from now until stop() (read every everyMs). */
export function watchLoad(read: () => number = () => os.loadavg()[0], everyMs = 5000): { stop: () => number } {
  let max = read();
  const t = setInterval(() => { max = Math.max(max, read()); }, everyMs);
  t.unref?.();
  return { stop: () => { clearInterval(t); max = Math.max(max, read()); return max; } };
}

/** Takes this client's turn and its room. First the stagger, then the check, so the memory read is the one after the earlier
 *  starts; the clients this process started less than RAMP_MS ago are counted as not yet in the reading. Check and claim are one
 *  synchronous step, so workers that wait together cannot all pass on the same free memory. Throws when no room comes up in timeoutMs. */
export async function claimClientStart(o: { timeoutMs: number; now?: () => number; wait?: (ms: number) => Promise<void>; read?: () => { availableGb: number; load: number; cores: number }; log?: (s: string) => void; loadFraction?: number } = { timeoutMs: 120_000 }): Promise<void> {
  const now = o.now ?? Date.now, wait = o.wait ?? sleep, read = o.read ?? machine;
  await staggerClientStart(now, wait);
  const deadline = now() + o.timeoutMs;
  let said = false;
  for (;;) {
    while (recentStarts.length && now() - recentStarts[0] >= RAMP_MS) recentStarts.shift();
    const why = preflight({ ...read(), newClients: 1 + recentStarts.length, running: activeClients, loadPerSlot: LOAD_PER_SLOT, loadFraction: o.loadFraction ?? LOAD_FRACTION });
    if (why === undefined) { recentStarts.push(now()); activeClients++; return; }
    if (now() >= deadline) throw new NoRoomError(`timed out after ${Math.round(o.timeoutMs / 1000)} s waiting for the machine to take one more client: ${why}`);
    if (!said) { said = true; (o.log ?? console.log)(`  a slot waits to start its client: ${why}`); }
    await wait(1000);
  }
}

/** Server-side Lua through RCON, with `P` the slot's player; retries while the fresh server's first replies are not JSON. */
export function luaChannel(rcon: Rcon, player: string): (code: string) => Promise<any> {
  return async (code) => {
    let out = '';
    for (let i = 0; i < 3; i++) {
      out = await withTimeout(rcon.lua(`local P = game.get_player('${player}') rcon.print(helpers.table_to_json({(function() ${code} end)()}))`), 20_000, 'rcon lua');
      try { return JSON.parse(out)[0] ?? null; } catch { await sleep(500); }
    }
    throw new Error('rcon: ' + out.slice(0, 200));
  };
}

export type Slot = {
  slot: string; seed: number; server: ServerInfo; client: string; player: Player; rcon: Rcon;
  lua: (code: string) => Promise<any>; serverLog: string;
  tick: () => Promise<number>;
  /** After a call overran its limit: closes the connection it uses (so it can send nothing more), connects again,
   *  and releases every key and button the old Player may have held. Returns what was released, whether the call ended, and whether the old
   *  connection is really cut (a request on it fails): a call that does not end can then send nothing more. */
  isolate: (call: Promise<unknown>) => Promise<{ released: string[]; stopped: boolean; cutOff: boolean }>;
  started: { server: boolean; client: boolean };
  close: () => Promise<void>;
};

/** Brings the slot up (or reuses it). `keep` leaves what this call started running when it closes. */
export async function openSlot(opts: { slot: string; seed?: number; save?: string; keep?: boolean; viaGate?: boolean; pristine?: boolean; map?: MapProfile }): Promise<Slot> {
  if (opts.seed !== undefined) requireNotHeldOut(opts.seed, opts.viaGate === true);
  const { server: sname, client } = slotNames(opts.slot);
  const map: MapProfile = opts.map ?? 'default';
  const releases: (() => void)[] = [];
  const started = { server: false, client: false };
  let player: Player | undefined;
  let rcon: Rcon | undefined;
  let unregister = () => {};
  const close = async () => {
    unregister();
    try { await player?.releaseAll(); } catch {}
    try { player?.close(); } catch {}
    try { rcon?.close(); } catch {}
    if (!opts.keep) {
      if (started.client) { await stopClient(client).catch(() => {}); activeClients = Math.max(0, activeClients - 1); }
      if (started.server) await stopServer(sname).catch(() => {});
    }
    for (const r of releases.reverse()) r();
  };
  unregister = onShutdown(close);
  try {
    releases.push(await takeLock(path.join(RUNTIME, 'eval/slots', `${sname}.lock`), { what: `slot ${sname}`, timeoutMs: 60_000 }));
    releases.push(await takeLock(lockDir('client', client), { what: `client ${client}`, timeoutMs: 60_000 }));

    const marker = path.join(serverDir(sname), 'eval-slot.json');
    const wantSave = opts.save && !['fresh', 'lab'].includes(opts.save) ? opts.save : undefined;
    if (wantSave && opts.seed === undefined) throw new Error(`save ${wantSave} needs a seed`);
    if (wantSave) requireFreshSave(wantSave, opts.seed!); // before anything is touched
    // A slot server made by this runner (it has the marker) is rebuilt when it is stopped and has another seed or save, and
    // for every milestone-save episode, which starts from the pristine save.
    const made = readJson<{ seed?: number; save?: string; map?: MapProfile }>(marker);
    if (made && opts.seed !== undefined) {
      const curMap = profileOf(made);
      const cur = readJson<ServerInfo>(path.join(serverDir(sname), 'server.json'));
      const differs = cur?.seed !== opts.seed || curMap !== map || (made.save ?? undefined) !== wantSave || wantSave !== undefined || opts.pristine === true;
      if (cur && differs) {
        if (serverRunning(cur)) { if (wantSave || opts.pristine) throw new Error(`slot ${opts.slot} is running: stop it, a milestone-save episode starts from the pristine save`); }
        else {
          try { if (clientRunning(loadClient(client))) throw new Error(`client ${client} is running: stop it before changing the seed or save of slot ${opts.slot}`); } catch (e) { if (/is running/.test((e as Error).message)) throw e; }
          fs.rmSync(serverDir(sname), { recursive: true, force: true });
        }
      }
    }
    if (!fs.existsSync(path.join(serverDir(sname), 'server.json'))) {
      if (opts.seed === undefined) throw new Error(`server ${sname} does not exist: give --seed N to create it`);
      await createServer(sname, { seed: opts.seed, ...mapFiles(map), autoPause: false });
      if (wantSave) { // the save replaces the fresh map: the newest zip in saves/ is what the server loads
        const saves = path.join(serverDir(sname), 'saves');
        for (const f of fs.readdirSync(saves)) fs.rmSync(path.join(saves, f), { force: true });
        fs.copyFileSync(zipPath(wantSave, opts.seed), path.join(saves, `${sname}.zip`));
      }
      fs.writeFileSync(marker, JSON.stringify({ seed: opts.seed, save: wantSave ?? null, map, by: 'swarm eval' }) + '\n');
    }
    let info = loadServer(sname);
    if (info.seed !== undefined) requireNotHeldOut(info.seed, opts.viaGate === true); // a run without --seed reuses the slot's server
    const settings = readJson<{ auto_pause?: boolean }>(path.join(serverDir(sname), 'server-settings.json'));
    if (settings?.auto_pause !== false) throw new Error(`server ${sname} has auto_pause on: it is not an evaluation server`);
    if (opts.seed !== undefined && info.seed !== opts.seed) throw new Error(`server ${sname} has seed ${info.seed}, not ${opts.seed}: use another slot, or stop it and remove runtime/servers/${sname}`);
    if (!serverRunning(info)) {
      info = await startServer(sname, false).catch((e) => { throw e instanceof NoTurnError ? new NoRoomError(e.message) : e; }); // the other slots go on
      started.server = true;
    }

    const connect = `127.0.0.1:${info.port}`;
    let running = false;
    try { const c = loadClient(client); running = clientRunning(c); if (running && c.connect !== connect) throw new Error(`client ${client} is connected to ${c.connect}, not ${connect}`); } catch (e) { if (/connected to/.test((e as Error).message)) throw e; }
    if (!running) {
      await claimClientStart({ timeoutMs: 180_000 });
      await startClient(client, connect, { size: '1280x720', attached: false });
      started.client = true;
    }
    rcon = await withTimeout(Rcon.connect('127.0.0.1', info.rconPort, info.rconPassword), 10_000, 'rcon connect');
    const lua = luaChannel(rcon, client);
    await waitFor(`player ${client} on the server`, async () => (await lua('return P ~= nil and P.connected and P.character ~= nil').catch(() => false)) === true, 30_000);
    const maps = await lua('return {game.map_settings.enemy_expansion.enabled, P.surface.map_gen_settings.peaceful_mode}');
    if (!mapMatches(map, maps?.[0], maps?.[1])) throw new Error(`server ${sname} was not made with the ${map} map (expansion enabled, peaceful mode): ${JSON.stringify(maps)}; stop it and remove runtime/servers/${sname}`);
    player = await Player.connect(sockPath(client), client);
    const rc = rcon;
    const slot: Slot = {
      slot: opts.slot, seed: info.seed ?? 0, server: info, client, player, rcon: rc, lua,
      serverLog: path.join(serverDir(sname), 'server.out'), started, close,
      tick: async () => Number(await lua('return game.tick')),
      isolate: async (call) => {
        const old = slot.player as unknown as { heldKeys?: Set<string>; heldButtons?: Set<number> };
        const keys = [...(old.heldKeys ?? [])], buttons = [...(old.heldButtons ?? [])];
        const oldPlayer = slot.player;
        oldPlayer.close();
        const cutOff = await Promise.race([oldPlayer.call({ op: 'ping' }).then(() => false, () => true), sleep(2000).then(() => false)]);
        const stopped = await Promise.race([call.then(() => true, () => true), sleep(3000).then(() => false)]);
        slot.player = await Player.connect(sockPath(client), client);
        player = slot.player; // close() shuts the current one
        const steps = [...keys.map((key) => ({ op: 'key', key, down: false })), ...buttons.map((button) => ({ op: 'mouse_button', button, down: false }))];
        if (steps.length) await slot.player.seq(steps);
        return { released: [...keys, ...buttons.map((b) => 'button ' + b)], stopped, cutOff };
      },
    };
    return slot;
  } catch (e) {
    await close();
    throw e;
  }
}
