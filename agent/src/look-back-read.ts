// The reader of the look-back: feeds look-back.ts from the files of a game (the board log and the nests the team remembers) and from the
// traces of its agents. Read only. The files are large, so it finds the place in each file where the wanted time begins, reads on from there
// in small pieces and gives the thread back between them: an agent that calls it goes on playing. A line that cannot be read is skipped.
import fs from 'node:fs';
import path from 'node:path';
import { LINK_TILES } from '../../rig/src/threats.ts';
import { emptyRecords, facts, agentLines, teamLines, takeEvent, takeGone, takeNests, takeResult, takeSpan, REPEAT_HOURS, SPANS, HOLE, type Records } from './look-back.ts';

const HOUR = 3_600_000;
/** An order can stand for long, and the board log is small. */
const EVENT_HOURS = 24;
/** The nests as remembered now stand for a look-back that ends this close to now; an older one is told by the looks recorded until then. */
const NOW_MS = 10 * 60_000;
const PIECE = 256 * 1024;
/** Names the board log uses for lines that no one agent wrote. */
const NOBODY = ['board', 'team'];

export type ReadOpts = { gameDir: string; tracesDir: string; at: number; now: number; /** Whose own looks are wanted for the number of the goal, absent: everybody's. Nothing else needs the large model files, unless the hour is an older one. */ agents?: string[] };
/** unread: files that are there and could not be read. */
export type ReadStats = { files: number; bytes: number; unread: string[] };

async function* linesFrom(fh: fs.promises.FileHandle, from: number, stats: ReadStats): AsyncGenerator<string> {
  let pos = from, rest: Buffer = Buffer.alloc(0);
  for (;;) {
    const buf = Buffer.allocUnsafe(PIECE), { bytesRead } = await fh.read(buf, 0, PIECE, pos);
    if (!bytesRead) break;
    pos += bytesRead;
    stats.bytes += bytesRead;
    const got = Buffer.concat([rest, buf.subarray(0, bytesRead)]), end = got.lastIndexOf(10);
    rest = got.subarray(end + 1);
    if (end >= 0) yield* got.toString('utf8', 0, end).split('\n');
  }
  if (rest.length) yield rest.toString('utf8'); // a line still being written does not parse and is skipped by the caller
}

/** The offset of a line shortly before the first one of a time: the lines are in the order of their time. */
async function offsetOf(fh: fs.promises.FileHandle, size: number, since: number, timeOf: (line: string) => number | undefined): Promise<number> {
  const timeAfter = async (pos: number): Promise<number | undefined> => {
    let first = true;
    for await (const line of linesFrom(fh, pos, { files: 0, bytes: 0, unread: [] })) {
      if (first) { first = false; continue; } // cut in the middle
      const t = timeOf(line);
      if (t !== undefined) return t;
    }
    return undefined;
  };
  let lo = 0, hi = size;
  while (hi - lo > 2 * PIECE) {
    const mid = Math.floor((lo + hi) / 2), t = await timeAfter(mid);
    if (t !== undefined && t < since) lo = mid; else hi = mid;
  }
  return lo;
}

export async function eachLine(file: string, since: number, until: number, timeOf: (line: string) => number | undefined, stats: ReadStats, take: (line: string) => void): Promise<void> {
  let fh: fs.promises.FileHandle;
  try { fh = await fs.promises.open(file); } catch { stats.unread.push(path.basename(file)); return; }
  try {
    stats.files++;
    for await (const line of linesFrom(fh, await offsetOf(fh, (await fh.stat()).size, since, timeOf), stats)) {
      const t = timeOf(line);
      if (t === undefined || t < since) continue;
      if (t > until) break;
      try { take(line); } catch { /* a broken line: the next one may be whole */ }
    }
  } finally { await fh.close(); }
}

export const spanTime = (line: string): number | undefined => { const m = /"endTimeUnixNano":"(\d+)"/.exec(line); return m ? Number(m[1]) / 1e6 : undefined; };
export const eventTime = (line: string): number | undefined => { const m = /"at":(\d+)\}?$/.exec(line); return m ? Number(m[1]) : undefined; };
/** In a model record "at" stands before the request. */
export const modelTime = (line: string): number | undefined => { const m = /"at":"([^"]+)"/.exec(line.slice(0, 400)); return m ? Date.parse(m[1]!) : undefined; };

