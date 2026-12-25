// What the Board scene shows: the team at a glance (each agent, the last events, research with what it lacks, the ship), made from
// files the session writes anyway. Read only and without a model: the words on what an agent does are those of the why strip, read
// from runtime/stream/now.json while they are fresh, else made by code. Every text passes the privacy filter of why.ts.
import fs from 'node:fs';
import path from 'node:path';
import { RUNTIME } from '../rig/src/paths.ts';
import { orderPhrase } from './tile-jobs.ts';
import { banned, gather, session, tail } from './why-sources.ts';
import { card, clean, scrub, STALE_MS, type AgentFacts, type Shown } from './why.ts';

export const EVENTS = 5;
const EVENT_MS = 60 * 60_000, SHIP_MS = 2 * 60 * 60_000, LACK_MS = 60 * 60_000;
const MAX = { order: 170, event: 130, ship: 230 } as const;

export type BoardAgent = { agent: string; place: string; role: string; doing: string; why: string; order: string; state: '' | 'fighting' | 'dead' | 'quiet' };
export type BoardEvent = { t: number; agent: string; text: string };
export type BoardResearch = { name: string; needs: string[]; lacks: string[]; next: string[] };
export type BoardView = { at: number; /** a play session runs */ session: boolean; agents: BoardAgent[]; events: BoardEvent[]; research?: BoardResearch; ship?: BoardEvent };

type Rec = Record<string, any>;
const json = (file: string): Rec | undefined => { try { return JSON.parse(fs.readFileSync(file, 'utf8')) as Rec; } catch { return undefined; } };

/** Makes game text fit for viewers, or gives undefined: no person, no ship name, no place in numbers, no id, item names in words. */
export type Say = (text: unknown, max: number) => string | undefined;
export function sayer(names: string[], ships: string[]): Say {
  return (text, max) => {
    let s = String(text ?? '');
    for (const n of ships) if (n) s = s.split(n).join('the ship');
    s = scrub(s, names).replace(/\b(\w+) \1\b/g, '$1').replace(/\b([a-z]+)-(?=[a-z])/g, '$1 ').replace(/^[\s,;:.]+/, '');
    return clean(s.replace(/^./, (c) => c.toUpperCase()), max, names);
  };
}
const without = (text: unknown, agent: string): string => String(text ?? '').replace(new RegExp('^' + agent + '\\s*[:,]\\s*', 'i'), '');

/** Notes the team's routines write many times an hour and that tell a viewer nothing. */
const ROUTINE = /^(?:Took \d+ ghosts?|Lost to the nest|Product fall)/;
function eventText(e: Rec, say: Say): string | undefined {
  const said = (head: string, text: unknown) => { const t = say(without(text, e.agent), MAX.event); return t && head + t; };
  switch (e.kind) {
    case 'message': return e.quiet || ROUTINE.test(e.text) ? undefined : said('', e.text);
    case 'order_reported': return said(e.status === 'done' ? 'Order done: ' : 'Order not done: ', e.text);
    case 'task_done': return said('Finished: ', e.reason);
    case 'task_failed': return said('Gave up a job: ', String(e.reason ?? '').replace(/^[\w-]+: /, ''));
    case 'request_open': return said('Asks the team: ', e.text);
    case 'attack_answer': return 'Goes to answer a biter attack';
    case 'died': return said('', e.text);
    default: return undefined;
  }
}

/** The newest events first; the same one of an agent (an attack that goes on) only once. */
export function lastEvents(events: Rec[], agents: string[], say: Say, now: number, max = EVENTS): BoardEvent[] {
  const out: BoardEvent[] = [];
  for (const e of [...events].sort((a, b) => Number(b.at) - Number(a.at))) {
    if (out.length >= max || now - Number(e.at) > EVENT_MS) break;
    if (!agents.includes(e.agent) || Number(e.at) > now) continue;
    const text = eventText(e, say);
    if (text && !out.some((x) => x.agent === e.agent && x.text === text)) out.push({ t: Number(e.at), agent: e.agent, text });
  }
  return out;
}

/** The newest thing an agent wrote about the ship. */
export function shipNews(events: Rec[], agents: string[], ships: string[], say: Say, now: number): BoardEvent | undefined {
  for (const e of [...events].reverse()) {
    if (now - Number(e.at) > SHIP_MS) return undefined;
    if (!agents.includes(e.agent) || !/^(?:order_noted|message|order_reported)$/.test(e.kind)) continue;
    const text = String(e.text ?? '');
    if (!ships.some((n) => n && text.includes(n)) && !/\b(?:ship|space platform)\b/i.test(text)) continue;
    const line = say(without(text, e.agent), MAX.ship);
    if (line) return { t: Number(e.at), agent: e.agent, text: line };
  }
  return undefined;
}

