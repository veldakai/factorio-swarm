// The board_platform and drop_to_planet tools: the agent itself travels to a space platform and down to a planet
// (rig/src/routines/passenger.ts). It travels on purpose only: dry_run false, and an open order to travel that names where to.
import path from 'node:path';
import { BOARD, BOARD_SECONDS, boardPlatform, DROP, DROP_SECONDS, dropToPlanet, type Ordered, type Reserve, type TravelHands } from '../../rig/src/routines/passenger.ts';
import { powerHands } from './hands-guard.ts';
import { takeLock } from './lock.ts';
import { loose, type Hands, type Tool, type ToolResult } from './tools.ts';

/** Another surface: nothing looked at before the journey is where the agent is now. */
const elsewhere = (h: Hands): void => {
  for (const k of ['at', 'around', 'inventory', 'map', 'richness', 'threats']) h.looks.changed(k);
  h.looks.memory?.invalidate('byhand');
};
/** Only false travels; whatever else a model writes ("True", "yes", nothing) looks. */
const dry = (v: unknown): boolean => v !== false && v !== 'false';

/** Whether an order's text has one of the names as a word of its own. "NOW juno:" is the address, not a place. */
export function names(text: string, places: string[]): boolean {
  const said = text.replace(/^NOW(?: +[\w-]+)? *: */, '');
  return places.some((p) => p && new RegExp(`(?<![\\p{L}\\p{N}_-])${p.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&')}(?![\\p{L}\\p{N}_-])`, 'iu').test(said));
}
/** An order to travel, not to load or build: one of its clauses begins with the journey.
 *  "board" is one only before a ship or its name: "Board every 15 minutes" reports on the team's board. */
const TRAVEL = /^\s*(?:(?:urgent|now|then|and|also|please|you|yourself)\s+)*(?:travel\b|fly (?:with|to)\b|(?:go|get) aboard\b|(?:go|ride) up\b|drop to\b|board_platform\b|drop_to_planet\b|board (?=\S))/i;
/** What may follow "board": no i flag, a name is told by its capital or its quotes. */
const ABOARD = /^(?:(?:[Tt]he|[Aa]|[Yy]our|[Oo]ur|[Mm]y|[Tt]hat|[Tt]his) +)?(?:(?:[Pp]latform|[Ss]hip|[Rr]ocket)s?\b|["'“‘]|\p{Lu})/u;
export const tellsToTravel = (text: string): boolean =>
  text.replace(/^NOW(?: +[\w-]+)? *: */, '').split(/[.,;:!?\n]+/).some((c) => {
    const m = TRAVEL.exec(c);
    return !!m && (!/board $/i.test(m[0]) || ABOARD.test(c.slice(m[0].length).trimStart()));
  });
/** What the team's board says of a journey; withBoard puts it into the call (ToolContext). Without a board nobody orders one. */
export type Journey = { ordered: Ordered; reserve: Reserve };
const NO_BOARD: Partial<Journey> & Pick<Journey, 'ordered'> = { ordered: async () => false };
/** The orders open for this agent, and one passenger at a silo at a time: a lock beside the board, free again when its process ends. */
export const journeyOf = (board: { dir: string; orders(agent: string): Promise<{ text: string }[]> }, agent: string): Journey => ({
  ordered: async (places) => (await board.orders(agent)).some((o) => tellsToTravel(o.text) && names(o.text, places)),
  reserve: (silo) => {
    try {
      return takeLock(path.join(board.dir, `silo-${silo.planet}-${silo.x}-${silo.y}.lock`), 'boarding');
    } catch (e) {
      if (/already running/.test((e as Error).message)) return null;
      throw e;
    }
  },
});

export const boardTool = (watch: Tool['watch'], board: typeof boardPlatform = boardPlatform): Tool => ({
  name: 'board_platform',
  description:
    'Travel yourself: ride the finished rocket of your silo up to your space platform in orbit over this planet (about 36 s). The game takes you with worn armour and guns only, so all else you carry, ammunition too, goes into the chest you name, near the silo. ' +
    'Only with an open order of yours that tells you to travel ("travel to vulcanus") and names the platform or another planet; one to build or load the ship is not enough. dry_run true: checks all and moves nothing. Stopped on the way: call it again, it waits for the arrival.',
  input_schema: {
    type: 'object', additionalProperties: false, required: ['platform', 'chest_x', 'chest_y', 'dry_run'],
    properties: {
      platform: { type: 'string', description: 'The platform\'s name.' },
      chest_x: loose({ type: 'number', description: 'World x of the chest for your things.' }), chest_y: loose({ type: 'number', description: 'World y of it.' }),
      dry_run: loose({ type: 'boolean', description: 'false: travel. Anything else only looks.' }),
    },
  },
  routine: { name: BOARD.name, version: BOARD.version },
  effect: 'global', // it changes no layout; what goes into the chest passes the guard's insert_into
  watch,
  deadlineSeconds: () => BOARD_SECONDS,
  async run(h, i, ctx) {
    const chest = { x: Number(i.chest_x), y: Number(i.chest_y) };
    if (!Number.isFinite(chest.x) || !Number.isFinite(chest.y)) return { ok: false, reason: 'chest_x and chest_y must be numbers: the chest for your things, near the silo; nothing was done' };
    try {
      return await board(powerHands(h) as unknown as TravelHands, { platform: String(i.platform ?? '').trim(), chest, dryRun: dry(i.dry_run), ...(ctx?.journey ?? NO_BOARD) }) as unknown as ToolResult;
    } finally { elsewhere(h); }
  },
});

export const dropTool = (watch: Tool['watch'], drop: typeof dropToPlanet = dropToPlanet): Tool => ({
  name: 'drop_to_planet',
  description:
    'Aboard a space platform that stands over the planet: drop down to it yourself (about 19 s) and say where you stand. While the platform flies it says how long that still takes. ' +
    'Only with an open order of yours that tells you to travel ("travel to vulcanus") and names the planet or the platform; one to build or load the ship is not enough. dry_run true: only look, also whether there is a way back. ' +
    'No way back from Vulcanus without a silo there.',
  input_schema: {
    type: 'object', additionalProperties: false, required: ['planet', 'dry_run'],
    properties: { planet: { type: 'string', description: 'e.g. vulcanus.' }, dry_run: loose({ type: 'boolean', description: 'false: travel. Anything else only looks.' }) },
  },
  routine: { name: DROP.name, version: DROP.version },
  effect: 'global',
  watch,
  deadlineSeconds: () => DROP_SECONDS,
  async run(h, i, ctx) {
    try {
      return await drop(powerHands(h) as unknown as TravelHands, { planet: String(i.planet ?? ''), dryRun: dry(i.dry_run), ordered: (ctx?.journey ?? NO_BOARD).ordered }) as unknown as ToolResult;
    } finally { elsewhere(h); }
  },
});
