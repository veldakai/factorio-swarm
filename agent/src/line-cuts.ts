// A cut line is the first loss of the team: a piece of pipe, belt or pole that is gone while the same line stands on both sides of it. Where a
// loss or a machine seen standing still gives a reason, one agent looks at the map there (rig/src/line-cuts.ts), at most once a minute, with free
// hands and no model call. With no reason one agent of the team looks each minute at the next piece of the base for ghosts of lines, so that a
// piece counts also when nobody saw it fall, or when the board wrote its place off as bare. The pieces go onto the list of losses with what stands still for them (Loss.cut): they rank
// before everything else (losses.ts), and the call that mends broken lines (losses-line.ts) sends one agent. The team hears one line.
import { loadGameData } from '../../rig/src/gamedata.ts';
import { ghostGaps, type GapGhost } from '../../rig/src/ghost-gaps.ts';
import { MAX_SPOTS, SHORT_OF, readCuts, type CutRead } from '../../rig/src/line-cuts.ts';
import { readCombat, type Combat } from '../../rig/src/combat.ts';
import type { Looks } from '../../rig/src/looks.ts';
import type { Memory } from '../../rig/src/memory.ts';
import type { Player } from '../../rig/src/player.ts';
import { underAttack } from '../../rig/src/routines/repair-area.ts';
import { screensOf } from '../../rig/src/seen.ts';
import type { Box, Pos } from '../../rig/src/senses.ts';
import type { Board, LossBook } from './board.ts';
import { cutLine, spotOf } from './cut-line.ts';
import { gapsTaken, nextPiece, rankGaps, takeGap } from './ghost-sweep.ts';
import { dist, isListed, knownStanding, type Cut, type Loss } from './losses.ts';
import { judgePlaces, TeamNests, type Marked } from './losses-nests.ts';
import { recentTrouble } from './self-defence.ts';
import { ToolRegistry, type ToolResult } from './tools.ts';

/** One agent looks at most this often, and a known cut is looked at again this often: is it still one? */
export const LOOK_MS = 3 * 60_000;
/** With a lost piece that nobody has looked at yet, this soon after the last look. */
export const NEW_LOSS_MS = 60_000;
/** A lost piece that cut nothing, a machine and a ghost looked at from there, and a cut that is left alone are looked at again after this. */
export const AGAIN_MS = 10 * 60_000;
/** A machine seen standing still this long ago is a reason to look (game ticks: 10 minutes). */
const STILL_TICKS = 36_000;
/** Machines of one kind this near each other stand still for one reason. */
const SAME_TILES = 24;
/** Half a side of the map looked at. */
const HALF_BOX = 192;
/** The base is looked over in squares of this side, each with a margin; one with fewer known buildings is no part of it. */
const PIECE_TILES = 320, PIECE_THINGS = 3;
/** What an agent took down itself is no cut for this long: it may be at work there. */
const REMOVED_MS = 10 * 60_000;
/** Whom the gap job gave a place has this long before anybody else is called there. */
const GAP_JOB_MS = 5 * 60_000;
/** The board and the memory are asked for a reason at most this often. */
const ASK_MS = 10_000;
/** A hit this near is an attack on this agent. */
const HERE_TILES = 40;
const KEPT_SPOTS = 12, HINT_MS = 300;

const kindOf = (name: string): string | undefined => (/transport-belt$/.test(name) ? 'transport-belt' : /underground-belt$/.test(name) ? 'underground-belt' : /splitter$/.test(name) ? 'splitter' : /electric-pole$|^substation$/.test(name) ? 'electric-pole' : /^(pipe|pipe-to-ground|pump|storage-tank)$/.test(name) ? name : undefined);

// ----- onto the list -----

