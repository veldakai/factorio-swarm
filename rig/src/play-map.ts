// Map report of a play session: how far from the spawn are water, ores, trees and enemies. Operator tool: it reads the server by RCON,
// read-only (it generates the chunks round the spawn, charts nothing for the players), before any client has joined. Nothing of it goes to an agent: the
// result is printed in the start output and stored in the session file (runtime/play), which no agent reads.
import fs from 'node:fs';
import path from 'node:path';
import { randomInt } from 'node:crypto';
import { readJson, serverDir, writeJson } from './paths.ts';
import { withTimeout } from './proc.ts';
import { Rcon } from './rcon.ts';
import { onShutdown } from './eval/shutdown.ts';
import { createServer, loadServer, serverRunning, startServer, stopServer } from './server.ts';

/** Look this far from the spawn (tiles): 10 chunks each way, 441 chunks, generated and read in about 1 s on a fresh server (measured, docs/play.md). It must exceed the largest threshold below, so "not found" means "too far". */
export const MAP_RADIUS = 320;
/** Water further than this from the spawn makes power slow (a pipe or a walk of 150 tiles before steam). Measured: a pair had power in 16 min with water near, 42 min with water 400 tiles away. */
export const HARD_WATER = 150;
/** Coal, iron, copper or stone further than this makes the burner stage slow. */
export const HARD_ORE = 150;
/** An enemy base (spawner or worm) closer than this to the spawn attacks or blocks walks early. */
export const HARD_ENEMY = 120;
export const MAX_PICK_TRIES = 6;
export const DEFAULT_PICK_TRIES = 3;
/** Total time for connect plus scan on the start path and in swarm play map (measured normal: about 1 s). A timeout does not stop the Lua on the server, so there is one attempt. */
export const MAP_BUDGET_MS = 20_000;

export type Spot = { dist: number; dir: string };
export type MapReport = { radius: number; water?: Spot; coal?: Spot; iron?: Spot; copper?: Spot; stone?: Spot; trees?: Spot; enemy?: Spot };
export type Verdict = { hard: boolean; reasons: string[] };
const KINDS = ['water', 'coal', 'iron', 'copper', 'stone', 'trees', 'enemy'] as const;

const COMPASS = ['E', 'SE', 'S', 'SW', 'W', 'NW', 'N', 'NE'];
/** Compass point of an offset from the spawn (the map's y grows to the south). */
export function direction(dx: number, dy: number): string {
  const a = Math.atan2(dy, dx); // 0 = east, pi/2 = south
  return COMPASS[((Math.round(a / (Math.PI / 4)) % 8) + 8) % 8];
}

/** Lua that generates the area round the spawn and prints the nearest offset (dx, dy) of each kind as JSON. Read-only apart from generating terrain. */
export const MAP_LUA = (r: number): string => `local s=game.surfaces[1] local sp=game.forces.player.get_spawn_position(s) local R=${r}
s.request_to_generate_chunks(sp, math.ceil(R/32)) s.force_generate_chunk_requests()
local a={{sp.x-R,sp.y-R},{sp.x+R,sp.y+R}} local out={}
local function put(k,p) local dx,dy=p.x-sp.x,p.y-sp.y local d=dx*dx+dy*dy if d<=R*R and (not out[k] or d<out[k][3]) then out[k]={dx,dy,d} end end
for _,t in pairs(s.find_tiles_filtered{area=a,collision_mask='water_tile'}) do put('water',t.position) end
for _,e in pairs(s.find_entities_filtered{area=a,type='resource'}) do local n=e.name if n=='coal' then put('coal',e.position) elseif n=='iron-ore' then put('iron',e.position) elseif n=='copper-ore' then put('copper',e.position) elseif n=='stone' then put('stone',e.position) end end
local cell,trees={},s.find_entities_filtered{area=a,type='tree'}
for _,e in pairs(trees) do local k=math.floor(e.position.x/6)..','..math.floor(e.position.y/6) cell[k]=(cell[k] or 0)+1 end
for _,e in pairs(trees) do if cell[math.floor(e.position.x/6)..','..math.floor(e.position.y/6)]>=8 then put('trees',e.position) end end
for _,e in pairs(s.find_entities_filtered{area=a,force='enemy',type={'unit-spawner','turret'}}) do put('enemy',e.position) end
for k,v in pairs(out) do out[k]={v[1],v[2]} end
rcon.print(helpers.table_to_json(out))`.replace(/\n/g, ' ');

