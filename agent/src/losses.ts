// What biters destroy is built again. Every agent's alerts go into one list on the team board (name, place, the way it faced
// where somebody had looked); a thing that stands again leaves it; when the enemies are gone one agent gets the nearest group
// of losses as a job: a short prompt line with the build_plan call, the belt directions worked out from the ends that stand.
import { ANCHOR_TILES, type LossRead, type Lost, type Shown } from '../../rig/src/losses.ts';
import type { Memory } from '../../rig/src/memory.ts';
import { screensOf, standingThings, type SeenIndex } from '../../rig/src/seen.ts';
import type { Box, Pos } from '../../rig/src/senses.ts';
import type { Board, LossBook } from './board.ts';
import { Details, factsOf, wreck, WRECK, type Detail } from './details.ts';
import { armedFor, armedMate, ArmsRest, ARMS_REST_MS, hasGun, leadsOutside, loadedTurrets, OWN_ROUNDS, type Arms } from './arms-first.ts';
import { cutLine } from './cut-line.ts';
import { bringText, forLaser, ghostGroups, GHOST_TRIES, lasersKnown, NO_ROUNDS, placeKey, stillDark, turretText, writeOffCovered, WRITTEN, type LaserJob, type LaserPlan } from './losses-lasers.ts';
import { judgeWays, wayAt } from './long-ways.ts';
import { barred, feeding, fellAgain, judgePlaces, leftLines, newlyLeft, noClearing, noteFeeds, TeamNests, wayBarred, type Marked, type Nest } from './losses-nests.ts';

/** A loss farther than this from everything the noting agent knows of the base does not count. */
export const FAR_TILES = 150;
/** Losses this near each other (tiles) are one group, rebuilt by one agent. */
export const GROUP_TILES = 8;
/** A group is left alone until this long after its last loss, attack alert or enemy seen near it. */
export const QUIET_MS = 45_000;
export const HOT_TILES = 24;
/** The job turns one group gets from its holder before it is given up, and for how long. */
export const JOB_TURNS = 3;
export const REST_MS = 10 * 60_000;
/** Entries are dropped after this long, one left alone beside a nest or in a cut line only once it is done. */
export const KEEP_MS = 60 * 60_000;
/** The board file stays under about 400 KB: an entry is about 330 bytes, the rest of a long game's board about 135 KB. */
export const MAX_KEPT = 600;
/** Trimming a full list leaves belts and pipes at least one entry in every square of this many tiles. */
export const THIN_TILES = 5;
/** The most entities one job names (one build_plan call). */
export const MAX_JOB = 30;
/** A turret or wall that falls farther than this from every building that is not defence protects nothing: it is not rebuilt. */
export const LONE_TILES = ANCHOR_TILES;
const DEFENCE = new Set(['ammo-turret', 'electric-turret', 'fluid-turret', 'wall', 'gate']);
/** What a defence piece can stand for: a belt, inserter or pumpjack may feed or supply it, standing or lost; a flamethrower turret (it stands for itself too) is a stronghold's. Poles are not here. */
const ANCHOR = /flamethrower-turret|mining-drill|furnace|assembling-machine|boiler|steam-engine|offshore-pump|^pump$|^lab$|chest|radar|solar-panel|accumulator|refinery|chemical-plant|rocket-silo|belt|splitter|inserter|pumpjack/;
const SCAN_EVERY_MS = 5000;
/** The timer's read: a "destroyed" alert stays in the player's list for 30 s only, whatever the agent is doing meanwhile. */
export const WATCH_MS = 10_000;
/** A cheap thing with nothing else of the base this near gets one job turn. */
export const NEAR_TILES = 24;
const CHEAP = new Set(['wall', 'gate', 'transport-belt', 'pipe', 'pipe-to-ground', 'electric-pole']);

/** A group given up this often is offered no more: the job's turns are capped. */
export const GIVE_UPS = 2;

/** What a lost piece of a line cut off (line-cuts.ts): the same line stands on both sides of it. x, y: the middle of what is gone. */
export type Cut = Pos & { id: string; line: 'pipe' | 'belt' | 'pole'; gone: Record<string, number>; /** What the line carried. */ what?: string; /** The machines that stand still for it, counted, and some of their places ("name@x,y"). */ behind: Record<string, number>; spots: string[]; /** They stand before the cut and cannot get rid of what they make. */ full?: boolean; /** What they would make. */ makes?: string[]; /** Boilers, engines or refineries hang on it, or it split the power net. */ first?: boolean; since: number; /** The team was told. */ said?: boolean };
export type Loss = Lost & { cut?: Cut; /** When somebody last looked whether it cut a line. */ cutAt?: number; at: number; done?: boolean; /** A piece of this long belt, far from the base: no job, the team is told (long-ways.ts). */ way?: string; ends?: Shown[]; by?: string; /** The reservation by `by`: since when, when it last worked there, whether it has been near, and whether its rebuild_losses call runs now. */ since?: number; byAt?: number; came?: boolean; running?: boolean; restUntil?: number; gaveUp?: number; /** The holder's distance to it that it has to better, and when it last fetched or made parts. */ closest?: number; prepAt?: number; /** A defence piece with no building near: not listed, not rebuilt. */ lone?: boolean; /** A building was known near its place once: it is never lone. */ anchored?: boolean; /** It has been named in an attack line. */ told?: boolean; /** Something of the base that is not cheap was known near it. */ near?: boolean; /** Why it was closed without being built. */ closed?: string; /** The agents whose tries failed. */ tried?: string[]; /** Offered no more: it only stays a line on the board, until it falls again or rebuild_losses is called there. */ left?: boolean; /** Refusals for passing reasons so far: each rests it longer. */ pauses?: number; /** A broken line this agent (`by`) was called to mend at once (losses-line.ts), how often that was tried, until when nobody is called, who failed, and that the chat was told it still stands. */ call?: boolean; calls?: number; callRest?: number; callFailed?: string[]; said?: boolean; /** By agent: what it found lately about mending this line now (losses-line.ts). no: why it cannot. */ fits?: Record<string, { at: number; no?: string; missing?: string }>; /** By agent: when it last said that it was called out often enough. */ rested?: Record<string, number>; /** When a model was told that nobody can mend it. */ leftSaid?: number; /** How often a call was given back because the place was under attack. */ callHot?: number; /** The construction robots have the item and reach it: nobody is called or given it as a job until then. fell: the fall this was judged for. */ robots?: { fell: number; until: number }; /** Its facts are those of the ghost that lies there: taken exactly. */ ghost?: boolean; /** Its recipe has a fluid: the machine has a front (as-it-stood.ts). */ front?: boolean; /** Written off for lasers, its ghost still to be taken away: which try is next, and not before when (losses-lasers.ts). */ ghostOff?: number; ghostRest?: number; /** A laser put up in its place had no power: the game tick of that look. */ dark?: number; /** Its ghost was taken away by us: nothing but this entry knows of the place, so it stays while it is open. */ noGhost?: boolean };
/** Whether it is the robots' work now. */
export const byRobots = (l: Loss, now: number): boolean => (l.robots?.fell === l.at && l.robots.until > now);

/** A reservation ends when its holder has not worked there for this long, or has been there and is farther than this. */
export const HOLD_IDLE_MS = 60_000;
export const HOLD_AWAY_TILES = 60;
/** Walking this much nearer than before renews a reservation; no reservation outlives HOLD_MAX_MS, a running call aside. */
export const APPROACH_TILES = 4;
export const HOLD_MAX_MS = 4 * 60_000;

export function release(l: Loss): void {
  delete l.by; delete l.since; delete l.byAt; delete l.came; delete l.running; delete l.closest; delete l.prepAt; delete l.call;
}

/** The holder takes parts from a chest, gathers or crafts them: what it holds stays its own. */
export function prepared(list: Loss[], agent: string, now: number): void {
  for (const l of list) if (l.by === agent && !l.done) l.byAt = l.prepAt = now;
}

