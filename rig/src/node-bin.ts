// The Node binary to start children with. A package manager update can remove the binary a long-running process was started
// from while it runs, so this is asked again at each start instead of trusting process.execPath.
import fs from 'node:fs';
import path from 'node:path';

const FALLBACKS = ['/opt/homebrew/bin/node', '/usr/local/bin/node'];
const said = new Set<string>();

export type NodeBinDeps = { execPath?: string; exists?: (p: string) => boolean; path?: string; say?: (line: string) => void };

/** process.execPath while that file is there; else the first node of PATH or the usual places; else process.execPath, so that the error names it. */
export function nodeBin({ execPath = process.execPath, exists = fs.existsSync, path: dirs = process.env.PATH ?? '', say = console.log }: NodeBinDeps = {}): string {
  if (exists(execPath)) return execPath;
  const onPath = dirs.split(path.delimiter).filter((d) => path.isAbsolute(d)).map((d) => path.join(d, 'node'));
  const found = [...onPath, ...FALLBACKS].find((p) => exists(p));
  if (!found) return execPath;
  if (!said.has(found)) { said.add(found); say(`Node at ${execPath} is gone (package update?): starting children with ${found}`); }
  return found;
}
