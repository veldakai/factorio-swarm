// Reads what obs/why.ts needs from the running session's files, read only: the session, the tail of each agent's trace
// and the team board (orders, chat, attacks, where everyone is).
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { RUNTIME } from '../rig/src/paths.ts';
import type { Action, AgentFacts, Note } from './why.ts';

const json = <T>(file: string): T | undefined => { try { return JSON.parse(fs.readFileSync(file, 'utf8')) as T; } catch { return undefined; } };
/** The last bytes of a file as whole lines. */
export function tail(file: string, bytes: number): string[] {
  try {
    const fd = fs.openSync(file, 'r');
    try {
      const size = fs.fstatSync(fd).size, n = Math.min(size, bytes), buf = Buffer.alloc(n);
      fs.readSync(fd, buf, 0, n, size - n);
      const lines = buf.toString('utf8').split('\n');
      return n < size ? lines.slice(1) : lines;
    } finally { fs.closeSync(fd); }
  } catch { return []; }
}
const parsed = (lines: string[]): Record<string, any>[] => lines.flatMap((l) => { try { return l ? [JSON.parse(l)] : []; } catch { return []; } });

export type Session = { server: string; agents: string[]; /** The share of the Claude plan this session may use (--max-share). */ maxShare?: number; /** The humans' names in the game: never shown on the board page. */ owners?: string[] };
/** The play session that runs now, the last begun. */
export function session(runtime = RUNTIME): Session | undefined {
  const dir = path.join(runtime, 'play');
  const all = (fs.existsSync(dir) ? fs.readdirSync(dir) : []).flatMap((n) => {
    const s = json<{ startedAt: string; ended?: string; server: { name: string }; agents: { name: string }[]; owners?: string[]; opts?: { maxShare?: number } }>(path.join(dir, n, 'session.json'));
    return s && !s.ended ? [s] : [];
  }).sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt));
  return all[0] && { server: path.basename(all[0].server.name), agents: all[0].agents.map((a) => a.name).slice(0, 4), ...(all[0].opts?.maxShare !== undefined ? { maxShare: all[0].opts.maxShare } : {}), ...(all[0].owners?.length ? { owners: all[0].owners } : {}) };
}

export function traceOf(agent: string, runtime = RUNTIME): string | undefined {
  const dir = path.join(runtime, 'traces');
  const runs = fs.existsSync(dir) ? fs.readdirSync(dir).sort().reverse() : [];
  for (const r of runs) { const f = path.join(dir, r, `${agent}.jsonl`); if (fs.existsSync(f)) return f; }
  return undefined;
}

/** Actions and happenings in trace spans. */
export function fromTrace(spans: Record<string, any>[]): { actions: Action[]; notes: Note[]; lastAt: number } {
  const actions: Action[] = [], notes: Note[] = [];
  let lastAt = 0;
  for (const s of spans) {
    const a = s.attributes ?? {}, t = Number(String(s.endTimeUnixNano ?? '0').slice(0, -6));
    const name = String(s.name ?? '');
    if (name.startsWith('tool ') || name.startsWith('chat ')) lastAt = Math.max(lastAt, t);
    if (name.startsWith('tool ')) {
      let args: Record<string, unknown> = {};
      try { args = JSON.parse(a['swarm.tool.arguments'] ?? '{}'); } catch { /* cut short: no arguments */ }
      actions.push({ t, tool: name.slice(5), args, ok: a['swarm.tool.ok'] !== false, ...(a['swarm.tool.reason'] ? { why: String(a['swarm.tool.reason']) } : {}) });
      if (name === 'tool chat' && args.text) notes.push({ t, kind: 'said', text: String(args.text) });
    } else if (name === 'chat_heard' && a['swarm.chat_owner'] === true) notes.push({ t, kind: 'heard', text: `${a['swarm.chat_from']} says: ${a['swarm.chat_text']}` });
    else if (name === 'death') notes.push({ t, kind: 'death', text: `died, ${a['swarm.death_cause'] ?? 'cause unknown'}` });
    else if (name === 'self_defence') notes.push({ t, kind: 'attack', text: `fought ${a['swarm.fight_enemy'] ?? 'biters'}: ${a['swarm.fight_reason'] ?? ''}` });
    else if (name === 'coded_trip_start') notes.push({ t, kind: 'trip', text: `set off for ${a['swarm.trip']}: ${a['swarm.trip_reason']}` });
  }
  return { actions, notes, lastAt };
}

