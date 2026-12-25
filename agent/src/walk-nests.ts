// What every walk of an agent keeps clear of, wherever it is called from: the nests its team and its own looks know, and the places where
// one of the team was killed (losses-nests.ts holds both, safe-route.ts the distances, player.ts walks). A walk past a nest is made only
// when an order names the place or the agent calls again. What was refused is kept in this process: after a restart it is said once more.
import type { Combat } from '../../rig/src/combat.ts';
import { noteWorms, spot } from '../../rig/src/refuge.ts';
import type { Memory } from '../../rig/src/memory.ts';
import { HOME } from '../../rig/src/place.ts';
import { tick, type Pos } from '../../rig/src/senses.ts';
import { useKnown } from '../../rig/src/threats.ts';
import { lastSeen, STANDS_MS, standsLoaded, type LaserFact, type LossBook, type TurretFact } from './board.ts';
import { COVER_TILES, knownNests, label, nestNear, nestTeam, noClearing, TeamNests, type Nest } from './losses-nests.ts';

/** The same place within this time and this near is asked for again. */
export const AGAIN_WITHIN_MS = 10 * 60_000, SAME_TILES = 10;
const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
const at = (p: Pos) => `${Math.round(p.x)}, ${Math.round(p.y)}`;

const refused = new WeakMap<object, (Pos & { at: number })[]>();
/** The agent was told why this place is not walked to: its next call for it goes there. */
export function noteRefused(memory: object | undefined, to: Pos): void {
  if (memory) refused.set(memory, [...(refused.get(memory) ?? []).filter((r) => dist(r, to) > SAME_TILES), { x: to.x, y: to.y, at: Date.now() }].slice(-50));
}
/** Why a place at a nest, or behind one, is walked to all the same; undefined: it is not. */
export async function allowed(memory: Memory, to: Pos): Promise<string | undefined> {
  if (refused.get(memory)?.some((r) => Date.now() - r.at < AGAIN_WITHIN_MS && dist(r, to) <= SAME_TILES)) return 'you called again';
  const team = nestTeam(memory);
  return team && (await team.board.losses(team.agent, (b) => !!b.ordered?.(team.agent, to), { read: true })) ? 'an order names the place' : undefined;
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

/** From here on the walks of this client know what the agent and its team know. */
export function useWalkNests(bridge: object, memory: Memory): void {
  useKnown(bridge, {
    dangers: async () => { const team = nestTeam(memory); return [...knownNests(memory), ...(team ? new TeamNests(team.board.dir, team.board.surface).deaths() : [])]; },
    turrets: () => turrets(memory),
    turretsSeen: (c) => turretsSeen(memory, c),
    allows: (to) => allowed(memory, to),
    noClearing: async () => noClearing(memory, await tick(bridge as Parameters<typeof tick>[0]).catch(() => Infinity)),
    saw: async (nests, at) => { const team = nestTeam(memory); if (team) await team.board.losses(team.agent, () => new TeamNests(team.board.dir, team.board.surface).saw(nests, at)); },
  });
}

type Asking = { looks?: unknown; self(): Promise<{ position: Pos; tick: number }> };
const parts = (h: Asking) => { const l = h.looks as { p?: { bridge?: object }; memory?: Memory } | undefined; return { memory: l?.memory, bridge: l?.p?.bridge }; };
/** The nests this agent, its team and its client know. */
export function nestsFor(h: Asking): Nest[] { const { memory, bridge } = parts(h); return knownNests(memory, bridge ? noteWorms(bridge, []) : []); }

/** For a walk that ends in reach of a nest: the reason not to go, the first time; then, or on an order, the warning. Not on the way out, nor under loaded turrets of ours. */
export async function atNest(h: Asking, to: Pos): Promise<{ refuse: string } | { warning: string } | undefined> {
  const { memory } = parts(h);
  if (!memory) return undefined;
  const nest = nestNear(to, nestsFor(h));
  if (!nest) return undefined;
  const me = await h.self();
  if (dist(me.position, nest) <= dist(to, nest)) return undefined;
  if ((await turrets(memory)).some((t) => dist(t, to) <= COVER_TILES)) return undefined;
  const what = `a ${label(nest)} at ${at(nest)} is ${Math.round(dist(nest, to))} tiles from ${at(to)}`, why = await allowed(memory, to);
  if (why) return { warning: `in reach of a nest: ${what}. Walked there because ${why}: go no farther in, and leave when biters come` };
  noteRefused(memory, to);
  const clear = noClearing(memory, me.tick) ? '' : `, or clear the nest first (clear_nest with x ${Math.round(nest.x)}, y ${Math.round(nest.y)}, dry_run true says what it takes)`;
  return { refuse: `not walked there, it lies in reach of a nest: ${what}. Stay farther off${clear}. If you must go there, call again` };
}
