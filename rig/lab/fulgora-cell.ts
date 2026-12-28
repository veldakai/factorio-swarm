// base_layout with the Fulgora science cell on a COPY of a real save, in a real client: the changed land read runs on Fulgora, then one
// call finds a place, checks it and builds the cell. The result is read back and printed.
//   ./swarm lab real-save --run rig/lab/fulgora-cell.ts --only
// OPERATOR FIXTURE (RCON, on the lab's own server only): moves the lab player to Fulgora, gives the parts, unlocks the two recipes if the
// copy has not, and reads the truth back. The placing itself is base_layout: mouse and keys.
import fs from 'node:fs';
import path from 'node:path';
import { sockPath } from '../src/client.ts';
import { Looks } from '../src/looks.ts';
import { Memory } from '../src/memory.ts';
import { serverDir } from '../src/paths.ts';
import { Player } from '../src/player.ts';
import { sleep } from '../src/proc.ts';
import { Rcon } from '../src/rcon.ts';
import { baseLayout, readLand, type BaseHands, type BaseResult } from '../src/routines/base-layout.ts';
import { readBase, type Base } from '../src/routines/base-plan.ts';
import { loadServer } from '../src/server.ts';
import { query } from '../src/senses.ts';
import type { Sample, SenseRead } from '../src/sense-smoke.ts';

/** The point the cell is wanted near, on the big island of Fulgora, and where the player is set down. */
const NEAR = { x: -185, y: 93 }, STAND = { x: -185, y: 104 };
const PARTS = { 'electromagnetic-plant': 2, 'requester-chest': 3, 'passive-provider-chest': 1, 'fast-inserter': 4, substation: 1, 'lightning-rod': 1, pipe: 12, 'pipe-to-ground': 8, 'big-electric-pole': 10 };
const RECIPES = ['electrolyte', 'electromagnetic-science-pack'];
const STEP_MS = 24_000;

const lua = async <T>(s: Sample, code: string): Promise<T> => {
  if (!/^rsv-[a-z0-9]+$/.test(s.player)) throw new Error(`${s.player} is no lab copy: nothing is changed`);
  const info = loadServer(s.player);
  const rcon = await Rcon.connect('127.0.0.1', info.rconPort, info.rconPassword);
  try {
    const out = await rcon.lua(code.replace(/--[^\n]*/g, '').replace(/\n/g, ' '));
    try { return JSON.parse(out) as T; } catch { console.log(`rcon: ${out.slice(0, 600)}`); throw new Error('rcon answered no JSON'); }
  } finally { rcon.close(); }
};
const tick = (s: Sample) => query(s.b, 'return helpers.table_to_json{tick = game.tick}', { player: s.player });

type Box = { fluid?: string; amount?: number; segment?: number; to: { name: string; x: number; y: number }[] };
type Entity = { name: string; x: number; y: number; direction: number; recipe?: string; network?: number; connected?: boolean; boxes: Box[] };
/** Holmium-solution and heavy-oil into the two inlets and stone into the electrolyte plant: the game then shows which port each fluid reaches. */
const FEED = (x: number, y: number) => `local s = game.surfaces.fulgora
local function at(dx, dy, type) return s.find_entities_filtered{position = {${x} + dx, ${y} + dy}, radius = 0.4, type = type}[1] end
local south, west, plant = at(0, 2, 'pipe-to-ground'), at(-6, 0, 'pipe-to-ground'), at(-2.5, -0.5, 'assembling-machine')
local o = {holmium = south.insert_fluid{name = 'holmium-solution', amount = 100}, oil = west.insert_fluid{name = 'heavy-oil', amount = 100}, stone = plant.insert{name = 'stone', count = 10}}
rcon.print(helpers.table_to_json(o))`;
/** Everything of the force in a rectangle of Fulgora, with what each fluid box is joined to. */
const BACK = (x0: number, y0: number, x1: number, y1: number) => `local o = {}
for _, e in ipairs(game.surfaces.fulgora.find_entities_filtered{area = {{${x0}, ${y0}}, {${x1}, ${y1}}}, force = 'player'}) do
  if e.type ~= 'character' and e.type ~= 'logistic-robot' and e.type ~= 'construction-robot' then
    local r = {name = e.name, x = e.position.x, y = e.position.y, direction = e.direction, boxes = {}}
    if e.type == 'assembling-machine' then local rec = e.get_recipe() r.recipe = rec and rec.name end
    r.network = e.electric_network_id
    if e.prototype.electric_energy_source_prototype then r.connected = e.is_connected_to_electric_network() end
    for i = 1, e.fluids_count do
      local f = e.get_fluid(i)
      local b = {to = {}, segment = e.get_fluid_segment_id(i), fluid = f and f.name or nil, amount = f and math.floor(f.amount) or nil}
      for _, c in ipairs(e.get_fluid_box_pipe_connections(i) or {}) do
        if c.target then local t = c.target b.to[#b.to + 1] = {name = t.name, x = t.position.x, y = t.position.y} end
      end
      r.boxes[i] = b
    end
    o[#o + 1] = r
  end
end
rcon.print(helpers.table_to_json(o))`;
const SOURCES = (network: number) => `local n = {} for _, e in ipairs(game.surfaces.fulgora.find_entities_filtered{force = 'player', type = {'lightning-attractor', 'accumulator', 'solar-panel'}}) do
if e.electric_network_id == ${network} then n[e.name] = (n[e.name] or 0) + 1 end end rcon.print(helpers.table_to_json(n))`;