export type BoardFacts = { orders: Map<string, { id: string; t: number; text: string }>; notes: Map<string, Note[]> };
/** The newest open "NOW name:" order of each agent, and what the board says about it. */
export function fromBoard(events: Record<string, any>[]): BoardFacts {
  const open = new Map<string, { agent: string; t: number; text: string }>(), notes = new Map<string, Note[]>();
  const note = (agent: string, n: Note) => { (notes.get(agent) ?? notes.set(agent, []).get(agent)!).push(n); };
  for (const e of events) {
    const t = Number(e.at), id = String(e.plan ?? '');
    if (e.kind === 'plan_posted' || e.kind === 'plan_edited') {
      const m = /^NOW +([\w-]+) *:/.exec(String(e.text));
      if (m && (String(e.agent).startsWith('human:') || open.has(id))) open.set(id, { agent: m[1].toLowerCase(), t: open.get(id)?.t ?? t, text: String(e.text).replace(/^(?:NOW +[\w-]+ *: *)+/, '') });
    } else if (e.kind === 'plan_removed') open.delete(id);
    else if (e.kind === 'order_reported') { open.delete(id); note(e.agent, { t, kind: 'report', text: `reported the order ${e.status}: ${e.text}` }); }
    else if (e.kind === 'message') {
      note(e.agent, { t, kind: 'said', text: `to ${e.to}: ${e.text}` });
      if (e.to && e.to !== 'all') note(e.to, { t, kind: 'heard', text: `${e.agent}: ${e.text}` });
    } else if (e.kind === 'request_open') note(e.agent, { t, kind: 'asked', text: String(e.text) });
    else if (e.kind === 'attack_answer') note(e.agent, { t, kind: 'attack', text: 'went to answer a biter attack on the base' });
    else if (e.kind === 'task_failed') note(e.agent, { t, kind: 'failed', text: String(e.reason) });
  }
  const orders = new Map<string, { id: string; t: number; text: string }>();
  for (const [id, o] of [...open].sort((a, b) => a[1].t - b[1].t)) orders.set(o.agent, { id, t: o.t, text: o.text });
  return { orders, notes };
}

const PLANET = (s: string) => (/^platform/.test(s) ? 'aboard a ship' : s.charAt(0).toUpperCase() + s.slice(1));
type BoardFile = { where?: Record<string, { alive?: boolean; fightingAt?: number }>; away?: Record<string, string>; combat?: { by?: string } };

export function gather(s: Session, now: number, runtime = RUNTIME): AgentFacts[] {
  const dir = path.join(runtime, 'games', s.server);
  const board = fromBoard(parsed(tail(path.join(dir, 'events.jsonl'), 3_000_000)));
  const state = json<BoardFile>(path.join(dir, 'board.json')) ?? {};
  return s.agents.map((agent) => {
    const file = traceOf(agent, runtime), trace = fromTrace(file ? parsed(tail(file, 600_000)) : []);
    const where = state.where?.[agent];
    const notes = [...trace.notes, ...(board.notes.get(agent) ?? [])].filter((n) => n.t <= now).sort((a, b) => a.t - b.t);
    const order = board.orders.get(agent);
    return { agent, place: PLANET(state.away?.[agent] ?? 'nauvis'), ...(order ? { order } : {}), actions: trace.actions, notes,
      lastAt: Math.max(trace.lastAt, where?.fightingAt ?? 0), // one long attack is one tool call: the trace is silent for minutes, the board is not
      ...(state.combat?.by === agent ? { combat: true } : {}),
      fighting: !!where?.fightingAt && now - where.fightingAt < 20_000, alive: where?.alive !== false };
  });
}

/** Words that must never leave the machine or reach the screen. */
export const banned = (): string[] => { try { return [os.userInfo().username]; } catch { return []; } };
