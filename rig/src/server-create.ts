// `swarm server create`: the arguments, and a lab server started from a copy of a save (--save FILE or --from-play NAME).
import fs from 'node:fs';
import path from 'node:path';
import { serverDir, requireName } from './paths.ts';
import { flag, type Args } from './proc.ts';
import { newestSave } from './real-save.ts';
import { createServer, type ServerInfo } from './server.ts';

/** The save the arguments name (--save, or the newest one of --from-play's server); undefined for a new map. */
export function saveSource(a: Args): string | undefined {
  const file = flag(a, 'save'), from = flag(a, 'from-play');
  if (file === undefined && from === undefined) return undefined;
  if (file !== undefined && from !== undefined) throw new Error('give --save or --from-play, not both');
  const mapOnly = ['seed', 'map-gen-settings', 'map-settings'].filter((f) => a.flags[f] !== undefined);
  if (mapOnly.length) throw new Error(`--${mapOnly.join(', --')} shapes a new map: a save already has one`);
  if (from !== undefined) return newestSave(path.join(serverDir(requireName('server', from)), 'saves'));
  const save = path.resolve(file!);
  if (!fs.statSync(save, { throwIfNoEntry: false })?.isFile()) throw new Error(`no save file ${save}`);
  return save;
}

export async function serverCreate(name: string, a: Args): Promise<{ info: ServerInfo; save?: string }> {
  const save = saveSource(a);
  const seed = flag(a, 'seed'), port = flag(a, 'port');
  const info = await createServer(name, {
    save, seed: seed === undefined ? undefined : Number(seed), port: port === undefined ? undefined : Number(port),
    mapGenSettings: flag(a, 'map-gen-settings'), mapSettings: flag(a, 'map-settings'), autoPause: a.flags['no-auto-pause'] === true ? false : undefined,
  });
  return { info, save };
}