/** The start of a run by its folder name (UTC), such as 20261226-101531. */
export const runStart = (name: string): number | undefined => {
  const m = /^(\d{4})(\d\d)(\d\d)-(\d\d)(\d\d)(\d\d)/.exec(name);
  return m ? Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!, +m[6]!) : undefined;
};

type ToolResult = { type?: string; tool_use_id?: string; content?: string | { text?: string }[] };
function takeModel(r: Records, agent: string, line: string, done: Set<string>): void {
  const m = JSON.parse(line) as { at: string; request?: { messages?: { content?: string | ToolResult[] }[] } };
  for (const msg of m.request?.messages ?? []) for (const b of Array.isArray(msg.content) ? msg.content : []) {
    if (b.type !== 'tool_result' || !b.tool_use_id || done.has(b.tool_use_id)) continue; // a history repeated in a later record
    done.add(b.tool_use_id);
    takeResult(r, agent, Date.parse(m.at), typeof b.content === 'string' ? b.content : (b.content ?? []).map((c) => c.text ?? '').join(' '));
  }
}

type StoredNests = { nests?: { x: number; y: number; worm?: boolean; last?: number; screen?: number }[]; goneAt?: Record<string, number> };
/** The team's memory of the nests of every surface; clock: a game tick and the time it was. An older hour (live false) takes from it only what was seen to be gone, and when. */
async function readNests(r: Records, dir: string, at: number, live: boolean, clock: { tick: number; at: number } | undefined, stats: ReadStats): Promise<void> {
  const timeOf = (tick: number) => (tick && clock ? clock.at - (clock.tick - tick) / 60 * 1000 : -Infinity);
  for (const f of await fs.promises.readdir(dir)) {
    const surface = f === 'nests.json' ? 'nauvis' : /^nests@(.+)\.json$/.exec(f)?.[1];
    if (!surface) continue;
    let stored: StoredNests;
    try { stored = JSON.parse(await fs.promises.readFile(path.join(dir, f), 'utf8')) as StoredNests; } catch { stats.unread.push(f); continue; }
    takeGone(r, surface, Object.entries(stored.goneAt ?? {}).map(([k, tick]) => { const [x, y] = k.split(',').map(Number); return { x: x!, y: y!, t: timeOf(tick) }; }));
    if (!live) continue;
    const left = [...(stored.nests ?? [])], nests: Parameters<typeof takeNests>[3] = [];
    while (left.length) { // joined as look_threats joins them, so both name the same middle
      const group = [left.pop()!];
      for (let i = 0; i < group.length; i++) for (let j = left.length - 1; j >= 0; j--) if (Math.hypot(group[i]!.x - left[j]!.x, group[i]!.y - left[j]!.y) <= LINK_TILES) group.push(...left.splice(j, 1));
      const tick = Math.max(...group.map((n) => n.last ?? n.screen ?? 0)), worms = group.filter((n) => n.worm).length;
      nests.push({ x: group.reduce((s, n) => s + n.x, 0) / group.length, y: group.reduce((s, n) => s + n.y, 0) / group.length, worms, spawners: group.length - worms,
        seen: timeOf(tick) });
    }
    takeNests(r, surface, at, nests);
  }
}

