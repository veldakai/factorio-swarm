// Is a place under fire now: enemies or fresh hits there, or one of the team killed there a moment ago. What waits for that is not built,
// whoever asks and however often; the answer says why, where it is safe to wait and when to ask again. rebuild_losses, build_ghosts and
// the line for open ghosts go by it. It reads what the combat look, the memory and the board have; no look of its own.
import type { Combat } from '../../rig/src/combat.ts';
import type { Memory } from '../../rig/src/memory.ts';
import { placeOf } from './stand-on.ts';
import { HOME } from '../../rig/src/place.ts';
import { CROWD_TILES, moves, pickRefuge, REFUGE_TILES, spot } from '../../rig/src/refuge.ts';
import type { Pos } from '../../rig/src/senses.ts';
import { direction } from '../../rig/src/threats.ts';
import type { Board } from './board.ts';
import { ownBodies, type DeadBody } from './bodies.ts';
import { DEATH_KIND, type DeathFact } from './death.ts';
import type { Loss } from './losses.ts';
import { nestTeam, TeamNests, type Nest } from './losses-nests.ts';
import { freshTurrets } from './walk-nests.ts';

/** An enemy this near a lost thing, or a hit there this recent, and the place is still under attack. */
export const ENEMY_TILES = 30;
export const HIT_MS = 8_000;
/** For what waits by fireNow a hit counts only this near: behind a line that holds, the work goes on. */
const HIT_TILES = 15;
/** With this many loaded turrets standing this near, a hit alone holds nothing up: the turrets hold. Also for losses-line.ts. */
export const TURRETS_HOLD = 3;
export const TURRET_TILES = 18;
/** So long after one of the team was killed within ENEMY_TILES of a ghost it is not built. */
export const DEATH_HOLD_MS = 10 * 60_000;
/** The line for open ghosts leaves out a place this long after enemies or a hit were last seen there: attacks come in waves. */
export const LULL_MS = 60_000;
/** This far from the trouble a body waits in the open: biters notice it from 30 tiles. */
const SAFE_TILES = 40;

const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
const at = (p: Pos) => `${Math.round(p.x)}, ${Math.round(p.y)}`;

/** Why nothing is built there yet: what is seen and where, and the longest to wait. undefined: build. */
export function underAttack(c: Combat, losses: Loss[], now: number, hitTiles = ENEMY_TILES): string | undefined {
  const there = (p: Pos, tiles = ENEMY_TILES) => losses.some((l) => dist(l, p) <= tiles);
  const foes = c.enemies.filter((e) => there(e.nearest));
  if (foes.length) return `the place is still under attack: ${foes.map((e) => `${e.count} ${e.name} at ${at(e.nearest)}`).join(', ')}. Fight them (fight tool), or call again in at most 30 s`;
  const hits = [
    ...c.alerts.filter((a) => a.type !== 'turret_fire' && there(a, hitTiles)).map((a) => ({ name: a.name, x: a.x, y: a.y, ago: (c.tick - a.tick) * 1000 / 60 })),
    ...losses.map((l) => ({ name: l.name, x: l.x, y: l.y, ago: now - l.at })),
  ].filter((h) => h.ago < HIT_MS).sort((a, b) => a.ago - b.ago);
  const h = hits[0];
  return h && `the place is still under attack: ${h.name} at ${at(h)} was hit ${Math.round(h.ago / 1000)} s ago. Wait at most ${Math.ceil((HIT_MS - h.ago) / 1000)} s, then call again`;
}

type Fallen = Pos & { by: string; /** ms since then */ ago: number };
type Team = { agent: string; board: Partial<Pick<Board, 'bodies'>> & { dir: string; surface?: string } };
const ticksAgo = (tick: number, then: number) => (tick - then) * 1000 / 60;
const isRecent = (ago: number) => ago > -60_000 && ago < DEATH_HOLD_MS; // the clocks of two agents differ a little