const key = (p: { name: string } & Pos) => `${p.name}@${p.x},${p.y}`;
/** Puts a look's cuts onto the list of losses, takes the mark off what was looked at and cuts nothing, and returns the cuts nobody was told of. A cut that nothing works behind is none: an abandoned line has two ends too. */
export function noteCuts(book: LossBook, read: CutRead, judged: Pos[], busy: (parts: string[]) => number | undefined = () => undefined): Cut[] {
  const now = book.now, here = (p: Pos) => (l: Loss) => !l.done && dist(l, p) < 0.5, marked = new Set<Loss>(), fresh: Cut[] = [];
  for (const p of read.standing) for (const l of book.list.filter(here(p))) { l.done = true; l.closed = 'stands again'; }
  for (const c of read.cuts) {
    if (c.pieces.some((p) => !p.ghost && !book.list.some(here(p)) && book.removals.some((r) => dist(r, p) < 0.5 && now - r.at < REMOVED_MS))) continue;
    const known = c.pieces.map((p) => book.list.find(here(p))), old = (known.find((l) => l?.cut?.spots.length) ?? known.find((l) => l?.cut))?.cut;
    const seen = c.still.length ? c.still : c.full ?? [], last = !seen.length && old?.spots.length ? old : undefined; // what stood still for it keeps it a cut until it is built
    if (!seen.length && !c.first && !last) {
      for (const l of known) if (l?.cut && !(read.short && l.cut.first)) delete l.cut;
      continue;
    }
    const count = (l: { name: string }[]) => l.reduce<Record<string, number>>((n, x) => ({ ...n, [x.name]: (n[x.name] ?? 0) + 1 }), {});
    const mid = c.pieces.reduce((a, b) => (dist(b, centre(c.pieces)) < dist(a, centre(c.pieces)) ? b : a));
    const cut: Cut = { id: old?.id ?? key(c.pieces[0]!), line: c.line, x: mid.x, y: mid.y, gone: count(c.pieces), behind: last?.behind ?? count(seen), spots: last?.spots ?? seen.slice(0, KEPT_SPOTS).map(key), ...(c.what ?? last?.what ? { what: c.what ?? last?.what } : {}), ...(c.makes ?? last?.makes ? { makes: c.makes ?? last?.makes } : {}),
      ...((last ? last.full : !c.still.length && c.full) ? { full: true } : {}), ...(c.first ?? last?.first ? { first: true } : {}), since: Math.min(old?.since ?? now, ...known.flatMap((l) => (l ? [l.at] : []))), ...(old?.said ? { said: true } : {}) };
    const wait = busy(c.pieces.map(key));
    for (const [i, p] of c.pieces.entries()) {
      let l = known[i];
      if (!l) {
        book.list = book.list.filter((o) => !(o.done && dist(o, p) < 0.5));
        book.list.push((l = { name: p.name, kind: p.kind, x: p.x, y: p.y, tick: read.tick, at: now, near: true }));
      }
      l.direction ??= p.direction;
      if (p.underground) l.underground ??= p.underground;
      l.cut = cut; l.cutAt = now;
      delete l.lone; // needed however bare its place: it is judged like the others
      if (wait) l.callRest = Math.max(l.callRest ?? 0, wait);
      marked.add(l);
    }
    if (!cut.said && cut.spots.length) { cut.said = true; fresh.push(cut); }
  }
  // a line longer than one read follows says nothing about what it did not reach
  if (!read.short) for (const p of judged) for (const l of book.list.filter(here(p))) if (!marked.has(l)) delete l.cut;
  return fresh;
}
const centre = (l: Pos[]): Pos => ({ x: l.reduce((s, p) => s + p.x, 0) / l.length, y: l.reduce((s, p) => s + p.y, 0) / l.length });

// ----- the look -----

