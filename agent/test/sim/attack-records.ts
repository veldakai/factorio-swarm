// Reads the attacks of the last hours of a game out of its records, read only: the board's events (runtime/games/GAME), and the agents' traces
// (runtime/traces) for fights, losses and where the agents were. For replay-attacks.ts.
import * as fs from 'node:fs';
import * as path from 'node:path';

export type Pos = { x: number; y: number };
export type Loss = Pos & { name: string; at: number };
export type Fight = Pos & { agent: string; from: number; to: number; met: boolean; reason: string };
/** One attack: board events within PLACE_TILES and PAUSE_MS of each other. until: the last sign of damage or of an enemy there. */
export type Raid = Pos & { from: number; until: number; called: { agent: string; at: number; kind: string }[]; losses: Loss[]; fights: Fight[]; /** The most enemies a fight there saw. */ foes: number };
export type Records = { from: number; to: number; raids: Raid[]; fights: Fight[]; losses: Loss[]; /** Where each agent was, by what it touched. */ way: Record<string, (Pos & { at: number })[]>; turrets: (Pos & { ammo: number; at: number })[]; /** What works where, as the board keeps it. */ works: Record<string, number>; /** Tool calls cut by an alarm. */ cuts: { agent: string; tool: string; at: number }[] };

const PLACE_TILES = 40, PAUSE_MS = 180_000;
const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
const lines = function* (file: string): Generator<Record<string, any>> {
  for (const l of fs.readFileSync(file, 'utf8').split('\n')) { if (!l) continue; try { yield JSON.parse(l); } catch { /* a line half written */ } }
};
const ms = (nano: string) => Number(BigInt(nano) / 1_000_000n);

