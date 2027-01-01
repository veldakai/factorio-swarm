// How large a model call's context is, how much of the model's window that is, and what it consists of.
// The model reports only the total, so the parts are an estimate: characters per part, scaled to the measured total.
import type { Message } from './model.ts';

/** Context window in tokens per model (the official model pages). A model not listed gives no share, never a guessed one. */
export const CONTEXT_WINDOWS: Record<string, number> = {
  'claude-haiku-5-5': 1_000_000,
  'claude-sonnet-5-6': 1_000_000,
};

/** A dated id (claude-haiku-5-5-20260101) is the same model. */
export const windowOf = (model: string): number | undefined => CONTEXT_WINDOWS[model.replace(/-\d{8}$/, '')];

export type Part = 'system' | 'playbooks' | 'tools' | 'task' | 'history';
export type Chars = Record<Part, number>;
/** The parts as the dashboard names them. */
export const PART_NAMES: Record<Part, string> = { system: 'System text', playbooks: 'Playbooks', tools: 'Tool descriptions', task: 'Task message', history: 'History of this task' };
export const PARTS = Object.keys(PART_NAMES) as Part[];
/** The chat span attribute that carries one part's characters. */
export const partAttr = (p: Part): string => `swarm.context.chars.${p}`;

/** The measured total split by the share of characters. Empty when there is nothing to split by. */
export function splitTokens(chars: Chars, total: number): Partial<Chars> {
  const sum = PARTS.reduce((s, p) => s + chars[p], 0);
  if (!(sum > 0) || !(total > 0)) return {};
  return Object.fromEntries(PARTS.map((p) => [p, Math.round((total * chars[p]) / sum)]));
}

/** The characters of one message as the model reads it. Not counted: ids, and the encrypted signature of a thinking block. */
export function messageChars(m: Message): number {
  if (typeof m.content === 'string') return m.content.length;
  let n = 0;
  for (const b of m.content) {
    for (const v of [b.text, b.thinking, b.content, b.name]) if (typeof v === 'string') n += v.length;
    if (b.input) n += JSON.stringify(b.input).length;
  }
  return n;
}

/**
 * The parts of one task's calls. The fixed parts are measured once; each message is counted once, when a call first carries it
 * (the loop only ever appends to the history).
 */
export function contextMeter(o: { system: string; playbookChars?: number; /** Characters of playbooks inside the first message. */ messageBookChars?: number; tools: unknown }): (messages: Message[]) => Record<string, number> {
  const playbooks = Math.min(o.playbookChars ?? 0, o.system.length);
  const fixed = { system: o.system.length - playbooks, playbooks, tools: JSON.stringify(o.tools).length };
  let task: number | undefined, history = 0, counted = 1;
  return (messages) => {
    task ??= messages[0] ? messageChars(messages[0]) : 0;
    for (; counted < messages.length; counted++) history += messageChars(messages[counted]);
    const inTask = Math.min(o.messageBookChars ?? 0, task);
    const chars: Chars = { ...fixed, playbooks: fixed.playbooks + inTask, task: task - inTask, history };
    return Object.fromEntries(PARTS.map((p) => [partAttr(p), chars[p]]));
  };
}
