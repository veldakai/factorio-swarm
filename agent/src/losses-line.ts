// A broken line stops everything behind it: belts, undergrounds, splitters, pipes, pumps, poles, drills, pumpjacks and inserters that
// biters took are mended at once. As soon as the attack there is over (or its turrets hold) the nearest agent that is not fighting is
// called (one with an open urgent order, or whose order leads it elsewhere, only to a line near it, unless the line stops machines and has
// stood for PRESS_MS with no free agent on it); its running tool ends, coded steps craft the parts, walk there and build, with no model call, and
// one line tells the model what was done. Its order goes on. What still stands broken after STANDS_MS is said once in the game chat.
// A place a walk was refused for (nest, no way) is closed to all for a while, and calls that cut a tool and mend nothing are capped for the team.
// Nobody is called out of a rocket launch or a platform job (UNCUT), and nobody builds where biters are: the call is given back.
import fs from 'node:fs';
import path from 'node:path';
import { stoppable, type StopHands } from '../../rig/src/cancel.ts';
import { richLine } from '../../rig/src/chat-text.ts';
import type { Combat } from '../../rig/src/combat.ts';
import { shortfall } from '../../rig/src/craft-why.ts';
import { loadGameData } from '../../rig/src/gamedata.ts';
import { HOME } from '../../rig/src/place.ts';
import type { Pos } from '../../rig/src/senses.ts';
import type { Board, LossBook } from './board.ts';
import { CHEST_TICKS, teamChests, type Chest } from './chests.ts';
import { cutLine } from './cut-line.ts';
import { COVER_TILES, goClear, TeamNests } from './losses-nests.ts';
import { byRobots, dist, groups, hold, HOT_TILES, isHeldBack, isListed, lineRank, lossLines, ofLine, planOf, release, type Crew, type Loss, type Worker } from './losses.ts';
import { buildBack, underAttack, type BuildBack } from './rebuild.ts';
import { canFight, nestsFor, turrets as guarding } from './walk-nests.ts';
import { ToolRegistry, type Hands, type Tool } from './tools.ts';
import { ROBOT_WAIT_MS, robotsHave } from './robots-wait.ts';
import { driveTool } from './drive-tool.ts';
import { offWay, seenMobs } from '../../rig/src/refuge.ts';
import { nestReach, SEEN_TILES } from '../../rig/src/safe-route.ts';
import { anyDistance, LEASH_ORDER_TILES, LEASH_TILES, nestBar, tripLimit } from './trips.ts';
import { TURRETS_HOLD, TURRET_TILES } from './under-fire.ts';

/** The attack counts as over this long after the last loss, hit or biter seen near the place. */
export const CALL_QUIET_MS = 15_000;
/** With this many loaded turrets standing this near, hits and biters do not count: the turrets hold. */
export { TURRETS_HOLD, TURRET_TILES };
/** The nearest agent is called first; when it takes no notice, after each such time the next nearest may go too. */
export const NEXT_AGENT_MS = 15_000;
/** Pauses after a call that mended nothing: the first, the second and so on. After the last one the place is left to the rebuild job. */
export const CALL_RESTS_MS = [15, 60, 300].map((s) => s * 1000);
/** Rests of a place whose call was given back for an attack there: at most five calls in an hour. */
export const HOT_RESTS_MS = [...CALL_RESTS_MS, 15 * 60_000, 45 * 60_000];
/** A cut line that stops machines (lineRank under 0) and has stood this long may also call an agent that its orders hold elsewhere. */
export const PRESS_MS = 90_000;
/** One agent is called out of its work this often in CALLS_MS; a line that stops machines now (lineRank under 0) is not counted out. */
export const CALLS_MAX = 3;
export const CALLS_MS = 10 * 60_000;
/** What an agent found out about a place counts this long. */
export const FIT_MS = 60_000;
/** An agent looks at its bag, the chests and the screen for this at most this often; a place new in between is judged by that look. */
export const SURVEY_MS = 30_000;
/** A place nobody can mend is named to a model this often at most. */
export const LEFT_SAY_MS = 10 * 60_000;
/** Still broken after this long: a line in the game chat, once. */
export const STANDS_MS = 3 * 60_000;
/** Places one chat line names. */
const SAID_PLACES = 3;
/** A far call that ran out before the line stood, but got this much nearer, keeps its hold: the same agent goes on, so often per cut. */
export const NEARER_TILES = 100, CALLS_ON_MAX = 4;
/** A connected agent within this of a cut keeps it for KEEP_NEAR_MS: nobody farther off is called in that time. */
export const KEEP_NEAR_TILES = 80, KEEP_NEAR_MS = 5 * 60_000;
/** A walk refused or failed for a nest or for want of a way closes the place for every agent this long, with every cut within CLOSED_TILES. */
export const NO_WAY_MS = 30 * 60_000, CLOSED_TILES = 60;
/** At most this many calls in CUTS_MS, for the whole team, cut a tool and mend nothing. */
export const CUTS_MAX = 6, CUTS_MS = 60 * 60_000;
/**
 * The texts of a refused or failed walk (trips.ts nestBar, losses-nests.ts goClear, rig/src/player.ts), each pinned by a test. place: it
 * is the place that is bad for anybody. own: the walker's trouble, which closes nothing, unless the walk also found no way that keeps off
 * the nests (ownNest). at: where the nest named lies.
 */