/** Reserves a loss, or renews the holder's own reservation. */
export function hold(l: Loss, agent: string, now: number): void {
  if (l.by !== agent) release(l);
  l.by = agent; l.since ??= now; l.byAt = now;
}

/** Ends the reservations that have run out. at: where a holder was last seen, if that is recent. A running call renews itself (rebuild.ts). */
export function lapse(list: Loss[], now: number, at: (agent: string) => Pos | undefined): void {
  // near any of what it holds is near: one job is not split by its width
  const near = new Set(list.filter((l) => { const w = l.by ? at(l.by) : undefined; return !!w && dist(w, l) <= HOLD_AWAY_TILES; }).map((l) => l.by));
  const gap = new Map<string, number>(); // holder -> distance to the nearest thing it holds
  for (const l of list) {
    const w = l.by ? at(l.by) : undefined;
    if (w) gap.set(l.by!, Math.min(gap.get(l.by!) ?? Infinity, dist(w, l)));
  }
  for (const l of list) {
    if (!l.by) continue;
    l.byAt ??= now; l.since ??= now;
    const d = gap.get(l.by);
    if (d !== undefined) {
      if (l.closest === undefined) l.closest = d;
      else if (d <= l.closest - APPROACH_TILES) { l.closest = d; l.byAt = now; }
      else if (d > l.closest) l.closest = d; // led off and coming back counts as coming nearer
    }
    const w = l.running ? undefined : at(l.by);
    const away = !!w && !near.has(l.by);
    if (w && !away) l.came = true;
    const fetching = l.prepAt !== undefined && now - l.prepAt < HOLD_IDLE_MS;
    if (now - l.byAt >= HOLD_IDLE_MS || (away && l.came && !fetching) || (!l.running && now - l.since >= HOLD_MAX_MS)) release(l);
  }
}

/** After two agents failed, a loss waits this long for one last try. */
export const TRY_REST_MS = 30 * 60_000;

/** How long a loss is not offered after refusals for passing reasons: the first, the second, every later one. */
export const PAUSES_MS = [2, 10, 30].map((m) => m * 60_000);
/** The refusals of build_plan that will be the same next time; only these count as a failed try. A reason not listed is passing. */
const LASTING = [
  /^needs a finite /, /^no entity of that name/, /^cannot be built by hand/, /^unknown direction /, /^say underground/, /^an underground belt needs a direction/,
  /^has no recipe to set/, /^unknown recipe /, /^cannot make /, /^an underground belt stands there/, /^stands there but makes /, / stands there: use upgrade /,
  /^the game does not allow it there/, / trees and rocks on the site are more than /,
];

/** Tiers of one kind of thing, the worst first: the same or a later one on the spot stands in for the lost one. */
const TIERS = [
  ...['transport-belt', 'underground-belt', 'splitter'].map((n) => [n, `fast-${n}`, `express-${n}`, `turbo-${n}`]),
  ['burner-inserter', 'inserter', 'fast-inserter', 'bulk-inserter', 'stack-inserter'],
  ['assembling-machine-1', 'assembling-machine-2', 'assembling-machine-3'],
  ['stone-furnace', 'steel-furnace'],
  ['burner-mining-drill', 'electric-mining-drill', 'big-mining-drill'],
  ['wooden-chest', 'iron-chest', 'steel-chest'],
  ['small-electric-pole', 'medium-electric-pole'],
];
const replaces = (there: string, lost: string): boolean =>
  there === lost || TIERS.some((t) => t.includes(lost) && t.indexOf(there) >= t.indexOf(lost));
/** Tiles a side, the shorter one (a flamethrower turret is 2 by 3, and they stand in rows); what is not listed counts as 1, so that a neighbour is never taken for something on the spot. */
const SIDE: [RegExp, number][] = [[/^(burner-mining-drill|gun-turret|laser-turret|flamethrower-turret|.*-furnace|accumulator)$/, 2], [/^(electric-mining-drill|assembling-machine-\d|electric-furnace|lab|radar|solar-panel|chemical-plant)$/, 3]];
const side = (name: string): number => SIDE.find(([re]) => re.test(name))?.[1] ?? 1;
const covers = (name: string, p: Pos, l: Loss): boolean => {
  const reach = (side(name) + side(l.name)) / 2 - 0.01;
  return Math.abs(p.x - l.x) < reach && Math.abs(p.y - l.y) < reach;
};
/** What walks or drives, a ghost or an item lying there is no building. */
const PASSING = /character|biter|spitter|worm|wriggler|strafer|stomper|demolisher|^car$|^tank$|spidertron|robot|ghost|item-on-ground|locomotive|wagon/;

function close(l: Loss, why: string): void {
  l.done = true;
  l.closed = why;
  delete l.by;
}
const taken = (l: Loss, name: string, p: Pos): void => close(l, `${replaces(name, l.name) ? 'replaced by' : 'built over by'} ${name} at ${p.x},${p.y}`);

/** A screen can show something whose middle is this far outside it: half the widest thing and a little more. */
const EDGE_TILES = 10;
/** Whether a look around may show something at this place: the others need not be gone through. */
const mayShow = (v: { rect?: Box } | undefined, p: Pos): boolean => {
  const r = v?.rect;
  return !r || (p.x > r.left_top.x - EDGE_TILES && p.x < r.right_bottom.x + EDGE_TILES && p.y > r.left_top.y - EDGE_TILES && p.y < r.right_bottom.y + EDGE_TILES);
};

/** What this agent's looks and builds since the loss show standing on its spot. */
function closeSeen(open: Loss[], memory: Memory): void {
  type Seen = { name?: string; type?: string; position?: Pos };
  const zero = { tick: 0, wall: 0 };
  for (const kind of ['around', 'at', 'built']) for (const k of memory.keys(kind)) {
    const f = memory.recall<Seen & { entities?: Seen[]; rect?: Box }>(kind, k, zero)!;
    if (!open.some((l) => f.tick > l.tick && (kind !== 'around' || mayShow(f.value, l)))) continue;
    for (const e of (kind === 'around' ? f.value?.entities ?? [] : [f.value]) as Seen[]) {
      if (!e?.name || !e.position || PASSING.test(e.name) || wreck(e)) continue;
      for (const l of open) {
        // resources, trees and the like are not buildings; a belt or pole is known by its kind's name
        if (l.done || f.tick <= l.tick || !BUILDING_NAME.test(e.name) || !covers(e.name, e.position, l)) continue;
        if (e.name === l.name && same(e.position, l)) continue; // built again: the read of the screen says so
        taken(l, e.name, e.position);
      }
    }
  }
}

/**
 * The answers of build_plan to a rebuild: what stands there or ground that does not take it closes the loss; a lasting reason
 * (LASTING) is a failed try: after tries of two agents it rests, and after one more it is offered no more (what cut a line rests again). Any other reason passes:
 * the loss only rests, longer each time. free: nobody stood on the spot, so "no ore under it" is about the ground.
 */
export function noteRefusals(book: LossBook, agent: string, refused: { loss: Loss; reason: string; free?: boolean }[]): string[] {
  const out: string[] = [];
  for (const { loss, reason, free } of refused) {
    const l = book.list.find((x) => x.name === loss.name && same(x, loss));
    if (!l || l.done) continue;
    const [, name, x, y] = /^([a-z0-9-]+) at (-?[\d.]+), (-?[\d.]+) in the way$/.exec(reason) ?? [];
    if (name === 'cliff' || reason === 'water in the way' || (free && reason.startsWith('no ore under it'))) close(l, `not possible: ${reason}`);
    else if (name && !PASSING.test(name) && !WRECK.test(name)) taken(l, name, { x: Number(x), y: Number(y) });
    else {
      const theirs = !!l.by && l.by !== agent; // the call was replaced: the new holder's reservation is not touched
      if (!theirs) release(l);
      if (!LASTING.some((re) => re.test(reason))) {        l.pauses = (l.pauses ?? 0) + 1;
        l.restUntil = book.now + PAUSES_MS[Math.min(l.pauses, PAUSES_MS.length) - 1]!;
        continue;
      }
      const tried = l.tried ?? [];
      if (tried.length >= 2) { if (l.cut) l.restUntil = book.now + REST_MS; else l.left = true; }
      else if (!tried.includes(agent)) {
        l.tried = [...tried, agent];
        if (l.tried.length === 2) l.restUntil = book.now + TRY_REST_MS;
      }
      continue;
    }
    out.push(`${l.name} at ${l.x}, ${l.y}: ${l.closed}`);
  }
  return out;
}