type Machine = { name?: string; type?: string; position?: Pos; status?: string };
const standsStill = (m: Machine): m is Machine & { name: string; position: Pos } => !!m.name && !!m.position && !!m.status && (SHORT_OF.includes(m.status) || (m.name === 'pumpjack' && m.status === 'full_output'));
/** The machines this agent saw standing still in the last minutes and has not seen working since, one for each kind and place. */
export function stillSeen(memory: Memory, tick: number): (Pos & { name: string })[] {
  const last = new Map<string, { tick: number; m: Machine }>();
  const take = (m: Machine | undefined, t: number) => { if (m?.name && m.position && m.status && (last.get(`${m.position.x},${m.position.y}`)?.tick ?? -1) <= t) last.set(`${m.position.x},${m.position.y}`, { tick: t, m }); };
  const zero = { tick: 0, wall: 0 };
  for (const k of memory.keys('at')) { const f = memory.recall<Machine>('at', k, zero)!; if (tick - f.tick <= STILL_TICKS) take(f.value, f.tick); }
  for (const f of screensOf(memory)) if (tick - f.tick <= STILL_TICKS) for (const e of (f.value?.entities ?? []) as Machine[]) take(e, f.tick);
  const out: (Pos & { name: string })[] = [];
  for (const { m } of [...last.values()].sort((a, b) => b.tick - a.tick)) if (standsStill(m) && !out.some((o) => o.name === m.name && dist(o, m.position) <= SAME_TILES)) out.push({ name: m.name, x: m.position.x, y: m.position.y });
  return out;
}

/** The middles of the squares in which the team has buildings. */
export function pieces(base: Pos[]): Pos[] {
  const n = new Map<string, number>();
  for (const p of base) { const k = `${Math.floor(p.x / PIECE_TILES)},${Math.floor(p.y / PIECE_TILES)}`; n.set(k, (n.get(k) ?? 0) + 1); }
  return [...n].filter(([, c]) => c >= PIECE_THINGS).map(([k]) => k).sort().map((k) => { const [x, y] = k.split(',').map(Number); return { x: (x! + 0.5) * PIECE_TILES, y: (y! + 0.5) * PIECE_TILES }; });
}

type Spot = Pos & { name: string; kind: string; direction?: number; underground?: string };
export type CutHands = {
  self(): Promise<{ position: Pos; tick: number; opened: string; cursor: unknown }>;
  combat(): Promise<Combat>;
  /** Opens the map over the box, reads the ghosts of lines there and then the lines, from the spots, the starts and what `more` picks of the ghosts, and closes it. */
  look(box: Box, spots: Spot[], starts: Pos[], more: (ghosts: GapGhost[]) => Spot[]): Promise<CutRead | undefined>;
};
export const cutHandsOf = (h: Pick<Player, 'self' | 'bridge' | 'name' | 'closeMap'> & { looks: Pick<Looks, 'map'> }): CutHands => ({
  self: () => h.self(), combat: () => readCombat(h.bridge, h.name),
  look: async (box, spots, starts, more) => {
    try {
      const m = await h.looks.map(box, { refresh: true, keepOpen: true });
      return m.ok ? await readCuts(h.bridge, h.name, { box: m.value.rect, spots: [...spots, ...more(await ghostGaps(h.bridge, h.name, m.value.rect))], starts }) : undefined;
    } finally { await h.closeMap(); }
  },
});

