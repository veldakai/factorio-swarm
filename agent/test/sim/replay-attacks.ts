// Replays the attacks of the last hours of a recorded game through the board and the attack notice, of this tree and of others, and prints what
// each would have sent: agents, seconds, and when an attack with losses was answered. Reads runtime/ only. The attacks go as recorded whoever
// comes (start, last sign of an enemy, what fell when); the agents stand where they were working and are scripted: called, they walk there.
//   node agent/test/sim/replay-attacks.ts --runtime DIR [--game first] [--hours 6] [--until MS] [--tree OLD_CHECKOUT] [--fog] [--list]
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { parseArgs } from 'node:util';
import type { Combat } from '../../../rig/src/combat.ts';
import { readRecords, type Pos, type Raid, type Records } from './attack-records.ts';

const WALK = 8, SEES = 30, STOP = 14, NOTICE_S = 8, MAP_S = 5, WAY_S = 10, FAR = 60, QUIET_S = 3, FILL_S = 15;
/** An alert is on the screen this long after its last hit (rig/src/combat.ts lists what the game lists). */
const LISTED_S: Record<string, number> = { entity_under_attack: 10, entity_destroyed: 28 };
const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);

type Outcome = { sent: Set<string>; /** called while another was on it */ more: number; /** tiles to the nearest agent when the first thing fell */ near?: number; /** things that fell with an agent there, and with none */ withOne: number; alone: number; calledAt?: number; thereAt?: number; after?: boolean; said: Set<string>; seconds: number };
/** stay (an earlier rule): told to stay there so long after the last attack; refill (the same): to fill the turrets there now. met: an enemy was on its screen. */
type Task = { to: Pos; raid?: Raid; from: number; looked: number; quiet: number; met?: boolean; duty?: 'stay' | 'refill'; until?: number; /** do one round of repair after the fight */ round?: boolean };
type Agent = { n: string; pos: Pos; task?: Task; freeAt: number; watch: { line(): Promise<string | undefined> }; look?: (p: Pos) => Promise<unknown> };

