// The drive_to tool: far places by car or tank (rig/src/routines/drive-to.ts). It takes only a car this agent put down or
// parked, and records where it leaves it. An attack does not cut the drive: the car outruns it. On foot, on the way to the
// car, an enemy close by ends the call.
import { driveTo, DRIVE_SECONDS, DRIVE_TO, type DriveToHands } from '../../rig/src/routines/drive-to.ts';
import { readVehicle } from '../../rig/src/drive.ts';
import { ENEMY_CLOSE } from '../../rig/src/player.ts';
import { query } from '../../rig/src/senses.ts';
import type { StopReason } from '../../rig/src/cancel.ts';
import { carBook, driveHands } from './hands-guard.ts';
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

export const driveTool = (watch: NonNullable<Tool['watch']>, drive: typeof driveTo = driveTo): Tool => ({
  name: 'drive_to',
  description:
    'Drive to a far place by car or tank over open land, three times as fast as walking, with 80 stacks in its trunk: take it for every way of 250 tiles or more (through a base walking is faster). Gets into your own car within 50 tiles or puts down the one in your bag, fuels it (needs coal, wood or solid-fuel in your bag), drives round people, water, trees, buildings and nests, gets out there; with enemies within 25 tiles it stays in the car. ' +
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
  deadlineSeconds: () => DRIVE_SECONDS + MARGIN_SECONDS,
  async run(h: Hands, i) {
    const book = carBook(h);
    try {
      return await drive(driveHands(h) as unknown as DriveToHands, { x: i.x as number, y: i.y as number }, {
        dryRun: i.dry_run === true, ...(book ? { mine: (c) => book.owns(c.name, c.position, c), moved: book.moved, underWay: book.underWay, where: book.where, gone: book.gone } : {}),
      }) as unknown as ToolResult;
    } finally {
      for (const k of i.dry_run === true ? [] : ['inventory', 'around', 'at']) h.looks.changed(k);
    }
  },
});
