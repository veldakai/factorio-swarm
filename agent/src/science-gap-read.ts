// The reader of the science gap: feeds science-gap.ts from the traces of the agents (what each look answered), from their memory files (the
// last look of each kind, also those made by code) and from the board (chests, the book of new technology). Read only, and never the server.
import fs from 'node:fs';
import path from 'node:path';
import { loadGameData } from '../../rig/src/gamedata.ts';
import { HOME } from '../../rig/src/place.ts';
import { emptyRecords, knownSurface, takeEvent } from './look-back.ts';
import { eachLine, eventTime, modelTime, newestGame, parseAt, runStart, spanTime, type ReadStats } from './look-back-read.ts';
import { emptyGap, gapFacts, gapLines, HISTORY_HOURS, takeAnswer, takeChest, takeFact, type GapFacts, type GapRecords, type Unused } from './science-gap.ts';

const HOUR = 3_600_000, DAY = 24 * HOUR;
/** An answer reaches the model file with the agent's next call. */
const LATER = 15 * 60_000;
/** The board's book of new technology has no times: it stands for a sheet of about now. */
const NOW_MS = 10 * 60_000;
const TOOLS = new Set('look_production look_research look_technologies look_around look_at open_entity look_by_hand look_robots bag_request orbital_drop ship_request launch_rocket take_from insert_into feed_lab start_research mall_cell'.split(' '));
const KINDS = /^(production_(1m|10m|1h)|research|technologies|at|lab|byhand)$/;

type Call = { tool: string; args: Record<string, unknown>; end: number };
const json = (text: string): any => { try { return JSON.parse(text); } catch { return undefined; } };

/** Ticks to time, by the looks whose two clocks are both known. */
function clockOf(pairs: { tick: number; wall: number }[]): (tick: number) => number | undefined {
  const l = [...pairs].sort((a, b) => a.tick - b.tick);
  return (tick) => {
    let lo = 0, hi = l.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (l[m]!.tick < tick) lo = m + 1; else hi = m; }
    const near = [l[lo - 1], l[lo]].filter((p) => p !== undefined).sort((a, b) => Math.abs(a.tick - tick) - Math.abs(b.tick - tick))[0];
    return near && near.wall + (tick - near.tick) / 60 * 1000;
  };
}

