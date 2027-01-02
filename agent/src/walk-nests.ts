// What every walk of an agent keeps clear of, wherever it is called from: the nests its team and its own looks know, and the places where
// one of the team was killed (losses-nests.ts holds both, safe-route.ts the distances, player.ts walks). A place in reach of a nest is walked
// to only under loaded turrets of ours: neither calling again nor an order opens it. A place out of every reach with no way round the nests
// is walked to when the agent calls again or an order names it. What was refused is kept in this process: after a restart it is said once more.
import type { Bridge } from '../../rig/src/bridge.ts';
import { readCombat, type Combat } from '../../rig/src/combat.ts';
import { ARMOUR } from '../../rig/src/routines/clear-nest.ts';
import { noteWorms, offWay, seenMobs, spot } from '../../rig/src/refuge.ts';
import type { Looks } from '../../rig/src/looks.ts';
import type { Memory } from '../../rig/src/memory.ts';
import { diedNear, diedPlaces } from './death.ts';
import { HOME } from '../../rig/src/place.ts';
import { tick, type Pos } from '../../rig/src/senses.ts';
import { readThreats, restoreNests, useKnown } from '../../rig/src/threats.ts';
import { placeKey } from '../../rig/src/place.ts';
import { nestReach, SEEN_TILES, type Danger } from '../../rig/src/safe-route.ts';
import { dropNests } from './threats-tool.ts';
import { NEST_TILES } from './trips.ts';
import { lastSeen, STANDS_MS, standsLoaded, type Board, type LaserFact, type LossBook, type TurretFact } from './board.ts';
import { COVER_TILES, knownNests, label, nestNear, nestTeam, noClearing, TeamNests, type Nest } from './losses-nests.ts';

const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
const at = (p: Pos) => `${Math.round(p.x)}, ${Math.round(p.y)}`;

/** The same place within this time and this near is asked for again. */
export const AGAIN_WITHIN_MS = 10 * 60_000, SAME_TILES = 10;
const refused = new WeakMap<object, (Pos & { at: number })[]>();
/** The agent was told why this place is not walked to: its next call for it goes there, unless it lies in reach of a nest. */
export function noteRefused(memory: object | undefined, to: Pos): void {
  if (memory) refused.set(memory, [...(refused.get(memory) ?? []).filter((r) => dist(r, to) > SAME_TILES), { x: to.x, y: to.y, at: Date.now() }].slice(-50));
}
/** So many loaded turrets this near a place open it again to an agent that died there. */
export const HELD_TURRETS = 4, HELD_TILES = 30;
/** The agent's own late deaths round a place or its nest, while too few turrets stand there. */
async function diedThere(memory: Memory, to: Pos, nest = nestNear(to, knownNests(memory))): Promise<ReturnType<typeof diedNear>> {
  if (!nest) return []; // out of every nest's reach (the way home): an old death near it says nothing
  const died = diedNear(memory, [to, nest]);
  return died.length && (await freshTurrets(memory)).filter((t) => dist(t, to) <= HELD_TILES).length < HELD_TURRETS ? died : [];
}
/** What is said to an agent that died there. */
const diedText = (died: ReturnType<typeof diedNear>): string => {
  const last = Math.round((Date.now() - Math.max(...died.map((d) => d.at))) / 60_000);
  return `you died ${died.length === 1 ? 'once' : `${died.length} times`} near there, last ${last} min ago, so calling again does not pass: place gun or laser turrets step by step from outside the nest's reach, or ask for a new set on the board (bodies do not vanish in this game)`;
};
export const reachText = (nest: Nest, to: Pos) => `a ${label(nest)} at ${at(nest)} is ${Math.round(dist(nest, to))} tiles from ${at(to)}`;
const diedRefusal = (nest: Nest, to: Pos, died: ReturnType<typeof diedNear>) => `not walked there, it lies in reach of a nest: ${reachText(nest, to)}, and ${diedText(died)}`;

/** A nest's place is open: no late death of this agent holds it, and turrets of ours cover it. */
const covered = async (memory: Memory, to: Pos, nest: Nest): Promise<boolean> =>
  !(await diedThere(memory, to, nest)).length && (diedNear(memory, [to, nest]).length > 0 || (await turrets(memory)).some((t) => dist(t, to) <= COVER_TILES));