/** This agent's own deaths of the last DEATH_HOLD_MS on the surface it is on. */
function ownDeaths(memory: Memory, tick: number): Fallen[] {
  const here = memory.surface ?? HOME, f = memory.recall<DeathFact>(DEATH_KIND, 'me', { tick, wall: 0 })?.value;
  return [...(f && (f.surface ?? HOME) === here ? [{ x: f.at.x, y: f.at.y, by: 'you', ago: ticksAgo(tick, f.tick) }] : []),
    ...ownBodies(memory).flatMap((b) => (b.died !== undefined && b.surface === here ? [{ x: b.x, y: b.y, by: b.by ?? 'a player', ago: ticksAgo(tick, b.died) }] : []))].filter((d) => isRecent(d.ago));
}
/** What the team has on trouble; at: when it was read. Each read of bodies and turrets locks and writes the board. */
type Known = { at: number; bodies: DeadBody[]; deaths: ReturnType<TeamNests['deaths']>; turrets: Pos[]; nests: Nest[] };
async function readTeam(memory: Memory | undefined, team: Team | undefined): Promise<Known> {
  const at = Date.now(), nests = team && new TeamNests(team.board.dir, team.board.surface);
  return { at, bodies: (await team?.board.bodies?.(team.agent, (l) => l)) ?? [], deaths: nests?.deaths() ?? [], turrets: memory ? await freshTurrets(memory).catch(() => []) : [], nests: nests?.list() ?? [] };
}
/** The deaths of the whole team: the own ones, the bodies on the board, and the places the team keeps clear of. */
function teamDeaths(memory: Memory | undefined, here: string, known: Known, tick: number): Fallen[] {
  return [...(memory ? ownDeaths(memory, tick) : []), ...known.bodies.flatMap((b) => (b.died !== undefined && b.surface === here ? [{ x: b.x, y: b.y, by: b.by ?? 'a player', ago: ticksAgo(tick, b.died) }] : [])),
    ...known.deaths.map((d) => ({ x: d.x, y: d.y, by: d.died?.split(' ')[0] ?? 'a player', ago: Date.now() - d.at }))].filter((d) => isRecent(d.ago));
}

type Thing = Pos & { name: string };
export type Fire = {
  /** Those of the things whose place is under fire. */
  hot<G extends Thing>(things: G[]): G[];
  /** Those of them where one of the team was killed a moment ago. */
  deadly<G extends Thing>(things: G[]): G[];
  /** What the caller is told of them, short; the line for open ghosts knows it from then on. */
  said(things: Thing[]): string;
};
type Sees = { looks: { memory: Memory; combat(): Promise<Combat> } };

/** So long a call that looks again and again goes by what it read of the board. */
const BOARD_MS = 10_000;
/** What one call has read of the board; an empty one is filled by the first look. */
export type Kept = { known?: Known };

/** One look: which places are under fire. Throws when enemies could not be looked for. kept: the board is read again only after BOARD_MS. */
export async function fireNow(h: Sees, o: { team?: Team; combat?: Combat; kept?: Kept } = {}): Promise<Fire> {
  const memory = h.looks.memory as Memory | undefined, team = o.team ?? (memory && nestTeam(memory)), all = o.combat ?? await h.looks.combat();
  const c = { ...all, enemies: all.enemies.filter(moves) }; // a nest that only stands there is no attack: losses-nests.ts judges it
  const old = o.kept?.known, known = old && Date.now() - old.at < BOARD_MS ? old : await readTeam(memory, team), { turrets, nests } = known;
  if (o.kept) o.kept.known = known;
  const deaths = teamDeaths(memory, team?.board.surface ?? HOME, known, c.tick);
  // each turret once, and what the screen shows of one goes before its note on the board
  const seen = c.turrets ?? [], loaded: Pos[] = [...seen.filter((t) => t.loaded), ...turrets.filter((t) => !seen.some((s) => dist(s, t) < 0.5))];
  const held = (t: Thing) => loaded.filter((g) => dist(g, t) <= TURRET_TILES).length >= TURRETS_HOLD;
  const why = (g: Thing[], of: Partial<Combat>) => underAttack({ ...c, ...of }, g.map((t) => ({ ...t, kind: t.name, tick: 0, at: 0 })), Infinity, HIT_TILES)?.split('. ')[0];
  const attack = (g: Thing[]) => why(g, { alerts: [] }) ?? why(g.filter((t) => !held(t)), { enemies: [] });
  const died = (g: Thing[]) => deaths.filter((d) => g.some((t) => dist(d, t) <= ENEMY_TILES)).sort((a, b) => a.ago - b.ago)[0];
  return {
    hot: (things) => things.filter((t) => attack([t]) || died([t])),
    deadly: (things) => things.filter((t) => died([t])),
    said(things) {
      const near = (p: Pos) => things.some((t) => dist(t, p) <= ENEMY_TILES), now = attack(things), dead = died(things);
      const trouble: Pos[] = [...c.enemies.map((e) => e.nearest), ...c.alerts.filter((a) => a.type !== 'turret_fire' && ticksAgo(c.tick, a.tick) < HIT_MS), ...deaths].filter(near);
      if (memory) hold(memory, c.tick, trouble.map((p) => ({ x: p.x, y: p.y, until: Date.now() + (dead && dist(p, dead) < 1 ? DEATH_HOLD_MS - dead.ago : LULL_MS) })));
      const why = [now, dead && `${dead.by === 'you' ? 'you were' : `${dead.by} was`} killed at ${at(dead)} ${Math.max(0, Math.round(dead.ago / 60_000))} min ago`].filter(Boolean).join('; ');
      const minutes = dead ? Math.max(1, Math.ceil((DEATH_HOLD_MS - dead.ago) / 60_000)) : 1, first = things[0]!;
      return `not now: ${why}. ${things.length} ghost${things.length > 1 ? 's' : ''} there wait${things.length > 1 ? '' : 's'} (${first.name} at ${first.x}, ${first.y}), also when an order names the place. ${waitAt(c, trouble, turrets, nests, memory?.surface)}. Go on with other work, call again in ${minutes} min, and report them as waiting, not as done. A single one within reach of where you stand can be set with place`;
    },
  };
}