/** What cut a line is never given up, also where it was before the cut was found (left): it rests, and is offered again until it is built. */
const tired = (l: Loss, now: number): boolean => (!!l.left && !l.cut) || ((l.tried?.length ?? 0) >= 2 && (l.restUntil ?? 0) > now);
/** Not offered: given up for good, resting after the tries of two agents, or left alone (losses-nests.ts; a way past a nest is judged for each agent). */
export const isHeldBack = (l: Marked, now: number): boolean => tired(l, now) || (!!l.leave && l.leave.why !== 'way');

/** Somebody asked for the losses of a place: what was given up there is offered again (the tries of two agents stay counted: one more each call). */
export function revive(l: Loss): void {
  if (!l.left) return;
  delete l.left;
  delete l.restUntil;
  delete l.gaveUp;
  delete l.pauses;
}

/** Resting after a passing refusal: not given out as a job, though rebuild_losses may still be called there. */
const paused = (l: Loss, now: number): boolean => !!l.pauses && (l.restUntil ?? 0) > now;

const BELT = /transport-belt$/;
const LINE_KINDS = new Set(['transport-belt', 'underground-belt', 'splitter', 'inserter', 'electric-pole', 'mining-drill', 'pipe', 'pipe-to-ground', 'pump', 'offshore-pump']);
const BUILDINGS = new Set([...LINE_KINDS, 'furnace', 'assembling-machine', 'ammo-turret', 'electric-turret', 'fluid-turret', 'wall', 'gate', 'container', 'logistic-container', 'boiler', 'generator', 'offshore-pump', 'pump', 'lab', 'radar', 'solar-panel', 'accumulator']);
/** The same by name, for what a look shows. */
const BUILDING_NAME = /belt|splitter|inserter|electric-pole|substation|mining-drill|pumpjack|pipe|furnace|assembling-machine|turret|wall|gate|chest|boiler|engine|pump|storage-tank|lab|radar|solar-panel|accumulator|refinery|chemical-plant|rocket-silo/;
/** A flamethrower turret turns in steps of 45 degrees. */
const DIRS: Record<number, string> = { 0: 'north', 2: 'north-east', 4: 'east', 6: 'south-east', 8: 'south', 10: 'south-west', 12: 'west', 14: 'north-west' };
const STEP: Record<number, [number, number]> = { 0: [0, -1], 4: [1, 0], 8: [0, 1], 12: [-1, 0] };

export const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
const same = (a: Pos, b: Pos) => dist(a, b) < 0.5;
/** The direction from a to the tile b beside it. */
const toward = (a: Pos, b: Pos): number | undefined => {
  for (const d of [0, 4, 8, 12]) if (same({ x: a.x + STEP[d]![0], y: a.y + STEP[d]![1] }, b)) return d;
  return undefined;
};

/** The way a thing at this place faced, from this agent's earlier looks (hovers and screen looks). */
export function lookedAt(memory: Memory, name: string, p: Pos): { direction?: number; recipe?: string } {
  const out: { direction?: number; recipe?: string } = {};
  type Seen = { name?: string; position?: Pos; direction?: number; recipe?: string };
  const take = (s: Seen | undefined) => {
    if (s?.name !== name || !s.position || !same(s.position, p)) return;
    if (typeof s.direction === 'number') out.direction = s.direction;
    if (typeof s.recipe === 'string') out.recipe = s.recipe;
  };
  if (!standingThings(memory).near(p, 1).some((t) => t.name === name && same(t.position, p))) return out; // never seen there
  const zero = { tick: 0, wall: 0 };
  // the newest look wins
  const screens = screensOf(memory).filter((f) => mayShow(f.value, p)).reverse();
  // a belt has no recipe: the newest screen that shows its way tells all there is to know
  if (BELT.test(name)) while (screens.length && out.direction === undefined) for (const e of (screens.pop()!.value?.entities ?? []) as Seen[]) take(e);
  else for (const f of screens) for (const e of (f.value?.entities ?? []) as Seen[]) take(e);
  for (const f of memory.keys('at').map((k) => memory.recall<Seen>('at', k, zero)!).sort((a, b) => a.tick - b.tick)) take(f.value);
  return out;
}

/** The belts this agent remembers standing beside a place. */
function lookedBeside(memory: Memory, p: Pos): Shown[] {
  return [0, 4, 8, 12].flatMap((d) => {
    const q = { x: p.x + STEP[d]![0], y: p.y + STEP[d]![1] };
    return ['transport-belt', 'fast-transport-belt', 'express-transport-belt', 'turbo-transport-belt'].flatMap((name) => {
      const { direction } = lookedAt(memory, name, q);
      return direction === undefined ? [] : [{ name, ...q, direction }];
    });
  });
}

/** Where this agent knows the base to be. */
const worked = (status: string | undefined, tick: number) => (status === 'working' ? { worked: tick } : {});
const basePlaces = (memory: Memory): (Pos & { name?: string; worked?: number })[] => ['placed', 'at'].flatMap((kind) => memory.keys(kind).flatMap((k) => {
  const fact = memory.recall<{ position?: Pos; name?: string; type?: string; status?: string }>(kind, k, { tick: 0, wall: 0 }), v = fact?.value;
  return v?.position && !wreck(v) ? [{ ...v.position, ...(v.name ? { name: v.name } : {}), ...worked(v.status, fact!.tick) }] : [];
}));

type Standing = Pos & { name: string; worked?: number };
const standing = new WeakMap<SeenIndex, { revision: number; list: Standing[] }>();
/** The things this agent has seen or placed, each once (and once more with when it was last seen working). */
export function knownStanding(memory: Memory): readonly Standing[] {
  const index = standingThings(memory), old = standing.get(index);
  if (old?.revision === index.revision) return old.list;
  const list: Standing[] = [];
  for (const t of index.things()) {
    if (wreck(t)) continue;
    if (t.idle) list.push({ ...t.position, name: t.name });
    if (t.worked !== undefined) list.push({ ...t.position, name: t.name, worked: t.worked });
  }
  standing.set(index, { revision: index.revision, list });
  return list;
}

/** The same with an entry for every look that showed a thing: hundreds of thousands in a long game. */
export const seenAnchors = (memory: Memory): (Pos & { name?: string; worked?: number })[] => [
  ...basePlaces(memory),
  ...memory.keys('around').flatMap((k) => {
    const fact = memory.recall<{ entities?: { name?: string; type?: string; position?: Pos; status?: string }[] }>('around', k, { tick: 0, wall: 0 });
    return (fact?.value?.entities ?? []).flatMap((e) => (e.position && !wreck(e) ? [{ ...e.position, ...(e.name ? { name: e.name } : {}), ...worked(e.status, fact!.tick) }] : []));
  }),
];

/**
 * Turrets an assault put down are no losses (the spot is forgotten once judged, so a base turret built there later is one). A defence
 * piece is marked lone only when its place is on the judging agent's screen, it knows no building near and nothing of ours that needs it
 * (feeding: a turret beside a pole line far from both its ends); once one was near or it was needed, never. asked: what this agent has
 * looked up, each loss once.
 */
