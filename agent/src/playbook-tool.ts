// The open_playbook tool: an agent reads a playbook it sees only by title in its system prompt. A thought, not an act: no hands, no gesture.
// Only names from the list can be opened, never a path. One instance remembers what it has returned: run.ts makes one per task.
import { listPlaybooks, type Playbook } from './playbooks.ts';
import type { Tool } from './tools.ts';

export type PlaybookSource = {
  /** The playbooks that can be opened. */
  books: () => Playbook[];
  /** Names of those already in the system prompt. */
  loaded: () => string[];
};
const DEFAULT: PlaybookSource = { books: () => listPlaybooks(undefined, () => {}), loaded: () => [] };

export function openPlaybookTool(src: PlaybookSource = DEFAULT): Tool {
  const opened = new Set<string>();
  return {
    name: 'open_playbook',
    description: 'Read a playbook listed by title in your instructions. Open it before the first act of such work.',
    input_schema: { type: 'object', properties: { name: { type: 'string', description: 'Playbook name, for example "gleba-base".' } }, required: ['name'], additionalProperties: false },
    effect: 'read',
    whole: true,
    async run(_hands, input) {
      const name = String(input.name).trim();
      if (src.loaded().includes(name)) return { ok: true, name, note: 'already in your instructions' };
      const books = src.books(), p = books.find((b) => b.name === name);
      if (!p) return { ok: false, reason: `no playbook ${JSON.stringify(name.slice(0, 60))}`, names: books.map((b) => b.name) };
      if (opened.has(name)) return { ok: true, name, note: 'already opened in this task: its text is above' };
      opened.add(name);
      return { ok: true, name, version: p.version, text: p.body };
    },
  };
}

/** The task message's line for a planet's base and ground playbooks that are not in the prompt. */
export function planetBookLine(surface: string, src: PlaybookSource): string | undefined {
  if (surface === 'nauvis') return undefined;
  const loaded = src.loaded(), books = src.books().map((b) => b.name);
  const names = [`${surface}-base`, `${surface}-ground`].filter((n) => books.includes(n) && !loaded.includes(n));
  if (!names.length) return undefined;
  return names.length === 1 ? `Playbook ${names[0]} is there: open_playbook first` : `Playbooks ${names.join(' and ')} are there: open_playbook them first`;
}
