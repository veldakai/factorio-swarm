// The stream's "why" strip, pure part: what goes into an agent's digest, what a viewer may read, when the model is asked,
// and what is shown when the model cannot say. No files, no network: obs/why-sources.ts reads, obs/why-model.ts asks.
import { orderPhrase } from './tile-jobs.ts';
import { activityOf } from './tile.ts';

/** A line older than this is never shown as if it were now. */
export const STALE_MS = 4 * 60_000;
/** A change of plan stays on screen this long. */
export const CHANGED_MS = 5 * 60_000;
/** The least between two questions about one agent: 60 s keeps it inside 60 an hour, so the hour never runs out. */
export const MIN_GAP_MS = 60_000;
export const PER_HOUR = 60;
export const MAX = { doing: 60, why: 110, changed: 90 } as const;

// ---- privacy -----------------------------------------------------------------------------------------------------

/** Two capitalised words in a row that are both none of these are taken for a name (a person, or a ship named after one). */
const PLAIN = new Set('now thank you nauvis vulcanus gleba fulgora aquilo space age the a an then also if when tell say look build keep take make do not no all first stage order line military science'.split(' '));
const NAME_PAIR = /\b([A-Z][a-z]{2,}) ([A-Z][a-z]{2,})\b/g;
const isName = (a: string, b: string) => !PLAIN.has(a.toLowerCase()) && !PLAIN.has(b.toLowerCase());

/** Game text made fit to leave the machine: no email address, no file path, no name of a person, no coordinates, no ids. */
export function scrub(text: string, banned: string[] = []): string {
  let s = text.replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, ' ').replace(/(?:\/Users|\/home)\/\S+/g, ' ');
  for (const b of banned) if (b.length > 2) s = s.replace(new RegExp(b.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), ' ');
  return s
    .replace(NAME_PAIR, (m, a: string, b: string) => (isName(a, b) ? 'the ship' : m))
    .replace(/\[gps=[^\]]*\]/g, '').replace(/\[[a-z-]+=([\w-]+)\]/g, '$1')
    .replace(/(?:\b(?:at|near|x|y)\s*)?-?\d+(?:\.\d+)?\s*[,/]\s*-?\d+(?:\.\d+)?/g, '')
    .replace(/\b[xy]\s*-?\d+(?:\.\d+)?(?:\s*(?:to|\.\.)\s*-?\d+(?:\.\d+)?)?/g, '')
    .replace(/\(\s*(?:order\s+)?[ptrc]\d+\s*\)|\b(?:order\s+)?[ptrc]\d{2,}\b/gi, '')
    .replace(/\s+([,.;:])/g, '$1').replace(/\s+/g, ' ').trim();
}

