// Leaves to the construction robots what they build on their own: a ghost or a loss inside a working network's range with
// free robots and the item in its chests is not walked to for a while, then looked at again. The first-seen times are the team's
// (robot-waits.json beside the board), so agents that take turns at a place do not each wait anew.
import fs from 'node:fs';
import path from 'node:path';
import { takeLock } from '../../rig/src/lock.ts';
import type { Memory } from '../../rig/src/memory.ts';
import { surfaceFile } from '../../rig/src/place.ts';
import { nestTeam } from './losses-nests.ts';
import { chestsOf, noteRobots, readingsOf } from './robot-duty.ts';
import { tick as gameTick } from '../../rig/src/senses.ts';
import type { Bridge } from '../../rig/src/bridge.ts';
import { buildable, chestToFill, itemOf, networksAt, readRobots, spotKey, type RobotView, type Spot } from '../../rig/src/robots.ts';

/** How long a place is left to the robots before it is built by hand after all. */
export const ROBOT_WAIT_MS = 120_000;
/** Ghosts drawn for the robots (robot_build) are theirs this long, also while the network lacks the item: nobody walks into the fire for them.
 *  Only until they first stand, and only while the network has construction robots. */
export const DRAWN_WAIT_MS = 30 * 60_000;
/** A place nobody asked about for this long is forgotten, so a later loss there waits afresh. Far longer than the 5 minutes
 *  between two ghost sweeps: a ghost that still stands is asked about again before that. */
export const FORGET_MS = 60 * 60_000;
/** A read of the networks is used again this long. */
const READ_MS = 15_000;

export type RobotHands = {
  looks: object;
  openMap?: () => Promise<{ ok: boolean }>;
  closeMap?: () => Promise<unknown>;
};
type Seen = Record<string, { since: number; last: number; /** Drawn for the robots by robot_build or laser_strike. */ drawn?: boolean; /** The agent that drew it. */ by?: string }>;
/** Per agent run (keyed by its Looks): the last read, and the waits of an agent without a team. */
type State = { seen: Seen; view?: { at: number; view: RobotView }; /** Read without the map open: roboports out of sight are unknown in it. */ quiet?: { at: number; view: RobotView }; reading?: Promise<void> };
const states = new WeakMap<object, State>();

/** Runs f on the waits: the team's file under its lock, or the agent's own without a team. */
async function onWaits<T>(looks: object, own: Seen, f: (seen: Seen) => T): Promise<T> {
  const memory = (looks as { memory?: Memory }).memory, team = memory && nestTeam(memory);
  if (!team) return f(own);
  const { dir, surface } = team.board, file = path.join(dir, surfaceFile('robot-waits.json', surface));
  fs.mkdirSync(dir, { recursive: true });
  const release = await takeLock(`${file}.lock`, { timeoutMs: 5000, what: `robot waits ${dir}` });
  try {
    let seen: Seen = {};
    try { seen = JSON.parse(fs.readFileSync(file, 'utf8')) as Seen; } catch { /* none yet */ }
    const out = f(seen);
    fs.writeFileSync(`${file}.${process.pid}.tmp`, JSON.stringify(seen));
    fs.renameSync(`${file}.${process.pid}.tmp`, file);
    return out;
  } finally { release(); }
}

/** Which of these the robots would build on their own, by the last read of the networks; undefined while there is none: one is begun, ask again.
 *  For the losses, whose own read is just as quiet: nobody's hands are taken for it. */
export function robotsHave(looks: object, spots: Spot[], now: number = Date.now(), read: Read = readRobots): Set<Spot> | undefined {
  const eyes = (looks as { p?: { bridge?: Bridge; name?: string } }).p;
  if (!eyes?.bridge || !eyes.name) return undefined;
  let state = states.get(looks);
  if (!state) states.set(looks, state = { seen: {} });
  const s = state;
  for (const v of [s.view, s.quiet]) if (v && now - v.at <= READ_MS) return new Set(buildable(v.view, spots));
  s.reading ??= read(eyes.bridge, eyes.name).then(async (view) => { s.quiet = { at: Date.now(), view }; await note(looks, eyes.bridge!, view); }, () => {}).finally(() => { s.reading = undefined; });
  return undefined;
}