function judgeDefence(book: LossBook, memory: Memory, read: LossRead, asked: Set<string>): void {
  // The lasers and poles of a laser_strike: robots build a fallen one anew, so the spot stays for its next fall until its time is over.
  for (const l of book.list) if (!l.done && book.assault.some((t) => t.name === l.name && same(t, l))) l.done = true;
  if (!book.list.some((l) => !l.done && DEFENCE.has(l.kind))) return;
  const unsure: Loss[] = [];
  const anchors = [...knownStanding(memory), ...book.anchors, ...book.list].filter((p) => p.name && ANCHOR.test(p.name)) as Pos[];
  for (const l of book.list) {
    if (l.done || !DEFENCE.has(l.kind)) continue;
    if (l.kind === 'ammo-turret' && book.assault.some((t) => !t.name && same(t, l))) {
      l.done = true;
      book.assault = book.assault.filter((t) => t.name || !same(t, l));
      continue;
    }
    const onScreen = read.places.find((p) => p.name === l.name && same(p, l));
    if (onScreen?.anchor || anchors.some((p) => dist(p, l) <= LONE_TILES)) { l.anchored = true; delete l.lone; }
    else if (!l.anchored && anchors.length && (onScreen || l.lone)) unsure.push(l); // knowing no building at all says nothing
  }
  const id = (l: Loss) => `lone ${l.name}@${l.x},${l.y}#${l.tick}`;
  // all in one go: each call goes through the whole memory
  const needed = feeding(unsure.filter((l) => !asked.has(id(l))), memory, book);
  for (const l of unsure) {
    asked.add(id(l));
    if (needed.has(l)) { l.anchored = true; delete l.lone; } else l.lone = true;
  }
}

const RUN_KINDS = new Set(['transport-belt', 'underground-belt', 'splitter', 'pipe', 'pipe-to-ground']);
/** Machines, power things, turrets, inserters and drills: they go last. */
const VITAL = new Set(['furnace', 'assembling-machine', 'boiler', 'generator', 'offshore-pump', 'pump', 'lab', 'radar', 'solar-panel', 'accumulator', 'electric-pole', 'ammo-turret', 'electric-turret', 'fluid-turret', 'inserter', 'mining-drill']);

/**
 * A full list loses, oldest first each: done entries, entries at places written off (lone), belts and pipes of a square that
 * keeps another entry, then the rest that is not vital, and only then the vital.
 */
export function trimLosses(list: Loss[], max: number = MAX_KEPT): Loss[] {
  let over = list.length - max;
  if (over <= 0) return list;
  const gone = new Set<Loss>(), oldest = [...list].sort((a, b) => a.at - b.at);
  const square = (l: Loss) => `${Math.floor(l.x / THIN_TILES)},${Math.floor(l.y / THIN_TILES)}`;
  const open = new Map<string, number>();
  for (const l of list) if (!l.done && !l.lone) open.set(square(l), (open.get(square(l)) ?? 0) + 1);
  const drop = (which: (l: Loss) => boolean) => {
    for (const l of oldest) {
      if (over <= 0) return;
      if (gone.has(l) || !which(l)) continue;
      gone.add(l);
      over--;
      if (!l.done && !l.lone) open.set(square(l), open.get(square(l))! - 1);
    }
  };
  drop((l) => !!l.done);
  drop((l) => !!l.lone);
  drop((l) => !l.cut && RUN_KINDS.has(l.kind) && open.get(square(l))! > 1);
  drop((l) => !l.cut && !VITAL.has(l.kind));
  drop(() => true);
  return list.filter((l) => !gone.has(l));
}

/** The list in short, a line for each group of neighbours. */
export const lossLines = (list: Marked[]): string[] => [...groups(list.filter((l) => !l.leave)).sort((a, b) => Number(b.some(ofLine)) - Number(a.some(ofLine))).map((g) => { const s = summary(g); return `${s.what} round ${s.centre}`; }), ...leftLines(list)];
export const isListed = (l: Loss): boolean => !l.done && !l.lone && !l.way;

/** Puts one agent's read into the list: new losses, what stands again, what the team took down itself, where it is still hot. */
export function noteLosses(book: LossBook, read: LossRead, memory: Memory, asked: Set<string> = new Set(), details?: (name: string, p: Pos) => Detail | undefined): void {
  const now = book.now;
  /** This agent's earlier looks are searched once for each loss, whoever noted it. */
  const recall = (l: Loss) => {
    const key = `${l.name}@${l.x},${l.y}#${l.tick}`;
    if (asked.has(key)) return;
    asked.add(key);
    const known = lookedAt(memory, l.name, l);
    l.direction ??= known.direction;
    l.recipe ??= known.recipe;
    if (BELT.test(l.name) && !l.ends?.length) l.ends = lookedBeside(memory, l);
  };
  book.list = book.list.filter((l: Marked) => (l.left || l.ghostOff || (l.noGhost && !l.done) || (l.leave?.why === 'nest' && !l.done) || (l.cut && !l.done) || now - l.at < KEEP_MS) && l.tick <= read.tick); // a later tick is another game's
  const base: (Pos & { name?: string })[] = basePlaces(memory);
  const solid = base.filter((p) => p.name && !CHEAP.has(p.name.replace(/^.*(transport-belt|wall|electric-pole)$/, '$1')));
  if (!base.length) base.push(read.position);
  for (const lost of read.lost) {
    if (!BUILDINGS.has(lost.kind) || !(base.some((p) => dist(p, lost) <= FAR_TILES) || wayAt(book.ways, lost))) continue;
    let l = book.list.find((x) => x.name === lost.name && same(x, lost));
    let anchored: boolean | undefined, before = {};
    if ((l?.done || l?.left) && lost.tick > l.tick) { anchored = l.anchored; before = fellAgain(l, now); book.list.splice(book.list.indexOf(l), 1); l = undefined; } // destroyed again
    if (!l) book.list.push((l = { ...lost, at: now, ...(anchored ? { anchored } : {}), ...before }));
    else if (!l.done && lost.tick > l.tick) { l.tick = lost.tick; l.at = now; delete l.noGhost; } // it stood in between, though nobody saw it (robots built it)
    if (l.done) continue;
    const known = { ...(lost.direction !== undefined ? { direction: lost.direction } : {}), ...(lost.recipe ? { recipe: lost.recipe } : {}), ...(lost.underground ? { underground: lost.underground } : {}) };
    Object.assign(l, known);
  }
  const dark = new Set(book.list.filter((l) => stillDark(book, l))); // the laser that stands there closes nothing
  for (const l of book.list) {
    const seen = read.places.find((p) => p.name === l.name && same(p, l));
    if (seen?.stands || (seen?.taken && !dark.has(l))) l.done = true; // built again, or something else stands there now
    else if (seen) l.ends = seen.ends;
    if (book.removals.some((r) => r.name === l.name && same(r, l) && r.at >= l.at)) l.done = true;
    if (!l.done && solid.some((p) => dist(p, l) <= NEAR_TILES && !same(p, l))) l.near = true;
    if (l.done) continue;
    const d = details?.(l.name, l); // what a teammate or this agent built or saw there
    if (d) { l.direction ??= d.direction; l.recipe ??= d.recipe; l.underground ??= d.underground; }
    recall(l);
  }
  closeSeen(book.list.filter((l) => !l.done && !dark.has(l)), memory);
  judgeDefence(book, memory, read, asked);
  book.list = trimLosses(book.list);
  book.hot = [...book.hot.filter((h) => now - h.at < QUIET_MS && !read.hot.some((p) => dist(p, h) < 4)), ...read.hot.map((p) => ({ x: p.x, y: p.y, at: now }))].slice(-100);
}

/**
 * The belt directions: the known ones stay, the rest follow the line from the ends that stand, and only where one answer fits:
 * straight on first, a turn only into the one belt beside that can be its continuation. A belt left out is not known.
 */
