// Seeds: screening candidate maps by ground truth, choosing the development and held-out sets, and the guard that
// keeps held-out seeds for stage gates. Files: eval/seeds-screen.json (all screened rows) and eval/seeds.json (the sets).
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, serverDir } from '../paths.ts';
import { Rcon } from '../rcon.ts';
import { createServer, loadServer, startServer, stopServer } from '../server.ts';
import { withTimeout } from '../proc.ts';
import { mapFiles, type MapProfile } from './slots.ts';
import { onShutdown } from './shutdown.ts';

export const SCREEN_FILE = path.join(ROOT, 'eval/seeds-screen.json');
export const SEEDS_FILE = path.join(ROOT, 'eval/seeds.json');
const R = 160; // tiles around spawn that are generated and measured
export const ENEMY_R = 330; // the generated area is 11 chunks (352 tiles) around spawn
export const NEEDED = ['iron-ore', 'copper-ore', 'coal', 'stone'] as const;
/** A burner-city start needs all four within this distance of spawn. */
export const MAX_RESOURCE = 150;

export type ScreenRow = {
  seed: number; spawn: { x: number; y: number }; iron: number | null; copper: number | null; coal: number | null; stone: number | null;
  water: number | null; tree: number | null; cliffs: number; score: number; valid: boolean;
  /** Measured on the default map (older rows lack these). enemy: distance to the nearest enemy spawner (null: none within ENEMY_R). */
  enemy?: number | null; waterShare?: number; /** Spawn-relative position of the nearest tile of each resource. */ at?: Record<'iron' | 'copper' | 'coal' | 'stone', { x: number; y: number } | null>;
  patches?: Record<'iron' | 'copper' | 'coal' | 'stone', { tiles: number; amount: number } | null>;
};
export type SeedClass = 'easy' | 'typical' | 'hard';
export type Chosen = { seed: number; class: SeedClass; score: number; traits?: Trait[]; /** why this seed is in the set */ why?: string };
export type SeedSets = { version: number; screenedFrom: number; screenedCount: number; at: string; dev: Chosen[]; heldout: Chosen[]; missingTraits?: Trait[] };

/** The score of a start: the sum of the distances to what it needs (a missing thing counts as the measured radius). Low is easy. */
export function scoreOf(r: Pick<ScreenRow, 'iron' | 'copper' | 'coal' | 'stone' | 'water' | 'tree'>): number {
  return Math.round([r.iron, r.copper, r.coal, r.stone, r.water, r.tree].reduce<number>((t, d) => t + (d ?? R), 0));
}

export const isValid = (r: Pick<ScreenRow, 'iron' | 'copper' | 'coal' | 'stone'>): boolean =>
  [r.iron, r.copper, r.coal, r.stone].every((d) => d !== null && d <= MAX_RESOURCE);

/** Properties that make a start special; each set must hold at least one start with each. */
export const TRAITS = ['no-trees', 'far-coal', 'enemy-near', 'water-near', 'water-far'] as const;
export type Trait = (typeof TRAITS)[number];
export const TRAIT_TEXT: Record<Trait, string> = {
  'no-trees': 'no tree within 40 tiles', 'far-coal': 'coal farther than 80 tiles', 'enemy-near': 'enemy base within 150 tiles',
  'water-near': 'water within 30 tiles', 'water-far': 'water farther than 150 tiles',
};

export function traitsOf(r: Pick<ScreenRow, 'coal' | 'water' | 'tree'> & { enemy?: number | null }): Trait[] {
  const t: Trait[] = [];
  if (r.tree === null || r.tree > 40) t.push('no-trees');
  if (r.coal !== null && r.coal > 80) t.push('far-coal');
  if (r.enemy != null && r.enemy <= 150) t.push('enemy-near');
  if (r.water !== null && r.water <= 30) t.push('water-near');
  if (r.water === null || r.water > 150) t.push('water-far');
  return t;
}

/** Easy, typical or hard by score: the lowest third of the valid rows is easy, the highest third hard. */
export function classesOf(rows: ScreenRow[]): Map<number, SeedClass> {
  const ok = rows.filter((r) => r.valid).sort((a, b) => a.score - b.score || a.seed - b.seed);
  return new Map(ok.map((r, i) => [r.seed, i < ok.length / 3 ? 'easy' : i >= (ok.length * 2) / 3 ? 'hard' : 'typical'] as const));
}

/** Splits the valid rows into a dev and a held-out set of `size` (8): each holds easy, typical and hard starts (quota 2, 4, 2)
 *  and at least one start with each trait. `keep` seeds are placed first (continuity with earlier numbers); then each
 *  trait is filled, rarest first, alternating between the sets, then each class, then the quota. Deterministic. */