export function readRecords(runtime: string, game: string, hours: number, until = Infinity): Records {
  const dir = path.join(runtime, 'games', game), events = [...lines(path.join(dir, 'events.jsonl'))].filter((e) => e.at <= until);
  const to = Math.min(until, events.at(-1)!.at), from = to - hours * 3600_000;
  const way: Records['way'] = {}, raids: Raid[] = [], fights: Fight[] = [], losses: Loss[] = [], cuts: Records['cuts'] = [];
  const been = (agent: string, p: Pos, at: number) => (way[agent] ??= []).push({ x: p.x, y: p.y, at });
  for (const e of events) {
    if (e.at < from) continue;
    if (e.kind === 'touch' && typeof e.x === 'number') been(e.agent, e as unknown as Pos, e.at);
    if (!/^attack/.test(e.kind)) continue;
    let r = raids.findLast((o) => dist(o, e as unknown as Pos) <= PLACE_TILES && e.at - Math.max(o.until, ...o.called.map((c) => c.at)) <= PAUSE_MS);
    if (!r) raids.push(r = { x: e.x, y: e.y, from: e.at, until: e.at, called: [], losses: [], fights: [], foes: 0 });
    if (e.agent) r.called.push({ agent: e.agent, at: e.at, kind: e.kind });
    if (e.kind === 'attack_answer') r.until = Math.max(r.until, e.at); // picked anew: hit again
  }
  const traces = path.join(runtime, 'traces'), stamp = (t: number) => new Date(t).toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
  for (const run of fs.readdirSync(traces).filter((d) => d >= stamp(from - 3 * 3600_000) && d <= stamp(to))) for (const f of fs.readdirSync(path.join(traces, run))) {
    if (!f.endsWith('.jsonl')) continue;
    const file = path.join(traces, run, f), agent = f.split('.')[0]!;
    if (!way[agent] && !events.some((e) => e.agent === agent && e.at >= from)) continue; // another game's
    if (!f.endsWith('.model.jsonl')) {
      for (const s of lines(file)) {
        const a = s.attributes ?? {}, at = ms(s.startTimeUnixNano ?? '0');
        if (at < from || at > to || !/^tool /.test(s.name)) continue;
        if (a['swarm.tool.interrupted'] === 'alarm') cuts.push({ agent, tool: s.name.slice(5), at: ms(s.endTimeUnixNano) });
        if (s.name !== 'tool fight') continue;
        const i = JSON.parse(a['swarm.tool.arguments']);
        fights.push({ x: Number(i.x), y: Number(i.y), agent, from: at, to: ms(s.endTimeUnixNano), met: false, reason: String(a['swarm.tool.reason'] ?? 'ok') });
      }
      continue;
    }
    for (const m of lines(file)) {
      const at = Date.parse(m.at);
      if (at < from || at > to) continue;
      const text = JSON.stringify(m.request.messages.filter((x: { role: string }) => x.role === 'user')).replaceAll('\\', '');
      for (const h of text.matchAll(/ATTACK at (-?\d+), (-?\d+): (\S+) (hit|destroyed) (\d+) s ago/g)) {
        const p = { x: Number(h[1]), y: Number(h[2]) }, t = at - Number(h[5]) * 1000;
        const r = raids.findLast((o) => dist(o, p) <= PLACE_TILES && t >= o.from - 30_000 && t <= o.until + PAUSE_MS);
        if (r) r.until = Math.max(r.until, Math.min(t, at));
        if (h[4] === 'destroyed') losses.push({ ...p, name: h[3]!, at: t });
      }
      for (const h of text.matchAll(/"enemies_seen":\{([^}]*)\}.*?"destroyed":\[(.*?)\]/g)) {
        const f = fights.findLast((o) => o.agent === agent && o.to <= at + 1000 && at - o.to < 60_000), n = [...h[1]!.matchAll(/:(\d+)/g)].reduce((s, x) => s + Number(x[1]), 0);
        if (f && n) { f.met = true; (f as Fight & { foes?: number }).foes = n; }
        for (const d of h[2]!.matchAll(/"name":"([^"]+)","x":(-?[\d.]+),"y":(-?[\d.]+)/g)) losses.push({ name: d[1]!, x: Number(d[2]), y: Number(d[3]), at: f?.to ?? at });
      }
    }
  }
  const board = JSON.parse(fs.readFileSync(path.join(dir, 'board.json'), 'utf8'));
  for (const l of board.losses ?? []) for (const at of l.falls ?? [l.at]) if (at >= from && at <= to) losses.push({ name: l.name, x: l.x, y: l.y, at });
  // one loss is told several times: the earliest within three minutes counts
  const once: Loss[] = [];
  for (const l of losses.filter((o) => o.name !== 'character').sort((a, b) => a.at - b.at)) if (!once.some((o) => o.name === l.name && dist(o, l) < 1.5 && l.at - o.at <= PAUSE_MS)) once.push(l);
  for (const l of once) {
    const r = raids.filter((o) => dist(o, l) <= PLACE_TILES && l.at >= o.from - 15_000 && l.at <= o.until + PAUSE_MS).sort((a, b) => dist(a, l) - dist(b, l))[0];
    if (r) r.losses.push({ ...l, at: Math.max(l.at, r.from) });
  }
  for (const f of fights) {
    const r = raids.filter((o) => dist(o, f) <= PLACE_TILES && f.from >= o.from - 5000 && f.from <= o.until + PAUSE_MS).sort((a, b) => dist(a, f) - dist(b, f))[0];
    been(f.agent, f, f.to);
    if (!r) continue;
    r.fights.push(f);
    if (f.met) { r.until = Math.max(r.until, f.to); r.foes = Math.max(r.foes, (f as Fight & { foes?: number }).foes ?? 0); }
  }
  for (const w of Object.values(way)) w.sort((a, b) => a.at - b.at);
  return { from, to, raids, fights, losses: once, way, cuts, works: Object.fromEntries(Object.keys(board.works ?? {}).map((w) => [w, to])), turrets: (board.turrets ?? []).filter((t: { dead?: boolean }) => !t.dead) };
}