/** Before robot_build draws: the whole team leaves these ghosts to the robots. */
export async function drawnForRobots(looks: object, spots: Spot[], now: number = Date.now()): Promise<void> {
  let state = states.get(looks);
  if (!state) states.set(looks, state = { seen: {} });
  const memory = (looks as { memory?: Memory }).memory, by = memory && nestTeam(memory)?.agent;
  await onWaits(looks, state.seen, (seen) => { for (const s of spots) seen[spotKey(s)] = { since: now, last: now, drawn: true, ...(by ? { by } : {}) }; });
}
/** What the team has drawn for the robots, by spotKey: since when and by whom (unknown in an older file). */
export async function drawnGhosts(looks: object): Promise<Map<string, { since: number; by?: string }>> {
  return onWaits(looks, states.get(looks)?.seen ?? {}, (seen) => new Map(Object.entries(seen).filter(([, v]) => v.drawn).map(([k, { since, by }]) => [k, { since, ...(by ? { by } : {}) }])));
}
/** These ghosts were taken away: nothing is drawn there any more. */
export async function undrawn(looks: object, spots: Spot[]): Promise<void> {
  await onWaits(looks, states.get(looks)?.seen ?? {}, (seen) => { for (const s of spots) delete seen[spotKey(s)]; });
}

/** What the robots would build there if a chest of their network held it, and the chest to put it into; undefined when nothing lacks. */
export function lacksLine(view: RobotView, spots: Spot[]): string | undefined {
  const lack = new Map<string, { n: number; nets: number[]; at: Spot }>(), has = new Set(buildable(view, spots));
  for (const s of spots) {
    const nets = networksAt(view, s).filter((n) => n.construction.free > 0);
    if (has.has(s) || !nets.length) continue;
    const item = itemOf(s.name), l = lack.get(item) ?? { n: 0, nets: nets.map((n) => n.id), at: s };
    l.n++;
    lack.set(item, l);
  }
  if (!lack.size) return undefined;
  const each = [...lack].slice(0, 4).map(([item, l]) => { const c = chestToFill(view.chests, l.nets, item, l.at); return `${l.n} ${item}${c ? ` into the ${c.name} at ${c.position.x}, ${c.position.y}` : ''}`; });
  return `robots reach this place and build it once their network holds the parts. Instead of building by hand you can put ${each.join(', ')}`;
}

/** A read made here says how busy the logistic robots are too: kept for the team (robot-duty.ts). */
const note = (looks: object, bridge: Bridge, view: RobotView) => noteRobots((looks as { memory?: Memory }).memory, readingsOf(view), () => gameTick(bridge), { chests: chestsOf(view), passive: true });

export type Left = { left: Set<string>; seconds: number; note?: string };

export type Read = (bridge: Bridge, player: string) => Promise<RobotView>;

