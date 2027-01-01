// The tools a model can call: the motor primitives, looks and machine hands of the rig, described for the model.
// Add a tool by writing one Tool and registering it; the loop and the model code do not change.
// Facts come from look tools, each paired with the visible gesture a human would make and remembered with an age;
// the glance tool shows only what the HUD always shows.
import type { Player } from '../../rig/src/player.ts';
import type { Opening } from '../../rig/src/wayfind.ts';
import { FEW_SLOTS, PLANT_FRUIT } from '../../rig/src/player.ts';
import { aboutRange, exactByNature, waitsForAll } from '../../rig/src/transfer-plan.ts';
import type { Looks, Seen, Around, MapView } from '../../rig/src/looks.ts';
import { SEEN_TICKS } from '../../rig/src/looks.ts';
import type { Box, Hovered, InserterEnd, Item } from '../../rig/src/senses.ts';
import { groupLines, slotsText } from '../../rig/src/module-slots.ts';
import { areasIn, demolisherAreas } from '../../rig/src/demolishers.ts';
import { BODY, bodyHolds, type Opened } from '../../rig/src/machines.ts';
import { GATHER, GATHER_RESOURCES, MAX_CALL_SECONDS } from '../../rig/src/routines/gather.ts';
import { power as powerRoutine, POWER, rememberedPlant } from '../../rig/src/routines/power.ts';
import { refuelRound, burnOf, BURNERS as FUEL_BURNERS, REFUEL, DEFAULT_TARGET, DEFAULT_RESERVE, coalChests, coalPairs, coalPatches, refillChests, refillNote, type RefuelHands, type Machine } from '../../rig/src/routines/refuel.ts';
import type { ResearchView } from '../../rig/src/research.ts';
import type { Memory, Clock, Recalled } from '../../rig/src/memory.ts';
import { forgetEntity } from './known.ts';
import { lostOfPlants } from './losses.ts';
import { nestNear, nestTeam, whyOff } from './losses-nests.ts';
import { contentsText, ownBodies } from './bodies.ts';
import { markFed, unfed } from '../../rig/src/fed.ts';
import { rest, runningSignal, STOP_WORDS, type StopReason } from '../../rig/src/cancel.ts';
import { gatherClear } from './gather-nests.ts';
import { allowed, atNest, checkNests, deathBar, nestsFor, noteRefused, outlineTurrets, reachText, HELD_TILES, HELD_TURRETS } from './walk-nests.ts';
import { NEST_TILES, Trips } from './trips.ts';
import type { Combat } from '../../rig/src/combat.ts';
import { PLACES_EXAMPLE, readPlaces, richLine } from '../../rig/src/chat-text.ts';
import { beltFill } from './belt-fill.ts';
import { guardBelts, type MendHands } from '../../rig/src/routines/belt-guard.ts';
import { inserterReport, isInserter, rawDirection, rawEntries } from './inserter-plan.ts';
import { layBelt, placeInserter, INSERTERS, DIRS, dirOf, facingName, opposite, type BeltHands, type InserterHands } from '../../rig/src/build.ts';
import type { PowerHands } from '../../rig/src/routines/power.ts';
import { LEAST, PER_TURRET, placeLoaded, TURRET } from '../../rig/src/routines/turret-load.ts';
import { buildGhostsBehind, offTheDrawing, rememberGhosts } from './ghosts-tool.ts';
import { ghostKey } from './unbuildable.ts';
import { fightTool } from './fight-tool.ts';
import { fromSafeSide } from './safe-side.ts';
import { MEND_MAGAZINES, nameOf, takeWay } from './long-ways.ts';
import type { Placed } from './known.ts';
import { fight, type FightHands } from '../../rig/src/routines/fight.ts';
import { MAGAZINES } from '../../rig/src/routines/arm.ts';
import { gearUp, gearHandsOf, CRAFT_WAIT_MS, DEAR } from '../../rig/src/routines/gear-up.ts';
import { queuedNote, readyIn } from '../../rig/src/craft-queue.ts';
import type { Player as GearPlayer } from '../../rig/src/player.ts';
import { buildLayout, BUILD_LAYOUT, DEFAULT_GROUPS, LAYOUT_SECONDS, loadLayout, movedLayout, type LayoutHands } from '../../rig/src/routines/build-layout.ts';
import { drawnForRobots } from './robots-wait.ts';
import { buildPlan, planSeconds, BUILD_PLAN, MAX_CLEAR, MAX_ENTRIES, type PlanEntry, type Standing } from '../../rig/src/routines/build-plan.ts';
import { BACK_SECONDS, layLongBelt, LEAST_MAGAZINES, LONG_BELT, LONG_MAX, LONG_SECONDS } from '../../rig/src/routines/long-belt.ts';
import { layRoute, ROUTE_BELT, ROUTE_MAX_SECONDS, MAX_RUN } from '../../rig/src/routines/belt-route.ts';
import { layPipe, ROUTE_PIPE, PIPE_MAX_SECONDS, PIPE_MAX_RUN } from '../../rig/src/routines/pipe-route.ts';
import { moveDrills, type MoveHands } from '../../rig/src/routines/move-drills.ts';
import { BIG, bigFor, buildMine, ELECTRIC, MAX_DRILLS as MINE_MAX, MIN_DRILLS as MINE_MIN, MINE, MINE_SECONDS } from '../../rig/src/routines/mine.ts';
import { buildSmelter, MAX_FURNACES, MIN_FURNACES, SMELTER, SMELTER_SECONDS } from '../../rig/src/routines/smelter.ts';
import { ASSEMBLERS, ASSEMBLERS_SECONDS, buildAssemblers, MACHINES, MAX_LABS, MAX_MACHINES, type ClaimGround, type RowFlow, type RowSummary, type Source } from '../../rig/src/routines/assembler-row.ts';
import { fixPower, FIX_POWER, FIX_POWER_SECONDS, type FixHands } from '../../rig/src/routines/fix-power.ts';
import { buildCoalFeed, COAL_FEED, FEED_MAX_SECONDS, MAX_BOILERS, MAX_DRILLS, MIN_DRILLS } from '../../rig/src/routines/coal-feed.ts';
import { FRAME_NAMES, frameFor, type Frame, type ProductionView } from '../../rig/src/production.ts';
import { plan, gap, CalcError } from '../../rig/src/calc.ts';
import { loadGameData } from '../../rig/src/gamedata.ts';
import type { RateCheck } from './goals.ts';
import { fillerHandsOf, makeWaiter, parseCondition, parsePlace, MAX_WAIT_SECONDS, PLATFORM_WAIT_SECONDS, type Waiter } from './filler.ts';
import { upkeepHandsOf } from './upkeep.ts';
import type { GuardedHands } from './hands-guard.ts';
import { electricState, powerLine, withPower } from './power-feedback.ts';
import { lookThreatsTool, recallNests } from './threats-tool.ts';
import type { OwnPlaces } from './own-places.ts';
import { planRoute, SPAWNER_TILES, WORM_MARGIN } from '../../rig/src/safe-route.ts';
import { lookByHand } from './by-hand-tool.ts';
import { nestTool } from './nest-tool.ts';
import { rocketTool } from './rocket-tool.ts';
import { launchText, nextParts, rocketText } from '../../rig/src/routines/launch-rocket.ts';
import { platformTool } from './platform-tool.ts';
import { baseTool } from './base-tool.ts';
import { orbitalTool } from './orbital-tool.ts';
import { railTool } from './rail-tool.ts';
import { podTaken } from './drops.ts';
import { openPlaybookTool } from './playbook-tool.ts';
import { boardTool, dropTool, type Journey } from './passenger-tool.ts';
import { padTool } from './pad-tool.ts';
import { shipRequestTool, siloAutoTool } from './ship-request-tool.ts';
import { CHECKS, shipWaitTool } from './ship-wait-tool.ts';
import { goTool, shipStatusTool } from './go-tool.ts';
import { driveTool } from './drive-tool.ts';
import { lookOwnTank } from './own-tank.ts';
import { tankNestTool } from './tank-nest-tool.ts';
import { demolisherTool } from './demolisher-tool.ts';
import { repairTool } from './repair.ts';
import { upgrade, MAX_UPGRADES, type UpgradeHands } from '../../rig/src/routines/upgrade.ts';
import { actWith, buildHands, filterItems, limitSlots, planHands, powerHands, readOnlyHands, routeHands, feedHands, sizeOf, smelterHands, mineHands } from './hands-guard.ts';
import { seenLying, SEEN_MS } from './seen-lying.ts';
import { bodiesShown, unclaimedShown } from './unclaimed.ts';
import { askedAgain } from '../../rig/src/asked-again.ts';
import { beltLine, beltStakes, lineText, stakesText, supplyStakes, supplyText, type BeltChange, type BeltLine } from '../../rig/src/belt-line.ts';
import { clearBelt, type ClearHands } from '../../rig/src/routines/clear-belt.ts';
import type { Bridge } from '../../rig/src/bridge.ts';
import { nearTarget } from './near.ts';
import { limitChestTool } from './limit-tool.ts';
import { fromHere, GROUND_DEADLINE_SECONDS, GROUND_TOOL_SETTLE_MS, RECIPE_SECONDS, TOO_FAR, type GroundHands } from '../../rig/src/routines/ground-view.ts';
import { setFilterTool } from './filter-tool.ts';
import { checkFreshnessTool, setSpoilPriorityTool } from './spoil-tool.ts';
import { turretTargetsTool } from './turret-targets-tool.ts';
import { wireTool } from './wire-tool.ts';
import { trainTool } from './train-tool.ts';
import { robotsTool } from './robots-tool.ts';
import { areaStatusTool } from './area-status-tool.ts';
import { BLIND_CHEST, blindChestLine, downgradeRefusal, filledChest, filledChests, type Planned } from './blind-chest.ts';
import { chestTool } from './chest-tool.ts';
import { chestRequest } from '../../rig/src/routines/chest-request.ts';
import type { RequestHands } from '../../rig/src/routines/request-window.ts';
import { requestsOf } from '../../rig/src/routines/ship-request.ts';
import { bagTool } from './bag-tool.ts';
import { mallTool } from './mall-tool.ts';
import { robotBuildTool } from './robot-build-tool.ts';
import { guardArtillery } from './artillery-cover.ts';
import { artilleryAimTool } from './artillery-aim-tool.ts';
import { artilleryAutoTool } from './artillery-auto-tool.ts';
import { laserStrikeTool } from './laser-strike-tool.ts';
import { removeGhostsTool } from './remove-ghosts-tool.ts';
import { robotRemoveTool } from './robot-remove-tool.ts';
import { readReach } from '../../rig/src/routines/robot-build.ts';
import { noRobots } from '../../rig/src/routines/robot-remove.ts';
import { heldUp, mixedFeed } from './feed-tool.ts';
import { filterText, openedFilterText } from '../../rig/src/item-filter.ts';
import { isFault, whyText, type Why } from '../../rig/src/inserter-why.ts';
import { liesText, unfilledText } from '../../rig/src/request-why.ts';
import { reaching, wormText } from '../../rig/src/danger.ts';
import { noteWorms } from '../../rig/src/refuge.ts';
import { standsOn } from './stand-on.ts';
import { REPEATS } from './refusals.ts';

/** The primitives tools use. The real Player satisfies it; tests pass a fake. */
/** The raw input operations. Tools do not get them: a routine that needs one asks for a named capability (gatherHands, buildHands, powerHands, planHands in hands-guard.ts). */
export type RawOps = 'call' | 'hover' | 'select' | 'tap' | 'seq' | 'until' | 'bridge';
type Motor = Pick<Player, 'self' | 'walkTo' | 'mine' | 'nearby' | 'pickItem' | 'place' | 'craft' | 'cancelCraft' | 'chat' | 'openMap' | 'closeMap' | 'closeGui'
  | 'openEntity' | 'opened' | 'insertInto' | 'takeFrom' | 'pickFromSlot' | 'putInSlot' | 'stashInto' | 'releaseAll'
  | 'rotateEntity' | 'replaceEntity' | 'pickUpEntity' | 'view' | 'toScreen' | 'toWorld' | 'name' | 'window' | 'clearCursor'>;
/** The looks tools use: the part of Looks that answers, remembers and is told what changed. */
export type LooksHands = Pick<Looks, 'inventory' | 'weapons' | 'around' | 'at' | 'atOnMap' | 'map' | 'find' | 'richness' | 'crafting' | 'research' | 'changed'
  | 'technologies' | 'availablePacks' | 'startResearch' | 'setRecipe' | 'feedLab' | 'production' | 'memory' | 'shore' | 'shoreNearest' | 'soil' | 'reach'
  | 'powerPole' | 'powerIcon' | 'power' | 'combat'>;
/** What a tool may touch: the motor primitives plus the looks. The loop calls releaseAll when it abandons a primitive. */
export type Hands = Motor & { looks: LooksHands };
/** Hands that can say what the last transfers took: the real Player's (guarded or not); a fake may leave it out. */
export type CostedHands = { transferCost?: Player['transferCost'] };
/** Hands that also know what is ours and where (own-places.ts): run.ts sets it on the agent's hands. */
export type PlacedHands = Hands & { places?: OwnPlaces };
/** What the player itself has: Hands and the raw operations. Only guardHands and the named capabilities see this. */
export type FullHands = Hands & Pick<Player, RawOps>;

/** The primitives' result shape: {ok: true, ...} or {ok: false, reason, ...}. */
export type ToolResult = { ok: true; [k: string]: unknown } | { ok: false; reason: string; [k: string]: unknown };

// Only keywords strict tools accept (docs: structured-outputs/schema-rules): no minimum/maximum, no length limits.
type Prop = {
  type: 'string' | 'number' | 'integer' | 'boolean' | 'array';
  description: string;
  enum?: string[];
  items?: { type: 'string' } | { type: 'object'; properties: Record<string, Prop>; required: string[]; additionalProperties: false };
};
export type Schema = { type: 'object'; properties: Record<string, Prop>; required: string[]; additionalProperties: false };

/**
 * 'read': changes nothing in the world or in a container. 'global': changes the game or the inventory but not a place (research, hand
 * craft, chat). at: works at the input x, y (item: place, the body of that item). opened: works on the entity of the open window.
 * body: works around where the body stands, one tile of reach checked first and every mine or place inside checked again.
 * cells: a footprint computed from the input (a belt run, a rectangle), as rectangles.
 */
export type Effect = 'read' | 'global' | { at: 'xy'; item?: boolean } | { opened: true } | { body: number }
  | { cells: (input: Record<string, unknown>) => { x1: number; y1: number; x2: number; y2: number }[] };

export type Tool = {
  name: string;
  /** For the model: what it does in the game, when to use it, what comes back. */
  description: string;
  input_schema: Schema;
  /** Set when the tool runs a routine: its name and version go on the tool span. */
  routine?: { name: string; version: number };
  /** What the tool does to the shared world, for the team board's guard (agent/src/board-tools.ts keeps the table for older tools). A new tool that changes the world declares where; none declared means the guard refuses it. */
  effect?: Effect;
  /** The call names no place: the routine finds one and asks for each itself whether it is claimed. */
  findsPlace?: (input: Record<string, unknown>) => boolean;
  /**
   * The longest this call may take for these arguments, margin included. The loop's deadline for the call is never shorter than this
   * (agent/src/loop.ts toolLimitMs). A tool whose routine can run past the loop's default (120 s) must declare it.
   */
  deadlineSeconds?: (input: Record<string, unknown>) => number;
  /** Set on a long tool: asked twice a second while the call runs, a reason stops the call through its signal (a chat line, the character's death). Made anew for every call. */
  watch?: (hands: Hands) => () => Promise<StopReason | undefined>;
  /** How long a stopped call may take to put back what it changed and report, where 2 s are not enough. */
  settleMs?: number;
  /** A short call that only an enemy close by or a hit on the body ends (RunTaskOptions.near), not a call for an attack elsewhere. */
  nearOnly?: boolean;
  /** The result goes to the model uncut, however long (loop.ts MAX_RESULT_CHARS): a playbook's text. */
  whole?: boolean;
  /** An attack does not end the call, near or far: its own watch says when one must (drive_to: a car outruns it). */
  ownAlarm?: boolean;
  /**
   * ctx.signal is aborted when the call must stop (rig/src/cancel.ts): the tool ends within 2 s (or settleMs) and returns what it did so far. The hands
   * know the signal too: after the abort every input throws Cancelled, whether the tool looks at ctx or not.
   */
  run(hands: Hands, input: Record<string, unknown>, ctx?: ToolContext): Promise<ToolResult>;
};
export type ToolContext = { signal: AbortSignal; /** For kill_demolisher, set by withBoard: the turrets it puts down and takes up, which are no losses. */ assault?: { put(at: { x: number; y: number }): Promise<void>; took(at: { x: number; y: number }): Promise<void> }; /** For board_platform and drop_to_planet, set by withBoard. */ journey?: Journey };

/** Numeric bounds are not allowed in a strict schema: they are kept here, stated in the description, and checked by validateInput. */
const bounds = new WeakMap<Prop, { min: number; max: number }>();
function bounded<T extends Prop>(p: T, min: number, max: number): T {
  const out = { ...p, description: `${p.description} Between ${min} and ${max}.` };
  bounds.set(out, { min, max });
  return out;
}

/** Properties the tool reads itself (the chat tool's places): any shape passes validation. Kept here so the schema stays strict-ready. */
const looseProps = new WeakSet<Prop>();
export const loose = <T extends Prop>(p: T): T => { looseProps.add(p); return p; };

/** Properties the schema requires (the budget of optional ones is spent) whose absence the tool reads as 0 or "": a call without one passes. */
const zeroProps = new WeakSet<Prop>();
export const zeroWhenMissing = <T extends Prop>(p: T): T => { zeroProps.add(p); return p; };

/** Checks input against the schema subset we use. Returns a one-line problem, or null. */
export function validateInput(schema: Schema, input: unknown): string | null {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return 'arguments must be an object';
  const o = input as Record<string, unknown>;
  for (const k of schema.required) if (!(k in o) && !zeroProps.has(schema.properties[k])) return `missing "${k}"`;
  for (const [k, v] of Object.entries(o)) {
    const p = schema.properties[k];
    if (!p && k === 'reason') continue; // many tools ask for a reason: one given to a tool that does not is no mistake worth a turn
    if (!p) return `unknown argument "${k}"`;
    if (looseProps.has(p)) continue;
    if (p.type === 'array') {
      if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) return `"${k}" must be a list of strings`;
      continue;
    }
    if (p.type === 'integer' ? !Number.isInteger(v) : typeof v !== p.type) return `"${k}" must be ${p.type === 'integer' ? 'an integer' : 'a ' + p.type}`;
    if (p.type === 'number' && !Number.isFinite(v)) return `"${k}" must be finite`;
    if (p.enum && !p.enum.includes(v as string)) return `"${k}" must be one of ${p.enum.join(', ')}`;
    const b = bounds.get(p);
    if (typeof v === 'number' && b && (v < b.min || v > b.max)) return `"${k}" is out of range (${b.min} to ${b.max})`;
  }
  return null;
}

export class ToolRegistry {
  private readonly tools = new Map<string, Tool>();

  add(...tools: Tool[]): this {
    for (const t of tools) {
      if (this.tools.has(t.name)) throw new Error(`tool ${t.name} is already registered`);
      this.tools.set(t.name, t);
    }
    return this;
  }
  /** Takes a tool out: one that is on main but not yet given to playing agents. */
  without(name: string): this { this.tools.delete(name); return this; }
  /** Puts another tool in the place of the one with its name (the same spot in the order). */
  replace(t: Tool): this { this.tools.set(t.name, t); return this; }
  get(name: string): Tool | undefined {
    return this.tools.get(name);
  }
  /** In registration order: a stable order keeps the model's cached prefix valid. */
  specs() {
    return [...this.tools.values()].map((t) => ({ name: t.name, description: t.description, input_schema: t.input_schema as unknown as Record<string, unknown> }));
  }
}

const schema = (properties: Schema['properties'], required: string[] = Object.keys(properties)): Schema =>
  ({ type: 'object', properties, required, additionalProperties: false });
const NONE = schema({});
const x = { type: 'number', description: 'World x coordinate in tiles (east is larger).' } as const;
const y = { type: 'number', description: 'World y coordinate in tiles (south is larger).' } as const;
const refresh = { type: 'boolean', description: 'Repeat the gesture and read it again even if a recent answer is remembered. Default false.' } as const;
const target = { name: { type: 'string', description: 'Entity name, for example "wooden-chest".' }, x, y } as const;
const round = (n: number) => Math.round(n * 10) / 10;
const pos = (p: { x: number; y: number }) => ({ x: round(p.x), y: round(p.y) });

/** Counts by name, most numerous first, at most `max` names; the rest are summed into other. */
function countBy<T>(list: T[], key: (t: T) => string, weight: (t: T) => number = () => 1, max = 20) {
  const m = new Map<string, number>();
  for (const t of list) m.set(key(t), (m.get(key(t)) ?? 0) + weight(t));
  const sorted = [...m].sort((a, b) => b[1] - a[1]);
  const counts = Object.fromEntries(sorted.slice(0, max));
  const other = sorted.slice(max).reduce((a, [, n]) => a + n, 0);
  return other ? { counts, other } : { counts };
}
/** The first n entries and how many were left out. */
const first = <T>(list: T[], n: number) => ({ list: list.slice(0, n), omitted: Math.max(0, list.length - n) });

/** The envelope of a look: what was seen, how old the answer is, and whether it came from memory (no gesture made). */
/** What a picture shows of the areas of living demolishers (red with stripes on the map), a few words each. */
async function areasShown(h: Hands, rect: () => Box | undefined): Promise<Record<string, unknown>> {
  const eyes = (h.looks as unknown as { p?: { bridge?: Bridge; name?: string } }).p, box = rect();
  if (!eyes?.bridge || !eyes.name || !box) return {};
  try {
    const list = areasIn(await demolisherAreas(eyes.bridge, eyes.name), box);
    return list ? { demolisher_areas: list, demolisher_note: 'areas of living demolishers: build nothing there' } : {};
  } catch (e) { return { demolisher_areas: `not read: ${(e as Error).message.slice(0, 80)}` }; }
}

function seen<T>(r: Seen<T>, shape: (v: T) => Record<string, unknown>): ToolResult {
  if (!r.ok) return r;
  return { ok: true, ...shape(r.value), age_ticks: r.ageTicks, remembered: r.remembered, seen_at_tick: r.tick };
}

/**
 * A tool that changes the world or the inventory: whatever the outcome, remembered facts of these kinds are no longer trusted.
 * Kinds are the ones in rig/src/looks.ts: inventory, around (entities on screen), at (hover panel, incl. contents), map (charted
 * patches), richness (ore amount of a tile), crafting, research. Each tool below lists what it can change; a kind it leaves out
 * is left on purpose, with the reason beside the tool. "at" is the look at one machine: only tools that can change a machine list it, and
 * those that change a few (mine, pick up, rotate, set_recipe, place, transfers) are wrapped in keepingFarLooks or keepingOtherLooks, which
 * put back the looks they cannot have changed. craft and start_research leave "at" alone: they do not touch machines in the world.
 */
function changing(tool: Tool, kinds: string[]): Tool {
  return {
    ...tool,
    async run(h, i, ctx) {
      // What can change a machine ('at') can also change what feeds it (look_by_hand's facts).
      try { return await tool.run(h, i, ctx); } finally { for (const k of kinds) h.looks.changed(k); if (kinds.includes('at')) h.looks.memory?.invalidate('byhand'); }
    },
  };
}

/** The reason every tool that changes or takes from a build carries. Required (the API allows few optional parameters); an empty string for your own things and natural ones. */
const reasonProp = { type: 'string', description: "Why, in one short sentence, when a human or another agent built this or you place a part beside it: it is logged, and a change or placement is written to chat while a person is connected (lines within 20 s are grouped), so the others know (for example: it had no pole; the belt ran the wrong way; clearing the old smelter with you). Empty string for your own builds and for trees, rocks and ore." } as const;
/** The tool with a required reason (an empty string is a valid one), handed to the hands for the duration of the call (agent/src/hands-guard.ts decides what it is worth). */
export function withReason(tool: Tool): Tool {
  return {
    ...tool,
    input_schema: { ...tool.input_schema, properties: { ...tool.input_schema.properties, reason: reasonProp }, required: [...tool.input_schema.required, 'reason'] },
    run: (h, i, ctx) => actWith(h, String(i.reason ?? ''), () => tool.run(h, i, ctx)),
  };
}

// ---------- glance: what the HUD always shows ----------

export const glance: Tool = {
  name: 'glance',
  description:
    'Glance at the screen without any gesture: where you stand, your health, what is in your hand, whether a window or the map is open, ' +
    'whether you are walking or mining, and unclaimed items (landed cargo pods, items on the ground) in sight or in the game\'s alert. It shows nothing else: use the look tools for inventory, surroundings and the rest. ' +
    'Cheap; use it to check the result of walking, and before acting to see that no window is in the way.',
  input_schema: NONE,
  async run(h) {
    const s = await h.self();
    return { ok: true, position: pos(s.position), ...standsOn(s.body_surface, s.body_platform), health: s.health, cursor: s.cursor, opened: s.opened, map_open: s.render_mode !== 'game', walking: s.walking.walking, mining: s.mining.mining, ...await unclaimedShown(h) };
  },
};

// ---------- looks ----------

export const lookInventory: Tool = {
  name: 'look_inventory',
  description:
    'Open the character screen (E) and read your inventory, then close it. Prefer it before crafting or building to know what you carry. ' +
    'Returns item totals by name (the bag: every kind it holds, most first, so a name that is not listed is not in the bag), guns and ammo_slot (your weapon slots at the bottom left of the screen: magazines you carry there are not counted in items; crafted or taken ones may land there, and insert_into hands them out), the age of the answer in game ticks (60 per second) and whether it was remembered; it is read again after your own changes. free_slots is given when fewer than 5 are empty.',
  input_schema: schema({ refresh }, []),
  async run(h, i) {
    const r = await h.looks.inventory({ refresh: i.refresh as boolean | undefined });
    const w = r.ok ? await h.looks.weapons() : null; // the slots read in the same look
    return seen(r, (v: Item[]) => {
      const c = countBy(v, (e) => e.name, (e) => e.count, Infinity); // every kind: a top list hid the few foundries a job needs
      return { ...(w?.free !== undefined && w.free < FEW_SLOTS ? { free_slots: w.free } : {}), items: c.counts, ...(w ? { guns: countBy(w.guns, (e) => e.name, (e) => e.count, 10).counts, ammo_slot: countBy(w.ammo, (e) => e.name, (e) => e.count, 10).counts } : {}) };
    });
  },
};

export const lookAround: Tool = {
  name: 'look_around',
  description:
    'Look at the game screen: the entities (trees, rocks, buildings, ore tiles) and ore patches inside the visible area around you, nearest first. ' +
    'Prefer it to find what to mine, walk to or build next to. Returns counts of everything seen by name, the nearest `limit` entities with positions, ' +
    'why an inserter stands when something is wrong with it (stands; more_inserters_stand: places of others, look_at them), what a player marked for deconstruction (the red cross), unclaimed items to take, bodies of dead players and what they hold, machines with empty module slots (module_slots, one line for each kind, once modules can be made), and the age of the answer; things move, so refresh after a while.',
  input_schema: schema({ limit: bounded({ type: 'integer', description: 'Most entities to list, nearest first. Default 20.' }, 1, 50), refresh }, []),
  async run(h, i) {
    const limit = (i.limit as number | undefined) ?? 20;
    const tick = await h.self().then((s) => s.tick, () => 0);
    const look = await h.looks.around({ refresh: i.refresh as boolean | undefined });
    const areas = await areasShown(h, () => (look.ok ? look.value.rect : undefined)), unclaimed = look.ok ? await unclaimedShown(h) : {}, bodies = look.ok ? await bodiesShown(h, look.value.entities) : {};
    return seen(look, (v: Around) => {
      const sorted = [...v.entities].sort((a, b) => a.dist - b.dist);
      const list = first(sorted, limit);
      const patches = first(v.resources, 10);
      const crossed = sorted.filter((e) => e.marked).slice(0, 10);
      const ghosts = sorted.filter((e) => e.ghost);
      // an inserter that stands for a fault says why, a few of them: the list must stay short
      const still = list.list.filter((e) => e.stands && isFault(e.stands)), told = new Set(still.slice(0, Math.max(1, Math.round(limit / 10))));
      const slots = typeof v.modules === 'string' ? v.modules : groupLines(v.modules ?? []);
      if (ghosts.length) rememberGhosts(h.looks.memory, ghosts.length, ghosts[0]!.position, { tick, wall: Date.now() }, ghosts.map((e) => ghostKey(e.ghost!, e.position)));
      return {
        ...(ghosts.length ? { ghosts: { ...countBy(ghosts, (e) => e.ghost!).counts, nearest: pos(ghosts[0]!.position), farthest: pos(ghosts.at(-1)!.position), note: 'planned by a player; build_ghosts builds them as drawn' } } : {}),
        ...(crossed.length ? { marked_for_deconstruction: crossed.map((e) => ({ name: e.name, position: pos(e.position) })) } : {}),
        area: { left_top: pos(v.rect.left_top), right_bottom: pos(v.rect.right_bottom) }, ...areas, ...unclaimed, ...bodies,
        found: v.entities.length, ...countBy(v.entities, (e) => e.name), ...(slots.length ? { module_slots: slots } : {}),
        entities: list.list.map((e) => ({ name: e.name, type: e.type, position: pos(e.position), ...facing(e.type, e.direction), distance: round(e.dist), ...(e.grown === undefined ? {} : { grown_percent: e.grown }), ...(told.has(e) ? { [whyKey(e.stands!)]: whyText(e.stands!) } : {}) })), entities_omitted: list.omitted,
        ...(still.length > told.size ? { more_inserters_stand: still.slice(told.size, told.size + 5).map((e) => `${e.position.x},${e.position.y}`).join(' ') + (still.length > told.size + 5 ? ` and ${still.length - told.size - 5} more` : '') } : {}),
        patches: patches.list.map((p) => ({ resource: p.resource, tiles: p.tiles, centroid: pos(p.centroid) })), patches_omitted: patches.omitted,
      };
    });
  },
};

const PIPE_REACH = 10;
const PIPE_STEP = { north: [0, -1], east: [1, 0], south: [0, 1], west: [-1, 0] } as const;
/** What a pipe end can join on its open side. */
const FLUID = ['pipe', 'pipe-to-ground', 'boiler', 'steam-engine', 'offshore-pump', 'pump', 'pumpjack', 'oil-refinery', 'chemical-plant', 'storage-tank', 'assembling-machine-2', 'assembling-machine-3', 'flamethrower-turret'];
type PipeSeen = { name: string; position: { x: number; y: number }; direction?: number; box?: { left_top: { x: number; y: number }; right_bottom: { x: number; y: number } } };

/**
 * Where a pipe-to-ground facing d opens and what it pairs with. An end that joins something is never told to turn; one that neither
 * pairs nor joins is told whether turned round it would do both; a partner right beside it is called out.
 */
export function pipeOpening(at: { x: number; y: number }, d: (typeof DIRS)[number], seen: PipeSeen[]): string {
  const tile = (way: (typeof DIRS)[number], k: number) => ({ x: at.x + PIPE_STEP[way][0] * k, y: at.y + PIPE_STEP[way][1] * k });
  const on = (e: PipeSeen, p: { x: number; y: number }) => Math.hypot(e.position.x - p.x, e.position.y - p.y) < 0.5;
  const faces = (e: PipeSeen) => (e.direction === undefined ? null : dirOf(e.direction));
  // the partner of an end facing f lies behind it and faces the other way
  const pair = (f: (typeof DIRS)[number]) => {
    for (let k = 1; k <= PIPE_REACH; k++) {
      const e = seen.find((q) => q.name === 'pipe-to-ground' && on(q, tile(opposite(f), k)) && faces(q) === opposite(f));
      if (e) return e;
    }
    return undefined;
  };
  const joins = (f: (typeof DIRS)[number]) => {
    const p = tile(f, 1);
    return seen.find((e) => (e.name === 'pipe-to-ground' ? on(e, p) && faces(e) === opposite(f)
      : e.name === 'pipe' || !e.box ? on(e, p) : p.x > e.box.left_top.x && p.x < e.box.right_bottom.x && p.y > e.box.left_top.y && p.y < e.box.right_bottom.y));
  };
  const name = (e: PipeSeen) => `${e.position.x},${e.position.y}`;
  const p = pair(d), text = `opens to the ${d}, underground to the ${opposite(d)}, ${p ? `pairs with the one at ${name(p)}` : `no pair within ${PIPE_REACH} tiles`}`;
  const alone = `${text}. Unless its other end is still to be built, the opening at ${at.x},${at.y} probably has to face ${opposite(d)}`;
  const back = opposite(d), bp = pair(back), bj = joins(back);
  if (p) return on(p, tile(back, 1)) ? `${text}. The two are side by side and pair only with each other; if they should join two longer runs, both have to face the other way` : text;
  if (joins(d)) return `${text}. The underground end has no partner yet: one may stand up to ${PIPE_REACH} tiles to the ${back}`;
  return bp && bj ? `${text}. Turned round it would pair with the one at ${name(bp)} and join the ${bj.name} at ${name(bj)}: rotate it to ${back}` : alone;
}