/** Parses the Lua's JSON: offsets from the spawn become distance (rounded tiles) and compass point. */
export function parseMapReport(text: string, radius = MAP_RADIUS): MapReport {
  let raw: unknown;
  try { raw = JSON.parse(text.trim()); } catch { throw new Error('the map scan did not answer with JSON: ' + text.trim().slice(0, 80)); }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error('the map scan answered with something else than an object');
  const r: MapReport = { radius };
  for (const k of KINDS) {
    const v = (raw as Record<string, unknown>)[k];
    if (v === undefined) continue;
    if (!Array.isArray(v) || v.length < 2 || typeof v[0] !== 'number' || typeof v[1] !== 'number') throw new Error(`the map scan answered badly for ${k}`);
    r[k] = { dist: Math.round(Math.hypot(v[0], v[1])), dir: direction(v[0], v[1]) };
  }
  return r;
}

/** The report as one line, as in the start output and in swarm play status. */
export function mapLine(m: MapReport): string {
  const f = (label: string, s?: Spot, dir = true): string => (s ? `${label} ${s.dist}${dir ? ' ' + s.dir : ''}` : `${label} not within ${m.radius}`);
  const water = m.water ? `water ${m.water.dist} tiles ${m.water.dir}` : `water not within ${m.radius} tiles`;
  const enemy = m.enemy ? `nearest enemy base ${m.enemy.dist} ${m.enemy.dir}` : `no enemy base within ${m.radius}`;
  return `${water}, ${f('coal', m.coal)}, ${f('iron', m.iron)}, ${f('copper', m.copper)}, ${f('stone', m.stone)}, ${f('trees', m.trees, false)}; ${enemy}`;
}

/** Why a map is hard for the burner and power stages (empty list: it is fine). Exactly at a threshold is still fine. */
export function mapVerdict(m: MapReport): Verdict {
  const reasons: string[] = [];
  if (!m.water) reasons.push(`water is not within ${m.radius} tiles of spawn (power will take long)`);
  else if (m.water.dist > HARD_WATER) reasons.push(`water is ${m.water.dist} tiles from spawn (power will take long)`);
  for (const [label, s] of [['coal', m.coal], ['iron ore', m.iron], ['copper ore', m.copper], ['stone', m.stone]] as const) {
    if (!s) reasons.push(`${label} is not within ${m.radius} tiles of spawn`);
    else if (s.dist > HARD_ORE) reasons.push(`${label} is ${s.dist} tiles from spawn`);
  }
  if (m.enemy && m.enemy.dist < HARD_ENEMY) reasons.push(`enemies ${m.enemy.dist} tiles from spawn`);
  return { hard: reasons.length > 0, reasons };
}

/** The plain verdict line. With picking on, the owner is not told to restart by hand. */
export function verdictLine(v: Verdict, picking = false): string {
  if (!v.hard) return 'map looks fine for the burner and power stages';
  return `hard map: ${v.reasons.join('; ')}.` + (picking ? '' : ' Stop and start again for another seed, or use --seed N.');
}

/** Which of two hard maps is better: fewer problems, then nearer water (not found counts as farthest). */
const badness = (m: MapReport): [number, number] => [mapVerdict(m).reasons.length, m.water?.dist ?? Infinity];
export const betterMap = (a: MapReport, b: MapReport): boolean => { const x = badness(a); const y = badness(b); return x[0] !== y[0] ? x[0] < y[0] : x[1] < y[1]; };

