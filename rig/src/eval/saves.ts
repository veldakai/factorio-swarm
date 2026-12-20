// Milestone saves made by script: the manifest (eval/saves/manifest.json), the staleness check, and the builder that
// makes one save per seed on a throwaway server. The zips live in runtime/eval/saves/NAME-SEED.zip.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { APP, ROOT, RUNTIME, readJson, serverDir } from '../paths.ts';
import { sleep, waitFor, withTimeout } from '../proc.ts';
import { Rcon } from '../rcon.ts';
import { createServer, startServer, stopServer } from '../server.ts';
import { readSeedSets, requireNotHeldOut } from './seeds.ts';
import { onShutdown } from './shutdown.ts';
import * as burnerStart from './saves/burner-start.ts';

export const MANIFEST = path.join(ROOT, 'eval/saves/manifest.json');
export const zipPath = (name: string, seed: number): string => path.join(RUNTIME, 'eval/saves', `${name}-${seed}.zip`);

type Builder = { parent: string; kit: Record<string, number>; build: (lua: (code: string) => Promise<any>) => Promise<string[]>; file: string };
const here = path.dirname(new URL(import.meta.url).pathname);
export const BUILDERS: Record<string, Builder> = {
  'burner-start': { ...burnerStart, file: path.join(here, 'saves/burner-start.ts') },
};

/** map: the profile the seeds were built on (slots.ts); a save made on the old peaceful map has none and is stale. */
export type Entry = { name: string; version: number; parent: string; game: string; map?: 'default'; mods: string; script: string; seeds: Record<string, string>; kit: Record<string, number> };
const sha = (b: Buffer | string): string => 'sha256:' + createHash('sha256').update(b).digest('hex').slice(0, 16);

export const readManifest = (file = MANIFEST): Entry[] => readJson<Entry[]>(file) ?? [];
export const gameVersion = (): string => (readJson<{ version: string }>(path.join(APP, 'Contents/data/base/info.json'))?.version ?? 'unknown');
export const scriptHash = (name: string): string => sha(fs.readFileSync(BUILDERS[name].file));

/** Why a save cannot be used for this seed, or undefined when it is fresh. The parent chain is checked too ("fresh" is made by server create and never stale). */
export function staleReason(name: string, seed: number, manifest = readManifest(), game = gameVersion()): string | undefined {
  const b = BUILDERS[name];
  if (!b) return `no builder for save "${name}" (known: ${Object.keys(BUILDERS).join(', ')})`;
  const e = manifest.find((m) => m.name === name);
  if (!e) return `save ${name} was never built`;
  if (e.game !== game) return `save ${name} was built on game ${e.game}, this is ${game}`;
  if (e.map !== 'default') return `save ${name} was built on the peaceful map, evaluation servers use the default map`;
  if (e.script !== scriptHash(name)) return `the builder of ${name} changed since the save was built`;
  if (e.parent !== 'fresh' && BUILDERS[e.parent]) { const p = staleReason(e.parent, seed, manifest, game); if (p) return `its parent is stale: ${p}`; }
  const want = e.seeds[String(seed)];
  if (!want) return `save ${name} was not built for seed ${seed}`;
  const zip = zipPath(name, seed);
  if (!fs.existsSync(zip)) return `the zip of ${name} for seed ${seed} is missing (runtime/eval/saves)`;
  if (sha(fs.readFileSync(zip)) !== want) return `the zip of ${name} for seed ${seed} does not match the manifest`;
  return undefined;
}

/** Refuses a stale save with the command that fixes it. */
export function requireFreshSave(name: string, seed: number): void {
  const why = staleReason(name, seed);
  if (why) throw new Error(`${why}: run swarm eval saves build ${name}`);
}

function modsOf(dir: string): string {
  const list = readJson<{ mods: { name: string; enabled: boolean }[] }>(path.join(dir, 'mods/mod-list.json'));
  return (list?.mods ?? []).filter((m) => m.enabled).map((m) => m.name).sort().join(',') || 'base';
}