export const WALK_TEXTS = {
  place: /(?:spawner|worm|nest|place) at -?\d|no way|no path/i,
  own: /stuck|enclosed|walled in|a body in its way/i,
  ownNest: /; no way there keeps /,
  at: /(?:spawner|worm|nest|place) at (-?\d+), ?(-?\d+)/i,
};
/** trips.ts barred: the one refusal that hangs on the remembered nests. */
const BY_NESTS = /; missing for that: /;

/** Beside the board, read and written only under its lock, so the whole team and a restarted agent see the same. */
type Calls = { /** Calls that cut a tool (failed: and ended without a mend) or may still do so. */ cuts: { by: string; at: number; failed?: boolean }[]; /** When the cap was last said. */ said?: number; shut: (Pos & { until: number; surface: string })[] };
const callsFile = (dir: string) => path.join(dir, 'line-calls.json');
function readCalls(dir: string, now: number): Calls {
  let c: Partial<Calls> = {};
  try { c = (JSON.parse(fs.readFileSync(callsFile(dir), 'utf8')) as Partial<Calls> | null) ?? {}; } catch { /* missing or damaged: starts empty */ }
  const cuts = Array.isArray(c.cuts) ? c.cuts : [], shut = Array.isArray(c.shut) ? c.shut : [];
  return { said: c.said, cuts: cuts.filter((x) => now - x.at < CUTS_MS), shut: shut.filter((x) => x.until > now) };
}
function writeCalls(dir: string, c: Calls): void {
  const tmp = `${callsFile(dir)}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(c));
  fs.renameSync(tmp, callsFile(dir));
}
/** Rests every open line near a closed place until it opens again, also one that fell since. */
function close(book: Book, shut: Calls['shut']): void {
  for (const l of book.list) for (const s of shut) {
    if (l.done || !ofLine(l) || dist(l, s) > CLOSED_TILES) continue;
    l.callRest = Math.max(l.callRest ?? 0, s.until);
    if (l.call && !l.running) release(l);
  }
}
const middle = (g: Loss[]): Pos => ({ x: g.reduce((s, l) => s + l.x, 0) / g.length, y: g.reduce((s, l) => s + l.y, 0) / g.length });
/** A coded call: inside the loop's own limit for what runs before a model step (90 s). */
export const MEND_MS = 75_000;
const NEAR_TILES = 6;
/** Tools a call never cuts, and during which nobody is called: a half-done launch or platform costs more than a belt that waits. */
export const UNCUT = new Set(['launch_rocket', 'platform_build', 'orbital_drop', 'pad_request', 'ship_request', 'ship_wait', 'silo_auto', 'artillery_auto', 'turret_targets', 'chest_request', 'mall_cell', 'platform_go', 'drive_to', 'kill_demolisher', 'laser_strike', 'artillery_aim']);
/** After a dry run of launch_rocket that went well the real call is awaited this long. */
export const LAUNCH_NEXT_MS = 3 * 60_000;
/** Parts that cannot be crafted are fetched from a chest this near, or one that makes the way there at most ON_WAY_TILES longer. */
export const FETCH_TILES = 60;
export const ON_WAY_TILES = 15;
const NO_ARMS = 'cannot fight (no heavy armour with a loaded gun)';
// An agent with NO_ARMS is still called where turrets cover the line (survey).
/** Chests tried for one kind of part: what a chest holds is known from an earlier look. */
const CHEST_TRIES = 2;

type Book = LossBook & Crew;
const open = (book: Book, l: Loss): boolean => isListed(l) && ofLine(l) && !isHeldBack(l, book.now);
const at = (p: Pos): string => `${Math.round(p.x)}, ${Math.round(p.y)}`;
const away = (g: Loss[], p: Pos): number => Math.min(...g.map((l) => dist(l, p)));

/** Since when somebody may go there; Infinity while the attack goes on. */
export function readyAt(book: Book, g: Loss[]): number {
  const near = (p: Pos, tiles: number) => away(g, p) <= tiles;
  const fell = Math.max(...g.map((l) => l.at), ...book.list.filter((l) => !l.done && near(l, TURRET_TILES)).map((l) => l.at));
  const holds = book.turrets.filter((t) => !t.dead && t.ammo > 0 && near(t, TURRET_TILES) && !book.list.some((l) => !l.done && dist(l, t) < 0.5)).length >= TURRETS_HOLD;
  const hit = holds ? 0 : Math.max(0, ...book.hot.filter((h) => near(h, HOT_TILES)).map((h) => h.at));
  const at = Math.max(fell, hit) + CALL_QUIET_MS;
  return at <= book.now ? at : Infinity;
}

/**
 * Whether its orders let it go there: always to a line within LEASH_ORDER_TILES and to one an order names. Farther off not when its orders
 * hold it (an urgent one until reported, any one of the lead or owner for an hour), nor when an order names a nearer place, nor past
 * what a coded trip goes (trips.ts). The last two do not hold back a pressing call, which has no distance limit.
 */
const reach = (book: Book, w: Worker, g: Loss[], press = false): boolean => {
  const far = away(g, w);
  if (far <= LEASH_ORDER_TILES || g.some((l) => book.ordered?.(w.name, l))) return true;
  if (w.holds || w.named?.some((p) => dist(w, p) < far)) return false;
  return press || g.some((l) => far <= tripLimit(w, l, w.named ?? []));
};

const pressing = (book: Book, g: Loss[]): boolean => Math.min(...g.map(lineRank)) < 0 && book.now - Math.min(...g.map((l) => l.at)) >= PRESS_MS;

/** Who may be called at all: not fighting, not at a tool of UNCUT, not holding the combat role, at no other broken line, and not building now. */
const fit = (book: Book, w: Worker): boolean => !w.fighting && !w.busy && !w.role && !book.absent(w.name) && !book.list.some((l) => !l.done && l.by === w.name && (l.call || l.running));

const lately = (book: Book, at: number | undefined): boolean => at !== undefined && book.now - at < FIT_MS;
/** It found lately that it cannot mend this group now, or it was called often enough. */
const unfit = (book: Book, g: Loss[], name: string): boolean => g.some((l) => (l.fits?.[name]?.no !== undefined && lately(book, l.fits[name]!.at)) || lately(book, l.rested?.[name]));
/** A group this agent may be called for, once the attack there is over: nothing rests it and nobody else has it. */
const callable = (book: Book, g: Loss[], agent: string): boolean => g.every((l) => !byRobots(l, book.now) && (l.callRest ?? 0) <= book.now && (l.calls ?? 0) <= CALL_RESTS_MS.length && (!l.by || l.by === agent || book.absent(l.by)));

/** The broken line this agent mends now, reserved for it; undefined when it is somebody else's or nothing is due. */
export function callFor(book: Book, agent: string): Loss[] | undefined {
  const mine = book.list.filter((l) => l.by === agent && l.call && !l.done);
  if (mine.length) {
    const me = book.who?.find((w) => w.name === agent);
    if (mine.some((l) => l.running) || (me && !me.fighting && !me.busy && !me.role && (pressing(book, mine) || reach(book, me, mine)) && !unfit(book, mine, agent))) return mine;
    mine.forEach(release); // held up: the next one goes
    return undefined;
  }
  if (book.list.some((l) => !l.done && l.by === agent && l.running)) return undefined;
  const due = groups(book.list.filter((l) => open(book, l)))
    .filter((g) => callable(book, g, agent))
    .sort((a, b) => Math.min(...a.map(lineRank)) - Math.min(...b.map(lineRank)) || b.length - a.length);
  const taken = new Set<string>(); // the nearest goes to the first place, the next place is for somebody else
  for (const g of due) {
    const from = readyAt(book, g);
    if (from === Infinity) continue;
    // an urgent order sends somebody to this very place: nobody else, unless it still stands broken after STANDS_MS
    if (book.now - from < STANDS_MS && book.who?.some((w) => w.urgent && g.some((l) => book.ordered?.(w.name, l)))) continue;
    const failed = (w: Worker) => Number(g.some((l) => l.callFailed?.includes(w.name)));
    const elsewhere = (w: Worker) => Number(w.attacks.some((a) => away(g, a) > HOT_TILES)); // called to an attack at another place
    const close = (w: Worker) => away(g, w) <= KEEP_NEAR_TILES;
    const kept = book.now - Math.min(...g.map((l) => l.at)) < KEEP_NEAR_MS && !!book.who?.some(close);
    const able = (book.who ?? []).filter((w) => (!kept || close(w)) && fit(book, w) && !taken.has(w.name) && !unfit(book, g, w.name))
      .sort((a, b) => failed(a) - failed(b) || elsewhere(a) - elsewhere(b) || away(g, a) - away(g, b) || a.name.localeCompare(b.name));
    const press = pressing(book, g), order = able.filter((w) => reach(book, w, g, press));
    // the free ones have their turns first; then the nearest of those held elsewhere, an unheld one before a held one, and no other
    if (press) order.push(...able.filter((w) => !order.includes(w)).sort((a, b) => Number(!!a.holds) - Number(!!b.holds)).slice(0, 1));
    const turn = order.findIndex((w) => w.name === agent), since = book.now - Math.max(from, ...g.map((l) => Math.max(l.callRest ?? 0, l.robots?.fell === l.at ? l.robots.until : 0)));
    if (turn >= 0 && since >= turn * NEXT_AGENT_MS) {
      for (const l of book.list) if (l.by === agent) release(l); // a rebuild job of its own waits: anybody may take it
      for (const l of g) { hold(l, agent, book.now); l.call = true; }
      return g;
    }
    if (order[0]) taken.add(order[0].name);
  }
  return undefined;
}

/**
 * Places no agent here can mend now, by what each found out (lineMender's survey): left to the rebuild job, and named once in
 * LEFT_SAY_MS. Marks what it names.
 */
export function leftToRebuild(book: Book): string[] {
  const here = (book.who ?? []).filter((w) => !book.absent(w.name)), lines: string[] = [];
  if (!here.length) return lines;
  for (const g of groups(book.list.filter((l) => open(book, l)))) {
    if (g.some((l) => l.running || byRobots(l, book.now) || (l.leftSaid !== undefined && book.now - l.leftSaid < LEFT_SAY_MS)) || readyAt(book, g) === Infinity) continue;
    if (!here.every((w) => unfit(book, g, w.name))) continue;
    const found = here.flatMap((w) => g.map((l) => l.fits?.[w.name]).find((f) => f?.no !== undefined && lately(book, f.at)) ?? []);
    for (const l of g) l.leftSaid = book.now;
    const x = Math.round(g.reduce((s, l) => s + l.x, 0) / g.length), y = Math.round(g.reduce((s, l) => s + l.y, 0) / g.length);
    const why = (found.find((f) => f.missing) ?? found[0])?.no ?? `each was called out ${CALLS_MAX} times in ${CALLS_MS / 60_000} minutes`;
    lines.push(`A broken line at ${x}, ${y} (${lossLines(g).join('; ')}) is left to the rebuild job: no agent can mend it now (${why}). Nobody is called for it.`);
  }
  return lines;
}

/** What still stands broken STANDS_MS after it fell and was not said yet; nothing that is being built now. */
export const overdue = (book: Book): Loss[][] => groups(book.list.filter((l) => isListed(l) && ofLine(l)))
  .filter((g) => !g.some((l) => l.said || l.running) && book.now - Math.min(...g.map((l) => l.at)) >= STANDS_MS);

const PLAIN: Record<string, string> = { 'pipe-to-ground': 'underground pipe' };
/** The chat line, in plain words with the places. */
export function overdueLine(late: Loss[][], surface: string = HOME): string {
  const places = late.map((g) => ({ surface, x: Math.round(g.reduce((s, l) => s + l.x, 0) / g.length), y: Math.round(g.reduce((s, l) => s + l.y, 0) / g.length) }));
  const what = (g: Loss[]) => {
    const n = new Map<string, number>();
    for (const l of g) n.set(l.name, (n.get(l.name) ?? 0) + 1);
    return [...n].map(([name, c]) => `${c} ${PLAIN[name] ?? name.replace(/-/g, ' ')}${c > 1 ? 's' : ''}`).join(', ');
  };
  return richLine(`Broken by biters and still not mended after ${STANDS_MS / 60_000} minutes: ${late.map((g, i) => `${what(g)} at {${i + 1}}`).join('; ')}.`, { places });
}

export type LineMenderOptions = {
  board: Board; agent: string; hands: Hands;
  /** Reads the losses again: the places are on the screen now. */
  fresh?: () => Promise<void>;
  /** Says a line in the game chat. */
  say: (line: string) => Promise<unknown>;
  /** Biters near the agent, or an urgent order that came in: the call ends. */
  stop?: () => Promise<'alarm' | 'takeover' | undefined>;
  /** After an alarm: the fight. */
  defend?: () => Promise<unknown>;
  build?: BuildBack['build'];
  /** Takes the agent's car to a place; default drive_to. Fails without a car, and the walk follows. */
  drive?: (to: Pos) => Promise<unknown>;
  /** Why no coded walk goes to a place now (trips.ts barred, without opening the map). */
  barred?: (to: Pos, seen?: Combat) => Promise<string | undefined>;
  now?: () => number;
  /** For the trace. */
  done?: (r: { what: string; ok: boolean; seconds: number; result: string }) => void;
};

/** The nearest chest known to hold n of an item, within FETCH_TILES or on the way; no chest that feeds something. */
export function chestFor(chests: Chest[], item: string, n: number, me: Pos, to: Pos, tick: number): Chest | undefined {
  return chests.filter((c) => !c.feeds && tick - c.tick <= CHEST_TICKS && (c.items[item] ?? 0) >= n
    && (dist(me, c) <= FETCH_TILES || dist(me, c) + dist(c, to) - dist(me, to) <= ON_WAY_TILES)).sort((a, b) => dist(me, a) - dist(me, b))[0];
}

/**
 * Whether any piece of the group can be had, by the rule of the call itself (go below): only one with nothing to build is no use.
 * from: the chests it takes when nothing is carried or can be crafted. no: what is missing.
 */
function supply(g: Loss[], bag: Map<string, number>, chest: (item: string, n: number) => Chest | undefined): { from: Chest[]; no?: string } {
  const need = new Map<string, number>();
  for (const l of g) need.set(l.name, (need.get(l.name) ?? 0) + 1);
  const { recipes } = loadGameData();
  const made = (name: string, amount: number) => !!recipes[name]
    && !shortfall({ ...recipes, '#need': { name: '#need', categories: [], time: 0, results: [], ingredients: [{ name, amount }] } }, '#need', 1, bag, new Set(['crafting'])).short.length;
  if ([...need].some(([name, n]) => (bag.get(name) ?? 0) > 0 || made(name, n))) return { from: [] };
  const from = [...need].flatMap(([name, n]) => chest(name, n) ?? []);
  return from.length ? { from } : { from, no: [...need].map(([name, n]) => `${n} ${name}`).join(', ') };
}

export function lineMender(o: LineMenderOptions) {
  let called = false, late = false, calledAt: Pos | undefined;
  /** One tool call was cut for the call since the last step(): the others of that model step run. */
  let cutDone = false;
  /** This call's entry among the team's cuts (its time); cost: a tool was cut for it; mayCut: the team's cap leaves room for that. */
  let mine: number | undefined, cost = false, mayCut = false;
  /** The last look of survey(), and when it was made. */
  let surveyed = -Infinity, seen: { me: Awaited<ReturnType<Hands['self']>>; chests: Chest[]; bag: Map<string, number> | undefined; combat: Combat | undefined } | undefined;
  /** When this agent was called out, in the last CALLS_MS; a restart begins with none. */
  let calls: number[] = [];
  /** By cut: the far calls of this agent that were continued; a restart begins with none. */
  const wentOn = new Map<string, number>();
  const left: string[] = [];
  const { board, agent, hands: h, now = Date.now } = o;
  let uncut = 0, launchUntil = -Infinity;
  const busy = (): boolean => uncut > 0 || now() < launchUntil;
  /** Said on the board why a line is left, since this agent last could fight. */
  let toldUnarmed = false;
  /** Under the board's lock: the call is over. Its entry stays only when it cut a tool and mended nothing. */
  const settle = (c: Calls, mended: boolean): void => {
    const i = c.cuts.findIndex((x) => x.by === agent && x.at === mine);
    if (i >= 0) { if (cost && !mended) c.cuts[i]!.failed = true; else c.cuts.splice(i, 1); }
    mine = undefined; cost = false; mayCut = false;
  };
  /** Held up by something more important: the call is anybody's again. */
  const drop = async (): Promise<void> => {
    if (!called) return;
    called = false;
    await board.losses(agent, (book) => { for (const l of book.list) if (l.by === agent && l.call && !l.running) release(l); }).catch(() => {});
  };
  const keep = (tool: Tool): Tool => (!UNCUT.has(tool.name) ? tool : { ...tool, run: async (hands, input, ctx) => {
    let on = true;
    const end = () => { if (on) { on = false; uncut--; } }; // a call that was given up may never return
    uncut++;
    ctx?.signal.addEventListener('abort', end, { once: true });
    void drop();
    if (tool.name === 'launch_rocket') launchUntil = -Infinity;
    try {
      const r = await tool.run(hands, input, ctx);
      if (tool.name === 'launch_rocket' && input.dry_run === true && r.ok) launchUntil = now() + LAUNCH_NEXT_MS;
      return r;
    } finally { end(); ctx?.signal.removeEventListener('abort', end); }
  } });

  /** What of the losses' place is under attack now, by what is on the screen and the alerts; the losses' own times are the call's business. */
  const attacked = async (g: Loss[]): Promise<string | undefined> => underAttack(await h.looks.combat(), g, Infinity)?.split('. ')[0];

  /** Takes from chests what could be neither carried nor crafted; what it got leaves the list. */
  const fetch = async (lacking: Record<string, number>, to: Pos, walk: (p: Pos, tiles: number) => Promise<{ ok: boolean }>, signal: AbortSignal): Promise<void> => {
    for (const item of Object.keys(lacking)) for (let i = 0; i < CHEST_TRIES && lacking[item] && !signal.aborted; i++) {
      const { tick, position } = await h.self();
      const c = chestFor(await teamChests(board, agent, h.looks.memory, tick), item, lacking[item], position, to, tick);
      if (!c || !(await walk(c, 4)).ok) break;
      const chest = { name: c.name, position: { x: c.x, y: c.y } }, r = await h.takeFrom(chest, item, { count: lacking[item] });
      const got = (r as { taken?: Record<string, number> }).taken?.[item] ?? 0;
      lacking[item] -= got;
      if (lacking[item]! <= 0) delete lacking[item];
      h.looks.changed('inventory');
      await h.looks.at(chest, { refresh: true }).catch(() => {}); // what is left in it, for the team
    }
  };

  /** st.hot: the place is under attack, nothing was built. st.walking: the watch looks out for that. */
  const mend = async (g: Loss[], signal: AbortSignal, st: { hot?: string; walking?: boolean; far?: boolean }): Promise<Awaited<ReturnType<typeof buildBack>>> => {
    const centre = { x: g.reduce((s, l) => s + l.x, 0) / g.length, y: g.reduce((s, l) => s + l.y, 0) / g.length };
    const near = g.reduce((a, b) => (dist(b, centre) < dist(a, centre) ? b : a));
    const quiet = async (): Promise<string | undefined> => (st.hot = await attacked(g));
    const drive = o.drive ?? ((to: Pos) => driveTool(() => async () => undefined).run(h, { x: to.x, y: to.y, dry_run: false }));
    const going = async (p: Pos, tiles: number) => {
      // farther than a coded trip goes: by car when there is one (drive_to says so when not)
      if (st.far && dist((await h.self()).position, p) > LEASH_TILES) await drive(p);
      st.walking = true;
      try {
        // round the nests the team knows; the walk itself keeps clear of them only when it is long and has the time
        const walk = async () => {
          const why = await goClear(h, (await h.self()).position, p, new TeamNests(board.dir, board.surface).list(), signal);
          // on a pressing call a way the remembered nests block is left to the walk, which looks at them on the map first
          return why && !(st.far && why.startsWith('no way there keeps clear')) ? { ok: false as const, reason: why } : h.walkTo({ x: p.x, y: p.y }, tiles, MEND_MS - 25_000);
        };
        return await (st.far ? anyDistance(walk) : walk()); // the way points may lie as far off as the line
      } finally { st.walking = false; }
    };
    if (await quiet()) return { ok: false, reason: st.hot! };
    const walk = async (): Promise<string | undefined> => {
      if (away(g, (await h.self()).position) <= NEAR_TILES * 2) return undefined;
      const w = await going(near, NEAR_TILES);
      return w.ok ? undefined : `could not walk there: ${w.reason}`;
    };
    let picked = g;
    if (planOf(g).unknown.length) { // which way they faced shows only there: no ghost is seen where nobody is
      const why = await walk();
      if (why) return { ok: false, reason: why };
      await o.fresh?.();
      picked = await board.losses(agent, (book) => book.list.filter((l) => !l.done && l.by === agent && l.call), { read: true });
      if (!picked.length) return { ok: true, rebuilt: 0, still_open: 0 };
    }
    return buildBack(board, agent, picked, h, { signal, ready: quiet, ...(o.build ? { build: o.build } : {}),
      go: async (lacking, entries) => {
        await fetch(lacking, near, going, signal);
        return Object.values(lacking).reduce((s, n) => s + n, 0) >= entries ? 'the parts are missing' : signal.aborted ? 'stopped' : walk();
      } });
  };

  const calledFor = (): string | undefined => (called && calledAt && !busy() ? `a broken line at ${Math.round(calledAt.x)}, ${Math.round(calledAt.y)} calls you` : undefined);

  return {
    /**
     * Before the call is judged: for every open line that is ready for a call, whether this agent could mend it now by what is known
     * without a walk (parts in its bag, to craft from it, or in a chest of chestFor; the trip rules). Kept on the board. Bag, chests
     * and screen are read at most once in SURVEY_MS, one time for all places.
     */
    async survey(): Promise<void> {
      if (busy()) return;
      const stale = now() - surveyed >= SURVEY_MS;
      /** Cuts that stop machines and have stood: no remembered nest keeps anybody from them, the walk looks for itself. */
      const press = new Set<Loss[]>();
      const due = await board.losses(agent, (book) => groups(book.list.filter((l) => open(book, l)))
        .filter((g) => callable(book, g, agent) && readyAt(book, g) !== Infinity && (stale || g.some((l) => { const f = l.fits?.[agent]; return !f || book.now - f.at >= FIT_MS; })))
        .map((g) => { if (pressing(book, g)) press.add(g); return g; }), { read: true });
      if (!due.length) return;
      if (stale) {
        surveyed = now();
        seen = undefined;
        const me = await h.self(), chests = await teamChests(board, agent, h.looks.memory, me.tick);
        const inventory = (me as { inventory?: { name: string; count: number }[] }).inventory;
        const bag = inventory && new Map<string, number>();
        for (const x of inventory ?? []) bag!.set(x.name, (bag!.get(x.name) ?? 0) + x.count);
        seen = { me, chests, bag, combat: await h.looks.combat() };
      }
      if (!seen) return; // the last look failed: the next one is due in SURVEY_MS
      const { me, chests, bag, combat } = seen;
      const nests = new TeamNests(board.dir, board.surface).list().map((n) => ({ ...n, worm: !!n.worm }));
      const turrets = await board.losses(agent, (book) => book.turrets.filter((t) => !t.dead && t.ammo > 0), { read: true });
      // one that cannot fight is called only under turret cover: a look that does not tell the body's health says nothing of it
      const unarmed = combat?.health != null && !canFight(combat);
      const cover = unarmed ? await guarding(h.looks.memory) : [], known = unarmed ? [...nests, ...nestsFor(h)] : [];
      const bridge = (h.looks as unknown as { p?: { bridge?: object } }).p?.bridge, mobs = unarmed && bridge ? seenMobs(bridge, me.tick) : [];
      /** A turret that can shoot covers the place, no nest reaches the straight way there, and no enemy was seen by the line. */
      const safe = (g: Loss[], near: Pos) => cover.some((t) => dist(t, near) <= COVER_TILES) && !known.some((n) => offWay(me.position, near, n) <= nestReach(n))
        && !mobs.some((m) => g.some((l) => dist(l, m) <= SEEN_TILES));
      const found: { g: Loss[]; no?: string; missing?: string }[] = [];
      for (const g of due) {
        const centre = { x: g.reduce((s, l) => s + l.x, 0) / g.length, y: g.reduce((s, l) => s + l.y, 0) / g.length };
        const near = g.reduce((a, b) => (dist(b, centre) < dist(a, centre) ? b : a));
        const had = bag && supply(g, bag, (item, n) => chestFor(chests, item, n, me.position, near, me.tick));
        const missing = had?.no;
        let no = unarmed && !safe(g, near) ? NO_ARMS : missing ? `the parts are missing: ${missing}` : undefined;
        if (!no && o.barred && away(g, me.position) > NEAR_TILES * 2) {
          const barred = async (p: Pos) => { const why = await o.barred!(p, combat); return press.has(g) && why && BY_NESTS.test(why) ? undefined : why; };
          const chestsNo: (string | undefined)[] = [];
          for (const c of had?.from ?? []) chestsNo.push(await barred(c));
          if (chestsNo.length && chestsNo.every(Boolean)) no = chestsNo[0];
          no ??= await barred(near);
        }
        if (!no && !press.has(g) && away(g, me.position) > NEAR_TILES * 2) no = nestBar(me.position, near, nests, turrets.some((t) => dist(t, near) <= COVER_TILES));
        found.push({ g, ...(no ? { no } : {}), ...(missing ? { missing } : {}) });
      }
      await board.losses(agent, (book) => {
        for (const f of found) for (const l of book.list) {
          if (l.done || !f.g.some((x) => x.name === l.name && dist(x, l) < 0.5)) continue;
          (l.fits ??= {})[agent] = { at: book.now, ...(f.no ? { no: f.no } : {}), ...(f.missing ? { missing: f.missing } : {}) };
        }
      });
      if (!unarmed) toldUnarmed = false;
      else {
        const left = found.find((f) => f.no === NO_ARMS);
        if (left && !toldUnarmed) {
          toldUnarmed = true;
          await board.message(agent, 'all', `I do not go to the broken line at ${at(middle(left.g))}: I ${NO_ARMS}. It is left to those who can.`, null, true).catch(() => {});
        }
      }
    },
    /** While called: the words for the tool that is cut. */
    calledFor,
    /** Whether a tool call is still to be cut for the call. */
    due: (): boolean => called && mayCut && !busy() && !cutDone,
    /** A tool call is cut for it now: its words. */
    cut(): string | undefined {
      const words = cutDone || !mayCut ? undefined : calledFor();
      if (words) cutDone = cost = true;
      return words;
    },
    /** Under the board's lock, after every read of the losses: is this agent called, is a chat line due? */
    judge(book: Book): void {
      // what the robots have in their chests they build: for the first minutes nobody is called for it. Read without opening the map:
      // the game itself alerts the player on the screen when robots lack material or are missing
      const fresh = book.list.filter((l) => isListed(l) && l.robots?.fell !== l.at && book.now - l.at < ROBOT_WAIT_MS), have = fresh.length ? robotsHave(h.looks, fresh, book.now) : undefined;
      if (have) for (const l of fresh) l.robots = { fell: l.at, until: have.has(l) ? l.at + ROBOT_WAIT_MS : 0 };
      calls = calls.filter((t) => now() - t < CALLS_MS);
      for (const g of groups(book.list.filter((l) => open(book, l)))) {
        const rested = calls.length >= CALLS_MAX && Math.min(...g.map(lineRank)) >= 0;
        for (const l of g) if (rested) (l.rested ??= {})[agent] = book.now; else delete l.rested?.[agent];
      }
      const c = readCalls(board.dir, book.now), was = JSON.stringify(c);
      close(book, c.shut.filter((s) => s.surface === (board.surface ?? HOME)));
      if (busy()) { called = false; for (const l of book.list) if (l.by === agent && l.call && !l.running) release(l); }
      else { const g = callFor(book, agent); called = !!g; calledAt = g?.[0]; left.push(...leftToRebuild(book)); }
      if (!called) settle(c, false);
      else if (!cost) { // its room among the team's cuts is taken before the tool is cut, so that four at once stay under the cap
        settle(c, false);
        mayCut = c.cuts.length < CUTS_MAX;
        if (mayCut) c.cuts.push({ by: agent, at: (mine = book.now) });
      }
      if (JSON.stringify(c) !== was) writeCalls(board.dir, c);
      late = overdue(book).length > 0;
    },
    /** This agent is called: its running tool is to end. */
    called: (): boolean => called && !busy(),
    /** At a tool of UNCUT, or between the dry run and the launch: it is not called. The board hears it with the agent's position. */
    busy,
    /** The tools as the model gets them: those of UNCUT say when they run. */
    tools: (reg: ToolRegistry): ToolRegistry => new ToolRegistry().add(...reg.specs().map((s) => keep(reg.get(s.name)!))),
    drop,
    /** Between two steps, the hands free: the chat line that is due, and the call. Returns the line for the model. */
    async step(signal?: AbortSignal): Promise<string | undefined> {
      cutDone = false;
      if (late) {
        late = false;
        const now = await board.losses(agent, (book) => { const l = overdue(book).slice(0, SAID_PLACES); for (const g of l) for (const x of g) x.said = true; return l; }).catch(() => []);
        if (now.length) await o.say(overdueLine(now, board.surface)).catch(() => {});
      }
      if (busy()) await drop();
      const told = left.splice(0);
      const say = (line?: string): string | undefined => [...told, ...(line ? [line] : [])].join(' ') || undefined;
      if (!called) return say();
      called = false;
      let far = false;
      const g = await board.losses(agent, (book) => {
        const mine = callFor(book, agent);
        far = !!mine && pressing(book, mine);
        for (const l of mine ?? []) l.running = true;
        return mine;
      }).catch(() => undefined);
      if (!g?.length) {
        await board.losses(agent, (book) => { const c = readCalls(board.dir, book.now); settle(c, false); writeCalls(board.dir, c); }).catch(() => {});
        return say();
      }
      calls.push(now());
      const from = Date.now(), what = lossLines(g).join('; '), st: { hot?: string; walking?: boolean; far?: boolean } = { far };
      /** How far the line is from here; unknown when the body cannot be read. */
      const off = async (): Promise<number | undefined> => h.self().then((me) => away(g, me.position), () => undefined);
      const before = st.far ? await off() : undefined;
      const watch = async (): Promise<'alarm' | 'takeover' | undefined> => {
        const why = await o.stop?.();
        const hot = !why && st.walking ? await attacked(g) : undefined;
        if (hot && st.walking) st.hot = hot;
        return why ?? (hot && st.walking ? 'alarm' : undefined);
      };
      const c = await stoppable((s) => mend(g, s, st), { hands: h as StopHands, limitMs: MEND_MS, ...(signal ? { signals: [signal] } : {}), watch });
      const r = c.value;
      const after = before === undefined ? undefined : await off();
      const key = g.find((l) => l.cut)?.cut!.id ?? `${g[0]!.x},${g[0]!.y},${g[0]!.at}`;
      const nearer = after !== undefined && before! - after >= NEARER_TILES && (wentOn.get(key) ?? 0) < CALLS_ON_MAX;
      let goesOn = false, closed = false, capped: string | undefined;
      const noWay = !st.hot && !!r && !r.ok && WALK_TEXTS.place.test(r.reason) && (!WALK_TEXTS.own.test(r.reason) || WALK_TEXTS.ownNest.test(r.reason));
      const still = await board.losses(agent, (book) => {
        // the list may have been replaced by a newer read: the losses are known by name and place
        const here = book.list.filter((l) => !l.done && g.some((x) => x.name === l.name && dist(x, l) < 0.5));
        const better = here.length < g.length;
        goesOn = !noWay && nearer && !better && !st.hot && here.every((l) => !l.by || l.by === agent);
        for (const l of here) {
          if (goesOn) { // the way was too long for one call: it stays this agent's, and nothing counts against it
            hold(l, agent, book.now);
            l.since = book.now; l.call = true; delete l.running;
            continue;
          }
          if (l.by === agent) release(l);
          if (st.hot) { // nobody's failure: called again when it is quiet, the nearest first; the loss leaves the list after KEEP_MS
            l.callHot = (l.callHot ?? 0) + 1;
            l.callRest = book.now + HOT_RESTS_MS[Math.min(l.callHot, HOT_RESTS_MS.length) - 1]!;
            continue;
          }
          l.calls = better ? 1 : (l.calls ?? 0) + 1;
          l.callRest = book.now + CALL_RESTS_MS[Math.min(l.calls, CALL_RESTS_MS.length) - 1]!;
          if (!better && !l.callFailed?.includes(agent)) l.callFailed = [...l.callFailed ?? [], agent];
        }
        const c = readCalls(board.dir, book.now), surface = board.surface ?? HOME;
        if (noWay && here.length) { // the way is no better for anybody else
          const place = middle(here), nest = (r as { reason: string }).reason.match(WALK_TEXTS.at);
          closed = !c.shut.some((s) => s.surface === surface && dist(s, place) <= CLOSED_TILES);
          const shut = [place, ...(nest ? [{ x: Number(nest[1]), y: Number(nest[2]) }] : [])].map((p) => ({ ...p, until: book.now + NO_WAY_MS, surface }));
          c.shut.push(...shut);
          close(book, shut);
        }
        settle(c, !here.length);
        const failed = c.cuts.filter((x) => x.failed);
        if (failed.length >= CUTS_MAX && (c.said === undefined || book.now - c.said >= CUTS_MS)) {
          c.said = book.now;
          const stand = groups(book.list.filter((l) => !l.done && isListed(l) && ofLine(l) && l.cut)).map((x) => at(middle(x)));
          capped = `No broken line cuts a running tool for ${Math.ceil((failed[0]!.at + CUTS_MS - book.now) / 60_000)} minutes: ${failed.length} line calls in the last hour cut one and mended nothing.${stand.length ? ` Cuts that stand open: ${stand.slice(0, 8).join('; ')}${stand.length > 8 ? ` and ${stand.length - 8} more` : ''}.` : ''}`;
        }
        writeCalls(board.dir, c);
        return here;
      }).catch(() => g);
      if (goesOn && still.length) wentOn.set(key, (wentOn.get(key) ?? 0) + 1);
      called = false; // a read during the call saw it running: the next tool is not cut for it
      if (closed) await board.message(agent, 'all', `Nobody is called for the broken line at ${at(still[0] ?? g[0]!)} for ${NO_WAY_MS / 60_000} minutes: ${(r as { reason: string }).reason}`, null, true).catch(() => {});
      if (capped) await board.message(agent, 'all', capped, null, true).catch(() => {});
      if (c.why === 'alarm') await o.defend?.();
      const why = st.hot ? st.hot : c.why === 'alarm' ? 'biters came at you' : c.why === 'takeover' ? 'an urgent order came in' : c.why ? 'it took too long' : r ? (r.ok ? '' : r.reason) : String((c.error as Error | undefined)?.message ?? 'it did not work').slice(0, 200);
      o.done?.({ what, ok: !still.length, seconds: Math.round((Date.now() - from) / 1000), result: still.length ? why || 'part of it' : 'mended' });
      const cut = g.find((l) => l.cut)?.cut;
      const head = cut ? cutLine(cut, now()) : `Biters had broken ${what}, and what hangs on it stood still.`;
      if (!still.length) return say(`${head} You were called as the nearest and have just mended it, without a call of yours. Your order or goal goes on where you left it.`);
      if (goesOn) return say(`${head} You were called to mend it and are now ${Math.round(after!)} tiles from it: the call goes on and you will walk on from where you stand. Your order or goal goes on after it.`);
      if (st.hot) return say(`${head} You were called to mend it, but ${st.hot}. Nothing was built and the call was given back: the nearest free agent is called again when it is quiet there. Your order or goal goes on.`);
      const x = Math.round(still.reduce((s, l) => s + l.x, 0) / still.length), y = Math.round(still.reduce((s, l) => s + l.y, 0) / still.length);
      const radius = Math.ceil(Math.max(...still.map((l) => dist(l, { x, y })))) + 1;
      const more = [...(r?.not_crafted as string[] | undefined ?? []).map((m) => `missing ${m}`), ...(r?.nearest_chests ? [`nearest: ${r.nearest_chests as string}`] : []), ...(r?.failed as string[] | undefined ?? []).slice(0, 2), ...(r?.unknown as string[] | undefined ?? []).slice(0, 2).map((m) => `which way it faced is not known: ${m}`)].join('; ');
      return say(`${head} You were called to mend it; still open: ${lossLines(still).join('; ')} (${[why, more].filter(Boolean).join('; ') || 'not all could be built'}). When you can, get what is missing and call rebuild_losses with x ${x}, y ${y}, radius ${radius}; it takes a minute. Then your order or goal goes on.`);
    },
  };
}
export type LineMender = ReturnType<typeof lineMender>;

/**
 * The alarm of a running tool call: an attack first, then a broken line, which cuts one call of a model step. words: the mender's,
 * and only for a cut it asked for.
 */
export function lineAlarm(attack: () => Promise<boolean | 'far'>, mender: () => LineMender | undefined) {
  let byLine = false;
  return {
    alarm: async (): Promise<boolean | 'far'> => {
      byLine = false;
      const rung = await attack();
      if (rung) return rung;
      byLine = !!mender()?.due();
      return byLine && 'far';
    },
    words: (): string | undefined => (byLine ? mender()?.cut() : undefined),
  };
}