export type GapReadOpts = { gameDir: string; tracesDir: string; agentsDir: string; at: number; now: number };
export async function readGap(o: GapReadOpts): Promise<{ records: GapRecords; stats: ReadStats; team: string[] }> {
  const g = emptyGap(), r = emptyRecords(), stats: ReadStats = { files: 0, bytes: 0, unread: [] }, since = o.at - HISTORY_HOURS * HOUR, team = new Set<string>();
  await eachLine(path.join(o.gameDir, 'events.jsonl'), o.at - DAY, o.at, eventTime, stats, (l) => {
    const e = JSON.parse(l) as Record<string, unknown>;
    takeEvent(r, e);
    if (e.kind === 'touch' && typeof e.agent === 'string' && !e.agent.startsWith('human')) team.add(e.agent);
  });
  const written = async (f: string) => { try { return (await fs.promises.stat(f)).mtimeMs >= since; } catch { return false; } };
  const runs = (await fs.promises.readdir(o.tracesDir)).map((n) => ({ n, start: runStart(n) })).filter((x) => x.start !== undefined && x.start <= o.at && x.start > since - DAY).sort((a, b) => a.start! - b.start!);
  for (const agent of team) for (const { n } of runs) {
    const spans = path.join(o.tracesDir, n, `${agent}.jsonl`), model = path.join(o.tracesDir, n, `${agent}.model.jsonl`), calls = new Map<string, Call>();
    // the trace says when a call was made and with what; the model file repeats old answers and has only its own time
    if (await written(spans)) await eachLine(spans, since, o.at, spanTime, stats, (l) => {
      if (!l.includes('"name":"tool ')) return;
      const s = JSON.parse(l), a = s.attributes ?? {}, tool = String(a['gen_ai.tool.name']);
      if (TOOLS.has(tool)) calls.set(String(a['gen_ai.tool.call.id']), { tool, args: json(String(a['swarm.tool.arguments'] ?? '{}')) ?? {}, end: Number(s.endTimeUnixNano) / 1e6 });
    });
    if (calls.size && await written(model)) await eachLine(model, since, o.at + LATER, modelTime, stats, (l) => {
      if (![...l.matchAll(/"tool_use_id":"([^"]+)"/g)].some((m) => calls.has(m[1]!))) return;
      for (const msg of JSON.parse(l).request?.messages ?? []) for (const b of Array.isArray(msg.content) ? msg.content : []) {
        const c = b.type === 'tool_result' ? calls.get(b.tool_use_id) : undefined;
        if (!c) continue;
        calls.delete(b.tool_use_id);
        const planet = knownSurface(r, agent, c.end), v = json(typeof b.content === 'string' ? b.content : (b.content ?? []).map((x: { text?: string }) => x.text ?? '').join(''));
        if (v && typeof v === 'object') takeAnswer(g, { t: c.end, by: agent, planet: planet ?? 'an unknown place' }, c.tool, c.args, v);
      }
    });
  }
  const pairs: { tick: number; wall: number }[] = [];
  for (const agent of team) {
    let m: { identity?: string; facts?: Record<string, Record<string, { value: unknown; tick: number; wall: number }>> };
    try { m = JSON.parse(await fs.promises.readFile(path.join(o.agentsDir, agent, 'memory.json'), 'utf8')); } catch { stats.unread.push(`memory of ${agent}`); continue; }
    if (m.identity && !m.identity.endsWith(`|${path.basename(o.gameDir)}`)) { stats.unread.push(`memory of ${agent}: of another game`); continue; }
    stats.files++;
    for (const [name, facts] of Object.entries(m.facts ?? {})) {
      const [, planet = HOME, kind = name] = /^@(.+) (\S+)$/.exec(name) ?? [];
      for (const f of Object.values(facts)) {
        if (!f?.wall || !f.tick) continue;
        pairs.push(f);
        if (KINDS.test(kind) && f.wall <= o.at && f.wall > o.at - DAY) takeFact(g, { t: f.wall, by: agent, planet }, kind, f.value);
      }
    }
  }
  try {
    const board = JSON.parse(await fs.promises.readFile(path.join(o.gameDir, 'board.json'), 'utf8')), time = clockOf(pairs), unused: Unused[] = [];
    for (const [planet, b] of [[HOME, board], ...Object.entries<any>(board.surfaces ?? {})] as [string, any][]) {
      for (const c of [...(b.chests ?? []), ...(b.stocks ?? [])]) { const t = time(c.tick); if (t && t <= o.at) takeChest(g, { t, by: 'the team', planet }, c); }
      for (const u of b.techs?.uses ?? []) if (u?.item || u?.tech) unused.push({ planet, item: String(u.item ?? u.tech), ...(u.left ? { left: u.left } : {}), ...(u.why ? { why: String(u.why) } : {}) });
    }
    if (Math.abs(o.now - o.at) <= NOW_MS) g.unused = unused;
  } catch { stats.unread.push('board.json'); }
  return { records: g, stats, team: [...team].sort() };
}

/** swarm science-gap [--at TIME] [--target N] [--name GAME] [--json]. An agent runs the command as a process of its own: reading a memory file stops the thread. */
export async function scienceGap(o: { at?: string; target?: string; name?: string; runtime: string; now?: number }): Promise<{ lines: string[]; facts: GapFacts; unread: string[] }> {
  const now = o.now ?? Date.now(), at = parseAt(o.at, now), target = o.target === undefined ? undefined : Number(o.target), games = path.join(o.runtime, 'games'), gameDir = path.join(games, o.name ?? newestGame(games));
  if (target !== undefined && !(target > 0)) throw new Error('--target takes packs a minute, such as 40');
  if (!fs.existsSync(path.join(gameDir, 'events.jsonl'))) throw new Error(`no board log of a game ${o.name}`);
  const { records, stats } = await readGap({ gameDir, tracesDir: path.join(o.runtime, 'traces'), agentsDir: path.join(o.runtime, 'agents'), at, now });
  const facts = gapFacts(records, at, loadGameData(), target === undefined ? {} : { target }), lines = gapLines(facts), unread = stats.unread;
  return { lines: unread.length ? [`${lines[0]}; could not be read: ${unread.join(', ')}`, ...lines.slice(1)] : lines, facts, unread };
}