const words = (name: string): string => name.replace(/-science-pack$/, '').replace(/-/g, ' ');
/** What stands first in the queue, and the packs the labs last stood still for (research.json of the team, else the hold on the board). */
export function researchNow(r: Rec | undefined, board: Rec | undefined, now: number): BoardResearch | undefined {
  const name: string | undefined = r?.queue?.[0] ?? r?.first?.name;
  if (!name) return undefined;
  const stood = r!.stood?.[name], hold = board?.packHold;
  const tech = r!.topics?.find((t: Rec) => t.name === name) ?? stood?.tech;
  const lacks: string[] = hold && now - hold.at < LACK_MS ? hold.packs ?? [hold.pack] : stood && now - stood.at < LACK_MS ? Object.keys(stood.had) : [];
  return { name: words(name), needs: Object.keys(tech?.packs ?? {}).map(words), lacks: lacks.map(words), next: (r!.queue ?? []).slice(1, 4).map(words) };
}

const PLACE = /gps=|-?\d+(?:\.\d+)?\s*,\s*-?\d|\b[xy]\s*-?\d/;
/** An order for viewers: its sentences without a place in numbers (they would be shown with holes), else the short phrase of the tile. */
export function orderText(text: string, agent: string, say: Say): string {
  const plain = text.replace(new RegExp('^(?:now )?(?:then )?' + agent + '[:,]? *', 'i'), '').split(/(?<=[.;!?])\s+/).filter((s) => !PLACE.test(s)).join(' ').replace(/[;:,]\s*$/, '');
  return say(plain, MAX.order) ?? orderPhrase(text);
}

function agentRow(f: AgentFacts, line: Shown | undefined, say: Say, now: number, names: string[]): BoardAgent {
  const c = card(f, line ? { line } : {}, now, names);
  const order = f.order ? orderText(f.order.text, f.agent, say) : '';
  return { agent: c.agent, place: c.place, role: c.role, doing: say(c.doing, MAX.order) ?? '', why: say(c.why, MAX.order) ?? '', order, state: !f.alive ? 'dead' : f.fighting ? 'fighting' : c.by === 'none' ? 'quiet' : '' };
}

/** The ship names seen in the traces, per game, for the life of this process: a trace tail reaches back about 35 minutes, and a ship that
 *  nobody touched since is still talked about. Not kept over a restart: then a name is known again once an agent uses that ship. */
const shipsSeen = new Map<string, Set<string>>();
function shipNames(game: string, facts: AgentFacts[]): string[] {
  const seen = shipsSeen.get(game) ?? new Set<string>();
  shipsSeen.set(game, seen);
  for (const a of facts.flatMap((f) => f.actions)) if (typeof a.args.platform === 'string' && a.args.platform.length > 2) seen.add(a.args.platform);
  return [...seen];
}

export function boardView(now = Date.now(), runtime = RUNTIME): BoardView {
  const s = session(runtime);
  if (!s) return { at: now, session: false, agents: [], events: [] };
  const dir = path.join(runtime, 'games', s.server);
  const facts = gather(s, now, runtime);
  const names = [...banned(), ...(s.owners ?? [])];
  const ships = shipNames(dir, facts);
  const say = sayer(names, ships);
  const events = tail(path.join(dir, 'events.jsonl'), 1_000_000).flatMap((l): Rec[] => { try { return l ? [JSON.parse(l)] : []; } catch { return []; } });
  const deaths = facts.flatMap((f) => f.notes.filter((n) => n.kind === 'death').map((n): Rec => ({ kind: 'died', agent: f.agent, at: n.t, text: n.text })));
  const lines = json(path.join(runtime, 'stream', 'now.json'))?.agents ?? {};
  const lineOf = (a: string): Shown | undefined => { const l = lines[a]; return l && now - l.at < STALE_MS && typeof l.doing === 'string' ? { doing: l.doing, why: l.why ?? '', at: l.at, by: 'model' } : undefined; };
  const research = researchNow(json(path.join(dir, 'research.json')), json(path.join(dir, 'board.json')), now), ship = shipNews(events, s.agents, ships, say, now);
  return { at: now, session: true, agents: facts.map((f) => agentRow(f, lineOf(f.agent), say, now, names)), events: lastEvents([...events, ...deaths], s.agents, say, now), ...(research ? { research } : {}), ...(ship ? { ship } : {}) };
}