/** pipeOpening from what stands round it now; asked is used where the end itself is not read. Nothing when the look fails. */
async function openingAt(h: Hands, at: { x: number; y: number }, asked?: (typeof DIRS)[number]): Promise<string | undefined> {
  try {
    const seen = await h.nearby(PIPE_REACH + 3, { center: at, names: FLUID, limit: 200 }) as unknown as PipeSeen[];
    const own = seen.find((e) => e.name === 'pipe-to-ground' && Math.hypot(e.position.x - at.x, e.position.y - at.y) < 0.5);
    const d = own?.direction === undefined ? asked : dirOf(own.direction);
    return d ? pipeOpening(own?.position ?? at, d, seen) : undefined;
  } catch { return undefined; }
}
async function withOpening(h: Hands, r: ToolResult, item: string, at: { x: number; y: number }, asked?: (typeof DIRS)[number]): Promise<ToolResult> {
  const opening = item === 'pipe-to-ground' && r.ok ? await openingAt(h, at, asked) : undefined;
  return opening ? { ...r, opening } : r;
}

/** The way a belt, underground or splitter runs, or an inserter carries (the game counts an inserter's direction as the side it picks up from). */
function facing(type: string, n: number | undefined): { direction?: string; carries?: string } {
  const d = n === undefined ? null : facingName(n);
  if (!d) return {};
  if (type === 'inserter') { const four = dirOf(n!); return four ? { carries: opposite(four) } : {}; }
  return ['transport-belt', 'underground-belt', 'splitter', 'fluid-turret'].includes(type) ? { direction: d } : {};
}

/** An inserter that may well be at work and only fills the wrong chest does not stand. */
const whyKey = (w: Why): string => (w.k === 'sink' ? 'wrong_chest' : 'stands');
const itemCounts = (l: { name: string; count: number }[] = []): Record<string, number> => { const out: Record<string, number> = {}; for (const i of l) out[i.name] = (out[i.name] ?? 0) + i.count; return out; };

/** What a burner takes, said where no_fuel is read: agents took a biochamber for a boiler and asked for coal. */
const CHEMICAL_HINT = 'burns chemical fuel: coal, wood, solid-fuel, rocket-fuel; on Gleba also spoilage; not nutrients';
const FUEL_HINTS: Record<string, string> = {
  biochamber: 'fuel is nutrients only (not coal, not spoilage): craft nutrients-from-spoilage, then insert_into its fuel slot',
  'captive-biter-spawner': 'fuel is bioflux only: insert_into its fuel slot',
  ...Object.fromEntries(['boiler', 'heating-tower', 'burner-mining-drill', 'burner-inserter', 'stone-furnace', 'steel-furnace'].map((n) => [n, CHEMICAL_HINT])),
};
const fuelHint = (v: { name: string; status?: string }): { fuel_hint?: string } =>
  v.status === 'no_fuel' && FUEL_HINTS[v.name] ? { fuel_hint: FUEL_HINTS[v.name] } : {};

function hoveredOut(v: Hovered): Record<string, unknown> {
  // A silo: first whether a finished rocket stands in it, and with what.
  const out: Record<string, unknown> = { ...(v.rocket ? { rocket: launchText(v.rocket.stage, itemCounts(v.rocket.cargo)) + (v.rocket.needs?.length ? `; the next part waits for ${v.rocket.needs.map((n) => `${n.count} ${n.name} (${liesText(n.lies)})`).join(', ')}` : '') } : {}), name: v.name, type: v.type, position: pos(v.position), ...facing(v.type, v.direction), status: v.status, ...fuelHint(v), ...(v.marked ? { marked_for_deconstruction: true } : {}), ...(v.limit === undefined ? {} : { limit_open_slots: v.limit }), ...(v.filter ? { filter: filterText(v.type, v.filter, true) } : {}), health: v.health, amount: v.amount, ...(v.type === 'mining-drill' && v.drop_target ? { drops_on: { name: v.drop_target.name, ...pos(v.drop_target.position) } } : {}) };
  // A belt's sum runs over several tiles: said in words, never as bare counts.
  const belt = /^(transport-belt|underground-belt|splitter)$/.test(v.type);
  if (belt) out.on_belt = beltFill(v.type, v.contents ?? []);
  for (const k of ['contents', 'fuel', 'ammo'] as const) {
    const l = belt && k === 'contents' ? undefined : v[k];
    if (l) { const f = first(l, 30); out[k] = f.list; if (f.omitted) out[k + '_omitted'] = f.omitted; }
  }
  if (v.type === BODY) { delete out.contents; delete out.contents_omitted; Object.assign(out, bodyHolds(v.contents ?? [], v.slots ?? 0)); }
  if (v.modules) out.module_slots = slotsText(v.modules);
  if (v.ends) out.ends = endsText(v);
  if (v.stands) out[whyKey(v.stands)] = whyText(v.stands);
  if (v.unfilled) out.unfilled_requests = unfilledText(v.unfilled);
  if (v.fluid) out.fluid = v.fluid;
  if (v.fluid_connections) out.fluid_connections = v.fluid_connections.map((c) => ({ ...c, pipe_tile: pos(c.pipe_tile) }));
  return out;
}

const endName = (e: InserterEnd) => `${e.name ? (e.ghost ? `a ghost of ${e.name}` : e.name) : 'empty ground'} at ${e.position.x},${e.position.y}`;
/** What stands at both ends of an inserter, as its arrows show, and when the chest it puts into is full. */
export function endsText(v: Hovered): string | undefined {
  if (!v.ends) return undefined;
  const { pickup, drop } = v.ends;
  const full = v.status === 'waiting_for_space_in_destination' && /container/.test(drop.type ?? '');
  return `takes from ${endName(pickup)}, puts into ${endName(drop)}${full ? '; the chest it puts into is full' : ''}`;
}

/** An inserter is hovered and the result says what stands at its ends; a failing look leaves the result as it was. */
async function withEnds(h: Hands, r: ToolResult, name: string, position: { x: number; y: number }): Promise<ToolResult> {
  try {
    const l = await h.looks.at({ name, position }, { refresh: true });
    const ends = l.ok ? endsText(l.value) : undefined;
    return ends ? { ...r, ends } : r;
  } catch { return r; }
}

/** Reasons a hand gives when the target is too far: not on screen, or beyond reach. */
const REACH_WHYS = TOO_FAR;

/** Farthest walk a tool makes on its own before its job, in tiles. */
export const WALK_FIRST_MAX_TILES = 250;
/** The same for a thing of ours that is known there: about the way one walk covers within WALK_SECONDS. */
export const OWN_WALK_MAX_TILES = 800;
/** The answer says the seconds of a walk longer than this, so that the agent learns what a trip costs. */
const TIMED_WALK_TILES = 100;
/** A walk takes about this per tile with its margin, as player.ts reckons a way round: one longer than a walk's cap would pass the nest. */
const MS_PER_TILE = 130;
/** A refusal for distance is told once: the same again, from the same spot to about the same place within this time, is brief. */
const FAR_AGAIN_MS = 20_000;
const farTold = new WeakMap<object, { from: { x: number; y: number }; to: { x: number; y: number }; at: number }>();
/** A walk only to look or open that is shorter than this goes, nests or not. */
export const NEAR_LOOK_TILES = 25;
/** How close such a walk stops to the target: on screen and well inside reach (about 10 tiles). */
export const WALK_FIRST_TOLERANCE = 4;
/** look_at walks farther: it only looks, and 250 tiles is under half of the walk's own time limit at running speed. */
export const LOOK_WALK_MAX_TILES = 250;
/** One walk's cap, all its retries together (Player.walkTo gives a long way round no more). */
export const WALK_SECONDS = 110;

/** The body of a dead player this agent has stored at a place, or undefined. */
const storedBody = (h: Hands, to: { x: number; y: number }) => {
  const memory = h.looks?.memory as unknown as Memory | undefined;
  return memory && ownBodies(memory).find((b) => !b.gone && b.surface === memory.surface && Math.hypot(b.x - to.x, b.y - to.y) <= 0.6);
};

/**
 * The nest guard of walk_to for a walk to the body of a dead player: the refusal, or undefined when the way there is open. What the body
 * holds is told when this agent knows it.
 */
async function bodyBar(h: Hands, to: { x: number; y: number }): Promise<string | undefined> {
  const near = await atNest(h, to);
  if (!near || !('refuse' in near)) return undefined;
  const nest = nestNear(to, nestsFor(h)), body = storedBody(h, to);
  const holds = body && contentsText(body.items);
  const died = /you died/.test(near.refuse) ? ` You died near there lately: it takes ${HELD_TURRETS} loaded turrets within ${HELD_TILES} tiles.` : '';
  return `not walked to the body at ${to.x}, ${to.y}, it lies in reach of a nest${nest ? `: ${reachText(nest, to)}` : ''}. The body does not vanish (bodies never vanish in this game)${holds ? `, it holds ${holds}` : ''}: `
    + 'it waits until loaded turrets of ours cover the place or the nest is gone. Calling again or an order does not change that. Next step: go on with your task without it' + (body ? '; it stays in your memory of bodies.' : '.') + died;
}

/**
 * A tool that needs its target on screen or in reach: when it fails for that reason (`why`), walk to within reach of the target with
 * the walk primitive (same path finding and timeout), then do the job once more. The result says how far it walked. A walk that fails
 * fails the tool with the walk's reason and where it got to; a target more than maxTiles away is not walked to, unless it is a
 * thing of ours within OWN_WALK_MAX_TILES with no known nest that the way cannot go round. shy (look_at, open_entity): no walk of
 * NEAR_LOOK_TILES or more into or past a known nest or worm, by the test of the coded trips.
 */
export function walkingFirst(tool: Tool, why: string | string[], maxTiles = WALK_FIRST_MAX_TILES, shy = false): Tool {
  const whys = Array.isArray(why) ? why : [why];
  return {
    ...tool,
    // The walk may take its whole cap (WALK_SECONDS) before the tool runs.
    deadlineSeconds: (i) => WALK_SECONDS + DEADLINE_MARGIN_SECONDS + (tool.deadlineSeconds?.(i) ?? 0),
    async run(h, i, ctx) {
      const first = await tool.run(h, i, ctx);
      if (first.ok || !whys.some((w) => String(first.reason ?? '').includes(w))) return first;
      const to = { x: i.x as number, y: i.y as number };
      const { position: from, body_surface, body_platform } = await h.self();
      const far = Math.hypot(to.x - from.x, to.y - from.y);
      if (far <= WALK_FIRST_TOLERANCE) return first;
      // Without a name (look_at, open_entity) the target is known to be a body only when one is stored there.
      const bodyRefusal = i.name === BODY || (!i.name && storedBody(h, to)) ? await bodyBar(h, to) : undefined;
      if (bodyRefusal) return { ok: false, reason: bodyRefusal, distance: round(far) };
      let refuse: string | undefined;
      const places = (h as PlacedHands).places;
      // A refusal for a nest is only made after a look at the map where it was.
      if (far > maxTiles ? far <= OWN_WALK_MAX_TILES && passesNest(h, from, to) : shy && far >= NEAR_LOOK_TILES && whyOff(to, from, nestsFor(h))) await checkNests(h.looks, from, [to], nestsFor(h));
      if (far > maxTiles) {
        const ours = far <= OWN_WALK_MAX_TILES && !!(await places?.own(i.name as string | undefined, to).catch(() => false));
        if (!ours) refuse = `(at most ${maxTiles}${places ? `, or ${OWN_WALK_MAX_TILES} to a thing of ours: ${far > OWN_WALK_MAX_TILES ? 'this is farther' : 'none is known there'}` : ''})`;
        else if ((refuse = passesNest(h, from, to))) {
          const memory = h.looks?.memory as unknown as Memory | undefined;
          if (memory && (await allowed(memory, to))) refuse = undefined; else noteRefused(memory, to);
        }
      }
      const takes = tool.name === 'take_from' || tool.name === 'pick_from_slot';
      const nearer = takes && far > TIMED_WALK_TILES ? await places?.nearer(to, from, i.item ? String(i.item) : undefined).catch(() => undefined) : undefined;
      // Why the job was not done from the map (ground-view.ts) and somebody walks.
      const hint = { ...(nearer ? { nearer_chest: nearer } : {}), ...(first.not_from_map ? { not_from_map: first.not_from_map } : {}) };
      if (refuse) {
        const t = farTold.get(h);
        if (t && Date.now() - t.at < FAR_AGAIN_MS && Math.hypot(from.x - t.from.x, from.y - t.from.y) < 1 && Math.hypot(to.x - t.to.x, to.y - t.to.y) <= 10) return { ok: false, reason: 'too far, as just said' };
        farTold.set(h, { from, to, at: Date.now() });
        return { ok: false, reason: `too far to walk first: ${Math.round(far)} tiles ${refuse}; walk_to a nearer place, then try again`, distance: round(far), ...hint };
      }
      const danger = shy && far >= NEAR_LOOK_TILES ? whyOff(to, from, nestsFor(h)) ?? await whyNoTrip(h, from, to) : undefined;
      if (danger) return { ...hint, ok: false, reason: `not walked there: ${danger}. This rule is for looks only, walk_to is not barred by it. A place the map shows in sight (a roboport or radar near it brings it in sight), look_at reads without a walk`, distance: round(far) };
      const barred = await deathBar(h, to);
      if (barred) return { ...hint, ok: false, reason: barred, distance: round(far) };
      recallNests(h.looks);
      const started = Date.now();
      // A short walk keeps the walk's own cap; a long one gets all of it.
      const w = far > maxTiles ? await h.walkTo(to, WALK_FIRST_TOLERANCE, WALK_SECONDS * 1000) : await h.walkTo(to, WALK_FIRST_TOLERANCE);
      const seconds = Math.round((Date.now() - started) / 1000);
      const at = w.ok ? (w.position as { x: number; y: number }) : (await h.self()).position;
      // The middle of a wide building (landing pad, silo) cannot be walked to, its edge may be within reach all the same.
      const beside = !w.ok && /^no path/.test(String(w.reason)) && Math.hypot(at.x - from.x, at.y - from.y) >= 1 ? await tool.run(h, i, ctx) : null;
      const tiles = Math.hypot(at.x - from.x, at.y - from.y);
      const took = tiles > TIMED_WALK_TILES ? { seconds } : {};
      const walked = { from: pos(from), to: pos(at), tiles: round(tiles), ...took };
      // What the walk said about nests on its way.
      const note = w.ok && typeof w.note === 'string' && (far > maxTiles || /nest|worm|killed/.test(w.note)) ? { walk_note: w.note } : {};
      if (beside && (beside.ok || !whys.some((x) => String(beside.reason ?? '').includes(x)))) return { ...beside, walked, now_at: pos(at), ...standsOn(body_surface, body_platform), ...hint };
      if (!w.ok) {
        if (NO_WAY_ROUND.test(String(w.reason))) noteRefused(h.looks?.memory, to);
        const left = Math.hypot(to.x - at.x, to.y - at.y);
        // Cut on a long way (an alarm, a chat line, the time cap): the same call takes it up from here.
        const goes = far > TIMED_WALK_TILES && left <= far - 10 ? `; came ${Math.round(tiles)} tiles${tiles > TIMED_WALK_TILES ? ` in ${seconds} s` : ''}, the same call goes on from here` : '';
        return { ok: false, reason: `could not walk there first: ${w.reason}${goes}`, stopped_at: pos(at), ...standsOn(body_surface, body_platform), tiles_from_target: round(left), ...hint };
      }
      const r = await tool.run(h, i, ctx);
      return { ...r, walked, now_at: pos(at), ...standsOn(body_surface, body_platform), ...note, ...hint };
    },
  };
}

/**
 * The rules of the coded trips (trips.ts barred) for a walk only to look or open: not to nor past an attack or enemy group, and not beyond
 * the loaded turrets with a nest near the way. A body with arms may make such a trip for work, a look is never worth it: judged as one with no gun.
 */
async function whyNoTrip(h: Hands, from: { x: number; y: number }, to: { x: number; y: number }): Promise<string | undefined> {
  const memory = h.looks.memory as unknown as Memory, team = nestTeam(memory);
  const trips = new Trips({
    agent: team?.agent ?? '', tracer: undefined as never, hands: undefined as never,
    read: async () => ({ ...(await h.looks.combat().catch(() => ({ tick: 0 }) as Combat)), position: from, gun: null }),
    ...(team ? { attacks: () => team.board.losses(team.agent, (b) => b.hot.map((a) => ({ ...a })), { read: true }) } : {}),
    turrets: () => outlineTurrets(memory), nests: () => nestsFor(h), recheck: (me, targets) => checkNests(h.looks, me, targets, nestsFor(h)),
  });
  const why = await trips.barred(to);
  return why?.replace(/^not walked to [^:]*: /, '').replace(/; missing for that: .*/, `, and a nest is known within ${NEST_TILES} tiles of that way`);
}

/** What a walk says that stopped before a nest (player.ts travel). */
const NO_WAY_ROUND = /no way round .* was found, and the walk does not pass it|no way there keeps \d+ tiles from the nests/;

/** The refusal for a long walk whose way passes a known nest or worm that it cannot go round within one walk. */
function passesNest(h: Hands, from: { x: number; y: number }, to: { x: number; y: number }): string | undefined {
  const route = planRoute(from, to, nestsFor(h));
  if (route.kind === 'straight') return undefined;
  const length = route.kind === 'round' ? route.points.reduce((s, p, i) => { const a = i ? route.points[i - 1]! : from; return s + Math.hypot(p.x - a.x, p.y - a.y); }, 0) : Infinity;
  return length * MS_PER_TILE < WALK_SECONDS * 1000 - 2000 ? undefined : `and the way passes a nest at ${Math.round(route.nest.x)},${Math.round(route.nest.y)} that one walk cannot go round`;
}

const REACH_NOTE = ' A thing of ours known there is walked to from up to 800 tiles (100 tiles take about 11 s).' + ' The character may have moved: when it walked, the result has "walked" and "now_at" (its new position).';

export const lookAt: Tool = {
  name: 'look_at',
  description:
    'Hover the cursor over something on screen and read its hover panel: name, type, status, health, contents of a chest, fuel, ore amount, the module slots of a machine (how many, what is in them, how many are empty), how full a belt is there (on_belt: the items summed over about 5 tiles, fewer on a short belt or at its end, not the count on one tile, and what that sum says of fullness), what a drill drops on, the filter of an inserter or splitter, why an inserter stands (stands: its filter, an item its machine does not want, a condition, a full target), why robots do not fill a requester or buffer chest (unfilled_requests), the fluid in a pipe, tank or flamethrower turret (the turret also its direction), and for a machine with fluid connections (pumpjack, refinery, chemical plant) each one as fluid_connections: in or out, its fluid (of the recipe set, also while empty), the side of the machine, and pipe_tile, where a pipe joins it. ' +
    'Prefer it to inspect one entity or ore tile without opening it. Give the position from look_around and, to be sure, the name. ' +
    'If the thing is off screen and the map shows the place in sight now (radar, roboport, turret), it is read on the map, without walking ("seen_on_map"). Otherwise it walks within reach of it first (up to 250 tiles) and says how far it walked; no need to walk_to before. It does not walk ' + NEAR_LOOK_TILES + ' tiles or more into or past a known nest or worm. Any point on the thing finds it.' + REACH_NOTE + ' Fails with "nothing there", or with the walk\'s reason. Returns the age of the answer. ' +
    'A machine that needs electricity and has none gets a first field "power" that says why (outside every pole\'s supply area, with the nearest pole and a spot for a new one, or connected but nothing produces power) and what to do. A waiting machine whose feed a foreign item blocks (in an inserter\'s hand, or where its belt ends), or that an inserter stands beside, gets "held_up": which item or inserter, where, and what to do.',
  input_schema: schema({ name: { type: 'string', description: 'Entity name expected there, for example "stone-furnace".' }, x, y, refresh }, ['x', 'y']),
  async run(h, i) {
    const target = { name: i.name as string | undefined, position: { x: i.x as number, y: i.y as number } };
    let r = await h.looks.at(target, { refresh: i.refresh as boolean | undefined, onIt: true }), onMap: { area?: Box } | undefined;
    if (!r.ok && REACH_WHYS.some((w) => String((r as { reason: string }).reason).includes(w))) {
      // Far off and in sight: the map shows it, so nobody has to go there. A map that did not show it leaves the walk.
      const m = await h.looks.atOnMap(target, { onIt: true });
      if (m.ok || m.reason === 'nothing there') { r = m; onMap = m; } else r = { ...r, not_from_map: m.reason };
    }
    if (!r.ok && i.name && /nothing there/.test(r.reason)) forgetEntity(h.looks.memory, i.name as string, { x: i.x as number, y: i.y as number }, true); // seen gone: goals stop counting it
    const out: ToolResult = seen(r, hoveredOut);
    if (onMap) out.seen_on_map = true;
    if (!r.ok || !out.ok) return out;
    const line = await lineAt(h, /^(transport-belt|underground-belt|splitter)$/.test(r.value.type) ? r.value.position : r.value.type === 'mining-drill' && /belt|splitter/.test(r.value.drop_target?.name ?? '') ? r.value.drop_target!.position : undefined).catch(() => undefined);
    if (line) out.belt_line = lineText(line);
    const jam = r.remembered ? undefined : await heldUp(h, r.value, onMap?.area);
    if (jam) out.held_up = jam;
    // The advice for a machine outside every supply area names the poles on screen, which are not the ones at a place seen on the map.
    if (onMap && electricState(r.value) === 'unconnected') return withPower(out, "no power: it is outside every pole's supply area. Call fix_power on this machine.");
    try { return withPower(out, await powerLine(h, r.value, false)); } catch { return out; }
  },
};

export const lookMap: Tool = {
  name: 'look_map',
  description:
    'Open the map, zoom and pan it to a rectangle of the world and read the ore patches charted there (where they are, not how rich), then close the map. ' +
    'On Vulcanus it names the areas of living demolishers in the picture; it also names landed pods with unclaimed items there. ' +
    'Prefer it to find ore beyond the screen. Fails when the rectangle is too big for the map window. Returns the age of the answer.',
  input_schema: schema({
    x1: { type: 'number', description: 'West edge, world tiles.' }, y1: { type: 'number', description: 'North edge, world tiles.' },
    x2: { type: 'number', description: 'East edge, world tiles.' }, y2: { type: 'number', description: 'South edge, world tiles.' }, refresh,
  }, ['x1', 'y1', 'x2', 'y2']),
  async run(h, i) {
    const a = i as Record<string, number>;
    const area = { left_top: { x: Math.min(a.x1, a.x2), y: Math.min(a.y1, a.y2) }, right_bottom: { x: Math.max(a.x1, a.x2), y: Math.max(a.y1, a.y2) } };
    const look = await h.looks.map(area, { refresh: i.refresh as boolean | undefined });
    const areas = await areasShown(h, () => (look.ok ? look.value.rect : undefined)), unclaimed = look.ok ? await unclaimedShown(h, look.value.rect) : {};
    return seen(look, (v: MapView) => {
      const p = first(v.patches, 15);
      return {
        seen_area: { left_top: pos(v.rect.left_top), right_bottom: pos(v.rect.right_bottom) }, zoom: round(v.zoom), ...areas, ...unclaimed,
        patches: p.list.map((e) => ({ resource: e.resource, tiles: e.tiles, centroid: pos(e.centroid) })), patches_omitted: p.omitted,
      };
    });
  },
};

export const findOnMap: Tool = {
  name: 'find_on_map',
  description:
    'Search the map for where the team\'s own things of one name stand on the planet you are on (charted land only), as the factory search of the map does: the nearest first, each with its status if it has one, and how many there are in all. ' +
    'The name must be the exact entity name, for example "nuclear-reactor", "artillery-turret" or "radar".',
  input_schema: schema({
    name: { type: 'string', description: 'Exact entity name, for example "radar".' },
    limit: zeroWhenMissing({ type: 'integer', description: 'Most things to list, nearest first; 0 for 30. At most 100.' } as const),
    refresh: zeroWhenMissing({ ...refresh }),
  }),
  async run(h, i) {
    const r = await h.looks.find(i.name as string, { refresh: i.refresh as boolean | undefined });
    return seen(r, (v) => {
      const list = v.things.slice(0, Math.max(0, (i.limit as number | undefined) ?? 0) || 30);
      return { found: v.total, things: list.map((t) => ({ ...pos(t.position), ...(t.status ? { status: t.status } : {}) })), omitted: v.total - list.length };
    });
  },
};

export const lookSoil: Tool = {
  name: 'look_soil',
  description:
    'Gleba: where yumako and jellynut soil lies near a place and how much of it is free. Opens the map, pans there, reads charted land only, closes it. ' +
    'For each fruit up to 8 areas, fullest first: x, y is a place for an agricultural tower that reaches the area (3x3 free of water and wetland), then soil tiles, free_cells, own buildings on the soil and the tiles they cover, wetland tiles (take no building). ' +
    'free_cells counts the whole 3x3 cells (a tower plants only on those) of a tower standing at exactly x, y, on soil no fuller area has counted. in_the_way names what stands at x, y and must be removed first. no_tower_spot: no tower fits, patch is only where the soil is. ' +
    'truncated: the read hit its limit, so things are missing and cells counted free may be taken; ask a smaller radius. ' +
    'For each own tower within the radius: its free cells by fruit, planted cells, and what blocks the others. Use it to site a tower, or to see why one plants nothing.',
  input_schema: schema({
    x, y,
    radius: zeroWhenMissing({ type: 'integer', description: 'Tiles each side of x, y to search; 0 for 40. At most 64.' } as const),
    refresh: zeroWhenMissing({ ...refresh }),
  }),
  effect: 'read',
  async run(h, i) {
    const r = await h.looks.soil({ x: i.x as number, y: i.y as number }, { radius: i.radius as number | undefined, refresh: i.refresh as boolean | undefined });
    return seen(r, ({ area, ...v }) => ({
      seen_area: { left_top: pos(area.left_top), right_bottom: pos(area.right_bottom) },
      ...(v.truncated ? { warning: 'truncated: not everything was read, so cells counted free may be taken; ask a smaller radius' } : {}), ...v,
      ...(v.yumako.length || v.jellynut.length ? {} : { note: v.uncharted ? 'no soil seen; part of the area is not charted' : 'no soil of a whole cell in this area: ask for another place or a wider radius' }),
    }));
  },
};

export const lookPatchRichness: Tool = {
  name: 'look_patch_richness',
  description:
    'Open the map, zoom in on an ore patch and hover one of its tiles to read how much ore is left there, then close the map. ' +
    'Prefer it to choose between patches. Give the patch resource and centroid from look_around or look_map. Returns the amount of the hovered tile and the age of the answer.',
  input_schema: schema({ resource: { type: 'string', description: 'Ore name, for example "iron-ore".' }, x, y, refresh }, ['resource', 'x', 'y']),
  async run(h, i) {
    return seen(await h.looks.richness({ resource: i.resource as string, centroid: { x: i.x as number, y: i.y as number } }, { refresh: i.refresh as boolean | undefined }),
      (v) => ({ resource: v.resource, tile: pos(v.position), amount: v.amount }));
  },
};

export const lookCrafting: Tool = {
  name: 'look_crafting',
  description: 'Look at the crafting queue shown on the HUD in game view (leaves the map first). Prefer it to see whether hand crafting has finished. Returns the queue (each entry with the seconds until it is ready) and its age.',
  input_schema: schema({ refresh }, []),
  async run(h, i) {
    const q = await h.looks.crafting({ refresh: i.refresh as boolean | undefined });
    const age = q.ok ? q.ageTicks / 60 : 0; // a remembered queue has run on since
    return seen(q, (v) => {
      const f = first(v, 20);
      return { queue: f.list.map(({ ready_in, prerequisite: _, ...e }) => (ready_in === undefined ? e : { ...e, ready_in_seconds: Math.max(0, Math.ceil(ready_in - age)) })), queue_omitted: f.omitted };
    });
  },
};

export const lookResearch: Tool = {
  name: 'look_research',
  description: 'Look at the current research and its progress shown on the HUD in game view (leaves the map first). Returns null when nothing is being researched, and the age of the answer.',
  input_schema: schema({ refresh }, []),
  async run(h, i) {
    return seen(await h.looks.research({ refresh: i.refresh as boolean | undefined }), (v) => ({ research: v }));
  },
};

/** Self-recycling and unbarrelling give an item back and are no way to make it; scrap-recycling is where Fulgora's things come from. */
const givesBack = (name: string): boolean => (name.endsWith('-recycling') && name !== 'scrap-recycling') || /^empty-.+-barrel$/.test(name);

/** The character's own categories: advanced-crafting is for machines only. */
export const BY_HAND: ReadonlySet<string> = new Set(['crafting', 'hand-crafting']);

/** The recipes that make one item or fluid, from the game's data: what the Factoriopedia shows. It reads no game state. */
export const lookRecipe: Tool = {
  name: 'look_recipe',
  description:
    'Look up how an item or fluid is made, as the Factoriopedia shows it: every recipe that makes it, the machines that can run it, the ingredients and products with amounts (fluid: true marks a fluid) and the craft seconds at speed 1. ' +
    'Use it before you give a step up over a recipe. It lists recipes only, not what is mined or pumped, and not whether a recipe is researched (look_technologies).',
  input_schema: schema({ item: { type: 'string', description: 'Exact item or fluid name, for example "holmium-plate" or "electrolyte".' } }, ['item']),
  effect: 'read',
  async run(_h, i) {
    const { recipes, machines, resources, tiers } = loadGameData(), item = String(i.item);
    const all = Object.values(recipes), makes = (r: (typeof all)[number]) => r.results.some((p) => p.name === item);
    const known = item in tiers || Object.values(resources).some((r) => r.results.some((p) => p.name === item)) || all.some((r) => makes(r) || r.ingredients.some((p) => p.name === item));
    if (!known) return { ok: false, reason: 'no item or fluid of that name', fix: 'give the exact name with hyphens, for example "holmium-plate"' };
    const amounts = (list: (typeof all)[number]['ingredients']) => list.map((p) => ({ name: p.name, amount: Math.round(p.amount * 1000) / 1000, ...(p.fluid ? { fluid: true } : {}) }));
    const found = all.filter((r) => makes(r) && !givesBack(r.name)).map((r) => ({
      recipe: r.name,
      made_in: [
        ...Object.values(machines).filter((m) => m.categories.some((c) => r.categories.includes(c))).map((m) => m.name),
        ...(r.categories.some((c) => BY_HAND.has(c)) && !r.ingredients.some((p) => p.fluid) ? ['your own hands (craft)'] : []),
      ],
      ingredients: amounts(r.ingredients), products: amounts(r.results), seconds: r.time,
    }));
    return { ok: true, item, recipes: found, ...(found.length ? {} : { note: 'no recipe makes it: it is mined, pumped, gathered or grown' }) };
  },
};

// ---------- motor ----------