/** All records the facts of the hour that ends at o.at need. */
export async function readRecords(o: ReadOpts): Promise<{ records: Records; stats: ReadStats; /** The agents of the game's log in the day before. */ team: string[] }> {
  const r = emptyRecords(), stats: ReadStats = { files: 0, bytes: 0, unread: [] }, since = o.at - REPEAT_HOURS * HOUR - HOLE;
  let clock: { tick: number; at: number } | undefined;
  const team = new Set<string>();
  await eachLine(path.join(o.gameDir, 'events.jsonl'), o.at - EVENT_HOURS * HOUR, o.at, eventTime, stats, (l) => {
    const e = JSON.parse(l) as Record<string, unknown>;
    takeEvent(r, e);
    if (typeof e.tick === 'number') clock = { tick: e.tick, at: Number(e.at) };
    if (typeof e.agent === 'string' && !e.agent.startsWith('human') && !NOBODY.includes(e.agent)) team.add(e.agent); // agents of other games have traces beside them
  });
  const live = Math.abs(o.now - o.at) <= NOW_MS;
  await readNests(r, o.gameDir, o.at, live, clock, stats);
  const runs = (await fs.promises.readdir(o.tracesDir)).map((n) => ({ n, start: runStart(n) })).filter((x) => x.start !== undefined && x.start <= o.at && x.start > since - EVENT_HOURS * HOUR).sort((a, b) => a.start! - b.start!);
  const written = async (f: string) => { try { return (await fs.promises.stat(f)).mtimeMs >= since; } catch { return false; } };
  for (const { n } of runs) for (const agent of team) {
    const file = path.join(o.tracesDir, n, `${agent}.jsonl`), model = path.join(o.tracesDir, n, `${agent}.model.jsonl`);
    if (await written(file)) await eachLine(file, since, o.at, spanTime, stats, (l) => { if (SPANS.test(l)) takeSpan(r, agent, JSON.parse(l)); });
    if (live && o.agents && !o.agents.includes(agent)) continue;
    const done = new Set<string>();
    if (await written(model)) await eachLine(model, live ? o.at - 2 * HOUR : since, o.at, modelTime, stats, (l) => { if (/produced_per_minute|Nest at /.test(l)) takeModel(r, agent, l, done); });
  }
  return { records: r, stats, team: [...team].sort() };
}

/** TIME of --at: a full date and time with its zone (2026-12-26T05:00Z), or HH:MM in UTC, the last one before now. */
export function parseAt(text: string | undefined, now: number): number {
  if (text === undefined) return now;
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(text);
  const t = m ? new Date(now).setUTCHours(+m[1]!, +m[2]!, 0, 0) : /^\d{4}-\d\d-\d\dT\d\d:\d\d.*(Z|[+-]\d\d:\d\d)$/.test(text) ? Date.parse(text) : NaN;
  if (Number.isNaN(t)) throw new Error(`--at takes HH:MM (UTC) or 2026-12-26T05:00Z, not "${text}"`);
  if (!m && t > now) throw new Error('--at is in the future');
  return t > now ? t - 24 * HOUR : t;
}

/** The game played last: the one whose board log was written last. */
export function newestGame(gamesDir: string): string {
  const seen = fs.readdirSync(gamesDir).flatMap((n) => { try { return [{ n, t: fs.statSync(path.join(gamesDir, n, 'events.jsonl')).mtimeMs }]; } catch { return []; } }).sort((a, b) => b.t - a.t);
  if (!seen[0]) throw new Error('no game with a board log');
  return seen[0].n;
}

/** swarm look-back AGENT [--at TIME] [--team] [--name GAME] */
export async function lookBack(o: { agent?: string; team?: boolean; at?: string; name?: string; runtime: string; now?: number }): Promise<string[]> {
  const now = o.now ?? Date.now(), at = parseAt(o.at, now), games = path.join(o.runtime, 'games'), game = o.name ?? newestGame(games), gameDir = path.join(games, game);
  if (!fs.existsSync(path.join(gameDir, 'events.jsonl'))) throw new Error(`no board log of a game ${game}`);
  const opts = { gameDir, tracesDir: path.join(o.runtime, 'traces'), at, now };
  const { records, stats, team } = await readRecords({ ...opts, ...(o.agent ? { agents: [o.agent] } : {}) });
  if (o.agent && !team.includes(o.agent)) throw new Error(`no agent ${o.agent} in the log of game ${game} in the ${EVENT_HOURS} hours before that time; known: ${team.join(', ') || 'none'}`);
  const lines = o.agent ? agentLines(facts(records, [o.agent], at)) : teamLines(facts(records, [...records.calls.keys()].sort(), at));
  return stats.unread.length ? [...lines, `- could not be read: ${stats.unread.join(', ')}`] : lines;
}