/** Which of these places to leave to the robots now (spotKey), and the seconds until the first of them is due by hand. */
export async function leftToRobots(h: RobotHands, spots: Spot[], now: number = Date.now(), read: Read = readRobots): Promise<Left> {
  const none: Left = { left: new Set(), seconds: 0 };
  const eyes = (h.looks as { p?: { bridge?: Bridge; name?: string } }).p;
  if (!spots.length || !eyes?.bridge || !eyes.name) return none;
  let state = states.get(h.looks);
  if (!state) states.set(h.looks, state = { seen: {} });
  try {
    if (!state.view || now - state.view.at > READ_MS) {
      let view = await read(eyes.bridge, eyes.name);
      // the gesture that goes with it: the map shows the ranges. With no roboport at all there is nothing to look at.
      if (view.ports.length && h.openMap && (await h.openMap()).ok) {
        try { view = await read(eyes.bridge, eyes.name); } finally { await h.closeMap?.(); }
      }
      state.view = { at: now, view };
      await note(h.looks, eyes.bridge, view);
    }
  } catch (e) {
    return { ...none, note: `the robot networks could not be read (${(e as Error).message.slice(0, 80)}): built by hand` };
  }
  const view = state.view!.view;
  try {
    const fell = await lossesOf(h.looks); // before the waits are locked: never the board's lock inside theirs
    return await onWaits(h.looks, state.seen, (seen): Left => {
      for (const [k, v] of Object.entries(seen)) if (now - v.last > FORGET_MS) delete seen[k];
      // a drawn one is judged as new once it stood and was lost again, and when no robot can come any more
      for (const s of spots) {
        const w = seen[spotKey(s)];
        if (w?.drawn && (fell.some((l) => l.at > w.since && l.name === s.name && Math.hypot(l.x - s.x, l.y - s.y) < 0.5) || !reached(view, s))) delete seen[spotKey(s)];
      }
      const waiting = spots.filter((s) => seen[spotKey(s)]);
      const fresh = buildable(view, spots.filter((s) => !seen[spotKey(s)]));
      for (const s of fresh) seen[spotKey(s)] = { since: now, last: now };
      const left = new Set<string>();
      let first = Infinity;
      for (const s of [...waiting, ...fresh]) {
        const w = seen[spotKey(s)]!;
        w.last = now;
        const wait = w.drawn ? DRAWN_WAIT_MS : ROBOT_WAIT_MS;
        if (now - w.since < wait) { left.add(spotKey(s)); first = Math.min(first, w.since + wait - now); }
      }
      const lacks = lacksLine(view, spots.filter((s) => !left.has(spotKey(s))));
      return { left, seconds: left.size ? Math.ceil(first / 1000) : 0, ...(lacks ? { note: lacks } : {}) };
    });
  } catch (e) {
    return { ...none, note: `the robot waits of the team could not be kept (${(e as Error).message.slice(0, 80)}): built by hand` };
  }
}

/** The team's loss list: what was destroyed where, and when it was noted. */
async function lossesOf(looks: object): Promise<(Spot & { at: number })[]> {
  const memory = (looks as { memory?: Memory }).memory, team = memory && nestTeam(memory);
  return team ? team.board.losses(team.agent, (book) => book.list.map(({ name, x, y, at }) => ({ name, x, y, at })), { read: true }) : [];
}

/** A roboport of a network that has construction robots, free or not, reaches the place; one out of sight counts too: without power it would be in no network. */
const reached = (v: RobotView, s: Spot): boolean => v.ports.some((p) => p.on !== false && v.networks.some((n) => n.id === p.network && n.construction.all > 0) && Math.abs(p.position.x - s.x) <= p.construction && Math.abs(p.position.y - s.y) <= p.construction);

type Sees = RobotHands & { nearby(radius: number, o: { center: { x: number; y: number }; types: string[]; resources: false; limit: number }): Promise<{ ghost?: string; position: { x: number; y: number } }[]> };

/** The ghosts within radius of a place that are left to the robots now. */
export async function ghostsLeft(h: Sees, center: { x: number; y: number }, radius: number): Promise<Left & { spots: Spot[] }> {
  const eyes = (h.looks as { p?: unknown }).p;
  const seen = eyes ? await h.nearby(radius, { center, types: ['entity-ghost'], resources: false, limit: 3000 }).catch(() => []) : [];
  const spots = seen.filter((e) => e.ghost).map((e) => ({ name: e.ghost!, x: e.position.x, y: e.position.y }));
  const r = await leftToRobots(h, spots);
  return { ...r, spots: spots.filter((s) => r.left.has(spotKey(s))) };
}

export const robotsLine = (n: number, seconds: number): string => seconds * 1000 > ROBOT_WAIT_MS
  ? `${n} of them were drawn for your construction robots: leave them to the robots and do other work. robot_build with the same list says what they wait for`
  : `${n} of them are left to your construction robots (in range, item in the network): do other work and call again in ${seconds} s; what still stands then is built by hand`;