export type PickDeps = {
  /** Makes the map of this seed, starts its server and reports it (or says the scan did not work). */ open: (seed: number) => Promise<MapReport | NotChecked>;
  /** Stops that server and deletes its fresh save. */ close: () => Promise<void>;
  seeds: () => number; say: (line: string) => void;
};
export type Picked = { seed: number; report?: MapReport; notChecked?: string; why: 'first map' | 'first map that passes' | 'best of the tries' | 'not checked' };
/**
 * --pick-map: tries random seeds one after the other; keeps the first map that passes. When none does, the best of the tries
 * (fewest problems, then nearest water) is made again from its seed. The server of the kept map is open when this returns.
 */
export async function pickMap(tries: number, d: PickDeps): Promise<Picked> {
  const n = Math.min(Math.max(1, Math.floor(tries)), MAX_PICK_TRIES);
  const done: { seed: number; report: MapReport }[] = [];
  const seen = new Set<number>();
  for (let i = 1; i <= n; i++) {
    let seed = d.seeds();
    while (seen.has(seed)) seed = d.seeds();
    seen.add(seed);
    const got = await d.open(seed);
    if ('notChecked' in got) { d.say(`try ${i} of ${n}, seed ${seed}: ${notCheckedLine(got.notChecked)}; this server is kept, no further tries`); return { seed, notChecked: got.notChecked, why: 'not checked' }; }
    const report = got;
    const v = mapVerdict(report);
    d.say(`try ${i} of ${n}, seed ${seed}: ${mapLine(report)}`);
    if (!v.hard) { d.say(`seed ${seed} passes: kept`); return { seed, report, why: i === 1 ? 'first map' : 'first map that passes' }; }
    d.say(`  hard: ${v.reasons.join('; ')}`);
    done.push({ seed, report });
    if (i < n) await d.close();
  }
  let best = done[0];
  for (const t of done) if (betterMap(t.report, best.report)) best = t;
  if (best !== done[done.length - 1]) { await d.close(); await d.open(best.seed); }
  d.say(`no map passed: kept the best of ${n} (fewest problems, then nearest water), seed ${best.seed}`);
  return { seed: best.seed, report: best.report, why: 'best of the tries' };
}

export type ScanConn = { lua: (code: string) => Promise<string>; close: () => void };
/**
 * Reads the map of a running server by RCON (this generates the chunks round the spawn). One attempt within budgetMs for connect
 * plus scan; the Lua is sent again once only when the reply was not JSON. Returns the report and the seconds it took.
 */
export async function scanServer(name: string, radius = MAP_RADIUS, budgetMs = MAP_BUDGET_MS, connect?: (ms: number) => Promise<ScanConn>): Promise<{ report: MapReport; seconds: number }> {
  const t0 = Date.now();
  const left = (): number => Math.max(1, budgetMs - (Date.now() - t0));
  const open = connect ?? (() => { const info = loadServer(name); return Rcon.connect('127.0.0.1', info.rconPort, info.rconPassword); });
  const rcon = await withTimeout(open(left()), Math.min(10_000, left()), 'rcon connect');
  try {
    for (let i = 0; ; i++) {
      const text = await withTimeout(rcon.lua(MAP_LUA(radius)), left(), 'rcon map scan'); // a timeout ends the scan: the Lua may still run on the server
      try { return { report: parseMapReport(text, radius), seconds: (Date.now() - t0) / 1000 }; } catch (e) {
        if (i >= 1 || !/did not answer with JSON/.test((e as Error).message) || left() <= 600) throw e; // the first reply of a fresh server is not always JSON
        await new Promise((r) => setTimeout(r, 500));
      }
    }
  } finally { rcon.close(); }
}

export type NotChecked = { notChecked: string };
/** A scan that fails never stops a start: the reason is returned as "not checked". */
export async function tryScan(scan: () => Promise<{ report: MapReport }>): Promise<MapReport | NotChecked> {
  try { return (await scan()).report; } catch (e) { return { notChecked: (e as Error).message.replace(/\s+/g, ' ').slice(0, 100) }; }
}
export const notCheckedLine = (why: string): string => `not checked (${why})`;

