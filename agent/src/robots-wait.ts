// Leaves to the construction robots what they build on their own: a ghost or a loss inside a working network's range with
// free robots and the item in its chests is not walked to for a while, then looked at again. The first-seen times are the team's
// (robot-waits.json beside the board), so agents that take turns at a place do not each wait anew.
import fs from 'node:fs';
import path from 'node:path';
import { takeLock } from '../../rig/src/lock.ts';
import type { Memory } from '../../rig/src/memory.ts';
import { surfaceFile } from '../../rig/src/place.ts';
import { nestTeam } from './losses-nests.ts';
import type { Bridge } from '../../rig/src/bridge.ts';
import { buildable, readRobots, spotKey, type RobotView, type Spot } from '../../rig/src/robots.ts';

/** How long a place is left to the robots before it is built by hand after all. */
export const ROBOT_WAIT_MS = 120_000;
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
type Seen = Record<string, { since: number; last: number }>;
/** Per agent run (keyed by its Looks): the last read, and the waits of an agent without a team. */
type State = { seen: Seen; view?: { at: number; view: RobotView } };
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
    }
  } catch (e) {
    return { ...none, note: `the robot networks could not be read (${(e as Error).message.slice(0, 80)}): built by hand` };
  }
  const view = state.view!.view;
  try {
    return await onWaits(h.looks, state.seen, (seen): Left => {
      for (const [k, v] of Object.entries(seen)) if (now - v.last > FORGET_MS) delete seen[k];
      const waiting = spots.filter((s) => seen[spotKey(s)]);
      const fresh = buildable(view, spots.filter((s) => !seen[spotKey(s)]));
      for (const s of fresh) seen[spotKey(s)] = { since: now, last: now };
      const left = new Set<string>();
      let first = Infinity;
      for (const s of [...waiting, ...fresh]) {
        const w = seen[spotKey(s)]!;
        w.last = now;
        if (now - w.since < ROBOT_WAIT_MS) { left.add(spotKey(s)); first = Math.min(first, w.since + ROBOT_WAIT_MS - now); }
      }
      return { left, seconds: left.size ? Math.ceil(first / 1000) : 0 };
    });
  } catch (e) {
    return { ...none, note: `the robot waits of the team could not be kept (${(e as Error).message.slice(0, 80)}): built by hand` };
  }
}

type Sees = RobotHands & { nearby(radius: number, o: { center: { x: number; y: number }; types: string[]; resources: false; limit: number }): Promise<{ ghost?: string; position: { x: number; y: number } }[]> };

/** The ghosts within radius of a place that are left to the robots now. */
export async function ghostsLeft(h: Sees, center: { x: number; y: number }, radius: number): Promise<Left & { spots: Spot[] }> {
  const eyes = (h.looks as { p?: unknown }).p;
  const seen = eyes ? await h.nearby(radius, { center, types: ['entity-ghost'], resources: false, limit: 3000 }).catch(() => []) : [];
  const spots = seen.filter((e) => e.ghost).map((e) => ({ name: e.ghost!, x: e.position.x, y: e.position.y }));
  const r = await leftToRobots(h, spots);
  return { ...r, spots: spots.filter((s) => r.left.has(spotKey(s))) };
}

export const robotsLine = (n: number, seconds: number): string =>
  `${n} of them are left to your construction robots (in range, item in the network): do other work and call again in ${seconds} s; what still stands then is built by hand`;