export function beltDirections(lost: Loss[]): Map<Loss, number> {
  const belts = lost.filter((l) => BELT.test(l.name));
  const ends: Shown[] = lost.flatMap((l) => l.ends ?? []).filter((e) => e.direction !== undefined && !e.name.startsWith('pipe') && !belts.some((b) => same(b, e)));
  const out = new Map<Loss, number>(belts.flatMap((b) => (b.direction !== undefined ? [[b, b.direction]] : [])));
  const at = (p: Pos) => belts.find((b) => same(b, p));
  const ahead = (p: Pos, d: number): Pos => ({ x: p.x + STEP[d]![0], y: p.y + STEP[d]![1] });
  const back = (d: number) => (d + 8) % 16;
  /** The belt on the tile d from p, lost or standing, and its direction where known; not one that points back at p. */
  const next = (p: Pos, d: number): { lost?: Loss; direction?: number } | undefined => {
    const q = ahead(p, d), l = at(q), direction = l ? out.get(l) : ends.find((e) => same(e, q))?.direction;
    return (l || direction !== undefined) && direction !== back(d) ? { ...(l ? { lost: l } : {}), ...(direction !== undefined ? { direction } : {}) } : undefined;
  };
  /** The ways items come into this tile, from anything but `except`. */
  const feeds = (p: Pos, except?: Pos): number[] => [0, 4, 8, 12].filter((d) => {
    const q = ahead(p, back(d));
    if (except && same(q, except)) return false;
    const l = at(q);
    return (l ? out.get(l) : ends.find((e) => same(e, q))?.direction) === d;
  });
  /** A turn from b towards d can be the line going on: a lost belt nothing else feeds, or a standing one that runs on that way. */
  const goesOn = (b: Pos, d: number): boolean => {
    const n = next(b, d);
    if (!n) return false;
    return n.lost && !out.has(n.lost) ? !feeds(n.lost, b).length : n.direction === d;
  };
  const straightOn = (): boolean => {
    let moved = false;
    for (const b of belts) {
      const [coming, more] = out.has(b) ? [] : feeds(b);
      if (coming === undefined || more !== undefined) continue;
      const n = next(b, coming);
      if (!n) continue;
      const sides = [(coming + 4) % 16, (coming + 12) % 16];
      // a standing belt that leads away beside it, or a bend ahead with a free line beside: two answers
      if (sides.some((d) => goesOn(b, d) && (!next(b, d)!.lost || (!n.lost && n.direction !== coming)))) continue;
      out.set(b, coming);
      moved = true;
    }
    return moved;
  };
  /** One end of a line: turn into the one belt that goes on, or (nothing beside) end as it came. */
  const turn = (): boolean => belts.some((b) => {
    const [coming, more] = out.has(b) ? [] : feeds(b);
    if (coming === undefined || more !== undefined || next(b, coming)) return false;
    const beside = [(coming + 4) % 16, (coming + 12) % 16].filter((d) => next(b, d));
    const on = beside.filter((d) => goesOn(b, d));
    const d = on.length === 1 ? on[0] : beside.length ? undefined : coming;
    if (d !== undefined) out.set(b, d);
    return d !== undefined;
  });
  /** The line's start was taken too: the way into what is known. */
  const backwards = (): boolean => belts.some((b) => {
    if (out.has(b)) return false;
    const fed = feeds(b);
    if (fed.length === 1) return false; // its line was followed forwards: what is left open there stays open
    const around = [0, 4, 8, 12].filter((d) => next(b, d));
    const straight = around.filter((d) => next(b, d)!.direction === d);
    const only = around.length === 1 && !fed.length ? around[0]! : undefined;
    const nd = only === undefined ? undefined : next(b, only)!.direction;
    const d = straight.length === 1 ? straight[0] : !straight.length && nd !== undefined && !feeds(ahead(b, only!), b).length ? only : undefined;
    if (d !== undefined) out.set(b, d);
    return d !== undefined;
  });
  while (straightOn() || turn() || backwards());
  return out;
}

export function groups(open: Loss[]): Loss[][] {
  const left = [...open], out: Loss[][] = [];
  while (left.length) {
    const g = [left.shift()!];
    for (let i = 0; i < g.length; i++) for (let j = left.length - 1; j >= 0; j--) if (dist(g[i]!, left[j]!) <= GROUP_TILES) g.push(...left.splice(j, 1));
    out.push(g);
  }
  return out;
}

/** A belt, pole, inserter or the like of a production line: something of the base stands near it, or its belt goes on. */
export const ofLine = (l: Loss): boolean => !!l.cut || (LINE_KINDS.has(l.kind) && (!!l.near || !!l.ends?.length));

/** What of a line goes first: a cut before boilers, refineries or a whole part of the power net (-2), any other cut (-1), what everything behind it hangs on (0), then what fills it (1: drills and pumpjacks), then the inserters (2). */
export const lineRank = (l: Loss): number => (l.cut ? (l.cut.first ? -2 : -1) : l.kind === 'mining-drill' ? 1 : l.kind === 'inserter' ? 2 : 0);

/** A turret open this long ranks with everything else that is no covered turret. */
export const AGED_MS = 3 * 60_000;
const agedTurret = (book: LossBook, l: Loss): boolean => l.kind === 'ammo-turret' && book.now - l.at >= AGED_MS;
/** With zones: this long after its first loss a group in another agent's zone is anybody's. */
export const ZONE_WAIT_MS = 10 * 60_000;
/** More than half of the turrets within 12 tiles of this one, itself among at least two, are lost. */
function broken(book: LossBook, l: Loss): boolean {
  const down = book.list.filter((o) => !o.done && o.kind === 'ammo-turret' && dist(o, l) <= 12);
  const up = book.turrets.filter((t) => dist(t, l) <= 12 && !down.some((o) => same(o, t))).length;
  return down.length + up >= 2 && down.length > up;
}

/** -6 to -2: part of a line others depend on, cuts first (lineRank); -1: a turret of a broken defence line; 0: a turret open AGED_MS; 1: a turret with no loaded one near, and everything else; 2: a turret whose neighbours still shoot. */
function rank(book: LossBook, l: Loss): number {
  if (ofLine(l)) return lineRank(l) - 4;
  if (l.kind === 'ammo-turret' && broken(book, l)) return -1;
  if (agedTurret(book, l)) return 0;
  if (l.kind !== 'ammo-turret') return 1;
  return book.turrets.some((t) => t.ammo > 0 && !same(t, l) && dist(t, l) <= 12) ? 2 : 1;
}

/** So near a known nest only robots build: no agent walks there, or past one, for a rebuild job. */
export const ROBOTS_ONLY_TILES = 60;
/** From this near a part an agent builds it without a walk. */
const AT_HAND_TILES = 10;
/** The nest that keeps an agent at `from` off the job for this part: near the part, or beside the straight way there (not one it stands by already). */
export function nestOffWay(from: Pos, l: Pos, nests: Nest[]): Nest | undefined {
  const d = dist(from, l);
  if (d <= AT_HAND_TILES) return undefined;
  return nests.find((n) => {
    if (dist(n, l) <= ROBOTS_ONLY_TILES) return true;
    const t = Math.max(0, Math.min(1, ((n.x - from.x) * (l.x - from.x) + (n.y - from.y) * (l.y - from.y)) / (d * d)));
    return dist(n, from) > ROBOTS_ONLY_TILES && dist(n, { x: from.x + t * (l.x - from.x), y: from.y + t * (l.y - from.y) }) <= ROBOTS_ONLY_TILES;
  });
}