/** --pick-map needs a fresh server of its own: with a server of that name already there it is refused, before anything starts. */
export function pickMapRefusal(pickMap: number | undefined, serverExists: boolean, name: string): string | undefined {
  return pickMap !== undefined && serverExists ? `--pick-map needs a new map, but server ${name} exists (a saved game): drop --pick-map or pick another --name` : undefined;
}

/** Stops a server and deletes its directory (the save and all). Only a directory this module or swarm play made (marker file). */
export async function discardServer(name: string, marker: string): Promise<void> {
  const dir = serverDir(name);
  if (!fs.existsSync(path.join(dir, marker))) throw new Error(`server ${name} was not made for a map report: not removing it`);
  const info = readJson<{ pid?: number }>(path.join(dir, 'server.json'));
  if (info && serverRunning(loadServer(name))) await stopServer(name);
  fs.rmSync(dir, { recursive: true, force: true });
}

/** swarm play map --seed N [--seeds N,N,N]: a throwaway server per seed (name NAME, default pm), stopped and removed afterwards. */
export async function mapCommand(args: { seeds: number[]; name: string }, say: (l: string) => void = console.log): Promise<void> {
  const marker = 'play-map.json';
  for (const seed of args.seeds) {
    const t0 = Date.now();
    let made = false; let off = (): void => {};
    try {
      if (fs.existsSync(path.join(serverDir(args.name), 'server.json'))) {
        if (!fs.existsSync(path.join(serverDir(args.name), marker))) throw new Error(`server ${args.name} exists and is not a map-report server: pick another --name`);
        await discardServer(args.name, marker); // left over by an interrupted run
      }
      off = onShutdown(() => discardServer(args.name, marker)); // Ctrl-C or kill: stop and remove the throwaway server
      await createServer(args.name, { seed, autoPause: false });
      made = true;
      writeJson(path.join(serverDir(args.name), marker), { by: 'swarm play map', seed });
      await startServer(args.name, false);
      const { report, seconds } = await scanServer(args.name);
      say(`seed ${seed}  ${mapLine(report)}`);
      say(`          ${verdictLine(mapVerdict(report))}  (${seconds.toFixed(1)} s to generate and read, ${((Date.now() - t0) / 1000).toFixed(1)} s with the server)`);
    } catch (e) {
      say(`seed ${seed}  failed: ${(e as Error).message.slice(0, 160)}`);
    } finally {
      off();
      if (made) { try { await discardServer(args.name, marker); } catch (e) { say(`could not remove server ${args.name}: ${(e as Error).message.slice(0, 100)}`); } }
    }
  }
}

/** Parses swarm play map: --seed N or --seeds N,N,N (at most 8), --name NAME (default pm). */
export function parseMapArgs(rest: string[]): { seeds: number[]; name: string } {
  let seedList: string | undefined; let name = 'pm';
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === '--seed' || a === '--seeds') { seedList = rest[++i]; if (seedList === undefined) throw new Error(a + ' needs a value'); }
    else if (a === '--name') { name = rest[++i] ?? ''; if (!/^[A-Za-z0-9_-]{1,20}$/.test(name)) throw new Error('--name: letters, digits, - and _'); }
    else throw new Error('usage: swarm play map --seed N [--seeds N,N,N] [--name pm]');
  }
  if (!seedList) throw new Error('usage: swarm play map --seed N [--seeds N,N,N] [--name pm]');
  const seeds = seedList.split(',').map((s) => s.trim());
  for (const s of seeds) if (!/^\d+$/.test(s) || Number(s) > 4294967295) throw new Error(`seed ${JSON.stringify(s)}: a whole number, 0 to 4294967295`);
  if (seeds.length > 8) throw new Error('at most 8 seeds at a time');
  return { seeds: seeds.map(Number), name };
}
export const randomSeed = (): number => randomInt(1, 2 ** 31 - 1);