export const lookProduction: Tool = {
  name: 'look_production',
  description:
    'Open the production statistics window (the P key), pick a time frame and read what it shows: for every item made or used in that frame, how many per minute ' +
    '(averaged over the frame, so a line that started a minute ago looks slower in the 10m frame), then close it. Use it to learn whether a line makes what a rate goal asks ' +
    'and to see which items are used up faster than they are made. Frames: 1m, 10m, 1h. Items with no flow in the frame are not listed. Returns the age of the answer; ' +
    'the answer stays fresh about half a frame. It shows items only, not fluids or electricity.',
  input_schema: schema({ frame: { type: 'string', enum: FRAME_NAMES, description: 'Time frame of the window: 1m, 10m or 1h.' }, refresh }, ['frame']),
  async run(h, i) {
    return seen(await h.looks.production(i.frame as Frame, { refresh: i.refresh as boolean | undefined }), (v: ProductionView) => {
      const rows = [...v.rows].sort((a, b) => b.produced + b.consumed - (a.produced + a.consumed));
      const f = first(rows, 40);
      return {
        frame: v.frame,
        produced_per_minute: Object.fromEntries(f.list.filter((r) => r.produced > 0).map((r) => [r.item, r.produced])),
        consumed_per_minute: Object.fromEntries(f.list.filter((r) => r.consumed > 0).map((r) => [r.item, r.consumed])),
        ...(f.omitted ? { items_omitted: f.omitted } : {}),
        ...(rows.length ? {} : { nothing: `nothing was made or used here in the last ${v.frame}` }),
      };
    });
  },
};

/**
 * The gap report: required rates of rate goals (from the calculator) against what the production look measured, and the bottlenecks.
 * rateGoals gives the charter run's rate goals; without it the model names one goal itself.
 */
export function gapReportTool(rateGoals: () => RateCheck[] = () => []): Tool {
  return {
    name: 'gap_report',
    description:
      'Compare what the rate goals need with what the production window showed (look_production first, same frame): returns, per goal, the shortest chain of what ' +
      'is missing as "bottlenecks" (the first item that is short while everything it is made from is fine: go and look at the machines that make it) and "unmeasured" ' +
      '(inputs that showed no flow in the window: look at those too). It makes no gesture itself and uses only the remembered production look; ' +
      'with none fresh it says which look_production to make. Without arguments it covers the rate goals of the charter; or name one with item and per_minute.',
    input_schema: schema({
      item: { type: 'string', description: 'Item of a rate to check, for example "iron-gear-wheel". Omit to use the charter rate goals.' },
      per_minute: { type: 'number', description: 'Wanted items per minute (with item).' },
      window_minutes: { type: 'number', description: 'Window of the goal in minutes: 1, 10 or 60 (with item). Default 10.' },
    }, []),
    async run(h, i) {
      const named = i.item !== undefined;
      if (named && !(typeof i.per_minute === 'number' && i.per_minute > 0)) return { ok: false, reason: 'give per_minute above 0 with item' };
      const goals: RateCheck[] = named
        ? [{ kind: 'rate', item: i.item as string, perMinute: i.per_minute as number, windowMinutes: (i.window_minutes as number | undefined) ?? 10 }]
        : rateGoals();
      if (!goals.length) return { ok: false, reason: 'no rate goals in the charter: give item and per_minute' };
      const now = { tick: (await h.self()).tick, wall: Date.now() };
      const reports: Record<string, unknown>[] = [];
      for (const c of goals) {
        const frame = frameFor(c.windowMinutes);
        if (!frame) { reports.push({ item: c.item, status: 'unknown', reason: `the production window shows at most 60 minutes, not ${c.windowMinutes}` }); continue; }
        const f = h.looks.memory.recall<ProductionView>(`production_${frame}`, 'me', now);
        if (!f || f.stale) {
          reports.push({ item: c.item, status: 'unknown', frame, reason: f ? `the production look is ${f.ageTicks} ticks old` : 'production never looked at', look: `look_production ${frame}` });
          continue;
        }
        const measured: Record<string, number> = Object.fromEntries(f.value.rows.map((r) => [r.item, r.produced]));
        measured[c.item] ??= 0; // the window shows nothing for an item with no flow: that is a measured zero for the goal itself
        try {
          const g = gap(plan(loadGameData(), { [c.item]: c.perMinute }, {}), measured, 0); // the charter's rule: at least the target, no tolerance
          reports.push({
            item: c.item, frame, required_per_minute: c.perMinute, measured_per_minute: measured[c.item], on_target: measured[c.item] >= c.perMinute,
            bottlenecks: g.bottlenecks.slice(0, 5).map((b) => ({ item: b.item, short_per_minute: Math.round(b.shortfall * 10) / 10, missing_share: Math.round(b.fraction * 100) / 100 })),
            unmeasured: g.unmeasured, age_ticks: f.ageTicks,
          });
        } catch (e) {
          if (!(e instanceof CalcError)) throw e;
          reports.push({ item: c.item, status: 'unknown', frame, reason: `the calculator cannot plan this: ${e.message}` });
        }
      }
      return { ok: true, goals: reports };
    },
  };
}
export const gapReport = gapReportTool();

/** A walk whose time ran out and that came at least this much nearer is worth the same call again. */
const NEARER_TILES = 5;
/** The advice after "walled in": the first opening outside others' claims, one of our own before the rest. Nothing is done here. */
async function wayOut(h: Hands, open: Opening[], target: { x: number; y: number }): Promise<string> {
  const { claimOn } = h as Partial<GuardedHands>, places = (h as PlacedHands).places;
  const free: (Opening & { ours: boolean })[] = [];
  for (const o of open) {
    const { x, y } = o.position;
    if (await claimOn?.([{ x1: x, y1: y, x2: x, y2: y }]).catch(() => 'not known')) continue; // an unread claim counts as one
    const ours = !!(await places?.own(o.name, { x, y }).catch(() => false));
    free.push({ ...o, ours });
    if (ours) break;
  }
  const best = free.find((o) => o.ours) ?? free[0];
  if (!best) return 'no single pipe, wall, pole, belt or chest outside a teammate\'s claim opens a way out. Other ways: landfill with place (water only), cliff-explosives for cliffs (no tool of yours throws them), else ask with board_message to "all"';
  const { x, y, direction } = best.position, t = best.through;
  return `way out: 1) pick_up_entity name "${best.name}" at ${x}, ${y}${best.ours ? '' : ' (not known as yours)'}; 2) walk_to ${t.x}, ${t.y}; 3) place item "${best.name}" at ${x}, ${y} direction "${direction}" to put it back${/chest$/.test(best.name) ? `, and insert_into what came out of it (picking it up loses its slot limit${best.name === 'storage-chest' ? ' and filter' : ''}: look before step 1 and restore it)` : ''}; then walk_to ${target.x}, ${target.y}`;
}

export const walkTo: Tool = {
  name: 'walk_to',
  description:
    'Walk to a world position by holding the movement keys, going around obstacles it can see, and round the nests your team knows. Takes a few seconds to a minute. From 250 tiles on use drive_to. ' +
    'Returns your final position. It fails with a reason such as "stuck", "no path" or "timeout"; then look around and pick another route or target.',
  input_schema: schema({ x, y, tolerance: bounded({ type: 'number', description: 'Stop when this close, in tiles. Default 0.5.' }, 0.3, 20) }, ['x', 'y']),
  run: async (h, i) => {
    const target = { x: i.x as number, y: i.y as number };
    recallNests(h.looks);
    const near = await atNest(h, target);
    if (near && 'refuse' in near) return { ok: false, reason: near.refuse };
    const { position: from, body_surface, body_platform } = await (async () => await h.self())().catch(() => ({ position: undefined, body_surface: undefined, body_platform: undefined })); // the walk itself answers for a body that cannot be read
    const end = Date.now() + WALK_SECONDS * 1000;
    let r = await h.walkTo(target, i.tolerance as number | undefined);
    // No way to the tile itself (dense buildings, a wall, water): the nearest the path finder reaches, trying wider circles.
    const why = r.ok ? '' : r.reason; // what is in the way, kept when a wider circle succeeds
    for (const wide of [2, 4, 6]) {
      if (r.ok || !/^(no path|cannot be reached)/.test(r.reason) || wide <= ((i.tolerance as number | undefined) ?? 0.5)) break;
      // 50 s at most: a walk given more may take the whole 110 s for itself (see walkRound).
      const left = end - Date.now();
      if (left < 1000) break;
      const n = await h.walkTo(target, wide, Math.min(50000, left));
      if (n.ok) r = { ...n, note: `${target.x}, ${target.y} itself is not reachable from here (${why}): stopped at ${round(n.position.x)}, ${round(n.position.y)}, ${round(Math.hypot(n.position.x - target.x, n.position.y - target.y))} tiles from it` } as typeof n;
    }
    if (!r.ok && /^walled in/.test(r.reason)) { const { openings, ...rest } = r as typeof r & { openings?: Opening[] }; r = { ...rest, reason: `${r.reason}; ${await wayOut(h, openings ?? [], target)}` }; }
    if (!r.ok && NO_WAY_ROUND.test(r.reason)) noteRefused(h.looks.memory, target);
    const left = (p: { x: number; y: number }) => Math.hypot(target.x - p.x, target.y - p.y), stop = r.position as { x: number; y: number } | undefined;
    if (!r.ok && from && stop && /^timeout/.test(r.reason) && left(from) - left(stop) >= NEARER_TILES) r = { ...r, reason: `${r.reason}; the same call goes on from here` };
    // Worms this player has seen (memory only, no new look).
    const bridge = (h.looks as { p?: { bridge?: object } } | undefined)?.p?.bridge;
    const worm = bridge && reaching(target, noteWorms(bridge, []));
    const warning = [near?.warning, worm ? wormText(worm) : undefined].filter(Boolean).join(' ');
    return { ...r, ...standsOn(body_surface, body_platform), ...(warning ? { warning } : {}) };
  },
};

export const mine: Tool = changing({
  name: 'mine',
  description:
    'Mine one thing by hand (a tree, yumako-tree or jellystem, rock, ore tile or building) by holding the mouse on it, walking into reach first. Give the name and position as listed by look_around. ' +
    'Returns what was added to your inventory. Fails with "not found", "not selectable" (something covers it), "out of reach" or "timeout". Ore tiles stay after mining; trees, plants and rocks vanish. A plant gives its fruit (yumako, jellynut); grown_percent says how grown it was, under 100 it gives little or nothing. ' +
    'Mining one thing is slow work: for more than a couple of items use gather, which does the walking and the mining of many tiles in one call.',
  input_schema: schema({ name: { type: 'string', description: 'Entity name, for example "iron-ore" or "tree-01".' }, x, y }),
  run: (h, i) => guardingPower(h, i.name as string, { x: i.x as number, y: i.y as number }, async () => {
    const name = i.name as string, position = { x: i.x as number, y: i.y as number };
    // A plant is looked at first: once mined, how grown it was cannot be read any more.
    const [plant] = PLANT_FRUIT[name] ? await h.nearby(0.6, { center: position, names: [name], limit: 1 }).catch(() => []) : [];
    // mine walks into reach by itself: to a body only where walk_to would go.
    if (name === BODY) {
      const me = (await h.self()).position;
      const bar = Math.hypot(position.x - me.x, position.y - me.y) > WALK_FIRST_TOLERANCE ? await bodyBar(h, position) : undefined;
      if (bar) return { ok: false, reason: bar };
    }
    const r = await h.mine({ name, position });
    return plant?.grown === undefined ? r : { ...r, grown_percent: plant.grown };
  }),
}, ['inventory', 'around', 'at', 'richness', 'map']); // mining can exhaust an ore tile: its amount and the patch change

/** Slack on top of a routine's own cap in deadlineSeconds: a routine may end a little after its limit (a walk or a look in progress). */
export const DEADLINE_MARGIN_SECONDS = 30;
/** The refuel round's own cap (rig/src/routines/refuel.ts: maxSeconds default 240). */
const REFUEL_MAX_SECONDS = 240;
/** The setup_power routine's own cap, passed below. Worst case: hand-crafting missing parts (40 s), two walks of 80 tiles to a shore with detours (about 40 s), up to 12 pieces at 3 s (36 s), the walk back to fuel and the status looks (25 s). */
const POWER_MAX_SECONDS = 170;

/** Whether the character died meanwhile: true once it is dead or was replaced by a new body. One life read a second at most. Undefined when the hands cannot tell. */
export function hasDied(h: unknown): (() => Promise<boolean>) | undefined {
  const p = h as { life?: () => Promise<{ alive: boolean; body: number | null }> };
  if (typeof p.life !== 'function') return undefined;
  let body: number | null | undefined, at = 0, gone = false;
  return async () => {
    if (gone) return true;
    if (Date.now() - at < 1000) return false;
    at = Date.now();
    try {
      const l = await p.life!();
      if (!l.alive || (body !== undefined && l.body !== body)) return (gone = true);
      body ??= l.body;
    } catch { /* a failed read is no signal */ }
    return false;
  };
}

/** What stops a long tool early: a chat line is waiting (chat: agent/src/ears.ts waiting()) or the character died. */
const chatOrDeath = (chat?: () => Promise<boolean>): NonNullable<Tool['watch']> => (h) => {
  const died = hasDied(h);
  return async () => {
    if (chat && (await chat().catch(() => false))) return 'chat';
    return (await died?.()) ? 'died' : undefined;
  };
};

/** The gather tool; interrupted tells when a chat line is waiting. */
let gatherHinted = -Infinity;
export const gatherTool = (interrupted?: () => Promise<boolean>): Tool => changing({
  name: 'gather',
  description:
    'Gather a number of one resource by hand in one call: finds the nearest ore tiles, trees or rocks on screen, walks to them, mines tile after tile, ' +
    'and when nothing is in view opens the map to find a charted patch (ores) or a group of trees or rocks, or walks on to look for them. Hand mining is slow (about 30 ore a minute, much faster for wood). The time limit follows the amount (walking, plus 2 s an ore, plus a margin), at most 180 s: one call fits about 80 ore, coal or stone, and 500 wood, a far patch less. ' +
    'For rock and ash-tree count is the number of rocks or trees, and gained says which items they gave: on Vulcanus rocks give iron-ore, copper-ore, stone and tungsten-ore, about 7 s each with the walking (some 25 in one call), an ash tree gives 2 carbon in about 2.5 s (it leaves out ashland-lichen-tree-flaming: mined, that leaves a fire that spreads and kills, so do not mine one yourself); elsewhere rocks give mostly stone, huge ones coal too. ' +
    'For yumako-tree and jellystem (Gleba) count is the number of plants; a fully grown one gives 50 fruit. Young ones are left to grow: when only those are left it says so, and not_grown names the most grown of them with their percent. ' +
    'On Vulcanus it takes nothing in the area of a living demolisher nor within 10 tiles of one, and walks round them. ' +
    'Prefer it to repeated mine calls whenever you need more than a couple of items. Returns how many were gathered (as the inventory shows), the seconds used and the tiles mined. ' +
    'When time runs out with part of the amount it still succeeds: gathered, missing and next say how to go on (call again for the rest). Fails with a reason such as "no iron-ore charted near here", "mining keeps failing" or nothing mined at all; it can stop a little after the limit. ' +
    'It takes nothing near a known nest or worm, and walks to nothing over 100 tiles off: it answers where that is instead. ' +
    'A count that hand mining cannot reach in max_seconds (2 s an ore, wood 4 a second) is refused with the largest that fits; after "no trees in view" asking for wood again nearby fails at once.',
  input_schema: schema({
    resource: { type: 'string', enum: [...GATHER_RESOURCES], description: 'What to gather: iron-ore, copper-ore, coal, stone, calcite, wood from trees, rock (big and huge rocks), ash-tree (the trees of Vulcanus, for carbon; there is no wood there), or yumako-tree or jellystem (the plants of Gleba, for yumako or jellynut).' },
    count: bounded({ type: 'integer', description: 'How many items to gather; for rock, ash-tree, yumako-tree and jellystem how many of them.' }, 1, 500),
    max_seconds: bounded({ type: 'integer', description: 'Upper limit in seconds; the call may end sooner, as the amount needs. Default 180.' }, 5, 180),
  }, ['resource', 'count']),
  routine: { name: GATHER.name, version: GATHER.version },
  deadlineSeconds: (i) => Math.min((i.max_seconds as number | undefined) ?? MAX_CALL_SECONDS, MAX_CALL_SECONDS) + DEADLINE_MARGIN_SECONDS,
  watch: chatOrDeath(interrupted),
  run: async (h, i, ctx) => {
    // A chest the agent saw with enough of it: said once in a while, asked again it digs.
    const lying = Date.now() - gatherHinted > SEEN_MS / 5 ? seenLying((h as Partial<Hands>).looks?.memory as Memory | undefined, String(i.resource), Date.now(), i.count as number) : '';
    if (lying) { gatherHinted = Date.now(); return { ok: false, reason: `not started: you saw ${lying}. take_from there instead of digging by hand; if it is gone, call gather again` }; }
    const looks = (h as Partial<Hands>).looks as { p?: { bridge?: object }; memory?: Memory } | undefined;
    const r = await gatherClear(h, { resource: i.resource as (typeof GATHER_RESOURCES)[number], count: i.count as number, maxSeconds: (i.max_seconds as number | undefined) ?? 180, ...ctx });
    if (r.ok || !r.far) return r;
    const [items, use] = i.resource === 'wood' ? ['small-electric-pole', 'for poles'] : i.resource === 'coal' ? ['coal solid-fuel', 'for fuel'] : [String(i.resource), 'instead'];
    const lies = seenLying(looks?.memory, items, Date.now(), 1);
    return lies ? { ...r, reason: `${r.reason}. Or ${use}: you saw ${lies}; take_from there` } : r;
  },
}, ['inventory', 'around', 'richness', 'map']); // not "at": gathering changes no machine
export const gather: Tool = gatherTool(); // mining can exhaust ore tiles and trees, and the routine walks

export const pickItem: Tool = changing({
  name: 'pick_item',
  description:
    'Take a whole stack of an item from your inventory into your hand (opens the character screen and clicks the slot). ' +
    'Use it before placing by hand. Fails with "not in inventory".',
  input_schema: schema({ item: { type: 'string', description: 'Item name, for example "stone-furnace".' } }),
  run: (h, i) => h.pickItem(i.item as string),
}, ['inventory']); // only moves a stack between inventory and hand; nothing in the world changes

const direction: Prop = { type: 'string', description: 'north, east, south or west.', enum: [...DIRS] };

/** Where a mining drill drops, as the centre of the tile: the drill's output point turns with it (measured: a burner drill facing north at 4, 26 drops at 3.65, 24.70). */
const DROP_VECTOR: Record<string, [number, number]> = { 'burner-mining-drill': [-0.5, -1.3], 'electric-mining-drill': [0, -1.85], 'big-mining-drill': [0, -2.85] };
export function dropTile(name: string, at: { x: number; y: number }, direction: string | undefined): { x: number; y: number } | undefined {
  const v = DROP_VECTOR[name];
  const turns = ['north', 'east', 'south', 'west'].indexOf(direction ?? 'north');
  if (!v || turns < 0) return undefined;
  let [dx, dy] = v;
  for (let k = 0; k < turns; k++) [dx, dy] = [-dy, dx]; // a quarter turn clockwise
  return { x: Math.floor(at.x + dx) + 0.5, y: Math.floor(at.y + dy) + 0.5 };
}
type Near = { name: string; type: string; position: { x: number; y: number }; box?: { left_top: { x: number; y: number }; right_bottom: { x: number; y: number } }; direction: number };
const tileOf = (p: { x: number; y: number }) => `${Math.floor(p.x)},${Math.floor(p.y)}`;
const pos1 = (p: { x: number; y: number }) => `${Math.round(p.x * 10) / 10}, ${Math.round(p.y * 10) / 10}`;

/**
 * place: when it fails with a spot that is not free, say by what (the game's own reason is often empty). The agent's own character on the
 * spot is no obstacle for a player: it steps to a free tile in build reach (not onto the drop tile of a drill) and builds. Items lying
 * on the ground do not block a build (measured), so they are named but not picked up. After a drill is placed the result says where it drops.
 */
/** What has no business on an ore patch (drills, furnaces at drills, belts, inserters, poles and pipes have). */
const NOT_ON_ORE = /turret$|^lab$|^assembling-machine|^steam-engine$|^boiler$|^radar$|^stone-wall$/;
export async function placeMakingRoom(h: Hands, item: string, pos: { x: number; y: number }, direction: (typeof DIRS)[number] | undefined): Promise<ToolResult> {
  const go = () => (direction === undefined ? h.place(item, pos) : h.place(item, pos, { direction })) as Promise<ToolResult>;
  let r = await go();
  if (r.ok && r.tile) { // floor, not a building: nothing to remember, hover or power
    const { entity: _tile, ...rest } = r as ToolResult & { entity?: unknown };
    const laid = (r.tile as { laid: number }).laid;
    return (laid > 1 ? { ...rest, note: `${laid} ${item} were laid, not one: the area around the spot is covered too` } : rest) as ToolResult;
  }
  if (r.ok) {
    const e = r.entity as { name?: string; position?: { x: number; y: number }; direction?: unknown } | undefined;
    const off = e?.position ? Math.max(Math.abs(e.position.x - pos.x), Math.abs(e.position.y - pos.y)) : 0;
    if (off > 0.75) r = { ...r, moved: `it stands at ${e!.position!.x}, ${e!.position!.y}, not where you asked: look whether it still meets its belt or neighbour, else pick it up and place it again` };
    const d = e?.name ? dropTile(e.name, e.position ?? pos, typeof r.direction === 'string' ? r.direction : direction) : undefined;
    const ore = NOT_ON_ORE.test(item) ? await h.nearby(1.2, { center: pos, resources: true, limit: 20 }).then((l) => (l as unknown as Near[]).find((x) => x.type === 'resource' && !/oil|geyser/.test(x.name))?.name, () => undefined) : undefined;
    if (ore) return { ...r, on_ore: `it stands on ${ore}, where a drill could mine: ore patches stay free for drills and what serves them. Pick it up and place it beside the patch, unless there is no other place` };
    const onBelt = d && await h.nearby(1.2, { center: d, resources: false, limit: 20 }).then((l) => (l as unknown as Near[]).some((x) => /belt|splitter/.test(x.type) && Math.abs(x.position.x - d.x) < 0.6 && Math.abs(x.position.y - d.y) < 0.6), () => false);
    return d ? { ...r, drops_at: d, note: onBelt ? `it drops onto the belt at ${d.x}, ${d.y}: that belt must carry what this drill mines and nothing else. When it is the belt of another ore, pick the drill up and place it so that it drops on the right belt` : `it drops its output on the tile at ${d.x}, ${d.y}: a chest or furnace goes there` } : r;
  }
  if (!/^not placed/.test(r.reason)) return r;
  let list: Near[] = [];
  let me: { x: number; y: number } | undefined;
  let tried = 0;
  const big = item === 'rocket-silo' ? 4.2 : 0; // half of a silo: what stands anywhere under it blocks, and a step aside goes past its edge
  try { list = (await h.nearby(2.5 + big, { center: pos, resources: false, limit: 40 })) as unknown as Near[]; me = (await h.self()).position; } catch { return r; }
  const near = (a: { x: number; y: number }, b: { x: number; y: number }, d: number) => Math.hypot(a.x - b.x, a.y - b.y) <= d;
  const covers = (e: Near, p: { x: number; y: number }, m: number) => !!e.box && p.x > e.box.left_top.x - m && p.x < e.box.right_bottom.x + m && p.y > e.box.left_top.y - m && p.y < e.box.right_bottom.y + m;
  const myself = (e: Near) => e.type === 'character' && !!me && near(e.position, me, 0.3);
  const here = (e: Near) => (big ? covers(e, pos, big) : e.type !== 'tree' ? covers(e, pos, 0.45) : covers(e, pos, 0.2));
  const blockers = list.filter((e) => here(e) && e.type !== 'item-entity' && e.type !== 'corpse' && e.type !== 'resource');
  const onGround = list.filter((e) => e.type === 'item-entity' && covers(e, pos, 0.5));
  if (blockers.some(myself)) {
    // step aside: a standable ring tile 2 to 3 tiles away, free of buildings, not another drill's drop tile, nearest to where I stand
    tried = 0;
    const drops = new Set(list.filter((e) => /mining-drill$/.test(e.name)).map((e) => dropTile(e.name, e.position, facingName(e.direction) ?? 'north')).filter(Boolean).map((p) => tileOf(p!)));
    const ring: { x: number; y: number }[] = [];
    for (const rad of big ? [5, 6] : [2, 3]) for (let k = 0; k < 8; k++) ring.push({ x: pos.x + rad * Math.cos((k * Math.PI) / 4), y: pos.y + rad * Math.sin((k * Math.PI) / 4) });
    const free = ring.filter((c) => Math.max(Math.abs(c.x - pos.x), Math.abs(c.y - pos.y)) > big + (big ? 0.5 : 0) && !drops.has(tileOf(c)) && !list.some((e) => e.type !== 'character' && e.type !== 'item-entity' && covers(e, c, 0.5)));
    free.sort((a, b) => Math.hypot(a.x - me!.x, a.y - me!.y) - Math.hypot(b.x - me!.x, b.y - me!.y));
    let moved = false;
    for (const c of free.slice(0, 3)) { // a tile the walk cannot reach (water, a cliff, closed in) fails the walk: the next candidate
      tried++;
      const w = await h.walkTo(c, 0.5, 15000);
      if (w.ok) { moved = true; break; }
    }
    if (moved) {
      r = await go();
      if (r.ok) return { ...r, stepped_aside: true };
    }
  }
  const named = list.filter((e) => here(e) && !myself(e) && !/^(item-entity|resource|corpse|character-corpse)$/.test(e.type)) // what is left of a destroyed building does not block
    .map((e) => (e.type === 'character' ? `another player's character at ${pos1(e.position)} is standing on that tile: ask them on the board to step off, or build one tile over` : `${e.name} at ${pos1(e.position)}`));
  if (blockers.some(myself) && !named.length) named.push(tried ? `your own character (it could not step aside: walking to ${tried} free tile${tried > 1 ? 's' : ''} next to it failed)` : 'your own character (no free tile next to it to step to)');
  const lying = onGround.length ? `; items on the ground there (${onGround.length}) do not block a build` : '';
  const rubble = list.some((e) => e.type === 'corpse' && here(e)) ? '; the rubble there does not block a build and needs no clearing' : '';
  if (!named.length) return r.reason.includes('in the way') ? r : { ...r, reason: r.reason + rubble + ' (nothing stands on the spot: water, or out of reach. build_plan with dry_run true says what is wrong there and names a nearby shift that fits)' + lying };
  return { ...r, reason: `not placed: blocked by ${named.join(', ')}${lying}`, blocked_by: named };
}

/** Belts, underground belts and splitters: a click or R meant for one can change a standing one. */
const BELTLIKE = /(belt|splitter)$/;
/** The tiles a click at pos is meant to change: a splitter takes two, side by side across the way it runs (without a way, told by its centre). */
const ownTiles = (name: string, p: { x: number; y: number }, dir?: BeltChange['dir']) => {
  if (!name.endsWith('splitter')) return [{ x: p.x, y: p.y, name }];
  const wide = dir ? dir === 'north' || dir === 'south' : Number.isInteger(p.x);
  return [-0.5, 0.5].map((d) => ({ x: p.x + (wide ? d : 0), y: p.y + (wide ? 0 : d), name, split: `${p.x},${p.y}` }));
};

/** The result with the line about a chest robots do not see, when one of these is. */
async function withBlindChest(h: Hands, r: ToolResult, chests: Planned[]): Promise<ToolResult> {
  const line = chests.length ? await blindChestLine(h, chests) : undefined;
  return line ? { ...r, blind_chest: line } as ToolResult : r;
}

/** A placed inserter told by the way it carries; the game's own direction is left out. */
function carried(r: ToolResult, carries: string): ToolResult {
  if (!r.ok) return r;
  const { direction: _raw, entity, ...rest } = r as ToolResult & { direction?: unknown; entity?: Record<string, unknown> };
  if (!entity) return { ...rest, carries } as ToolResult;
  const { direction: _n, ...what } = entity;
  return { ...rest, entity: what, carries } as ToolResult;
}

export const place: Tool = changing({
  name: 'place',
  description:
    'Build an item from your inventory at a world position: walks into reach, picks the item, closes windows and clicks the spot. ' +
    'Things that face a way take "direction": a belt carries items that way, a mining drill drops on that side, a boiler puts its steam out that side, a pipe-to-ground opens on that side and runs underground the other way (the result says so and what it pairs with). Give "" for things that do not turn. An inserter takes "carries" instead, the way the item travels (it picks up behind and drops in front). The result says which way it ended up facing. ' +
    'A floor item (landfill, artificial soil, overgrowth soil, foundation, concrete) is laid on the one tile at x, y (direction ""): the result\'s "tile" says what is there now, what was before and how many items it took, or why the tile there does not take it. ' +
    'Returns the new entity once it is visible there; a mining drill also says where it drops ("drops_at": the tile a chest or furnace goes on). If your own character stands on the spot it steps aside and builds. ' +
    'Fails with "item cannot be placed", "not in inventory" or "not placed: blocked by NAME at X, Y" (another player\'s character, a building, a tree); items lying on the ground do not block. ' +
    'A machine that needs electricity (assembling machine, inserter, drill, lab) is hovered afterwards: with no power the first field "power" says why and what to do (the nearest pole and a spot for a new one).',
  input_schema: schema({ item: { type: 'string', description: 'Item name, for example "burner-mining-drill".' }, x, y, direction: { ...direction, description: 'north, east, south or west; "" for a thing that does not turn and for an inserter.', enum: ['', ...DIRS] }, carries: { ...direction, description: 'Inserters only, required for them: the way the item travels.' } }, ['item', 'x', 'y', 'direction']),
  run: async (h, i) => {
    const off = /furnace$/.test(String(i.item)) ? await offTheDrawing(h, [{ x: i.x as number, y: i.y as number }]) : undefined;
    if (off) return { ok: false, reason: off };
    const pos = { x: i.x as number, y: i.y as number };
    i = { ...i, direction: i.direction || undefined };
    const raw = rawDirection(String(i.item), i);
    if ('reason' in raw) return { ok: false, reason: raw.reason };
    const down = await downgradeRefusal(h, String(i.item), pos);
    if (down) return { ok: false, reason: down };
    const put = () => placeMakingRoom(h, i.item as string, pos, raw.direction);
    // a gun turret is loaded at once, and not put down without magazines for it
    const act = async () => stillQueued(h, i.item as string, i.item === TURRET ? await placeLoaded(h, pos, put) as ToolResult : await put());
    if (BLIND_CHEST.test(String(i.item))) {
      const r = await act(), e = (r as { entity?: { position?: { x: number; y: number } } }).entity;
      const line = r.ok ? await blindChestLine(h, [{ name: String(i.item), ...(e?.position ?? pos) }]) : undefined;
      return line ? { ...r, blind_chest: line } : r;
    }
    if (isInserter(i.item)) {
      const r = await act();
      const at = { name: String(i.item), x: Math.floor(pos.x) + 0.5, y: Math.floor(pos.y) + 0.5, ...(raw.direction ? { direction: raw.direction } : {}) };
      return withBlindChest(h, carried(r, i.carries as string), r.ok ? await filledChests(h, [at]) : []);
    }
    if (!BELTLIKE.test(String(i.item))) return withOpening(h, await act(), String(i.item), pos, (i.direction ?? 'north') as (typeof DIRS)[number]);
    const dir = i.direction as BeltChange['dir'] | undefined;
    const users = dir ? await tellUsers(h, ownTiles(String(i.item), pos, dir).map((q) => ({ ...q, dir }))) : {};
    if (users.reason) return { ok: false, reason: users.reason };
    return told(await guardBelts(buildHands(h) as unknown as MendHands, ownTiles(String(i.item), pos, dir), act), users);
  },
}, ['inventory', 'around', 'at']); // map and richness left: charted ore patches and ore amounts do not change by building

export const rotate: Tool = changing({
  name: 'rotate',
  description:
    'Turn a building so that it faces a direction (hovers it and presses R until it does). Walks within reach first when farther (up to 250 tiles). ' +
    'Use it to fix a belt, inserter or drill that was placed facing the wrong way. For an inserter the direction is the way the item is carried, as in place_inserter; for a pipe-to-ground it is the side it opens to. Fails with "cannot be rotated", "out of reach" or "did not turn (blocked by a neighbour?)". Before a belt that machines live on is turned, or faced into a line with other items, it says so; the same call again acts.',
  input_schema: schema({ name: { type: 'string', description: 'Entity name, for example "transport-belt".' }, x, y, direction }),
  run: async (h, i) => {
    const d = i.direction as (typeof DIRS)[number];
    const pos = { x: i.x as number, y: i.y as number };
    // an inserter is asked for the way it carries; the game turns it by the side it picks up from
    const inserter = /inserter$/.test(i.name as string);
    const raw = inserter ? opposite(d) : d;
    if (inserter) {
      const [there] = await h.nearby(0.5, { center: pos, names: [i.name as string], limit: 1 }).catch(() => []) as unknown as Near[]; // unread: rotateEntity reads again and says why
      if (there && dirOf(there.direction) === raw) return withEnds(h, { ok: true, carries: d, note: `already carries ${d}, nothing changed` }, i.name as string, pos);
    }
    const act = () => h.rotateEntity({ name: i.name as string, position: pos }, raw);
    const users = BELTLIKE.test(String(i.name)) ? await tellUsers(h, ownTiles(String(i.name), pos, d).map((q) => ({ ...q, dir: d }))) : {};
    if (users.reason) return { ok: false, reason: users.reason };
    const r = BELTLIKE.test(String(i.name)) ? told(await guardBelts(buildHands(h) as unknown as MendHands, ownTiles(String(i.name), pos, d), act), users) : await act();
    if (r.ok) await noteTurned(h, i.name as string, pos);
    if (!r.ok || !inserter) return withOpening(h, r, String(i.name), pos, d);
    return withEnds(h, { ok: true, carries: d }, i.name as string, pos);
  },
}, ['around', 'at']); // nothing enters or leaves the inventory by turning