const INTERNAL = /[a-z]_[a-z]|\b(?:dry.?run|json|tool|playbook|reflex|digest|[ptrc]\d{2,}|gps)\b|-?\d+\.\d|\d+\s*,\s*-?\d+|[{}<>[\]]|@/i;
/** A line of the model as a viewer may read it, or undefined: nothing internal, no name, no place in numbers; cut at a word. */
export function clean(v: unknown, max: number, banned: string[] = []): string | undefined {
  if (typeof v !== 'string') return undefined;
  const s = v.replace(/\s+/g, ' ').replace(/^["'\s–—•*-]+|["'\s]+$/g, '');
  if (!s || INTERNAL.test(s) || banned.some((b) => b.length > 2 && s.toLowerCase().includes(b.toLowerCase()))) return undefined;
  if ([...s.matchAll(NAME_PAIR)].some((m) => isName(m[1], m[2]))) return undefined;
  if (s.length <= max) return s;
  const head = s.slice(0, max), at = head.lastIndexOf(' ');
  return head.slice(0, at > max / 2 ? at : max - 1).replace(/[,;:.\s]+$/, '') + '…';
}

// ---- digest ------------------------------------------------------------------------------------------------------

export type Action = { t: number; tool: string; args: Record<string, unknown>; ok: boolean; why?: string };
export type Note = { t: number; kind: 'said' | 'heard' | 'attack' | 'death' | 'report' | 'failed' | 'asked' | 'trip'; text: string };
export type AgentFacts = {
  agent: string; place: string;
  order?: { id: string; t: number; text: string };
  actions: Action[]; notes: Note[];
  /** The newest sign of life in its trace or on the board. */
  lastAt: number;
  fighting: boolean; alive: boolean;
  /** Holds the team's combat role. */ combat?: boolean;
};
export type Shown = { doing: string; why: string; at: number; by: 'model' | 'code' };

const PASSIVE = /^(?:look|glance|read|open|close|wait|nope|board_list|finish_task)/;
/** The last twelve actions that say something: not looking and waiting, unless they failed or came with a reason. */
export const meaningful = (actions: Action[]): Action[] => actions.filter((a) => !PASSIVE.test(a.tool) || !a.ok || a.args.reason).slice(-12);

const ARGS = ['name', 'item', 'recipe', 'resource', 'count', 'role', 'reason', 'text', 'status', 'technology', 'names', 'purpose', 'items'];
function actionLine(a: Action, now: number, banned: string[]): string {
  const args = ARGS.flatMap((k) => (a.args[k] !== undefined && a.args[k] !== '' ? [`${k}=${scrub(typeof a.args[k] === 'string' ? (a.args[k] as string) : JSON.stringify(a.args[k]), banned).slice(0, 160)}`] : []));
  return `${ago(a.t, now)}: ${a.tool.replace(/_/g, ' ')} ${args.join('; ')}${a.ok ? '' : ` -> FAILED: ${scrub(a.why ?? '', banned).slice(0, 160)}`}`.trim();
}
const ago = (t: number, now: number) => { const s = Math.max(0, Math.round((now - t) / 1000)); return s < 90 ? `${s} s ago` : `${Math.round(s / 60)} min ago`; };

/** The question's user part: all the model may use. */
export function digestText(f: AgentFacts, shown: Shown | undefined, now: number, banned: string[] = []): string {
  const notes = f.notes.filter((n) => now - n.t < 12 * 60_000).slice(-10);
  return [
    `AGENT ${f.agent}, now on ${f.place}${f.fighting ? ', fighting right now' : ''}${f.alive ? '' : ', dead right now'}`,
    f.order ? `ORDER from the team lead, given ${ago(f.order.t, now)} (a list of steps; the agent may be at any of them):\n${scrub(f.order.text, banned).slice(0, 900)}` : 'ORDER: none open',
    'LAST ACTIONS, oldest first:', ...meaningful(f.actions).map((a) => actionLine(a, now, banned)),
    'WHAT HAPPENED AND WAS SAID, oldest first:', ...notes.map((n) => `${ago(n.t, now)} ${n.kind}: ${scrub(n.text, banned).slice(0, 220)}`),
    shown ? `SHOWN TO VIEWERS NOW: doing "${shown.doing}", why "${shown.why}"` : 'SHOWN TO VIEWERS NOW: nothing yet',
  ].join('\n');
}

/** What must differ before the model is asked again: the order, what is being done to what, failures, what happened. Not the ages. */
export function signature(f: AgentFacts): string {
  const acts = [...new Set(meaningful(f.actions).map((a) => `${a.tool}:${String(a.args.name ?? a.args.item ?? a.args.recipe ?? '')}:${String(a.args.reason ?? '')}:${a.ok}`))].sort();
  return JSON.stringify([f.order?.id, f.place, f.fighting, f.alive, acts, f.notes.slice(-6).map((n) => n.text)]);
}

/** Something that can be the cause of a change of plan since then: a new order, an attack, a death, a failure, a report. */
export const causeSince = (f: AgentFacts, since: number): boolean =>
  (f.order?.t ?? 0) > since || f.notes.some((n) => n.t > since && n.kind !== 'said' && n.kind !== 'trip') || f.actions.some((a) => a.t > since && !a.ok);

// ---- when to ask, and what to show --------------------------------------------------------------------------------

export type AskState = { calls: number[]; sig?: string };
/** Ask when the digest changed (or the line grows old), at most once in MIN_GAP_MS and 60 times an hour. */
export function due(s: AskState, sig: string, lineAt: number | undefined, now: number): boolean {
  const calls = s.calls.filter((t) => now - t < 3_600_000);
  if (calls.length >= PER_HOUR || (calls.length && now - calls[calls.length - 1] < MIN_GAP_MS)) return false;
  return sig !== s.sig || lineAt === undefined || now - lineAt >= STALE_MS - MIN_GAP_MS;
}

/** The line made by code, from the order and the last reason. */
export function fallback(f: AgentFacts, now: number, banned: string[] = []): Shown | undefined {
  const acts = f.actions.filter((a) => now - a.t < STALE_MS);
  const act = [...acts].reverse().map((a) => activityOf(a.tool, a.args, { goal: '', others: [] })).find((x) => x);
  const phrase = f.order ? orderPhrase(f.order.text) : undefined;
  const reason = [...acts].reverse().map((a) => a.args.reason).find((r): r is string => typeof r === 'string' && !!r.trim());
  const doing = f.fighting ? 'Fighting off biters' : clean(phrase ?? (act && act.charAt(0).toUpperCase() + act.slice(1)), MAX.doing, banned);
  if (!doing) return undefined;
  const why = reason ? clean(scrub(reason, banned).replace(/^./, (c) => c.toUpperCase()), MAX.why, banned) : undefined;
  return { doing, why: why ?? '', at: now, by: 'code' };
}

export type Answer = { doing: string; why: string; changed: string };
/** The model's JSON as shown lines, or undefined when it is not usable. */
export function parseAnswer(text: string, banned: string[] = []): Answer | undefined {
  let j: Record<string, unknown>;
  try { j = JSON.parse(text) as Record<string, unknown>; } catch { return undefined; }
  const doing = clean(j?.doing, MAX.doing, banned);
  if (!doing) return undefined;
  return { doing, why: clean(j.why, MAX.why, banned) ?? '', changed: clean(j.changed, MAX.changed, banned) ?? '' };
}

export type Card = { agent: string; place: string; role: string; doing: string; why: string; changed: string; at: number; by: 'model' | 'code' | 'none' };
export type Held = { line?: Shown; changed?: { text: string; at: number } };
export const QUIET = 'No news for a while';

/** What the strip says about one agent now. */
export function card(f: AgentFacts, h: Held, now: number, banned: string[] = []): Card {
  const base = { agent: f.agent, place: f.place, role: f.combat ? 'fighter' : roleOfOrder(f.order?.text, f.place) };
  if (now - f.lastAt >= STALE_MS) return { ...base, doing: QUIET, why: '', changed: '', at: f.lastAt, by: 'none' };
  // A model line holds as long as it was made or confirmed within the last four minutes.
  const line = h.line && now - h.line.at < STALE_MS ? h.line : fallback(f, now, banned);
  const changed = h.changed && now - h.changed.at < CHANGED_MS ? h.changed.text : '';
  if (!line) return { ...base, doing: QUIET, why: '', changed, at: f.lastAt, by: 'none' };
  return { ...base, doing: line.doing, why: line.why, changed, at: line.at, by: line.by };
}

const ROLES: [RegExp, string][] = [[/\bfighter\b/i, 'fighter'], [/\brobots?\b/i, 'robot builder'], [/\b(?:platform|ship|rocket|silo)\b/i, 'rockets and space'], [/\b(?:oil|plastic|acid|refiner)/i, 'oil and chemistry'],
  [/\b(?:turret|magazine|wall|nest)/i, 'defence'], [/\b(?:science|labs?|research)\b/i, 'science'], [/\b(?:iron|copper|steel|furnace|foundr)/i, 'metals'], [/\b(?:power|steam|boiler|solar)\b/i, 'power']];
/** Two words on what the order is mostly about: the subject it names first. */
export function roleOfOrder(text: string | undefined, place: string): string {
  if (text && /\bfighter\b/i.test(text)) return 'fighter';
  if (place === 'Vulcanus') return 'outpost builder';
  const first = ROLES.map(([re, role]) => ({ at: text?.search(re) ?? -1, role })).filter((r) => r.at >= 0).sort((a, b) => a.at - b.at)[0];
  return first?.role ?? 'builder';
}