/** The group this agent rebuilds now, claimed for it; undefined when there is none it may take. */
export function claimGroup(book: LossBook, agent: string, from: Pos, nests: Nest[] = [], /** Its group is not for this agent now. */ rests: (l: Loss) => boolean = () => false, /** This part alone is not: the others of its group are. */ never: (l: Loss) => boolean = () => false): Loss[] | undefined {
  const now = book.now;
  const free = (l: Loss) => !l.by || l.by === agent || book.absent(l.by);
  const all = groups(book.list.filter((l) => isListed(l) && !tired(l, now) && !barred(book, agent, l) && !paused(l, now) && !never(l)));
  for (const g of all) { // a new loss joined two holders' groups: one of them has it all, or neither could take it
    const n = new Map<string, number>();
    for (const l of g) if (l.by && !book.absent(l.by)) n.set(l.by, (n.get(l.by) ?? 0) + 1);
    if (n.size < 2) continue;
    const winner = [...n].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]![0];
    for (const l of g) if (l.by && !l.running && !l.call) hold(l, winner, now); // one being built or called for stays with who does it
  }
  // another agent's zone: left to it for ZONE_WAIT_MS, unless this agent has the group or an order for the place
  const foreign = (g: Loss[]) => !!book.foreign && g.every((l) => book.foreign!(agent, l)) && !g.some((l) => l.by === agent || book.ordered?.(agent, l)) && now - Math.min(...g.map((l) => l.at)) < ZONE_WAIT_MS;
  const ready = all.filter((g) => !foreign(g) && !g.some(rests) && g.every((l) => free(l) && (l.restUntil ?? 0) <= now)
    && !g.some((l) => now - l.at < QUIET_MS || book.hot.some((h) => now - h.at < QUIET_MS && dist(h, l) <= HOT_TILES)));
  const near = (g: Loss[]) => Math.min(...g.map((l) => dist(l, from)));
  const best = (g: Loss[]) => Math.min(...g.map((l) => rank(book, l)));
  const held = (g: Loss[]) => (g.some((l) => l.by === agent) ? 0 : 1);
  // among equals the longest waiting turret first: nearer new belts must not keep it waiting
  const waited = (g: Loss[]) => Math.min(book.now, ...g.filter((l) => agedTurret(book, l)).map((l) => l.at));
  const g = ready.sort((a, b) => held(a) - held(b) || best(a) - best(b) || waited(a) - waited(b) || near(a) - near(b)).find((g) => !wayBarred(book, g, from, nests));
  if (!g) return undefined;
  for (const l of book.list) if (l.by === agent && !g.includes(l)) release(l); // one group at a time
  for (const l of g) hold(l, agent, now);
  return g.sort((a, b) => rank(book, a) - rank(book, b) || dist(a, from) - dist(b, from));
}

/** Only cheap things, with nothing else of the base known near: not worth more than one try. */
const lone = (book: LossBook, g: Loss[]): boolean =>
  g.every((l) => CHEAP.has(l.kind) && !l.cut && !l.near && !l.ends?.length && !book.turrets.some((t) => dist(t, l) <= NEAR_TILES));

const summary = (group: Loss[]): { what: string; centre: string } => {
  const counts = new Map<string, number>();
  for (const l of group) { const n = l.recipe && l.kind === 'assembling-machine' ? `${l.name} (${l.recipe})` : l.name; counts.set(n, (counts.get(n) ?? 0) + 1); }
  return { what: [...counts].map(([n, c]) => `${c} ${n}`).join(', '), centre: `${Math.round(group.reduce((s, l) => s + l.x, 0) / group.length)}, ${Math.round(group.reduce((s, l) => s + l.y, 0) / group.length)}` };
};

export type Entry = { name: string; x: number; y: number; direction?: 'north' | 'east' | 'south' | 'west' /* of a ghost also those between, as build_ghosts */; recipe?: string; underground?: 'input' | 'output' };
/** Which way these face decides whether they work: without it they are not built. */
const FACED = new Set(['underground-belt', 'pipe-to-ground', 'splitter', 'inserter', 'mining-drill', 'fluid-turret', 'boiler', 'generator', 'pump', 'storage-tank', 'gate']);
const PLANT_KINDS = new Set(['boiler', 'generator', 'pipe', 'pipe-to-ground', 'pump', 'offshore-pump', 'storage-tank']);
/** What is noted as gone of steam plants and their pipes and was not built again: near it no boiler is turned (rig/src/plant.ts). */
export const lostOfPlants = (list: Loss[]): { name: string; x: number; y: number }[] => list.filter((l) => PLANT_KINDS.has(l.kind) && (!l.done || l.closed?.startsWith('not possible'))).map(({ name, x, y }) => ({ name, x, y }));
/** Machines that always have fluid sides, whatever their recipe. */
const FLUID_SIDES = new Set(['chemical-plant', 'oil-refinery', 'foundry', 'cryogenic-plant', 'electromagnetic-plant', 'biochamber']);
export const mustFace = (l: Loss): boolean => BELT.test(l.name) || FACED.has(l.kind) || FLUID_SIDES.has(l.name) || !!l.front;
/** The build_plan entries of these losses, the loss each stands for, and the ones whose facing nobody knows (they stay open). A known facing
 * always goes into the entry: build_plan builds what has none facing north. A flamethrower turret noted between two directions comes back in
 * the next one clockwise, one with its ghost exactly. */
export function planOf(group: Loss[]): { entries: Entry[]; of: Loss[]; unknown: Loss[] } {
  const dirs = beltDirections(group);
  const way = (l: Loss, d: number) => (d % 4 ? (l.ghost && DIRS[d]) || DIRS[(d + 2) % 16] : DIRS[d]) as Entry['direction'];
  const entries: Entry[] = [], of: Loss[] = [], unknown: Loss[] = [];
  for (const l of group) {
    const d = dirs.get(l) ?? l.direction;
    if (mustFace(l) && (d === undefined || (l.kind === 'underground-belt' && !l.underground))) { unknown.push(l); continue; }
    of.push(l);
    entries.push({ name: l.name, x: l.x, y: l.y, ...(mustFace(l) || d ? { direction: way(l, d!) } : {}), ...(l.recipe && l.kind === 'assembling-machine' ? { recipe: l.recipe } : {}), ...(l.underground ? { underground: l.underground } : {}) });
  }
  return { entries, of, unknown };
}

/** A part whose facing nobody knows, named with what stands beside it. */
export const unknownLine = (l: Loss): string => {
  const ends = (l.ends ?? []).map((e) => `${e.name} at ${e.x}, ${e.y}${e.direction === undefined ? '' : ` ${e.name === 'pipe-to-ground' ? 'opening' : 'running'} ${DIRS[e.direction]}`}`);
  if (l.kind !== 'inserter' && !BELT.test(l.name) && !['underground-belt', 'splitter', 'pipe-to-ground', 'mining-drill'].includes(l.kind)) return `${l.name} at ${l.x}, ${l.y}`;
  return `${l.name} at ${l.x}, ${l.y} (${ends.length ? `standing beside it: ${ends.join(', ')}` : `no ${l.name.startsWith('pipe') ? 'pipe' : 'belt'} seen standing beside it`})`;
};

/** The machine known nearest to the lost parts of a line: probably what waits for them. */
export function standsStill(group: Loss[], memory: Memory): string | undefined {
  const parts = group.filter(ofLine);
  const away = (p: Pos) => Math.min(...parts.map((l) => dist(l, p)));
  const m = knownStanding(memory).filter((p) => p.name && /assembling-machine|^lab$|furnace|boiler|steam-engine/.test(p.name) && away(p) <= STILL_TILES).sort((a, b) => away(a) - away(b))[0];
  if (!m) return undefined;
  const { recipe } = lookedAt(memory, m.name!, m);
  return `${m.name}${recipe ? ` (${recipe})` : ''} at ${m.x}, ${m.y} probably stands still until this line is back.`;
}
const STILL_TILES = 32;