/** Builds one save for one seed on a throwaway server and returns the zip path and the mods it was built with. */
async function buildOne(name: string, seed: number, log: (s: string) => void): Promise<{ zip: string; mods: string }> {
  const b = BUILDERS[name];
  const sname = 'evbuild';
  fs.rmSync(serverDir(sname), { recursive: true, force: true });
  await createServer(sname, { seed, autoPause: false }); // the default map
  const mods = modsOf(serverDir(sname));
  const unregister = onShutdown(async () => { await stopServer(sname).catch(() => {}); fs.rmSync(serverDir(sname), { recursive: true, force: true }); });
  try {
    const info = await startServer(sname, false);
    const rcon = await withTimeout(Rcon.connect('127.0.0.1', info.rconPort, info.rconPassword), 10_000, 'rcon connect');
    try {
      const lua = async (code: string) => {
        let out = '';
        for (let i = 0; i < 3; i++) { // the first reply of a fresh server may be a warning
          out = await withTimeout(rcon.lua(`rcon.print(helpers.table_to_json({(function() ${code.replace(/\n/g, ' ')} end)()}))`), 120_000, 'builder lua');
          try { return JSON.parse(out)[0] ?? null; } catch { await sleep(500); }
        }
        throw new Error('rcon: ' + out.slice(0, 200));
      };
      const failed = await b.build(lua);
      if (failed.length) throw new Error(`save ${name} seed ${seed}: truth checks failed: ${failed.join(', ')}`);
      const file = path.join(serverDir(sname), 'saves', `${name}.zip`);
      await lua(`game.server_save('${name}') return true`);
      await waitFor(`save file ${name}.zip`, () => fs.existsSync(file) && fs.statSync(file).size > 0, 60_000);
      await sleep(1000); // the write is finished when the size stops changing
      const zip = zipPath(name, seed);
      fs.mkdirSync(path.dirname(zip), { recursive: true });
      fs.copyFileSync(file, zip);
      log(`built ${name} for seed ${seed}: ${(fs.statSync(zip).size / 1e6).toFixed(1)} MB`);
      return { zip, mods };
    } finally { rcon.close(); }
  } finally {
    unregister();
    await stopServer(sname).catch(() => {});
    fs.rmSync(serverDir(sname), { recursive: true, force: true });
  }
}

/** Builds NAME for the dev seeds (or the given ones) and writes the manifest. A changed builder or game raises the version and drops the old seeds. */
export async function buildSave(name: string, seeds: number[] | undefined, log: (s: string) => void, viaGate = false): Promise<Entry> {
  if (!BUILDERS[name]) throw new Error(`unknown save "${name}" (known: ${Object.keys(BUILDERS).join(', ')})`);
  const list = seeds ?? readSeedSets()?.dev.map((c) => c.seed);
  for (const s of seeds ?? []) requireNotHeldOut(s, viaGate);
  if (!list?.length) throw new Error('no dev seeds chosen: swarm eval seeds screen, then choose');
  const manifest = readManifest();
  const old = manifest.find((m) => m.name === name);
  const script = scriptHash(name), game = gameVersion();
  const same = old && old.script === script && old.game === game && old.map === 'default';
  const entry: Entry = { name, version: same && old.map === 'default' ? old.version : (old?.version ?? 0) + 1, parent: BUILDERS[name].parent, game, map: 'default', mods: old?.mods ?? '', script, seeds: same ? { ...old.seeds } : {}, kit: BUILDERS[name].kit };
  for (const seed of list) {
    const r = await buildOne(name, seed, log);
    entry.mods = r.mods;
    entry.seeds[String(seed)] = sha(fs.readFileSync(r.zip));
  }
  fs.mkdirSync(path.dirname(MANIFEST), { recursive: true });
  fs.writeFileSync(MANIFEST, JSON.stringify([...manifest.filter((m) => m.name !== name), entry].sort((a, b) => a.name.localeCompare(b.name)), null, 2) + '\n');
  return entry;
}
