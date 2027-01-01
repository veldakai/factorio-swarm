// Playbooks: written know-how a model loads when relevant, one Markdown file each in playbooks/ or a folder below it.
// Pure file reading. The version and content hash are recorded on every run's task span.
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { PLAYBOOKS_DIR, playbookFiles, playbookPath } from '../../rig/src/playbook-files.ts';

export { PLAYBOOKS_DIR, playbookPath };

export type Playbook = { name: string; version: number; description: string; applies: string[]; body: string; hash: string };

const NAME = /^[a-z0-9][a-z0-9-]*$/;

/** name@version#hash, as recorded in the trace. */
export const playbookId = (p: Playbook): string => `${p.name}@${p.version}#${p.hash}`;

/** Reads NAME.md. Throws a one-line error for a missing file, a name that exists twice or bad front matter. */
export function loadPlaybook(name: string, dir: string = PLAYBOOKS_DIR): Playbook {
  if (!NAME.test(name)) throw new Error(`playbook "${name}": name must be lowercase letters, digits and dashes`);
  const file = playbookPath(name, dir);
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    throw new Error(`playbook "${name}": no such file ${file}`);
  }
  const bad = (why: string) => new Error(`playbook "${name}": ${why}`);
  const m = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)([\s\S]*)$/.exec(text);
  if (!m) {
    if (/^---[ \t]*\r?\n/.test(text)) throw bad('front matter is not closed (no closing --- line)');
    throw bad('front matter missing (the file must start with a --- block)');
  }
  const fm: Record<string, string> = {};
  for (const line of m[1].split(/\r?\n/)) {
    if (!line.trim()) continue;
    const i = line.indexOf(':');
    if (i < 1) throw bad(`front matter line is not "key: value": ${line.slice(0, 60)}`);
    const key = line.slice(0, i).trim();
    let value = line.slice(i + 1).trim();
    if (value.startsWith('"')) {
      try {
        value = JSON.parse(value) as string; // double quotes keep the front matter valid YAML
      } catch {
        throw bad(`front matter value of ${key.slice(0, 40)} starts with a double quote but is not a quoted string`);
      }
    }
    fm[key] = value;
  }
  for (const k of ['name', 'version', 'description']) if (!fm[k]) throw bad(`front matter has no ${k}`);
  if (fm.name !== name) throw bad(`front matter name "${fm.name}" does not match the file name`);
  if (!/^[1-9]\d*$/.test(fm.version)) throw bad(`version must be a whole number, 1 or more, not "${fm.version}"`);
  const applies = (fm.applies ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  const hash = createHash('sha256').update(text).digest('hex').slice(0, 8);
  return { name, version: Number(fm.version), description: fm.description, applies, body: m[2].trim(), hash };
}

/**
 * All playbooks in the directory, sorted by name. A file that fails to load throws, unless `warn` is given: then it is
 * skipped and warn gets its one-line error (a broken file must not break a run). A name that exists twice always throws.
 */
export function listPlaybooks(dir: string = PLAYBOOKS_DIR, warn?: (line: string) => void): Playbook[] {
  const out: Playbook[] = [];
  for (const n of playbookFiles(dir).keys()) {
    try {
      out.push(loadPlaybook(n, dir));
    } catch (e) {
      if (!warn) throw e;
      warn((e as Error).message);
    }
  }
  return out;
}

/**
 * The operator prompt, then the catalogue of available playbooks that are not already loaded (left out when none
 * remain), then the loaded ones sorted by name.
 * The same set always gives the same bytes, so the prompt-cache prefix holds between runs.
 * Role playbooks are left out (roleText).
 */
export function composeSystem(base: string, loaded: Playbook[], available: Playbook[]): string {
  const parts = [base];
  const unloaded = available.filter((p) => !ROLE_PLAYBOOKS.includes(p.name) && !loaded.some((l) => l.name === p.name));
  if (unloaded.length) {
    const lines = [...unloaded].sort((a, b) => (a.name < b.name ? -1 : 1)).map((p) => `- ${p.name}: ${p.description}`);
    parts.push(`Playbooks available to the operator (open_playbook opens one; open it before the first act of such work):\n${lines.join('\n')}`);
  }
  for (const p of byName(loaded.filter((p) => !ROLE_PLAYBOOKS.includes(p.name)))) parts.push(block(p));
  return parts.join('\n\n');
}

/**
 * Playbooks of one agent's role. The system prompt is cached as one block, so a role's text there would leave its holder nothing shared
 * with the team: it goes to the head of the first user message (roleText) and the system prompt stays the same bytes for all.
 */
export const ROLE_PLAYBOOKS = ['combat'];
export const roleText = (loaded: Playbook[]): string => byName(loaded.filter((p) => ROLE_PLAYBOOKS.includes(p.name))).map(block).join('\n\n');
const byName = (books: Playbook[]) => [...books].sort((a, b) => (a.name < b.name ? -1 : 1));
const block = (p: Playbook) => `# Playbook: ${p.name} (version ${p.version})\n\n${p.body}`;