/** The belt line at a place (drawn on the map, a player follows it with the eye); undefined without one or without a bridge. */
async function lineAt(h: Hands, p: { x: number; y: number } | undefined): Promise<BeltLine | undefined> {
  const via = (h.looks as unknown as { p?: { bridge?: Bridge; name?: string } }).p;
  return p && via?.bridge && via.name ? beltLine(via.bridge, via.name, p) : undefined;
}
/** What boilers live on is asked about once before it is picked up: the last drill or a piece of the belt that feeds them. */
const powerAsked = new Map<string, number>();
const ASK_AGAIN_MS = 5 * 60_000;
async function feedsPower(h: Hands, name: string, p: { x: number; y: number }): Promise<string | undefined> {
  if (!/mining-drill$|belt$|splitter$/.test(name)) return undefined;
  const key = `${name}@${p.x},${p.y}`;
  if (Date.now() - (powerAsked.get(key) ?? -Infinity) < ASK_AGAIN_MS) return undefined;
  const at = /mining-drill$/.test(name) ? (await h.nearby(1, { center: p, resources: false, limit: 10 }).then((l) => (l as unknown as Near[]).find((e) => e.name === name))) : undefined;
  const drop = at && dropTile(name, at.position, facingName(at.direction)!);
  const line = await lineAt(h, /mining-drill$/.test(name) ? drop : p);
  if (!line?.feeds.some((f) => f.name === 'boiler')) return undefined;
  powerAsked.set(key, Date.now());
  return `not taken away yet: it belongs to the belt that keeps the BOILERS burning (${lineText(line)}). Without it the electricity goes. Put the replacement in place first; to take it all the same, call again`;
}
/** Who lives on a belt is told before it is cut, turned or given other items: the same call again within this time acts. */
type Told = { reason?: string; unchecked?: true };
async function tellUsers(h: Hands, changes: (BeltChange & { name: string })[]): Promise<Told> {
  const via = (h.looks as unknown as { p?: { bridge?: Bridge; name?: string } } | undefined)?.p;
  if (!changes.length || !via?.bridge || !via.name) return {};
  // the change to the world alone: a model words its reason anew each time, and may take another tool
  const key = changes.map((c) => `${Math.floor(c.x)},${Math.floor(c.y)} ${c.name} ${c.dir}`).sort().join(';');
  const gate = askedAgain(via.bridge, key);
  if (gate.again) return {};
  let text: string | undefined;
  try { text = stakesText(await beltStakes(via.bridge, via.name, changes)); } catch { return { unchecked: true }; }
  if (!text) return {};
  gate.note();
  return { reason: `not done yet: ${text}. To do it all the same, make the same call again within 2 minutes` };
}
const UNTOLD = 'the belt could not be followed: who lives on it was not checked';
const told = (r: ToolResult, u: Told): ToolResult => (u.unchecked ? { ...r, note: [(r as { note?: string }).note, UNTOLD].filter(Boolean).join('; ') } : r);

const SUPPLIER = /inserter$|loader(-1x1)?$/;
/** Before an inserter or loader is picked up: whether machines live on what it alone brings. Asked and repeated like tellUsers. */
async function tellSupply(h: Hands, name: string, p: { x: number; y: number }): Promise<Told> {
  const via = (h.looks as unknown as { p?: { bridge?: Bridge; name?: string } } | undefined)?.p;
  if (!via?.bridge || !via.name) return {};
  const key = `supply ${Math.floor(p.x)},${Math.floor(p.y)} ${name}`;
  const gate = askedAgain(via.bridge, key);
  if (gate.again) return {};
  let text: string | undefined;
  try { const s = await supplyStakes(via.bridge, via.name, p, name); text = s && supplyText(name, s); } catch { return { unchecked: true }; }
  if (!text) return {};
  gate.note();
  return { reason: `not done yet: ${text}. To do it all the same, make the same call again within 2 minutes` };
}
/** An inserter or loader this agent placed itself in the last 10 minutes it may take up again without being asked what it supplies. */
const OWN_TICKS = 10 * 3600;
async function placedLately(h: Hands, name: string, p: { x: number; y: number }): Promise<boolean> {
  const memory = h.looks.memory, tile = (q: { x: number; y: number }) => `${Math.floor(q.x)},${Math.floor(q.y)}`;
  const keys = memory.keys('placed').filter((k) => k.startsWith(`${name}@`));
  if (!keys.length) return false;
  try {
    const clock = { tick: (await h.self()).tick, wall: Date.now() };
    return keys.some((k) => { const f = memory.recall<Placed>('placed', k, clock); return !!f && f.ageTicks <= OWN_TICKS && tile(f.value.position) === tile(p); });
  } catch { return false; }
}

/** Every tool that takes a building away goes through this: it asks once for the boilers' sake; a check that fails lets the removal go on and says so. */
async function guardingPower(h: Hands, name: string, p: { x: number; y: number }, act: () => Promise<ToolResult>): Promise<ToolResult> {
  let ask: string | undefined, unchecked = false;
  const asked = powerAsked.has(`${name}@${p.x},${p.y}`); // told about the boilers already: not asked a second time about the same belt
  try { ask = await feedsPower(h, name, p); } catch { unchecked = true; }
  if (ask) return { ok: false, reason: ask };
  const users = asked || !BELTLIKE.test(name) ? {} : await tellUsers(h, ownTiles(name, p).map((q) => ({ ...q, dir: null })));
  if (users.reason) return { ok: false, reason: users.reason };
  const r = told(await act(), users);
  return unchecked ? { ...r, note: 'the belt could not be checked: whether this fed the boilers is not known. Look at the boilers' } : r;
}

/** What pick_up_entity asks before it takes a thing away (boilers, machines that would stand), for robot_remove: the question, or undefined. */
export async function removalAsk(h: Hands, name: string, p: { x: number; y: number }): Promise<string | undefined> {
  const supply = !SUPPLIER.test(name) || await placedLately(h, name, p) ? {} : await tellSupply(h, name, p);
  if (supply.reason) return supply.reason;
  const r = await guardingPower(h, name, p, async () => ({ ok: true }));
  return r.ok ? undefined : String(r.reason);
}

/** A thing that could not be walked to but lies where robots work: the answer names robot_remove. */
function robotsReach(tool: Tool): Tool {
  return {
    ...tool,
    async run(h, i, ctx) {
      const r = await tool.run(h, i, ctx);
      if (r.ok || !/walk|too far|out of reach|off screen/.test(String(r.reason ?? ''))) return r;
      const via = (h.looks as unknown as { p?: { bridge?: Bridge; name?: string } }).p;
      if (!via?.bridge || !via.name) return r;
      try {
        const x = i.x as number, y = i.y as number, name = i.name as string;
        const reach = await readReach(via as { bridge: Bridge; name: string }, [{ name, x, y, item: name, box: { left_top: { x: x - 0.5, y: y - 0.5 }, right_bottom: { x: x + 0.5, y: y + 0.5 } } }]);
        return noRobots({ x, y }, reach) ? r : { ...r, reason: `${r.reason}; robots reach it: robot_remove` };
      } catch { return r; }
    },
  };
}

export const pickUpEntity: Tool = changing({
  name: 'pick_up_entity',
  description:
    'Pick up a building (hold the mining button on it): it goes back to your inventory with everything inside it. Use it to undo a misplaced belt, inserter or machine, or to help take a build down. ' +
    'Fails with "not found" or "cannot be picked up". Before a belt that feeds machines, or an inserter or loader that is the only supply of something they need, is taken away, it says who would stand; the same call again within 2 minutes acts.',
  input_schema: schema({ name: { type: 'string', description: 'Entity name, for example "transport-belt".' }, x, y }),
  async run(h, i) {
    const name = i.name as string, position = { x: i.x as number, y: i.y as number };
    const supply = !SUPPLIER.test(name) || await placedLately(h, name, position) ? {} : await tellSupply(h, name, position);
    if (supply.reason) return { ok: false, reason: supply.reason };
    return told(await guardingPower(h, name, position, () => h.pickUpEntity({ name, position })), supply);
  },
}, ['inventory', 'around', 'at']);

export const placeInserterTool: Tool = checkingPower(changing({
  name: 'place_inserter',
  description:
    'Build an inserter on a tile so that it carries items toward a direction: it picks up from the tile behind it and drops on the tile in front (long-handed-inserter: two tiles behind and in front). ' +
    'Looks at where its arm points and tells you the tile and the thing at each end ("pickup_from", "drop_into"), or picks it up again if it points wrong. ' +
    'A burner inserter needs fuel afterwards (put_in_slot or insert_into). Fails with "not in inventory" or "not placed (blocked ...)".',
  input_schema: schema({
    x, y, carries: { ...direction, description: 'The way items travel: north, east, south or west.' },
    item: { type: 'string', description: 'The inserter item in your bag.', enum: [...INSERTERS] },
  }),
  async run(h, i) {
    const r = await placeInserter(buildHands(h) as unknown as InserterHands, { at: { x: i.x as number, y: i.y as number }, carries: i.carries as (typeof DIRS)[number], item: i.item as string });
    if (!r.ok) return r;
    unfed(h.looks.memory, r.entity); // placed anew
    try { rememberPlaced(h.looks.memory, r.entity.name, r.entity.position, { tick: (await h.self()).tick, wall: Date.now() }); } catch { /* only a memory */ }
    return withBlindChest(h, { ok: true, name: r.entity.name, pickup_tile: r.pickupTile, drop_tile: r.dropTile, pickup_from: r.pickupFrom ?? null, drop_into: r.dropInto ?? null },
      filledChest(r.pickupFrom, r.dropInto, r.dropTile));
  },
}, ['inventory', 'around', 'at']));

/** place_inserter: afterwards the inserter is hovered once; with no power its first field "power" says why and what to do. A failing look leaves the result as it was. */
function checkingPower(tool: Tool): Tool {
  return {
    ...tool,
    description: `${tool.description} An inserter that stands where no pole reaches (it needs electricity) gets a first field "power": the nearest pole and a spot for a new one.`,
    async run(h, i, ctx) {
      const r = await tool.run(h, i, ctx);
      if (!r.ok) return r;
      try {
        const l = await h.looks.at({ name: r.name as string, position: { x: i.x as number, y: i.y as number } }, { refresh: true });
        if (l.ok) {
          const ends = endsText(l.value);
          return withPower(ends ? { ...r, ends } : r, await powerLine(h, l.value, true));
        }
      } catch { /* the inserter stands; the look is only a memory */ }
      return r;
    },
  };
}

export const layBeltTool: Tool = changing({
  name: 'lay_belt',
  description:
    'Lay a conveyor belt from one tile to another by dragging with the mouse held, as a player does: walks along, follows an L-shaped route (turns once) that is clear, ' +
    'and checks every tile faces the way the belt runs. Needs one transport-belt per tile in your inventory. The last belt keeps the way the belt was running; turn it with rotate (for example to feed a machine). ' +
    'Returns the tile count and seconds. Fails with "missing transport-belt: have N, need M" or "both routes are blocked at X,Y by NAME". Before a run that would turn a belt machines live on, or join other items into one, it says so; the same call again lays it.',
  input_schema: schema({
    from_x: { type: 'number', description: 'World x of the first belt tile.' }, from_y: { type: 'number', description: 'World y of the first belt tile.' },
    to_x: { type: 'number', description: 'World x of the last belt tile.' }, to_y: { type: 'number', description: 'World y of the last belt tile.' },
  }),
  async run(h, i) {
    let users: Told = {};
    const holds = async (route: { tile: { x: number; y: number }; direction: BeltChange['dir'] }[]) => {
      users = await tellUsers(h, route.map((t) => ({ x: t.tile.x + 0.5, y: t.tile.y + 0.5, dir: t.direction, name: 'transport-belt' })));
      return users.reason;
    };
    const r = await layBelt(buildHands(h), { x: i.from_x as number, y: i.from_y as number }, { x: i.to_x as number, y: i.to_y as number },
      { maxSeconds: 80, holds });
    if (!r.ok) return r;
    if (r.placed === r.tiles) { // all of it new: the agent's own
      try {
        const clock = { tick: (await h.self()).tick, wall: Date.now() };
        for (const t of r.path) rememberPlaced(h.looks.memory, 'transport-belt', { x: t.tile.x + 0.5, y: t.tile.y + 0.5 }, clock);
      } catch { /* only a memory */ }
    }
    return { ok: true, tiles: r.tiles, placed: r.placed, corrected: r.corrected, seconds: r.seconds, first: r.path[0].tile, last: r.path[r.path.length - 1].tile, last_direction: r.path[r.path.length - 1].direction, ...(r.side_feeds ? { side_feeds: r.side_feeds } : {}), ...(users.unchecked ? { note: UNTOLD } : {}) };
  },
}, ['inventory', 'around', 'at']); // walks and builds; ore and map facts are unchanged

/** clear_belt: what a player does with F held along a belt. */
export const clearBeltTool: Tool = changing({
  name: 'clear_belt',
  description:
    'Take everything that lies on a stretch of belt into your bag: picks the belts up, a few at a time, and lays them again. For a belt that is choked with the wrong item (coal on an ore belt whose furnaces have fuel enough). ' +
    'It lifts yellow, red and blue belts; undergrounds, splitters and turbo belts stay as they are and are listed under skipped. A stopped call says which tiles are open. ' +
    'Give the first and the last tile in the direction the belt runs, at most 150 tiles. First stop what puts the wrong item on it, else it comes back. Returns what lay on it before and after, and what you gained; the good items can go back with insert_into or a chest.',
  input_schema: schema({
    from_x: { type: 'number', description: 'World x of the first belt tile.' }, from_y: { type: 'number', description: 'World y of the first belt tile.' },
    to_x: { type: 'number', description: 'World x of the last belt tile, further along the way the belt runs.' }, to_y: { type: 'number', description: 'World y of the last belt tile.' },
  }),
  async run(h, i) {
    return clearBelt(powerHands(h) as unknown as ClearHands, // the full set: the guard has no narrower one for this routine
      { x: i.from_x as number, y: i.from_y as number }, { x: i.to_x as number, y: i.to_y as number }, { maxSeconds: 80 }) as Promise<ToolResult>;
  },
}, ['inventory', 'around', 'at']);

const underEnd = (u: string | undefined) => (u === 'input' ? { entrance: true } : u === 'output' ? { exit: true } : {});
const planEntries = (i: Record<string, unknown>): PlanEntry[] => (Array.isArray(i.entities) ? i.entities as PlanEntry[] : []);
const MAX_LISTED = 12; // failed entries spelled out in one answer
/** A problem with the shape of the list, or null: validateInput leaves nested objects to the tool. */
function planShape(i: Record<string, unknown>): string | null {
  if (!Array.isArray(i.entities)) return '"entities" must be a list';
  for (const [k, e] of i.entities.entries()) {
    if (typeof e !== 'object' || e === null || typeof e.name !== 'string' || typeof e.x !== 'number' || typeof e.y !== 'number') return `entry ${k + 1} needs a name, x and y`;
    if (e.recipe !== undefined && typeof e.recipe !== 'string') return `entry ${k + 1}: recipe must be a name`;
  }
  return null;
}

/** The build_plan tool; interrupted tells it when a chat line is waiting. */
export const buildPlanTool = (interrupted?: () => Promise<boolean>): Tool => changing({
  name: 'build_plan',
  description:
    `Build a list of up to ${MAX_ENTRIES} entities in one call (a row of furnaces with inserters, belts and poles): much faster than one place call each. ` +
    'You walk there and build from your bag: for a place in danger or far away inside a roboport\'s square use robot_build. ' +
    'Checks everything first (names, free ground, items in your bag, entries overlapping each other) and starts only when all of it can be built, unless partial is true. ' +
    `Then walks, clears up to ${MAX_CLEAR} trees and rocks, builds, sets recipes and checks each one. What already stands right is skipped and a wrong direction is turned, so call it again with the same list to finish a plan. ` +
    'It never replaces what stands in the way: that is reported. Positions are entity centres in tiles: an entity with an even side sits on a whole number on that axis and one with an odd side on .5 (others are moved and listed in moved), e.g. relative to the anchor: burner drill (10,0) south, inserter (10.5,2.5) north, furnace (11,4). ' +
    'An inserter is given with carries (the way the item travels), never direction. ' +
    `A gun-turret is loaded from your bag and your gun's ammo slots (10 of a kind stay there) right after it is put down (${PER_TURRET} magazines, at least ${LEAST}; loaded names each one), and only as many are built as the magazines load (turrets says so). Robots building a turret ghost load nothing. ` +
    'Returns inserters (from what to what each moves) and inserters_probably_wrong (turn those with rotate), belt_gaps (a tile missing between a standing belt and yours), placed (counts by name), already_there, turned, cleared, failed (each with its reason), missing (items you lack), warnings (poles too far apart to join) and move_by (a nearby shift of the whole plan that fits). A belt entry that would cut a belt machines live on, or join other items into one, is first only told; the same call again builds. ' +
    'A belt that would feed a standing belt by accident is refused unless join is true; fed_by names standing belts that run into the plan.',
  input_schema: schema({
    entities: loose({
      type: 'array', description: 'What to build, for example {"name": "stone-furnace", "x": 10, "y": 4} or {"name": "transport-belt", "x": 12.5, "y": 4.5, "direction": "south"}.',
      items: {
        type: 'object', additionalProperties: false, required: ['name', 'x', 'y'], properties: {
          name: { type: 'string', description: 'Entity name.' },
          x: { type: 'number', description: 'Tiles east of the anchor.' }, y: { type: 'number', description: 'Tiles south of the anchor.' },
          direction: { ...direction, description: 'As in place: the way a belt runs, the side a drill drops on. Default north. Not for inserters.' },
          carries: { ...direction, description: 'Inserters, required: the way the item travels.' },
          recipe: { type: 'string', description: 'Assembling machines: the recipe to set.' },
          underground: { type: 'string', description: 'Underground belts: input (items go in) or output; direction is the way items travel for both.', enum: ['input', 'output'] },
        },
      },
    }),
    anchor_x: { type: 'number', description: 'Added to every x. 0 when the list has world coordinates.' }, anchor_y: { type: 'number', description: 'Added to every y. 0 when the list has world coordinates.' },
    dry_run: { type: 'boolean', description: 'true: only check and report, build nothing.' },
    partial: { type: 'boolean', description: 'true: build what can be built and report the rest. false: build nothing unless all of it can be.' },
    join: { type: 'boolean', description: 'true: the plan may feed standing belts.' },
  }),
  routine: { name: BUILD_PLAN.name, version: BUILD_PLAN.version },
  effect: { cells: (i) => planEntries(i).map((e) => {
    const cx = Number(e.x) + Number(i.anchor_x), cy = Number(e.y) + Number(i.anchor_y), half = sizeOf(String(e.name)) / 2 + 0.5;
    return { x1: cx - half, y1: cy - half, x2: cx + half, y2: cy + half };
  }) },
  deadlineSeconds: (i) => planSeconds(planEntries(i)) + DEADLINE_MARGIN_SECONDS,
  watch: chatOrDeath(interrupted),
  async run(h, i, ctx) {
    const bad = planShape(i);
    if (bad) return { ok: false, reason: bad };
    const given = rawEntries(planEntries(i));
    if ('reason' in given) return { ok: false, reason: given.reason };
    const pe = given.entries as { name: string; x: number; y: number; direction?: string }[];
    const fed = pe.find((e) => (e.name === ELECTRIC || e.name === BIG) && (() => { const d = dropTile(e.name, e, e.direction); return !!d && pe.some((f) => /furnace$/.test(f.name) && Math.abs(f.x - d.x) <= 1 && Math.abs(f.y - d.y) <= 1); })());
    if (fed) return { ok: false, reason: `not built: the ${fed.name === BIG ? 'big mining' : 'electric'} drill at ${fed.x}, ${fed.y} would drop straight into a furnace, which then wants coal by hand for ever. The owner's rule: electric drills face an ore belt, the belt runs to one central smelting array where coal comes by belt too` };
    const off = await offTheDrawing(h, pe.filter((e) => /furnace$/.test(e.name)).map((e) => ({ x: e.x + (i.anchor_x as number), y: e.y + (i.anchor_y as number) })));
    if (off) return { ok: false, reason: off };
    const changes = (given.entries as (PlanEntry & { direction?: BeltChange['dir']; underground?: string })[]).filter((e) => BELTLIKE.test(e.name))
      .flatMap((e) => ownTiles(e.name, { x: e.x + (i.anchor_x as number), y: e.y + (i.anchor_y as number) }, e.direction ?? 'north').map((q) => ({ ...q, dir: e.direction ?? 'north' as const, ...underEnd(e.underground) })));
    const users = i.dry_run === true ? {} : await tellUsers(h, changes);
    if (users.reason) return { ok: false, reason: users.reason };
    const r = await buildPlan(planHands(h), { entities: given.entries, anchor: { x: i.anchor_x as number, y: i.anchor_y as number }, dryRun: i.dry_run === true, partial: i.partial === true, join: i.join === true, ...ctx });
    if (r.placed.length) {
      try { // like the place tool: the agent knows its own buildings before it has hovered them
        const clock = { tick: (await h.self()).tick, wall: Date.now() };
        for (const e of r.placed) rememberPlaced(h.looks.memory, e.name, e.position, clock);
      } catch { /* they stand; the note is only a memory */ }
    }
    const planned = given.entries.map((e) => ({ ...e, x: e.x + (i.anchor_x as number), y: e.y + (i.anchor_y as number) }));
    // an inserter may be what makes a standing chest one behind a machine
    const newInserters = planned.filter((e) => isInserter(e.name) && r.placed.some((p) => p.name === e.name && Math.floor(p.position.x) === Math.floor(e.x) && Math.floor(p.position.y) === Math.floor(e.y)))
      .map((e) => ({ ...e, x: Math.floor(e.x) + 0.5, y: Math.floor(e.y) + 0.5 }));
    const blind = i.dry_run === true ? undefined : await blindChestLine(h,
      [...r.placed.map((e) => ({ name: e.name, ...e.position })), ...await filledChests(h, newInserters)], planned);
    const openings: string[] = [];
    if (i.dry_run !== true) for (const e of [...r.placed, ...r.rotated].filter((e) => e.name === 'pipe-to-ground').slice(0, MAX_LISTED)) {
      const said = await openingAt(h, e.position);
      if (said) openings.push(`${e.position.x},${e.position.y} ${said}`);
    }
    const names = (l: Standing[]) => countBy(l, (e) => e.name).counts;
    const moves = i.dry_run === true || !(r.placed.length || r.already.length) ? {}
      : await inserterReport(h, given.entries.filter((e) => isInserter(e.name)).map((e) => ({ name: e.name, x: Math.floor(e.x + (i.anchor_x as number)) + 0.5, y: Math.floor(e.y + (i.anchor_y as number)) + 0.5 })), r.ok && !r.left && !r.failed.length, ctx?.signal);
    const { list, omitted } = first(r.failed, MAX_LISTED);
    const some = (o: Record<string, number>) => Object.keys(o).length > 0;
    return {
      ok: r.ok, ...(r.ok ? {} : { reason: r.reason }), ...(i.dry_run === true ? { dry_run: true } : {}), placed: names(r.placed), already_there: r.already.length,
      ...(blind ? { blind_chest: blind } : {}), ...moves, ...(r.belt_gaps ? { belt_gaps: r.belt_gaps } : {}), ...(openings.length ? { openings } : {}),
      ...(r.rotated.length ? { turned: names(r.rotated) } : {}), ...(r.loaded ? { loaded: r.loaded } : {}), ...(r.turrets ? { turrets: r.turrets } : {}), ...(some(r.clear) ? { [r.started ? 'cleared' : 'would_clear']: r.clear } : {}),
      ...(list.length ? { failed: list.map((f) => ({ name: f.name, at: pos1(f.position), reason: f.reason })) } : {}), ...(omitted ? { failed_not_listed: omitted } : {}),
      ...(some(r.missing) ? { missing: r.missing } : {}), ...(r.left ? { not_built: r.left } : {}), ...(r.shift ? { move_by: r.shift } : {}), ...(r.warnings ? { warnings: r.warnings } : {}), ...(r.side_feeds ? { side_feeds: r.side_feeds } : {}), ...(r.fed_by ? { fed_by: r.fed_by } : {}), ...(r.moved ? { moved: r.moved.map((m) => ({ name: m.name, asked: pos1(m.asked), at: pos1(m.at) })) } : {}),
      ...(r.ok && r.interrupted ? { interrupted: r.interrupted } : {}), ...(r.ok && r.next ? { next: r.next } : {}), seconds: r.seconds, ...(users.unchecked ? { note: UNTOLD } : {}),
    } as ToolResult;
  },
}, ['inventory', 'around', 'at']); // builds, turns and sets recipes; ore and map facts are unchanged

const offsetOf = (i: Record<string, unknown>) => ({ x: Number(i.offset_x) || 0, y: Number(i.offset_y) || 0 });

/** The build_layout tool: a ready-made plan of docs/layouts, group by group (rig/src/routines/build-layout.ts). */
export const buildLayoutTool = (interrupted?: () => Promise<boolean>, build: typeof buildLayout = buildLayout): Tool => changing({
  name: 'build_layout',
  description:
    'Build a large ready-made plan (a file of docs/layouts): use it instead of build_plan when an order names a layout. ' +
    'Groups in reach of a powered roboport\'s network are drawn as ghosts for the construction robots; the rest, and all undergrounds, splitters and boilers, you build by hand from your bag, starting with the power. ' +
    'It also sets the filters, chest limits, modules (from your bag) and requests the plan names, each group\'s before the next: do not set them by hand. ' +
    'What stands or is set already is skipped, so call it again with the same name until open is none and settings.open is 0 (settings.not_set names what could not be set and why); drawn groups are the robots\' work. ' +
    'Start with dry_run true: parts is what your bag must hold (ask with bag_request), network is what the robots\' chests lack. On a layout that stands in part, stands, not_standing and stands_at say what is there already: look at your ghosts before you fetch a missing part, robots may have set it. Read the note of the next group: some carry a condition. offset_x and offset_y build the whole plan that many tiles away: give the same ones in every call; a dry_run then lists in failed the places the game refuses. An unknown name lists the layouts.',
  input_schema: schema({
    name: { type: 'string', description: 'Layout name, for example liquefaction-nauvis.' },
    from: { type: 'string', description: 'Group number or name to start at. Empty: the first group not standing.' },
    groups: loose(zeroWhenMissing({ type: 'integer', description: `Groups taken at most in this call. 0: ${DEFAULT_GROUPS} built by hand and every group the robots can take.` })),
    dry_run: { type: 'boolean', description: 'true: only look and list, build nothing.' },
    offset_x: loose(zeroWhenMissing({ type: 'integer', description: 'Whole tiles to move the plan east (negative: west). 0: where the file has it.' })),
    offset_y: loose(zeroWhenMissing({ type: 'integer', description: 'Whole tiles to move the plan south (negative: north). 0: where the file has it.' })),
  }),
  routine: { name: BUILD_LAYOUT.name, version: BUILD_LAYOUT.version },
  deadlineSeconds: () => LAYOUT_SECONDS + DEADLINE_MARGIN_SECONDS,
  // the ground of each group of the named layout; an unknown name touches nothing
  effect: { cells: (i) => { const l = loadLayout(String(i.name ?? '')); return (l ? movedLayout(l, offsetOf(i)).groups : []).map((g) => {
    const xs = g.entities.map((e) => e.x), ys = g.entities.map((e) => e.y);
    return { x1: Math.min(...xs) - 2.5, y1: Math.min(...ys) - 2.5, x2: Math.max(...xs) + 2.5, y2: Math.max(...ys) + 2.5 };
  }); } },
  watch: chatOrDeath(interrupted),
  async run(h, i, ctx) {
    const { claimOn } = h as Partial<GuardedHands>; // a run without a board has none
    const r = await build(planHands(h) as LayoutHands, { name: String(i.name ?? ''), from: String(i.from ?? ''), groups: Number(i.groups) || 0, dryRun: i.dry_run === true, offset: offsetOf(i), drawing: (ghosts) => drawnForRobots(h.looks, ghosts), ...ctx,
      setFilter: (e, item) => filterItems(h, e, { items: [item], mode: 'whitelist' }), limit: (e, slots) => limitSlots(h, e, slots),
      // the ghost clicks are not gated: the ground of each entity is asked for here, as the guard does for robot_build
      ...(claimOn ? { claimed: (list: PlanEntry[]) => claimOn(list.map((e) => { const half = sizeOf(e.name) / 2 + 0.5; return { x1: e.x - half, y1: e.y - half, x2: e.x + half, y2: e.y + half }; })) } : {}) });
    const { failed, ...rest } = r;
    return { ...rest, ...failedOut(failed ?? []), ...(i.dry_run === true ? { dry_run: true } : {}) } as ToolResult;
  },
}, ['inventory', 'around', 'at']);

/** A failed entry as the model reads it. */
const failedOut = (list: { name: string; position: { x: number; y: number }; reason: string }[]) => {
  const f = first(list, MAX_LISTED);
  return { ...(f.list.length ? { failed: f.list.map((e) => ({ name: e.name, at: pos1(e.position), reason: e.reason })) } : {}), ...(f.omitted ? { failed_not_listed: f.omitted } : {}) };
};

/** The route_belt tool: a belt that finds its own way. */
export const routeBeltTool = (interrupted?: () => Promise<boolean>): Tool => changing({
  name: 'route_belt',
  description:
    `Lay a belt from one tile to another that finds its own way over charted land (up to ${MAX_RUN} tiles, long_belt for more): few turns, round water, cliffs, buildings, trees and ore patches (drills go there), and with undergrounds true under a belt, pipe or other gap of up to 4 tiles. ` +
    'Looks at the land on the map, chooses the path, checks your bag for all of it, then builds and reads every tile back. Use lay_belt for a short straight run on open ground. ' +
    'Both end tiles must be free, and it feeds no standing belt: with join true the last belt may face one and feed it from the side or from behind (the result says which, in joined). With dry_run true it only says the length, what it needs and what is missing. ' +
    'Call it again with the same ends to finish or repair a run. Returns tiles, turns, needs, placed, end (the last tile and the way it faces). Fails with "the last tile X,Y is taken", "no way for a belt" or "the bag is short of". A join that would put other items on a line machines live on is first only told; the same call again does it.',
  input_schema: schema({
    from_x: { type: 'number', description: 'World x of the first belt tile.' }, from_y: { type: 'number', description: 'World y of the first belt tile.' },
    to_x: { type: 'number', description: 'World x of the last belt tile.' }, to_y: { type: 'number', description: 'World y of the last belt tile.' },
    end_direction: { type: 'string', description: 'The way the last belt faces, for example into a machine; "any" keeps the way the run was going.', enum: ['any', ...DIRS] },
    undergrounds: { type: 'boolean', description: 'true: may use underground belts (2 for each crossing).' },
    dry_run: { type: 'boolean', description: 'true: only plan and count, build nothing.' },
    join: { type: 'boolean', description: 'true: the last belt may feed a standing belt it faces.' },
  }),
  routine: { name: ROUTE_BELT.name, version: ROUTE_BELT.version },
  // The path is not known before the look: the ends are judged here, every belt on the way again by the guarded hands.
  effect: { cells: (i) => [['from_x', 'from_y'], ['to_x', 'to_y']].map(([a, b]) => ({ x1: Number(i[a]) - 1, y1: Number(i[b]) - 1, x2: Number(i[a]) + 1, y2: Number(i[b]) + 1 })) },
  deadlineSeconds: () => ROUTE_MAX_SECONDS + DEADLINE_MARGIN_SECONDS,
  watch: chatOrDeath(interrupted),
  async run(h, i, ctx) {
    let users: Told = {};
    const holds = i.join === true ? async (list: PlanEntry[]) => {
      users = await tellUsers(h, list.flatMap((e) => ownTiles(e.name, e, e.direction ?? 'north').map((q) => ({ ...q, dir: e.direction ?? 'north' as const, ...underEnd(e.underground) }))));
      return users.reason;
    } : undefined;
    const r = await layRoute(routeHands(h), { holds,
      from: { x: i.from_x as number, y: i.from_y as number }, to: { x: i.to_x as number, y: i.to_y as number }, underground: i.undergrounds === true, dryRun: i.dry_run === true, join: i.join === true,
      ...(i.end_direction === 'any' ? {} : { endDirection: i.end_direction as (typeof DIRS)[number] }), ...ctx,
    });
    const { failed, already, end, endDirection, cleared, ...rest } = r;
    return { ...rest, ...(i.dry_run === true ? { dry_run: true } : {}), already_there: already, ...(end ? { end: { ...end, faces: endDirection } } : {}), ...(Object.keys(cleared).length ? { cleared } : {}), ...failedOut(failed), ...(users.unchecked ? { note: UNTOLD } : {}) } as ToolResult;
  },
}, ['inventory', 'around', 'at']);