export type CutLookOptions = {
  agent: string; hands: CutHands; memory: Memory; board: Pick<Board, 'dir' | 'losses' | 'message'> & { surface?: string };
  trouble?: () => boolean; now?: () => number;
  /** For the trace. */ failed?: (error: string) => void;
};
export function cutLook(o: CutLookOptions): { /** Between two steps, the hands free: looks when there is a reason and it is due. */ step(): Promise<void>; /** The agent is on another surface. */ moved(): void } {
  const now = o.now ?? Date.now, trouble = o.trouble ?? recentTrouble;
  let looked = -Infinity, asked = -Infinity, trips = 0, looks = 0;
  const rested = new Map<string, number>(); // machines and ghosts looked at from: when
  const rests = (k: string) => now() - (rested.get(k) ?? -Infinity) < AGAIN_MS;
  // also what the board counts as lone: a line cut at a bare place stops what stands elsewhere
  const due = (l: Marked, t: number) => !l.done && !!kindOf(l.name) && t - (l.cutAt ?? -Infinity) >= (l.cut && !l.leave ? LOOK_MS : AGAIN_MS);
  const step = async (): Promise<void> => {
    if (now() - looked < NEW_LOSS_MS || now() - asked < ASK_MS || trouble()) return;
    asked = now();
    const trip = trips, me = await o.hands.self();
    const lost = await o.board.losses(o.agent, (b) => ({ due: b.list.some((l) => due(l, b.now)), unseen: b.list.some((l: Marked) => due(l, b.now) && l.cutAt === undefined), behind: b.list.flatMap((l) => (l.cut && !l.done ? l.cut.spots.map(spotOf) : [])), base: [...b.anchors, ...(b.works ?? []), ...b.list].map(({ x, y }) => ({ x, y })) }), { read: true });
    if (!lost.unseen && now() - looked < LOOK_MS) return;
    const starts = stillSeen(o.memory, me.tick).filter((m) => !rests(key(m)) && !lost.behind.some((p) => dist(p, m) < 1));
    if (me.opened !== 'none' || me.cursor) return;
    const combat = await o.hands.combat();
    // no map before the eyes while biters are here; a fight at another end of the base holds nothing up
    if (underAttack({ ...combat, alerts: combat.alerts.filter((a) => dist(a, me.position) <= HERE_TILES) })) return;
    // taken up under the lock: a teammate that asks now finds them looked at
    let first: Pos | undefined;
    const near = (p: Pos) => Math.max(Math.abs(p.x - first!.x), Math.abs(p.y - first!.y)) < HALF_BOX;
    const over = (looks + 1) % 3 === 0; // a cut nobody can mend does not keep the rest of the base from being looked over
    const spots: Spot[] = !lost.due || over ? [] : await o.board.losses(o.agent, (b) => {
      const l = b.list.filter((x) => due(x, b.now)).sort((x, y) => Number(!!y.cut) - Number(!!x.cut) || dist(x, me.position) - dist(y, me.position));
      first = l[0];
      const mine = first ? l.filter(near).slice(0, MAX_SPOTS - 10) : [];
      for (const x of mine) x.cutAt = b.now;
      return mine.map(({ name, kind, x, y, direction, underground }) => ({ name, kind, x, y, ...(direction === undefined ? {} : { direction }), ...(underground ? { underground } : {}) }));
    });
    if (!over) first ??= starts[0];
    if (!first) { // no reason: the next piece of the base, one a minute for the team
      const all = pieces([...lost.base, ...knownStanding(o.memory)]), i = await nextPiece(o.board.dir, all.length, now(), NEW_LOSS_MS);
      if (i === undefined) { if (over) looks++; return; }
      first = all[i]!;
    }
    looked = now(); looks++;
    const from = starts.filter(near).slice(0, 6);
    for (const m of from) rested.set(key(m), now());
    /** The ghosts of small gaps; a big group is a drawing. */
    const more = (ghosts: GapGhost[]): Spot[] => {
      const out = rankGaps(ghosts).flatMap((g) => g.parts.map((p): Spot => { const name = p.slice(0, p.indexOf('@')); return { name, kind: kindOf(name) ?? '', ...spotOf(p) }; }))
        .filter((s) => s.kind && !rests(key(s)) && !spots.some((x) => dist(x, s) < 0.5)).slice(0, MAX_SPOTS - spots.length);
      for (const s of out) rested.set(key(s), now());
      return out;
    };
    const read = await o.hands.look({ left_top: { x: first.x - HALF_BOX, y: first.y - HALF_BOX }, right_bottom: { x: first.x + HALF_BOX, y: first.y + HALF_BOX } }, spots, from, more);
    if (!read || trip !== trips || (o.board.surface !== undefined && read.surface !== o.board.surface)) return;
    const taken = gapsTaken(o.board.dir);
    const { fresh, parts } = await o.board.losses(o.agent, (b) => {
      const cuts = noteCuts(b, read, spots, (parts) => { const t = taken.find((x) => x.by !== CUT_BY && x.parts.some((p) => parts.includes(p)) && now() - x.at < GAP_JOB_MS); return t && t.at + GAP_JOB_MS; });
      judgePlaces(b, new TeamNests(o.board.dir, o.board.surface).list()); // before anybody can be called: what lies near a nest is left alone
      const cut = (b.list as Marked[]).filter((l) => l.cut && !l.done);
      return { fresh: cuts.map((c) => ({ cut: c, leave: cut.find((l) => l.cut === c && l.leave)?.leave?.why })), parts: read.cuts.flatMap((c) => c.pieces).filter((p) => cut.some((l) => dist(l, p) < 0.5)).map(key) };
    });
    // the gap job leaves these places to the call for broken lines
    if (parts.length) await takeGap(o.board.dir, parts, CUT_BY, now());
    for (const f of fresh) await o.board.message(o.agent, 'all', cutLine(f.cut, now(), f.leave), read.tick, true);
  };
  return { step: () => step().catch((e) => { o.failed?.(String((e as Error)?.message ?? e).slice(0, 300)); }), moved: () => { trips++; rested.clear(); } };
}
const CUT_BY = 'a cut line';