/** Where it is safe to stand: here when that is far enough, behind loaded turrets that are not in the fight, else away from the enemy. */
function waitAt(c: Combat, trouble: Pos[], turrets: Pos[], nests: Pos[], surface?: string): string {
  const me = c.position, from = (p: Pos, list: Pos[]) => Math.min(...list.map((t) => dist(t, p)));
  if (from(me, trouble) >= SAFE_TILES) return `Stay away from there: you are safe where you stand, ${placeOf(surface)} at ${at(me)}`;
  const enemy = [...trouble].sort((a, b) => dist(a, me) - dist(b, me))[0]!;
  const calm = [...(c.turrets ?? []).filter((t) => t.loaded), ...turrets].filter((t) => from(t, trouble) > CROWD_TILES && dist(t, me) <= REFUGE_TILES);
  const behind = pickRefuge(c, enemy, { turrets: new Map(calm.map((t) => [spot(t), { x: t.x, y: t.y, tick: c.tick }])), friends: new Map() });
  if (behind.kind === 'turrets') return `Wait behind the loaded turrets at ${at(behind.to)}, away from the enemy`;
  // one of the eight directions, not a place: nobody looked whether water is there
  const straight = Math.round(Math.atan2(me.y - enemy.y, me.x - enemy.x) / (Math.PI / 4));
  const away = [0, 1, -1, 2, -2].map((k): Pos => ({ x: enemy.x + SAFE_TILES * Math.cos((straight + k) * Math.PI / 4), y: enemy.y + SAFE_TILES * Math.sin((straight + k) * Math.PI / 4) }));
  const far = (p: Pos) => Math.min(SAFE_TILES, Math.round(from(p, trouble)), ...nests.map((n) => dist(n, p)));
  const side = direction(enemy, away.reduce((a, b) => (far(b) > far(a) ? b : a)));
  return `Wait on land ${SAFE_TILES} tiles ${side} of ${c.enemies.some((e) => e.nearest === enemy) ? 'the enemy' : 'that place'}`;
}

// ----- for the line, which has only the memory -----

const HELD = 'under_fire', SEEN = 'attack_from'; // SEEN: what safe-side.ts notes of every combat look, wall time
type Held = Pos & { until: number };
function hold(memory: Memory, tick: number, spots: Held[]): void {
  const wall = Date.now(), old = memory.recall<Held[]>(HELD, 'me', { tick, wall })?.value ?? [];
  memory.remember(HELD, 'me', [...old.filter((s) => s.until > wall && !spots.some((n) => dist(n, s) < 1)), ...spots].slice(-100), { tick, wall });
}
/** Whether a place is under fire by what this agent has seen and was told, without a look. */
export function knownFire(memory: Memory, tick: number, wall = Date.now()): (p: Pos) => boolean {
  const seen = memory.recall<Record<'attacks' | 'strays', (Pos & { at: number })[]>>(SEEN, 'me', { tick, wall })?.value;
  const spots: Pos[] = [...(memory.recall<Held[]>(HELD, 'me', { tick, wall })?.value ?? []).filter((s) => s.until > wall),
    ...[...(seen?.attacks ?? []), ...(seen?.strays ?? [])].filter((s) => wall - s.at < LULL_MS), ...ownDeaths(memory, tick)];
  return (p) => spots.some((s) => dist(s, p) <= ENEMY_TILES);
}