export function chooseSets(rows: ScreenRow[], keep: { dev: number[]; heldout: number[] } = { dev: [], heldout: [] }, size = 8): { dev: Chosen[]; heldout: Chosen[]; missing: Trait[] } {
  const ok = rows.filter((r) => r.valid).sort((a, b) => a.score - b.score || a.seed - b.seed);
  if (ok.length < 2 * size) throw new Error(`only ${ok.length} of ${rows.length} screened seeds are valid; need ${2 * size} (screen more with --count)`);
  const cls = classesOf(rows);
  const traits = new Map(ok.map((r) => [r.seed, traitsOf(r)] as const));
  const sets: Record<'dev' | 'heldout', Chosen[]> = { dev: [], heldout: [] };
  const used = new Set<number>();
  const place = (set: 'dev' | 'heldout', r: ScreenRow, why: string) => {
    used.add(r.seed);
    sets[set].push({ seed: r.seed, class: cls.get(r.seed)!, score: r.score, traits: traits.get(r.seed)!, why: `${cls.get(r.seed)}${traits.get(r.seed)!.length ? ', ' + traits.get(r.seed)!.map((x) => TRAIT_TEXT[x]).join(', ') : ''}; ${why}` });
  };
  for (const set of ['dev', 'heldout'] as const) for (const s of keep[set]) {
    const r = ok.find((x) => x.seed === s);
    if (r && !used.has(s)) place(set, r, 'kept from the earlier set');
  }
  const free = () => ok.filter((r) => !used.has(r.seed));
  const count = (set: 'dev' | 'heldout', c: SeedClass) => sets[set].filter((x) => x.class === c).length;
  const rarest = [...TRAITS].sort((a, b) => ok.filter((r) => traits.get(r.seed)!.includes(a)).length - ok.filter((r) => traits.get(r.seed)!.includes(b)).length);
  const missing: Trait[] = []; // traits no screened seed has (the game's starting lake keeps water near spawn, for one)
  for (const trait of rarest) for (const set of ['dev', 'heldout'] as const) {
    if (!ok.some((r) => traits.get(r.seed)!.includes(trait))) { if (!missing.includes(trait)) missing.push(trait); continue; }
    if (sets[set].some((c) => c.traits?.includes(trait))) continue;
    const cand = free().filter((r) => traits.get(r.seed)!.includes(trait))
      .sort((a, b) => count(set, cls.get(a.seed)!) - count(set, cls.get(b.seed)!) || traits.get(a.seed)!.length - traits.get(b.seed)!.length || a.seed - b.seed)[0];
    if (!cand) throw new Error(`no unused screened seed with "${TRAIT_TEXT[trait]}" for the ${set} set: screen more with --count`);
    place(set, cand, `the ${set} set's start with "${TRAIT_TEXT[trait]}"`);
  }
  const quota: Record<SeedClass, number> = { easy: size / 4, typical: size / 2, hard: size / 4 };
  const take = (set: 'dev' | 'heldout', c: SeedClass, why: string): boolean => {
    const cand = free().filter((r) => cls.get(r.seed) === c).sort((a, b) => traits.get(a.seed)!.length - traits.get(b.seed)!.length || a.seed - b.seed)[0];
    if (!cand) return false;
    place(set, cand, why);
    return true;
  };
  for (const c of ['easy', 'typical', 'hard'] as const) for (const set of ['dev', 'heldout'] as const) {
    if (!count(set, c) && !take(set, c, `the ${set} set's only ${c} start`)) throw new Error(`no unused ${c} seed for the ${set} set: screen more with --count`);
  }
  while (sets.dev.length < size || sets.heldout.length < size) for (const set of ['dev', 'heldout'] as const) {
    if (sets[set].length >= size) continue;
    const need = (['typical', 'easy', 'hard'] as const).map((c) => [c, quota[c] - count(set, c)] as const).sort((a, b) => b[1] - a[1])[0][0];
    if (!take(set, need, `fills the ${need} quota`) && !take(set, 'typical', 'fills the set') && !take(set, 'easy', 'fills the set') && !take(set, 'hard', 'fills the set')) throw new Error('not enough seeds to fill the sets');
  }
  const byScore = (a: Chosen, b: Chosen) => a.score - b.score || a.seed - b.seed;
  return { dev: sets.dev.sort(byScore), heldout: sets.heldout.sort(byScore), missing };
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
  local best, bd
  for _, e in ipairs(s.find_entities_filtered{position = sp, radius = ${R}, name = name}) do
    local d = dist(e.position)
    if not bd or d < bd then best, bd = e, d end
  end
  if not best then return nil end
  local tiles, amount = 0, 0
  for _, e in ipairs(s.find_entities_filtered{position = best.position, radius = 25, name = name}) do tiles = tiles + 1 amount = amount + e.amount end
  return {d = bd, tiles = tiles, amount = amount, x = best.position.x - sp.x, y = best.position.y - sp.y}
end
local water
local names = {'water', 'deepwater', 'water-shallow', 'water-mud', 'water-green', 'deepwater-green'}
for cx = -22, 21 do for cy = -22, 21 do
  local x, y = math.floor(sp.x / 8) * 8 + cx * 8, math.floor(sp.y / 8) * 8 + cy * 8
  local d = dist{x = x + 4, y = y + 4}
  if d <= 176 and (not water or d < water) and s.count_tiles_filtered{area = {{x, y}, {x + 8, y + 8}}, name = names} > 0 then water = d end
end end
local tree
for _, e in ipairs(s.find_entities_filtered{position = sp, radius = 150, type = 'tree'}) do
  local d = dist(e.position)
  if not tree or d < tree then tree = d end
end
local enemy
for _, e in ipairs(s.find_entities_filtered{position = sp, radius = ${ENEMY_R}, type = 'unit-spawner'}) do
  local d = dist(e.position)
  if not enemy or d < enemy then enemy = d end
end
local wt = s.count_tiles_filtered{area = {{sp.x - 64, sp.y - 64}, {sp.x + 64, sp.y + 64}}, name = names}
rcon.print(helpers.table_to_json({spawn = sp, iron = nearest('iron-ore'), copper = nearest('copper-ore'), coal = nearest('coal'), stone = nearest('stone'),
  water = water, tree = tree, cliffs = s.count_entities_filtered{type = 'cliff', position = sp, radius = 60}, enemy = enemy, waterShare = wt / 16384}))`;

const round = (v: unknown): number | null => (typeof v === 'number' ? Math.round(v) : null);

/** Creates the map headless, generates the ground around spawn and measures it. The server is a throwaway named evscr. */
export async function screenSeed(seed: number, map: MapProfile = 'default'): Promise<ScreenRow> {
  const name = 'evscr';
  fs.rmSync(serverDir(name), { recursive: true, force: true });
  await createServer(name, { seed, ...mapFiles(map), autoPause: false });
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
      const res = (v: any) => (v && typeof v === 'object' ? v : null);
      const d = (v: any) => round(res(v)?.d);
      const row = { seed, spawn: { x: Math.round(j.spawn.x), y: Math.round(j.spawn.y) }, iron: d(j.iron), copper: d(j.copper), coal: d(j.coal), stone: d(j.stone),
        water: round(j.water), tree: round(j.tree), cliffs: Number(j.cliffs) || 0 };
      const names = { iron: j.iron, copper: j.copper, coal: j.coal, stone: j.stone };
      const each = <T>(f: (v: any) => T) => Object.fromEntries(Object.entries(names).map(([k, v]) => [k, res(v) ? f(res(v)) : null])) as Record<'iron' | 'copper' | 'coal' | 'stone', T | null>;
      return { ...row, score: scoreOf(row), valid: isValid(row), enemy: round(j.enemy), waterShare: Math.round((Number(j.waterShare) || 0) * 1000) / 1000,
        patches: each((v) => ({ tiles: Number(v.tiles), amount: Number(v.amount) })), at: each((v) => ({ x: Math.round(v.x), y: Math.round(v.y) })) };
    } finally { rcon.close(); }
  } finally {
    unregister();
    try { loadServer(name); await stopServer(name); } catch {}
    fs.rmSync(serverDir(name), { recursive: true, force: true });
  }
}

/** Seeds from, from + step, ... (count of them). Maps of neighbouring seeds can be near copies of each other, so the step is large by default. */
export async function screen(from: number, count: number, log: (s: string) => void, step = 104729, map: MapProfile = 'default'): Promise<ScreenRow[]> {
  const rows: ScreenRow[] = [];
  for (let i = 0; i < count; i++) {
    const seed = from + i * step;
    const t0 = Date.now();
    const r = await screenSeed(seed, map);
    rows.push(r);
    log(`seed ${seed}: iron ${r.iron} copper ${r.copper} coal ${r.coal} stone ${r.stone} water ${r.water} tree ${r.tree} cliffs ${r.cliffs} enemy ${r.enemy ?? '-'} water share ${r.waterShare} score ${r.score} ${r.valid ? 'ok' : 'INVALID'} (${((Date.now() - t0) / 1000).toFixed(0)} s)`);
    fs.writeFileSync(SCREEN_FILE, JSON.stringify({ from, count, step, game: '2.1.25', map, rows }, null, 2) + '\n'); // partial results survive an interruption
  }
  return rows;
}