// ----- at the machine -----

const LOOKS_AT = new Set(['look_at', 'open_entity', 'read_opened']);
type Shown = Machine & { recipe?: string; contents?: unknown };
/** The known cut that a machine standing still waits behind, or behind which what it lacks is made. */
export function cutBehind(list: Loss[], m: Shown, now: number, ingredients: (recipe: string) => string[] = (r) => loadGameData().recipes[r]?.ingredients.map((i) => i.name) ?? []): string | undefined {
  if (!m.status || !m.position || !(SHORT_OF.includes(m.status) || m.status === 'no_power' || m.status === 'full_output')) return undefined;
  const open = (list as Marked[]).filter((l) => l.cut && isListed(l)), spot = `${m.position.x},${m.position.y}`;
  const own = open.find((l) => l.cut!.spots.some((s) => s.endsWith(`@${spot}`)));
  if (own) return cutLine(own.cut!, now, own.leave?.why);
  if (!SHORT_OF.includes(m.status) || !m.recipe) return undefined;
  const has = JSON.stringify(m.contents ?? ''), lacks = ingredients(m.recipe).filter((i) => !has.includes(`"${i}"`));
  for (const l of open) {
    const lack = lacks.find((i) => l.cut!.makes?.includes(i) || (l.cut!.what === i && l.cut!.spots.length && !l.cut!.full));
    if (lack) return `It lacks ${lack}${l.cut!.what === lack ? '' : ', made by what stands behind a cut'}. ${cutLine(l.cut!, now, l.leave?.why)}`;
  }
  return undefined;
}

/** The same tools; the answer about a machine that lacks something names the known cut in its line as cut_line. */
export function namesCuts(reg: ToolRegistry, team?: { board: Pick<Board, 'losses'>; agent: string }): ToolRegistry {
  if (!team) return reg;
  const out = new ToolRegistry();
  for (const { name } of reg.specs()) {
    const tool = reg.get(name)!;
    out.add(!LOOKS_AT.has(name) ? tool : { ...tool, async run(h, i, ctx): Promise<ToolResult> {
      const r = await tool.run(h, i, ctx), m = (r.opened ?? r) as Shown;
      if (!r.ok || !m.status || !m.position) return r;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<undefined>((done) => { timer = setTimeout(() => done(undefined), HINT_MS); });
      try {
        const cut = await Promise.race([team.board.losses(team.agent, (b) => cutBehind(b.list, m, b.now), { read: true }), late]);
        return cut ? { ...r, cut_line: cut } : r;
      } catch { return r; } finally { clearTimeout(timer); } // the look's own answer stands
    } });
  }
  return out;
}
