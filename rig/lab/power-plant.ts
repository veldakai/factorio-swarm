// The look at the power plants on a COPY of a real save: is the Lua right there, how long does it take, does it desync, and what would be said?
// It looks, takes one water pipe away (operator RCON, refused on any server but the rsv-* copy), runs 90 s of game, looks again, puts the pipe back
// and looks a third time. The result is in runtime/lab-results/power-plant.json.
//   ./swarm lab real-save --run rig/lab/power-plant.ts --only [--server first | --save FILE] [--spots 8]
// Prints the facts, the lines the team would hear, and every status of the machines of the plants, against which the names in POWER_PLANT are checked.
import fs from 'node:fs';
import path from 'node:path';
import { RUNTIME, serverDir, writeJson } from '../src/paths.ts';
import { Rcon } from '../src/rcon.ts';
import { loadServer } from '../src/server.ts';
import { powerText, standing, standText, wasteText } from '../../agent/src/power-forecast.ts';
import { sleep } from '../src/proc.ts';
import { powerPlant, query, type PlantFacts } from '../src/senses.ts';
import type { Sample, SenseRead } from '../src/sense-smoke.ts';

const STATUSES = `local P, names, out = game.get_player(A.player), {}, {}
for k, v in pairs(defines.entity_status) do names[v] = k end
for _, e in ipairs(P.surface.find_entities_filtered{force = P.force, type = {'generator', 'boiler', 'reactor'}}) do
  local k = e.name .. ' ' .. (names[e.status] or 'no status')
  out[k] = (out[k] or 0) + 1
end
return helpers.table_to_json(out)`;

/** Game ticks without the pipe, and with it back before the third look. */
const WITHOUT = 90 * 60, BACK = 20 * 60;
/** One step waits this long at most (a read has 30 s); enough steps follow for a slow lab. */
const STEP_MS = 24_000;
const RESULT = path.join(RUNTIME, 'lab-results', 'power-plant.json');
const PIPE = (x: number) => `local s = game.surfaces['nauvis']
local e = s.find_entities_filtered{type = {'pipe', 'pipe-to-ground'}, position = {${x}, -27.5}, radius = 0.2, limit = 1}[1]
if not e then rcon.print('null') return end
local p = {name = e.name, x = e.position.x, y = e.position.y, direction = e.direction, force = e.force.name, quality = e.quality.name}
rcon.print(e.destroy() and helpers.table_to_json(p) or 'null')`;
type Pipe = { name: string; x: number; y: number; direction: number; force: string; quality: string };
const BACK_PIPE = (p: Pipe) => `local e = game.surfaces['nauvis'].create_entity{name = '${p.name}', position = {${p.x}, ${p.y}}, direction = ${p.direction}, force = '${p.force}', quality = '${p.quality}'}
rcon.print(e and 'true' or 'false')`;
/** The pole nearest the plant, so the network looked at is the plant's and not an outpost's. */
const POLE = `local s = game.surfaces['nauvis']
local at, best, d = {x = 74, y = -40}, nil, nil
for _, e in ipairs(s.find_entities_filtered{type = 'electric-pole', position = at, radius = 100, force = 'player'}) do
  local n = (e.position.x - at.x) ^ 2 + (e.position.y - at.y) ^ 2
  if not d or n < d then best, d = e, n end
end
rcon.print(best and helpers.table_to_json(best.position) or 'null')`;

type Look = { tick: number; ms: number; stands: Record<string, number>; said: string[]; facts: PlantFacts };
const seen: { pipe?: Pipe; removedAt?: number; backAt?: number; restored?: boolean; looks: Look[]; tried: Set<number> } = { looks: [], tried: new Set() };

const now = async (s: Sample): Promise<number> => (await query(s.b, 'return helpers.table_to_json{tick = game.tick}', { player: s.player })).tick;

/** Lua that writes, on the lab's throwaway copy only: the player of `swarm lab real-save` has the name of its server. */
async function operator<T>(s: Sample, code: string): Promise<T> {
  if (!/^rsv-[a-z0-9]+$/.test(s.player)) throw new Error(`${s.player} is no lab copy: nothing is changed`);
  const info = loadServer(s.player);
  const rcon = await Rcon.connect('127.0.0.1', info.rconPort, info.rconPassword);
  try {
    const out = await rcon.lua(code);
    try { return JSON.parse(out) as T; } catch { throw new Error(`rcon: ${out.slice(0, 200)}`); }
  } finally { rcon.close(); }
}

