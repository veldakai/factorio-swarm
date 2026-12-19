// Seeds: screening candidate maps by ground truth, choosing the development and held-out sets, and the guard that
// keeps held-out seeds for stage gates. Files: eval/seeds-screen.json (all screened rows) and eval/seeds.json (the sets).
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, serverDir } from '../paths.ts';
import { Rcon } from '../rcon.ts';
import { createServer, loadServer, startServer, stopServer } from '../server.ts';
import { withTimeout } from '../proc.ts';
import { MAP_GEN, MAP_SETTINGS } from './slots.ts';
import { onShutdown } from './shutdown.ts';

export const SCREEN_FILE = path.join(ROOT, 'eval/seeds-screen.json');
export const SEEDS_FILE = path.join(ROOT, 'eval/seeds.json');
const R = 160; // tiles around spawn that are generated and measured
export const NEEDED = ['iron-ore', 'copper-ore', 'coal', 'stone'] as const;
/** A burner-city start needs all four within this distance of spawn. */
export const MAX_RESOURCE = 150;

export type ScreenRow = {
  seed: number; spawn: { x: number; y: number }; iron: number | null; copper: number | null; coal: number | null; stone: number | null;
  water: number | null; tree: number | null; cliffs: number; score: number; valid: boolean;
};
export type SeedClass = 'easy' | 'typical' | 'hard';
export type Chosen = { seed: number; class: SeedClass; score: number };
export type SeedSets = { version: number; screenedFrom: number; screenedCount: number; at: string; dev: Chosen[]; heldout: Chosen[] };

/** The score of a start: the sum of the distances to what it needs (a missing thing counts as the measured radius). Low is easy. */
export function scoreOf(r: Pick<ScreenRow, 'iron' | 'copper' | 'coal' | 'stone' | 'water' | 'tree'>): number {
  return Math.round([r.iron, r.copper, r.coal, r.stone, r.water, r.tree].reduce<number>((t, d) => t + (d ?? R), 0));
}

export const isValid = (r: Pick<ScreenRow, 'iron' | 'copper' | 'coal' | 'stone'>): boolean =>
  [r.iron, r.copper, r.coal, r.stone].every((d) => d !== null && d <= MAX_RESOURCE);

/** Splits the valid rows into dev and held-out sets of 4: each gets one easy, two typical and one hard seed.
 *  Ranked by score: ranks 0 and 1 are easy, the last two hard, the four around the median typical; the two sets alternate. */
export function chooseSets(rows: ScreenRow[]): { dev: Chosen[]; heldout: Chosen[] } {
  const ok = rows.filter((r) => r.valid).sort((a, b) => a.score - b.score || a.seed - b.seed);
  if (ok.length < 8) throw new Error(`only ${ok.length} of ${rows.length} screened seeds are valid; need 8 (screen more with --count)`);
  const n = ok.length, m = Math.floor(n / 2);
  const pick = (i: number, c: SeedClass): Chosen => ({ seed: ok[i].seed, class: c, score: ok[i].score });
  return {
    dev: [pick(0, 'easy'), pick(m - 1, 'typical'), pick(m + 1, 'typical'), pick(n - 1, 'hard')],
    heldout: [pick(1, 'easy'), pick(m - 2, 'typical'), pick(m, 'typical'), pick(n - 2, 'hard')],
  };
}

export function readSeedSets(file = SEEDS_FILE): SeedSets | undefined {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) as SeedSets; } catch { return undefined; }
}

/** Which set a seed belongs to; seeds in neither are ad hoc. */
export function seedSetOf(seed: number, sets = readSeedSets()): 'dev' | 'heldout' | 'adhoc' {
  if (sets?.heldout.some((c) => c.seed === seed)) return 'heldout';
  if (sets?.dev.some((c) => c.seed === seed)) return 'dev';
  return 'adhoc';
}

/** Throws for a held-out seed unless the caller is a stage gate. */
export function requireNotHeldOut(seed: number, viaGate: boolean, sets = readSeedSets()): void {
  if (!viaGate && seedSetOf(seed, sets) === 'heldout') throw new Error(`seed ${seed} is held out: only swarm eval gate runs it`);
}