/** The long_belt tool: a belt over a long way, laid in legs. */
export const longBeltTool = (interrupted?: () => Promise<boolean>): Tool => changing({
  name: 'long_belt',
  description:
    `Lay one belt over a long way (100 to ${LONG_MAX} tiles), for example coal from a far field to the base, so nobody carries it. Items travel from the first tile to the last. It finds the way over charted land: round lakes, cliffs, buildings, ore and the nests you or the team have seen (64 tiles off, less only when nothing else goes: keeps_off_nests says how far; one that comes in sight on the way is gone round then), under rivers and belts of up to 4 tiles with underground belts. No part or end may lie within ${SPAWNER_TILES} tiles of a nest, or within a worm\'s range plus ${WORM_MARGIN} (35 tiles from a small worm, 48 from a big one). ` +
    `1. Call it with dry_run true, from anywhere: it says tiles, needs, missing in your bag, crossings, nests near the way, minutes of building and next_tile. 2. Put belts and underground belts into the bag, all or a part, and go near next_tile (drive_to). 3. Call it with dry_run false: it walks along and lays for up to ${LONG_SECONDS / 60} minutes a call, as far as the bag reaches. 4. Call it again with the very same ends until finished is true. ` +
    'It looks at what stands each time, so any agent can go on, also after a death, and the same call on a finished belt checks every tile and mends gaps. It starts only with half your health, a gun and ' + LEAST_MAGAZINES + ' magazines (' + MEND_MAGAZINES + ' to mend one the team was told is broken). When enemies come near it stops, goes back along the belt until nothing follows, and says so; the next call says where they were seen. ' +
    'Both end tiles must be free of other things; a belt that already ends just before the first tile feeds it. With join true the last belt may feed the standing belt it faces. ' +
    'Two agents share a long way as two runs: the first ends on a middle tile with join true and end_direction towards the tile after it, the second begins on that tile. ' +
    'Returns finished, parts_standing, parts_left, reached (the belt runs without a gap from the first tile to here), missing and next (what to do). Fails with "is not on the map yet" and the place to go to, "the bag is empty of", "stopped: 3 enemies" or "no way for a belt".',
  input_schema: schema({
    from_x: { type: 'number', description: 'World x of the first belt tile, where the items get on.' }, from_y: { type: 'number', description: 'World y of the first belt tile.' },
    to_x: { type: 'number', description: 'World x of the last belt tile.' }, to_y: { type: 'number', description: 'World y of the last belt tile.' },
    end_direction: { type: 'string', description: 'The way the last belt faces; "any" keeps the way the run was going. The same in every call.', enum: ['any', ...DIRS] },
    dry_run: { type: 'boolean', description: 'true: only look, plan and count, build nothing.' },
    join: { type: 'boolean', description: 'true: the last belt may feed a standing belt it faces.' },
  }),
  routine: { name: LONG_BELT.name, version: LONG_BELT.version },
  effect: { cells: (i) => [['from_x', 'from_y'], ['to_x', 'to_y']].map(([a, b]) => ({ x1: Number(i[a]) - 1, y1: Number(i[b]) - 1, x2: Number(i[a]) + 1, y2: Number(i[b]) + 1 })) },
  deadlineSeconds: () => LONG_SECONDS + BACK_SECONDS + DEADLINE_MARGIN_SECONDS, // enemies may come in its last second
  watch: chatOrDeath(interrupted),
  async run(h, i, ctx) {
    let users: Told = {};
    const holds = i.join === true ? async (list: PlanEntry[]) => {
      users = await tellUsers(h, list.flatMap((e) => ownTiles(e.name, e, e.direction ?? 'north').map((q) => ({ ...q, dir: e.direction ?? 'north' as const, ...underEnd(e.underground) }))));
      return users.reason;
    } : undefined;
    const from = { x: Math.floor(i.from_x as number), y: Math.floor(i.from_y as number) }, to = { x: Math.floor(i.to_x as number), y: Math.floor(i.to_y as number) }, dry = i.dry_run === true, memory = h.looks.memory as Memory;
    const way = await takeWay(memory, from, to, dry);
    if (way.by && !dry) return { ok: false, reason: `${way.by} is laying this belt now: nothing was done. Do other work, or lay another stretch of it as a run of its own (dry_run says how)`, laid_by: way.by };
    let whole = false;
    const r = await layLongBelt(routeHands(h), { holds, from, to, dryRun: dry, join: i.join === true, laid: way.laid, crowds: way.crowds, laying: way.laying, met: way.met,
      ...(way.broken ? { magazines: MEND_MAGAZINES } : {}),
      defend: (target, maxSeconds) => fight(powerHands(h) as unknown as FightHands, { target, maxSeconds, leash: 40, ...(ctx?.signal ? { signal: ctx.signal } : {}) }),
      ...(i.end_direction === 'any' ? {} : { endDirection: i.end_direction as (typeof DIRS)[number] }), ...ctx,
    }).then((x) => { whole = x.ok && x.through; return x; }).finally(() => way.end(whole));
    if (!dry && r.line?.length) {
      try { // every tile of it is known to be ours; what the model reads of them is one line (known.ts)
        const clock = { tick: (await h.self()).tick, wall: Date.now() }, name = nameOf({ from, to });
        for (const e of r.line) if (!memory.recall<Placed>('placed', `${e.name}@${e.x},${e.y}`, clock)?.value.way) rememberPlaced(memory, e.name, { x: e.x, y: e.y }, clock, name);
      } catch { /* it stands; the note is only a memory */ }
    }
    const { through, tiles, stand, left, reached, needs, missing, crossings, nests, keep, minutes, next_tile, failed, line: _, placed, cleared, seconds, others, part: __, ...rest } = r;
    const some = (o?: Record<string, number>) => !!o && Object.keys(o).length > 0;
    return { ...rest, ...(i.dry_run === true ? { dry_run: true } : {}), finished: through, ...(tiles ? { tiles, parts_standing: stand, parts_left: left } : {}), ...(reached ? { reached } : {}),
      ...(some(needs) ? { needs } : {}), ...(some(missing) ? { missing } : {}), ...(left && minutes ? { minutes } : {}), ...(next_tile ? { next_tile } : {}),
      ...(crossings?.length ? { crossings: crossings.map((c) => `under ${c.over} from ${c.from.x},${c.from.y} to ${c.to.x},${c.to.y}`) } : {}),
      ...(nests?.length ? { nests: nests.map((n) => `${n.tiles} tiles off the way: nest at ${n.x},${n.y}`) } : {}), ...(keep !== undefined ? { keeps_off_nests: keep } : {}),
      ...(others?.length ? { other_lines: others.slice(0, 4).map((l) => `another line stands there, left alone: ${l.belts} belts from ${l.from.x},${l.from.y} to ${l.to.x},${l.to.y}`) } : {}), ...(way.by ? { laid_by: way.by } : {}),
      ...(some(placed) ? { placed } : {}), ...(some(cleared) ? { cleared } : {}), ...failedOut(failed), ...(users.unchecked ? { note: UNTOLD } : {}), seconds } as ToolResult;
  },
}, ['inventory', 'around', 'at']);

/** The last refused route_pipe call of each agent (by its looks), in memory only. */
const refusedPipe = new WeakMap<object, { call: string; reason: string; at: number }>();
/** The plan has run either way: a refusal that reads as the last one for the same ends, fluid and dry_run is only marked as that. */
function samePipeRefusal(agent: object, i: Record<string, unknown>, r: { ok: boolean; reason?: string; placed?: object }): string | undefined {
  const call = JSON.stringify([...['from_x', 'from_y', 'to_x', 'to_y'].map((n) => Math.floor(i[n] as number)), i.fluid || '', i.dry_run === true]);
  const last = refusedPipe.get(agent), now = Date.now();
  // any other route_pipe call in between ends "your last call": only the latest one is kept
  if (r.ok || !r.reason) { refusedPipe.delete(agent); return r.reason; }
  refusedPipe.set(agent, { call, reason: r.reason, at: now });
  // a call that placed something did change the land
  if (last?.call !== call || last.reason !== r.reason || Object.keys(r.placed ?? {}).length) return r.reason;
  return `nothing changed since your last call (${Math.round((now - last.at) / 1000)} s ago): the same answer. ${r.reason}`;
}

/** The route_pipe tool: a pipe that finds its own way. */
export const routePipeTool = (interrupted?: () => Promise<boolean>): Tool => changing({
  name: 'route_pipe',
  description:
    `Lay a pipe for water, oil or another fluid from one tile to another over charted land (up to ${PIPE_MAX_RUN} tiles). It goes mostly underground with pipe-to-ground pairs, passes under belts, buildings and other fluids\' pipes, goes round what it cannot pass, and lays no plain pipe beside anything with a fluid box except at the two ends; a plain pipe on an end tile is joined only when it is a lone stub (empty or of the same fluid, beside no other pipe or tank and at most one machine port for that fluid), or, with fluid named, part of a line of that fluid. ` +
    'The ends are the free tiles beside the fluid connections: look_at the pumpjack or machine, fluid_connections gives each pipe_tile with its way in or out and its fluid. ' +
    'With dry_run true it only says needs (pipe, pipe-to-ground), tunnels (the pairs it would place), missing in your bag and the iron plates. Call it again with the same ends to finish or repair a run. ' +
    'With fluid (a fluid name) the line is for that fluid: standing pipes, pipe-to-ground, tanks and machine ports holding or set to it, and dry pipes that feed a machine of it and nothing else, may be tapped, passed beside and ended on, and a line joined to such a port is extended; every other fluid stays foreign. ' +
    'Returns from_end and to_end: what each end joined and the fluid in the pipe; an empty joined means that end tile is beside no connection. Fails with "the last tile X,Y is taken" or "no way for a pipe", each naming what stands in the way (often with one next call: follow it, and never pick up pipes of a standing line to make room), or "the bag is short of".',
  input_schema: schema({
    from_x: { type: 'number', description: 'World x of the first pipe tile.' }, from_y: { type: 'number', description: 'World y of it.' },
    to_x: { type: 'number', description: 'World x of the last pipe tile.' }, to_y: { type: 'number', description: 'World y of it.' },
    fluid: zeroWhenMissing({ type: 'string', description: 'The fluid the line carries, as its name (water, holmium-solution), to tap or extend a standing line of it; empty text for none.' } as const),
    dry_run: { type: 'boolean', description: 'true: only plan and count, build nothing.' },
  }),
  routine: { name: ROUTE_PIPE.name, version: ROUTE_PIPE.version },
  // The path is not known before the look: the ends are judged here, every part on the way again by the guarded hands.
  effect: { cells: (i) => [['from_x', 'from_y'], ['to_x', 'to_y']].map(([a, b]) => ({ x1: Number(i[a]) - 1, y1: Number(i[b]) - 1, x2: Number(i[a]) + 1, y2: Number(i[b]) + 1 })) },
  deadlineSeconds: () => PIPE_MAX_SECONDS + DEADLINE_MARGIN_SECONDS,
  watch: chatOrDeath(interrupted),
  async run(h, i, ctx) {
    const r = await layPipe(routeHands(h), { from: { x: i.from_x as number, y: i.from_y as number }, to: { x: i.to_x as number, y: i.to_y as number }, dryRun: i.dry_run === true, ...(typeof i.fluid === 'string' && i.fluid ? { fluid: i.fluid } : {}), ...ctx });
    const { failed, already, cleared, ...rest } = r;
    const reason = samePipeRefusal(h.looks.memory, i, r as { ok: boolean; reason?: string; placed: object });
    return { ...rest, ...(reason ? { reason } : {}), ...(i.dry_run === true ? { dry_run: true } : {}), already_there: already, ...(Object.keys(cleared).length ? { cleared } : {}), ...failedOut(failed) } as ToolResult;
  },
}, ['inventory', 'around', 'at']);

/** The parts a mine was built of, as this agent's own. */
async function notePlaced(h: Hands, built: PlanEntry[]): Promise<void> {
  try {
    const clock = { tick: (await h.self()).tick, wall: Date.now() };
    for (const e of built) h.looks.memory.remember('placed', `${e.name}@${e.x},${e.y}`, { name: e.name, position: { x: e.x, y: e.y } }, clock);
  } catch { /* they stand; the note is only a memory */ }
}

/** build_mine with move_empty: the drills on mined-out ground there. */
async function moveEmpty(h: Hands, i: Record<string, unknown>, ctx?: ToolContext): Promise<ToolResult> {
  const r = await actWith(h, 'no ore is left under these drills: they go to rich ground of the same field', () => moveDrills(mineHands(h) as unknown as MoveHands, { ore: i.ore as string, at: { x: i.x as number, y: i.y as number }, dryRun: i.dry_run === true, ...ctx }));
  await notePlaced(h, r.built);
  const { built: _, failed, notes, picked_up, placed, cleared, needs, missing, ...rest } = r, some = (o?: object) => !!o && Object.keys(o).length > 0;
  return { ...rest, ...(i.dry_run === true ? { dry_run: true } : { picked_up, placed }), ...(some(needs) ? { needs } : {}), ...(some(missing) ? { missing } : {}), ...(some(cleared) ? { cleared } : {}), ...(notes.length ? { notes } : {}), ...failedOut(failed) } as ToolResult;
}

/** The build_mine tool: big or electric drills along belts on an ore patch. */
export const buildMineTool = (interrupted?: () => Promise<boolean>): Tool => changing({
  name: 'build_mine',
  description:
    `Build a mine of ${MINE_MIN} to ${MINE_MAX} electric mining drills, or of the big mining drills that replace them, on an ore patch: belts across it with drills on both sides, small poles that power them (medium ones when your bag has no small ones and cannot make them), and one output belt (both lanes) to route_belt on from. ` +
    'Give the ore, a point on the patch and the side the output leaves to. It hovers a few ore tiles to read their amounts, takes the richest rows first, leaves out rows that would run dry within 30 minutes and places that would also mine another ore, and clears trees and rocks in the way. ' +
    `Big mining drills first: made in a foundry on Vulcanus, one brings as much as five electric ones and uses up half the ore. drills always counts electric ones: ${bigFor(15)} big ones are built for 15. drill "auto" takes big ones when your bag holds enough for this mine, else electric ones, and big_drills_missing says how many to fetch. ` +
    'drills is the number of NEW drills: drills that stand on the patch already are not counted. Only the same call again, with the same arguments, counts its own drills and completes a half-built mine. ' +
    'Ask first with dry_run true: needs (all parts), missing (what your bag lacks: nothing is built then), output (the last belt tile and the way it runs), ore_per_minute, and ore_total with estimated_hours (estimated from the hovered tiles). drills_placed and drills_already_there say what happened. ' +
    'After building it walks past the drills and returns drills_by_status, wrong (each drill that does not work, where it drops, the nearest pole when it has no power) and output_lanes. ' +
    'It does not connect power: join its poles to the electric network, then route_belt the output, then turrets. ' +
    'With move_empty true it moves drills instead (electric or big): those near x, y that show no minable resources go to the nearest rich ground of the same field, joined to the belt they fed, with power. dry_run lists each new place with minutes_of_ore; with no place left on the field it names next_field and the nests on the way.',
  input_schema: schema({
    ore: { type: 'string', description: 'Ore name, for example "iron-ore".' },
    x: { type: 'number', description: 'World x of a point on the patch (its centroid).' }, y: { type: 'number', description: 'World y of it.' },
    output_side: { ...direction, description: 'The side the output belt leaves to.' },
    drills: bounded({ type: 'integer', description: 'Mine size in ELECTRIC drills, whichever kind is built: 15 builds 3 big ones. Not the number of big drills.' }, MINE_MIN, MINE_MAX),
    drill: { type: 'string', description: 'auto: big mining drills when the bag holds enough of them, else electric ones. An unfinished mine is completed with the kind it has.', enum: ['auto', BIG, ELECTRIC] },
    move_empty: { type: 'boolean', description: 'true: move the empty drills near x, y; output_side and drills do not count. false: build a new mine.' },
    dry_run: { type: 'boolean', description: 'true: only plan and count, build nothing.' },
  }),
  routine: { name: MINE.name, version: MINE.version },
  // The place is chosen after the look: the given point is judged here, every part again by the guarded hands.
  effect: { cells: (i) => [{ x1: Number(i.x) - 10, y1: Number(i.y) - 10, x2: Number(i.x) + 10, y2: Number(i.y) + 10 }] },
  deadlineSeconds: () => MINE_SECONDS + DEADLINE_MARGIN_SECONDS,
  watch: chatOrDeath(interrupted),
  async run(h, i, ctx) {
    const off = await offTheDrawing(h, 'elsewhere');
    if (off) return { ok: false, reason: off };
    if (i.move_empty === true) return moveEmpty(h, i, ctx);
    const r = await buildMine(mineHands(h), {
      ore: i.ore as string, at: { x: i.x as number, y: i.y as number }, side: i.output_side as (typeof DIRS)[number], drills: i.drills as number, dryRun: i.dry_run === true,
      ...(i.drill === BIG || i.drill === ELECTRIC ? { drill: i.drill } : {}), ...ctx,
    });
    await notePlaced(h, r.built);
    const some = (o: Record<string, number>) => Object.keys(o).length > 0;
    return {
      ok: r.ok, ...(r.ok ? {} : { reason: r.reason }), ...(i.dry_run === true ? { dry_run: true } : {}),
      ...(r.output ? { output: { tile: pos1(r.output.position), runs: r.output.direction }, drill: r.drill, drills: r.drills, belts: r.trunks, ore_per_minute: r.orePerMinute } : {}),
      ...(r.oreTotal === undefined ? {} : { ore_total: r.oreTotal, estimated_hours: r.hours }),
      ...(r.bigMissing ? { big_drills_missing: r.bigMissing } : {}),
      drills_placed: r.drill ? r.placed[r.drill] ?? 0 : 0, drills_already_there: r.drillsThere ?? 0, ...(some(r.cleared) ? { cleared: r.cleared } : {}),
      ...(some(r.needs) ? { needs: r.needs } : {}), ...(some(r.missing) ? { missing: r.missing } : {}), placed: r.placed, already_there: r.already, ...failedOut(r.failed),
      ...(r.check ? { drills_by_status: r.check.status, ...(r.check.wrong.length ? { wrong: r.check.wrong.slice(0, 8), wrong_total: r.check.wrong.length } : {}), ...(r.check.output ? { output_lanes: r.check.output } : {}) } : {}),
      ...(r.notes.length ? { notes: r.notes } : {}), ...(r.ok && r.interrupted ? { interrupted: r.interrupted } : {}), ...(r.ok && r.next ? { next: r.next } : {}), seconds: r.seconds,
    } as ToolResult;
  },
}, ['inventory', 'around', 'at']);

/** The build_smelter tool: a furnace column that feeds itself. */
export const buildSmelterTool = (interrupted?: () => Promise<boolean>): Tool => changing({
  name: 'build_smelter',
  description:
    `Build a column of ${MIN_FURNACES} to ${MAX_FURNACES} stone furnaces that feeds itself: afterwards nobody carries ore, coal or plates to or from it. ` +
    'Give the last tile of the belt that brings ore and of the belt that brings coal (or a mining drill, by its position), and the way each runs. The tool chooses open ground beside the end of the ore belt, leads both belts to one feed belt (ore on one lane, coal on the other), and builds inserters, furnaces, and chests for the plates. ' +
    'With auto it uses electric inserters when an electric pole is near, else burner inserters, which this column keeps fuelled by itself. One furnace makes 19 plates a minute. ' +
    'Afterwards it looks at the first and the last furnace and at the plates. Returns needs (all parts), missing (what your bag lacks: nothing is built then), chests (where the plates are), running (ore, coal, plates: seen moving or not) and broken (the link that does not work). ' +
    'Ask first with dry_run true: it says where the column goes and what it needs. If it stopped early, call it again with the same arguments and it goes on.',
  input_schema: schema({
    ore_x: { type: 'number', description: 'World x of the last tile of the ore belt, or of a drill on ore.' }, ore_y: { type: 'number', description: 'World y of it.' },
    ore_direction: { ...direction, description: 'The way the ore belt runs there, or the side the drill drops on.' },
    coal_x: { type: 'number', description: 'World x of the last tile of the coal belt, or of a drill on coal.' }, coal_y: { type: 'number', description: 'World y of it.' },
    coal_direction: { ...direction, description: 'The way the coal belt runs there, or the side the drill drops on.' },
    furnaces: bounded({ type: 'integer', description: 'How many furnaces.' }, MIN_FURNACES, MAX_FURNACES),
    inserters: { type: 'string', description: 'auto, electric or burner.', enum: ['auto', 'electric', 'burner'] },
    plates_to: { type: 'string', description: 'chest: plates end in chests at the column. point: the plate belt is led to the tile to_x, to_y and ends there.', enum: ['chest', 'point'] },
    to_x: { type: 'number', description: 'Only for point: world x of the last plate belt tile. Else 0.' }, to_y: { type: 'number', description: 'Only for point: world y of it. Else 0.' },
    dry_run: { type: 'boolean', description: 'true: only choose the place and count, build nothing.' },
  }),
  routine: { name: SMELTER.name, version: SMELTER.version },
  // The place is chosen after the look: the ends of the belts are judged here, every part again by the guarded hands.
  effect: { cells: (i) => [['ore_x', 'ore_y'], ['coal_x', 'coal_y'], ...(i.plates_to === 'point' ? [['to_x', 'to_y']] : [])].map(([a, b]) => ({ x1: Number(i[a]) - 1, y1: Number(i[b]) - 1, x2: Number(i[a]) + 1, y2: Number(i[b]) + 1 })) },
  deadlineSeconds: () => SMELTER_SECONDS + DEADLINE_MARGIN_SECONDS,
  watch: chatOrDeath(interrupted),
  async run(h, i, ctx) {
    const dir = (k: string) => i[k] as (typeof DIRS)[number];
    const off = await offTheDrawing(h, 'elsewhere');
    if (off) return { ok: false, reason: off };
    const r = await buildSmelter(smelterHands(h), {
      ore: { position: { x: i.ore_x as number, y: i.ore_y as number }, direction: dir('ore_direction') }, coal: { position: { x: i.coal_x as number, y: i.coal_y as number }, direction: dir('coal_direction') },
      furnaces: i.furnaces as number, inserter: i.inserters as 'auto' | 'electric' | 'burner', dryRun: i.dry_run === true,
      ...(i.plates_to === 'point' ? { to: { x: i.to_x as number, y: i.to_y as number } } : {}), ...ctx,
    });
    // Everything built is remembered; furnaces and burner inserters are marked as fed by the belt, so nobody hand-fuels them.
    const mem = h.looks.memory;
    try {
      const clock = { tick: (await h.self()).tick, wall: Date.now() };
      for (const e of r.built) {
        const position = { x: e.x, y: e.y };
        mem.remember('placed', `${e.name}@${e.x},${e.y}`, { name: e.name, position }, clock);
        if (FUEL_BURNERS.includes(e.name)) markFed(mem, { name: e.name, position }, clock);
      }
    } catch { /* they stand; the note is only a memory */ }
    const s = r.site, some = (o: Record<string, number>) => Object.keys(o).length > 0;
    return {
      ok: r.ok, ...(r.ok ? {} : { reason: r.reason }), ...(i.dry_run === true ? { dry_run: true } : {}),
      ...(s ? { feed_belt: { starts: pos1(s.head), runs: s.runs }, inserters: s.inserter, first_furnace: pos1(s.furnaces[0]), last_furnace: pos1(s.furnaces[s.furnaces.length - 1]), ...(s.chests.length ? { chests: s.chests.map(pos1) } : {}), ...(s.trees ? { trees: s.trees } : {}) } : {}),
      ...(some(r.bill) ? { needs: r.bill } : {}), ...(some(r.missing) ? { missing: r.missing } : {}), placed: r.placed, already_there: r.already, ...failedOut(r.failed),
      ...(r.flow ? { running: { ore: r.flow.ore, coal: r.flow.coal, plates: r.flow.plates }, ...(r.flow.broken ? { broken: r.flow.broken } : {}) } : {}),
      ...(r.note ? { note: r.note } : {}), ...(r.ok && r.interrupted ? { interrupted: r.interrupted } : {}), ...(r.ok && r.next && !r.flow ? { next: r.next } : {}), seconds: r.seconds,
    } as ToolResult;
  },
}, ['inventory', 'around', 'at']);

/** "x, y" as a position, null when it is neither that nor "nearest". */
function placeOf(s: string): { x: number; y: number } | undefined | null {
  if (s.trim() === 'nearest') return undefined;
  const m = /^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/.exec(s);
  return m ? { x: Number(m[1]), y: Number(m[2]) } : null;
}

/** An input of build_assemblers: "x, y, direction", "chest" or "none"; null when it is none of these. */
function sourceOf(s: string): Source | 'none' | null {
  const t = s.trim();
  if (t === 'chest' || t === 'none') return t;
  const m = /^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*,\s*(north|east|south|west)$/.exec(t);
  return m ? { position: { x: Number(m[1]), y: Number(m[2]) }, direction: m[3] as (typeof DIRS)[number] } : null;
}
const ROW_INPUTS = ['input_a', 'input_b', 'input_c'] as const;

/** How the row ran, as the model reads it: "running" speaks of the machines only, so whether a product was really seen is its own field. */
export function rowFlowOut(f: RowFlow, w: RowSummary['row']): Record<string, unknown> {
  const again = 'call build_assemblers again with the same arguments (it only looks)';
  const hint = f.broken ? `no product seen: mend what "broken" names, then ${again}`
    : w?.labs.length ? `no pack seen at the end of the belt: the labs may take them all. look_at a lab (labs_show); if it has no packs, look_at the last machine and the belt behind it`
    : w?.chests.length ? `no product seen in the chest at ${w.chests[0].x}, ${w.chests[0].y} yet: in a minute look_at that chest; if it is empty, look_at the machine above it (status, ingredients)`
    : `no product seen at output_end${w?.end ? ` (${w.end.position.x}, ${w.end.position.y})` : ''} yet: a slow recipe takes longer. In a minute ${again}; if still none, look_at the last machine and its output inserter`;
  return { running: f.running, output_seen: f.output, ...(f.broken ? { broken: f.broken } : {}), ...(f.labs ? { labs_show: f.labs } : {}), ...(f.output ? {} : { next: hint }) };
}

/** The build_assemblers tool: a row of machines on one recipe that feeds itself. */
export const buildAssemblersTool = (interrupted?: () => Promise<boolean>): Tool => changing({
  name: 'build_assemblers',
  description:
    `Build a row of 1 to ${MAX_MACHINES} assembling machines on one recipe in one call, fed by belts and emptied by a belt, chests or labs, with inserters, poles and recipes set: gears, circuits, inserters, belts, science. ` +
    'Give the start tile (the row grows from it, one input belt beside the machines, 7 tiles for every two machines) and for each ingredient the last tile of the belt that brings it and the way it runs, "x, y, direction"; the tool leads the belts to the start, a lane each. The same tile for input_a and input_b means one belt that has both. "chest" builds a chest at the start that you fill by hand: a beginning, 48 items a minute. ' +
    'Recipes with three ingredients get a second belt with long-handed inserters. Fluids are refused. ' +
    `Output belt: it runs back and ends beside the start (output_end), carry it on with route_belt. chest: a chest at every machine. labs: 1 to ${MAX_LABS} labs along the belt of a science row, at most two a machine; a belt with another science pack ended at second_pack feeds the same labs. ` +
    'Ask first with dry_run true: needs, missing, per_minute (what the machines and inserters really make) and what each input must bring a minute. If the ground is taken it names the nearest start that fits (fits_at). ' +
    'Afterwards it looks at the first and the last machine: running, or broken with the first broken link; output_seen false means no product has been seen yet, so do not report it as done. Call it again with the same arguments to go on or repair, with more machines to lengthen the row.',
  input_schema: schema({
    recipe: { type: 'string', description: 'Recipe name, for example iron-gear-wheel or automation-science-pack.' },
    machines: bounded({ type: 'integer', description: 'How many machines.' }, 1, MAX_MACHINES),
    machine: { type: 'string', description: 'Which machine.', enum: [...MACHINES] },
    start_x: { type: 'number', description: 'World x of the first tile of the input belt.' }, start_y: { type: 'number', description: 'World y of it.' },
    grows: { ...direction, description: 'The way the row grows from the start.' },
    side: { type: 'string', description: 'Where the machines stand, looking the way the row grows. The output (and labs) lies behind them.', enum: ['left', 'right'] },
    input_a: { type: 'string', description: 'The first ingredient: "x, y, direction" of the last belt tile, for example "10.5, -3.5, south", or "chest".' },
    input_b: { type: 'string', description: 'The second ingredient, the same way; "none" when the recipe has one.' },
    input_c: { type: 'string', description: 'The third ingredient, the same way; "none" when the recipe has fewer.' },
    output: { type: 'string', description: 'belt, chest or labs.', enum: ['belt', 'chest', 'labs'] },
    labs: bounded({ type: 'integer', description: 'Only for labs: how many. Else 0.' }, 0, MAX_LABS),
    power_from: { type: 'string', description: '"nearest", or "x, y" of a standing electric pole.' },
    dry_run: { type: 'boolean', description: 'true: only plan and count, build nothing.' },
  }),
  routine: { name: ASSEMBLERS.name, version: ASSEMBLERS.version },
  // Start and belt ends are judged here, every part again by the guarded hands.
  effect: { cells: (i) => [{ x: Number(i.start_x), y: Number(i.start_y) }, ...ROW_INPUTS.flatMap((k) => { const s = sourceOf(String(i[k])); return s && typeof s === 'object' ? [s.position] : []; })].map((p) => ({ x1: p.x - 1, y1: p.y - 1, x2: p.x + 1, y2: p.y + 1 })) },
  deadlineSeconds: () => ASSEMBLERS_SECONDS + DEADLINE_MARGIN_SECONDS,
  watch: chatOrDeath(interrupted),
  async run(h, i, ctx) {
    const read = ROW_INPUTS.map((k) => sourceOf(String(i[k]))), bad = read.indexOf(null);
    if (bad >= 0) return { ok: false, reason: `${ROW_INPUTS[bad]} must be "x, y, direction", "chest" or "none"` };
    const sources = read.filter((s): s is Source => s !== null && s !== 'none');
    if (read.some((s, k) => s !== 'none' && read.slice(0, k).includes('none'))) return { ok: false, reason: 'give the inputs in order: input_a first, "none" only after the last one' };
    const pole = placeOf(String(i.power_from));
    if (pole === null) return { ok: false, reason: 'power_from must be "nearest" or "x, y"' };
    const r = await buildAssemblers(smelterHands(h), {
      recipe: i.recipe as string, machines: i.machines as number, machine: i.machine as (typeof MACHINES)[number], start: { x: i.start_x as number, y: i.start_y as number }, grows: i.grows as (typeof DIRS)[number], side: i.side as 'left' | 'right',
      // The team board is wired by whoever guards the hands: without it nothing is claimed.
      ...((h as { claimGround?: ClaimGround }).claimGround ? { claim: (h as { claimGround?: ClaimGround }).claimGround } : {}),
      sources, output: i.output as 'belt' | 'chest' | 'labs', ...(i.output === 'labs' ? { labs: i.labs as number } : {}), ...(pole ? { pole } : {}), dryRun: i.dry_run === true, ...ctx,
    });
    try {
      const clock = { tick: (await h.self()).tick, wall: Date.now() };
      for (const e of r.built) rememberPlaced(h.looks.memory, e.name, { x: e.x, y: e.y }, clock);
    } catch { /* they stand; the note is only a memory */ }
    const w = r.row, some = (o: Record<string, number>) => Object.keys(o).length > 0, end = (e: { position: { x: number; y: number }; direction: string }) => ({ at: pos1(e.position), runs: e.direction });
    return {
      ok: r.ok, ...(r.ok ? {} : { reason: r.reason }), ...(i.dry_run === true ? { dry_run: true } : {}), ...(r.fits ? { fits_at: pos1(r.fits) } : {}),
      ...(w ? { start: pos1(w.start), first_machine: pos1(w.first), last_machine: pos1(w.last), ...(w.end ? { output_end: end(w.end) } : {}), ...(w.chests.length ? { chests: w.chests.map(pos1) } : {}), ...(w.labs.length ? { labs: w.labs.map(pos1) } : {}), ...(w.packs ? { second_pack: end(w.packs) } : {}), ...(w.trees ? { trees: w.trees } : {}) } : {}),
      ...(r.rates ? { per_minute: r.rates.perMinute, held_back_by: r.rates.limit } : {}), ...(r.inputs ? { inputs: r.inputs.map((x) => ({ item: x.item, needs_per_minute: x.perMinute, from: x.from })) } : {}),
      ...(some(r.bill) ? { needs: r.bill } : {}), ...(some(r.missing) ? { missing: r.missing } : {}), placed: r.placed, already_there: r.already, ...failedOut(r.failed),
      ...(r.flow ? rowFlowOut(r.flow, w) : {}),
      ...(r.note ? { note: r.note } : {}), ...(r.ok && r.interrupted ? { interrupted: r.interrupted } : {}), ...(r.ok && r.next && !r.flow ? { next: r.next } : {}), seconds: r.seconds,
    } as ToolResult;
  },
}, ['inventory', 'around', 'at']);