/** The job as the model reads it: short, the parts themselves are rebuild_losses' business. */
/** researched: laser turrets are, also when this job has no case for one. */
export function rebuildText(group: Loss[], still?: string, lasers?: LaserJob, researched = !!lasers): string {
  const { unknown } = planOf(group);
  const { what, centre } = summary(group);
  const [x, y] = centre.split(', ').map(Number) as [number, number];
  const radius = Math.ceil(Math.max(...group.map((l) => Math.hypot(l.x - x, l.y - y)))) + 1;
  return [
    `Rebuild first, before your goal: biters destroyed ${what} round ${centre} and are gone. You alone have this job (an owner's FIRST job still comes before it). ${lasers?.n ? bringText(lasers) : researched ? 'Take what it needs from a team stock first' : 'Take gun turrets and magazines from a team stock first'}; craft only what no stock holds. Get the parts all at once.${lasers?.n && lasers.n > lasers.bag ? ' If you cannot get there, call rebuild_losses all the same.' : ''}`,
    still ?? '',
    `Then call rebuild_losses with x ${x}, y ${y}, radius ${radius}, reason "": it builds them back as they stood (direction, recipe), crafts what your bag lacks and marks them done.`,
    unknown.length ? `Which way these faced is not known: ${unknown.slice(0, 8).map(unknownLine).join('; ')}${unknown.length > 8 ? ` and ${unknown.length - 8} more` : ''}. Look at what stands beside them (look_around) and build them as the line runs.` : '',
    !group.some((l) => l.kind === 'ammo-turret') ? '' : lasers ? turretText(lasers) : researched ? NO_ROUNDS : 'Load 10 magazines into each turret you build.',
    'Then call finish_task with status done.',
  ].filter(Boolean).join('\n');
}

/** An agent as the board knows it now. fighting: in the last seconds; urgent: an urgent order runs or waits; attacks: the live ones it is called to. */
export type Worker = Pos & { name: string; fighting: boolean; urgent: boolean; /** An urgent order of the lead or the owner is open and not reported. */ holds?: boolean; /** It holds the combat role and others live here. */ role?: boolean; /** The places its open orders name. */ named?: Pos[]; /** Flies a rocket or builds a platform. */ busy?: boolean; arms?: Arms; attacks: Pos[] };
export type Crew = { who?: Worker[] };

export type LossFailure = 'read' | 'board' | 'job';
export type LossTrackerOptions = { board: Board; agent: string; memory: Memory; read: (places: Loss[]) => Promise<LossRead>; now?: () => number; /** Told once for each kind of failure. */ failed?: (kind: LossFailure, error: string) => void; /** Fetches a job's turrets and magazines from the team's stocks before the model sees it (stocks.ts). */ supply?: (need: { turrets: number; magazines: number }) => Promise<string | undefined>; /** This agent's gun and magazines: a job outside the loaded turrets needs them (arms-first.ts). */ arms?: () => Promise<Arms | undefined>; /** Told when a job rests for want of them. */ waits?: (why: string) => void; /** Judges the list under the board's lock after every read: who mends a broken line now (losses-line.ts). */ judge?: (book: LossBook & Crew) => void; /** Before that: this agent looks which broken lines it could mend (losses-line.ts). */ survey?: () => Promise<void> | undefined; beatMs?: number; /** Takes the gun-turret ghosts of written-off places off the map (losses-lasers.ts); called between turns only. */ unghost?: (spots: Pos[]) => Promise<boolean | undefined>; /** Which of a job's lost gun turrets go up as lasers and where those lie; without it, or when it fails, all stay gun turrets. */ lasers?: (guns: Loss[]) => Promise<LaserPlan | undefined> };

/** What the agent is short of for a job outside the turrets; fetch: the stocks may have it, else the job rests for it. */
type Short = { fetch: boolean; turrets: number; magazines: number };
/** Groups looked at for one job when the first ones are not for this agent. */
const MAX_LOOKS = 5;
/** No new group of ghosts is begun after this, between two turns. */
const UNGHOST_MS = 60_000;