type Job = { done: boolean; calls: BaseResult[]; error?: string; before?: Entity[]; player?: Player };
const job: Job = { done: false, calls: [] };

async function build(s: Sample): Promise<void> {
  const player = job.player = await Player.connect(sockPath(s.player), s.player);
  const hands = Object.assign(player, { looks: new Looks(player, new Memory()) }) as unknown as BaseHands;
  const base = readBase('fulgora-science-cell') as Base;
  const call = async (label: string, o: Parameters<typeof baseLayout>[1]) => {
    const r = await baseLayout(hands, o);
    console.log(`${label}: ${JSON.stringify(r)}`);
    return r;
  };
  const common = { base, stage: 'A', group: 'cell' };
  const found = await call('find', { ...common, at: NEAR, find: true });
  // The free block by the science area first (dry runs), else the best place found.
  let at: { x: number; y: number } | undefined;
  for (const p of [{ x: -184.5, y: 93.5 }, { x: -185.5, y: 93.5 }, { x: -184.5, y: 92.5 }]) {
    if ((await call(`dry run at the free block ${p.x}, ${p.y}`, { ...common, at: p, dryRun: true })).ok) { at = p; break; }
  }
  at ??= found.places?.[0];
  if (!at) throw new Error('no place found');
  const area = [at.x - 9, at.y - 7, at.x + 9, at.y + 7] as const;
  job.before = await lua<Entity[]>(s, BACK(...area));
  if (!Array.isArray(job.before)) job.before = [];
  await call('dry run', { ...common, at, dryRun: true });
  job.calls.push(await call('build', { ...common, at }));
  if (!job.calls[0]!.finished) job.calls.push(await call('build again', { ...common, at }));
  console.log(`fed: ${JSON.stringify(await lua(s, FEED(Math.floor(at.x) + 0.5, Math.floor(at.y) + 0.5)))}`);
  await sleep(8000);
  const after = await lua<Entity[]>(s, BACK(...area));
  report(base, at, job.before, after);
  const sub = after.find((e) => e.name === 'substation' && !job.before!.some((b) => b.name === e.name && b.x === e.x && b.y === e.y));
  if (sub?.network !== undefined) console.log(`sources on the substation's network ${sub.network}: ${JSON.stringify(await lua(s, SOURCES(sub.network)))}`);
}

