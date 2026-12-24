// The drive_to tool: far places by car or tank (rig/src/routines/drive-to.ts). It takes only a car this agent put down or
// parked, and records where it leaves it. An attack does not cut the drive: the car outruns it. On foot, on the way to the
// car, an enemy close by ends the call.
import { driveTo, DRIVE_SECONDS, DRIVE_TO, LATE_MS, RUN_MS, SAFE_NEST_TILES, type DriveToHands, type DriveToOptions } from '../../rig/src/routines/drive-to.ts';
import { carBeside, driveAway, type DriveAwayResult } from '../../rig/src/routines/drive-away.ts';
import { readVehicle } from '../../rig/src/drive.ts';
import { ENEMY_CLOSE } from '../../rig/src/player.ts';
import { query } from '../../rig/src/senses.ts';
import { knownTo } from '../../rig/src/threats.ts';
import type { StopReason } from '../../rig/src/cancel.ts';
import { carBook, driveHands } from './hands-guard.ts';
import { lookOwnTank } from './own-tank.ts';
import type { Hands, Tool, ToolResult } from './tools.ts';

const MARGIN_SECONDS = 40;
/** An enemy this near to the body on foot, once the body was hit, ends the call. */
export const ON_FOOT_TILES = 15;
const LOOK_MS = 1000;

/** On foot, hurt and an enemy close: an alarm. In the vehicle never. */
export function onFootAlarm(look: () => Promise<{ seated: boolean; health: number | null; close: number }>, now: () => number = Date.now): () => Promise<StopReason | undefined> {
  let at = -Infinity, first: number | undefined;
  return async () => {
    if (now() - at < LOOK_MS) return undefined;
    at = now();
    const s = await look();
    if (s.seated || s.health === null) return undefined;
    first ??= s.health;
    return s.health < first - 1 && s.close > 0 ? 'alarm' : undefined;
  };
}

/** Whose car it is and where it is written down. */
const recorded = (h: Hands): DriveToOptions => { const book = carBook(h); return book ? { mine: (c) => book.owns(c.name, c.position, c), moved: book.moved, underWay: book.underWay, where: book.where, gone: book.gone } : {}; };
/** A dry run forgets no car itself, but it looked as well: one it found gone is written off for the whole team, as after a real call. */
function forgetGone(r: ToolResult, book: DriveToOptions): void {
  const [, name, x, y] = /Your (car|tank) is not at (-?\d+),(-?\d+) any more/.exec(r.ok ? '' : r.reason ?? '') ?? [];
  for (const c of name ? book.where?.() ?? [] : []) if (c.name === name && Math.round(c.position.x) === Number(x) && Math.round(c.position.y) === Number(y)) book.gone?.(c.name, c.position);
}
const moved = (h: Hands) => { for (const k of ['inventory', 'around', 'at']) h.looks.changed(k); };
/** For self-defence (self-defence.ts): the car takes the agent away from enemies while nobody drives it. */
export const driveOff = async (h: Hands): Promise<DriveAwayResult> => { try { return await driveAway(driveHands(h) as unknown as DriveToHands, recorded(h)); } finally { moved(h); await lookOwnTank(h).catch(() => {}); } };
/** An own car with fuel in it stands beside the agent. */
export const ownCarBeside = async (h: Hands): Promise<boolean> => (await carBeside(driveHands(h) as unknown as DriveToHands, recorded(h).mine)) !== undefined;
/** Sits in a car with no loaded turret of the team within SAFE_NEST_TILES: coded upkeep waits, its walks would get out there. */
export const sitsOutside = async (h: Hands): Promise<boolean> => {
  const p = driveHands(h), v = await readVehicle(p.bridge, p.name);
  if (!v) return false;
  const guns = (await knownTo(p.bridge)?.turrets()) ?? [];
  return guns.length > 0 && !guns.some((t) => Math.hypot(t.x - v.position.x, t.y - v.position.y) <= SAFE_NEST_TILES);
};

export const driveTool = (watch: NonNullable<Tool['watch']>, drive: typeof driveTo = driveTo): Tool => ({
  name: 'drive_to',
  description:
    'Drive to a far place by car or tank over open land, three times as fast as walking, with 80 stacks in its trunk: take it for every way of 250 tiles or more (through a base walking is faster). Gets into your own car within 50 tiles or puts down the one in your bag, fuels it (needs coal, wood or solid-fuel in your bag or its trunk: it reckons what the way takes, and says what is missing instead of starting), drives round people, water, trees, buildings and nests, gets out there; with enemies within 25 tiles it stays in the car. A new order or the time limit ends it only at a safe place, and you stay in the car: the same call goes on. A car does not drive within 40 tiles of a nest, a worm or more than 3 enemies you saw in the last 10 minutes: where no other way is left it refuses, take the tank then or walk there behind gun turrets; it turns home at once when more than 3 stand ahead. A tank drives past them. With more than 15 enemies after a car or 40 after a tank, or a nest at the place, it turns and drives to your loaded turrets or back by itself. ' +
    'Make one long drive to the place itself instead of several legs: the way keeps off known nests by itself, and biters that follow catch up while you stand and think. When the answer says that some follow you, go on at once. ' +
    'Cargo: insert_into and take_from with the car\'s name and place, before and after. pick_up_entity takes the car along (its cargo comes into your bag).',
  input_schema: {
    type: 'object', additionalProperties: false, required: ['x', 'y', 'dry_run'],
    properties: {
      x: { type: 'number', description: 'World x of the place.' },
      y: { type: 'number', description: 'World y of the place.' },
      dry_run: { type: 'boolean', description: 'true: only say which car, how far and how long.' },
    },
  },
  routine: { name: DRIVE_TO.name, version: DRIVE_TO.version },
  effect: 'global',
  ownAlarm: true,
  watch: (h) => {
    const p = driveHands(h);
    const alarm = p.bridge ? onFootAlarm(async () => {
      const [v, s, e] = await Promise.all([readVehicle(p.bridge, p.name), h.self(), query(p.bridge, ENEMY_CLOSE, { player: p.name, tiles: ON_FOOT_TILES }) as Promise<{ close: number }>]);
      return { seated: v !== null, health: s.health, close: e.close };
    }) : undefined;
    const rest = watch(h);
    return async () => (await rest()) ?? (await alarm?.());
  },
  deadlineSeconds: () => DRIVE_SECONDS + (LATE_MS + RUN_MS) / 1000 + MARGIN_SECONDS,
  async run(h: Hands, i) {
    try {
      const book = recorded(h), r = await drive(driveHands(h) as unknown as DriveToHands, { x: i.x as number, y: i.y as number }, {
        dryRun: i.dry_run === true, ...book,
      }) as unknown as ToolResult;
      if (i.dry_run === true) forgetGone(r, book);
      return r;
    } finally {
      if (i.dry_run !== true) { moved(h); await lookOwnTank(h).catch(() => {}); } // what a tank it left here holds is known from afar
    }
  },
});