/** One agent's end of the list: scan() notes what its alerts and screen say; job() is the rebuild job when it is this agent's turn. */
export function lossTracker(o: LossTrackerOptions) {
  const now = o.now ?? Date.now;
  let scannedAt = -Infinity, position: Pos = { x: 0, y: 0 }, scanning: Promise<void> | undefined;
  let held = { key: '', turns: 0, left: 0 };
  const asked = new Set<string>(), fed = new Set<string>();
  const surface = o.board.surface; // a tracker is made for one surface
  const details = new Details(o.board.dir, undefined, undefined, surface), nests = new TeamNests(o.board.dir, surface);
  let harvested = -1;
  let unnamed: Loss[] = []; // to be named in the next attack line
  const armless = new ArmsRest(); // the losses outside the turrets that this agent leaves to an armed teammate
  const spotOf = (l: Loss) => `${l.name}@${l.x},${l.y}`;
  const noted = new Set<string>(); // squares of ROBOTS_ONLY_TILES whose leaving was written on the board
  const told = new Set<LossFailure>();
  const fail = (kind: LossFailure, e: unknown): undefined => {
    if (!told.has(kind)) { told.add(kind); o.failed?.(kind, String((e as Error)?.message ?? e).slice(0, 300)); }
    return undefined;
  };
  const read = async () => {
    let kind: LossFailure = 'board';
    try {
      // written: a loss closed as written off may still reopen, with nothing else to judge the list for; after an hour it does not count
      // broken: a long belt, whose line for the team comes again, also when its losses are too old for the list
      const { places, written, broken } = await o.board.losses(o.agent, (book) => ({ broken: !!book.ways?.some((w) => w.broken), places: book.list.filter((l) => !l.done), written: book.list.some((l) => l.closed === WRITTEN && book.now - l.at < KEEP_MS) }), { read: true });
      kind = 'read';
      // the read looks at the first MAX_PLACES only: the nearest to where the agent was, so a long list is still seen to stand
      const r = await o.read(places.sort((a, b) => dist(a, position) - dist(b, position)));
      // a move is noticed a moment after it happened: a read of another surface than the list's is of no page here
      const moved = () => o.board.surface !== surface || (r.surface !== undefined && r.surface !== surface);
      if (moved()) return;
      position = r.position;
      kind = 'board';
      const v = o.memory.version;
      await details.add(v !== harvested ? factsOf(o.memory) : [], r.tick); // also writes what waited
      harvested = v;
      if (moved()) return;
      let left: string[] = [];
      if (places.length) await o.survey?.()?.catch(() => {}); // unread: the call is judged by what was found before
      if (places.length || written || broken || r.lost.length || r.hot.length || nests.news(o.memory)) await o.board.losses(o.agent, (book) => {
        noteLosses(book, r, o.memory, asked, details.lookup());
        if (nests.news(o.memory)) nests.add(o.memory, r.tick, { agent: o.agent, book });
        const near = nests.list();
        noteFeeds(book, near, o.memory, fed);
        writeOffCovered(book, o.agent, o.memory);
        const ways = judgeWays(book, basePlaces(o.memory));
        judgePlaces(book, near);
        left = [...newlyLeft(book, near, noClearing(o.memory, r.tick), lasersKnown(o.memory)), ...ways];
        for (const l of book.list) if (l.lone && !l.done && !l.told) { l.told = true; unnamed.push(l); }
        o.judge?.(book);
      });
      for (const line of left) await o.board.message(o.agent, 'all', line, null, true);
    } catch (e) { fail(kind, e); }
  };
  /** At most every 5 s. A failed read or a busy board is no news. */
  const scan = (): Promise<void> => {
    if (!scanning && now() - scannedAt >= SCAN_EVERY_MS) {
      scannedAt = now();
      scanning = read().finally(() => { scanning = undefined; });
    }
    return scanning ?? Promise.resolve();
  };
  /** The walk to the stocks and back can take minutes: what this agent holds stays its own. */
  const fetchParts = async ({ turrets, magazines }: Omit<Short, 'fetch'>): Promise<string | undefined> => {
    const beat = () => void o.board.losses(o.agent, (book) => prepared(book.list, o.agent, book.now)).catch(() => {});
    beat();
    const timer = setInterval(beat, o.beatMs ?? 10_000);
    try { return await o.supply!({ turrets, magazines }).catch(() => undefined); }
    finally { clearInterval(timer); beat(); }
  };
  const unghost = async (): Promise<void> => {
    if (!o.unghost) return;
    const due = await o.board.losses(o.agent, (book) => book.list.filter((l) => l.ghostOff && (l.ghostRest ?? 0) <= book.now).map(({ name, x, y }) => ({ name, x, y })));
    const until = now() + UNGHOST_MS;
    for (const g of ghostGroups(due)) {
      if (now() > until) return; // the others at the next turn
      const gone = await o.unghost(g.map(({ x, y }) => ({ x, y }))).catch(() => false);
      await o.board.losses(o.agent, (book) => {
        for (const l of book.list) {
          if (!l.ghostOff || !g.some((d) => d.name === l.name && same(d, l))) continue;
          if (gone) l.noGhost = true;
          if (gone || l.ghostOff >= GHOST_TRIES) { delete l.ghostOff; delete l.ghostRest; continue; }
          l.ghostRest = book.now + PAUSES_MS[Math.min(l.ghostOff, PAUSES_MS.length) - 1]!;
          l.ghostOff++;
        }
      });
    }
  };
  const next = async (): Promise<string | undefined> => {
      if (!scanning) scannedAt = -Infinity; // a job is given on what is there now
      await scan();
      await unghost();
      let left: string | undefined; // a group given up after its one try
      let turrets = 0, own = 0, arms = await o.arms?.().catch(() => undefined), fetched = false, short: Short | undefined;
      let plan: LaserPlan | undefined, ask: Loss[] | undefined, asks = 0; // which lost gun turrets become lasers is looked up once for each group, outside the board's lock
      const planned = new Set<string>();
      const off = new Map<string, string>(); // square -> the note for the board
      const known = nests.list(); // read once, not under the board's lock for every part
      const offLimits = (l: Loss): boolean => {
        const n = nestOffWay(position, l, known);
        if (!n) return false;
        const square = `${Math.floor(l.x / ROBOTS_ONLY_TILES)},${Math.floor(l.y / ROBOTS_ONLY_TILES)}`;
        if (!noted.has(square)) off.set(square, `Rebuild at ${Math.round(l.x)}, ${Math.round(l.y)} is not walked to (robots build it inside their network only): the nest at ${Math.round(n.x)}, ${Math.round(n.y)} is near it or the way there.`);
        return true;
      };
      const claim = () => o.board.losses(o.agent, (book) => {
        short = ask = undefined; turrets = own = 0;
        const g = claimGroup(book, o.agent, position, known, (l) => byRobots(l, book.now) || armless.on(spotOf(l), book.now), offLimits);
        if (!g) return undefined;
        const lost = g.slice(0, MAX_JOB).filter((l) => l.kind === 'ammo-turret'), want = o.lasers && asks <= MAX_LOOKS ? lost.filter((l) => forLaser(book, l, o.memory)) : [];
        if (want.some((l) => !planned.has(placeKey(l)))) { ask = want.map((l) => ({ ...l })); return undefined; }
        // a turret that becomes a laser needs no turret or magazines fetched for it; every other one does
        const n = want.filter((l) => plan?.take.has(placeKey(l))).length, guns = lost.length - n;
        const lasers: LaserJob | undefined = plan && want.length ? { n, guns, bag: plan.bag, from: plan.from, dark: want.filter((l) => l.dark !== undefined).map(({ x, y }) => ({ x, y })), ...(plan.lacks ? { lacks: plan.lacks } : {}) } : undefined;
        if (arms && leadsOutside(position, g[0]!, loadedTurrets(book)) && !g.some((l) => book.ordered?.(o.agent, l))) {
          own = OWN_ROUNDS;
          const load = lasersKnown(o.memory) ? 0 : 10 * guns, mate = armedMate(book, o.agent, load), gun = hasGun(arms);
          if (!armedFor(arms, load)) {
            // rounds can be fetched, a gun lies in no stock: without one the walk for rounds is made only when nobody else can go
            const fetch = !fetched && !!o.supply && arms.magazines < own + load && (gun || !mate);
            if (fetch) { short = { fetch, turrets: guns, magazines: own + load }; return undefined; }
            if (mate && g.map((l) => armless.add(spotOf(l), book.now)).every(Boolean)) {
              for (const l of g) release(l);
              short = { fetch, turrets: guns, magazines: own + load };
              o.waits?.(`${summary(g).what} round ${summary(g).centre} lies outside the loaded turrets: ${arms.gun ?? 'no gun'}, ${arms.magazines} magazines of ${own + load}; left to an armed teammate for ${ARMS_REST_MS / 60_000} minutes`);
              return undefined;
            }
          }
        }
        // the group is known by its members: progress (fewer of them) gives the turns back
        const key = g.map((l) => `${l.x},${l.y}`);
        const again = key.some((k) => held.key.split(';').includes(k));
        if (!again || g.length < held.left) held = { key: '', turns: 0, left: g.length };
        held.key = key.join(';');
        const cheap = lone(book, g);
        if (held.turns >= (cheap ? 1 : JOB_TURNS)) {
          if (cheap && !g.some((l) => l.pauses)) { const s = summary(g); left = `Not rebuilt after one try, far from the rest of the base: ${s.what} round ${s.centre}.`; }
          for (const l of g) {
            release(l);
            l.restUntil = Math.max(l.restUntil ?? 0, book.now + REST_MS);
            if (l.pauses) continue; // refused for a passing reason: it only rests
            l.gaveUp = (l.gaveUp ?? 0) + 1;
            if (cheap) l.done = true; // a lone scrap nobody built in its turn
            else if (l.gaveUp >= GIVE_UPS && !l.cut) l.left = true;
          }
          held = { key: '', turns: 0, left: 0 };
          return undefined;
        }
        held.turns++;
        turrets = guns;
        const cut = g.find((l) => l.cut)?.cut;
        return rebuildText(g, cut ? cutLine(cut, book.now) : standsStill(g, o.memory), lasers, lasersKnown(o.memory));
      });
      const look = async (): Promise<string | undefined> => {
        let out = await claim();
        while (ask) {
          const guns: Loss[] = ask;
          asks++;
          for (const l of guns) planned.add(placeKey(l));
          plan = await o.lasers!(guns).catch(() => undefined);
          out = await claim();
        }
        return out;
      };
      let text = await look(), got: string | undefined;
      // each round either fetches, once, or lets a group rest: the next one is looked at, a few at most
      for (let i = 0; short && i < MAX_LOOKS; i++) {
        const s: Short = short;
        if (s.fetch) { fetched = true; got = await fetchParts(s); arms = await o.arms!().catch(() => undefined) ?? arms; }
        text = await look();
      }
      for (const [square, note] of off) { noted.add(square); await o.board.message(o.agent, 'all', note, null, true); }
      if (left) await o.board.message(o.agent, 'lead', left);
      if (text && turrets && o.supply) got = [got, await fetchParts({ turrets, magazines: (lasersKnown(o.memory) ? 0 : 10 * turrets) + own })].filter(Boolean).join('\n');
      return got && text ? `${text}\n${got}` : text;
  };
  return {
    scan,
    /** Reads now, whatever the last read's age. */
    async fresh(): Promise<void> { await scanning; scannedAt = -Infinity; await scan(); },
    /** The line on defence pieces left unbuilt, once: the board remembers that they were named. */
    told(): string | undefined {
      if (!unnamed.length) return undefined;
      const line = `Not to be rebuilt, no building stands near: ${lossLines(unnamed).join('; ')}.`;
      unnamed = [];
      return line;
    },
    /** The read under way, if any. */
    idle: (): Promise<void> => scanning ?? Promise.resolve(),
    /** Reads on a timer of its own, so that an alert is seen inside a long tool, a walk, a wait or a fight. Returns the stop. */
    watch(everyMs: number = WATCH_MS): () => void {
      const timer = setInterval(() => void scan(), everyMs);
      timer.unref();
      return () => clearInterval(timer);
    },
    job: (): Promise<string | undefined> => next().catch((e) => fail('job', e)),
  };
}