export async function replay(tree: string, rec: Records, o: { fog?: boolean } = {}): Promise<{ by: Map<Raid, Outcome>; seconds: number; empty: number; looks: number; calls: number; emptyTrips: number; stays: number; refills: number; rounds: number; staySeconds: number; /** seconds each agent was not at its work, the way back counted */ away: Record<string, number> }> {
  const load = (f: string) => import(path.join(tree, f));
  const { Board } = await load('agent/src/board.ts') as typeof import('../../src/board.ts');
  const { attackWatch, standingOf } = await load('agent/src/fight-tool.ts') as typeof import('../../src/fight-tool.ts');
  const { Memory } = await load('rig/src/memory.ts') as typeof import('../../../rig/src/memory.ts');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'replay-')), clock = { t: rec.from }, tickAt = (t: number) => 100_000_000 + Math.round((t - rec.from) * 0.06);
  const by = new Map<Raid, Outcome>(rec.raids.map((r) => [r, { sent: new Set<string>(), more: 0, said: new Set<string>(), seconds: 0, withOne: 0, alone: 0 }]));
  const out = { by, seconds: 0, empty: 0, looks: 0, calls: 0, emptyTrips: 0, stays: 0, refills: 0, rounds: 0, staySeconds: 0, away: {} as Record<string, number> };
  /** The agent's task ends, or another takes its place. */
  const end = (a: Agent) => { if (a.task && !a.task.duty && !a.task.met) out.emptyTrips++; a.task = undefined; };
  try {
    // a turret looked at during the replay had about as much before; its note is renewed at its time
    const notes = rec.turrets.map((t) => ({ x: t.x, y: t.y, ammo: t.ammo, at: Math.min(t.at, rec.from), tick: tickAt(Math.min(t.at, rec.from)) }));
    fs.writeFileSync(path.join(dir, 'board.json'), JSON.stringify({ seq: 0, tasks: [], claims: [], messages: [], agents: [], requests: [], turrets: notes, works: rec.works }));
    const renew = rec.turrets.filter((t) => t.at > rec.from).sort((a, b) => a.at - b.at);
    const b = new Board(dir, { now: () => clock.t });
    const alerts: { type: 'entity_under_attack' | 'entity_destroyed'; name: string; x: number; y: number; tick: number; last: number }[] = [];
    const alarm = (type: 'entity_under_attack' | 'entity_destroyed', name: string, p: Pos) => {
      const had = alerts.find((a) => a.type === type && a.x === p.x && a.y === p.y);
      if (had) had.last = clock.t; else alerts.push({ type, name, x: p.x, y: p.y, tick: tickAt(clock.t), last: clock.t });
    };
    const ends = (r: Raid) => Math.max(r.until, r.from + 3000, ...r.losses.map((l) => l.at));
    const on = (r: Raid) => clock.t >= r.from && clock.t <= ends(r);
    const lost = (t: Pos) => rec.raids.some((r) => r.losses.some((l) => dist(l, t) < 1.5 && l.at <= clock.t && clock.t - l.at < 600_000));
    const screen = (p: Pos): Combat => ({ tick: tickAt(clock.t), position: { ...p }, health: 250, maxHealth: 250, gun: 'submachine-gun', ammo: 'firearm-magazine', magazines: 100, loadedSlot: 1, selectedSlot: 1, spare: 100, armour: null, turrets: [], friends: [],
      enemies: rec.raids.filter((r) => on(r) && dist(p, r) <= SEES).map((r) => ({ name: 'small-biter', kind: 'unit', count: r.foes || 4, nearest: { x: r.x, y: r.y }, distance: dist(p, r) })), alerts: alerts.map(({ last: _, ...a }) => a).sort((x, y) => y.tick - x.tick).slice(0, 30) } as Combat);
    /** What the map shows of a place. */
    const see = async (p: Pos) => {
      out.looks++;
      if (o.fog) return undefined;
      const foes = rec.raids.filter((r) => on(r) && dist(p, r) <= 40).reduce((n, r) => n + (r.foes || 4), 0);
      return { enemies: foes, worth: foes, loaded: rec.turrets.filter((t) => dist(t, p) <= 40 && t.ammo > 0 && !lost(t)).map((t) => ({ x: t.x, y: t.y })), weak: [] };
    };
    const placeSeen = 'placeSeen' in b ? (n: string, p: Pos, s: NonNullable<Awaited<ReturnType<typeof see>>>) => b.placeSeen(n, p, s) : undefined;
    const maySpare = 'lookMaySpare' in b ? (n: string, p: Pos) => b.lookMaySpare(n, p) : undefined;
    const fill = (n: string, p: Pos) => b.turretLooks(n, rec.turrets.filter((t) => dist(t, p) <= 40 && !lost(t)).map((t) => ({ x: t.x, y: t.y, ammo: Math.max(t.ammo, 10), tick: tickAt(clock.t), filled: true })));
    const agents: Agent[] = Object.keys(rec.way).map((n) => {
      const a: Agent = { n, pos: { ...rec.way[n]![0]! }, freeAt: 0, watch: undefined! };
      a.watch = attackWatch(async () => screen(a.pos), new Memory(), () => clock.t, { board: b, agent: n, see: async (p: Pos) => { a.freeAt = clock.t + MAP_S * 1000; out.seconds += MAP_S; return see(p); } });
      return a;
    });
    const at = (n: string) => { const w = rec.way[n]!; let k = w.findLastIndex((p) => p.at <= clock.t); if (k < 0) k = 0; return w[k]!; };
    const raidAt = (p: Pos) => rec.raids.filter((r) => dist(r, p) <= 40 && clock.t >= r.from - 1000 && clock.t <= ends(r) + 240_000).sort((x, y) => y.from - x.from)[0];
    for (; clock.t < rec.to; clock.t += 1000) {
      while (renew[0] && renew[0].at <= clock.t) { const t = renew.shift()!; await b.turretLooks('mira', [{ x: t.x, y: t.y, ammo: t.ammo, tick: tickAt(clock.t) }]); }
      const live = rec.raids.filter(on), busy = live.length || alerts.length || agents.some((a) => a.task) || rec.raids.some((r) => clock.t >= r.from - 20_000 && clock.t <= ends(r) + 60_000);
      if (!busy) { for (const a of agents) if (!a.task) a.pos = { ...at(a.n) }; continue; }
      const T = Math.round((clock.t - rec.from) / 1000);
      for (const r of live) {
        const near = rec.turrets.filter((t) => dist(t, r) <= 12).slice(0, 3), hit = near.length ? near : [r];
        if (Math.round((clock.t - r.from) / 1000) % 3 === 0) { const h = hit[Math.floor((clock.t - r.from) / 6000) % hit.length]!; alarm('entity_under_attack', 'gun-turret', { x: h.x, y: h.y }); }
        if (r.losses[0] && r.losses[0].at <= clock.t) by.get(r)!.near ??= Math.round(Math.min(...agents.map((a) => dist(a.pos, r))));
        for (const l of r.losses) if (l.at <= clock.t && l.at > clock.t - 1000) { alarm('entity_destroyed', l.name, l); by.get(r)![agents.some((a) => dist(a.pos, r) <= SEES) ? 'withOne' : 'alone']++; }
      }
      for (let i = alerts.length - 1; i >= 0; i--) if (clock.t - alerts[i]!.last > LISTED_S[alerts[i]!.type]! * 1000) alerts.splice(i, 1);
      for (const [i, a] of agents.entries()) {
        const work = at(a.n);
        if (!a.task && a.freeAt <= clock.t) { const d = dist(a.pos, work), go = Math.min(WALK, d); if (d > 0) a.pos = { x: a.pos.x + (work.x - a.pos.x) * go / d, y: a.pos.y + (work.y - a.pos.y) * go / d }; }
        if (a.task || a.freeAt > clock.t || dist(a.pos, work) > SEES) out.away[a.n] = (out.away[a.n] ?? 0) + 1;
        const c = screen(a.pos), fighting = !!a.task && c.enemies.length > 0;
        if (T % 3 === 0) await b.standing(a.n, standingOf(c, !!a.task));
        if (!fighting && T % 3 === i % 3) {
          const line = await a.watch.line(), m = line && /at (-?\d+), (-?\d+)/.exec(line), p = m && { x: Number(m[1]), y: Number(m[2]) }, r = p ? raidAt(p) : undefined;
          if (r) by.get(r)!.said.add(line!.split(': ').slice(1).join(': ').slice(0, 60));
          if (p && /go and fight/.test(line!) && a.task && !a.task.duty && dist(a.task.to, p) <= 40) { /* it is in the fight tool for that place already */ }
          else if (p && /go and fight/.test(line!)) {
            out.calls++;
            if (r && agents.some((o) => o !== a && o.task?.raid === r)) by.get(r)!.more++;
            end(a);
            a.task = { to: p, ...(r ? { raid: r } : {}), from: clock.t, looked: -Infinity, quiet: 0, round: /do one round there/.test(line!) };
            a.freeAt = clock.t + NOTICE_S * 1000;
            if (r) { const u = by.get(r)!; u.sent.add(a.n); u.calledAt ??= clock.t; }
          } else if (p && / is over/.test(line!)) {
            if (/refill the turrets/.test(line!) && r) by.get(r)!.after = true;
            const stay = /When (\d+) min have passed/.exec(line!), refill = /go there now, before the next wave/.test(line!);
            if (a.task && (stay || refill || dist(a.task.to, p) <= 40)) end(a);
            if (stay || refill) {
              out[stay ? 'stays' : 'refills']++;
              a.task = { to: p, from: clock.t, looked: Infinity, quiet: 0, duty: stay ? 'stay' : 'refill', ...(stay ? { until: clock.t + Number(stay[1]) * 60_000 } : {}) };
            }
          }
        }
        const k = a.task;
        if (!k) continue;
        out.seconds++; if (k.duty) out.staySeconds++; else if (!c.enemies.length) out.empty++;
        if (c.enemies.length) k.met = true;
        if (k.raid) by.get(k.raid)!.seconds++;
        if (k.raid && dist(a.pos, k.to) <= SEES) by.get(k.raid)!.thereAt ??= clock.t;
        if (a.freeAt > clock.t) continue;
        const d = dist(a.pos, k.to);
        if (d > FAR && !k.duty && placeSeen && (!maySpare || await maySpare(a.n, k.to)) && clock.t - k.looked >= WAY_S * 1000) {
          k.looked = clock.t; a.freeAt = clock.t + MAP_S * 1000;
          const s = await see(k.to), no = s && (await placeSeen(a.n, k.to, s));
          if (no) { out.seconds += MAP_S; if (dist(a.pos, at(a.n)) < SEES) a.task = undefined; else end(a); } // seen before the first step: no trip
          continue;
        }
        if (d > STOP + 1 && !c.enemies.length) { const go = Math.min(WALK, d - STOP); a.pos = { x: a.pos.x + (k.to.x - a.pos.x) * go / d, y: a.pos.y + (k.to.y - a.pos.y) * go / d }; continue; }
        if (k.duty) { // there: the turrets are filled, then it stays or goes back
          if (!k.met) { k.met = true; a.freeAt = clock.t + FILL_S * 1000; await fill(a.n, k.to); }
          else if (clock.t >= (k.until ?? 0)) end(a);
          continue;
        }
        k.quiet = c.enemies.length ? 0 : k.quiet + 1;
        if (k.quiet <= QUIET_S) continue;
        if (k.round) { k.round = false; k.quiet = QUIET_S - FILL_S; out.rounds++; out.staySeconds += FILL_S; await fill(a.n, k.to); } // the round takes FILL_S more
        else end(a);
      }
    }
    return out;
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

if (import.meta.main) {
  const { values: v } = parseArgs({ options: { runtime: { type: 'string' }, game: { type: 'string', default: 'first' }, hours: { type: 'string', default: '6' }, until: { type: 'string' }, tree: { type: 'string' }, fog: { type: 'boolean', default: false }, list: { type: 'boolean', default: false } } });
  if (!v.runtime) throw new Error('--runtime takes the runtime directory with games/ and traces/');
  const rec = readRecords(path.resolve(v.runtime), v.game, Number(v.hours), v.until ? Number(v.until) : Infinity);
  const here = path.resolve(import.meta.dirname, '../../..'), trees = [...(v.tree?.split(',') ?? []).map((t) => path.resolve(t)), here];
  const withLoss = rec.raids.filter((r) => r.losses.length), names = trees.map((t) => (t === here ? 'this tree' : path.basename(t)));
  const real = { sent: rec.raids.reduce((n, r) => n + new Set(r.fights.map((f) => f.agent)).size, 0), seconds: rec.fights.reduce((n, f) => n + (f.to - f.from) / 1000, 0), empty: rec.fights.filter((f) => !f.met).reduce((n, f) => n + (f.to - f.from) / 1000, 0) };
  console.log(`${rec.raids.length} attacks in ${v.hours} h, ${withLoss.length} with a loss, ${Object.keys(rec.way).length} agents. Recorded: ${real.sent} agents fought, ${Math.round(real.seconds)} s in fight calls, ${Math.round(real.empty)} s of them without an enemy seen.\n`);
  const runs: Awaited<ReturnType<typeof replay>>[] = [];
  for (const t of trees) runs.push(await replay(t, rec, { fog: v.fog }));
  const row = (what: string, f: (r: (typeof runs)[number]) => string | number) => console.log(`| ${what} | ${runs.map(f).join(' | ')} |`);
  console.log(`| | ${names.join(' | ')} |\n| --- |${trees.map(() => ' --- |').join('')}`);
  const of = (r: (typeof runs)[number], raids: Raid[]) => raids.map((x) => ({ x, u: r.by.get(x)! }));
  const median = (l: number[]) => (l.length ? [...l].sort((a, b) => a - b)[Math.floor(l.length / 2)]! : '-');
  row('Agents sent', (r) => of(r, rec.raids).reduce((n, { u }) => n + u.sent.size, 0));
  row('of them while another was on it', (r) => of(r, rec.raids).reduce((n, { u }) => n + u.more, 0));
  row('Attacks that drew two or more at once', (r) => of(r, rec.raids).filter(({ u }) => u.more).length);
  row('Attacks that drew nobody', (r) => of(r, rec.raids).filter(({ u }) => !u.sent.size).length);
  row('Seconds away from work', (r) => r.seconds);
  row('of them with no enemy on the screen', (r) => r.empty);
  row('Calls that met no enemy (empty trips)', (r) => r.emptyTrips);
  row('Told to stay / to refill / to do a round', (r) => `${r.stays} / ${r.refills} / ${r.rounds}`);
  row('Seconds of that', (r) => r.staySeconds);
  row('Looks on the map', (r) => r.looks);
  row('With a loss: an agent sent', (r) => of(r, withLoss).filter(({ u }) => u.sent.size).length);
  row('With a loss: nobody sent, one goes there after', (r) => of(r, withLoss).filter(({ u }) => !u.sent.size && u.after).length);
  row('With a loss: nobody sent, nobody after', (r) => of(r, withLoss).filter(({ u }) => !u.sent.size && !u.after).length);
  row('With a loss: median s from the first loss to the call', (r) => median(of(r, withLoss).filter(({ u }) => u.calledAt).map(({ x, u }) => Math.round((u.calledAt! - x.losses[0]!.at) / 1000))));
  row('With a loss: an agent there while it went on', (r) => of(r, withLoss).filter(({ x, u }) => u.thereAt && u.thereAt <= Math.max(x.until, ...x.losses.map((l) => l.at))).length);
  row('Things that fell', (r) => of(r, withLoss).reduce((n, { u }) => n + u.withOne + u.alone, 0));
  row('of them with an agent there', (r) => of(r, withLoss).reduce((n, { u }) => n + u.withOne, 0));
  row('of them with nobody there', (r) => of(r, withLoss).reduce((n, { u }) => n + u.alone, 0));
  row('of them after the called one got there', (r) => of(r, withLoss).reduce((n, { x, u }) => n + (u.thereAt ? x.losses.filter((l) => l.at >= u.thereAt!).length : 0), 0));
  const none = of(runs.at(-1)!, withLoss).filter(({ u }) => !u.sent.size && !u.after);
  if (none.length) console.log(`\nWith a loss, nobody sent and nobody after, this tree:\n\n| Place | From | Fell after | Last loss before the next attack there | What was said |\n| --- | --- | --- | --- | --- |`);
  for (const { x, u } of none) {
    const next = rec.raids.find((r) => r.from > x.from && dist(r, x) <= 40);
    console.log(`| ${Math.round(x.x)}, ${Math.round(x.y)} | ${new Date(x.from).toISOString().slice(11, 19)} | ${Math.round((x.losses[0]!.at - x.from) / 1000)} s | ${next ? `${Math.round((next.from - x.losses.at(-1)!.at) / 1000)} s` : '-'} | ${[...u.said].join(' / ')} |`);
  }
  if (runs.length > 1) {
    const [old, now] = [runs[0]!, runs.at(-1)!];
    const late = withLoss.map((x) => ({ x, a: old.by.get(x)!, b: now.by.get(x)! })).filter(({ a, b }) => a.calledAt && (!b.calledAt || b.calledAt - a.calledAt > 3000));
    console.log(`\nWith a loss and answered later than by ${names[0]}, or by nobody at once: ${late.length}\n\n| Place | From | Lasted | Fell after | Nearest agent then | Called, ${names[0]} | Called, now | There, ${names[0]} | There, now | What was said |\n| --- | --- | --- | --- | --- | --- | --- | --- | --- |`);
    const s = (x: Raid, t?: number) => (t ? `${Math.round((t - x.from) / 1000)} s` : '-');
    for (const { x, a, b } of late) console.log(`| ${Math.round(x.x)}, ${Math.round(x.y)} | ${new Date(x.from).toISOString().slice(11, 19)} | ${s(x, Math.max(x.until, ...x.losses.map((l) => l.at)))} | ${s(x, x.losses[0]!.at)} | ${b.near ?? '-'} tiles | ${s(x, a.calledAt)} | ${s(x, b.calledAt)}${b.after ? ', repair after' : ''} | ${s(x, a.thereAt)} | ${s(x, b.thereAt)} | ${v.list ? [...b.said].join(' / ') : ''} |`);
  }
}