const MEASURE = `
local s = game.surfaces[1]
local sp = game.forces.player.get_spawn_position(s)
s.request_to_generate_chunks(sp, 11)
s.force_generate_chunk_requests()
local function dist(p) return math.sqrt((p.x - sp.x) ^ 2 + (p.y - sp.y) ^ 2) end
local function nearest(name)
  local best
  for _, e in ipairs(s.find_entities_filtered{position = sp, radius = ${R}, name = name}) do
    local d = dist(e.position)
    if not best or d < best then best = d end
  end
  return best
end
local water
local names = {'water', 'deepwater', 'water-shallow', 'water-mud', 'water-green', 'deepwater-green'}
for cx = -5, 5 do for cy = -5, 5 do
  local x, y = math.floor(sp.x / 32) * 32 + cx * 32, math.floor(sp.y / 32) * 32 + cy * 32
  if s.count_tiles_filtered{area = {{x, y}, {x + 32, y + 32}}, name = names} > 0 then
    local d = dist{x = x + 16, y = y + 16}
    if not water or d < water then water = d end
  end
end end
local tree
for _, e in ipairs(s.find_entities_filtered{position = sp, radius = 150, type = 'tree'}) do
  local d = dist(e.position)
  if not tree or d < tree then tree = d end
end
rcon.print(helpers.table_to_json({spawn = sp, iron = nearest('iron-ore'), copper = nearest('copper-ore'), coal = nearest('coal'), stone = nearest('stone'),
  water = water, tree = tree, cliffs = s.count_entities_filtered{type = 'cliff', position = sp, radius = 60}}))`;

const round = (v: unknown): number | null => (typeof v === 'number' ? Math.round(v) : null);

/** Creates the map headless, generates the ground around spawn and measures it. The server is a throwaway named evscr. */
export async function screenSeed(seed: number): Promise<ScreenRow> {
  const name = 'evscr';
  fs.rmSync(serverDir(name), { recursive: true, force: true });
  await createServer(name, { seed, mapGenSettings: MAP_GEN, mapSettings: MAP_SETTINGS, autoPause: false });
  const unregister = onShutdown(async () => { await stopServer(name).catch(() => {}); fs.rmSync(serverDir(name), { recursive: true, force: true }); });
  try {
    const info = await startServer(name, false);
    const rcon = await withTimeout(Rcon.connect('127.0.0.1', info.rconPort, info.rconPassword), 10_000, 'rcon connect');
    try {
      let out = '';
      for (let i = 0; i < 3; i++) {
        out = await withTimeout(rcon.lua(MEASURE.replace(/\n/g, ' ')), 120_000, 'measure');
        if (out.trim().startsWith('{')) break;
      }
      const j = JSON.parse(out);
      const row = { seed, spawn: { x: Math.round(j.spawn.x), y: Math.round(j.spawn.y) }, iron: round(j.iron), copper: round(j.copper), coal: round(j.coal), stone: round(j.stone),
        water: round(j.water), tree: round(j.tree), cliffs: Number(j.cliffs) || 0 };
      return { ...row, score: scoreOf(row), valid: isValid(row) };
    } finally { rcon.close(); }
  } finally {
    unregister();
    try { loadServer(name); await stopServer(name); } catch {}
    fs.rmSync(serverDir(name), { recursive: true, force: true });
  }
}

/** Seeds from, from + step, ... (count of them). Maps of neighbouring seeds can be near copies of each other, so the step is large by default. */
export async function screen(from: number, count: number, log: (s: string) => void, step = 104729): Promise<ScreenRow[]> {
  const rows: ScreenRow[] = [];
  for (let i = 0; i < count; i++) {
    const seed = from + i * step;
    const t0 = Date.now();
    const r = await screenSeed(seed);
    rows.push(r);
    log(`seed ${seed}: iron ${r.iron} copper ${r.copper} coal ${r.coal} stone ${r.stone} water ${r.water} tree ${r.tree} cliffs ${r.cliffs} score ${r.score} ${r.valid ? 'ok' : 'INVALID'} (${((Date.now() - t0) / 1000).toFixed(0)} s)`);
    fs.writeFileSync(SCREEN_FILE, JSON.stringify({ from, count, step, game: '2.1.25', rows }, null, 2) + '\n'); // partial results survive an interruption
  }
  return rows;
}