/** The build_coal_feed tool: a boiler that needs no hand again. */
export const buildCoalFeedTool = (interrupted?: () => Promise<boolean>): Tool => changing({
  name: 'build_coal_feed',
  description:
    'Feed a boiler with coal for good, so nobody carries coal to it again: burner drills on a coal patch that refuel themselves from the belt, a belt that finds its way to the boiler (as route_belt, undergrounds allowed), ' +
    `and a burner inserter at the boiler and at up to ${MAX_BOILERS - 1} more boilers in the same row. It gives the machines their first coal and then looks whether coal arrives; if not, "broken" names the first broken link. ` +
    'It needs no electricity. Call it with dry_run true first: "needs" is the bill (drills, burner inserters, belts, undergrounds, a little coal) and "missing" what your bag lacks. Without all parts it builds nothing. ' +
    'Call it again for the same boiler to finish or repair the feed. Fails with "not started: the bag is short of", "no boiler at", "no coal patch on the map", "no way for a belt" or "built, but no coal reached the boiler".',
  input_schema: schema({
    x: { type: 'number', description: 'World x of the boiler.' }, y: { type: 'number', description: 'World y of the boiler.' },
    patch: { type: 'string', description: 'A point on the coal patch as "x, y", or "nearest" for the nearest one you know.' },
    drills: bounded({ type: 'integer', description: `Burner drills (${MIN_DRILLS} or more; about 3 for one boiler at full load, 5 for two). 0: enough for the boilers, or as many as you carry.` }, 0, MAX_DRILLS),
    dry_run: { type: 'boolean', description: 'true: only plan and count, build nothing.' },
  }),
  routine: { name: COAL_FEED.name, version: COAL_FEED.version },
  // The rest of the line is not known before the look: the boiler is judged here, every piece again by the guarded hands.
  effect: { cells: (i) => [{ x1: Number(i.x) - 2.5, y1: Number(i.y) - 2.5, x2: Number(i.x) + 2.5, y2: Number(i.y) + 2.5 }] },
  deadlineSeconds: () => FEED_MAX_SECONDS + DEADLINE_MARGIN_SECONDS,
  watch: chatOrDeath(interrupted),
  async run(h, i, ctx) {
    const patch = placeOf(String(i.patch));
    if (patch === null) return { ok: false, reason: 'patch must be "nearest" or "x, y"' };
    if (i.drills === 1) return { ok: false, reason: `drills must be 0 or ${MIN_DRILLS} to ${MAX_DRILLS}` };
    const r = await buildCoalFeed(feedHands(h), { boiler: { x: i.x as number, y: i.y as number }, ...(patch ? { patch } : {}), ...(i.drills ? { drills: i.drills as number } : {}), dryRun: i.dry_run === true, ...ctx });
    const { failed, already, coalAt, beltTiles, cleared, boilers, ...rest } = r;
    return { ...rest, ...(i.dry_run === true ? { dry_run: true } : {}), ...(boilers ? { boilers: boilers.map(pos1) } : {}), ...(coalAt ? { drills_at: pos1(coalAt), belt_tiles: beltTiles } : {}), already_there: already, ...(Object.keys(cleared).length ? { cleared } : {}), ...failedOut(failed) } as ToolResult;
  },
}, ['inventory', 'around', 'at']);

export const setupPower: Tool = changing({
  name: 'setup_power',
  description:
    'Give a building (your lab, at x, y) electric power from steam, as a player would: it first continues a plant you know of (a pump, boiler or engine you placed or looked at, also before a restart: it walks there and reads what the screen shows) or one on your screen, and builds only what is missing; ' +
    'else it finds a shore you can walk to (when none is on screen it looks over the charted map, nearest the building first, and walks there). It builds only what is missing: an offshore pump, a boiler and one steam engine ' +
    '(about 900 kW, power for about 15 labs) joined end to end, small electric poles to the building; then it fuels the boiler and checks that the building shows power. ' +
    'Needs in the inventory: the missing pieces among offshore-pump, boiler, steam-engine, small-electric-pole (4 or more); coal for the boiler (10 asked) is put in as far as the bag holds it, and with none the result says powered false and where to put coal. Pipes, poles, boiler, engine and pump the bag lacks are hand-crafted first when the bag holds the parts (it says what it crafted). ' +
    'Returns what it placed now (name, position, facing), what already stood (standing) and the status of boiler, engine and building. When parts are missing it lists every item still to get in one line: get them, then call it again. ' +
    'A piece that stands but does not join (a boiler not at the pump) is named with where it is and where it would join: pick it up, then call again. A plant that already works is left alone and it says so. ' +
    'Other failures: "no water in view or charted near", "no layout fits", "no pole path". After a partial result or when time runs out it says what stands and what is missing: call it again, it continues.',
  input_schema: schema({
    name: { type: 'string', description: 'Entity to power, for example "lab".' }, x, y,
  }),
  routine: { name: POWER.name, version: POWER.version },
  deadlineSeconds: () => POWER_MAX_SECONDS + DEADLINE_MARGIN_SECONDS,
  async run(h, i, ctx) {
    const r = await powerRoutine(powerHands(h), {
      consumer: { name: i.name as string, position: { x: i.x as number, y: i.y as number } }, engines: 1, maxSeconds: POWER_MAX_SECONDS, ...ctx,
      // the nearest shore the agent can walk to, nearest the lab first; a spot with no way on foot is never offered
      lookShore: async (near, maxMs) => {
        const s = await h.looks.shoreNearest({ near, maxMs });
        if (!s.ok) return s;
        return { ok: true, spots: s.value.spots.filter((p) => p.walk !== null), advice: s.value.advice };
      },
      reach: (stand) => h.looks.reach(stand),
      // what the agent knows of a plant: its own placements and the looks it made of a pump, boiler or engine
      remembered: rememberedPlant(h.looks.memory),
    });
    // what it put down or continued is now known to it, as with place: the next call (also after a restart) finds the plant from here
    try {
      const tick = (await h.self()).tick;
      for (const p of r.placed) rememberPlaced(h.looks.memory, p.name, p.position, { tick, wall: Date.now() });
      for (const p of r.standing ?? []) h.looks.memory.remember('placed', `${p.name}@${p.position.x},${p.position.y}`, { name: p.name, position: p.position }, { tick, wall: Date.now() });
    } catch { /* the routine is done; the note is only a memory */ }
    const flat = (l: typeof r.placed) => l.map((p) => ({ name: p.name, x: p.position.x, y: p.position.y, direction: p.direction }));
    return { ...r, placed: flat(r.placed), ...(r.standing ? { standing: flat(r.standing) } : {}) };
  },
}, ['inventory', 'around', 'at', 'shore']); // walks and builds; the lab's status is an "at" fact; a pump now stands on the shore

/** The upgrade tool: rig/src/routines/upgrade.ts, then the memory learns what stands now. interrupted ends it for a chat line. */
export const upgradeTool = (interrupted?: () => Promise<boolean>): Tool => changing({
  name: 'upgrade',
  description:
    'Swap standing machines, belts, furnaces or inserters for a better kind where they stand, as a player does by clicking the better one on the old: recipe, direction, contents and connections stay, the old ones come back to your bag. ' +
    'A faster transport-belt (name transport-belt or empty) takes the undergrounds and splitters of the line with it, each from your bag; slower_left names what slower pieces still stand in the line, and ok is false when undergrounds or splitters were short. ' +
    'Much faster than taking down and building again, and it gives more on the same ground (assembling-machine-2 over -1, steel-furnace over stone-furnace, fast belts, underground and splitter, fast-inserter). ' +
    `Name the places with at, or an area; walks along and checks each one. Up to ${MAX_UPGRADES} a call. Returns swapped, not (each with why) and missing (need and have in your bag; it swaps as many as you carry). Stopped by a chat line, or by an attack that is over: call it again for the rest.`,
  input_schema: schema({
    with: { type: 'string', description: 'The better item, from your bag, for example "assembling-machine-2".' },
    at: { type: 'array', items: { type: 'string' }, description: 'Positions of the old ones, each "x,y". Empty list when area is given.' },
    area: { type: 'string', description: 'Or a rectangle "x1,y1,x2,y2": every one in it that swaps. Empty string when at is given.' },
    name: { type: 'string', description: 'Only old ones of this name, for example "assembling-machine-1". Empty string: any that swaps.' },
    count: bounded({ type: 'integer', description: 'Swap at most this many; 0 for all.' }, 0, MAX_UPGRADES),
    dry_run: { type: 'boolean', description: 'true: only say what would be swapped and what the bag lacks.' },
  }),
  routine: { name: 'upgrade', version: 1 },
  effect: 'global', // every swap is judged by the guarded hands at its own spot
  deadlineSeconds: (i) => 20 + 6 * (Number(i.count) || (Array.isArray(i.at) && i.at.length) || MAX_UPGRADES) + DEADLINE_MARGIN_SECONDS,
  watch: chatOrDeath(interrupted),
  async run(h, i, ctx) {
    const nums = (s: string) => s.split(',').map((v) => (v.trim() ? Number(v) : NaN));
    const points = (i.at as string[]).map(nums);
    const area = String(i.area).trim() ? nums(String(i.area)) : undefined;
    if (points.some((p) => p.length !== 2 || !p.every(Number.isFinite))) return { ok: false, reason: 'at: write each position as "x,y"' };
    if (area && (area.length !== 4 || !area.every(Number.isFinite))) return { ok: false, reason: 'area: write it as "x1,y1,x2,y2"' };
    if (!area === !points.length) return { ok: false, reason: 'give either at or area' };
    const [x1, y1, x2, y2] = area ?? [];
    const r = await upgrade(planHands(h) as unknown as UpgradeHands, {
      item: String(i.with), name: String(i.name), count: i.count as number, dryRun: i.dry_run === true, ...ctx,
      ...(area ? { area: { x1: Math.min(x1, x2), y1: Math.min(y1, y2), x2: Math.max(x1, x2), y2: Math.max(y1, y2) } } : { points: points.map(([x, y]) => ({ x, y })) }),
    });
    try {
      const clock = { tick: (await h.self()).tick, wall: Date.now() };
      for (const s of r.swapped) {
        forgetEntity(h.looks.memory, s.from, s.position);
        rememberPlaced(h.looks.memory, s.name, s.position, clock);
        // the team's layout store reads "built": a thing destroyed later is rebuilt as the new one (details.ts)
        h.looks.memory.remember('built', `${s.position.x},${s.position.y}`, { name: s.name, position: s.position, direction: s.direction, ...(s.recipe ? { recipe: s.recipe } : {}), ...(s.end ? { underground: s.end } : {}) }, clock);
      }
    } catch { /* they stand; the note is only a memory */ }
    const count = new Map<string, number>();
    for (const s of r.swapped) count.set(`${s.from} to ${s.name}`, (count.get(`${s.from} to ${s.name}`) ?? 0) + 1);
    return {
      ok: r.ok, ...(r.reason ? { reason: r.reason } : {}), swapped: r.swapped.length, ...(count.size ? { what: Object.fromEntries(count) } : {}),
      ...(r.already ? { already_new: r.already } : {}), ...(r.not.length ? { not: r.not.slice(0, 10), not_count: r.not.length } : {}),
      ...(r.would ? { would_swap: r.would.length, places: r.would.slice(0, 20) } : {}), ...(r.missing ? { missing: r.missing } : {}),
      ...(r.also_missing ? { also_missing: r.also_missing } : {}), ...(r.slower ? { slower_left_count: r.slower.count, slower_left: r.slower.named } : {}),
    } as ToolResult;
  },
}, ['inventory', 'around', 'at']);

/** The fix_power tool: why a machine has no power, and the repair. */
export const fixPowerTool = (interrupted?: () => Promise<boolean>): Tool => changing({
  name: 'fix_power',
  description:
    'Find out why a machine has no power (no_power, not connected) and mend it, all in one call: use it instead of looking at poles one by one. It looks at the machine, opens the map, follows the pole line back to the steam engine and names the break. ' +
    'It mends a gap in the pole line and a machine no pole reaches (places small poles, made by hand first when your bag holds wood and copper) and an empty boiler (coal, solid-fuel or wood from your bag); then it looks at the machine again. ' +
    'Called on a boiler, steam-engine or offshore-pump it looks why no steam comes: it turns every boiler of the plant that surely stands the wrong way round (one a teammate claims, or near a ghost or a lost part of the plant, is only named), puts fuel from your bag in the empty one you ask about, but not where an inserter with power feeds it from a belt, and names the tile where a pipe is missing or that no pump is joined; also lists the other boilers that do not run. ' +
    'Returns cause, did (what it placed or put in) and the status now. Fails with what is missing (poles, coal), or says when it is not a repair: no engine (call setup_power), no water and why, or more machines than the engine feeds. Stopped or out of time: call it again, it goes on.',
  input_schema: schema({ name: { type: 'string', description: 'The machine without power, for example "electric-mining-drill", or a boiler, steam-engine or offshore-pump that does not run.' }, x, y }),
  routine: { name: FIX_POWER.name, version: FIX_POWER.version },
  // Where the poles go is not known before the look: the machine is judged here, every pole and the coal again by the guarded hands.
  effect: { cells: (i) => [{ x1: Number(i.x) - 1, y1: Number(i.y) - 1, x2: Number(i.x) + 1, y2: Number(i.y) + 1 }] },
  deadlineSeconds: () => FIX_POWER_SECONDS + DEADLINE_MARGIN_SECONDS,
  watch: chatOrDeath(interrupted),
  async run(h, i, ctx) {
    const team = nestTeam(h.looks.memory);
    const r = await fixPower(powerHands(h) as unknown as FixHands, {
      ...(team ? { lost: () => team.board.losses(team.agent, (b) => lostOfPlants(b.list), { read: true }) } : {}),
      machine: { name: i.name as string, position: { x: i.x as number, y: i.y as number } },
      map: (area) => h.looks.map(area, { refresh: true }), remembered: rememberedPlant(h.looks.memory), ...ctx,
    });
    if (r.placed.length) {
      try { // as with place: the agent knows its own poles
        const clock = { tick: (await h.self()).tick, wall: Date.now() };
        for (const p of r.placed) rememberPlaced(h.looks.memory, p.name, p.position, clock);
      } catch { /* they stand; the note is only a memory */ }
    }
    const { placed, ...rest } = r;
    return { ...rest, ...(placed.length ? { placed: placed.map((p) => ({ name: p.name, at: pos1(p.position) })) } : {}) } as ToolResult;
  },
}, ['inventory', 'around', 'at']);

const TICKS_PER_S = 60;
const secondsOld = (ticks: number) => Math.round(ticks / TICKS_PER_S);
const at1 = (p: { x: number; y: number }) => `${Math.round(p.x * 10) / 10}, ${Math.round(p.y * 10) / 10}`;
const LOCKED_AGAIN_MS = 5 * 60 * 1000;
/** The last locked craft per hands: the technology and when (wall ms), so the same refusal within 5 minutes is one short line. */
const lockedSeen = new WeakMap<object, Map<string, number>>();

/** What the agent knows of a technology from its own looks (research HUD, research screen), as the clause that follows "needs the technology". */
function techState(memory: Memory, now: Clock, tech: string): string {
  const cur = memory.recall<{ name: string; progress: number } | null>('research', 'me', now);
  const view = memory.recall<ResearchView>('technologies', 'me', now);
  const running = cur?.value?.name === tech ? { progress: cur.value.progress, age: cur.ageTicks }
    : view?.value.current?.name === tech ? { progress: view.value.current.progress, age: view.ageTicks } : undefined;
  if (running) return `research ${tech} is running: ${Math.round(running.progress * 100)} percent when last seen ${secondsOld(running.age)} s ago: wait for it or do something else; do not retry the craft before it finishes`;
  if (view?.value.queue.includes(tech)) return `research ${tech} is queued behind ${view.value.current?.name ?? 'another'}: wait for it or do something else; do not retry the craft before it finishes`;
  const open = view?.value.available.find((t) => t.name === tech);
  if (open) {
    const packs = Object.entries(open.packs).map(([n, c]) => `${c * open.units} ${n === 'automation-science-pack' ? 'red' : n.replace(/-science-pack$/, '').replace(/-/g, ' ')} packs`).join(' and ');
    return `start it: start_research ${tech}; it needs ${packs || 'science packs'} and a working lab`;
  }
  return `research ${tech}: state not known: open the research screen to see (look_technologies)`;
}

/** The refusal of a craft locked behind a technology, with that technology's state; a repeat within 5 minutes is one short line. */
async function lockedCraft(h: Hands, why: string, fix: string | undefined): Promise<string | undefined> {
  const tech = /^research (\S+) first$/.exec(fix ?? '')?.[1];
  if (!tech) return undefined;
  const seen = lockedSeen.get(h) ?? new Map<string, number>();
  lockedSeen.set(h, seen);
  const t = Date.now();
  const before = seen.get(tech);
  seen.set(tech, t);
  if (before !== undefined && t - before < LOCKED_AGAIN_MS) return `still locked: ${tech} not finished`;
  const now = { tick: (await h.self()).tick, wall: t };
  return `${why}; ${techState(h.looks.memory, now, tech)}`;
}

/** The last failed craft per hands (one per agent run): its signature (recipe, count, reason code, bag) and how many times in a row. */
const craftFailed = new WeakMap<object, { sig: string; n: number }>();

export const craft: Tool = changing({
  name: 'craft',
  description:
    'Hand-craft an item from your inventory (opens the character screen, searches the recipe and clicks it). Crafting continues in the background; ' +
    'use look_crafting and look_inventory to see when it is finished. A failure says why: how many of the count can be made now (craft that number), the technology a recipe needs, or what is short counting the intermediates the game crafts for you (an inserter needs a circuit, a gear and a plate: plates are counted), or why the queue did not take it (a wrong item the click queued is cancelled in the queue for you, or named when it could not be). What lies ready in the robots\' store or a known chest is named first, with the call that fetches it. ' +
    'The queue runs in order: the result says in ready_in_seconds when this craft is done, and a note says what stands in front or that a long craft holds up everything queued after it. What is queued is not lost: cancel_craft takes it out.',
  input_schema: schema({ recipe: { type: 'string', description: 'Recipe name, for example "iron-gear-wheel".' }, count: bounded({ type: 'integer', description: 'How many. Default 1.' }, 1, 100) }, ['recipe']),
  run: async (h, i) => {
    const r = await h.craft(i.recipe as string, i.count as number | undefined);
    if (r.ok) { craftFailed.delete(h); return r; }
    const { why, fix, bag, ...rest } = r as typeof r & { why?: string; fix?: string; bag?: string };
    if (r.reason === 'recipe not researched') {
      const locked = await lockedCraft(h, why ?? r.reason, fix);
      if (locked) return { ...rest, reason: locked };
    }
    const reason = why ?? r.reason;
    // The same failure of the same craft with an unchanged bag, twice: say so (the tool's own memory per agent run; the claim-refusal memory in hands-guard.ts judges places, not crafts).
    const sig = JSON.stringify([i.recipe, i.count ?? 1, r.reason, bag ?? '']);
    const last = craftFailed.get(h);
    const n = last?.sig === sig ? last.n + 1 : 1;
    craftFailed.set(h, { sig, n });
    const again = n >= 2 ? ` Do not repeat craft ${String(i.recipe)}: it failed the same way with the same inventory ${n} times.${fix ? ` What would change it: ${fix}.` : ''}` : '';
    return { ...rest, reason: reason + again, ...(n >= 2 ? { repeat: true } : {}) };
  },
}, ['inventory', 'crafting']); // around and at left: crafting by hand changes only inventory and queue