/** The n-th look (from 0), once: a step run again after a desync adds none. */
async function lookAt(s: Sample, n: number): Promise<unknown> {
  const tick = await now(s);
  if (seen.looks[n]) return seen.looks[n];
  const pole = await operator<{ x: number; y: number } | null>(s, POLE);
  if (!pole) throw new Error('no pole near the plant at 74, -40');
  const f = await powerPlant(s.b, s.player, pole);
  if (!f) throw new Error('the pole was not found again');
  const stands = standing(f);
  const said = [powerText(f), wasteText(f), Object.keys(stands).length ? standText(f, Object.keys(stands)) : undefined].filter((t): t is string => !!t);
  seen.looks[n] = { tick, ms: f.ms, stands, said, facts: f };
  console.log(`look ${n + 1}: ${f.ms} ms`, JSON.stringify(stands), said.join('\n') || 'nothing to say');
  return f;
}

async function waitUntil(s: Sample, from: number | undefined, ticks: number): Promise<void> {
  for (const end = Date.now() + STEP_MS; (await now(s)) < (from ?? 0) + ticks && from !== undefined && Date.now() < end;) await sleep(1000);
}

async function finish(s: Sample): Promise<unknown> {
  await operator(s, "game.force_crc() rcon.print('true')");
  await sleep(4000); // a failed checksum is in the log within this
  const desyncs = fs.readFileSync(path.join(serverDir(s.player), 'server.out'), 'utf8').split('\n').filter((l) => /playerDesynced/.test(l)).length;
  const [a, b, c] = seen.looks;
  const dry = 'heat-exchanger without water', still = 'steam-turbine without steam';
  const ran = seen.removedAt !== undefined && b ? b.tick - seen.removedAt : 0;
  const ok = desyncs === 0 && !!seen.restored && !!a && !!b && !!c && ran >= WITHOUT && b.stands[dry] === 8 && b.stands[still] === 12
    && Object.keys(a.stands).length === 0 && Object.keys(c.stands).length === 0;
  const result = { ok, desyncs, pipe: seen.pipe, restored: !!seen.restored, ticksWithout: ran, looks: seen.looks };
  fs.mkdirSync(path.dirname(RESULT), { recursive: true });
  writeJson(RESULT, result);
  console.log(`ok ${ok}, ${desyncs} desyncs: ${RESULT}`);
  if (!ok) throw new Error(`not as expected, see ${RESULT}`);
  return result;
}

const step = (name: string, run: (s: Sample) => Promise<unknown>): SenseRead => ({ file: 'power-plant.ts', name, run });
const waits = (name: string, n: number, from: () => number | undefined, ticks: number): SenseRead[] =>
  Array.from({ length: n }, (_, i) => step(`${name} ${i + 1}`, (s) => waitUntil(s, from(), ticks)));

const reads: SenseRead[] = [
  step('statuses of the power plants', async (s) => { const r = await query(s.b, STATUSES, { player: s.player }); console.log(r); return r; }),
  step('first look', (s) => lookAt(s, 0)),
  step('pipe away', async (s) => {
    await now(s);
    if (seen.tried.has(0) || !seen.looks[0]) return;
    seen.tried.add(0);
    const pipe = (await operator<Pipe | null>(s, PIPE(58.5))) ?? (await operator<Pipe | null>(s, PIPE(63.5)));
    if (!pipe) throw new Error('no pipe at 58.5 or 63.5, -27.5');
    seen.pipe = pipe;
    seen.removedAt = await now(s);
  }),
  ...waits('without the pipe', 8, () => seen.removedAt, WITHOUT),
  step('second look', (s) => lookAt(s, 1)),
  step('pipe back', async (s) => {
    await now(s);
    if (!seen.pipe || seen.restored) return;
    if (!(await operator<boolean>(s, BACK_PIPE(seen.pipe)))) throw new Error('the pipe was not put back');
    seen.restored = true;
    seen.backAt = await now(s);
  }),
  ...waits('with the pipe back', 3, () => seen.backAt, BACK),
  step('third look', (s) => lookAt(s, 2)),
  step('result', async (s) => { await now(s); return finish(s); }),
];
export default reads;