/** Prints every row of the cell as it stands, and every fluid join that leaves the cell. */
function report(base: Base, found: { x: number; y: number }, before: Entity[], after: Entity[]): void {
  const at = { x: Math.floor(found.x) + 0.5, y: Math.floor(found.y) + 0.5 };
  const rows = base.stages[0]!.groups[0]!.rows;
  const stood = rows.map((r) => after.find((e) => e.name === r.name && Math.abs(e.x - at.x - r.x) < 0.6 && Math.abs(e.y - at.y - r.y) < 0.6));
  console.log(`anchor tile ${at.x}, ${at.y}: ${stood.filter(Boolean).length} of ${rows.length} rows stand; ${before.length} entities of the force were in the area before`);
  const mine = new Set(stood.filter(Boolean).map((e) => `${e!.x},${e!.y}`));
  rows.forEach((r, i) => {
    const e = stood[i], rel = (p: { x: number; y: number }) => `${p.x - at.x},${p.y - at.y}`;
    if (!e) return console.log(`MISSING ${r.name} ${r.x},${r.y}`);
    const boxes = (Array.isArray(e.boxes) ? e.boxes : []).map((b, n) => `${n + 1}:${b.fluid ?? '-'} ${b.amount ?? ''} seg ${b.segment} [${(Array.isArray(b.to) ? b.to : []).map((t) => `${t.name} ${rel(t)}${mine.has(`${t.x},${t.y}`) ? '' : ' FOREIGN'}`).join('; ')}]`);
    console.log(`${r.name} ${r.x},${r.y} dir ${e.direction}${e.recipe ? ` recipe ${e.recipe}` : ''}${e.network !== undefined ? ` net ${e.network}` : ''}${e.connected !== undefined ? ` connected ${e.connected}` : ''} ${boxes.join(' ')}`);
  });
  for (const e of after) for (const b of Array.isArray(e.boxes) ? e.boxes : []) for (const t of Array.isArray(b.to) ? b.to : []) {
    if (!mine.has(`${e.x},${e.y}`) && mine.has(`${t.x},${t.y}`)) console.log(`FOREIGN JOIN: ${e.name} ${e.x},${e.y} to ${t.name} ${t.x},${t.y}`);
  }
}

const step = (name: string, run: (s: Sample) => Promise<unknown>): SenseRead => ({ file: 'fulgora-cell.ts', name, run });

const reads: SenseRead[] = [
  step('to Fulgora with the parts', async (s) => {
    const given = await lua<object>(s, `local P = game.get_player('${s.player}') local s = game.surfaces.fulgora
P.teleport(s.find_non_colliding_position('character', {${STAND.x}, ${STAND.y}}, 40, 0.5), s) P.character.destructible = false
local o = {recipes = {}, bag = {}}
for _, n in ipairs({${RECIPES.map((r) => `'${r}'`)}}) do local r = P.force.recipes[n] o.recipes[n] = r.enabled r.enabled = true end
${Object.entries(PARTS).map(([n, c]) => `o.bag['${n}'] = P.insert{name = '${n}', count = ${c}}`).join(' ')}
o.surface = P.surface.name o.x = P.position.x o.y = P.position.y rcon.print(helpers.table_to_json(o))`);
    console.log('fixture:', JSON.stringify(given));
    await sleep(3000);
    await tick(s);
  }),
  step('the land read on Fulgora', async (s) => {
    const l = await readLand({ bridge: s.b, name: s.player }, { left_top: { x: NEAR.x - 40, y: NEAR.y - 30 }, right_bottom: { x: NEAR.x + 40, y: NEAR.y + 30 } }, 'all');
    const taken = l.cells.filter((c) => c & 2).length, unknown = l.cells.filter((c) => c & 32).length;
    console.log(`land read: ${l.cells.length} tiles, ${taken} liquid or cliff, ${unknown} not charted, ${l.own?.length} own things, networks ${[...new Set((l.own as { network?: number }[] ?? []).map((t) => t.network).filter((n) => n !== undefined))].join(' ')}`);
  }),
  step('base_layout starts', async (s) => {
    void build(s).catch((e: Error) => { job.error = e.stack ?? e.message; }).finally(() => { job.done = true; job.player?.close(); });
    await tick(s);
  }),
  ...Array.from({ length: 24 }, (_, i) => step(`building ${i + 1}`, async (s) => {
    for (const end = Date.now() + STEP_MS; !job.done && Date.now() < end;) await sleep(1000);
    await tick(s);
  })),
  step('the end', async (s) => {
    await tick(s);
    const log = fs.readFileSync(path.join(serverDir(s.player), 'server.out'), 'utf8');
    console.log(`desync lines in the server log: ${log.split('\n').filter((l) => /playerDesynced/.test(l)).length}`);
    if (!job.done) throw new Error('base_layout is still running');
    if (job.error) { console.log(job.error); throw new Error('base_layout run failed, see above'); }
  }),
];
export default reads;