/** An order's coordinates open a place this near to them. */
const ORDER_TILES = 16;
/** Words round an order's coordinates that keep the agent away from them, and how far round (characters). */
const KEEP_OFF = /\b(do not|don['’]?t|never) go\b|\bnot back\b|\b(stay|keep) (well )?(away|clear)\b/i, KEEP_OFF_CHARS = 60;
/** An open order that names a place at `to` and does not warn the agent off it. */
async function sentThere(team: NonNullable<ReturnType<typeof nestTeam>>, to: Pos): Promise<boolean> {
  if (!(await team.board.losses(team.agent, (b) => !!b.ordered?.(team.agent, to), { read: true }))) return false;
  return ((await (team.board as Partial<Pick<Board, 'orders'>>).orders?.(team.agent)) ?? []).some((o) => {
    const r = o.rect, named = [...o.text.matchAll(/(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)/g)].filter((m) => dist({ x: Number(m[1]), y: Number(m[2]) }, to) <= ORDER_TILES);
    if (named.length) return named.every((m) => !KEEP_OFF.test(o.text.slice(Math.max(0, m.index - KEEP_OFF_CHARS), m.index + m[0].length + KEEP_OFF_CHARS)));
    return !!r && Math.hypot(Math.max(r.x1 - to.x, 0, to.x - r.x2), Math.max(r.y1 - to.y, 0, to.y - r.y2)) <= ORDER_TILES && !KEEP_OFF.test(o.text);
  });
}
/** Why a place is walked to although a nest is at it or on the way; undefined: it is not. In reach of a nest only turrets of ours open it. */
export async function allowed(memory: Memory, to: Pos, nests = knownNests(memory)): Promise<string | undefined> {
  const nest = nestNear(to, nests);
  if (nest) return (await covered(memory, to, nest)) ? 'loaded turrets of ours cover it' : undefined;
  if (refused.get(memory)?.some((r) => Date.now() - r.at < AGAIN_WITHIN_MS && dist(r, to) <= SAME_TILES)) return 'you called again';
  const team = nestTeam(memory);
  return team && (await sentThere(team, to)) ? 'an order names the place' : undefined;
}

/** Turrets this agent saw empty or gone, by surface and place, and the game tick of that look. Of this process: the note on the board is corrected too, which a restart leaves. */
const spent = new WeakMap<object, Map<string, number>>();
const spentKey = (surface: string | undefined, t: Pos) => `${surface ?? ''} ${t.x},${t.y}`;
/** Notes of loaded turrets; one from before this agent saw the turret empty or gone does not count. */
const loadedNotes = (memory: Memory, surface: string | undefined) => (b: LossBook) => b.turrets.filter((t) => !t.dead && t.ammo > 0 && t.tick > (spent.get(memory)?.get(spentKey(surface, t)) ?? -Infinity)).map(({ x, y, tick }) => ({ x, y, tick }));
/** Turrets that need power and had it at the last look of anybody. */
const powered = (b: LossBook) => (b.lasers ?? []).filter((l) => l.power && !l.dead);
/** The team's turrets that can shoot, by the board and what this agent has seen since: gun turrets with ammunition, lasers with power. */
export const turrets = async (memory: Memory): Promise<Pos[]> => { const team = nestTeam(memory), notes = team && loadedNotes(memory, team.board.surface); return team ? (await team.board.losses(team.agent, (b) => [...notes!(b), ...powered(b)], { read: true })).map(({ x, y }) => ({ x, y })) : []; };
/** Those of them that somebody saw loaded in the last STANDS_MS (board.ts): the only ones a trip or a fight falls back to. */
export const freshTurrets = async (memory: Memory): Promise<(Pos & { /** ms since then */ age: number })[]> => {
  const team = nestTeam(memory), surface = team?.board.surface;
  if (!team) return [];
  return team.board.losses(team.agent, (b) => {
    const loaded = new Set(loadedNotes(memory, surface)(b).map(spot));
    return [...b.turrets.filter((t) => loaded.has(spot(t)) && standsLoaded(t, b.now)), ...powered(b).filter((l) => b.now - l.at <= STANDS_MS)].map((t) => ({ x: t.x, y: t.y, age: b.now - lastSeen(t) }));
  }, { read: true });
};

/** Those of them that somebody saw in the last OUTLINE_MS: the line a coded trip starts from. Older notes may be of turrets that fell unseen. */
export const OUTLINE_MS = 3 * 3600_000;
export const outlineTurrets = async (memory: Memory): Promise<Pos[]> => {
  const team = nestTeam(memory), surface = team?.board.surface;
  return team ? team.board.losses(team.agent, (b) => { const loaded = new Set(loadedNotes(memory, surface)(b).map(spot)); return [...b.turrets.filter((t) => loaded.has(spot(t))), ...powered(b)].filter((t) => b.now - lastSeen(t) <= OUTLINE_MS).map(({ x, y }) => ({ x, y })); }, { read: true }) : [];
};

const LISTED = 24; // turrets a look lists at the most (combat.ts): a full list says nothing of one that is not in it
const EDGE = 1; // tiles from the edge of the screen: nearer to it a missing one says nothing
/** Turrets noted as loaded that this look shows empty, or not at all where they stood: no refuge from now on, here and on the board. */
export async function turretsSeen(memory: Memory, c: Pick<Combat, 'tick' | 'position' | 'half' | 'turrets'>): Promise<void> {
  const team = nestTeam(memory), half = c.half;
  if (!team || !half) return; // the map is open: nothing round the body is on the screen
  const surface = team.board.surface, facts: TurretFact[] = [];
  for (const t of await team.board.losses(team.agent, loadedNotes(memory, surface), { read: true })) {
    if (t.tick > c.tick) continue; // loaded after the look
    const there = c.turrets.find((q) => dist(q, t) < 0.5), shows = Math.abs(t.x - c.position.x) <= half.x - EDGE && Math.abs(t.y - c.position.y) <= half.y - EDGE;
    if (there ? there.loaded !== false : !shows || c.turrets.length >= LISTED) continue;
    let mine = spent.get(memory);
    if (!mine) spent.set(memory, (mine = new Map()));
    mine.set(spentKey(surface, t), c.tick);
    facts.push({ x: t.x, y: t.y, ammo: 0, tick: c.tick, ...(there ? {} : { dead: true }) });
  }
  if (facts.length) await team.board.turretLooks?.(team.agent, facts);
}

/** The turrets that need power on this screen, with it or without; one noted where the screen shows none is gone. */
async function lasersSeen(memory: Memory, c: Pick<Combat, 'tick' | 'position' | 'half' | 'turrets'>): Promise<void> {
  const team = nestTeam(memory)!, half = c.half!, facts: LaserFact[] = c.turrets.filter((t) => t.laser).map((t) => ({ x: t.x, y: t.y, tick: c.tick, power: !!t.loaded }));
  if (!team.board.laserLooks) return;
  if (c.turrets.length < LISTED) for (const l of await team.board.losses(team.agent, (b) => (b.lasers ?? []).filter((n) => !n.dead && n.tick <= c.tick).map(({ x, y }) => ({ x, y })), { read: true })) {
    if (Math.abs(l.x - c.position.x) <= half.x - EDGE && Math.abs(l.y - c.position.y) <= half.y - EDGE && !c.turrets.some((t) => dist(t, l) < 0.5)) facts.push({ ...l, tick: c.tick, power: false, dead: true });
  }
  if (facts.length) await team.board.laserLooks(team.agent, facts);
}

/** The screens on the way keep the notes true: at most one look in this time is told. */
export const SHOWN_EVERY_MS = 10_000;
const shownAt = new WeakMap<object, number>();
/** What any look at the screen says of the noted turrets: gone or empty as above, and those it shows loaded were seen now. */
export async function turretsShown(memory: Memory, c: Pick<Combat, 'tick' | 'surface' | 'position' | 'half' | 'turrets'>, now = Date.now()): Promise<void> {
  const team = nestTeam(memory);
  if (!team || !c.half || (c.surface !== undefined && c.surface !== (team.board.surface ?? HOME)) || now - (shownAt.get(memory) ?? -Infinity) < SHOWN_EVERY_MS) return;
  shownAt.set(memory, now);
  await turretsSeen(memory, c);
  await lasersSeen(memory, c);
  const loaded = c.turrets.filter((t) => t.loaded && !t.laser);
  if (loaded.length) await team.board.turretLooks?.(team.agent, loaded.map(({ x, y }) => ({ x, y, ammo: 0, tick: c.tick, shown: true })));
}

/** Can meet what comes on a walk: heavy armour or better, and ammunition. */
export const canFight = (c: Pick<Combat, 'armour' | 'loadedSlot' | 'magazines' | 'spare'>): boolean => ARMOUR.includes(c.armour ?? '') && (c.loadedSlot !== null || c.magazines + c.spare > 0);
/** Enemies seen in the last 10 minutes (refuge.ts) and the agent's own death places, as what a walk keeps clear of. tick: now. */
export function waryOf(bridge: object, memory: Memory, tick: number, now = Date.now()): Danger[] {
  return [
    ...seenMobs(bridge, tick).map((u) => ({ x: u.x, y: u.y, tiles: SEEN_TILES, died: `an enemy was seen ${Math.max(0, Math.round((tick - u.tick) / 3600))} min ago` })),
    ...diedPlaces(memory, now).map((d) => ({ x: d.x, y: d.y, tiles: SEEN_TILES, died: `you died ${Math.round((now - d.at) / 60_000)} min ago` })),
  ];
}

/** From here on the walks of this client know what the agent and its team know. */
export function useWalkNests(bridge: object, memory: Memory): void {
  useKnown(bridge, {
    gone: async (nests) => {
      dropNests({ p: { bridge }, memory }, (n) => nests.some((m) => dist(m, n) < 1.5));
      const team = nestTeam(memory);
      if (!team) return;
      const at = await tick(bridge as Parameters<typeof tick>[0]); // just after the look that showed them gone
      await team.board.losses(team.agent, () => new TeamNests(team.board.dir, team.board.surface).drop(nests, at));
    },
    dangers: async () => {
      const team = nestTeam(memory), shared = team && new TeamNests(team.board.dir, team.board.surface);
      if (shared) restoreNests(bridge, shared.revived());
      return [...knownNests(memory), ...(shared?.deaths() ?? [])];
    },
    wary: async (player) => {
      if (!seenMobs(bridge, 0).length && !diedPlaces(memory).length) return undefined; // nothing but nests: no look, the walk goes as ever
      const c = await readCombat(bridge as Bridge, player);
      return canFight(c) ? undefined : waryOf(bridge, memory, c.tick);
    },
    turrets: () => turrets(memory),
    turretsSeen: (c) => turretsSeen(memory, c),
    allows: (to) => allowed(memory, to, knownNests(memory, noteWorms(bridge, []))),
    barred: async (to) => {
      const nests = knownNests(memory, noteWorms(bridge, [])), nest = nestNear(to, nests);
      if (!nest) return undefined; // the way home: a second call passes
      const died = await diedThere(memory, to, nest);
      return died.length ? diedText(died) : 'calling again or an order does not change that';
    },
    noClearing: async () => noClearing(memory, await tick(bridge as Parameters<typeof tick>[0]).catch(() => Infinity)),
    saw: async (nests, at) => { const team = nestTeam(memory); if (team) await team.board.losses(team.agent, () => new TeamNests(team.board.dir, team.board.surface).saw(nests, at)); },
  });
}

type Asking = { looks?: unknown; self(): Promise<{ position: Pos; tick: number }> };
const parts = (h: Asking) => { const l = h.looks as { p?: { bridge?: object }; memory?: Memory } | undefined; return { memory: l?.memory, bridge: l?.p?.bridge }; };
/** The nests this agent, its team and its client know. */
export function nestsFor(h: Asking): Nest[] { const { memory, bridge } = parts(h); return knownNests(memory, bridge ? noteWorms(bridge, []) : []); }

/** Tiles of map round the nests asked about, and round the first of them when the map cannot show them all. */
const SHOWN = 8, CLOSE = 64, CHECKED = 200;
/** A nest looked at is not looked at again for this long (game ticks: 5 minutes). Kept in this process: after a restart it is looked at once more. */
export const LOOK_AGAIN_TICKS = 18_000;
const lookedAt = new WeakMap<object, Map<string, number>>();
/**
 * Before a refusal because of remembered nests: the map is opened once on those by the ways to these places, and what it no longer
 * shows of them is forgotten (readThreats). Under fog they stay. long_belt reads the map itself and does not come here.
 * Answers those of them it did not get to: the map could not show them together with the others.
 */
export async function checkNests(looks: unknown, from: Pos, targets: Pos[], nests: Nest[]): Promise<Pos[]> {
  const l = looks as Partial<Looks> | undefined;
  const off = (n: Pos) => Math.min(...targets.map((to) => offWay(from, to, n)));
  const by = nests.filter((n) => off(n) <= NEST_TILES).sort((a, b) => off(a) - off(b)).slice(0, CHECKED);
  if (!by.length || !l?.map || !l.p) return [];
  const now = await tick(l.p.bridge).catch(() => undefined);
  if (now === undefined) return []; // without the clock no look: what was remembered refuses
  const on = placeKey(l.p.bridge), key = (n: Pos) => `${n.x},${n.y}`;
  let seen = lookedAt.get(on);
  if (!seen) lookedAt.set(on, (seen = new Map()));
  // a tick from before the look is another game's
  const due = by.filter((n) => { const at = seen.get(key(n)); return at === undefined || now < at || now - at >= LOOK_AGAIN_TICKS; });
  if (!due.length) return [];
  let tried = due;
  const around = (list: Pos[]) => ({ left_top: { x: Math.min(...list.map((n) => n.x)) - SHOWN, y: Math.min(...list.map((n) => n.y)) - SHOWN }, right_bottom: { x: Math.max(...list.map((n) => n.x)) + SHOWN, y: Math.max(...list.map((n) => n.y)) + SHOWN } });
  try {
    let shown = await l.map(around(due), { refresh: true, keepOpen: true });
    if (!shown.ok && /does not fit/.test(shown.reason)) {
      tried = due.filter((n) => dist(n, due[0]!) <= CLOSE);
      shown = await l.map(around(tried), { refresh: true, keepOpen: true });
    }
    if (!shown.ok) throw new Error(shown.reason);
    await readThreats(l.p.bridge, l.p.name, shown.value.rect, by);
  } catch (e) { // what was remembered stays, and refuses
    process.stderr.write(`${l.p.name}: the remembered nests could not be looked at: ${(e as Error).message}\n`);
  } finally {
    await l.p.closeMap?.().catch(() => {});
    for (const n of tried) seen.set(key(n), now); // also after a look that failed
  }
  return due.filter((n) => !tried.includes(n));
}

/** This agent died round that place lately. */
export const diedAt = (h: { looks?: unknown }, place: Pos): boolean => { const memory = (h.looks as { memory?: Memory } | undefined)?.memory; return !!memory && diedNear(memory, [place]).length > 0; };

/** For a walk a tool makes by itself (walkingFirst): the refusal when this agent died there lately and nothing opens the place. */
export async function deathBar(h: Asking, to: Pos): Promise<string | undefined> {
  const { memory } = parts(h);
  let nest = memory && nestNear(to, nestsFor(h));
  if (!memory || !nest) return undefined;
  const me = await h.self();
  if (dist(me.position, nest) <= dist(to, nest) || !(await diedThere(memory, to, nest)).length) return undefined;
  await checkNests(h.looks, me.position, [to], nestsFor(h));
  nest = nestNear(to, nestsFor(h));
  if (!nest) return undefined;
  const died = await diedThere(memory, to, nest);
  return died.length ? diedRefusal(nest, to, died) : undefined;
}

/** How far past a nest's reach the place named in a refusal lies. */
const CLEAR_TILES = 6;
/** A place out of every known nest's reach, from this nest on the side the agent stands on, or a quarter turn from it. */
function outOfReach(nest: Nest, from: Pos, nests: Nest[]): Pos | undefined {
  const side = Math.atan2(from.y - nest.y, from.x - nest.x), tiles = nestReach(nest) + CLEAR_TILES;
  return [0, 1, -1, 2, -2].map((n) => ({ x: Math.round(nest.x + tiles * Math.cos(side + n * Math.PI / 4)), y: Math.round(nest.y + tiles * Math.sin(side + n * Math.PI / 4)) })).find((p) => !nestNear(p, nests));
}

/** For a walk that ends in reach of a nest: the reason not to go, however often it is asked. Not on the way out, nor under loaded turrets of ours. */
export async function atNest(h: Asking, to: Pos): Promise<{ refuse: string } | { warning: string } | undefined> {
  const { memory } = parts(h);
  if (!memory) return undefined;
  let nest = nestNear(to, nestsFor(h));
  if (!nest) return undefined;
  const me = await h.self();
  if (dist(me.position, nest) <= dist(to, nest)) return undefined;
  if (await covered(memory, to, nest)) return undefined;
  await checkNests(h.looks, me.position, [to], nestsFor(h));
  nest = nestNear(to, nestsFor(h));
  if (!nest || (await covered(memory, to, nest))) return undefined;
  const died = await diedThere(memory, to, nest);
  if (died.length) return { refuse: diedRefusal(nest, to, died) };
  const free = outOfReach(nest, me.position, nestsFor(h));
  const step = free ? `walk_to ${at(free)}, which is out of its reach` : 'stay farther off';
  const clear = noClearing(memory, me.tick) ? '' : `; to have the nest gone, call clear_nest with x ${Math.round(nest.x)}, y ${Math.round(nest.y)} (dry_run true says what it takes)`;
  return { refuse: `not walked there, it lies in reach of a nest: ${reachText(nest, to)}. Calling again or an order does not change that. Next step: ${step}${clear}` };
}