export const chat: Tool = {
  name: 'chat',
  description: 'Say something in the game chat, for the people on the server. Use it to answer a player or report progress, briefly. ' +
    'Teammates do not read it, except a line that begins with their name or answers them: board_request reaches those on your planet, board_message all of them. ' +
    'Name a place with a map tag (players click it to see the spot): give it in "places" and write {1} (then {2}) where it goes, for example text "need coal at {1}" with places [{"x": -14, "y": 60}]. ' +
    'Name an item or entity you hold or looked at as {item:iron-plate} or {entity:stone-furnace} to show its icon.',
  input_schema: schema({
    text: { type: 'string', description: 'The message, short. {1} is the first place.' },
    places: loose({ type: 'array', description: `Places the text mentions, a list of objects with x and y in world tiles, from what you looked at, for example ${PLACES_EXAMPLE}. An empty list when none.`, items: { type: 'object', properties: { x, y }, required: ['x', 'y'], additionalProperties: false } }),
  }),
  async run(h, i) {
    const read = readPlaces(i.places);
    if ('error' in read) return { ok: false, reason: read.error };
    const places = read.places;
    const text = String(i.text ?? '');
    let here: string | undefined;
    let known: Set<string> | undefined;
    // The player's own surface and what it holds are read only when the line needs them.
    if (/\{(item|entity):/.test(text)) {
      try { const s = await h.self(); here = s.surface; known = new Set(s.inventory.map((x: { name: string }) => x.name)); } catch { /* the line goes without icons */ }
    }
    return h.chat(richLine(text, { places, ...(here ? { here } : {}), ...(known ? { known } : {}) }));
  },
};

export const openMap: Tool = {
  name: 'open_map',
  description: 'Open the map view (the M key) and leave it open. Returns the render mode. The look tools open and close the map themselves; use this only to work on the map yourself, and close it before walking or building.',
  input_schema: NONE,
  run: (h) => h.openMap(),
};

export const closeMap: Tool = {
  name: 'close_map',
  description: 'Go back from the map view to the normal game view. Walking, mining and building need the normal view.',
  input_schema: NONE,
  run: (h) => h.closeMap(),
};

export const closeGui: Tool = {
  name: 'close_gui',
  description: 'Close whatever window is open (inventory, a machine). Fails with "gui still open" if it would not close.',
  input_schema: NONE,
  run: (h) => h.closeGui(),
};

// ---------- machines and containers ----------
// Transfers change the inventory and the entity's hover panel ('at', which shows contents). 'around' lists only positions and
// names, so it is left; 'research' is left: a lab fed with packs changes research over time and its short window covers that.

/** A silo's window: beside a finished rocket the counter is the next one's, and is called so. */
function siloRocket(o: Opened): Record<string, unknown> {
  const { parts, parts_needed, stage } = o.rocket!, cargo = itemCounts(o.inventories.cargo?.items);
  return stage === 'building_rocket' ? { state: rocketText(stage, cargo), parts, parts_needed, stage } : { state: launchText(stage, cargo), stage, next_rocket: nextParts(parts, parts_needed) };
}
function openedOut(o: Opened): Record<string, unknown> {
  const inventories: Record<string, unknown> = {};
  for (const [role, s] of Object.entries(o.inventories)) {
    const f = first(s.items, 30);
    inventories[role] = { size: s.size, items: f.list, ...(f.omitted ? { omitted: f.omitted } : {}) };
  }
  return { name: o.name, type: o.type, position: pos(o.position), status: o.status, ...fuelHint(o), recipe: o.recipe, progress: o.progress, ...(o.limit === undefined ? {} : { limit_open_slots: o.limit }), ...(o.filter ? { filter: openedFilterText(o.type, o.filter) } : {}), ...(o.rocket ? { rocket: siloRocket(o) } : {}), inventories };
}

export const openEntity: Tool = changing({
  name: 'open_entity',
  description:
    'Click a chest, furnace or machine to open its window; returns what the window shows (contents by role, recipe, status). ' +
    'Works from where you stand: one out of reach is opened on the map, read and closed again ("from_map"). It walks only where the map does not show the place now ("not_from_map" says why). Opening a window empties your hand.',
  input_schema: schema(target),
  deadlineSeconds: () => GROUND_DEADLINE_SECONDS,
  async run(h, i) {
    const e = { name: i.name as string, position: { x: i.x as number, y: i.y as number } };
    const r = await fromHere(powerHands(h) as unknown as GroundHands, h.looks, e, (hands) => hands.openEntity(e));
    if (!r.ok) return r;
    await rememberLab(h, r.opened);
    return { ok: true, opened: openedOut(r.opened), ...(r.from_map ? { from_map: true } : {}), ...('next' in r ? { next: r.next as string } : {}) };
  },
}, ['inventory']); // opening empties the hand into the inventory; contents shown are only read

export const readOpened: Tool = {
  name: 'read_opened',
  description: 'Read the machine or chest window that is open right now: contents by role (fuel, input, output, contents), recipe, status and progress. It shows only what the open window shows; fails with "no entity window open".',
  input_schema: NONE,
  async run(h) {
    const o = await h.opened();
    if (!o) return { ok: false, reason: 'no entity window open' };
    await rememberLab(h, o);
    return { ok: true, opened: openedOut(o) };
  },
};

export const cancelCraft: Tool = changing({
  name: 'cancel_craft',
  description:
    'Take crafts out of the crafting queue by clicking the entry, when something queued earlier holds up what you need now or was queued by mistake. ' +
    'A craft that needs the cancelled item as an ingredient goes with it. Gives the number cancelled, what is left of it, what is still queued and what came back to your bag (the ingredients).',
  input_schema: schema({ recipe: { type: 'string', description: 'The queued recipe, for example "copper-cable".' }, count: { type: 'integer', description: 'How many to cancel; 0 for all of them.' } }),
  run: async (h, i) => (await h.cancelCraft(i.recipe as string, (i.count as number) > 0 ? (i.count as number) : 'all')) as ToolResult,
}, ['inventory', 'crafting']);

/** A 'not in inventory' of place says when the item still stands in the crafting queue. */
async function stillQueued(h: Hands, item: string, r: ToolResult): Promise<ToolResult> {
  if (r.ok || r.reason !== 'not in inventory') return r;
  try {
    const q = await h.looks.crafting({ refresh: true });
    const note = q.ok ? queuedNote(q.value ?? [], item) : undefined;
    if (note) return { ...r, reason: `not in inventory yet: ${note}` };
  } catch { /* the plain reason stands */ }
  return r;
}

/**
 * "not in inventory" for an item: when the crafting queue on the HUD still holds it, say so (and how to wait), because the bag only
 * gets the item once the craft is done. The queue is the HUD sense look_crafting reads; when it cannot be read the plain reason stands.
 */
async function notInBagReason(h: Hands, item: string): Promise<string> {
  try {
    const q = await h.looks.crafting({ refresh: true });
    const n = q.ok ? (q.value ?? []).filter((c) => c.recipe === item).reduce((s, c) => s + c.count, 0) : 0;
    if (n > 0) return `${item} is still being crafted: ${n} in the queue: wait_until it is in your bag (until items, what ${item}, where inventory), then insert_into again`;
  } catch { /* the plain reason stands */ }
  return 'not in inventory';
}

/** A failed 'not in inventory' says when the item is still being crafted. */
async function withBagReason(h: Hands, item: string, r: ToolResult): Promise<ToolResult> {
  if (r.ok || r.reason !== 'not in inventory') return r;
  return { ...r, reason: await notInBagReason(h, item) };
}

const ROUND = 'a round number near it takes far fewer clicks (exact true for just that many)';
/** Whether a count may be met by an easy number near it: not when the model asks for just that many, and not where one too many or too few harms. */
const nearEnough = (i: Record<string, unknown>, into?: string): boolean => i.exact !== true && typeof i.item === 'string' && !exactByNature(i.item, Number(i.count), into);

/** What really moved against what was asked, in words, so the model knows what is left in the bag. about: a number near it was allowed. */
function movedNote(r: ToolResult, about = false): ToolResult {
  if (!r.ok || typeof r.moved !== 'number') return r;
  const asked = typeof r.requested === 'number' ? r.requested : null;
  const parts: string[] = [];
  const round = asked !== null && about && typeof r.why !== 'string' && r.moved >= aboutRange(asked, 0).lo ? `: ${ROUND}` : '';
  if (asked !== null && r.moved > asked) parts.push(`moved ${r.moved} of ${asked} asked${round || ': the whole stack went in'}`);
  else if (asked !== null && r.moved < asked) parts.push(`moved ${r.moved} of ${asked} asked${round}`);
  if (typeof r.why === 'string') parts.push(r.why);
  if (typeof r.note === 'string') parts.push(r.note);
  return parts.length ? { ...r, note: parts.join('; ') } : r;
}

/** The further machines or turrets of an insert_into call; a badly written one is undefined. */
const alsoSpots = (i: Record<string, unknown>): ({ x: number; y: number } | undefined)[] => (Array.isArray(i.also) ? i.also : []).map((s) => {
  const m = /^\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*(?:,\s*\d+\s*)?$/.exec(String(s)); // a count behind it is the count of the call
  const x = Number(m?.[1]), y = Number(m?.[2]);
  return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : undefined;
});

/** count 0 means the same as none; what stands around insert_into (safe-side.ts) reads a number as the level of a turret. */
const noZeroCount = (tool: Tool): Tool => ({ ...tool, run: (h, i, ctx) => { const { count, ...rest } = i; return tool.run(h, count === 0 ? rest : i, ctx); } });

export const insertInto: Tool = changing({
  name: 'insert_into',
  description:
    'Put items from your inventory into a chest, a machine or a standing locomotive (its fuel; either end of a train, one a call) with the fewest clicks (walks within reach first when it is farther, up to 250 tiles; no need to walk_to before) (fuel goes to fuel, ingredients to input). Ask once with the whole number, never in portions. No count (or 0): all that fits. ' +
    'A count is about that many: a stack or half a stack is one click, an odd number may come out up to 20 percent less or half a stack more, and moved and requested say how many; exact true gives just that many and is slow, only when it matters. Counts below 10, modules, robots and packs for a lab are never more than asked anyway (a lab takes at most 50 one by one). A machine whose module slots are full of other modules refuses and names the pick_from_slot calls (role modules, by slot) that empty them; one that already has the module answers moved 0. ' +
    'Several machines or chests of the same kind: the first by x and y, the others in also, one call; each gets count, or without a count an even share. Prefer it over put_in_slot unless a particular slot matters. ' +
    'It is also how a turret gets ammunition (item firearm-magazine, 10 per gun turret): give count 10, or a whole stack goes in. A better kind (piercing-rounds-magazine) changes out the old one; a turret with a better kind than you give is left alone, unless it holds fewer than 3 and you carry at most 4 of its kind and 5 or more of yours: then yours goes in. For a gun turret count is about what it holds afterwards: only what is missing goes in, a full one gets nothing. Several turrets: name the first by x and y and the others in also, one call: too few magazines are shared evenly, and with an enemy within 40 tiles each gets only 10 at first. ' +
    'Magazines you craft or take may sit in your weapon\'s ammo slots (look_inventory shows them as ammo_slot): insert_into moves them to the bag when it needs them; the gun in your hand is filled to 10 first and keeps them whatever the count, so it may hand out less; "kept" says what stayed.' + REACH_NOTE,
  input_schema: schema({ ...target, item: { type: 'string', description: 'Item name.' }, count: bounded({ type: 'integer', description: 'About how many, for each machine; 0 or omitted: all that fits (a gun turret: always give a count).' }, 0, 10000), exact: { type: 'boolean', description: 'false mostly; true: just that many, slower.' }, also: { type: 'array', items: { type: 'string' }, description: 'Further ones of the same kind to fill in the same call, each written x,y (gun turrets: with a count). An empty list for one.' } }, ['name', 'x', 'y', 'item', 'exact', 'also']), // exact is required, as the optional parameters of all tools are spent
  async run(h, i) {
    const also = alsoSpots(i);
    if (also.some((s) => !s)) return { ok: false, reason: 'also: write each turret as x,y (each machine too), for example "12,-3"' };
    const e = { name: i.name as string, position: { x: i.x as number, y: i.y as number } };
    const count = (i.count as number | undefined) || undefined, turret = /turret$/.test(e.name), about = count !== undefined && !turret && nearEnough(i, e.name);
    const magazines = e.name === 'gun-turret' && MAGAZINES.includes(i.item as string); // the hands fill these by half stacks unless told not to
    const exactly = count !== undefined && !about && (turret ? magazines && i.exact === true : i.exact === true || count >= 20 || waitsForAll(e.name));
    const opts = {
      ...(also.length ? { also: also.map((s) => s!) } : {}), ...(magazines && count !== undefined ? { level: true } : {}),
      ...(about ? { about } : exactly ? { about: false } : {}),
    };
    const r: ToolResult = await (Object.keys(opts).length ? h.insertInto(e, i.item as string, count, opts) : h.insertInto(e, i.item as string, count));
    if (e.name === 'tank') await lookOwnTank(h).catch(() => {}); // what it holds is known from afar
    return movedNote(await withBagReason(h, i.item as string, r), about || (magazines && !exactly && (count ?? 0) >= 10));
  },
}, ['inventory', 'at']);

export const takeFrom: Tool = changing({
  name: 'take_from',
  description:
    'Take the output or contents of a chest, machine or body of a dead player (character-corpse: count 0 and no item takes all of it at once) into your inventory with the fast clicks (walks within reach first when it is farther, up to 250 tiles; no need to walk_to before). Needs an empty hand. Returns what you gained. ' +
    'count says about how many you want, asked once for the whole number; 0 takes all of it. A stack or half a stack is one click; an odd number may come out up to 20 percent less or half a stack more, and the answer says so; exact true gives just that many and is slower, only when it matters (counts below 10, modules and robots are exact anyway). Prefer it to collect furnace or assembler output or empty a chest.' + REACH_NOTE,
  input_schema: schema({ ...target, item: { type: 'string', description: 'Item wanted; omit to take whatever is there (with a count: only when it holds one kind of item).' }, count: bounded({ type: 'integer', description: 'About how many to take; 0 for all.' }, 0, 100000), exact: { type: 'boolean', description: 'false mostly; true: just that many, slower.' } }, ['name', 'x', 'y', 'count', 'exact']),
  async run(h, i) {
    const e = { name: i.name as string, position: { x: i.x as number, y: i.y as number } };
    const n = i.count as number | undefined;
    const about = !!n && e.name !== 'gun-turret' && nearEnough(i);
    const r = n ? await h.takeFrom(e, i.item as string | undefined, { count: n, ...(about ? { about } : {}) }) : await h.takeFrom(e, i.item as string | undefined);
    if (e.name === 'tank') await lookOwnTank(h).catch(() => {});
    podTaken(h.looks.memory, e.name, r.taken);
    if (!r.ok) return r;
    if (e.name === BODY && i.item === undefined && !r.left) forgetEntity(h.looks.memory, e.name, e.position); // the game took the empty body away
    const got = Object.values((r.taken ?? {}) as Record<string, number>).reduce((s, c) => s + c, 0);
    const round = about && r.why === undefined && got >= aboutRange(n!, 0).lo;
    return n && (got < n || (round && got > n)) ? { ...r, note: [`took ${got} of ${n} asked${round ? `: ${ROUND}` : ''}`, r.why].filter(Boolean).join('; ') } : r;
  },
}, ['inventory', 'at']);

/** The turret window's ammo slot is not in the measured slot layouts (rig/src/layout.ts): ammunition goes in by the fast transfer. */
export const TURRET_SLOT_REFUSAL: ToolResult = { ok: false, reason: 'put_in_slot does not know the slots of a turret window: use insert_into for ammunition (item firearm-magazine, 10 per gun turret)' };

const slotProps = { ...target, role: { type: 'string', description: 'Inventory role in the window: "contents", "fuel", "input", "output" or "modules".' }, slot: bounded({ type: 'integer', description: 'Slot number in that role, counting from 1.' }, 1, 200) } as const;

export const pickFromSlot: Tool = changing({
  name: 'pick_from_slot',
  description:
    'Open a chest or machine (walks within reach first when it is farther) and click one slot to take its stack (or exactly n of it) into your hand. Only for a particular slot; for a number of items ' +
    'take_from is simpler and needs fewer clicks. The items stay in your hand until you put them somewhere.' + REACH_NOTE,
  input_schema: schema({ ...slotProps, n: bounded({ type: 'integer', description: 'Take exactly this many; omit for the whole stack.' }, 1, 10000) }, ['name', 'x', 'y', 'role', 'slot']),
  run: (h, i) => h.pickFromSlot({ name: i.name as string, position: { x: i.x as number, y: i.y as number } }, i.role as string, i.slot as number, i.n as number | undefined),
}, ['inventory', 'at']);

export const putInSlot: Tool = changing({
  name: 'put_in_slot',
  description:
    'Put items into one slot of a chest or machine (walks within reach first when it is farther, up to 250 tiles). With item: opens it and takes that item from your inventory first. Without: your hand must already hold a stack and its window be open. ' +
    'With n, puts exactly n, one click each. What is left stays in your hand. Only for a particular slot; for a number of items insert_into is simpler and needs fewer clicks. Not for ammunition: use insert_into for a turret.' + REACH_NOTE,
  input_schema: schema({ ...slotProps, item: { type: 'string', description: 'Item to take from your inventory; omit to use what is in your hand.' }, n: bounded({ type: 'integer', description: 'Put exactly this many; omit for the whole stack.' }, 1, 10000) }, ['name', 'x', 'y', 'role', 'slot']),
  run: (h, i) => /-turret$/.test(String(i.name)) ? Promise.resolve(TURRET_SLOT_REFUSAL) : h.putInSlot({ name: i.name as string, position: { x: i.x as number, y: i.y as number } }, i.role as string, i.slot as number, { item: i.item as string | undefined, n: i.n as number | undefined }),
}, ['inventory', 'at']);

// ---------- research, labs and recipes ----------
// Hands reached through the looks: the research screen (T), the recipe picker of an assembling machine, a lab fed with packs.

export const lookTechnologies: Tool = {
  name: 'look_technologies',
  description:
    'Open the research screen (the T key), read it and close it: what is being researched and its progress, the research queue, and the technologies ' +
    'you can start now with their cost (science packs per unit, number of units, seconds per unit). "by_action" lists technologies that are finished by ' +
    'doing something (crafting an item, building) instead of in labs. Leaves the map first. Returns the age of the answer.',
  input_schema: schema({ refresh }, []),
  async run(h, i) {
    return seen(await h.looks.technologies({ refresh: i.refresh as boolean | undefined }), (v) => {
      const f = first(v.available, 40);
      return { current: v.current, queue: v.queue, available: f.list, ...(f.omitted ? { available_omitted: f.omitted } : {}), by_action: v.by_action };
    });
  },
};

export const startResearch: Tool = changing({
  name: 'start_research',
  description:
    'Start researching technologies, or add them to the end of the research queue when one is already running: opens the research screen (T) once, and for each ' +
    'name in the order given searches it, clicks it and Start research, then closes the screen. Prerequisites that are not researched or queued are queued before the technology, so naming a far one (rocket-silo) queues the way to it. ' +
    'Queue several at once so that the labs never stand still. remove: ["name"] takes queued technologies out (the current one too, and what needs them; progress is kept); give names [] to only remove. first: true moves the named ones and what they need ahead of the rest of the queue (research progress is kept). Research only advances while a powered lab holds the packs it needs (see feed_lab). ' +
    'The queue holds 7: of a way that does not fit, the first steps are queued and the rest named. With first: true a full queue loses its last entries to make room; the answer lists them in "removed" (their progress is kept). Fails with "unknown technology", "already researched", "researched by an action, not by labs: ...", "prerequisites not researched: ..." (one finished by an action), "... needs X, which nobody makes" or "too little of it is at hand" (a science pack not seen made or used in the last hour, nor in a lab in the last 30 minutes, nor made earlier in this game, and fewer than 50 in the chests and labs the team has seen on any planet, nor enough stocked by the labs: nothing of that way is queued; an agent on the planet with the labs can try, or open a lab that holds it with open_entity and call again) or "technology was not queued"; the other names are still queued, and the answer says what the queue holds. ' +
    'A pack stocked by the labs counts too. Read "notes": they say when no lab gets a pack and which chest_request to make; such a technology is not put ahead of the running research. ' +
    'Technologies a human ordered stay ahead unless the order is yours. When labs stand still for want of a pack, a technology that has its packs is put first by itself and yours comes back later; "note" says which packs yours lacks.',
  input_schema: schema({ names: { type: 'array', items: { type: 'string' }, description: 'Technology names in the order to research them, for example ["automation", "lamp"].' }, first: { type: 'boolean', description: 'Put these before the other queued technologies. false to add at the end.' }, remove: zeroWhenMissing({ type: 'array', items: { type: 'string' }, description: 'Technology names to take out of the queue, before names are added. An empty list for none.' }) }),
  nearOnly: true, // a call for an attack far away does not end it: it takes seconds and the labs wait for it
  deadlineSeconds: () => 90,
  // after, keep: set by code only (research-order.ts), what a human ordered and this call must not push back, nor take out of a full queue
  run(h, i) {
    const names = i.names as string[], out = (i.remove as string[] | undefined)?.length ? { remove: i.remove as string[] } : undefined;
    if (i.first) return h.looks.startResearch(names, { first: true, ...(i.after ? { after: i.after as string[] } : {}), ...(i.keep ? { keep: i.keep as string[] } : {}), ...out });
    return out ? h.looks.startResearch(names, out) : h.looks.startResearch(names);
  },
}, ['research', 'technologies']); // the queue and the HUD progress; inventory, entities and the map do not change

export const setRecipe: Tool = changing({
  name: 'set_recipe',
  description:
    'Choose what an assembling machine makes: opens its window, opens the recipe picker, searches the recipe and clicks it, then closes the window. ' +
    'Works from where you stand: a machine out of reach is set on the map ("from_map"). It walks only when the place is not in sight now, or the map failed twice ("not_from_map" says why). A call that is stopped says what the machine is set to. ' +
    'Afterwards put the ingredients in with insert_into and collect the product with take_from. Changing a recipe beside the machine returns the old contents to your inventory. Fails with "unknown recipe", "recipe not researched", "... cannot make this recipe" or the walk\'s reason.',
  input_schema: schema({ ...target, recipe: { type: 'string', description: 'Recipe name, for example "iron-gear-wheel".' } }),
  deadlineSeconds: () => GROUND_DEADLINE_SECONDS,
  settleMs: GROUND_TOOL_SETTLE_MS,
  run: (h, i) => {
    const e = { name: i.name as string, position: { x: i.x as number, y: i.y as number } };
    return h.looks.setRecipe(e, i.recipe as string, (p, set) => fromHere(p, h.looks, e, set, RECIPE_SECONDS));
  },
}, ['inventory', 'at']); // the machine's hover panel shows its recipe; around lists names and positions only

export const feedLab: Tool = changing({
  name: 'feed_lab',
  description:
    'Put science packs from your inventory into a lab (Ctrl+click; walks within reach first when it is farther, up to 250 tiles; with count never more than count goes in, at most 50 per call) and read the lab: its status ' +
    '(for example "working", "no_power", "no_research_in_progress", "missing_science_packs") and the packs inside. Returns how many moved.' + REACH_NOTE,
  input_schema: schema({ ...target, pack: { type: 'string', description: 'Science pack item, for example "automation-science-pack".' }, count: bounded({ type: 'integer', description: 'Never more than this many (at most 50 per call); omit for all that fits.' }, 1, 10000) }, ['name', 'x', 'y', 'pack']),
  async run(h, i) {
    const r = await h.looks.feedLab({ name: i.name as string, position: { x: i.x as number, y: i.y as number } }, i.pack as string, i.count as number | undefined) as ToolResult;
    return movedNote(await withBagReason(h, i.pack as string, r));
  },
}, ['inventory', 'at']); // research is left on purpose: a lab fed with packs changes progress over time and its short window covers that

// ---------- waiting ----------

/**
 * Wait until: say what you are waiting for and for how long at most. Meanwhile the driver does safe work with your hands
 * (agent/src/filler.ts) and looks at the condition between its steps, so the wait ends the moment the condition holds.
 * Without a waiter (a tool set outside a charter run) it only looks and idles.
 */
const DELIVERY_WAIT_S = 8;
const CRAFT_WAIT_S = 10;
const CRAFT_WAIT_AGAIN_S = 25;
/** The most plain seconds of one wait: a longer one names what it waits for. */
export const SECONDS_WAIT_S = 60;
/** A window waited on (chest, hub, silo) is opened again only this often. */
export const EVENT_POLL_S = 15;

type Eye = { met: boolean; seen: string } | { reason: string };
/** The looks of a wait for a request or a rocket: each opens the window as a player does who wants to know, and reads only what it shows. */
export type EventLooks = {
  silo(h: Hands, at: Machine): Promise<Eye>;
  chest(h: Hands, at: Machine, item: string): Promise<Eye>;
  hub(h: Hands, platform: string, item: string): Promise<Eye>;
};
const requestSeen = (place: string, asks: { item: string; count: number; has: number }[], item: string): Eye => {
  const mine = asks.filter((a) => a.count > 0 && (!item || a.item === item));
  if (!mine.length) return { reason: `${place} has no request${item ? ` for ${item}` : ''}` };
  return { met: mine.every((a) => a.has >= a.count), seen: `${place} holds ${mine.map((a) => `${a.has} of ${a.count} ${a.item}`).join(', ')}` };
};
export const EVENT_LOOKS: EventLooks = {
  async silo(h, at) {
    const e = { name: at.name, position: at.position };
    const r = await fromHere(powerHands(h) as unknown as GroundHands, h.looks, e, async (hands) => {
      const o = await hands.openEntity(e);
      if (o.ok) await (hands as unknown as Hands).closeGui();
      return o;
    });
    h.looks.changed('inventory'); // opening empties the hand into the bag
    if (!r.ok) return { reason: r.reason };
    const rocket = r.opened.rocket;
    return rocket ? { met: rocket.stage === 'building_rocket', seen: `the silo's stage is ${rocket.stage}` } : { reason: `${at.name} is no rocket silo` };
  },
  async chest(h, at, item) {
    const r = await fromHere(powerHands(h) as unknown as RequestHands & GroundHands, h.looks, { name: at.name, position: at.position }, (hands) => chestRequest(hands, { name: at.name, at: at.position, item: '', count: 0 }));
    h.looks.changed('inventory');
    if (!r.ok) return { reason: r.reason ?? 'the chest window was not read' };
    return requestSeen(`the ${at.name} at ${at.position.x}, ${at.position.y}`, (r.requests ?? []).filter((q) => !q.off).map((q) => ({ item: q.item, count: q.count, has: r.holds?.[q.item] ?? 0 })), item);
  },
  async hub(h, platform, item) {
    const l = await CHECKS.look(powerHands(h) as unknown as Parameters<typeof CHECKS.look>[0], platform);
    if (!l.seen) return { reason: l.reason ?? 'the hub window was not read' };
    return requestSeen(`the hub of ${platform || 'your platform'}`, requestsOf(l.seen.ship).filter((q) => !q.off).map((q) => ({ item: q.item, count: q.count, has: q.in_hub })), item);
  },
};
/** wait_until 'request' and 'rocket': looks at the window every EVENT_POLL_S until it shows what is waited for. The hands do nothing else. */
async function waitForEvent(h: Hands, i: Record<string, unknown>, looks: EventLooks, pause: typeof rest, now: () => number, signal?: AbortSignal): Promise<ToolResult> {
  const what = String(i.what ?? '').trim(), where = String(i.where ?? '').trim(), at = parsePlace(where);
  if (i.until === 'rocket' && !at) return { ok: false, reason: '"where" must be the silo written name@x,y, for example rocket-silo@12.5,-3' };
  if (i.until === 'request' && where && !at) return { ok: false, reason: '"where" must be the chest written name@x,y, or empty for a platform hub named in "what"' };
  const start = now(), end = start + Number(i.max_seconds) * 1000, waited = () => Math.round((now() - start) / 1000);
  const ended = (met: boolean, seen: string): ToolResult => {
    const stopped = !met && signal?.aborted ? (signal.reason as StopReason) : undefined;
    return { ok: true, held: met, ...(stopped ? { interrupted: stopped } : {}), waited_seconds: waited(), result: `${met ? 'It holds' : stopped ? `Stopped: ${STOP_WORDS[stopped] ?? stopped}` : 'The time ran out'}: ${seen}.` };
  };
  for (;;) {
    const e = i.until === 'rocket' ? await looks.silo(h, at!) : at ? await looks.chest(h, at, what) : await looks.hub(h, what, '');
    if ('reason' in e) return { ok: false, reason: e.reason, waited_seconds: waited() };
    const left = end - now();
    if (e.met || left <= 0 || signal?.aborted) return ended(e.met, e.seen);
    await pause(Math.min(left, EVENT_POLL_S * 1000), signal);
    if (signal?.aborted) return ended(false, e.seen); // stopped while waiting: no further look
  }
}
export function waitUntilTool(waiter?: Waiter, interrupted?: () => Promise<boolean>, longest?: () => number | undefined, events: EventLooks = EVENT_LOOKS, pause: typeof rest = rest, now: () => number = Date.now): Tool {
  let craftWait: { item: string; at: number } | undefined; // the last wait for an own craft that was cut short
  return {
    name: 'wait_until',
    description:
      'Wait for something, up to max_seconds, instead of standing still: the game runs in real time (60 ticks a second) and while you wait the game code does safe work with your hands ' +
      '(fuel round when due, a watch round, taking plates out of full furnaces, hand-mining what your open goals lack when a patch is near, queueing crafts, walking toward your machines), ' +
      'looks at what you wait for between its steps (hovers the machine, opens the inventory) and ends the wait the moment it holds. Say what you wait for: ' +
      'until "items": at least count of item (what) in "inventory" or in a machine or chest (where, written name@x,y); ' +
      'until "status": the machine (where) shows the status (what), for example working or full_output; ' +
      'until "research": the technology (what) is researched; ' +
      'until "platform": your space platform (what, its name) stands over the planet (where, for example vulcanus): max_seconds is for its start, while it flies the wait goes on until it is there; one that is paused or has no plan is named, with who can start it; ' +
      'until "request": the chest (where, name@x,y; what: one item, or empty for all) holds what it requests, or the hub of the platform (what, its name; where empty) does; ' +
      'until "rocket": the rocket silo (where, name@x,y) is idle again, making parts for the next rocket; ' +
      'for request and rocket you only watch: the window is opened every 15 s and no other work is done. ' +
      `until "seconds": only time passing, the last resort, at most ${SECONDS_WAIT_S} s (what and where are empty, count 0). ` +
      'A wait on seconds or research ends at once, naming the job and its first step, while there is other work you can do: do that job. ' +
      'Crafting goes on while you walk and work, so do not stand waiting for it; rebuild_losses crafts what it needs itself. ' +
      'It stays still while a window is open or your hand holds an item, so close windows first. Returns two lines: how the wait ended, and what was done meanwhile. ' +
      'When the machine you wait on cannot reach the condition for a reason visible now (no power, not connected to a pole, no fuel, no recipe, full output) the wait ends at once with "blocked" saying why and what to do; a wait that runs out says the machine\'s status at the end.',
    input_schema: schema({
      until: { type: 'string', description: 'What kind of thing you wait for.', enum: ['items', 'status', 'research', 'platform', 'request', 'rocket', 'seconds'] },
      what: { type: 'string', description: 'The item (iron-plate), the status (working), the technology (automation) or the name of the platform to wait for; for request the item (chest) or the platform (hub). Empty for seconds and rocket.' },
      where: { type: 'string', description: 'For items: "inventory" or the machine or chest written name@x,y. For status: the machine, name@x,y. For platform: the planet. For request: the chest, name@x,y, or empty for a hub. For rocket: the silo, name@x,y. Otherwise empty.' },
      count: bounded({ type: 'integer', description: 'For items: how many are enough (over 10000 counts as 10000). Otherwise 0.' }, 0, Number.MAX_SAFE_INTEGER),
      max_seconds: bounded({ type: 'integer', description: 'The longest this wait may take (platform: until it has started).' }, 1, MAX_WAIT_SECONDS),
    }),
    effect: 'global', // it walks, mines and crafts as the filler does
    watch: chatOrDeath(interrupted),
    deadlineSeconds: (i) => (i.until === 'platform' ? PLATFORM_WAIT_SECONDS : (i.max_seconds as number | undefined) ?? MAX_WAIT_SECONDS) + 2 * DEADLINE_MARGIN_SECONDS, // a filler step in progress ends after the wait's own limit
    async run(h, input, ctx) {
      const most = input.until === 'platform' ? undefined : Math.min(longest?.() ?? Infinity, input.until === 'seconds' ? SECONDS_WAIT_S : Infinity);
      const i = most === undefined || most === Infinity ? input : { ...input, max_seconds: Math.min(most, input.max_seconds as number) };
      if (i.until === 'request' || i.until === 'rocket') return waitForEvent(h, i, events, pause, now, ctx?.signal ?? runningSignal());
      const p = parseCondition({ until: i.until as string, what: i.what as string, where: i.where as string, count: Math.min(i.count as number, 10_000) });
      if (!p.ok) return { ok: false, reason: p.reason };
      const w = waiter ?? makeWaiter({ memory: h.looks.memory, hands: fillerHandsOf(readOnlyHands(h), h), tick: async () => (await h.self()).tick }); // no focus: it only looks
      // An item for the own bag comes from a craft in the queue or from somebody's hand: with no craft running it is a wait for a delivery, and that stays short.
      // A craft or a research goes on while the player walks, builds and mines: the first wait for it is short and says so; asked again at once, it is somewhat longer.
      const forBag = i.until === 'items' && i.where === 'inventory';
      const queue = forBag ? (await h.self().catch(() => undefined))?.crafting : undefined;
      const forDelivery = !!queue && !queue.length;
      const due = queue && readyIn(queue, i.what as string);
      const byItself = !!queue?.length || i.until === 'research';
      const again = byItself && !!craftWait && craftWait.item === i.what && Date.now() - craftWait.at < 30_000;
      const forCraft = byItself && !(i.until === 'research' && w.watchesJobs) && !again && (i.max_seconds as number) > CRAFT_WAIT_S;
      const r = await w.wait(p.cond, forDelivery ? Math.min(DELIVERY_WAIT_S, i.max_seconds as number) : forCraft ? CRAFT_WAIT_S : again ? Math.min(CRAFT_WAIT_AGAIN_S, i.max_seconds as number) : i.max_seconds as number, ctx?.signal ?? runningSignal());
      // Due from now, not from before the wait; the hint of a cut wait already says what to do meanwhile.
      const crafting = due === undefined ? undefined : `${i.what} is in your crafting queue, done in about ${Math.max(1, Math.ceil(due - r.waited))} s${forCraft ? '' : '; crafting goes on while you walk and work, so do other work meanwhile'}`;
      craftWait = forCraft && !r.held ? { item: i.what as string, at: Date.now() } : undefined;
      let blocked = r.halted;
      if (r.blocked) {
        blocked = `the ${r.blocked.machine.name} at ${r.blocked.machine.position.x}, ${r.blocked.machine.position.y} ${r.blocked.why}`;
        if (r.blocked.electric) { // the same advice a look gives: nearest pole and a spot, or the boiler
          try {
            const l = await h.looks.at({ name: r.blocked.machine.name, position: r.blocked.machine.position }, { refresh: true });
            const line = l.ok ? await powerLine(h, l.value, false) : undefined;
            if (line) blocked = line;
          } catch { /* the plain reason stands */ }
        }
      }
      if (r.job) return { ok: true, held: false, open_work: r.job.job, waited_seconds: r.waited, result: r.lines[0], meanwhile: r.lines[1] };
      return { ok: true, held: r.held, ...(crafting && !r.held ? { crafting } : {}), ...(blocked ? { blocked, ended_early: true } : {}), ...(r.interrupted ? { interrupted: r.interrupted } : {}), waited_seconds: r.waited, idle_seconds: r.idle, result: r.lines[0], meanwhile: r.lines[1], ...(forDelivery && !r.held ? { hint: `nothing you started brings ${i.what}: get it yourself now (gather, take_from, craft) or do other work; a teammate's delivery finds you wherever you are` } : {}),
        ...(forCraft && !r.held ? { hint: i.until === 'research'
          ? `the lab works by itself while you play: use the time now (collect plates, craft the packs for the next technology, bring coal, help your teammate build, prepare the next stage: more drills and furnaces) and look at the research again when it is due. Wait again only when there is nothing else to do`
          : `your crafts go on by themselves while you walk, build, mine, fuel and empty furnaces: do the next useful thing now (fetch the plates or coal the next step needs, put what is ready to use, place the next machine) and come back for the ${i.what}. Wait again only when there is nothing else to do` } : {}) };
    },
  };
}

// ---------- ending a task ----------

/** The tool that ends a task. The loop recognises it by name: its claim is recorded next to what the goal checks say. */
export const FINISH_TOOL = 'finish_task';

export const finishTask: Tool = {
  name: FINISH_TOOL,
  description:
    'End your task and say how it went. status "done": you believe the goal is met (the run still checks it against what you looked at, so look first). ' +
    'status "blocked": this goal cannot be reached now; the reason says what stops you and what you tried. Having done something else first (a wish of a player, fuel) is no block: go on with the goal. ' +
    'status "goes_on": not finished, but nothing stops you. ' +
    'The task stops at once, so call it alone, last.',
  input_schema: schema({
    status: { type: 'string', description: 'done, blocked or goes_on.', enum: ['done', 'blocked', 'goes_on'] },
    reason: { type: 'string', description: 'One or two sentences: what you did and saw, or what stops you.' },
    waits_for: zeroWhenMissing({ type: 'string', description: 'For blocked, the one thing it waits for: "stone-brick 400", "foundry 2", "technology rocket-silo" or "clear 120,-340" (only for something another player or agent built: your own build you change yourself). Your next task is to get it. Else leave it empty.' }),
  }),
  async run(_h, i) {
    const reason = String(i.reason ?? '').trim();
    if (!reason) return { ok: false, reason: 'say why in "reason"' };
    return { ok: true, recorded: i.status, note: 'the task ends now' };
  },
};

// ---------- what the agent built, and fuel rounds ----------

/** Something was placed here: it is remembered, and a feed mark of what stood here before is over. */
export function rememberPlaced(memory: Looks['memory'] | Memory, name: string, position: { x: number; y: number }, clock: { tick: number; wall: number }, /** Of this long belt. */ way?: string): void {
  unfed(memory as Memory, { name, position });
  memory.remember('placed', `${name}@${position.x},${position.y}`, { name, position, ...(way ? { way } : {}) }, clock);
}

/** The way a thing was put or turned, noted as build_plan notes its own: a thing destroyed later is rebuilt from it. */
function rememberFacing(memory: Looks['memory'] | Memory, e: { name?: string; position?: { x: number; y: number }; direction?: unknown; underground?: unknown }, clock: { tick: number; wall: number }): void {
  if (!e.name || !e.position || typeof e.direction !== 'number') return;
  memory.remember('built', `${e.position.x},${e.position.y}`, { name: e.name, position: e.position, direction: e.direction, ...(e.underground ? { underground: e.underground } : {}) }, clock);
}

/** After a turn the thing is read again; an underground belt turns its partner too, so those in reach of it are noted as well. */
async function noteTurned(h: Parameters<Tool['run']>[0], name: string, pos: { x: number; y: number }): Promise<void> {
  try {
    const there = await h.nearby(name.endsWith('underground-belt') ? 11 : 0.5, { center: pos, names: [name], limit: 50 }) as unknown as Near[];
    const clock = { tick: (await h.self()).tick, wall: Date.now() };
    for (const e of there) rememberFacing(h.looks.memory, e, clock);
  } catch { /* it is turned; the note is only a memory */ }
}

/** place: also remembers what it put down (kind "placed"), so the agent knows its own buildings before it has hovered them. */
export function rememberingPlace(tool: Tool): Tool {
  return {
    ...tool,
    async run(h, i, ctx) {
      const r = await tool.run(h, i, ctx);
      const e = r.ok ? (r.entity as { name?: string; position?: { x: number; y: number } } | undefined) : undefined;
      if (e?.name && e.position) {
        try {
          const clock = { tick: (await h.self()).tick, wall: Date.now() };
          rememberPlaced(h.looks.memory, e.name, e.position, clock);
          rememberFacing(h.looks.memory, e, clock);
        } catch { /* the placement is done; the note is only a memory */ }
      }
      return r;
    },
  };
}

/** place: the new entity is hovered once and that is recorded as its fresh look (act, then look, then record). A failing look leaves it unknown; the place stands. */
export function lookingAfterPlace(tool: Tool): Tool {
  return {
    ...tool,
    async run(h, i, ctx) {
      const r = await tool.run(h, i, ctx);
      if (!r.ok || r.tile) return r;
      const e = r.entity as { name?: string; position?: { x: number; y: number } } | undefined;
      try {
        const l = await h.looks.at({ name: e?.name ?? (i.item as string), position: e?.position ?? { x: i.x as number, y: i.y as number } }, { refresh: true });
        if (l.ok) {
          const ends = endsText(l.value);
          return withPower(ends ? { ...r, ends } : r, await powerLine(h, l.value, true)); // a machine that draws power and has none: the first field says why
        }
      } catch { /* the entity is placed; its look is only a memory */ }
      return r;
    },
  };
}

/** pick_up_entity: a machine taken back is no longer known. */
export function forgettingPickUp(tool: Tool): Tool {
  return {
    ...tool,
    async run(h, i, ctx) {
      const r = await tool.run(h, i, ctx);
      if (r.ok) forgetEntity(h.looks.memory, i.name as string, { x: i.x as number, y: i.y as number });
      return r;
    },
  };
}

/**
 * A tool that changes one machine ends by reading what the player sees of it and remembers that as the fresh look, in this order: act,
 * look, record. Never a look taken before the change. "hover": the hover gesture again (insert_into, take_from, feed_lab). "window": the
 * window the tool left open is read, not closed (pick_from_slot and put_in_slot leave a stack in the hand and the window open for the next
 * click); the fields are the ones the hover shows, from what the window shows. A look that fails leaves the fact stale. Only after a success.
 * A chest whose look failed, or that a stopped call took from or added to, is remembered by what went in or out (movedByHand).
 */
export function freshAfterAct(tool: Tool, how: 'hover' | 'window'): Tool {
  const added = how === 'hover' ? ' Afterwards it hovers the machine, so the answer also says what it holds now.' : ' Afterwards it reads the open window, so the answer also says what the machine holds now.';
  return {
    ...tool,
    description: `${tool.description}${added}`,
    async run(h, i, ctx) {
      const seenBefore = how === 'hover' ? rememberedCounts(h, i) : undefined, before = seenBefore?.value; // what the last look showed, to tell a read that is too early
      const r = await tool.run(h, i, ctx), moved = expectedMoves(tool.name, i, r);
      if (!r.ok) { movedByHand(h, tool.name, seenBefore, moved); return r; }
      if (i.name === BODY && i.item === undefined) return r; // it is gone, or left says what stays
      try {
        const a = how === 'hover' ? await hoverAfter(h, i, before, moved) : { out: await windowAfter(h, i) };
        const v = a.out;
        if (v) return { ...r, now_in_it: { status: v.status, ...(v.fuel_hint ? { fuel_hint: v.fuel_hint } : {}), ...(v.fuel ? { fuel: v.fuel } : {}), ...(v.contents ? { contents: v.contents } : {}), ...(v.holds ? { holds: v.holds, slots: v.slots } : {}), ...(v.module_slots ? { module_slots: v.module_slots } : {}), ...(a.note ? { note: a.note } : {}) } };
      } catch { /* the change was made; the fact stays stale */ }
      movedByHand(h, tool.name, seenBefore, moved);
      return r;
    },
  };
}

type Hands_ = Parameters<Tool['run']>[0];
const asTarget = (i: Record<string, unknown>) => ({ name: i.name as string, position: { x: i.x as number, y: i.y as number } });

/** How many of an item a hover shows, fuel, contents and modules together. */
const heldOf = (v: Hovered, item: string) => [...(v.fuel ?? []), ...(v.contents ?? []), ...(v.modules?.items ?? [])].filter((s) => s.name === item).reduce((n, s) => n + s.count, 0);
/** The item counts of the machine's remembered look (stale or not), or undefined when it was not looked at. */
function rememberedCounts(h: Hands_, i: Record<string, unknown>): Recalled<Hovered> | undefined {
  const t = asTarget(i);
  for (const key of h.looks.memory.keys('at')) {
    const f = h.looks.memory.recall<Hovered>('at', key, { tick: 0, wall: 0 }), v = f?.value;
    if (v?.name === t.name && v.position && Math.hypot(v.position.x - t.position.x, v.position.y - t.position.y) < 0.5) return f;
  }
  return undefined;
}
/** The items a transfer says it moved (insert_into and feed_lab: the item and count moved; take_from: what it took). */
function expectedMoves(tool: string, i: Record<string, unknown>, r: ToolResult): Record<string, number> {
  if (i.name === 'car' || i.name === 'tank') return {}; // the panel shows no trunk: nothing to compare
  if (tool === 'take_from') return Object.fromEntries(Object.entries((r.taken ?? {}) as Record<string, number>).filter(([, n]) => n > 0));
  const item = tool === 'feed_lab' ? i.pack : i.item;
  return typeof item === 'string' && typeof r.moved === 'number' && r.moved > 0 ? { [item]: r.moved } : {};
}
/**
 * Remembers what a chest holds after a transfer nobody could look at: what the last look showed (seen, from before the call) with what moved added
 * or taken off. That is no new look: the fact keeps the age of the last one, and the stale mark when it had one before the call.
 */
function movedByHand(h: Hands_, tool: string, seen: Recalled<Hovered> | undefined, moved: Record<string, number>): void {
  const before = seen?.value;
  if (!before || !isContainer(before.name, before.type) || !Object.keys(moved).length) return;
  const memory = h.looks.memory, zero = { tick: 0, wall: 0 };
  const key = memory.keys('at').find((k) => memory.recall<Hovered>('at', k, zero)?.value === before);
  if (!key) return; // looked at again since
  const held = new Map((before.contents ?? []).map((c) => [c.name, 0]));
  for (const c of before.contents ?? []) held.set(c.name, held.get(c.name)! + c.count);
  if (tool === 'take_from' && Object.entries(moved).some(([item, n]) => (held.get(item) ?? 0) < n)) return; // more came out than the look showed: it was wrong, and stays stale
  for (const [item, n] of Object.entries(moved)) held.set(item, (held.get(item) ?? 0) + (tool === 'take_from' ? -n : n));
  memory.remember('at', key, { ...before, contents: [...held].filter(([, count]) => count > 0).map(([name, count]) => ({ name, count })) }, { tick: seen.tick, wall: seen.wall });
  if (seen.invalid) memory.invalidate('at', key);
}
/** Reads at most this many times, within this long, when the first hover still shows the count from before the click. */
const AFTER_READS = 3;
const AFTER_MS = 500;
const sleepMs = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * The hover after the change. A hover in the same game tick as the click can still show the old count: when the item that moved shows
 * the same count as the look before, read again after the next tick (3 reads, 0.5 s at most). If it still shows the old count, what it
 * sees is recorded (the game is the truth) and the answer says so.
 */
async function hoverAfter(h: Hands_, i: Record<string, unknown>, before: Hovered | undefined, moved: Record<string, number>): Promise<{ out: ReturnType<typeof hoveredOut> | undefined; note?: string }> {
  const t0 = Date.now();
  let l = await h.looks.at(asTarget(i), { refresh: true }); // remembers the fresh look itself, after the change
  const same = (v: Hovered) => !!before && Object.keys(moved).some((item) => heldOf(v, item) === heldOf(before, item));
  let reads = 1;
  while (l.ok && same(l.value) && reads < AFTER_READS && Date.now() - t0 < AFTER_MS) {
    const tick = (await h.self()).tick;
    while (Date.now() - t0 < AFTER_MS && (await h.self()).tick <= tick) await sleepMs(30);
    if ((await h.self()).tick <= tick) break; // the game does not advance: nothing to wait for
    l = await h.looks.at(asTarget(i), { refresh: true });
    reads++;
  }
  if (!l.ok) return { out: undefined };
  return { out: hoveredOut(l.value), ...(same(l.value) ? { note: `the count of ${Object.keys(moved).join(', ')} did not change in ${reads} read${reads > 1 ? 's' : ''}: this is what the game shows now` } : {}) };
}

const r2 = (n: number) => Math.round(n * 100) / 100;
const sumByName = (slots: { name: string; count: number }[]): Item[] => {
  const m = new Map<string, number>();
  for (const s of slots) m.set(s.name, (m.get(s.name) ?? 0) + s.count);
  return [...m].map(([name, count]) => ({ name, count }));
};

/** The packs a lab's window shows are remembered (a hover does not show them): start_research and the research job count them. */
async function rememberLab(h: Hands_, o: Opened): Promise<void> {
  if (o.type !== 'lab') return;
  try { await windowAfter(h, { name: o.name, x: o.position.x, y: o.position.y }); } catch { /* the window was still read: only the memory of it is missing */ }
}

/** Packs put into a lab count as seen there: the transfer leaves no window open, and the hover after it shows none. */
export function rememberingFed(tool: Tool): Tool {
  return {
    ...tool,
    async run(h, i, ctx) {
      const r = await tool.run(h, i, ctx);
      const pack = (i.pack ?? i.item) as string | undefined;
      if (!r.ok || !/^(lab|biolab)$/.test(i.name as string) || !pack?.endsWith('-science-pack') || !(Number(r.moved) > 0)) return r;
      try {
        const t = asTarget(i), key = `${t.name}@${r2(t.position.x)},${r2(t.position.y)}`;
        const clock = { tick: (await h.self()).tick, wall: Date.now() };
        const old = h.looks.memory.recall<Hovered>('lab', key, clock);
        const held = new Map((old && old.ageTicks <= SEEN_TICKS ? old.value.contents ?? [] : []).map((c) => [c.name, c.count]));
        const read = (r.lab as { packs?: Record<string, number> } | undefined)?.packs; // feed_lab read the window
        for (const [n, c] of Object.entries(read ?? { [pack]: Number(r.moved) })) held.set(n, c);
        h.looks.memory.remember('lab', key, { name: t.name, type: 'lab', position: t.position, contents: [...held].map(([name, count]) => ({ name, count })) }, clock);
        await (h.looks as Pick<Looks, 'labPacks'>).labPacks?.(); // on the team's record at once, as for an opened window
      } catch { /* the packs went in: only the memory of it is missing */ }
      return r;
    },
  };
}

/** What the open window of the target shows, in the hover's fields (fuel; contents = everything else together), recorded as the fresh look. */
async function windowAfter(h: Hands_, i: Record<string, unknown>): Promise<ReturnType<typeof hoveredOut> | undefined> {
  const t = asTarget(i);
  const o = await h.opened();
  if (!o || o.name !== t.name || Math.hypot(o.position.x - t.position.x, o.position.y - t.position.y) > 0.5) return undefined;
  const fuel = sumByName(o.inventories.fuel?.items ?? []);
  const contents = sumByName(['contents', 'input', 'output'].flatMap((role) => o.inventories[role]?.items ?? []));
  const m = o.inventories.modules, inSlots = sumByName(m?.items ?? []);
  const modules = m?.size ? { slots: m.size, empty: m.size - m.items.length, ...(inSlots.length ? { items: inSlots } : {}) } : undefined;
  const key = `${o.name}@${r2(o.position.x)},${r2(o.position.y)}`;
  const old = h.looks.memory.recall<Hovered>('at', key, { tick: 0, wall: 0 })?.value; // fixed things (what a drill drops on) do not change by moving items
  const v: Hovered = { ...(old?.drop_target ? { drop_target: old.drop_target } : {}), ...(old?.mining_target ? { mining_target: old.mining_target } : {}),
    name: o.name, type: o.type, position: o.position, status: o.status, ...(o.recipe ? { recipe: o.recipe } : {}), ...(contents.length ? { contents } : {}), ...(fuel.length ? { fuel } : {}), ...(modules ? { modules } : {}) };
  if (o.type === 'lab') h.looks.memory.forget('lab', key); // the copy a hover kept of an earlier window is older than this one
  h.looks.memory.remember('at', key, v, { tick: (await h.self()).tick, wall: Date.now() });
  // A lab goes on the team's record at once (the hook run.ts sets): a teammate may ask before this agent looks at the packs again.
  // A record that cannot be written is not this call's failure: start_research writes it again and says so there.
  if (o.type === 'lab') await (h.looks as Pick<Looks, 'labPacks'>).labPacks?.().catch(() => {});
  return hoveredOut(v);
}

/**
 * A transfer into or out of one machine changes that machine's contents and nothing else a hover shows: the other hover facts stay as
 * true as they were. The changing() wrapper marks every hover fact stale; this puts back the ones that were fresh, except the target's. A
 * chest or other container is also what feeds or empties its neighbours (a drill whose output was full, an inserter): the looks within
 * CONTAINER_NEIGHBOURS tiles of one are not put back. A furnace or drill that was fuelled changes no neighbour.
 */
export function keepingOtherLooks(tool: Tool): Tool {
  return {
    ...tool,
    async run(h, i, ctx) {
      const keep = await freshHovers(h);
      try {
        return await tool.run(h, i, ctx);
      } finally {
        const container = isContainer(i.name as string, keep.find((k) => k.value.name === i.name && !!k.value.position && Math.hypot(k.value.position.x - (i.x as number), k.value.position.y - (i.y as number)) < 1.5)?.value.type);
        putBack(h, keep, (v) => !!v.position && (alsoSpots(i).some((s) => !!s && Math.hypot(v.position!.x - s.x, v.position!.y - s.y) < 1.5) || (v.name === i.name && Math.hypot(v.position.x - (i.x as number), v.position.y - (i.y as number)) < 1.5)
          || (container && Math.hypot(v.position.x - (i.x as number), v.position.y - (i.y as number)) <= CONTAINER_NEIGHBOURS)));
      }
    },
  };
}

/** How far a taken or added item can change the status of what feeds or empties a container, in tiles. */
export const CONTAINER_NEIGHBOURS = 3;
const isContainer = (name: string, type?: string) => type === 'container' || type === 'logistic-container' || /chest$/.test(name);

type HoverFact = { key: string; value: { name?: string; type?: string; position?: { x: number; y: number } }; tick: number; wall: number };
/**
 * The hover facts not marked stale by a tool. Read at their own age (no clock call): the fact is put back with its own tick, so one
 * that is old by then still reads stale.
 */
async function freshHovers(h: Parameters<Tool['run']>[0]): Promise<HoverFact[]> {
  const keep: HoverFact[] = [];
  const mem = h.looks.memory;
  for (const key of mem.keys('at')) {
    const old = mem.recall<HoverFact['value']>('at', key, { tick: 0, wall: 0 });
    if (old && !old.stale) keep.push({ key, value: old.value, tick: old.tick, wall: old.wall });
  }
  return keep;
}
/** Remembers the kept facts again as fresh (their own age), except those the tool may have changed. */
function putBack(h: Parameters<Tool['run']>[0], keep: HoverFact[], changed: (v: HoverFact['value']) => boolean): void {
  for (const k of keep) if (!changed(k.value)) h.looks.memory.remember('at', k.key, k.value, { tick: k.tick, wall: k.wall });
}

/** How far a placed or mined thing can change another entity's hover: what it feeds or is fed by (drill drop, inserter, belt end), in tiles. */
export const INFLUENCE_TILES = 6;

/**
 * mine, gather and place change the inventory and the thing they act on, not every machine on the map. The changing() wrapper marks all hover
 * facts stale; this puts back the fresh ones except those within INFLUENCE_TILES of the target (x, y of the call; with no target none is
 * touched, as for gather, which only takes ore and trees). A mined entity is forgotten: its fact is removed, not left stale.
 */
export function keepingFarLooks(tool: Tool, opts: { target: boolean; forgetWhenDone?: boolean; /** Tiles around the target whose looks go stale: a number, or 'target' for the entity named in the call only. Default INFLUENCE_TILES. */ radius?: number | 'target' }): Tool {
  return {
    ...tool,
    async run(h, i, ctx) {
      const keep = await freshHovers(h);
      const at = opts.target && typeof i.x === 'number' && typeof i.y === 'number' ? { x: i.x, y: i.y } : undefined;
      let r: ToolResult;
      try {
        r = await tool.run(h, i, ctx);
      } finally {
        const radius = opts.radius ?? INFLUENCE_TILES;
        putBack(h, keep, (v) => !!at && !!v.position && (radius === 'target' ? v.name === i.name && Math.hypot(v.position.x - at.x, v.position.y - at.y) < 0.5 : Math.hypot(v.position.x - at.x, v.position.y - at.y) <= radius));
      }
      if (opts.forgetWhenDone && r.ok && at) forgetEntity(h.looks.memory, i.name as string, at);
      return r;
    },
  };
}

const parseMachine = (s: string): Machine | undefined => {
  const m = /^\s*([a-z0-9-]+)\s*[@ ]\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/.exec(s);
  return m ? { name: m[1], position: { x: Number(m[2]), y: Number(m[3]) } } : undefined;
};

const BURNERS = /^(burner-mining-drill|stone-furnace|steel-furnace|boiler)$/;
const MAX_NEXT = 239;

/** Whether the agent knows of a burner machine that may need fuel: one only placed (never looked at), or looked at with little or no fuel. */
function knowsMachineLow(memory: Memory, now: Clock): boolean {
  for (const k of memory.keys('at')) {
    const v = memory.recall<Hovered>('at', k, now)?.value;
    if (v && BURNERS.test(v.name) && (v.fuel ?? []).reduce((s, f) => s + f.count, 0) < 5) return true;
  }
  return memory.keys('placed').some((k) => BURNERS.test(memory.recall<{ name: string }>('placed', k, now)?.value.name ?? ''));
}

/**
 * The refuel round's "none can be spent" refusal, as the next step from what the agent already remembers: a chest holding coal, else a
 * coal patch, else nothing known. Nothing is read from the game beyond the tick and the position.
 */
async function coalNextStep(h: Hands, reason: string, i: Record<string, unknown>, named: boolean): Promise<string> {
  const self = await h.self();
  const now = { tick: self.tick, wall: Date.now() }, mem = h.looks.memory, me = self.position;
  const carry = /you carry (\d+) coal/.exec(reason)?.[1] ?? '0';
  const head = `you carry ${carry} coal (${i.reserve} stay as reserve): `;
  const cap = (s: string) => (s.length > MAX_NEXT ? s.slice(0, MAX_NEXT - 1) + '.' : s);
  if (!named && !knowsMachineLow(mem, now)) return cap('no machine known to be low: nothing to do');
  const chest = coalChests(mem, now, me)[0];
  if (chest) {
    const f = mem.keys('at').map((k) => mem.recall<Hovered>('at', k, now)).find((x) => x?.value.name === chest.name && Math.hypot(x.value.position.x - chest.position.x, x.value.position.y - chest.position.y) < 0.5);
    const seenAt = f ? `, looked ${secondsOld(f.ageTicks)} s ago` : ', never looked at';
    if (chest.estimate) return cap(`${head}take coal from the chest at ${at1(chest.position)} that your coal drill fills, probably about ${chest.estimate.count} by now (empty ${chest.estimate.ageSeconds} s ago): take_from, then refuel_round again`);
    return cap(`${head}take coal from ${chest.name} at ${at1(chest.position)} (${chest.known !== undefined ? `holds ${chest.known}` : 'a coal drill fills it'}${seenAt}): take_from, then refuel_round again`);
  }
  const patch = coalPatches(mem, now, me)[0];
  const dryDrill = refillChests(mem, now).find((c) => c.why === 'no_fuel'); // its chest stays empty until that drill is fuelled
  if (dryDrill && patch) return cap(`${head}${refillNote(dryDrill)} (gather coal near ${at1(patch)})`);
  if (patch) {
    const want = Math.max(1, Math.min(100, (i.target as number) + (i.reserve as number) - Number(carry)));
    const far = Math.round(Math.hypot(patch.x - me.x, patch.y - me.y));
    if (coalPairs(mem, now).length) return cap(`${head}your coal drills hold too little yet. Add another self-feeding pair (2 burner drills facing each other) on the coal at ${at1(patch)}, ${far} tiles away, and take_from them later`);
    return cap(`${head}build a self-feeding pair (2 burner drills facing each other) on the coal at ${at1(patch)}, ${far} tiles away, and take coal from it. To start it, or with no drill yet: gather coal ${want}`);
  }
  return cap(`${head}no coal source known: look around for coal (the map)`);
}

export const refuelRoundWith = (interrupted?: () => Promise<boolean>): Tool => ({
  name: 'refuel_round',
  description:
    `Fuel round over your burner machines: visits every drill, furnace and boiler you have placed or looked at (or the ones you name), walks the short way round, ` +
    `tops each up to target fuel (use ${DEFAULT_TARGET}; it never spends the last reserve you carry, use ${DEFAULT_RESERVE}) and hovers each one in the same visit, so the answer and your facts are fresh. ` +
    'Returns per machine what it held, what was added and its status, and the ones it could not reach. Prefer it to fuelling one by one: use it when goals ask for fuel or working, and before leaving the base. ' +
    'When you carry too little coal it first fetches what it needs: from a self-feeding pair of coal drills or a coal chest (it keeps 10 in the chest), and by hand-mining only while no such pair stands. ' +
    'A boiler comes first and is filled to what lasts about 10 minutes at what your plant draws (at most a stack of 50), whatever target you give; the result names its fuel and how long it lasts. ' +
    'It stops after about four minutes. Fails with "no burner machine remembered", "inventory: ..." or, when no coal source was found, a message that says what was looked for.',
  // Every parameter is required: the API allows 24 optional ones across all tools and the set is at that limit.
  input_schema: schema({
    target: bounded({ type: 'integer', description: `Fuel items each machine should hold afterwards. Use ${DEFAULT_TARGET}.` }, 1, 50),
    reserve: bounded({ type: 'integer', description: `Fuel items to keep in your inventory, never spent. Use ${DEFAULT_RESERVE}.` }, 0, 200),
    machines: { type: 'array', items: { type: 'string' }, description: 'Only these machines, each written name@x,y, for example burner-mining-drill@12.5,-3. An empty list means every remembered one.' },
  }),
  routine: { name: REFUEL.name, version: REFUEL.version },
  deadlineSeconds: () => REFUEL_MAX_SECONDS + DEADLINE_MARGIN_SECONDS,
  effect: 'global', // it works on every machine you know of, wherever they stand
  watch: chatOrDeath(interrupted),
  async run(h, i, ctx) {
    const named = (i.machines as string[] | undefined)?.map((s) => ({ s, m: parseMachine(s) }));
    const bad = named?.find((n) => !n.m);
    if (bad) return { ok: false, reason: `machines: cannot read "${bad.s}", write name@x,y` };
    // A short bag is not the end: the round fetches coal from a chest this agent may take from (the guarded take_from), else hand-mines it (gather).
    const hands = upkeepHandsOf(h as unknown as GuardedHands);
    const gatherCoal = (count: number, maxSeconds: number) => gatherClear(h, { resource: 'coal', count, maxSeconds, ...ctx });
    const r = await refuelRound(h as unknown as RefuelHands, {
      target: i.target as number, reserve: i.reserve as number, burn: burnOf(loadGameData()), ...(named?.length ? { machines: named.map((n) => n.m!) } : {}), ...ctx,
      maxSeconds: REFUEL_MAX_SECONDS, fetch: { hands, gather: async (count, maxSeconds) => { const g = await gatherCoal(count, maxSeconds); return { ok: g.ok, gathered: g.gathered, ...(g.ok ? {} : { reason: g.reason }) }; } },
    });
    if (!r.ok && /must stay in the bag as the reserve/.test(r.reason)) return { ...(r as ToolResult), reason: await coalNextStep(h, r.reason, i, !!named?.length) };
    return r as ToolResult;
  },
});
export const refuelRoundTool: Tool = refuelRoundWith();

export const lookShore: Tool = {
  name: 'look_shore',
  description:
    'Where is the nearest shore I can build an offshore pump on and walk to? Opens the map and looks over what is charted, nearest first, outward from you, in up to 3 zoom steps. Takes no coordinates. ' +
    'Returns up to 3 spots you can walk to, each with the facing the pump will take (it cannot be turned), a tile to stand on, the distance from the point and the tiles to walk; ' +
    'a spot with no way on foot (island, behind water or cliffs) comes last, marked reachable false. Only charted land. ' +
    'Use it only to choose where the power plant goes; setup_power builds it. When no water is charted it says which way to walk.',
  input_schema: NONE, // the API allows 24 optional parameters in all and the registry is at that: a near point is for setup_power, which passes the lab
  effect: 'read',
  async run(h) {
    const r = await h.looks.shoreNearest();
    if (!r.ok) return r;
    const v = r.value, good = v.spots.filter((s) => s.walk !== null);
    const spots = v.spots.map((s) => ({ x: s.position.x, y: s.position.y, facing: s.direction, stand_x: s.stand.x, stand_y: s.stand.y, distance: s.distance, walk_tiles: s.walk, reachable: s.walk !== null }));
    const meta = { steps: v.steps, seconds: v.seconds, age_ticks: r.ageTicks, remembered: r.remembered, seen_at_tick: r.tick };
    if (!good.length) return { ok: false, reason: v.advice ?? 'no shore found', ...(spots.length ? { spots } : {}), ...meta };
    return { ok: true, spots, ...meta };
  },
};

const plainRepair = () => repairTool; // the module's tool, which defaultTools shadows

const ONLY_LOOKS = /^(look_|open_|close_|area_status$|glance$|read_opened$|gap_report$|finish_task$|wait_until$|chat$)/;

/** A call that failed twice this recently with the same reason is not tried a third time. */
export const REPEAT_MS = 10 * 60_000;
/** Per agent (its memory outlives a task and its tool set): call -> the reason of its last failures and when they were. */
const failures = new WeakMap<object, Map<string, { reason: string; at: number[] }>>();

/** The same tool with the same arguments, failed twice within REPEAT_MS with the same reason: answered once without running, and the call
 *  after that runs (the cause may be gone). Not the calls meant to be repeated (REPEATS). */
export function notAgain(tool: Tool, now: () => number = Date.now): Tool {
  if (REPEATS.test(tool.name)) return tool;
  return {
    ...tool,
    async run(h, i, ctx) {
      const agent: object = h.looks?.memory ?? h;
      const calls = failures.get(agent) ?? new Map<string, { reason: string; at: number[] }>();
      failures.set(agent, calls);
      const { reason: _, ...args } = i; // why the model asks is no part of what it asks
      const key = `${tool.name} ${JSON.stringify(Object.entries(args).sort())}`;
      const was = calls.get(key);
      if (was && was.at.length >= 2 && now() - was.at[0]! < REPEAT_MS) {
        calls.delete(key);
        return { ok: false, reason: `unchanged: ${was.reason}; change the place, the item or the tool` };
      }
      const r = await tool.run(h, i, ctx);
      if (r.ok) calls.delete(key);
      // A locked craft has its own short line (lockedCraft), timed from the last call: counted here, it would never be long again.
      else if (!r.interrupted && !ctx?.signal?.aborted && !r.reason.startsWith('still locked: ')) calls.set(key, { reason: r.reason, at: [...(was?.reason === r.reason ? was.at : []).filter((t) => now() - t < REPEAT_MS), now()].slice(-2) });
      return r;
    },
  };
}

/** Other words for what gear_up makes anyway. */
const HEAVY = ['heavy', 'heavy-armor'];

/** The tool set: glance, looks, motor, machines. More get added here as they arrive. */
export const gearUpTool: Tool = changing({
  name: 'gear_up',
  description:
    'Make and wear the submachine gun and armour once researched, and fill the armour\'s equipment grid, all in one call: it crafts what your bag has material for, puts it on, moves the magazines over, ' +
    'puts the pistol and the old armour into the bag, puts equipment from the bag into the grid, and says what you wear, what is missing and where it lies (lies_at). Heavy armour also comes by itself between your steps. Not during a fight.',
  input_schema: schema({ armour: { type: 'string', enum: ['', ...HEAVY, ...DEAR], description:
    'Empty, heavy or heavy-armor: the best armour you carry, else heavy. modular-armor: make it with 2 energy shields, 7 solar panels and a battery; the usual choice once energy-shield-equipment is researched. power-armor: only when an order says so (its processing units are for rockets).' } }),
  routine: { name: 'gear_up', version: 2 },
  deadlineSeconds: () => (3 * CRAFT_WAIT_MS) / 1000 + DEADLINE_MARGIN_SECONDS,
  async run(h, i, ctx) {
    const r = await gearUp(gearHandsOf(powerHands(h) as unknown as GearPlayer), { signal: ctx?.signal, ...(DEAR.includes(String(i.armour)) ? { armour: String(i.armour) } : {}) });
    const rest = { line: r.line, did: r.did, missing: r.missing, ...(r.grid ? { grid: r.grid } : {}) };
    return (r.ok ? { ok: true, ...rest } : { ok: false, reason: r.reason!, ...rest }) as ToolResult;
  },
}, ['inventory', 'weapons']);

export function defaultTools(opts: { rateGoals?: () => RateCheck[]; waiter?: Waiter; interrupted?: () => Promise<boolean>; /** A teammate has answered: ends wait_until only. */ answered?: () => Promise<boolean>; /** What ends tank_nest instead of interrupted (the combat role: only a line that names it). */ assaultInterrupted?: () => Promise<boolean>; /** The most seconds a wait may take now; undefined: as asked. */ longestWait?: () => number | undefined; /** The playbook look_threats names for clearing a nest. */ clearingBook?: () => string } = {}): ToolRegistry {
  const waitEnds = opts.answered ? async () => !!(await opts.interrupted?.()) || await opts.answered!() : opts.interrupted;
  // Every tool that does more than look tells the waiter: a wait after it starts short again (filler.ts).
  const told = (t: Tool): Tool => (!opts.waiter?.acted || ONLY_LOOKS.test(t.name) ? t : { ...t, run: (h, i, ctx) => { opts.waiter!.acted!(); return t.run(h, i, ctx); } });
  // Shadows the module's tool, so the list below needs no wrapper on its own line (that line is shared with other items).
  const repairTool = fromSafeSide(plainRepair());
  zeroWhenMissing(wireTool.input_schema.properties.logistic!); // required by the schema, a call without it is one with false
  return new ToolRegistry().add(...[
    glance, lookInventory, lookAround, walkingFirst(lookAt, REACH_WHYS, LOOK_WALK_MAX_TILES, true), lookMap, findOnMap, areaStatusTool(), lookSoil, lookPatchRichness, lookCrafting, lookResearch, lookRecipe,
    walkTo, withReason(keepingFarLooks(mine, { target: true, forgetWhenDone: true, radius: 2 })), keepingFarLooks(gatherTool(opts.interrupted), { target: false }), pickItem, withReason(rememberingPlace(lookingAfterPlace(keepingFarLooks(fromSafeSide(place), { target: true })))), withReason(keepingFarLooks(robotsReach(walkingFirst(rotate, REACH_WHYS)), { target: true, radius: 'target' })), withReason(forgettingPickUp(keepingFarLooks(robotsReach(pickUpEntity), { target: true, radius: 2 }))), placeInserterTool, layBeltTool, withReason(clearBeltTool), withReason(buildPlanTool(opts.interrupted)), withReason(buildLayoutTool(opts.interrupted)), withReason(upgradeTool(opts.interrupted)), withReason(buildGhostsBehind(buildPlanTool(opts.interrupted))), withReason(routeBeltTool(opts.interrupted)), withReason(longBeltTool(opts.interrupted)), withReason(routePipeTool(opts.interrupted)), withReason(buildSmelterTool(opts.interrupted)), withReason(buildMineTool(opts.interrupted)), withReason(buildAssemblersTool(opts.interrupted)), withReason(buildCoalFeedTool(opts.interrupted)), setupPower, withReason(fixPowerTool(opts.interrupted)), craft, cancelCraft, chat, openMap, closeMap, closeGui, keepingOtherLooks(walkingFirst(limitChestTool, REACH_WHYS)), keepingOtherLooks(walkingFirst(setFilterTool, REACH_WHYS)), keepingOtherLooks(walkingFirst(checkFreshnessTool, REACH_WHYS)), keepingOtherLooks(walkingFirst(setSpoilPriorityTool, REACH_WHYS)), keepingOtherLooks(walkingFirst(wireTool, REACH_WHYS)), keepingOtherLooks(trainTool), robotsTool(),
    walkingFirst(openEntity, REACH_WHYS, WALK_FIRST_MAX_TILES, true), readOpened, rememberingFed(freshAfterAct(keepingOtherLooks(walkingFirst(noZeroCount(mixedFeed(fromSafeSide(insertInto))), REACH_WHYS)), 'hover')), withReason(freshAfterAct(keepingOtherLooks(walkingFirst(takeFrom, REACH_WHYS)), 'hover')), withReason(freshAfterAct(keepingOtherLooks(walkingFirst(pickFromSlot, REACH_WHYS)), 'window')), withReason(freshAfterAct(keepingOtherLooks(walkingFirst(putInSlot, REACH_WHYS)), 'window')), refuelRoundWith(opts.interrupted),
    lookTechnologies, startResearch, withReason(keepingFarLooks(walkingFirst(setRecipe, REACH_WHYS), { target: true, radius: 'target' })), rememberingFed(freshAfterAct(keepingOtherLooks(walkingFirst(feedLab, REACH_WHYS)), 'hover')), lookProduction, gapReportTool(opts.rateGoals), waitUntilTool(opts.waiter, waitEnds, opts.longestWait), finishTask,
    lookShore, lookThreatsTool(opts.clearingBook), fightTool(opts.interrupted), nestTool(opts.interrupted), lookByHand, gearUpTool, repairTool, rocketTool(chatOrDeath(opts.interrupted)), platformTool(chatOrDeath(opts.interrupted)), withReason(baseTool(chatOrDeath(opts.interrupted))), orbitalTool(chatOrDeath(opts.interrupted)), goTool(chatOrDeath(opts.interrupted)), shipStatusTool(chatOrDeath(opts.interrupted)), keepingOtherLooks(walkingFirst(padTool(), REACH_WHYS)), shipRequestTool(), shipWaitTool(), keepingOtherLooks(walkingFirst(siloAutoTool(), REACH_WHYS)), turretTargetsTool(), keepingOtherLooks(walkingFirst(chestTool(), REACH_WHYS)), bagTool(), keepingOtherLooks(walkingFirst(mallTool(), REACH_WHYS)), robotBuildTool(chatOrDeath(opts.interrupted)), laserStrikeTool(chatOrDeath()), removeGhostsTool(chatOrDeath()), robotRemoveTool(chatOrDeath(opts.interrupted)), // chat does not cut a strike: it ends by itself within minutes
    driveTool(chatOrDeath()), tankNestTool(opts.assaultInterrupted ?? opts.interrupted), demolisherTool(opts.interrupted), boardTool(chatOrDeath(opts.interrupted)), dropTool(chatOrDeath(opts.interrupted)),
    railTool(chatOrDeath(opts.interrupted)),
    artilleryAimTool(chatOrDeath(opts.interrupted)), keepingOtherLooks(artilleryAutoTool()),
    openPlaybookTool(),
  ].map(nearTarget).map((t) => guardArtillery(t)).map(told).map((t) => notAgain(t)));
}
