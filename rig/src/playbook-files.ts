// Where a playbook's file is: NAME.md in playbooks/ or in any folder below it. The one place that knows the layout;
// names are unique across all folders. A README.md is for people and is not a playbook.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const PLAYBOOKS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'playbooks');

/** Name to file for every playbook below `dir`, sorted by name. Throws when a name exists twice. */
export function playbookFiles(dir: string = PLAYBOOKS_DIR): Map<string, string> {
  if (!fs.existsSync(dir)) return new Map();
  const found = new Map<string, string>();
  for (const rel of (fs.readdirSync(dir, { recursive: true }) as string[]).filter((f) => f.endsWith('.md') && path.basename(f) !== 'README.md').sort()) {
    const name = path.basename(rel, '.md'), file = path.join(dir, rel), other = found.get(name);
    if (other) throw new Error(`playbook "${name}": two files, ${other} and ${file}`);
    found.set(name, file);
  }
  return new Map([...found].sort(([a], [b]) => (a < b ? -1 : 1)));
}

/** The file of playbook `name`. When there is none: dir/NAME.md, so the caller's read or check names a missing file. */
export function playbookPath(name: string, dir: string = PLAYBOOKS_DIR): string {
  return playbookFiles(dir).get(name) ?? path.join(dir, `${name}.md`);
}
