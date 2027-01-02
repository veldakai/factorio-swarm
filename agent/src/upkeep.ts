// Fuel upkeep, a routine rung between model steps: the driver keeps an estimate of the fuel of every burner machine the agent
// looked at (what the look showed, less the burning since) and, when one falls under a floor and coal can be had, runs the
// refuel round itself, taking coal from a remembered coal chest first when the bag is short. The model is told in one line.
// It is visible play (walk, open, insert, hover), never runs while a window is open, and is capped per game time and per run.
// Also: watch rounds (a look-only tour of the machines of a sustained working goal, so its window is sampled), plate collection from
// full furnaces, and supply(), the final sequence's version of the same supply. A failure is reported to the model, never thrown.
// State lives in this object: a new process starts with fresh caps.
import { Memory } from '../../rig/src/memory.ts';
import { placeOf } from './stand-on.ts';
import { withThreatsReminder } from './threats-tool.ts';
import { HELD_BACK, LEASH_TILES } from './trips.ts';
import { ANSWERED_MS, NO_POWER, POSITION_FRESH_MS, type Board, type FuelFact, type Removal, type ShortageBox } from './board.ts';
export { NO_POWER };
import { loadsOf } from './carry.ts';
import { codedHands, offLimits, type GuardedHands } from './hands-guard.ts';
import { Cancelled } from '../../rig/src/cancel.ts';
import { refuelRound, type RefuelHands } from '../../rig/src/routines/refuel.ts';
import type { Hovered, Pos } from '../../rig/src/senses.ts';
import { coveringPole, feedKind, powerFeeds, type PowerFeed } from '../../rig/src/power-feed.ts';
import { protos } from '../../rig/src/build.ts';
import { buildHands } from './hands-guard.ts';
import { BELTS, brokenFeeds, dropSeen, fedState, fedToCheck, brokenPart, emptyCause, fuelWay, gone, isFuel, mended, markFed, noteDry, fuelBesidesCoal, rememberedNear, suppliedByInserter, unfed, coalSupply, FED_DRY_TICKS, type BrokenPart, type FuelWay } from '../../rig/src/fed.ts';
import type { PlantFacts, PowerWindow } from '../../rig/src/senses.ts';
import { isOutpost, overText, powerText, SHORT_NOW, stuck, SLOW_LOOK_MS, standing, standText, wasteText } from './power-forecast.ts';
import { underAttack } from '../../rig/src/routines/repair-area.ts';
import { estimateFuel, rememberedBurners, coalChests, coalPatches, feedsMachine, refillChests, refillNote, takeCoalFromChests, COAL_FEED_KEEP, boilerRate, boilerTarget, lastsSeconds, BOILER, BOILER_LASTS_SECONDS, BOILER_STACK, FURNACE_OUTPUTS, HALF_STACK, type Burn, type FuelEstimate, type Machine, type RefuelOptions, type RefuelResult } from '../../rig/src/routines/refuel.ts';

/** The reason a step is stopped with when an urgent order waits (turn.ts): what it left undone stays due. */
export const ORDER_STOP = new Cancelled('takeover');
/** A round starts when a machine is estimated to have under this many seconds of fuel. */
export const FLOOR_SECONDS = 120;
/** A round visits the machines under this many seconds, so the walk is spent on a fuller fill. */
export const VISIT_SECONDS = 300;
/** Fuel items each machine should hold afterwards: at least 10 minutes of burning (a burner drill burns about 2.2 coal a minute). */
export const UPKEEP_TARGET = 25;
/** At most one upkeep round per this many game ticks (300 s). */
export const GAP_TICKS = 18000;
/** After an attempt that found no coal, or a round that was short of coal or could not reach a machine, the next may come after this many ticks (90 s), up to MAX_QUICK per run; else the gap above. */
export const QUICK_GAP_TICKS = 5400;
export const MAX_QUICK = 12;
/** A chest a coal drill fills that nobody looked into is reckoned to hold MIN_FILL for this many machines; so much coal at hand also ends the wait after idle rounds. */
export const FEW_MACHINES = 3;
/** After a round that moved nothing the wait doubles with each further one, up to this many ticks (30 min). Coal that comes to hand ends it, looked for every QUICK_GAP_TICKS. */
export const MAX_IDLE_GAP_TICKS = 30 * 3600;
/** The line that fuel is missing names this many machines. */
const NAMED_MACHINES = 8;
/** A boiler is the first machine fuelled: when its fuel runs out within this many seconds it is fuelled in the next upkeep slot, whatever the gap or the build in hand. */
export const BOILER_SOON_SECONDS = 180;
/** A starved plant (boilers with under BOILER_SOON_SECONDS of fuel) is this wide, gets this much coal or solid fuel per empty boiler, and is one agent's whatever the distance. */
export const PLANT_TILES = 150, STARVED_COAL = 15, STARVED_SOLID = 5;
/** The one it fell to keeps it this long after asking; one that does not ask is waited for this long; one that refused is passed over this long; the record is forgotten after this long. */
export const STARVED_HOLD_MS = 5 * 60_000, STARVED_SILENT_MS = 60_000, STARVED_PASSED_MS = 3 * 60_000, STARVED_KEEP_MS = 15 * 60_000;
/** After a visit that found no fuel known anywhere nobody is sent for this long, unless somebody has fuel. */
export const STARVED_EMPTY_MS = 10 * 60_000;
/** While all power is out and the boiler lies beyond the leash, the agent hears it again after this many ticks (10 min). */
export const BLACKOUT_AGAIN_TICKS = 10 * 3600;
/** That a plant needs a belt is said once in this time. */
export const HAND_FED_SAY_MS = 3600_000;
type Starved = Pos & { since: number; last: number; asked: Record<string, number>; /** agent -> passed over until */ passed: Record<string, number>; by?: string; until?: number; said?: number; none?: number; /** boilers seen empty, and the tick of the look */ dry?: Record<string, Pos & { tick: number }> };
/** What the record of starved plants reads of the board's page. */
type CrewPage = { starved?: Starved[]; where?: Record<string, Pos & { alive: boolean; at: number; fightingAt?: number }>; strikes?: { by: string; left?: boolean; seen: number }[] };
/** The purpose of the board claim that makes one agent the boiler's fuel carrier. */
const BOILER_CLAIM = 'fuelling the boiler';
/** A measured burn rate is believed this long (game ticks); a change in the electric machines known ends it sooner. */
const MEASURED_TICKS = 10 * 3600;
/** When hand-fuelling cannot keep up with the boiler, one trip per this many ticks. */
const FEED_GAP_TICKS = 5 * 3600;
/** What a boiler burns at full load. */
const BOILER_WATTS = 1.8e6;
/** A boiler that runs dry within this many seconds is fuelled whatever the fill. */
export const BOILER_DRY_SECONDS = 90;
/** That a boiler is dry is said only from a look this young; an older one is only a reason to look again. */
export const FRESH_SECONDS = 10;
/** A boiler seen dry while fuel lies before its inserter (just built, say) gets this long to be filled before anything is said. */
export const FILL_TICKS = 3600;
/** A boiler reckoned dry that nobody gets to see is told as such after so many failed looks, or this long after the first. */
export const UNSEEN_LOOKS = 2;
export const UNSEEN_TICKS = 3600;
/** Otherwise a trip adds at least this many coal (and the boiler holds under half a slot). */
export const MIN_FILL = 10;
/** A trip is due while the boiler still holds this many seconds of coal at the measured rate (a trip takes about 40 s plus the fetch). */
export const TRIP_LEAD_SECONDS = 150;
/** A feed chest that does not keep the boiler fed is not believed for this long. */
export const FEED_DOUBT_TICKS = 10 * 3600;
/** Two looks this far apart (seconds) show whether the boiler's coal falls. */
export const FALL_LOOKS_SECONDS = 30;
/** A boiler that a belt is known to feed is looked at (not fuelled) when nobody has for this long. */
export const BELT_LOOK_TICKS = 10 * 3600;
/** Fed on two looks this far apart (and on every look between): the belt is proven, and the boiler needs no walk without a sign. */
export const BELT_PROVE_TICKS = 10 * 3600;
/** An agent this near a belt-fed boiler anyway looks, when nobody has for BELT_LOOK_TICKS. */
export const BELT_PASS_TILES = 30;
/** An unproven boiler reckoned to be empty is looked at from this near. */
export const BELT_UNPROVEN_TILES = 120;
/** One visit looks at every boiler this near the one it was made for. */
export const BELT_VISIT_TILES = 32;
/** A sign of an outage (a destroyed or jammed belt, a coal drill out of ore) counts this long, and asks for a look this often. */
export const SIGN_TICKS = 10 * 3600;
export const SIGN_LOOK_TICKS = 2 * 3600;
/** A belt jam this near a boiler is a sign for it. */
export const SIGN_TILES = 20;
/** A destroyed belt, inserter or drill not known to carry the boilers' coal (rig/src/fed.ts) is a sign only this near one. */
export const SIGN_UNKNOWN_TILES = 40;
/** While the power is known to be good, a sign waits this long for the belt to be repaired. */
export const SIGN_WAIT_TICKS = 4 * 3600;
/** A belt look that saw no boiler at all is not made again by this agent for this long. */
export const FAILED_LOOK_TICKS = 5 * 3600;
/** A sighting of low or no power is passed on while the look that showed it is this young. */
export const DARK_LOOK_TICKS = 2 * 3600;
/** A power shortage is one episode for the team: it ends when nobody has seen a dark machine for this long. */
export const SHORTAGE_END_TICKS = 5 * 3600;
/** How long what a pole's window listed is trusted before the pole is clicked again. */
export const FEED_KEEP_TICKS = 2 * 3600;
/** In an episode one agent looks at the boilers, then nobody for this long. */
export const SHORTAGE_LOOK_TICKS = 10 * 3600;
/** The agents' clients differ by a few ticks: only a record further ahead than this is from a game left for an older save. */
export const SKEW_TICKS = 3600;
/** After a look that found every boiler fuelled, a worsening allows one more look at once, at most one per this long. */
export const EXTRA_LOOK_TICKS = 3 * 3600;
/** A no_power machine that no pole reaches, or with a working electric one this near (seen no more than 30 s earlier), lacks a pole: no plant shortage. */
export const BESIDE_TILES = 10;
export const ALL_FED_LINE = 'all boilers have fuel but machines lack power: the plant is too small or a pole is missing';
/** A belt-fed boiler nobody has looked at for this long is looked at by the nearest agent from any distance: proven, and not yet proven. */
export const BELT_ANY_TICKS = 60 * 3600;
/** The hourly look is one walk for the whole team in this long. */
export const HOURLY_MARK_TICKS = 2 * 3600;
export const BELT_UNPROVEN_ANY_TICKS = 20 * 3600;
/** A job is left to a living teammate that is this much nearer to it; beyond FAR_JOB_TILES to any nearer one. */
export const NEARER_TILES = 100;
export const FAR_JOB_TILES = 250;
/** A job left to a teammate that nobody took for this long is done after all. */
export const YIELD_TICKS = 2 * 3600;
/** The time a job was first left to a teammate is kept across gaps between steps up to this long. */
export const YIELD_KEEP_TICKS = 10 * 3600;
/** A watch round looks only at machines this near. */
export const WATCH_TILES = 150;
/** Two hand fills of a belt-fed boiler within this time: the belt is reported. */
export const BELT_DOUBT_TICKS = 20 * 3600;
/** An inserter keeps the fuel slot of a boiler at 5 coal (measured live, Factorio 2.1.25); a boiler above that falls whatever the inserter does. */
export const FED_HOLD = 6;
/** A feed seen working (its chest falling, or its inserter waiting for room in the boiler) is believed to hold the boiler for this long after that look. */
export const FED_PROOF_TICKS = 2 * 3600;
/** A feed seen to work is looked at on the map again after this long. */
export const FEED_LOOK_TICKS = 15 * 3600;
/** A chest feed that no look has checked for this long over FEED_LOOK_TICKS is not believed. */
const FEED_LATE_TICKS = 2 * 3600;
// An inserter does not feed a boiler that holds more than 5, so a boiler just hand-filled falls until the inserter takes over: only an observed feed (the proof) may stop the nearly-dry hand-feed.
/** The feed chest of a boiler is served when it is reckoned under this many coal; a trip brings up to FEED_CHEST_FILL. */
export const FEED_CHEST_LOW = 100;
export const FEED_CHEST_FILL = 400;
/** The board hears the advice to build a feed once per 10 minutes. */
export const ADVICE_TICKS = 10 * 3600;
/** The model hears it in the line of a boiler trip once per 3 minutes, while a full slot lasts under ADVICE_SLOT_SECONDS and no feed pair is remembered. */
export const ADVICE_MODEL_TICKS = 3 * 3600;
export const ADVICE_SLOT_SECONDS = 300;
/** From this many hand-fed furnaces and drills on, a fuel round says that a coal belt ends the walking (at most once per ADVICE_TICKS). */
export const HAND_FED_MANY = 8;
const DRY_LINE_TICKS = 3 * 3600; // the no-water line for a boiler is said once per 3 minutes
/** Boiler attempts (fuelled or short of coal) without a successful fill. */
export const MAX_BOILER_TRIES = 40;
const BOILER_LASTS_MIN = BOILER_LASTS_SECONDS / 60;
/** A pole this near (and on the screen: fewer tiles up and down) is clicked for the look at the power; nobody walks to one. */
export const POLE_TILES = 12, POLE_TILES_UP = 7;
/** Satisfaction under this is a shortage, and so is production at its maximum with demand above it. */
export const POWER_SHORT = 0.98;
/** A network with nothing producing and less demand than this is a stray piece of line, not the plant. */
const STRAY_WATTS = 5e4;
export const powerShort = (w: PowerWindow): boolean => (w.max > 0 || w.demand >= STRAY_WATTS) && w.demand > 0 && (w.satisfaction < POWER_SHORT || (w.output >= 0.99 * w.max && w.demand > 1.01 * w.max));
/** A network that neither makes nor asks for this much is no reason to look at the power plants. */
const PLANT_WATTS = 1e6;
/** A game day where the sun does not set. */
const DAY_TICKS = 25000;
/** An inserter at a boiler is this near its centre. */
const HALF_ROW = 4;
/** This near to a boiler nobody walks to it (REACH of refuel_round). */
const AT_BOILER = 6;
/** An attack holds a trip to a boiler back this long; asked again later than HELD_KEEP_MS it is another wait. */
export const HELD_MS = 60_000;
const HELD_KEEP_MS = 5 * 60_000;
/** A coal drill (the source of all fuel) is visited while it has under this many seconds, and triggers at twice the floor. */
export const FEEDER_VISIT_SECONDS = 900;
export const MAX_ROUNDS = 20;
/** A machine reported unreachable twice in a row is skipped for 10 game minutes. */
export const SKIP_TICKS = 36000;
/** A boiler with no water this long (2 min) while another works is offered as a tidy job. */
export const TIDY_TICKS = 7200;
/** Notes that coal is missing, per run. */
export const MAX_NOTES = 10;
export const MAX_SECONDS = 60;
/** Watch rounds: at most one per 40 s of game time, 30 per run. */
export const WATCH_GAP_TICKS = 2400;
export const MAX_WATCH = 30;
/** A hand-fed furnace or burner drill further than this (tiles) waits until the agent is near or has nothing else to do. */
export const FAR_TILES = 60;
/** The model hears which far machines wait once per 10 minutes. */
export const WAITING_TICKS = 10 * 3600;
/** The reason the refuel round gives for a machine it arrived at and did not find. */
const GONE = 'nothing there any more';
/** Wall seconds of the final supply (chest walk and round together). */
export const FINAL_SECONDS = 240;
/** One screen round the character, in tiles each way: what can be hovered without a walk. */
export const NEAR_X = 24, NEAR_Y = 13;
/** Hovers of supplied machines per upkeep step, and the least game time between two of one machine. */
export const MAX_FEED_LOOKS = 4;

type Result<T = object> = ({ ok: true } & T) | { ok: false; reason: string };
/** What upkeep uses of the body: the same primitives and looks the model's tools use. */
export type UpkeepHands = {
  /** A window (inventory, machine, map) is open: the model is using it. */
  guiOpen(): Promise<boolean>;
  position(): Promise<Pos>;
  /** Coal in the bag as the inventory shows it. */
  carried(item: string): Promise<number | null>;
  walkTo(p: Pos, reach: number, timeoutMs?: number): Promise<Result>;
  /** The item the hand (cursor) holds, or null. Taking or inserting puts it back: that is "hand cleared". */
  cursor(): Promise<string | null>;
  takeFrom(e: Machine, item: string): Promise<Result<{ taken: Record<string, number> }>>;
  /** Puts n items back into slot 1 of a chest (what its goal keeps). */
  putBack?(e: Machine, item: string, n: number): Promise<Result>;
  /** Gives whole bag stacks back to a chest, up to n in all (Ctrl+click in the bag with the chest window open). */
  putStacks?(e: Machine, item: string, n: number, /** It came out of this chest a moment ago: it goes back whatever the chest feeds. */ back?: boolean): Promise<Result<{ moved: number }>>;
  /** Empties the hand. */
  clearCursor?(): Promise<unknown>;
  /** Hovers an entity again (a chest just taken from), so its fact is fresh and not stale. */
  look?(e: Machine): Promise<void>;
  /** Looks at an entity on the map, without walking; false: it could not be seen there. */
  mapLook?(e: Machine): Promise<boolean>;
  /** The refuel round for these machines (reserve 0: the machines come first). */
  round(o: { machines: Machine[]; priority?: Machine[]; target: number; maxSeconds: number; signal?: AbortSignal; lookOnly?: boolean; collect?: RefuelOptions['collect']; leave?: RefuelOptions['leave'] }): Promise<RefuelResult>;
  /** No fight here: nothing to do with power is begun in one. */
  calm?(at?: Pos): Promise<boolean>;
  /** The nearest electric pole within POLE_TILES, if any. */
  pole?(): Promise<(Machine & { network?: number }) | undefined>;
  /** A power icon over a machine on screen, for when no pole is near. */
  powerIcon?(): Promise<{ network: number; dead: boolean } | undefined>;
  /** Clicks the pole, reads its window and closes it; undefined when no window came up. plant: asked meanwhile whether to look at the power plants too. */
  powerLook?(pole: Machine, plant?: (w: PowerWindow) => Promise<boolean>): Promise<PowerWindow | undefined>;
  /** The pole on screen whose supply square covers this machine; none when the machine is not in view. */
  poleOver?(machine: Machine): Promise<Machine | undefined>;
  /** What feeds the network of each machine, as its pole's electricity window lists it (power-feed.ts): asked only after powerLook opened it. */
  powerFeeds?(machines: Machine[]): Promise<(PowerFeed | null)[]>;
  /** Looks at the screen anew. */
  screen?(): Promise<unknown>;
  /** Hovers the belt tile: whether fuel lies on it. */
  beltCoal?(belt: Machine): Promise<boolean | undefined>;
  /** The inventory or the hover facts changed under Memory's feet. */
  changed(kind: string): void;
};
/** Upkeep's hands over the Player and its looks. Only guarded hands (agent/src/hands-guard.ts) are accepted: every fuel, collect and take is checked. */
export function upkeepHandsOf(hIn: GuardedHands): UpkeepHands {
  const h = codedHands(hIn); // what it does to others' builds is recorded as coded
  return {
    guiOpen: async () => (await h.self()).opened !== 'none',
    position: async () => (await h.self()).position,
    carried: async (item) => { const inv = await h.looks.inventory({ refresh: true }); return inv.ok ? inv.value.filter((i) => i.name === item).reduce((s, i) => s + i.count, 0) : null; },
    cursor: async () => (await h.self()).cursor?.name ?? null,
    walkTo: (p, reach, ms) => h.walkTo(p, reach, ms),
    takeFrom: async (e, item) => (offLimits(h, e.position) ? { ok: false as const, reason: 'off limits to you (refused before): skipped' } : h.takeFrom(e, item)),
    // putInSlot with an item takes the whole stack into the hand and puts n: the rest goes back to the bag with the hand cleared.
    // a coal drill keeps its coal in the fuel slot
    putBack: async (e, item, n) => { const r = await h.putInSlot(e, /drill$/.test(e.name) ? 'fuel' : 'contents', 1, { item, n, mixed: true }); await h.clearCursor().catch(() => {}); return r; },
    putStacks: (e, item, n, back) => (back ? h.stashInto(e, item, n, { mixed: true }) : h.stashInto(e, item, n)),
    clearCursor: () => h.clearCursor(),
    round: (r) => refuelRound(h as unknown as RefuelHands, { reserve: 0, ...r, machines: r.machines.filter((m) => !offLimits(h, m.position)) }),
    look: async (e) => { await h.looks.at({ name: e.name, position: e.position }, { refresh: true }); },
    mapLook: async (e) => (await h.looks.atOnMap({ name: e.name, position: e.position })).ok,
    changed: (k) => h.looks.changed(k),
    calm: async (at) => !underAttack(await h.looks.combat(), at ? [at] : []),
    pole: () => h.looks.powerPole(POLE_TILES, POLE_TILES_UP),
    powerIcon: () => h.looks.powerIcon(POLE_TILES, POLE_TILES_UP),
    powerLook: (pole, plant) => h.looks.power(pole, plant),
    poleOver: async (m) => {
      const a = await h.looks.around({ refresh: true });
      if (!a.ok) return undefined;
      const names = [...new Set(a.value.entities.filter((e) => e.type === 'electric-pole').map((e) => e.name))];
      return names.length ? coveringPole(a.value.entities, await protos(buildHands(hIn).bridge, names), m) : undefined;
    },
    powerFeeds: async (list) => { const b = buildHands(hIn); return powerFeeds(b.bridge, b.name, list); },
    screen: () => h.looks.around({ refresh: true }),
    beltCoal: async (belt) => {
      const seen = await h.looks.at({ name: belt.name, position: belt.position }, { refresh: true });
      return seen.ok ? !!seen.value.contents?.some((i) => isFuel(i.name)) : undefined;
    },
  };
}
/** What a team adds to the boiler job: exactly one agent goes, the others read what it did. */
export type BoilerTeam = {
  name?: string;
  /** Takes the job (false: a teammate holds it, or fuelled it lately and it lasts). Atomic between agents. */
  claim(b: Machine, p: { runsDryInSeconds: number; /** the trip is to the feed chest: a post that the boiler was fuelled does not count */ chest?: boolean }): Promise<boolean>;
  /** A plant at this place is starved: true when it falls to this agent, the nearest one alive and neither in a fight nor in a laser strike; 'none': no fuel was found and this agent has none, nobody goes. */
  starved?(plant: Pos, me: Pos, fuel?: boolean): Promise<boolean | 'none'>;
  /** A visit found no fuel known anywhere. */
  noFuel?(plant: Pos): Promise<void>;
  /** Boilers seen empty; wereDry: those not yet seen with fuel again. */
  ranDry?(boilers: { position: Pos; tick: number }[]): Promise<void>;
  wereDry?(): Promise<{ position: Pos; tick: number }[]>;
  /** A belt with fuel on it feeds this one again: nothing to say. */
  beltFeeds?(boiler: Pos): Promise<void>;
  /** The one it fell to cannot do it: the next nearest is asked. */
  passStarved?(plant: Pos): Promise<void>;
  /** A starved boiler was seen with fuel again, fed by hand: the team hears once that the plant needs a belt. */
  needsBelt?(plant: Pos, tick: number): Promise<void>;
  /** true: a teammate has said the same lately. The result: lets the claim go and tells the others once (fuelled: what it holds and how long; short: the coal that is missing). */
  report(b: Machine, r: { coal: number; lastsMinutes: number } | { short: { runsDryInSeconds: number; /** What is to be done about it. */ wanted: string; /** Nobody saw it: why the look failed. */ unseen?: string } } | { chestCoal: number }): Promise<boolean | void>;
  /** The step ended without a report (it threw): lets the claim go. */
  release?(b: Machine): Promise<void>;
  /** Where the living teammates with a fresh position are. */
  places?(): Promise<Pos[]>;
  /** The team's last look at each boiler. */
  looks?(): Promise<{ position: Pos; coal: number; tick: number; fedSince?: number; rose?: number }[]>;
  /** An owner's NOW order is open for this agent. */
  ordered?(): Promise<boolean>;
  /**
   * The oldest open sign that the coal for these boilers stopped. One stays open SIGN_TICKS, and longer until somebody walked for it.
   * far: only a belt that may be the coal belt, far off (belongs: coalSupply). torn: a lost part of the coal path is among them.
   */
  sign?(boilers: Pos[], tick: number, belongs?: (lost: Machine) => boolean | 'anywhere' | undefined): Promise<{ tick: number; far?: boolean; torn?: boolean } | undefined>;
  /** A part destroyed and not yet replaced that belongs to the fuel's way (belongs: true), however long ago. */
  lost?(belongs: (lost: Machine) => unknown): Promise<(Machine & { tick: number }) | undefined>;
  /** When anybody last saw a whole group with coal (signs up to then are settled), last looked for a sign, and when to look again. */
  signs?(tick: number): Promise<SignMarks>;
  /** 'walked' ends an 'again'. */
  signsMark?(what: keyof SignMarks, tick: number): Promise<void>;
  /** What a look saw. holds: words for fuel that lasts or comes by itself; they take back the boiler-dry line of any agent.
   * With fuel that does not last a dry line turns into a low one; broken: asked then for what is known to be broken in its feed. true: a line stands and nothing is known to be broken. */
  looked?(b: Machine, coal: number, tick: number, holds?: string, broken?: () => Promise<string | undefined>): Promise<boolean | void>;
  /** Takes the team's mark for an hourly look; false: somebody took it under HOURLY_MARK_TICKS ago. */
  takeHourly?(tick: number): Promise<boolean>;
  /** The team's power shortage record, changed atomically. */
  shortage?<T>(f: (box: ShortageBox) => T): Promise<T>;
  /** The team's look at the power (the rules are in board.ts). */
  power?: Pick<Board, 'powerDue' | 'powerSeen' | 'powerAlarm' | 'powerTake' | 'powerDone'> & Partial<Pick<Board, 'plantDue' | 'plantSeen'>>;
  /** One line to the others. */
  say?(text: string, tick: number, quiet?: boolean): Promise<void>;
  /** One line to the others, said once per 10 minutes per boiler (the plant burns more than hand-fuelling can supply). */
  advise?(b: Machine, text: string): Promise<void>;
};
type SignMarks = NonNullable<ShortageBox['signMarks']>;
/** An open loss that may stop a belt. */
const ofFeed = (l: { done?: unknown; kind: string }) => !l.done && /^(transport-belt|underground-belt|splitter|mining-drill|inserter)$/.test(l.kind);
/** The board's version of BoilerTeam: an area claim round the boiler is the one-agent lock, a message to all is the report. */
export function boardBoilerTeam(board: Pick<Board, 'claimArea' | 'release' | 'message' | 'list'> & Partial<Pick<Board, 'time' | 'teamPlaces' | 'boilerLook' | 'boilerLine' | 'boilerLooks' | 'plantDue' | 'plantSeen' | 'shortage' | 'orders' | 'losses' | 'powerDue' | 'powerSeen' | 'powerAlarm' | 'powerTake' | 'powerDone'>>, agent: string, tick: () => Promise<number>): BoilerTeam {
  const held = new Map<string, string>(); // boiler -> claim id
  const fresh = new Map<string, number>(); // boiler -> tick up to which a teammate's fuelling lasts
  const advised = new Map<string, number>();
  let since = 0;
  // The team's marks are a field on the board, not messages: the model reads those. Without a board that keeps one, this agent's own.
  const own: ShortageBox = {};
  /** Reads and changes the record of the starved plant at this place, under the board's lock. */
  const record = <T>(box: ShortageBox, plant: Pos, f: (r: Starved, page: CrewPage, now: number) => T): T => {
    const page = box as CrewPage, now = board.time?.() ?? Date.now();
    page.starved = (page.starved ?? []).filter((r) => now - r.last < Math.max(STARVED_KEEP_MS, HAND_FED_SAY_MS));
    let r = page.starved.find((r) => dist(r, plant) <= PLANT_TILES);
    if (r && now - r.last >= STARVED_KEEP_MS) Object.assign(r, { since: now, asked: {}, passed: {}, by: undefined, none: undefined });
    if (!r) page.starved.push(r = { x: plant.x, y: plant.y, since: now, last: now, asked: {}, passed: {} });
    return f(r, page, now);
  };
  const starvedAt = <T>(plant: Pos, f: (r: Starved, page: CrewPage, now: number) => T): Promise<T> => board.shortage!((box) => record(box, plant, f));
  const crew = new Set([agent]); // the agents met on the record: their orders are read before it is opened
  const noted = new Map<string, { tick: number; at: number }>(); // boiler -> the empty look written last, and when
  const marked = async <T>(f: (m: SignMarks) => T): Promise<T> => (board.shortage ? board.shortage((box) => f((box.signMarks ??= {}))) : f((own.signMarks ??= {})));
  /** The marks as of t: one further ahead comes from a game left for an older save. */
  const marksAt = (t: number): Promise<SignMarks> => marked((m) => {
    const past = (x?: number, ahead = 0) => (x !== undefined && x <= t + ahead + SKEW_TICKS ? x : undefined);
    return { cleared: past(m.cleared), walked: past(m.walked), again: past(m.again, SIGN_WAIT_TICKS), hourly: past(m.hourly, HOURLY_MARK_TICKS) };
  });
  const key = (b: { position: Pos }) => `${b.position.x},${b.position.y}`;
  const read = async () => {
    const l = await board.list(agent, since);
    for (const m of l.messages) {
      since = Math.max(since, m.id);
      const f = /^boiler-fuelled (-?[\d.]+),(-?[\d.]+) coal=\d+ lasts=([\d.]+) min/.exec(m.text);
      if (f && m.tick !== null) fresh.set(`${f[1]},${f[2]}`, m.tick + Number(f[3]) * 3600);
    }
  };
  return {
    places: async () => (await board.teamPlaces?.(agent)) ?? [],
    looks: async () => (await board.boilerLooks?.(await tick())) ?? [],
    looked: async (b, coal, t, holds, broken) => {
      const line = await board.boilerLook?.(b.position, coal, t);
      if (!line) return false;
      if (holds) { await board.boilerLine!(agent, 'fed', b.position, `a look shows ${holds}`, t); return false; }
      const why = coal > 0 ? await broken?.() : undefined;
      if (line.ended || (why && !line.text.includes(why))) await board.boilerLine!(agent, 'low', b.position, `a look shows fuel in it (${Math.round(coal)} coal), which does not last; ${why ? `${why}. Until then bring fuel by hand` : line.text.replace(/^[^;]*; /, '')}`, t);
      return !why;
    },
    ordered: async () => ((await board.orders?.(agent))?.length ?? 0) > 0,
    ...(board.powerDue ? { power: { plantDue: board.plantDue?.bind(board), plantSeen: board.plantSeen?.bind(board), powerDue: board.powerDue.bind(board), powerSeen: board.powerSeen!.bind(board), powerAlarm: board.powerAlarm!.bind(board), powerTake: board.powerTake!.bind(board), powerDone: board.powerDone!.bind(board) } } : {}),
    signs: marksAt,
    takeHourly: (t) => marked((m) => {
      if (m.hourly !== undefined && Math.abs(t - m.hourly) < HOURLY_MARK_TICKS) return false;
      m.hourly = t;
      return true;
    }),
    signsMark: async (what, t) => { await marked((m) => { m[what] = t; if (what === 'walked') delete m.again; }); },
    sign: async (boilers, t, belongs) => {
      const within = (p: Pos, r: number) => boilers.some((b) => dist(b, p) <= r);
      const near = (p: Pos) => within(p, SIGN_TILES);
      /** A lost part as a sign, if it is one: far when only 'anywhere' speaks for it, torn when it is or may be of the coal path. */
      const asSign = (l: { name: string; x: number; y: number; tick: number }): { tick: number; far: boolean; torn: boolean }[] => {
        const b = belongs?.({ name: l.name, position: { x: l.x, y: l.y } });
        if (b === false) return [];
        if (b === true) return [{ tick: l.tick, far: false, torn: true }];
        const close = within(l, SIGN_UNKNOWN_TILES);
        return close || b === 'anywhere' ? [{ tick: l.tick, far: !close, torn: true }] : [];
      };
      const lost = (await board.losses?.(agent, (book) => book.list.filter(ofFeed).flatMap(asSign))) ?? [];
      const jams = (await board.list(agent)).messages.flatMap((m) => {
        const f = /^Belt jam at (-?[\d.]+), (-?[\d.]+): .* stands there/.exec(m.text);
        return f && m.tick !== null && (/\bboiler\b/.test(m.text) || near({ x: Number(f[1]), y: Number(f[2]) })) ? [{ tick: m.tick, far: false, torn: false }] : [];
      });
      const { cleared, walked, again } = await marksAt(t);
      // A near sign nobody walked for does not lapse; nor does one that was open at a look which is to be made again.
      const open = [...lost, ...jams].filter((s) => s.tick <= t + SKEW_TICKS && s.tick > (cleared ?? -Infinity)
        && (t - s.tick < SIGN_TICKS || (!s.far && (s.tick > (walked ?? -Infinity) || (again !== undefined && s.tick > again - SIGN_WAIT_TICKS - SIGN_TICKS)))));
      const close = open.filter((s) => !s.far), counted = close.length ? close : open;
      return counted.length ? { tick: Math.min(...counted.map((s) => s.tick)), far: !close.length, torn: counted.some((s) => s.torn) } : undefined;
    },
    lost: async (belongs) => {
      const l = await board.losses?.(agent, (book) => book.list.filter(ofFeed).find((x) => belongs({ name: x.name, position: { x: x.x, y: x.y } }) === true));
      return l && { name: l.name, position: { x: l.x, y: l.y }, tick: l.tick };
    },
    name: agent,
    ...(board.shortage ? { shortage: <T>(f: (box: ShortageBox) => T) => board.shortage!(f) } : {}),
    say: async (text, t, quiet) => { await board.message(agent, 'all', text, t, quiet); },
    ...(board.shortage ? {
      starved: async (plant: Pos, me: Pos, fuel?: boolean) => {
        const orders = new Map<string, boolean>();
        const read = async () => { for (const n of crew) if (!orders.has(n)) orders.set(n, ((await board.orders?.(n))?.length ?? 0) > 0); };
        const choose = (again: boolean) => starvedAt(plant, (r, page, now): boolean | 'none' | undefined => {
        const met = Object.keys(page.where ?? {}).filter((n) => !crew.has(n));
        for (const n of met) crew.add(n);
        if (met.length && again) return undefined; // their orders first
        r.last = now;
        r.asked[agent] = now;
        const striking = (n: string) => !!page.strikes?.some((k) => k.by === n && !k.left && now - k.seen < STARVED_SILENT_MS);
        const living = Object.entries(page.where ?? {}).filter(([n, w]) => n !== agent && w.alive && now - w.at <= POSITION_FRESH_MS);
        const kept = striking(agent) && living.length > 0; // a strike is left only by the one alive here
        if (now < (r.none ?? 0)) { // nobody had fuel: only one that has some goes
          if (!fuel) return 'none';
          if (kept) return false;
          if (r.by && r.by !== agent && now < r.until!) return false; // another with fuel is on it
          r.by = agent; r.until = now + STARVED_HOLD_MS; delete r.none;
          return true;
        }
        // not fed within the hold: the next one
        if (r.by && now >= r.until!) { r.passed[r.by] = now + STARVED_KEEP_MS; delete r.by; }
        const free = living.filter(([n, w]) => !(w.fightingAt !== undefined && now - w.fightingAt < ANSWERED_MS) && !striking(n)).map(([name, w]) => ({ name, far: dist(w, plant) }));
        const self = page.where?.[agent];
        if (!kept && !(self?.fightingAt !== undefined && now - self.fightingAt < ANSWERED_MS)) free.push({ name: agent, far: dist(me, plant) });
        const passed = (n: string) => now < (r.passed[n] ?? 0);
        if (free.length && free.every((c) => passed(c.name))) r.passed = {}; // all refused: from the nearest again
        const able = free.filter((c) => !passed(c.name)).sort((a, b) => a.far - b.far || a.name.localeCompare(b.name));
        const heard = able.filter((c) => c.name === agent || now - (r.asked[c.name] ?? r.since) < STARVED_SILENT_MS);
        // one with an open order only when every one that could go has one
        const unordered = heard.find((c) => !orders.get(c.name));
        if (r.by && able.some((c) => c.name === r.by) && !(unordered && orders.get(r.by))) return r.by === agent;
        if ((unordered ?? heard[0])?.name !== agent) return false;
        r.by = agent;
        r.until = now + STARVED_HOLD_MS;
        return true;
        });
        await read();
        const first = await choose(true);
        if (first !== undefined) return first;
        await read();
        return (await choose(false))!;
      },
      passStarved: (plant: Pos) => starvedAt(plant, (r, _, now) => { r.passed[agent] = now + STARVED_PASSED_MS; if (r.by === agent) delete r.by; }),
      noFuel: (plant: Pos) => starvedAt(plant, (r, _, now) => { r.last = now; r.none = now + STARVED_EMPTY_MS; r.until = now; }),
      ranDry: async (boilers: { position: Pos; tick: number }[]) => {
        // one write for all of them, and none for looks written before (again now and then, so the record is not forgotten)
        const at = board.time?.() ?? Date.now();
        const news = boilers.filter((b) => { const n = noted.get(key(b)); return !n || n.tick !== b.tick || at - n.at >= STARVED_KEEP_MS / 2; });
        if (!news.length) return;
        await board.shortage!((box) => { for (const b of news) record(box, b.position, (r, _, now) => { r.last = now; const d = (r.dry ??= {}); d[key(b)] = { x: b.position.x, y: b.position.y, tick: Math.max(b.tick, d[key(b)]?.tick ?? 0) }; }); });
        for (const b of news) noted.set(key(b), { tick: b.tick, at });
      },
      wereDry: () => board.shortage!((box) => ((box as CrewPage).starved ?? []).flatMap((r) => Object.values(r.dry ?? {}).map((d) => ({ position: { x: d.x, y: d.y }, tick: d.tick })))),
      beltFeeds: (p: Pos) => starvedAt(p, (r) => { delete r.dry?.[key({ position: p })]; }),
      needsBelt: async (plant: Pos, t: number) => {
        if (await starvedAt(plant, (r, _, now) => {
          delete r.dry; delete r.by; delete r.none; // fed: a new dry spell starts from the nearest
          if (r.said !== undefined && now - r.said < HAND_FED_SAY_MS) return false;
          r.said = r.last = now;
          return true;
        }))
          await board.message(agent, 'all', `The boilers at ${at(plant)} ran out of fuel. This plant is fed by hand: it needs a coal or solid fuel belt.`, t);
      },
    } : {}),
    claim: async (b, p) => {
      await read();
      if (!p.chest && (fresh.get(key(b)) ?? 0) > (await tick()) + BOILER_SOON_SECONDS * 60) return false;
      const r = await board.claimArea(agent, { x1: b.position.x - 2, y1: b.position.y - 2, x2: b.position.x + 2, y2: b.position.y + 2 }, BOILER_CLAIM);
      if (r.ok) { held.set(key(b), r.claim.id); return true; }
      // Refused: a teammate goes only when it holds a fuelling claim here or posted that it fuelled lately. A refusal for any other reason
      // (this agent holds its maximum, or a build claim overlaps) must not leave the boiler dry: go without the claim.
      await read();
      if (!p.chest && (fresh.get(key(b)) ?? 0) > (await tick()) + BOILER_SOON_SECONDS * 60) return false;
      const l = await board.list(agent);
      return !l.claims.some((c) => c.owner !== agent && c.purpose === BOILER_CLAIM && b.position.x >= c.rect.x1 && b.position.x <= c.rect.x2 && b.position.y >= c.rect.y1 && b.position.y <= c.rect.y2);
    },
    release: async (b) => { const id = held.get(key(b)); if (id) { held.delete(key(b)); await board.release(agent, id); } },
    advise: async (b, text) => { const t = await tick(), last = advised.get(key(b)); if (last === undefined || t - last >= ADVICE_TICKS) { advised.set(key(b), t); await board.message(agent, 'all', `boiler-feed ${key(b)}: ${text}`, t); } },
    report: async (b, r) => {
      const id = held.get(key(b));
      let heard = false;
      const t = await tick();
      if ('chestCoal' in r) await board.message(agent, 'all', `feed chest topped up: ${r.chestCoal} coal (boiler ${key(b)})`, t);
      else if ('coal' in r) { await board.boilerLook?.(b.position, r.coal, t); await board.message(agent, 'all', `boiler-fuelled ${key(b)} coal=${r.coal} lasts=${r.lastsMinutes} min`, t); }
      else {
        // One line for the team and dry spell, again after 10 minutes. That it was seen dry is news after one that nobody saw it, and after one that it holds little.
        const { unseen, runsDryInSeconds: secs, wanted } = r.short, in_ = `dry in about ${Math.round(secs)} s`, dry = `boiler-dry ${key(b)}:`;
        const text = `${unseen ? `not seen, reckoned ${secs < 1 ? 'dry' : `to run ${in_}`} (${unseen}): somebody go and look` : secs < 1 ? 'seen dry' : `runs ${in_}`}; ${wanted}`;
        const by = await board.boilerLine?.(agent, 'dry', b.position, text, t, (m) => m.tick !== null && Math.abs(t - m.tick) < ADVICE_TICKS
          && (m.text.startsWith(dry) ? !!unseen || !m.text.startsWith(`${dry} not seen`) : secs >= 1 && m.text.startsWith('boiler-low')));
        heard = by !== undefined && by !== agent;
      }
      if (id) { held.delete(key(b)); await board.release(agent, id); }
      return heard;
    },
  };
}
/** What a team adds to the fuel round: each machine has one walker, and the others reckon from what it saw. */
export type RoundTeam = {
  /** Takes the machines for a round of at most this long; returns those a teammate does not hold. Atomic between agents. */
  claim(machines: Machine[], seconds: number): Promise<Machine[]>;
  /** The round is over (or did not happen): the claims go, and the others hear what each visited machine holds. */
  done(rows: { name: string; position: Pos; fuel: number; status: string }[], tick: number): Promise<void>;
  /** What teammates saw of machines, up to this game tick. */
  facts(tick: number): Promise<FuelFact[]>;
  /** Machines teammates took down. */
  removals?(): Promise<Removal[]>;
  /** The ledger of what is carried by hand (carry.ts). */
  carried?(loads: { name: string; x: number; y: number; item: string; count: number }[], seconds: number): Promise<void>;
};
/** A claim outlasts the round it is for by this much; then it lapses (a dead or stuck agent). */
export const CLAIM_SLACK_SECONDS = 30;
const spot = (name: string, p: Pos) => `${name}@${Math.round(p.x * 10) / 10},${Math.round(p.y * 10) / 10}`;
export function boardRoundTeam(board: Pick<Board, 'claimFuel' | 'endFuel' | 'teamFuel' | 'removals'> & Partial<Pick<Board, 'carried' | 'time'>>, agent: string): RoundTeam {
  return {
    claim: async (machines, seconds) => {
      const mine = new Set(await board.claimFuel(agent, machines.map((m) => spot(m.name, m.position)), (seconds + CLAIM_SLACK_SECONDS) * 1000));
      return machines.filter((m) => mine.has(spot(m.name, m.position)));
    },
    done: (rows, tick) => board.endFuel(agent, rows.map((r) => ({ key: spot(r.name, r.position), name: r.name, x: r.position.x, y: r.position.y, fuel: r.fuel, status: r.status, tick }))),
    facts: (tick) => board.teamFuel(agent, tick),
    removals: () => board.removals(agent),
    carried: async (rows, seconds) => { await board.carried?.(agent, loadsOf(rows, seconds, board.time?.() ?? Date.now())); },
  };
}
export type UpkeepOptions = {
  /** Several agents on one board: fuel rounds are shared. Absent (or a board that fails): this agent walks its own. */
  roundTeam?: RoundTeam;
  memory: Memory;
  /** Several agents on one board: only one fuels a boiler. Absent: this agent alone. */
  boilerTeam?: BoilerTeam;
  tick: () => Promise<number>;
  hands: UpkeepHands;
  burn: Burn;
  floorSeconds?: number;
  visitSeconds?: number;
  gapTicks?: number;
  maxRounds?: number;
  maxNotes?: number;
  target?: number;
  /** Wall seconds one step may use, walking to a chest and the round together. Default 60. */
  maxSeconds?: number;
  /** Wall seconds of the final supply. Default 240. */
  finalSeconds?: number;
  watchGapTicks?: number;
  maxWatch?: number;
  /** An error of the look at the power, which stops nothing. */
  failed?: (e: unknown) => void;
  /** Whether a walk to a boiler has to wait for an attack there, and how to go all the same (trips.ts): with no power at all nothing waits, else HELD_MS at most. */
  trips?: { waits(to: Pos): Promise<boolean>; /** too far, or at a nest: never, also with no power */ beyond?(to: Pos): Promise<boolean>; anyway<T>(work: () => Promise<T>, why?: string): Promise<T>; long?(mine?: boolean): void };
  now?: () => number;
};
/** What a watch round should look at: the machines a sustained working goal names, from Memory. */
export type WatchSpec = { goal: string; entity: string; sustainMinutes: number; machines: Machine[] };
/** What one step did, for the span and the one line to the model. */
export type UpkeepReport = { line: string; ran: boolean; ok: boolean; /** For the trace only: the model is not told. */ quiet?: boolean; /** The round was (also) a watch round: the driver samples the window now. */ watch?: boolean; detail?: unknown; /** Sources (chest positions) whose take was refused: the driver does not offer them again. */ refused?: Pos[] };
export type Upkeep = {
  /** boundary: the model is between tasks or at the first step of one. Mid-task a round waits unless a machine is estimated empty. Default true. */
  /** idle: there is nothing else to do, so far hand-fed machines are walked to as well. */
  /** vital false: the caller has just run vital(). */
  step(o?: { boundary?: boolean; idle?: boolean; signal?: AbortSignal; watch?: WatchSpec; vital?: boolean }): Promise<UpkeepReport | undefined>;
  /** The part that never waits (duties.ts): the look at the power (between tasks only), and the boilers. */
  vital?(o?: { boundary?: boolean; signal?: AbortSignal }): Promise<UpkeepReport | undefined>;
  /** What must not wait, whatever the orders say: before every step and in every wait, ahead of step(). Its line goes to the model. */
  first?(): Promise<string | undefined>;
  /** The body flees: a chat line or an order does not end the step now (turn.ts). */
  fleeing?(): boolean;
  /** What the last step looked at or walked to, duty by duty (duties.ts). */
  did?(): string;
  rounds(): number; notes(): number; watches(): number;
  /** The final sequence's supply: coal from a remembered chest if the bag is short, then a round over every remembered burner machine (or a look-only tour with no coal). */
  supply(o?: { signal?: AbortSignal; skip?: Pos[] }): Promise<UpkeepReport>;
};

const r1 = (n: number) => Math.round(n * 10) / 10;
const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
const at = (p: Pos) => `${r1(p.x)}, ${r1(p.y)}`;
const mins = (s: number) => (s < 90 ? `${Math.round(s)} s` : `${Math.round(s / 60)} min`);

export function makeUpkeep(o: UpkeepOptions): Upkeep {
  const floor = o.floorSeconds ?? FLOOR_SECONDS;
  const gap = o.gapTicks ?? GAP_TICKS;
  const maxRounds = o.maxRounds ?? MAX_ROUNDS;
  const maxNotes = o.maxNotes ?? MAX_NOTES;
  const target = o.target ?? UPKEEP_TARGET;
  const watchGap = o.watchGapTicks ?? WATCH_GAP_TICKS;
  const maxWatch = o.maxWatch ?? MAX_WATCH;
  const visit = o.visitSeconds ?? VISIT_SECONDS;
  const now_ = o.now ?? Date.now;
  let told = false; // the line that upkeep has stopped was sent
  let rounds = 0, notes = 0;
  let nextAt: number | undefined; // first tick the next attempt may start
  let quick = 0; // short retries used
  let quickDue = false; // the next attempt is a short retry: it counts against MAX_QUICK only, not against the rounds of the run
  let idleWait = 0; // the wait after the last round, when it moved nothing; the next one is at least twice as long
  let shortSince = false; // the last of them left too little coal at hand: more of it is the reason to go again
  let stockLookAt = -Infinity; // the last look at the coal at hand while such a wait runs
  let sourceTryAt = -Infinity; // the last round, or the last visit to a dry coal source while such a wait runs
  let sourceTries = 0; // such visits in a row that moved nothing: after MAX_QUICK of them the source waits like the rest
  const boilerRose = new Map<string, number>(), boilerHad = new Map<string, number>(); // boiler -> when it last got fuel, and what the last look showed
  const boilerShortSaid = new Set<string>(); // "boiler dry?": the model was told that it lacks coal, until a fill lasts
  let missingSaid = false; // the model was told that fuel is missing; true until a round fuelled something or no machine is low any more
  // Machines a round could not reach: consecutive failures, and while skipped the tick of the mark. Two in a row skips it for 10 game minutes.
  const lost = new Map<string, { count: number; markedAt?: number }>();
  const keyOf = (e: { name: string; position: Pos }) => `${e.name}@${r1(e.position.x)},${r1(e.position.y)}`;
  const skipped = (e: FuelEstimate, tick: number) => {
    const l = lost.get(keyOf(e));
    if (!l || l.markedAt === undefined) return false;
    return tick - l.markedAt < SKIP_TICKS && e.ageSeconds * 60 > tick - l.markedAt; // a newer look at it lifts the skip
  };

  // The boiler: first in line, on its own clock (the gap and the build in hand do not hold it back), at a rate measured from two looks or reckoned from the plant.
  type BoilerFact = { m: Machine; items: number; status: string; lookTick: number; ageSeconds: number };
  const otherFuel = new Set<string>(); // boilers seen holding, or fed by an inserter filtered to, a fuel that is not coal
  const burnsOther = (position: Pos) => {
    const k = keyOf({ name: BOILER, position });
    if (otherFuel.has(k)) return true;
    return o.memory.keys('at').some((key) => {
      const v = o.memory.recall<Hovered>('at', key, { tick: 0, wall: 0 })?.value;
      if (!v?.position || !/inserter$/.test(v.name) || v.filter?.mode === 'blacklist') return false;
      const side = outOf(position, v.position);
      return !side.inside && side.gap <= 1 && !!v.filter?.items?.some((i) => isFuel(i) && i !== 'coal');
    });
  };
  /**
   * The fuel a look shows in a boiler, counted in coal: any fuel counts. The slot of a boiler on another fuel is empty between two items
   * while it burns the last one: unless it shows no fuel, it holds enough (3, as for a fed boiler).
   */
  const coalIn = (items: readonly { name: string; count: number }[] = []): number => items.reduce((s, i) => (isFuel(i.name) ? s + i.count * (o.burn.joules(i.name) / o.burn.joules('coal')) : s), 0);
  const fuelIn = (h: Hovered): number => {
    const fuel = h.fuel ?? [];
    if (fuel.some((i) => i.name !== 'coal')) otherFuel.add(keyOf({ name: BOILER, position: h.position! }));
    const held = coalIn(fuel);
    return h.status && h.status !== 'no_fuel' && h.status !== 'no_input_fluid' && burnsOther(h.position!) ? Math.max(3, held) : held;
  };
  const boilerFacts = (now: { tick: number; wall: number }): BoilerFact[] => {
    const out: BoilerFact[] = [];
    for (const key of o.memory.keys('at')) {
      const f = o.memory.recall<Hovered>('at', key, now);
      if (!f || f.value.name !== BOILER || !f.value.position) continue;
      const fact = { m: { name: BOILER, position: f.value.position }, items: fuelIn(f.value), status: f.value.status ?? '', lookTick: f.tick, ageSeconds: f.ageTicks / 60 };
      const same = out.findIndex((x) => dist(x.m.position, fact.m.position) < 0.5);
      if (same < 0) out.push(fact); else if (fact.lookTick > out[same].lookTick) out[same] = fact;
    }
    return out;
  };
  /**
   * Words for fuel that lasts BOILER_SOON_SECONDS whatever comes. A rate reckoned from the machines this agent happens to know may be far too low,
   * and one measured beside a feed leaves out what the feed put in: without a rate measured on hand-fed boilers the boiler burns all it can.
   */
  const lastsSurely = (b: BoilerFact): string | undefined => {
    if (feedState(b, { tick: b.lookTick, wall: 0 })?.ok) return 'fuel, and its feed works';
    const now = { tick: b.lookTick, wall: 0 }, rate = rateOf(now), fed = beltFeedOf(b) ?? feedOf(b, now, 0);
    const secs = b.items / (measured !== undefined && !fed ? rate : BOILER_WATTS / o.burn.joules('coal'));
    return secs >= BOILER_SOON_SECONDS ? `fuel for about ${mins(secs)}` : undefined;
  };
  /** A feed that was seen to work, kept per boiler in Memory. No chest: a belt feeds it. checked: the last look at it. */
  type Feeding = { inserter: Machine; chest?: Machine; checked: number };
  const feeding = (b: { m: Machine }, now: { tick: number; wall: number }) => {
    const r = o.memory.recall<Feeding>('feeding', keyOf(b.m), now)?.value;
    return r && r.checked <= now.tick + SKEW_TICKS ? r : undefined; // further ahead: a game left for an older save
  };
  const noteFeeding = (b: { m: Machine }, inserter: Machine, chest: Machine | undefined, /** when the two were seen */ tick: number) => {
    const m = (e: Machine) => ({ name: e.name, position: e.position });
    o.memory.remember('feeding', keyOf(b.m), { inserter: m(inserter), ...(chest ? { chest: m(chest) } : {}), checked: tick }, { tick, wall: 0 });
  };
  /** Robots fill it: no look has shown it outside every robot network. */
  const robotFilled = (c: Known) => /^(requester|buffer)-chest$/.test(c.name) && !c.fact?.unfilled?.some((u) => u.k === 'uncovered');
  /**
   * How a remembered feed stands. ok: it keeps the boiler fed, so nobody walks to it. bad: what was seen to be wrong with it, and the repair.
   * spare: coal the feed chest adds to what the boiler holds.
   */
  type FeedState = { ok: boolean; robot?: boolean; spare?: number; bad?: { part: string; line: string } };
  const feedState = (b: BoilerFact, now: { tick: number; wall: number }): FeedState | undefined => {
    const r = feeding(b, now);
    if (!r) return undefined;
    const broken = brokenFeed.get(keyOf(b.m));
    return once(`feed ${keyOf(b.m)} ${now.tick} ${b.lookTick} ${b.items} ${b.status} ${r.checked} ${r.chest ? 'chest' : 'belt'} ${broken?.missing} ${broken?.what}`, () => judgeFeed(b, r, broken, now));
  };
  /** A look showed the inserter without power or switched off: it moves nothing. */
  const stopped = (i: { name: string; position: Pos }) => /^(no_power|not_plugged|disabled)/.test(seenAs(i.name, i.position)?.fact?.status ?? '');
  const judgeFeed = (b: BoilerFact, r: Feeding, broken: BrokenPart | undefined, now: { tick: number; wall: number }): FeedState | undefined => {
    const fuelled = b.items > 0 && b.status !== 'no_fuel';
    if (!r.chest) {
      const belt = beltFeedOf(b);
      return { ok: fuelled && !!belt && !belt.torn && !broken && !stopped(belt) };
    }
    const where = `the boiler at ${at(b.m.position)}`;
    const lostPart = [r.inserter, r.chest].find((e) => {
      const seenAt = seenAs(e.name, e.position)?.tick ?? 0;
      return gone(o.memory, { name: e.name, position: e.position, tick: Math.max(r.checked, seenAt) } as Parameters<typeof gone>[1]);
    });
    if (lostPart) return { ok: false, bad: { part: `gone ${lostPart.name}`, line: `the ${lostPart.name} at ${at(lostPart.position)} that feeds ${where} is gone: build it again` } };
    if (broken?.missing) return { ok: false, bad: { part: 'broken', line: `${broken.what} (it feeds ${where})` } };
    const f = feedOf(b, now, rateOf(now));
    if (!f) return undefined;
    const status = f.inserter.fact?.status;
    if (status === 'no_fuel') return { ok: false, bad: { part: 'inserter', line: `the ${f.inserter.name} at ${at(f.inserter.position)} that feeds ${where} has no fuel of its own: put a few coal or solid-fuel in it` } };
    const robot = robotFilled(f.chest);
    if (robot && f.chest.fact && coalIn(f.chest.fact.contents) <= 0) return { ok: false, bad: { part: 'empty', line: `the feed chest at ${at(f.chest.position)} beside ${where} is empty: get fuel into it by robots (its request, and fuel in the network)` } };
    // A chest is believed only while the map look can still check it.
    if (now.tick - r.checked > FEED_LOOK_TICKS + FEED_LATE_TICKS || stopped(f.inserter)) return { ok: false };
    return { ok: fuelled && f.coal > 0, robot, spare: f.coal };
  };
  /** Looks at a feed's inserter and chest on the map; true: both were seen. */
  const lookAtFeed = async (...parts: Machine[]): Promise<boolean> => {
    if (!o.hands.mapLook || (await o.hands.guiOpen()) || (await o.hands.cursor())) return false;
    let seen = true;
    for (const e of parts) seen = (await o.hands.mapLook({ name: e.name, position: e.position }).catch(() => false)) && seen;
    return seen;
  };
  const feedCheckedAt = new Map<string, number>(); // boiler -> tick its feed was last looked at on the map
  /** Tells the team what a look saw. A boiler-dry line goes when the fuel surely lasts, or when the feed is seen to work and no part of it is known to be broken. */
  const noteLook = async (b: BoilerFact): Promise<void> => {
    const looked = async (holds?: string) => o.boilerTeam?.looked?.(b.m, b.items, b.lookTick, holds, () => brokenIn(b.m)).catch(() => undefined);
    if ((await looked(lastsSurely(b))) && b.items >= 3 && (await feedWorks(b))) await looked('fuel, and its feed works: bring nothing');
  };
  /** Boiler -> the part of its feed that was found broken: the screen that showed it standing is soon forgotten. */
  const brokenFeed = new Map<string, BrokenPart>();
  /** The part of its feed that is known to be broken or gone, in words. way: as it was remembered before the last look at the screen. */
  const brokenIn = async (b: Machine, way = fuelWay(o.memory, [b.position])): Promise<string | undefined> => {
    const k = keyOf(b), tick = await o.tick(), kept = brokenFeed.get(k);
    brokenFeed.delete(k);
    let part = kept?.missing && !mended(o.memory, kept) ? kept : brokenPart(o.memory, way, tick);
    if (part?.missing && !(await o.hands.guiOpen())) { // it may stand again by now
      await o.hands.screen?.().catch(() => {});
      if (mended(o.memory, part)) part = brokenPart(o.memory, way, tick);
    }
    if (part) { brokenFeed.set(k, part); return part.what; }
    const lost = await o.boilerTeam?.lost?.(coalSupply(o.memory, [b.position])).catch(() => undefined);
    return lost && !mended(o.memory, { ...lost, missing: true, what: '' }) ? `the ${lost.name} at ${at(lost.position)} on the way of its fuel was destroyed: build it again (rebuild_losses)` : undefined;
  };
  /** A hover, near enough: fuel lies on the belt or in the chest, and the inserter moves it. */
  const feedWorks = async (b: BoilerFact): Promise<boolean> => {
    if ((await o.hands.guiOpen()) || dist(await o.hands.position(), b.m.position) > BELT_VISIT_TILES) return false;
    if (feedDoubt.has(keyOf(b.m))) return false; // the fills say it does not keep the boiler fed
    const tick = await o.tick(), now = { tick, wall: 0 };
    let belt = beltFeedOf(b);
    if (!belt || belt.torn) { await o.hands.screen?.().catch(() => {}); belt = beltFeedOf(b); }
    const chest = () => feedOf(b, now, 0);
    const arm = belt ?? chest()?.inserter;
    if (!arm || belt?.torn) return false;
    await o.hands.look?.({ name: arm.name, position: arm.position }).catch(() => {});
    if (!belt) await o.hands.look?.({ name: chest()!.chest.name, position: chest()!.chest.position }).catch(() => {});
    const seen = knownEntities().find((e) => e.name === arm.name && dist(e.position, arm.position) < 0.5);
    if (!seen || (seen.tick ?? -1) < tick || !/^(working|waiting_for_space_in_destination)$/.test(seen.fact?.status ?? '')) return false;
    if (belt) {
      const fed = !!(await o.hands.beltCoal?.(belt.belt).catch(() => undefined));
      if (fed) noteFeeding(b, belt, undefined, tick);
      return fed;
    }
    const f = chest();
    const works = !!f && f.coal > 0 && (f.chest.tick ?? -1) >= tick;
    if (works) noteFeeding(b, f.inserter, f.chest, tick);
    return works;
  };
  const samples = new Map<string, BoilerFact>();
  let measured: number | undefined; // coal per second, from two looks that both saw the boiler working with no fuel put in between
  const measure = (list: BoilerFact[], now: { tick: number; wall: number }) => {
    for (const b of list) {
      const k = keyOf(b.m), prev = samples.get(k);
      if (prev && b.lookTick > prev.lookTick) {
        const secs = (b.lookTick - prev.lookTick) / 60;
        if (secs >= 60 && prev.status === 'working' && b.status === 'working' && b.items < prev.items) { measured = (prev.items - b.items) / secs; measuredAt = b.lookTick; measuredSig = electricSig(now); }
      }
      if (!prev || b.lookTick > prev.lookTick) samples.set(k, b);
    }
  };
  let boilerTries = 0, boilerNextAt: number | undefined, dryLineAt: number | undefined;
  let adviceAt: number | undefined; // the tick the advice to build a feed was last given
  let beltAdviceAt: number | undefined; // the same for a coal belt to the furnaces
  const fillTicks: number[] = []; // ticks of the hand fills of the boiler (the last 20)
  const chestNote = new Map<string, { tick: number; coal: number }>(); // what a feed chest held when this agent last filled it, if no look is newer
  const feedSaid = new Set<string>(); // feed problems said once
  const feedDoubt = new Map<string, number>(); // boiler -> tick until which its feed chest is not believed
  const fallRef = new Map<string, BoilerFact>(); // boiler -> the look its coal is compared with while a feed chest is believed
  const fedProof = new Map<string, number>(); // boiler -> the tick of the look that showed the feed works (the chest falling, the inserter waiting for space in its destination)
  const chestRef = new Map<string, { tick: number; coal: number }>(); // feed chest -> the look its coal is compared with
  const fedFills = new Map<string, number[]>(); // boiler -> ticks of hand fills made while a feed chest was believed
  type Known = { name: string; position: Pos; fact?: Hovered; tick?: number };
  /** Everything the agent remembers by name and place: its own looks ('at') and what it placed ('placed'). */
  const knownEntities = (): readonly Known[] => {
    const version = `${o.memory.versionOf('placed')} ${o.memory.versionOf('at')}`;
    if (entities?.version === version) return entities.list; // asked for every boiler
    const out: Known[] = [], tiles = new Map<string, number[]>(); // tile and name -> places in out
    const tile = (name: string, x: number, y: number) => `${Math.floor(x)},${Math.floor(y)} ${name}`;
    /** The first entry of this name within half a tile. */
    const same = (name: string, p: Pos): number => {
      let first = -1;
      for (const x of new Set([Math.floor(p.x - 0.5), Math.floor(p.x + 0.5)])) for (const y of new Set([Math.floor(p.y - 0.5), Math.floor(p.y + 0.5)])) {
        for (const i of tiles.get(tile(name, x, y)) ?? []) if ((first < 0 || i < first) && dist(out[i]!.position, p) < 0.5) first = i;
      }
      return first;
    };
    for (const kind of ['placed', 'at']) {
      for (const k of o.memory.keys(kind)) {
        const f = o.memory.recall<{ name?: string; position?: Pos }>(kind, k, { tick: 0, wall: 0 });
        const v = f?.value;
        if (!f || !v?.name || !v.position) continue;
        const e: Known = kind === 'at' ? { name: v.name, position: v.position, fact: v as Hovered, tick: f.tick } : { name: v.name, position: v.position };
        let i = same(v.name, v.position);
        if (i < 0) i = out.push(e) - 1; else if (kind === 'at') out[i] = e; else continue;
        const at_ = tile(v.name, v.position.x, v.position.y), there = tiles.get(at_);
        if (!there) tiles.set(at_, [i]); else if (!there.includes(i)) there.push(i);
      }
    }
    entities = { version, list: out, same, pairs: new Map() };
    return out;
  };
  let entities: { version: string; list: Known[]; same: (name: string, p: Pos) => number; pairs: Map<string, { inserter: Known; chest: Known } | undefined> } | undefined;
  /** The entry of this name within half a tile. */
  const seenAs = (name: string, p: Pos): Known | undefined => { const list = knownEntities(); return list[entities!.same(name, p)]; };
  /** What the rate, a feed's state and a belt feed cost is worked out once for each state of what they read: every step asks for each boiler many times. */
  const worked = new Map<string, unknown>();
  let workedAt = '';
  const once = <T>(key: string, work: () => T): T => {
    const version = ['at', 'placed', 'around', 'built'].map((k) => o.memory.versionOf(k)).join();
    if (version !== workedAt) { worked.clear(); workedAt = version; }
    if (!worked.has(key)) worked.set(key, work());
    return worked.get(key) as T;
  };
  /** The boiler is 3 x 2 tiles: 3 wide along the axis where its centre is on a half tile. Returns the gap from the box to a point and the way out of the box. */
  const outOf = (boiler: Pos, p: Pos) => {
    const wideX = Math.abs(boiler.x * 2 % 2) === 1, hx = wideX ? 1.5 : 1, hy = wideX ? 1 : 1.5;
    const dx = Math.abs(p.x - boiler.x) - hx, dy = Math.abs(p.y - boiler.y) - hy;
    const out = dx > dy ? { x: Math.sign(p.x - boiler.x), y: 0 } : { x: 0, y: Math.sign(p.y - boiler.y) };
    return { gap: Math.hypot(Math.max(0, dx), Math.max(0, dy)), inside: dx < 0 && dy < 0, out };
  };
  /** A boiler fed by a chest: a (burner) inserter that stands next to the boiler's box (1 tile or less from its edge) and a chest one tile further out on the same line (its pickup side). */
  type FeedFacts = { inserter: Known; chest: Known; /** coal reckoned in the chest now: the last look or fill, less what the boiler burns since */ coal: number; /** the inserter or the boiler was seen not working */ broken: string | undefined };
  const pairOf = (b: BoilerFact): { inserter: Known; chest: Known } | undefined => {
    const known = knownEntities(), k = keyOf(b.m), pairs = entities!.pairs;
    if (pairs.has(k)) return pairs.get(k);
    pairs.set(k, undefined);
    for (const i of known) {
      if (!/^(burner-)?inserter$/.test(i.name)) continue;
      const o2 = outOf(b.m.position, i.position);
      if (o2.inside || o2.gap > 1) continue;
      const drop = (i.fact as { drop_target?: { position: Pos } } | undefined)?.drop_target; // when the look carries it: the inserter must drop on the boiler
      if (drop && dist(drop.position, b.m.position) > 1.6) continue;
      const chest = known.find((c) => /chest$/.test(c.name) && Math.abs(c.position.x - (i.position.x + o2.out.x)) <= 0.6 && Math.abs(c.position.y - (i.position.y + o2.out.y)) <= 0.6);
      if (!chest) continue;
      pairs.set(k, { inserter: i, chest });
      break;
    }
    return pairs.get(k);
  };
  const feedOf = (b: BoilerFact, now: { tick: number; wall: number }, rate: number): FeedFacts | undefined => {
    const pair = pairOf(b);
    if (!pair) return undefined;
    const { inserter: i, chest } = pair;
    let base = chest.fact && chest.tick !== undefined ? { tick: chest.tick, coal: coalIn(chest.fact.contents) } : undefined;
    const note = chestNote.get(keyOf(chest));
    if (note && (!base || note.tick > base.tick)) base = note;
    const coal = base ? Math.max(0, base.coal - (robotFilled(chest) ? 0 : ((now.tick - base.tick) / 60) * rate)) : 0; // a chest never looked at: not known to hold coal
    const broken = i.fact?.status === 'no_fuel' ? 'inserter' : b.status === 'no_fuel' && b.items <= 0 && coal > 0 ? 'boiler' : undefined;
    return { inserter: i, chest, coal, broken };
  };
  /** The look that shows the feed does not work, said once per cause. */
  const feedProblemLine = (b: BoilerFact, f: FeedFacts): string | undefined => {
    if (!f.broken) return undefined;
    const k = `${f.broken}@${keyOf(b.m)}`;
    if (feedSaid.has(k)) return undefined;
    feedSaid.add(k);
    return f.broken === 'inserter'
      ? `the ${f.inserter.name} at ${at(f.inserter.position)} that feeds the boiler has no fuel: put a few coal in it; until then the boiler is fuelled by hand`
      : `the boiler at ${at(b.m.position)} ${b.ageSeconds > FRESH_SECONDS ? `was seen dry ${mins(b.ageSeconds)} ago` : 'is dry'} although its feed chest at ${at(f.chest.position)} was reckoned to hold coal: look at the ${f.inserter.name} at ${at(f.inserter.position)}; until then the boiler is fuelled by hand`;
  };
  /** The inserter next to the boiler that takes from a belt (it keeps about 5 items in the boiler), and that belt. torn: one of the two is seen to be gone. */
  type BeltFeed = Machine & { belt: Machine; torn: boolean };
  const beltFeedOf = (b: { m: Machine }): BeltFeed | undefined => once(`belt ${keyOf(b.m)}`, () => findBeltFeed(b));
  const findBeltFeed = (b: { m: Machine }): BeltFeed | undefined => {
    const near = rememberedNear(o.memory);
    let torn: BeltFeed | undefined;
    for (const i of near(b.m.position, HALF_ROW, /^(burner-|fast-)?inserter$/)) {
      const o2 = outOf(b.m.position, i.position);
      if (o2.inside || o2.gap > 1) continue;
      const from = { x: i.position.x + o2.out.x, y: i.position.y + o2.out.y };
      for (const c of near(from, 1, BELTS)) {
        if (Math.abs(c.position.x - from.x) > 0.6 || Math.abs(c.position.y - from.y) > 0.6) continue;
        const feed = { name: i.name, position: i.position, belt: { name: c.name, position: c.position }, torn: gone(o.memory, i) || gone(o.memory, c) };
        if (!feed.torn) return feed;
        torn ??= feed;
      }
    }
    return torn;
  };
  const beltLookAt = new Map<string, number>(); // boiler -> tick of the last look at one that a belt feeds
  const failedAt = new Map<string, number>(); // lead boiler -> tick of a belt look that saw none
  const teamSeen = new Set<string>(); // boilers the board had a look of: one that goes missing there was rebuilt
  const rebuilt = new Map<string, number>(); // boiler -> the newest look of this agent from before it was rebuilt
  /** Jobs left to a nearer teammate: since when, and when last asked. */
  const yielded = new Map<string, { since: number; last: number }>();
  const leaveIt = (key: string, p: Pos, me: Pos, team: Pos[], tick: number): boolean => {
    const mine = dist(me, p), best = Math.min(Infinity, ...team.map((t) => dist(t, p)));
    if (!(best <= mine - NEARER_TILES || (mine > FAR_JOB_TILES && best < mine))) { yielded.delete(key); return false; }
    const y = yielded.get(key);
    const since = y && tick - y.last <= YIELD_KEEP_TICKS ? y.since : tick;
    yielded.set(key, { since, last: tick });
    return tick - since < YIELD_TICKS;
  };
  const teamPlaces = async (): Promise<Pos[]> => (await o.boilerTeam?.places?.().catch(() => [])) ?? [];
  /** What the last look at a belt-fed boiler saw (by anybody), and since when every look found it fed. */
  type Belt = { tick: number; coal: number; since?: number };
  const belts = new Map<string, Belt>();
  const noteBelt = (k: string, look: Belt, now: number): void => {
    let p = belts.get(k);
    if (p && p.tick > now + SKEW_TICKS) p = undefined; // from a game left for an older save
    const fed = look.coal >= 3;
    const since = !fed ? undefined : p && p.since === undefined && look.tick > p.tick ? look.tick : Math.min(p?.since ?? look.since ?? look.tick, look.since ?? look.tick);
    if (p && look.tick <= p.tick) { if (p.since !== undefined && since !== undefined) p.since = since; return; }
    belts.set(k, { tick: look.tick, coal: look.coal, ...(since !== undefined ? { since } : {}) });
  };
  const provenBelt = (k: string) => { const p = belts.get(k); return p?.since !== undefined && p.tick - p.since >= BELT_PROVE_TICKS; };
  const coalDrills = new Set<string>(); // drills seen mining coal: one that shows no ore later has run out
  const dryAt = new Map<string, number>(); // coal drill -> the first look that showed it out of ore
  /** The tick of the first look that showed a coal drill out of ore, while it counts. */
  const dryMine = (now: { tick: number; wall: number }): number | undefined => {
    let out: number | undefined;
    for (const k of o.memory.keys('at')) {
      const f = o.memory.recall<Hovered>('at', k, now);
      if (!f?.value.position || !/mining-drill$/.test(f.value.name)) continue;
      const key = keyOf({ name: f.value.name, position: f.value.position });
      if (f.value.mining_target?.name === 'coal') coalDrills.add(key);
      if (f.value.status !== 'no_minable_resources' || !coalDrills.has(key)) { if (coalDrills.has(key)) dryAt.delete(key); continue; }
      const first = Math.min(dryAt.get(key) ?? f.tick, f.tick);
      dryAt.set(key, first);
      if (now.tick - first < SIGN_TICKS && first < (out ?? Infinity)) out = first;
    }
    return out;
  };
  let measuredAt = 0, measuredSig = '';
  /** The electric machines known: a measured rate holds only for this set. */
  const electricSig = (now: { tick: number; wall: number }) => o.memory.keys('at').map((k) => o.memory.recall<Hovered>('at', k, now)?.value).filter((v): v is Hovered => !!v?.position && !!o.burn.electric?.(v.name)).map((v) => keyOf(v)).sort().join('|');
  /** Coal per second the boiler burns: the measured rate while it is young and the plant is the same, else reckoned from the plant. */
  const rateOf = (now: { tick: number; wall: number }): number => once(`rate ${now.tick} ${measured} ${measuredAt}`, () => workRate(now));
  const workRate = (now: { tick: number; wall: number }) => {
    if (measured !== undefined && (now.tick - measuredAt >= MEASURED_TICKS || electricSig(now) !== measuredSig)) measured = undefined;
    // The plant's draw is shared by the boilers last seen at work; a measured rate is one boiler's own.
    const n = Math.max(1, boilerFacts(now).filter((b) => b.status === 'working' && b.items > 0).length);
    return measured ?? boilerRate(o.memory, now, o.burn, BOILER_WATTS * n) / n;
  };
  /** What this file keeps on the episode besides the board's fields. level: 0 fine, 1 low power, 2 no power, fuel or steam. */
  type Episode = NonNullable<ShortageBox['shortage']> & { full?: boolean; worse?: number; extra?: number; newDry?: boolean; was?: Record<string, { tick: number; level: number }> };
  /** Notes what a machine shows. Worse: low power turned no power, or a boiler or engine turned dry (never seen before: once per episode). */
  const noteLevel = (e: Episode, key: string, level: number, at_: number, plant: boolean) => {
    const was = (e.was ??= {}), p = was[key];
    if (p && at_ < p.tick) return;
    let worse = level === 2 && p?.level === (plant ? 0 : 1);
    if (plant && level === 2 && !p && !e.newDry) worse = e.newDry = true;
    if (worse) e.worse = Math.max(e.worse ?? at_, at_);
    was[key] = { tick: at_, level };
  };
  const ownShortage: ShortageBox = {}; // with no board: this agent's own record
  const shortage = async <T>(f: (box: ShortageBox) => T): Promise<T> => (o.boilerTeam?.shortage ? o.boilerTeam.shortage(f).catch(() => f(ownShortage)) : f(ownShortage));
  /** True once per outage for this agent: it says one line about it, not two. */
  const firstOfOutage = (): Promise<boolean> => shortage((box) => {
    const who = o.boilerTeam?.name ?? '';
    if (box.outageTold?.includes(who)) return false;
    (box.outageTold ??= []).push(who);
    return true;
  });
  /** What a pole's window listed for a machine, and when (ticks). Reused for FEED_KEEP_TICKS, then the pole is clicked again. */
  const feedSeen = new Map<string, { tick: number; feed: PowerFeed | null }>();
  /** What feeds each machine's network: the window of the pole over it is opened first. No pole in view or no window: unknown (null). */
  const feedsOf = async (machines: Machine[], tick: number): Promise<(PowerFeed | null)[]> => {
    const key = (m: Machine) => `${m.name}@${m.position.x},${m.position.y}`;
    const kept = (m: Machine) => { const s = feedSeen.get(key(m)); return s && tick >= s.tick && tick - s.tick <= FEED_KEEP_TICKS ? s : undefined; };
    const due = machines.filter((m) => !kept(m));
    const h = o.hands;
    // never into the model's open window, a held item or a fight
    if (due.length && h.poleOver && h.powerLook && h.powerFeeds && !(await h.guiOpen()) && !(await h.cursor()) && !(h.calm && !(await h.calm().catch(() => false)))) {
      const opened = new Map<string, boolean>(); // by pole: one click serves every machine under it
      const listed: Machine[] = [];
      try {
        for (const m of due) {
          const pole = await h.poleOver(m);
          if (!pole) continue; // nothing clicked: asked again at the next step
          if (!opened.has(key(pole))) opened.set(key(pole), !!(await h.powerLook(pole)));
          if (opened.get(key(pole))) listed.push(m); else feedSeen.set(key(m), { tick, feed: null });
        }
        const feeds = listed.length ? await h.powerFeeds(listed) : [];
        listed.forEach((m, i) => feedSeen.set(key(m), { tick, feed: feeds[i] ?? null }));
      } catch (e) {
        if (e instanceof Cancelled) throw e; // else unknown
      }
    }
    return machines.map((m) => kept(m)?.feed ?? null);
  };
  /** Takes in what this agent sees of low or no power; returns when the open episode began, if one is. */
  const shortageSince = async (tick: number, now: { tick: number; wall: number }): Promise<number | undefined> => {
    const facts = o.memory.keys('at').map((k) => o.memory.recall<Hovered>('at', k, now)).filter((f) => !!f?.value.position).map((f) => f!);
    const lostPole = (d: (typeof facts)[number]) => d.value.status === 'no_power' && (d.value.electric?.connected === false || facts.some((w) => w.value.status === 'working' && !!o.burn.electric?.(w.value.name) && w.tick >= d.tick - 1800 && dist(w.value.position!, d.value.position!) <= BESIDE_TILES));
    // A dark machine on a network that only something else than steam has fed is no boiler's matter. Unknown counts: it may be.
    const asked = facts.filter((f) => f.ageTicks <= DARK_LOOK_TICKS && /^(no|low)_power$/.test(f.value.status ?? ''));
    const feeds = await feedsOf(asked.map((f) => ({ name: f.value.name, position: f.value.position! })), tick);
    const notSteam = new Set(asked.filter((_, i) => feedKind(feeds[i]) === 'other'));
    const otherFed = (d: (typeof facts)[number]) => notSteam.has(d);
    // One inserter alone without power, while the team's clicks on poles show every network good: its own pole is at fault, not the plant.
    const nets = (await shortage((box) => Object.values(box.power ?? {}).map((p) => ({ ...(p as { out?: boolean; read?: number }) })))) ?? [];
    const healthy = !nets.some((p) => p.out) && nets.some((p) => p.read !== undefined && Math.abs(tick - p.read) <= DARK_LOOK_TICKS);
    const dark = facts.filter((f) => f.ageTicks <= DARK_LOOK_TICKS && /^(no|low)_power$/.test(f.value.status ?? '') && !lostPole(f) && !otherFed(f));
    for (const f of dark) if (f.value.status === 'no_power') darkAt = Math.max(darkAt ?? -Infinity, f.tick);
    const lone = dark.length === 1 && healthy && dark[0]!.value.status === 'no_power' && /inserter$/.test(dark[0]!.value.name) ? dark[0] : undefined;
    let saw: (typeof facts)[number] | undefined;
    for (const f of dark) if (f !== lone && (!saw || f.tick > saw.tick)) saw = f;
    const r = await shortage((box) => {
      let cur = box.shortage as Episode | undefined;
      if (cur && (cur.seen - tick > SKEW_TICKS || tick - cur.seen >= SHORTAGE_END_TICKS)) cur = undefined; // over, or from a game left for an older save
      const began = !cur && !!saw;
      if (began && !Object.values(box.power ?? {}).some((p) => p.out)) delete box.outageTold;
      if (saw) cur = cur ? { ...cur, seen: Math.max(cur.seen, saw.tick) } : { since: saw.tick, seen: saw.tick };
      box.shortage = cur;
      if (cur) for (const f of facts) {
        if (f.ageTicks > DARK_LOOK_TICKS) continue;
        const { name, status = '', position } = f.value, plant = name === BOILER || name === 'steam-engine';
        if (!plant && (!o.burn.electric?.(name) || otherFed(f))) continue;
        if (lone && keyOf({ name, position: position! }) === keyOf({ name: lone.value.name, position: lone.value.position! })) continue;
        const level = plant ? (status === (name === BOILER ? 'no_fuel' : 'no_input_fluid') ? 2 : 0) : status === 'no_power' && !lostPole(f) ? 2 : status === 'low_power' ? 1 : 0;
        noteLevel(cur, `${name}@${keyOf({ name, position: position! })}`, level, f.tick, plant);
      }
      return { since: cur?.since, began };
    });
    if (r.began && saw) await o.boilerTeam?.say?.(`low-power: the ${saw.value.name} at ${saw.value.position!.x}, ${saw.value.position!.y} shows ${saw.value.status!.replace('_', ' ')}`, saw.tick, true).catch(() => {});
    return r.since;
  };
  let outAt: number | undefined, darkAt: number | undefined; // ticks: a pole's window or icon showed no power at all; a machine had none
  /** All power is out: by one of these two signs of the last minutes, or by the one given, and no network of the team was seen good after it. */
  const allOut = async (tick: number, sign = false): Promise<boolean> => {
    const lately = (t: number | undefined, plus = 0) => (t !== undefined && Math.abs(tick - t) <= SHORTAGE_END_TICKS ? [t + plus] : []);
    const signs = [...lately(outAt, 1), ...lately(darkAt), ...(sign ? [tick - DARK_LOOK_TICKS] : [])];
    if (!signs.length) return false;
    const nets = (await shortage((box) => Object.values(box.power ?? {}).map((p: { out?: boolean; read?: number }) => ({ out: p.out, read: p.read })))) ?? [];
    const good = Math.max(-Infinity, ...nets.map((p) => p.read ?? -Infinity));
    return nets.some((p) => p.out) || signs.some((t) => good < t);
  };
  const heldBack = new Map<string, { since: number; last: number }>(); // boiler place -> since when a trip there has had to wait
  /** How to do work that walks to a boiler: undefined when an attack makes it wait, HELD_MS at most. Asked before the job is taken, so that waiting uses up no try and no gap. due: the other boilers that wait for a trip, their time runs too. */
  const wayTo = async (p: Pos, tick: number, sign = false, due: Pos[] = []): Promise<(<T>(work: () => Promise<T>) => Promise<T>) | undefined> => {
    if (!o.trips || dist(await o.hands.position(), p) <= AT_BOILER) return (work) => work();
    if (await o.trips.beyond?.(p)) return undefined; // another, nearer agent goes
    if (await allOut(tick, sign)) return (work) => o.trips!.anyway(work);
    if (!(await o.trips.waits(p))) { heldBack.delete(at(p)); return (work) => work(); }
    const now = now_();
    for (const k of new Set([p, ...due].map(at))) {
      const h = heldBack.get(k);
      heldBack.set(k, { since: h && now - h.last <= HELD_KEEP_MS ? h.since : now, last: now });
    }
    return now - heldBack.get(at(p))!.since < HELD_MS ? undefined : (work) => o.trips!.anyway(work, 'a boiler has waited a minute for an attack');
  };
  let shortageFailedAt: number | undefined; // this agent's own look that did not see every boiler
  /** The blackout beyond the leash that this agent was told of, until it ends; a new process starts without it. */
  let farDark: { places: Pos[]; saidAt: number; what: string } | undefined;
  let farShortSaid = false; // the open alarm of a short (not dead) network beyond the leash was told
  type NetRead = { out?: boolean; dead?: boolean; read?: number; pole?: Pos };
  const netsOut = async (): Promise<NetRead[]> => (await shortage((box) => Object.values(box.power ?? {}).map((p: NetRead) => ({ out: p.out, dead: p.dead, read: p.read, pole: p.pole })))) ?? [];
  const lastRead = (nets: NetRead[]) => Math.max(-Infinity, ...nets.map((p) => p.read ?? -Infinity));
  /** The dead network that was read after every network with some power; undefined: none, so a dead one is a far outpost's and no blackout. */
  const deadLast = (nets: NetRead[]): NetRead | undefined => {
    const good = lastRead(nets.filter((p) => !p.dead));
    return nets.filter((p) => p.dead && (p.read ?? -Infinity) > good).sort((a, b) => b.read! - a.read!)[0];
  };
  /** Where the dead network's plant is: the boiler nearest its pole that was not last seen with coal and is not nearer a pole with power; else the pole itself. */
  const deadPlant = async (all: Pos[], now: { tick: number; wall: number }): Promise<{ place: Pos; boiler: boolean } | undefined> => {
    const nets = await netsOut(), dead = deadLast(nets)?.pole;
    const fed = [...boilerFacts(now).filter((b) => b.items > 0).map((b) => b.m.position), ...((await o.boilerTeam?.looks?.()) ?? []).filter((l) => l.coal > 0).map((l) => l.position)];
    const near = (p: Pos) => (dead ? dist(p, dead) : 0);
    const place = all.filter((p) => !fed.some((q) => dist(p, q) < 0.5) && !nets.some((n) => !n.dead && n.pole && dist(p, n.pole) < near(p))).sort((a, b) => near(a) - near(b))[0];
    return place ? { place, boiler: true } : dead ? { place: dead, boiler: false } : undefined;
  };
  /** No power at all, not merely short (the board's "out" means short): a sign of the last minutes, and no network read with some power after it. */
  const blackout = async (tick: number, alarmDead = false): Promise<boolean> => {
    const signs = [outAt, darkAt].flatMap((t) => (t !== undefined && Math.abs(tick - t) <= SHORTAGE_END_TICKS ? [t + 1] : []));
    const nets = await netsOut(), dead = alarmDead ? deadLast(nets) : undefined;
    if (dead) signs.push(dead.read!); // when it was read, not now: a later look at a network with power answers it
    if (!signs.length) return false;
    const good = lastRead(nets.filter((p) => !p.dead));
    return signs.some((t) => good < t);
  };
  /** The words for a blackout at a plant beyond the leash: the nearest of the places. */
  const darkReport = (places: Pos[], me: Pos, tick: number, more = '', what = 'the boiler there'): UpkeepReport => {
    farDark = { places, saidAt: tick, what };
    const p = places.reduce((a, b) => (dist(me, b) < dist(me, a) ? b : a));
    const stopped = new Set(o.memory.keys('at').map((k) => o.memory.recall<Hovered>('at', k, { tick, wall: 0 })?.value).flatMap((v) => (v?.status === 'no_power' ? [v.name] : [])));
    return { ran: false, ok: false, line: `ALL POWER IS OUT at ${at(p)}, ${Math.round(dist(me, p))} tiles from you (${what})${more}.${stopped.size ? ` Stopped without power: ${[...stopped].join(', ')}.` : ''} Fuel upkeep walks at most ${LEASH_TILES} tiles, so it does not take you there. walk_to is open to you: going there now, against your order, is your decision.`, detail: { boiler: true, power: true, far: true } };
  };
  /** Says the blackout again every BLACKOUT_AGAIN_TICKS while a network reads dead; forgotten when no network is out any more. */
  const darkAgain = async (tick: number): Promise<UpkeepReport | undefined> => {
    if (!farDark) return undefined;
    const nets = await netsOut();
    if (!nets.some((p) => p.out) && !(await blackout(tick))) { farDark = undefined; return undefined; }
    if (!deadLast(nets)) return undefined;
    if (tick >= farDark.saidAt && tick - farDark.saidAt < BLACKOUT_AGAIN_TICKS) return undefined;
    const me = await o.hands.position();
    return farDark.places.every((p) => dist(me, p) > LEASH_TILES) ? darkReport(farDark.places, me, tick, '', farDark.what) : undefined;
  };
  /** Tells the agent and the board of boilers beyond the leash that need fuel: nobody walks there from here. */
  const tellFar = async (boilers: BoilerFact[], me: Pos, secsOf: (b: BoilerFact) => number, goal: number, rate: number, tick: number, s: { signal?: AbortSignal }): Promise<UpkeepReport> => {
    const lines: string[] = [], needs: string[] = [];
    for (const b of boilers) {
      const dry = secsOf(b), need = Math.max(1, goal - Math.floor(dry * rate));
      farSaid.add(keyOf(b.m));
      if (s.signal?.reason !== ORDER_STOP) await o.boilerTeam?.report(b.m, { short: { runsDryInSeconds: dry, wanted: `about ${need} coal are needed: bring coal` } }).catch(() => false);
      needs.push(`about ${need} coal at ${at(b.m.position)}`);
      lines.push(`the boiler at ${at(b.m.position)} ${dry > 0 ? `runs dry in about ${mins(dry)}` : 'is dry'} and lies ${Math.round(dist(me, b.m.position))} tiles from you (about ${need} coal are needed)`);
    }
    if (await blackout(tick)) return darkReport(boilers.map((b) => b.m.position), me, tick, `; needed: ${needs.join(', ')}`);
    return { ran: false, ok: false, line: `${lines.join('; ')}: fuel upkeep walks at most ${LEASH_TILES} tiles to a boiler, so it did not take you there. walk_to is open to you.`, detail: { boiler: true, far: true } };
  };
  /** The one look of an episode, at all boilers (nothing is put in): the board decides who goes, and again only after SHORTAGE_LOOK_TICKS, or sooner when it gets worse after all were found fuelled. */
  const shortageLook = async (boilers: BoilerFact[], episode: number, tick: number, s: { signal?: AbortSignal }, leftOut = false): Promise<UpkeepReport | undefined> => { // leftOut: a far dry one is not looked at, so not all are fed
    if (!boilers.length) return undefined;
    if (shortageFailedAt !== undefined && tick - shortageFailedAt < SHORTAGE_LOOK_TICKS && tick >= shortageFailedAt) return undefined;
    if ((await o.hands.guiOpen()) || (await o.hands.cursor())) return undefined;
    const me = await o.hands.position(), team = await teamPlaces();
    const order = [...boilers].sort((x, y) => dist(me, x.m.position) - dist(me, y.m.position));
    if (leaveIt(`shortage@${episode}`, order[0].m.position, me, team, tick)) return undefined;
    const way = await wayTo(order[0].m.position, tick);
    if (!way) return undefined;
    const mine = await shortage((box) => {
      const c = box.shortage as Episode | undefined;
      if (!c) return false;
      if (c.looked !== undefined && Math.abs(tick - c.looked) < SHORTAGE_LOOK_TICKS) {
        if (!c.full || (c.worse ?? -Infinity) <= c.looked || (c.extra !== undefined && Math.abs(tick - c.extra) < EXTRA_LOOK_TICKS)) return false;
        c.extra = tick;
      }
      c.looked = tick;
      c.full = false;
      return true;
    });
    if (!mine) return undefined;
    let complete = false;
    try {
      const r = await way(() => o.hands.round({ machines: order.map((b) => b.m), target, maxSeconds: o.maxSeconds ?? MAX_SECONDS, lookOnly: true, ...(s.signal ? { signal: s.signal } : {}) }));
      const facts = boilerFacts({ tick: await o.tick(), wall: 0 });
      const seen = order.map((b) => facts.find((x) => dist(x.m.position, b.m.position) < 0.5 && x.lookTick > b.lookTick));
      for (const x of seen) if (x) await noteLook(x);
      complete = seen.every((x) => !!x);
      const fed = !leftOut && seen.every((x) => !!x && x.items > 0);
      if (complete) await shortage((box) => {
        const c = box.shortage as Episode | undefined;
        if (!c) return;
        c.full = fed;
        for (const x of seen) noteLevel(c, `${BOILER}@${keyOf(x!.m)}`, x!.items > 0 ? 0 : 2, x!.lookTick, true);
      });
      if (fed && (await shortage((box) => { const c = box.shortage; if (!c || c.told) return false; c.told = true; return true; })) && (await firstOfOutage())) await o.boilerTeam?.say?.(ALL_FED_LINE, tick).catch(() => {});
      return { ran: true, ok: r.ok, quiet: !fed, line: `looked at the boilers (machines have low or no power): ${fed ? ALL_FED_LINE : `${seen.filter((x) => x && x.items <= 0).length} without fuel, ${seen.filter((x) => !x).length} not seen`}`, detail: { boiler: true, shortage: true } };
    } catch (e) {
      o.hands.changed('at');
      return { ran: true, ok: false, quiet: true, line: `looking at the boilers failed: ${(e instanceof Error ? e.message : String(e)).slice(0, 200)}`, detail: { boiler: true, shortage: true } };
    } finally {
      if (!complete) { shortageFailedAt = tick; await shortage((box) => { if (box.shortage?.looked === tick) delete box.shortage.looked; }).catch(() => {}); }
    }
  };
  /**
   * The look (nothing is put in) at the boilers a belt feeds, outside a power shortage. One visit sees every boiler near the one it is made
   * for and tells the board. A sign of an outage sends the nearest agent at once; without one an owner's order comes first, and a proven
   * boiler is walked to only when the agent is near anyway or nobody has looked for BELT_ANY_TICKS.
   */
  const beltLook = async (belted: BoilerFact[], all: BoilerFact[], secsOf: (b: BoilerFact) => number, rate: number, tick: number, now: { tick: number; wall: number }, s: { signal?: AbortSignal; boundary?: boolean }): Promise<UpkeepReport | undefined> => {
    if (!belted.length || (await o.hands.guiOpen()) || (await o.hands.cursor())) return undefined;
    const me = await o.hands.position(), team = await teamPlaces();
    const places = belted.map((b) => b.m.position), book = (await o.boilerTeam?.signs?.(tick).catch(() => undefined)) ?? {};
    const dry = dryMine(now);
    const told = await o.boilerTeam?.sign?.(places, tick, coalSupply(o.memory, places)).catch(() => undefined);
    const signs = [dry !== undefined && dry > (book.cleared ?? -Infinity) ? dry : undefined, told && !told.far ? told.tick : undefined].filter((x): x is number => x !== undefined);
    const far = !signs.length && !!told?.far, sign = signs.length ? Math.min(...signs) : told?.tick;
    // What the team's clicks on poles showed (board.ts): failing, or good since the sign.
    const nets = (await shortage((box) => Object.values(box.power ?? {}).map((p) => ({ ...(p as { out?: boolean; read?: number }) })))) ?? [];
    const failing = nets.some((p) => p.out);
    const good = !failing && sign !== undefined && nets.some((p) => p.read !== undefined && p.read >= sign - DARK_LOOK_TICKS && p.read <= tick + SKEW_TICKS);
    // A far belt is walked to only while the click on a pole cannot show the power good.
    const due = sign !== undefined && (!good || (!far && tick - sign >= SIGN_WAIT_TICKS))
      && (book.again !== undefined ? tick >= book.again : book.walked === undefined || tick - book.walked >= SIGN_TICKS);
    // An owner's order holds the looks back, but not the one for an old sign while the power is failing or unknown.
    const held = !failing && !!(await o.boilerTeam?.ordered?.().catch(() => false));
    if (held && !(due && !good && tick - sign! >= SIGN_WAIT_TICKS)) return undefined;
    for (const b of [...belted].sort((x, y) => dist(me, x.m.position) - dist(me, y.m.position))) {
      const k = keyOf(b.m), far = dist(me, b.m.position), seenBelt = belts.get(k);
      const last = Math.max(b.lookTick, seenBelt?.tick ?? -Infinity), age = tick - last, proven = provenBelt(k);
      if (tick - (beltLookAt.get(k) ?? -Infinity) <= QUICK_GAP_TICKS) continue;
      const burnt = !proven && lastsSeconds(seenBelt?.coal ?? b.items, rate) <= age / 60;
      const anyAge = proven ? BELT_ANY_TICKS : BELT_UNPROVEN_ANY_TICKS;
      let why = rebuilt.has(k) ? 'it was rebuilt' : due && (last < sign! + (good ? SIGN_WAIT_TICKS : 0) || age >= SIGN_LOOK_TICKS) ? 'a sign that the coal stopped'
        : far <= BELT_PASS_TILES && age > BELT_LOOK_TICKS && s.boundary !== false ? 'it is near'
        : burnt && far <= BELT_UNPROVEN_TILES ? 'does the belt feed it'
        : age > anyAge ? `nobody looked for ${anyAge / 3600} min` : undefined;
      const walked = !!why && far > BELT_PASS_TILES && why !== 'does the belt feed it';
      if (walked && leaveIt(k, b.m.position, me, team, tick)) why = undefined;
      if (!why || (held && why !== 'a sign that the coal stopped')) continue;
      // The hourly look is not urgent: one walk for the team, whatever end of the row an agent stands at.
      const hourly = proven && why.startsWith('nobody looked');
      if (hourly && book.hourly !== undefined && Math.abs(tick - book.hourly) < HOURLY_MARK_TICKS) continue; // taken: no claim for it
      if (o.hands.calm && !(await o.hands.calm().catch(() => true))) return undefined; // not into a fight; an unreadable one is the power look's to report
      if (far > BELT_PASS_TILES && o.hands.calm && !(await o.hands.calm(b.m.position).catch(() => true))) continue; // nor to a boiler under attack
      // One claim for all of them (the same boiler for every agent): a visit sees its neighbours, so one walker is enough.
      const lead = [...belted].sort((x, y) => keyOf(x.m).localeCompare(keyOf(y.m))).find((x) => dist(x.m.position, b.m.position) <= BELT_VISIT_TILES)!;
      if (tick - (failedAt.get(keyOf(lead.m)) ?? -Infinity) < FAILED_LOOK_TICKS) continue;
      const way = await wayTo(b.m.position, tick);
      if (!way) continue;
      if (o.boilerTeam && !(await o.boilerTeam.claim(lead.m, { runsDryInSeconds: secsOf(lead), chest: true }))) continue;
      if (hourly && (await o.boilerTeam?.takeHourly?.(tick).catch(() => true)) === false) {
        await o.boilerTeam?.release?.(lead.m).catch(() => {});
        continue;
      }
      const group = all.filter((x) => dist(x.m.position, b.m.position) <= BELT_VISIT_TILES).sort((x, y) => dist(me, x.m.position) - dist(me, y.m.position));
      for (const x of group) beltLookAt.set(keyOf(x.m), tick);
      let saw = 0;
      try {
        const r = await way(() => o.hands.round({ machines: group.map((x) => x.m), target, maxSeconds: o.maxSeconds ?? MAX_SECONDS, lookOnly: true, ...(s.signal ? { signal: s.signal } : {}) }));
        const facts = boilerFacts({ tick: await o.tick(), wall: 0 });
        const seen = group.flatMap((x) => facts.filter((f) => dist(f.m.position, x.m.position) < 0.5 && f.lookTick > x.lookTick));
        for (const x of seen) await noteLook(x);
        const empty = seen.filter((x) => x.items <= 0).length;
        saw = seen.length;
        const after = await o.tick();
        if (why === 'a sign that the coal stopped' && saw) await o.boilerTeam?.signsMark?.('walked', tick).catch(() => {});
        // Coal still on the belt proves nothing while a part of the coal path is lost: no settling, look again soon.
        // One such look is always made; more only while the sign is young.
        const again = !!told?.torn && (book.again === undefined || tick + SIGN_WAIT_TICKS - told.tick < SIGN_TICKS);
        if (saw === group.length && !empty && sign !== undefined) await o.boilerTeam?.signsMark?.(again ? 'again' : 'cleared', again ? tick + SIGN_WAIT_TICKS : after).catch(() => {});
        return { ran: true, ok: r.ok, quiet: true, line: `looked at ${seen.length} of ${group.length} belt-fed boilers at ${at(b.m.position)}, ${Math.round(far)} tiles away (${why}): ${empty ? `${empty} without coal` : 'all seen hold coal'}`, detail: { boiler: true, look: why } };
      } finally {
        if (!saw) failedAt.set(keyOf(lead.m), tick);
        await o.boilerTeam?.release?.(lead.m).catch(() => {});
      }
    }
    return undefined;
  };
  const pass = async (p: Pos): Promise<void> => { await o.boilerTeam?.passStarved?.(p).catch(() => {}); };
  const askedAt = new Map<string, number>(); // boiler -> tick its chosen agent was last asked aloud
  const boilerStep = async (tick: number, now: { tick: number; wall: number }, s: { signal?: AbortSignal; boundary?: boolean }): Promise<UpkeepReport | undefined> => {
    const episode = await shortageSince(tick, now); // before anything else: who knows no boiler still tells the others
    const list = boilerFacts(now);
    if (!list.length) return undefined;
    measure(list, now);
    const watered = list.filter((b) => b.status !== 'no_input_fluid'); // a boiler last seen with no water burns nothing: never fuelled
    if (!watered.length) {
      const dryOne = list[0];
      if (dryLineAt !== undefined && tick - dryLineAt < DRY_LINE_TICKS) return undefined;
      dryLineAt = tick;
      return { ran: false, ok: true, line: `the boiler at ${at(dryOne.m.position)} has no water: connect it to the pump`, detail: { boiler: true, noWater: at(dryOne.m.position) } };
    }
    const rate = rateOf(now);
    const theirs = new Map<string, { coal: number; tick: number; fedSince?: number; rose?: number }>(); // the team's last looks, by boiler
    /** The newest look at it, whoever made it. */
    const newest = (b: BoilerFact): BoilerFact => {
      const t = theirs.get(keyOf(b.m));
      return t && t.tick > b.lookTick ? { ...b, items: t.coal, lookTick: t.tick, ageSeconds: (tick - t.tick) / 60, status: t.coal > 0 ? b.status : 'no_fuel' } : b;
    };
    const secsOf = (x: BoilerFact) => {
      const b = newest(x), feed = feedState(b, now);
      return Math.max(0, lastsSeconds(b.items + (feed?.ok ? feed.spare ?? 0 : 0), rate) - b.ageSeconds);
    };
    const plain = target < 20 ? target : 20;
    // A trip is worth walking only when it adds a fill: the coal is under the line (what burns in 150 s, at least 25, at most a slot less 10) within the 180 s trigger,
    // and the fill is 10 coal or more; dry within 90 s always goes. A trip takes about 40 s and a long routine may delay it, so the line grows with the draw.
    const worth = (b: BoilerFact) => {
      const secs = secsOf(b);
      if (secs < BOILER_DRY_SECONDS) return true;
      const coal = secs * rate, line = Math.min(BOILER_STACK - MIN_FILL, Math.max(25, rate * TRIP_LEAD_SECONDS));
      return secs < BOILER_SOON_SECONDS && coal < line && boilerTarget(rate, plain) - Math.floor(coal) >= MIN_FILL;
    };
    // A burner inserter and a chest beside a boiler: the chest feeds it, so the chest is what upkeep serves.
    const feeds = new Map<BoilerFact, FeedFacts>();
    const belted = new Set<BoilerFact>(); // fed by a belt and seen with coal: nobody carries any there
    let doubted: string | undefined;
    const teamLooks = await o.boilerTeam?.looks?.().catch(() => undefined);
    for (const l of teamLooks ?? []) {
      const b = watered.find((x) => dist(x.m.position, l.position) < 0.5);
      if (b) theirs.set(keyOf(b.m), l);
    }
    for (const b of teamLooks ? watered : []) {
      const k = keyOf(b.m);
      if (theirs.has(k)) teamSeen.add(k);
      else if (teamSeen.delete(k)) { belts.delete(k); rebuilt.set(k, b.lookTick); }
    }
    for (const b of watered) {
      const k = keyOf(b.m), team = theirs.get(k);
      if (b.lookTick > (rebuilt.get(k) ?? -Infinity)) rebuilt.delete(k);
      if (!rebuilt.has(k) && (!team || b.lookTick > team.tick)) await noteLook(b); // this agent's own look counts for all
      if ((unseen.get(k)?.since ?? Infinity) < newest(b).lookTick) unseen.delete(k);
      const last = newest(b), rose = Math.max(team?.rose ?? -1, last.items > (boilerHad.get(k) ?? Infinity) ? last.lookTick : -1);
      if (last.items >= 3) fillingSince.delete(k);
      // It got fuel, however little: when it runs dry again, that is said again.
      if (last.items >= 3 || rose > (boilerRose.get(k) ?? Infinity)) { drySaid.delete(k); farSaid.delete(k); boilerShortSaid.delete(`${k} true`); boilerShortSaid.delete(`${k} not seen`); }
      boilerHad.set(k, last.items); boilerRose.set(k, Math.max(rose, boilerRose.get(k) ?? -1));
    }
    const empty = watered.filter((x) => newest(x).items <= 0);
    if (empty.length) await o.boilerTeam?.ranDry?.(empty.map((x) => ({ position: x.m.position, tick: newest(x).lookTick }))).catch(() => {});
    /** A boiler that was empty is seen with fuel again, whoever filled it: the plant needs a belt, unless one with fuel on it feeds it. */
    const fedAgain = async (): Promise<void> => {
      const were = await o.boilerTeam?.wereDry?.().catch(() => undefined);
      if (!were?.length) return;
      const now = { tick: await o.tick(), wall: 0 }, facts = boilerFacts(now);
      for (const w of were) {
        const x = facts.find((f) => dist(f.m.position, w.position) < 0.5);
        if (!x || x.lookTick < w.tick || x.items <= 0 || (await o.hands.guiOpen())) continue;
        const near = dist(await o.hands.position(), x.m.position) <= BELT_VISIT_TILES;
        if (!beltFeedOf(x) && near) await o.hands.screen?.().catch(() => {});
        const belt = beltFeedOf(x);
        if (belt && !belt.torn) {
          if (!near) continue; // looked at by whoever comes by
          const coal = await o.hands.beltCoal?.(belt.belt).catch(() => undefined); // a hover: fuel lies on it
          if (coal === undefined) continue;
          if (coal) { await o.boilerTeam?.beltFeeds?.(w.position).catch(() => {}); continue; }
        }
        await o.boilerTeam?.needsBelt?.(x.m.position, now.tick).catch(() => {});
        return;
      }
    };
    await fedAgain();
    // A feed is looked at on the map, never by walking: one not yet seen working when its boiler looks short, a known one now and then.
    for (const b of watered) {
      const k = keyOf(b.m), last = newest(b), r = feeding(b, now), checked = Math.max(r?.checked ?? -Infinity, feedCheckedAt.get(k) ?? -Infinity);
      if (beltFeedOf(b)) continue;
      const f = r ? undefined : feedOf(last, now, rate);
      const due = r?.chest
        ? tick - checked >= FEED_LOOK_TICKS || (episode !== undefined && checked < episode) || (last.items <= 0 && checked < last.lookTick)
        : !!f && f.coal > 0 && secsOf(b) < BOILER_SOON_SECONDS && tick - checked >= FEED_LOOK_TICKS;
      const inserter = r?.inserter ?? f?.inserter, chest = r?.chest ?? f?.chest;
      if (!due || !inserter || !chest || !o.hands.mapLook) continue;
      feedCheckedAt.set(k, tick);
      if (!(await lookAtFeed(inserter, chest))) continue;
      if (r) noteFeeding(b, r.inserter, r.chest, tick);
      else {
        const seen = feedOf(last, now, rate);
        if (seen && seen.coal > 0 && last.items > 0 && /^(working|waiting_for_space_in_destination)$/.test(seen.inserter.fact?.status ?? '')) noteFeeding(b, seen.inserter, seen.chest, tick);
      }
    }
    if (boilerTries >= MAX_BOILER_TRIES || (boilerNextAt !== undefined && tick < boilerNextAt)) return undefined;
    for (const b of watered) {
      const k = keyOf(b.m), until = feedDoubt.get(k), team = theirs.get(k);
      if (until !== undefined && until <= tick) { feedDoubt.delete(k); feedSaid.delete('nofeed@' + k); }
      if (until !== undefined && until > tick) continue; // the chest is not believed for now
      const belt = beltFeedOf(b);
      if (belt) {
        if (/^burner-/.test(belt.name)) markFed(o.memory, belt, now); // it takes its own coal from the belt
        const newer = !!team && team.tick > b.lookTick; // a look by anybody is proof for all
        const looks: Belt[] = [{ tick: b.lookTick, coal: b.items }, ...(team ? [{ tick: team.tick, coal: team.coal, ...(team.fedSince !== undefined ? { since: team.fedSince } : {}) }] : [])];
        for (const l of looks.sort((x, y) => x.tick - y.tick)) noteBelt(k, l, tick);
        if ((fedFills.get(k) ?? []).filter((t) => tick - t < BELT_DOUBT_TICKS).length >= 2) { // seen empty twice in 20 minutes: the belt brings nothing
          feedDoubt.set(k, tick + FEED_DOUBT_TICKS); fedFills.delete(k); o.memory.forget('feeding', k); belts.delete(k);
          doubted = `the coal belt at the boiler at ${at(b.m.position)} does not keep it fed: look whether coal comes to the ${belt.name} at ${at(belt.position)} and why not; until then the boiler is fuelled by hand`;
        } else if (!belt.torn && !brokenFeed.has(k)) {
          if (provenBelt(k)) noteFeeding(b, belt, undefined, belts.get(k)!.tick);
          if (newest(b).items >= 3 || feedState(newest(b), now)?.ok) belted.add(b);
        }
        continue;
      }
      const f = feedOf(newest(b), now, rate);
      if (!f) continue;
      // Proof that the chest feeds the boiler: its coal fell by 3 or more across two looks at least 30 s apart (a look after this agent's own fill counts as the first).
      const cl = f.chest.fact && f.chest.tick !== undefined ? { tick: f.chest.tick, coal: coalIn(f.chest.fact.contents) } : undefined;
      const cr = chestRef.get(keyOf(f.chest));
      if (cl && (!cr || cl.tick > cr.tick) && (!cr || (cl.tick - cr.tick) / 60 >= FALL_LOOKS_SECONDS)) {
        if (cr && cl.coal <= cr.coal - 3 && cl.tick - cr.tick <= 10 * 3600) fedProof.set(k, cl.tick);
        chestRef.set(keyOf(f.chest), cl);
      }
      if (f.inserter.fact?.status === 'waiting_for_space_in_destination' && f.inserter.tick !== undefined && f.coal > 0) fedProof.set(k, Math.max(fedProof.get(k) ?? 0, f.inserter.tick)); // it has coal to move and the boiler is full enough
      // The feed is doubted when (1) the boiler's coal falls across two looks at least 30 s apart to 3 or under, from 8 or under (an inserter holds it at 5), while the
      // chest is reckoned above 100; or (2) the boiler needed two hand fills within 10 minutes beside the chest. A boiler holding more than 5 falls whatever the inserter does.
      const ref = fallRef.get(k), fills = (fedFills.get(k) ?? []).filter((t) => tick - t < FEED_DOUBT_TICKS);
      let doubt = fills.length >= 2;
      if (f.coal <= FEED_CHEST_LOW || !ref) fallRef.set(k, b);
      else if (b.lookTick > ref.lookTick && (b.lookTick - ref.lookTick) / 60 >= FALL_LOOKS_SECONDS) {
        if (ref.items <= 8 && b.items <= 3 && b.items <= ref.items - 2) doubt = true;
        fallRef.set(k, b);
      }
      if (stopped(f.inserter) || (b.items < 3 && b.ageSeconds < FALL_LOOKS_SECONDS)) fedProof.delete(k); // without power or off, or seen nearly empty just now: the feed does not hold it
      if (doubt) { o.memory.forget('feeding', k); feedDoubt.set(k, tick + FEED_DOUBT_TICKS); fallRef.delete(k); fedProof.delete(k); fedFills.delete(k); if (!feedSaid.has('nofeed@' + k)) { feedSaid.add('nofeed@' + k); doubted = `the chest beside the boiler at ${at(b.m.position)} does not feed it: check the inserter; until then the boiler is fuelled by hand`; } continue; }
      if (fedProof.has(k) && f.coal > 0 && !f.broken && newest(b).items > 0) noteFeeding(b, f.inserter, f.chest, Math.max(feeding(b, now)?.checked ?? 0, Math.min(f.inserter.tick ?? 0, f.chest.tick ?? 0)));
      feeds.set(b, f);
    }
    if (doubted) return { ran: false, ok: true, line: doubted, detail: { boiler: true, feed: true } };
    // A feed that was seen to work and is now seen broken: one line with the cause and the repair. Only an empty boiler with power short is loaded by hand.
    const powerShortNow = episode !== undefined || (await allOut(tick));
    const held = new Set<BoilerFact>(); // no hand load: the repair is to the feed
    let repair: string | undefined;
    for (const b of watered) {
      const k = keyOf(b.m), bad = feedState(newest(b), now)?.bad;
      for (const said of [...feedSaid]) if (said.startsWith(`repair ${k} `) && said !== `repair ${k} ${bad?.part}`) feedSaid.delete(said);
      if (!bad) continue;
      if (!(newest(b).items <= 0 && powerShortNow)) held.add(b);
      if (!repair && !feedSaid.has(`repair ${k} ${bad.part}`)) { feedSaid.add(`repair ${k} ${bad.part}`); repair = bad.line; }
    }
    if (repair) return { ran: false, ok: true, line: repair, detail: { boiler: true, feed: true } };
    const robotFed = (b: BoilerFact) => { const s = feedState(newest(b), now); return !!s?.ok && !!s.robot; };
    for (const [b, f] of feeds) {
      if (feeding(b, now) && feedState(newest(b), now)?.bad) continue;
      const said = feedProblemLine(newest(b), f);
      if (said) return { ran: false, ok: true, line: said, detail: { boiler: true, feed: true } };
    }
    // SAFETY: a boiler that runs dry within BOILER_DRY_SECONDS is hand-fed although an inserter and a chest stand beside it: that pair is only an inference.
    // Three things keep the hand away: the feed chest seen falling or its inserter seen waiting (proven, FED_PROOF_TICKS); a remembered feed, whose chest
    // coal counts into the time to run dry; and a remembered robot chest (robotFed). The last two hold only while feedState is ok, which for a chest ends
    // when no look has checked it for FEED_LOOK_TICKS + FEED_LATE_TICKS. A feed seen broken holds the hand too, unless the boiler is empty and power short.
    const proven = (b: BoilerFact) => { const at0 = fedProof.get(keyOf(b.m)); return at0 !== undefined && tick - at0 < FED_PROOF_TICKS; };
    // A belt-fed boiler was seen with coal: the slot of 5 lasts seconds by the reckoning, but the belt refills it. When what was seen must have burnt
    // it is looked at: coal still there proves the belt, and from then on a look every 5 minutes does; none means a fill by hand.
    const due = watered.filter((b) => { const f = feeds.get(b); return !held.has(b) && !robotFed(b) && !belted.has(b) && (!f || f.broken || f.coal <= 0 || (secsOf(b) < BOILER_DRY_SECONDS && !proven(b))) && worth(b) && !skipped({ name: BOILER, position: b.m.position, ageSeconds: b.ageSeconds } as FuelEstimate, tick); }).sort((a, b) => secsOf(a) - secsOf(b));
    // No walk of this duty leads beyond the leash to a boiler that needs fuel, whoever it fell to and whatever the outage: it is told, once.
    const body = await o.hands.position(), far = (b: BoilerFact) => dist(body, b.m.position) > LEASH_TILES;
    const hand = due.filter((b) => !far(b));
    const low = hand.length ? [] : watered.filter((b) => { const f = feeds.get(b); return !!f && !f.broken && !held.has(b) && !robotFed(b) && f.coal < FEED_CHEST_LOW; });
    const serve = low.filter((b) => !far(b));
    const unsaidDark = !farDark && [...due, ...low].some(far) && (await blackout(tick)); // told before as an ordinary dry one
    const untold = [...due, ...low].filter((b) => far(b) && (!farSaid.has(keyOf(b.m)) || unsaidDark));
    if (untold.length && !hand.length && !serve.length) return await tellFar(untold, body, secsOf, boilerTarget(rate, plain), rate, tick, s);
    if (!hand.length) {
      const looked = watered.filter((b) => !(feedState(newest(b), now)?.ok && feeding(b, now)?.chest && feeding(b, now)!.checked >= episode!));
      const reach = looked.filter((b) => !(far(b) && secsOf(b) <= 0));
      const look = episode === undefined ? await beltLook([...belted], watered, secsOf, rate, tick, now, s) : await shortageLook(reach, episode, tick, s, reach.length < looked.length);
      if (look) return look;
      if (!serve.length) return undefined;
    }
    if (await o.hands.guiOpen()) return undefined;
    if ((await o.hands.cursor()) && (hand.length ? secsOf(hand[0]) > 0 : true)) return undefined;
    // The nearest agent goes: a job a teammate is clearly nearer to is left to it, for a while.
    const jobs = hand.length ? hand : serve, team = await teamPlaces();
    const me = team.length ? await o.hands.position() : undefined;
    // A boiler no coded trip goes to (too far, at a nest) is passed over: the next one is taken.
    let b: BoilerFact | undefined, mine = false, has: boolean | undefined;
    const noFuelAt: Pos[] = []; // plants nobody is sent to
    for (const x of jobs) {
      // one that runs out of fuel is one agent's, however far (BoilerTeam.starved)
      const starved = !!o.trips?.long && secsOf(x) < BOILER_SOON_SECONDS;
      if (starved && noFuelAt.some((p) => dist(p, x.m.position) <= PLANT_TILES)) continue;
      if (starved) has ??= (await coalAtHand(now, 1)) > 0 || !!fuelBesidesCoal(o.memory, x.m.position);
      const fallsTo = starved ? await o.boilerTeam?.starved?.(x.m.position, await o.hands.position(), has).catch(() => undefined) : undefined;
      if (fallsTo === 'none') { noFuelAt.push(x.m.position); continue; }
      mine = starved && (fallsTo ?? !o.boilerTeam);
      o.trips?.long?.(mine ? true : starved && o.boilerTeam?.starved ? false : undefined);
      if (!mine && me && leaveIt(keyOf(x.m), x.m.position, me, team, tick)) continue;
      if (o.trips && dist(await o.hands.position(), x.m.position) > AT_BOILER && (await o.trips.beyond?.(x.m.position))) {
        if (mine) await pass(x.m.position);
        continue;
      }
      b = x;
      break;
    }
    if (!b) return undefined;
    // every boiler reckoned empty is a sign too; one that a belt feeds and that was seen with coal is not empty
    const way = await wayTo(b.m.position, tick, watered.every((x) => !belted.has(x) && secsOf(x) <= 0), jobs.map((x) => x.m.position));
    if (!way) return undefined;
    if (!hand.length) {
      const r = await way(() => chestTrip(b, feeds.get(b)!, tick, now, s, secsOf(b)));
      if (mine && r && !r.ok) await pass(b.m.position);
      return r;
    }
    const k = keyOf(b.m), feed = feeds.get(b);
    let belt = beltFeedOf(b);
    const fresh = (x: BoilerFact) => (tick - x.lookTick) / 60 <= FRESH_SECONDS;
    let seen = newest(b);
    // Said to be dry, and there is still nothing to put in: no walk for another look yet.
    if (!fresh(seen) && tick - (drySaid.get(k) ?? -Infinity) < FEED_GAP_TICKS && (await coalAtHand(now, 1)) <= 0) {
      boilerNextAt = tick + QUICK_GAP_TICKS;
      return { ran: false, ok: false, quiet: true, line: `the boiler at ${at(b.m.position)} was said to be dry and there is still nothing to put in`, detail: { boiler: true } };
    }
    if (o.boilerTeam && !(await o.boilerTeam.claim(b.m, { runsDryInSeconds: secsOf(b) }))) return undefined; // a teammate goes, or fuelled it and it lasts
    boilerTries++;
    let reported = false, soon = false; // soon: a second look right after one that failed
    const report = async (r: Parameters<BoilerTeam['report']>[1]) => { if (s.signal?.reason === ORDER_STOP) return; reported = true; return o.boilerTeam?.report(b.m, r).catch(() => {}); };
    try {
      const deadline = now_() + (o.maxSeconds ?? MAX_SECONDS) * 1000;
      const left = () => deadline - now_();
      const goal = boilerTarget(rate, plain), where = at(b.m.position), per = r1(rate * 60);
      const group = [b, ...watered.filter((x) => x !== b && dist(x.m.position, b.m.position) <= BELT_VISIT_TILES)];
      let failed = ''; // why the last look at it failed
      const message = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 200);
      const whyNot = (r: RefuelResult) => {
        for (const x of r.unreachable) if (x.reason === GONE) forget({ name: x.name, position: { x: x.x, y: x.y } });
        failed = r.unreachable.find((x) => dist(x, b.m.position) < 0.5)?.reason ?? (r.ok ? 'it did not come into view' : r.reason);
      };
      let dryToo: BoilerFact[] = []; // the others of its row that the look showed dry
      /** Walks to the boiler if need be and hovers it, and the others of its row; false: nothing was seen of it. */
      const lookAtIt = async (): Promise<boolean> => {
        try {
          const r = await way(() => o.hands.round({ machines: group.map((x) => x.m), target: goal, maxSeconds: Math.max(3, left() / 1000), lookOnly: true, ...(s.signal ? { signal: s.signal } : {}) }));
          whyNot(r);
        } catch (e) {
          if (s.signal?.aborted) throw e;
          failed = message(e);
        }
        const saw = boilerFacts({ tick: await o.tick(), wall: 0 }).filter((x) => x.lookTick >= tick && group.some((y) => dist(x.m.position, y.m.position) < 0.5));
        for (const x of saw) await noteLook(x);
        const it = saw.find((x) => dist(x.m.position, b.m.position) < 0.5);
        if (it) { seen = it; unseen.delete(k); }
        dryToo = saw.filter((x) => x !== it && x.items <= 0);
        return !!it;
      };
      let empties: BoilerFact[] = [b]; // the boilers this walk brings fuel for
      /** The boilers of this plant that run out: whoever writes an ask, it covers each of them. */
      const starving = () => (secsOf(seen) < BOILER_SOON_SECONDS ? [b, ...watered.filter((x) => x !== b && !belted.has(x) && !held.has(x) && !robotFed(x) && dist(x.m.position, b.m.position) <= PLANT_TILES && secsOf(x) < BOILER_SOON_SECONDS)] : []);
      const askFor = (boilers: number) => Math.max(needs(), STARVED_COAL * boilers);
      const wayIn = fuelWay(o.memory, [b.m.position]); // before a new screen takes the place of the one that showed a lost piece
      /** Next to the boiler: a feed that an older screen showed gone, or that nobody saw yet, may stand now. */
      const standsAgain = async (): Promise<void> => { if (!belt || belt.torn) { await o.hands.screen?.().catch(() => {}); belt = beltFeedOf(b) ?? belt; } };
      /** The look shows that nothing is due. */
      const fine = () => (belt && !belt.torn && !brokenFeed.has(k) ? seen.items >= 3 : lastsSeconds(seen.items, rate) >= BOILER_SOON_SECONDS);
      const looked = (what: string): UpkeepReport => ({ ran: true, ok: true, quiet: true, line: `looked at the boiler at ${where}: ${what}`, detail: { boiler: true, look: 'was it dry' } });
      // One that a belt feeds is looked at before anybody goes for coal: rebuilt or not, the belt fills it.
      let cause: string | undefined;
      /** Finds why the belt does not feed it; true: it does, the boiler was only just seen empty. */
      const filling = async (): Promise<boolean> => {
        if (!belt || fine() || cause) return false;
        cause = await beltCause(b.m, belt, wayIn.arms.length ? wayIn : fuelWay(o.memory, [b.m.position]), tick);
        return cause === 'filling';
      };
      const FILLS = 'fuel lies before its inserter, which fills it now';
      const needs = () => Math.max(1, goal - Math.floor(secsOf(seen) * rate));
      // A full slot that lasts under the trigger: hand-fuelling cannot keep up, so trips are 5 minutes apart. A feed chest beside it has its own service: no gap, no advice.
      const cannot = () => !feed && !belt && lastsSeconds(goal, rate) < BOILER_SOON_SECONDS;
      const later = () => tick + (cannot() ? FEED_GAP_TICKS : QUICK_GAP_TICKS);
      const advise = async (): Promise<string> => {
        if (feed || belt || lastsSeconds(goal, rate) >= ADVICE_SLOT_SECONDS || (adviceAt !== undefined && tick - adviceAt < ADVICE_MODEL_TICKS)) return '';
        adviceAt = tick;
        const advice = `The boiler burns about ${per} coal a minute: I am walking to it every trip. Build a feed now: a chest beside the boiler with a burner inserter between them (place_inserter), then fill the chest: I keep the chest topped up`;
        await o.boilerTeam?.advise?.(b.m, advice).catch(() => {});
        return ` ${advice}.`;
      };
      /** dry: seconds its fuel lasts. That the power is down or short is said only when that was seen; that it is dry, only when it was. */
      const says = async (dry: number, too = '', notSeen?: string) => (notSeen ? `the boiler at ${where} was not seen (${notSeen}); ${dry > 0 ? `it is reckoned to run dry in about ${mins(dry)}` : 'it is reckoned dry'}: somebody has to look`
        : dry > 0 ? `the boiler at ${where} runs dry in about ${mins(dry)}: power will drop`
          : `the boiler at ${where}${too} is dry${(await allOut(tick)) ? ': power is down' : episode !== undefined ? ': power is short' : ''}`) + (cause ? `; ${cause}` : '');
      /** Tells the agent and the team that it is short of fuel, with nothing at hand to put in. notSeen: why nobody saw it. */
      const shortOf = async (took: string[], notSeen?: string): Promise<UpkeepReport> => {
        boilerNextAt = later();
        const dry = secsOf(seen), count = starving().length, need = askFor(count);
        const other = fuelBesidesCoal(o.memory, b.m.position, wayIn.path);
        const much = other ? Math.max(Math.ceil(need * o.burn.joules('coal') / o.burn.joules(other.item)), other.item === 'solid-fuel' ? STARVED_SOLID * count : 0) : need;
        if (count && !other) await o.boilerTeam?.noFuel?.(b.m.position).catch(() => {});
        const bring = other ? `no coal is known: take about ${much} ${other.item} from the ${other.name} at ${at(other.position)}` : `about ${need} coal are needed: bring coal`;
        const others = notSeen ? [] : dryToo, state = (d: number) => (notSeen ? 'not seen' : `${d <= 0}`);
        const too = dry <= 0 && others.length ? ` (and ${others.map((x) => at(x.m.position)).join('; ')})` : '';
        const all = dry <= 0 ? [b, ...others] : [b];
        if (dry <= 0) for (const x of all) drySaid.set(keyOf(x.m), tick);
        const heard = await report({ short: { runsDryInSeconds: dry, wanted: `${cause ? `${cause}. Until then ${bring}` : bring}${too && `. Dry too:${too}`}`, ...(notSeen ? { unseen: notSeen } : {}) } });
        // The one it fell to is asked even when a teammate said it: at most once in 10 minutes.
        const due = mine && tick - (askedAt.get(k) ?? -Infinity) >= ADVICE_TICKS;
        if (due) askedAt.set(k, tick);
        const quiet = mine ? !due : heard || boilerShortSaid.has(`${k} ${state(dry)}`);
        for (const x of all) boilerShortSaid.add(`${keyOf(x.m)} ${state(dry)}`);
        const none = `${took.join('; ') || 'no chest known'}`;
        return { ran: false, ok: false, ...(quiet ? { quiet } : {}), line: `${await says(dry, too, notSeen)}; ${other ? `${bring}: you carry no coal and no remembered chest holds any (${none})` : `bring coal: you carry none and no remembered chest holds any (${none}); about ${need} coal fill it for ${Math.round(BOILER_LASTS_MIN)} min at ${per} coal a minute`}.${await advise()}`, detail: { boiler: true, need } };
      };
      /** A look at it failed: why, once that is to be told (the second in a row, or 60 s after the first); until then the next one comes soon. */
      const stillUnseen = async (): Promise<string | undefined> => {
        if (s.signal?.aborted || failed === GONE) return undefined;
        const n = unseen.get(k) ?? { since: tick, looks: 0 };
        unseen.set(k, { ...n, looks: n.looks + 1 });
        if (n.looks + 1 >= UNSEEN_LOOKS || (await o.tick()) - n.since >= UNSEEN_TICKS) return failed;
        soon = true;
        return undefined;
      };
      const notSeen = async (took: string[]): Promise<UpkeepReport> => { const why = await stillUnseen(); return why ? await shortOf(took, why) : looked(`not seen: ${failed}`); };
      if (fresh(seen)) await standsAgain();
      if (belt) {
        if ((seen.items >= 3 || seen.ageSeconds > BOILER_SOON_SECONDS) && !fresh(seen) && !(await lookAtIt())) return await notSeen([]);
        if (fresh(seen)) await standsAgain();
        if (fresh(seen) && fine()) { boilerTries = 0; return looked('the belt feeds it'); }
        if (fresh(seen) && (await filling())) return looked(FILLS);
      }
      // a starved plant gets fuel for every empty boiler of it in one walk
      empties = mine && starving().length ? starving() : [b];
      const need = empties.length > 1 ? askFor(empties.length) : needs(), wait = later();
      const { carried, took } = await way(() => takeCoal(now, need, left, s.signal, feed ? [feed.chest.position] : [], need, secsOf(seen) < BOILER_DRY_SECONDS ? need : 0));
      // Last seen empty, with no coal but another fuel known: the model is asked from here, nobody walks there to look.
      const askFromHere = !belt && seen.items <= 0 && !!fuelBesidesCoal(o.memory, b.m.position, wayIn.path);
      if (carried <= 0 && !askFromHere && (!fresh(seen) || (group.length > 1 && !dryToo.length))) {
        const wasSeen = fresh(seen);
        if (!(await lookAtIt()) && !wasSeen) return await notSeen(took); // seen dry a moment ago is enough
        await standsAgain();
        if (fine()) { boilerTries = 0; return looked('it holds fuel'); }
        if (await filling()) return looked(FILLS);
      }
      if (cannot()) boilerNextAt = wait;
      if (carried <= 0) return await shortOf(took);
      fillTicks.push(tick);
      if (feed || belt) fedFills.set(k, [...(fedFills.get(k) ?? []).filter((t) => tick - t < BELT_DOUBT_TICKS), tick]);
      if (fillTicks.length > 20) fillTicks.shift();
      const wasFresh = fresh(seen), before = secsOf(seen);
      /** The fill did not come to it: told as what was last known of it. */
      const missed = async (): Promise<string | undefined> => {
        const why = wasFresh ? undefined : await stillUnseen();
        if (!soon) boilerNextAt = wait;
        if ((wasFresh || why) && failed !== GONE) await report({ short: { runsDryInSeconds: before, wanted: `fuel is on the way but does not reach it (${failed}): about ${askFor(starving().length)} coal are needed`, ...(why ? { unseen: why } : {}) } });
        return why;
      };
      let r: RefuelResult;
      try {
        r = await way(() => o.hands.round({ machines: empties.map((x) => x.m), priority: [b.m], target: empties.length > 1 ? Math.max(STARVED_COAL, Math.min(goal, Math.floor(carried / empties.length))) : goal, maxSeconds: Math.max(3, left() / 1000), ...(s.signal ? { signal: s.signal } : {}) }));
      } catch (e) {
        o.hands.changed('inventory'); o.hands.changed('at');
        failed = message(e);
        await missed();
        if (mine) await pass(b.m.position);
        return { ran: true, ok: false, line: `fuelling the boiler at ${where} failed: ${failed}. Look at it and fuel it yourself (refuel_round).` };
      }
      await byHand(r, deadline - (o.maxSeconds ?? MAX_SECONDS) * 1000);
      samples.delete(k); // the count changed by our hand: the next two looks measure
      if (feed) await o.hands.look?.({ name: feed.inserter.name, position: feed.inserter.position }).catch(() => {}); // the hover: is the inserter at the boiler waiting for room?
      const row = r.machines.find((m) => m.name === BOILER && (empties.length === 1 || dist(m, b.m.position) < 0.5));
      if (mine && !r.machines.some((m) => m.added > 0)) await pass(b.m.position);
      const last = boilerFacts({ tick: await o.tick(), wall: 0 }).find((x) => dist(x.m.position, b.m.position) < 0.5 && x.lookTick >= tick);
      const holds = row?.now ?? 0, full = last?.items ?? holds, lasts = Math.round(lastsSeconds(full, rate) / 6) / 10; // holds: items of any fuel, full: counted in coal
      if (row && !row.added && last) { seen = last; if (fine()) { boilerTries = 0; await noteLook(last); return looked('it holds fuel'); } }
      if (!cause && row?.had === 0 && (seen.items = 0, await filling())) cause = undefined;
      const dry = wasFresh || row?.had === undefined ? before : lastsSeconds(row.had, rate);
      if (!row && !last) {
        whyNot(r);
        await missed();
      } else if (!r.ok || !row || holds === 0 || lastsSeconds(full, rate) < BOILER_SOON_SECONDS) {
        boilerNextAt = wait;
        if (last) await noteLook(last);
        const left_ = starving().filter((x) => (r.machines.find((m) => dist(m, x.m.position) < 0.5)?.now ?? 0) < STARVED_COAL).length;
        await report({ short: { runsDryInSeconds: lastsSeconds(full, rate), wanted: `about ${askFor(left_)} coal are needed: bring coal` } });
      } else {
        boilerTries = 0; // a fill that lasts: the cap is for attempts that fail
        drySaid.delete(k);
        for (const state of [true, false]) boilerShortSaid.delete(`${k} ${state}`);
        if (last) await noteLook(last);
        await report({ coal: Math.round(full), lastsMinutes: lasts });
      }
      const wasEmpty = r.machines.filter((m) => m.name === BOILER && m.had === 0 && m.added > 0);
      if (wasEmpty.length) await o.boilerTeam?.ranDry?.(wasEmpty.map((m) => ({ position: { x: m.x, y: m.y }, tick }))).catch(() => {});
      await fedAgain();
      return { ran: true, ok: r.ok, line: `${await says(dry, '', row || last || wasFresh ? undefined : failed)}; fuel upkeep went to it first (done for you, it walked): ${[...took, `added ${row?.added ?? 0} coal, it holds ${holds} now, enough for about ${lasts} min at ${per} coal a minute`, ...(r.ok ? [] : [r.reason]), ...unreach(r)].join('; ')}; the bag now holds about ${r.left} coal.${await advise()}`, detail: { boiler: true, added: row?.added ?? 0, holds, lasts } };
    } finally {
      if (!reported) { // nothing to report, or it threw before: the claim goes, the next try waits
        boilerNextAt = Math.max(boilerNextAt ?? 0, tick + (soon ? UNSEEN_TICKS / 2 : QUICK_GAP_TICKS));
        await o.boilerTeam?.release?.(b.m).catch(() => {});
      }
    }
  };
  /** Boiler -> the first of the failed looks at it since it was last seen, and how many. */
  const unseen = new Map<string, { since: number; looks: number }>();
  /** Boiler -> when it was last said to be dry with nothing at hand to put in, and since when one was seen dry with fuel before its inserter. */
  const drySaid = new Map<string, number>(), fillingSince = new Map<string, number>();
  const farSaid = new Set<string>(); // boilers beyond the leash that were reported, until one is seen with fuel
  /** Why a belt-fed boiler was seen dry, from the screen and the belt in front of it; undefined: not found. */
  const beltCause = async (b: Machine, belt: BeltFeed, way: FuelWay, tick: number): Promise<'filling' | string | undefined> => {
    await o.hands.screen?.().catch(() => {});
    const broken = await brokenIn(b, way);
    const lies = belt.torn ? undefined : await o.hands.beltCoal?.(belt.belt).catch(() => undefined);
    if (!lies) return broken ?? (lies === false ? emptyCause(o.memory, way) : undefined);
    await o.hands.look?.(belt).catch(() => {});
    const status = knownEntities().find((e) => e.name === belt.name && dist(e.position, belt.position) < 0.5)?.fact?.status, stopped = /^no_(fuel|power)$/.test(status ?? '');
    const since = fillingSince.get(keyOf(b)) ?? tick;
    fillingSince.set(keyOf(b), since);
    if (!stopped && tick - since < FILL_TICKS) return 'filling';
    return (!stopped && broken) || `fuel lies on the belt at ${at(belt.belt.position)} but the ${belt.name} at ${at(belt.position)} does not put it in${status ? ` (${status})` : ''}: look at it`;
  };

  /** One trip to the feed chest of a boiler: coal from the known source (up to FEED_CHEST_FILL) into the chest, then a look at it. */
  const chestTrip = async (b: BoilerFact, f: FeedFacts, tick: number, now: { tick: number; wall: number }, s: { signal?: AbortSignal }, dry: number): Promise<UpkeepReport | undefined> => {
    if (o.boilerTeam && !(await o.boilerTeam.claim(b.m, { runsDryInSeconds: dry, chest: true }))) return undefined; // a teammate serves it
    boilerTries++;
    let reported = false;
    try {
      const deadline = now_() + (o.maxSeconds ?? MAX_SECONDS) * 1000;
      const left = () => deadline - now_();
      const where = at(f.chest.position), held = Math.round(f.coal);
      const { carried, took } = await takeCoal(now, FEED_CHEST_FILL, left, s.signal, [f.chest.position], 0);
      if (carried <= 0) {
        boilerNextAt = tick + QUICK_GAP_TICKS;
        return { ran: false, ok: false, line: `the feed chest at ${where} beside the boiler holds about ${held} coal; bring coal for it: you carry none and no remembered chest holds any (${took.join('; ') || 'no chest known'}).`, detail: { boiler: true, feedChest: true } };
      }
      const fail = (why: string): UpkeepReport => { boilerNextAt = tick + QUICK_GAP_TICKS; return { ran: true, ok: false, line: `the feed chest at ${where} beside the boiler holds about ${held} coal; filling it failed: ${why}. The coal is in your bag; put it in the chest yourself.`, detail: { boiler: true, feedChest: true } }; };
      const here = await o.hands.position();
      if (dist(here, f.chest.position) > 6) {
        const w = await o.hands.walkTo(f.chest.position, 3.5, Math.max(1000, left() - 3000));
        if (!w.ok) return fail(`could not walk to it (${w.reason})`);
      }
      if (!o.hands.putStacks) return fail('no way to put stacks into a chest');
      const put = await o.hands.putStacks({ name: f.chest.name, position: f.chest.position }, 'coal', Math.min(carried, FEED_CHEST_FILL)).catch((e) => ({ ok: false as const, reason: String(e?.message ?? e), moved: 0 }));
      await o.hands.clearCursor?.().catch(() => {});
      o.hands.changed('inventory');
      const moved = 'moved' in put ? put.moved ?? 0 : 0;
      if (moved > 0) { chestNote.set(keyOf(f.chest), { tick, coal: f.coal + moved }); worked.clear(); }
      await o.hands.look?.({ name: f.chest.name, position: f.chest.position }).catch(() => {}); // the hover: the fact is fresh
      await o.hands.look?.({ name: f.inserter.name, position: f.inserter.position }).catch(() => {});
      if (moved <= 0) return fail(put.ok ? 'no stack went in' : put.reason);
      boilerTries = 0;
      reported = true;
      await o.boilerTeam?.report(b.m, { chestCoal: moved }).catch(() => {});
      return { ran: true, ok: true, line: `feed chest topped up: ${moved} coal into the ${f.chest.name} at ${where} (it held about ${held}); its burner inserter feeds the boiler at ${at(b.m.position)}${took.length ? `; ${took.join('; ')}` : ''}.`, detail: { boiler: true, feedChest: true, moved } };
    } finally {
      if (!reported) { if (boilerNextAt === undefined || boilerNextAt <= tick) boilerNextAt = tick + QUICK_GAP_TICKS; await o.boilerTeam?.release?.(b.m).catch(() => {}); }
    }
  };

  // A boiler seen with no water for over 2 minutes while another one works is offered once to the model as a tidy job (never picked up by code).
  const noWaterSince = new Map<string, number>(), tidyOffered = new Set<string>();
  const tidyBoilers = (now: { tick: number; wall: number }): UpkeepReport | undefined => {
    const list = boilerFacts(now);
    for (const b of list) {
      const k = keyOf(b.m);
      if (b.status !== 'no_input_fluid') noWaterSince.delete(k);
      else if (!noWaterSince.has(k)) noWaterSince.set(k, b.lookTick);
    }
    if (!list.some((b) => b.status === 'working')) return undefined;
    const dead = list.find((b) => b.status === 'no_input_fluid' && now.tick - noWaterSince.get(keyOf(b.m))! > TIDY_TICKS && !tidyOffered.has(keyOf(b.m)));
    if (!dead) return undefined;
    tidyOffered.add(keyOf(dead.m));
    return { ran: false, ok: true, line: `Tidy job: the boiler at ${at(dead.m.position)} is not connected to the pump (no water for over 2 min) while another boiler works: pick it up.`, detail: { tidy: at(dead.m.position) } };
  };

  /** Burner drills that mine coal as last looked at: every machine's fuel comes from them, so they are never left to run dry. */
  const feeders = (now: { tick: number; wall: number }): Machine[] =>
    o.memory.keys('at').map((k) => o.memory.recall<Hovered>('at', k, now)?.value).filter((v): v is Hovered => !!v?.position && v.mining_target?.name === 'coal')
      .map((v) => ({ name: v.name, position: v.position }));
  /** Drills whose last look shows something other than coal under them. */
  const drillsElsewhere = (now: { tick: number; wall: number }): Machine[] =>
    latestLooks(now).filter((l) => !!l.h.mining_target && l.h.mining_target.name !== 'coal').map((l) => l.m);
  const isFeeder = (list: Machine[], e: { name: string; position: Pos }) => list.some((f) => f.name === e.name && dist(f.position, e.position) < 0.5);
  /** Where fuel is scarce a burner drill counts as a source of coal unless its last look shows something else under it: a dry one may show no target. */
  const isSource = (now: { tick: number; wall: number }) => {
    const feed = feeders(now), elsewhere = drillsElsewhere(now);
    return (e: { name: string; position: Pos }): boolean => !isFeeder(elsewhere, e) && (e.name === 'burner-mining-drill' || isFeeder(feed, e));
  };
  const coalPatch = (now: { tick: number; wall: number }, from: Pos): Pos | undefined => coalPatches(o.memory, now, from)[0];

  /** The coal that could be brought to machines now: the bag, and what the known sources give. A chest a coal drill fills that nobody looked into counts as enough for one visit. */
  const coalAtHand = async (now: { tick: number; wall: number }, need: number): Promise<number> => {
    const bag = (await o.hands.carried('coal')) ?? 0;
    if (bag >= need) return bag;
    return coalChests(o.memory, now, await o.hands.position(), Math.max(1, need - bag)).reduce((sum, c) => {
      const keep = !c.partner && feedsMachine(o.memory, now, c.position) ? COAL_FEED_KEEP : 0;
      return sum + Math.max(0, (c.known ?? c.estimate?.count ?? FEW_MACHINES * MIN_FILL) - keep);
    }, bag);
  };
  /** The coal a round must have at hand to be worth the walk; it fills what it can. */
  const worthOf = (need: number): number => Math.min(need, MIN_FILL);
  const needOf = (list: FuelEstimate[]): number => Math.ceil(list.reduce((s, e) => s + Math.max(0, target - e.seconds / (o.burn.joules('coal') / e.watts)), 0));
  /** While the wait after idle rounds runs: coal came to hand that was not there after the last of them. */
  const coalIsBack = async (now: { tick: number; wall: number }): Promise<boolean> => {
    if (!shortSince || now.tick - stockLookAt < QUICK_GAP_TICKS || (await o.hands.guiOpen()) || (await o.hands.cursor())) return false;
    stockLookAt = now.tick;
    const enough = FEW_MACHINES * MIN_FILL;
    if ((await coalAtHand(now, enough)) < enough) return false;
    idleWait = 0; shortSince = false;
    return true;
  };
  /** While the wait after idle rounds runs: a coal source stands dry and there is any coal for it. It is not held back longer than QUICK_GAP_TICKS. */
  const drySourceDue = async (now: { tick: number; wall: number }): Promise<boolean> => {
    if (idleWait <= 0 || sourceTries >= MAX_QUICK || now.tick - sourceTryAt < QUICK_GAP_TICKS) return false;
    const source = isSource(now);
    return estimateFuel(o.memory, now, o.burn).some((e) => e.seconds <= 0 && !e.unknown && source(e) && !supplied(e) && !skipped(e, now.tick)) && (await coalAtHand(now, 1)) > 0;
  };
  /** A round (or the walk to its coal) is over. moved: machines got fuel, or a full furnace was emptied. A round that moved nothing makes the next one wait longer. */
  const roundOver = async (tick: number, moved: boolean, wait: number): Promise<void> => {
    sourceTryAt = tick;
    if (moved) { idleWait = 0; shortSince = false; sourceTries = 0; nextAt = tick + wait; return; }
    idleWait = Math.max(wait, Math.min(MAX_IDLE_GAP_TICKS, 2 * idleWait));
    nextAt = tick + idleWait;
    const enough = FEW_MACHINES * MIN_FILL;
    shortSince = (await coalAtHand({ tick, wall: 0 }, enough).catch(() => enough)) < enough;
    stockLookAt = tick;
  };
  const describe = (l: FuelEstimate[]) => l.map((e) => `${e.name} at ${at(e.position)} (${e.unknown ? `seen idle ${mins(e.ageSeconds)} ago, state unknown` : e.seconds < 1 ? 'no fuel' : `about ${mins(e.seconds)} left`})`).join('; ');
  /** That fuel is missing and which machines stand still for it: said once, then not again until a round has fuelled something. */
  const missingLine = async (now: { tick: number; wall: number }, list: FuelEstimate[], took: string[] = []): Promise<string | undefined> => {
    if (missingSaid || notes >= maxNotes) return undefined;
    missingSaid = true; notes++;
    const bag = (await o.hands.carried('coal')) ?? 0, patch = coalPatch(now, await o.hands.position());
    const first = [...list].sort((a, b) => a.seconds - b.seconds).slice(0, NAMED_MACHINES);
    return `Fuel upkeep: ${describe(first)}${list.length > first.length ? ` and ${list.length - first.length} more` : ''} runs low but ${bag > 0 ? `you carry only ${bag} coal and no remembered chest holds enough` : 'you carry no coal and no remembered chest holds any'}${took.length ? ` (${took.join('; ')})` : ''}. ` +
      `Get coal now (gather coal${patch ? `; the nearest coal patch you know is around ${at(patch)}` : '; none is charted yet, look at the map'}) and it is refuelled soon after. No fuel round walks until then, and this is said once.`;
  };

  /** Takes coal from the remembered coal chests (one implementation with the refuel round: rig/src/routines/refuel.ts). Returns what happened, for the line. */
  const takeCoal = async (now: { tick: number; wall: number }, need: number, left: () => number, signal?: AbortSignal, skip: Pos[] = [], urgent = 0, boiler = 0): Promise<{ carried: number; took: string[]; refused: Pos[] }> => {
    // urgent: the coal the dry or low machines need in the bag; while the bag is under it a chest at the goal is emptied for them
    const gone: Machine[] = [];
    const hands = { ...o.hands, takeFrom: async (e: Machine, item: string) => { const r = await o.hands.takeFrom(e, item); if (!r.ok && r.reason === 'not found') gone.push(e); return r; } };
    const { carried, took, refused } = await takeCoalFromChests(hands, o.memory, { now, need, left, ...(signal ? { signal } : {}), skip, urgent, boiler });
    for (const e of gone) forget({ name: e.name, position: e.position }); // it stands no more: no second walk
    return { carried, took, refused };
  };
  /** What a round took out of furnaces, for the line. */
  const collected = (r: RefuelResult): string[] => r.machines.filter((m) => m.took).map((m) => `took ${Object.entries(m.took!).map(([n, c]) => `${c} ${n}`).join(' and ')} from the ${m.name} at ${m.x}, ${m.y}`);
  /** What the round saw of each machine it fuelled, after the fuel went in (the look it recorded): the claim and the goal check read the same numbers. */
  const after = (r: RefuelResult): string[] => { const f = r.machines.filter((m) => m.added > 0 && m.now !== undefined); return f.length ? [`after fuelling: ${f.map((m) => `${m.name} at ${m.x}, ${m.y} holds ${m.now} fuel${m.status ? `, ${m.status}` : ''}`).join('; ')}`] : []; };
  const COLLECT = { items: FURNACE_OUTPUTS, above: HALF_STACK };
  const unreach = (r: RefuelResult) => (r.unreachable.length ? [`could not reach ${r.unreachable.map((u) => `${u.name} at ${u.x}, ${u.y}: ${u.reason}`).join(', ')}`] : []);

  // Watch rounds: tours that look at the machines of a sustained working goal, so the window has samples. State per goal.
  const watchState = new Map<string, { sinceReset: number; total: number }>();
  let lastWatch: number | undefined, watchRuns = 0;
  const watchDue = (w: WatchSpec | undefined, tick: number): Machine[] => {
    if (!w || !w.machines.length || watchRuns >= maxWatch) return [];
    if (lastWatch !== undefined && tick - lastWatch < watchGap) return [];
    const need = Math.ceil((w.sustainMinutes * 60) / (watchGap / 60)) + 1;
    const st = watchState.get(w.goal) ?? { sinceReset: 0, total: 0 };
    if (st.sinceReset >= need || st.total >= 3 * need) return [];
    return w.machines;
  };

  /** A machine an inserter supplies gets no coal carried to it and no walk for it, until it stays dry. The boiler keeps its own rung. */
  let tickNow = 0;
  const supplied = (m: Machine): boolean => {
    if (m.name === BOILER) return false;
    const state = fedState(o.memory, m, { tick: tickNow, wall: 0 });
    return state !== 'broken' && (state !== 'no' || suppliedByInserter(o.memory, m));
  };
  /** The newest look at each machine. */
  const latestLooks = (now: { tick: number; wall: number }) => {
    const latest = new Map<string, { m: Machine; h: Hovered; tick: number }>();
    for (const k of o.memory.keys('at')) {
      const f = o.memory.recall<Hovered>('at', k, now);
      if (!f?.value.position) continue;
      const m = { name: f.value.name, position: f.value.position }, key = keyOf(m);
      if ((latest.get(key)?.tick ?? -1) < f.tick) latest.set(key, { m, h: f.value, tick: f.tick });
    }
    return [...latest.values()];
  };
  const fedLookedAt = new Map<string, number>();
  /**
   * Supplied and belt-fed machines (rig/src/fed.ts): a dry one is followed, and one that stayed dry or whose last seen fuel is spent is
   * hovered when it is on screen (never walked to for this). What no coal reaches is told, at most every 10 minutes.
   */
  const fedStep = async (now: { tick: number; wall: number }, s: { boundary?: boolean }): Promise<UpkeepReport | undefined> => {
    const spent: Machine[] = [];
    for (const l of latestLooks(now)) {
      if (l.m.name === BOILER) continue;
      const bySight = suppliedByInserter(o.memory, l.m);
      if (!bySight) dropSeen(o.memory, l.m);
      if (bySight && l.h.status === 'no_fuel') noteDry(o.memory, l.m, { tick: l.tick, wall: 0 });
      const watts = o.burn.watts(l.m.name);
      if (!watts || l.h.status === 'no_fuel' || !(bySight || fedState(o.memory, l.m, now) !== 'no')) continue;
      const seconds = (l.h.fuel ?? []).reduce((a, i) => a + i.count * o.burn.joules(i.name), 0) / watts;
      if (now.tick - l.tick > Math.max(FED_DRY_TICKS, seconds * 60)) spent.push(l.m);
    }
    if (o.hands.look && s.boundary !== false && !(await o.hands.guiOpen()) && !(await o.hands.cursor())) {
      const me = await o.hands.position();
      const near = (m: Machine) => Math.abs(m.position.x - me.x) <= NEAR_X && Math.abs(m.position.y - me.y) <= NEAR_Y;
      const due = spent.filter((m) => near(m) && now.tick - (fedLookedAt.get(keyOf(m)) ?? -Infinity) >= FED_DRY_TICKS);
      let n = 0;
      const dry = fedToCheck(o.memory, now, (m) => near(m) && n++ < MAX_FEED_LOOKS);
      for (const m of [...dry, ...due].slice(0, MAX_FEED_LOOKS)) {
        fedLookedAt.set(keyOf(m), now.tick);
        await o.hands.look(m).catch(() => {});
      }
    }
    const lines = brokenFeeds(o.memory, now);
    return lines.length ? { ran: false, ok: false, line: `Fuel upkeep: ${lines.join('; ')}.`, detail: { feed: true } } : undefined;
  };

  /** Drops what Memory holds of a machine that is gone. A look or placement made after `until` (wall ms) is a new machine and stays. */
  const forget = (m: Machine, until = Infinity): void => {
    let kept = false;
    for (const kind of ['at', 'placed']) {
      for (const key of o.memory.keys(kind)) {
        const f = o.memory.recall<{ name?: string; position?: Pos }>(kind, key, { tick: 0, wall: 0 });
        if (f?.value.name !== m.name || !f.value.position || dist(f.value.position, m.position) >= 0.5) continue;
        if (f.wall <= until) o.memory.forget(kind, key); else kept = true;
      }
    }
    if (!kept) unfed(o.memory, m);
  };
  const dropRemoved = async (): Promise<void> => {
    for (const r of await o.roundTeam?.removals?.().catch(() => []) ?? []) forget({ name: r.name, position: { x: r.x, y: r.y } }, r.at);
  };
  let waitingSaidAt: number | undefined;
  /** The line about far machines that wait, when it is due. */
  const waitingLine = (far: FuelEstimate[], from: Pos, tick: number): string | undefined => {
    if (!far.length || (waitingSaidAt !== undefined && tick - waitingSaidAt < WAITING_TICKS)) return undefined;
    waitingSaidAt = tick;
    const shown = far.slice(0, 6).map((e) => `${e.name} at ${at(e.position)} (${Math.round(dist(from, e.position))} tiles)`).join('; ');
    return `${far.length} hand-fed machine${far.length === 1 ? ' waits' : 's wait'} for coal, too far to walk for: ${shown}${far.length > 6 ? `; and ${far.length - 6} more` : ''}. I fuel them when you are near`;
  };

  /** The estimates with a teammate's newer word on a machine in place of this agent's own look. For the fuel reckoning only: Memory is not written, so no goal check reads it. */
  const trusted = async (list: FuelEstimate[], now: { tick: number; wall: number }): Promise<FuelEstimate[]> => {
    const facts = list.length ? await o.roundTeam?.facts(now.tick).catch(() => []) : undefined;
    if (!facts?.length) return list;
    return list.map((e) => {
      const f = facts.find((f) => f.name === e.name && dist(e.position, { x: f.x, y: f.y }) < 0.5);
      if (!f || f.tick > now.tick || f.tick <= now.tick - e.ageSeconds * 60) return e;
      const told = new Memory();
      told.remember('at', e.name, { name: e.name, position: e.position, status: f.status, fuel: f.fuel > 0 ? [{ name: 'coal', count: f.fuel }] : [] }, { tick: f.tick, wall: 0 });
      return estimateFuel(told, now, o.burn)[0] ?? e;
    });
  };
  /** The machines that are this agent's to walk to (all of them without a team or when the board fails). The boiler has its own arrangement. */
  const claimRound = async (machines: Machine[], seconds: number): Promise<Machine[]> => {
    const own = machines.filter((m) => m.name !== BOILER);
    return o.roundTeam ? await o.roundTeam.claim(own, seconds).catch(() => own) : own;
  };
  /** What this trip put into machines goes into the team's ledger, with the seconds since it began (the way to the coal too). */
  const byHand = async (r: RefuelResult, from: number): Promise<void> => {
    const rows = r.machines.filter((m) => m.added > 0).map((m) => ({ name: m.name, x: m.x, y: m.y, item: r.item, count: m.added }));
    if (rows.length) await o.roundTeam?.carried?.(rows, (now_() - from) / 1000).catch(() => {});
  };
  /** Ends a round on the board: what each visited machine holds now; with no result it only lets the claims go. */
  const endRound = async (r?: RefuelResult): Promise<void> => {
    if (!o.roundTeam) return;
    try {
      const rows = (r?.machines ?? []).flatMap((m) => (m.name !== BOILER && m.now !== undefined ? [{ name: m.name, position: { x: m.x, y: m.y }, fuel: m.now, status: m.status ?? '' }] : []));
      await o.roundTeam.done(rows, await o.tick());
    } catch { /* the board: a claim lapses by itself */ }
  };

  /** A click on a near pole, once per POWER_LOOK_TICKS and network for the whole team; a short network opens the alarm. With no pole near, a power icon on screen does. */
  const powerGlance = async (tick: number, now: { tick: number; wall: number }): Promise<void> => {
    const team = o.boilerTeam?.power;
    if (!team || !o.hands.pole || !o.hands.powerLook) return;
    if ((await o.hands.guiOpen()) || (await o.hands.cursor())) return;
    const pole = await o.hands.pole();
    if (!pole) {
      const icon = await o.hands.powerIcon?.();
      if (icon?.dead) outAt = tick;
      if (icon && (await team.powerDue(icon.network, tick))) await team.powerSeen(icon.network, true, await boilerPlaces(now), tick, icon.dead ? 0 : undefined);
      return;
    }
    const net = pole.network ?? 0;
    if (!(await team.powerDue(net, tick))) return;
    const seen = await o.hands.powerLook(pole, async (w) => !!w.planet && Math.max(w.max, w.demand) >= PLANT_WATTS && !!(await team.plantDue?.(w.planet, tick, net)));
    if (seen) outAt = seen.satisfaction <= NO_POWER ? tick : undefined;
    if (seen) await team.powerSeen(net, powerShort(seen), await boilerPlaces(now), tick, seen.satisfaction, pole.position);
    // The alarm above is settled: nothing that goes wrong from here on touches it.
    try {
      if (seen?.plantFailed) throw new Error(`the look at the power plants failed: ${seen.plantFailed}`);
      if (seen?.plant) await plantNews(seen.plant, tick, net);
    } catch (e) { o.failed?.(e); }
  };
  /** Tells the team what a look at the power plants showed and nobody has said yet (the rules are in board.ts). */
  const plantNews = async (f: PlantFacts, tick: number, net: number): Promise<void> => {
    if (f.ms > SLOW_LOOK_MS) o.failed?.(new Error(`the look at the power plants took ${f.ms} ms`));
    const power = powerText(f), waste = wasteText(f), team = o.boilerTeam;
    if (!team?.say) return;
    // while parts stand, their line is the only one; an outpost has no plant of its own
    const outpost = isOutpost(f), quiet = !outpost && stuck(f);
    const tell = await team.power?.plantSeen?.(f.planet, tick, f.day?.ticks_per_day ?? DAY_TICKS, { stands: standing(f), power: !quiet && !!power, short: !!power?.includes(SHORT_NOW), waste: !quiet && !!waste, ...(outpost ? { outpost: net } : {}) });
    if (tell?.stands.length) await team.say(standText(f, tell.stands), tick);
    if (tell?.over.length) await team.say(overText(f, tell.over), tick);
    if (tell?.power) await team.say(power!, tick);
    if (tell?.waste) await team.say(waste!, tick);
  };
  /** Every boiler this agent or the team knows of. */
  const boilerPlaces = async (now: { tick: number; wall: number }, more: Pos[] = []): Promise<Pos[]> => {
    const all: Pos[] = [];
    for (const p of [...boilerFacts(now).map((b) => b.m.position), ...((await o.boilerTeam?.looks?.()) ?? []).map((l) => l.position), ...more]) if (!all.some((q) => dist(p, q) < 0.5)) all.push(p);
    return all;
  };
  /** The one agent sent by the alarm looks at the boiler row, whatever order or gap, and tells the team what it saw. */
  const powerCheck = async (tick: number, now: { tick: number; wall: number }, s: { signal?: AbortSignal }): Promise<UpkeepReport | undefined> => {
    const team = o.boilerTeam?.power, alarm = team && (await team.powerAlarm());
    if (!alarm) farShortSaid = false;
    if (!team || !alarm || (await o.hands.guiOpen()) || (await o.hands.cursor())) return undefined;
    const all = await boilerPlaces(now, alarm.boilers);
    if (!all.length) return undefined;
    const me = await o.hands.position(), coal = ((await o.hands.carried('coal')) ?? 0) > 0;
    all.sort((a, b) => dist(me, a) - dist(me, b));
    const dead = alarm.satisfaction !== undefined && alarm.satisfaction <= NO_POWER;
    // No walk beyond the leash: the agent is told, and the alarm stays open for a nearer one.
    const places = all.filter((p) => dist(me, p) <= LEASH_TILES);
    if (!places.length) {
      const plant = !farDark && (await blackout(tick, dead)) ? await deadPlant(all, now) : undefined;
      if (plant) return darkReport([plant.place], me, tick, '', plant.boiler ? undefined : 'a pole read without power there');
      if (farDark && (await blackout(tick, dead))) return undefined;
      if (farShortSaid) return undefined;
      farShortSaid = true;
      return { ran: false, ok: false, line: `power is short. The nearest boiler known is at ${at(all[0]!)}, ${Math.round(dist(me, all[0]!))} tiles from you: fuel upkeep walks at most ${LEASH_TILES} tiles, so it does not take you there. walk_to is open to you.`, detail: { boiler: true, power: true, far: true } };
    }
    const way = await wayTo(places[0]!, tick, dead);
    if (!way) return undefined; // the alarm stays open
    if (!(await team.powerTake(o.boilerTeam!.name ?? '', alarm.net, { coal, dist: dist(me, places[0]!) }, tick))) return undefined;
    try {
      const r = await way(() => o.hands.round({ machines: places.map((position) => ({ name: BOILER, position })), target, maxSeconds: o.maxSeconds ?? MAX_SECONDS, lookOnly: true, ...(s.signal ? { signal: s.signal } : {}) }));
      const at1 = await o.tick();
      const facts = boilerFacts({ tick: at1, wall: 0 }).filter((b) => b.lookTick >= tick && places.some((p) => dist(p, b.m.position) < 0.5));
      for (const b of facts) await o.boilerTeam!.looked?.(b.m, b.items, b.lookTick);
      const dry = facts.filter((b) => b.items <= 0);
      // The belt of the first dry boiler that has one, else of any: the tile its inserter takes from.
      let belt: boolean | undefined;
      for (const b of [...dry, ...facts]) {
        const i = beltFeedOf(b);
        if (!i) continue;
        const out = outOf(b.m.position, i.position).out;
        belt = await o.hands.beltCoal?.({ name: 'transport-belt', position: { x: i.position.x + out.x, y: i.position.y + out.y } });
        break;
      }
      const line = `power is short. Boilers: ${dry.length ? `dry at ${dry.map((b) => at(b.m.position)).join('; ')}` : facts.length ? 'all seen have coal' : 'none seen'}${facts.length < places.length ? ` (${places.length - facts.length} not seen)` : ''}${belt === undefined ? '' : belt ? '; fuel is on the belt' : '; no fuel on the belt'}`;
      // Dry is an answer; all fed is one only when every boiler was seen. Else the round failed and the alarm opens again.
      const found = dry.length ? 'dry' : facts.length >= all.length ? 'fed' : 'failed';
      if (await team.powerDone(alarm.net, found, at1, places, alarm.satisfaction) && (await firstOfOutage())) await o.boilerTeam!.say?.(line, at1);
      return { ran: true, ok: r.ok, line, detail: { boiler: true, power: true } };
    } catch (e) {
      o.hands.changed('at');
      await team.powerDone(alarm.net, 'failed', tick, places, alarm.satisfaction).catch(() => {});
      return { ran: true, ok: false, line: `power is short; looking at the boilers failed: ${(e instanceof Error ? e.message : String(e)).slice(0, 200)}`, detail: { boiler: true, power: true } };
    }
  };
  let powerWarned = false;
  /** The look at the power and what follows from it: between model steps only, never in a fight, and no failure gets out. */
  const powerStep = async (tick: number, now: { tick: number; wall: number }, s: { boundary?: boolean; signal?: AbortSignal }): Promise<UpkeepReport | undefined> => {
    if (s.boundary === false) return undefined;
    try {
      if (o.hands.calm && !(await o.hands.calm())) return undefined;
      await powerGlance(tick, now);
      return await powerCheck(tick, now, s);
    } catch (e) {
      o.failed?.(e);
      // No report: it would end the step, and hand fuelling must go on.
      if (!powerWarned) console.warn(`the look at the power failed: ${(e instanceof Error ? e.message : String(e)).slice(0, 200)}`);
      powerWarned = true;
      return undefined;
    }
  };

  /** Power, then the boilers. */
  const plant = async (s: { boundary?: boolean; signal?: AbortSignal } = {}): Promise<UpkeepReport | undefined> => {
    const tick = await o.tick(), now = { tick, wall: 0 };
    tickNow = tick;
    await dropRemoved();
    return (await powerStep(tick, now, s)) ?? (await darkAgain(tick)) ?? (await boilerStep(tick, now, s));
  };
  const rungs = async (s: { boundary?: boolean; idle?: boolean; signal?: AbortSignal; watch?: WatchSpec; vital?: boolean } = {}): Promise<UpkeepReport | undefined> => {
    if (rounds >= maxRounds && !told) {
      told = true;
      return { ran: false, ok: false, line: `Fuel upkeep has stopped: its limit of ${maxRounds} rounds for this run is reached. Refuelling is your job from now on (refuel_round).` };
    }
    const tick = await o.tick();
    const now = { tick, wall: 0 };
    tickNow = tick;
    const first = s.vital === false ? undefined : await plant(s);
    if (first) return first;
    const fed = await fedStep(now, s);
    if (fed) return fed;
    const tidy = tidyBoilers(now);
    if (tidy) return tidy;
    const open = nextAt === undefined || tick >= nextAt || (await coalIsBack(now));
    const sourceOnly = rounds < maxRounds && !open && (await drySourceDue(now)); // the others wait on
    const fuelOpen = rounds < maxRounds && (open || sourceOnly);
    const mine = fuelOpen || s.watch ? estimateFuel(o.memory, now, o.burn).filter((e) => e.name !== BOILER && !supplied(e)) : []; // the boiler has its own rung above
    const all = fuelOpen ? await trusted(mine, now) : mine;
    let reachable = all.filter((_, i) => !skipped(mine[i]!, tick));
    const source = fuelOpen ? isSource(now) : () => false;
    if (sourceOnly) reachable = reachable.filter(source);
    const team = fuelOpen ? await teamPlaces() : [];
    if (team.length) { // the nearest agent goes (leaveIt)
      const me = await o.hands.position();
      reachable = reachable.filter((e) => !leaveIt(keyOf(e), e.position, me, team, tick));
    }
    const feed = fuelOpen ? feeders(now) : [];
    const otherDrills = fuelOpen ? drillsElsewhere(now) : [];
    let low = fuelOpen ? reachable.filter((e) => e.seconds < (isFeeder(feed, e) ? 2 * floor : floor)) : []; // idle and long unseen is no reason: it burns nothing without ore or room
    if (fuelOpen && all.every((e) => e.seconds >= (isFeeder(feed, e) ? 2 * floor : floor))) missingSaid = false;
    // Distance counts for hand-fed furnaces and burner drills. A coal drill is the fuel of everything, the boiler too: it never waits.
    // An empty drill may show no mining_target, so a drill waits only when its last look shows one that is not coal.
    const from = fuelOpen && !s.idle && low.length ? await o.hands.position() : undefined;
    const waits = (e: FuelEstimate) => !!from && (/furnace$/.test(e.name) || (e.name === 'burner-mining-drill' && isFeeder(otherDrills, e))) && !isFeeder(feed, e) && dist(from, e.position) > FAR_TILES;
    const far = low.filter(waits);
    low = low.filter((e) => !waits(e));
    let waitDue = !!from && far.length > 0 && (waitingSaidAt === undefined || tick - waitingSaidAt >= WAITING_TICKS);
    if (waitDue && !low.length) {
      const busy = (await o.hands.guiOpen()) || !!(await o.hands.cursor()), worth = worthOf(needOf(far));
      // without coal at hand they stand still for that, not because nobody is near
      if (busy ? missingSaid : (await coalAtHand(now, worth)) < worth) {
        waitDue = false;
        waitingSaidAt = tick - WAITING_TICKS + QUICK_GAP_TICKS; // looked at again then
        const line = busy ? undefined : await missingLine(now, far);
        if (line) return { ran: false, ok: false, line };
      }
    }
    const waiting = waitDue ? waitingLine(far, from!, tick) : undefined;
    const waitingReport = waiting ? { ran: false, ok: true, reminder: true, line: `Fuel upkeep: ${waiting}.` } : undefined;
    let empty = reachable.some((e) => e.seconds <= 0 && !e.unknown && !waits(e));
    let fuelDue = low.length > 0 && !(s.boundary === false && !empty); // mid-way through a build: not now, not an attempt
    let watch = watchDue(s.watch, tick);
    if (watch.length) { const me = await o.hands.position(); watch = watch.filter((m) => dist(me, m.position) <= WATCH_TILES); }
    if (!fuelDue && !watch.length) return waitingReport;
    if (await o.hands.guiOpen()) return undefined; // the model is using a window: not now, not an attempt
    const held = await o.hands.cursor();
    if (held && !(fuelDue && empty)) return undefined; // an item in the hand would be put back: only for a machine that is empty
    // The ones that will be low soon go with them: the walk is the cost. The routine orders them as a short tour.
    let todo = fuelDue ? reachable.filter((e) => !waits(e)).filter((e) => e.seconds < (isFeeder(feed, e) ? FEEDER_VISIT_SECONDS : visit)) : [];
    // No walk without coal for it. A coal drill is the source of all fuel: for one, any coal is worth the way.
    let missing: string | undefined;
    if (fuelDue) {
      const need = needOf(todo), worth = worthOf(need), coal = await coalAtHand(now, worth);
      if (coal < worth) {
        if (coal > 0 && low.some(source)) { todo = todo.filter(source); low = low.filter(source); } else {
          nextAt = tick + QUICK_GAP_TICKS; // looked at again soon: no walk was made
          missing = await missingLine(now, [...low, ...far], refillChests(o.memory, now, Math.max(1, need)).filter((r) => !r.source).map(refillNote));
          if (!watch.length) return missing ? { ran: false, ok: false, line: missing } : undefined;
          fuelDue = false; todo = [];
        }
      }
    }
    if (held && !fuelDue) return undefined;
    // a visit to a dry source that moved nothing leaves the wait of the others as it was
    const over = async (moved: boolean, wait: number): Promise<void> => { if (sourceOnly && !moved) sourceTries++; else await roundOver(tick, moved, wait); };
    let claimed = false;
    if (fuelDue && o.roundTeam) { // what a teammate is walking to is left out; if that was all that is low, there is no round
      const got = await claimRound(todo, o.maxSeconds ?? MAX_SECONDS);
      const isMine = (e: FuelEstimate) => got.some((m) => m.name === e.name && dist(m.position, e.position) < 0.5);
      claimed = true;
      todo = todo.filter(isMine); low = low.filter(isMine);
      empty = low.some((e) => e.seconds <= 0 && !e.unknown);
      fuelDue = low.length > 0 && !(s.boundary === false && !empty);
      if ((!fuelDue && !watch.length) || (held && !(fuelDue && empty))) { await endRound(); return undefined; }
      if (!fuelDue) todo = [];
    }
    try {
      const cleared = held ? `hand cleared (it held ${held})` : '';
      const deadline = now_() + (o.maxSeconds ?? MAX_SECONDS) * 1000;
      const left = () => deadline - now_();
      const names = describe;
      const need = needOf(todo);
      let carried = 0;
      let quickRetry = false;
      let took: string[] = [];
      if (fuelDue) {
        sourceTryAt = tick;
        if (sourceOnly) quickRetry = true; else { quickRetry = quickDue; quickDue = false; nextAt = tick + gap; } // a failure waits out the gap too, unless it is one of the short retries below
        ({ carried, took } = await takeCoal(now, need, left, s.signal, [], need)); // every machine in todo is low
      }
      if (watch.length) lastWatch = tick;
      // what the chests gave may be less than what was remembered of them: then the walk to the machines is not made
      const noCoal = fuelDue && carried < (todo.some(source) ? 1 : worthOf(need));
      if (noCoal && !watch.length) {
        if (!s.signal?.aborted) await over(false, QUICK_GAP_TICKS);
        const line = await missingLine(now, [...low, ...far], took);
        return { ran: false, ok: false, ...(line ? { line } : { quiet: true, line: `Fuel upkeep: no coal was found${took.length ? ` (${took.join('; ')})` : ''}` }) };
      }
      const fuelRun = fuelDue && !noCoal;
      if (fuelRun && !quickRetry) rounds++; // a short retry counts against MAX_QUICK only
      if (watch.length) watchRuns++;
      const machines: Machine[] = [...(fuelRun ? todo : []).map((e) => ({ name: e.name, position: e.position }))];
      for (const m of watch) if (!machines.some((x) => x.name === m.name && dist(x.position, m.position) < 0.5)) machines.push(m);
      const label = fuelRun && watch.length ? 'Fuel upkeep and watch round' : fuelRun ? 'Fuel upkeep' : 'Watch round';
      let r: RefuelResult;
      try {
        r = await o.hands.round({ machines, target, maxSeconds: Math.max(3, left() / 1000), collect: COLLECT, leave: supplied, ...(fuelRun ? { priority: machines.filter(source) } : { lookOnly: true }), ...(s.signal ? { signal: s.signal } : {}) });
      } catch (e) {
        o.hands.changed('inventory'); o.hands.changed('at');
        if (fuelRun && !s.signal?.aborted) await over(false, gap);
        return { ran: true, ok: false, watch: watch.length > 0, line: `${label} failed: ${(e instanceof Error ? e.message : String(e)).slice(0, 200)}. Check ${fuelDue ? names(low) : 'the machines'} yourself.` };
      }
      await endRound(r); claimed = false;
      await byHand(r, deadline - (o.maxSeconds ?? MAX_SECONDS) * 1000);
      const added = r.machines.reduce((s, m) => s + m.added, 0);
      const fuelled = r.machines.filter((m) => m.added > 0).length;
      // A machine reported unreachable twice in a row is skipped for 10 game minutes (or until a later look at it) and no longer brings a short retry.
      const newlyLost: string[] = [];
      let freshLoss = false;
      for (const m of r.machines) lost.delete(keyOf({ name: m.name, position: { x: m.x, y: m.y } }));
      for (const u of r.unreachable) {
        if (u.reason === GONE) { forget({ name: u.name, position: { x: u.x, y: u.y } }); continue; } // no second trip, no retry
        if (s.signal?.aborted) continue; // a round stopped on the way says nothing about reaching it
        if (HELD_BACK.test(u.reason)) { freshLoss = true; continue; } // an attack near it: nothing is in the way, tried again soon
        const k = keyOf({ name: u.name, position: { x: u.x, y: u.y } });
        const l = lost.get(k) ?? { count: 0 };
        l.count++;
        if (l.count === 2) { l.markedAt = tick; newlyLost.push(`cannot reach ${u.name} at ${at({ x: u.x, y: u.y })}: free a way or fuel it by hand`); }
        if (l.count < 2) freshLoss = true;
        lost.set(k, l);
      }
      // A round that was short of coal or could not reach a machine leaves machines low: try again after a short gap, not a whole one.
      let wait = gap;
      if (sourceOnly && added > 0) rounds++;
      if (fuelRun && !(sourceOnly && !added) && (carried < need || freshLoss || !r.ok) && quick < MAX_QUICK) { quick++; quickDue = true; wait = QUICK_GAP_TICKS; }
      if (added > 0) missingSaid = false;
      // a round that something called off says nothing about the fuel
      if (fuelRun && s.signal?.aborted) { if (!sourceOnly) nextAt = tick + wait; } else if (fuelRun) await over(added > 0 || r.machines.some((m) => m.took), wait);
      const where = await o.hands.position().catch(() => undefined);
      if (watch.length) {
        const st = watchState.get(s.watch!.goal) ?? { sinceReset: 0, total: 0 };
        st.total++;
        st.sinceReset = r.ok && !r.unreachable.length && r.machines.length >= watch.length && r.machines.every((m) => m.status === 'working') ? st.sinceReset + 1 : 0; // a machine that is not working restarts the window
        watchState.set(s.watch!.goal, st);
      }
      const seen = new Map<string, number>();
      for (const m of r.machines) seen.set(m.status ?? 'unknown', (seen.get(m.status ?? 'unknown') ?? 0) + 1);
      const dark = r.machines.find((m) => m.status === 'no_power');
      const looked = `looked at ${r.machines.length} ${s.watch?.entity ?? 'machines'}: ${[...seen].map(([k, n]) => `${n} ${k}`).join(', ') || 'none'}${dark ? ` (call fix_power on the ${dark.name} at ${dark.x}, ${dark.y})` : ''}`;
      const bits = [...took, ...(cleared ? [cleared] : []), ...(fuelRun ? [`added ${added} coal to ${fuelled} machine${fuelled === 1 ? '' : 's'}`, ...after(r)] : []), ...collected(r), ...unreach(r).filter(() => !newlyLost.length), ...newlyLost, ...(r.feeds ?? []), ...(waiting ? [waiting] : [])];
      const why = [...(fuelRun ? [`${names(low)} was low`] : noCoal ? [`${names(low)} runs low but you carry no coal`] : missing ? [missing.replace(/^Fuel upkeep: /, '').replace(/\.$/, '')] : []), ...(watch.length ? [looked] : [])];
      const handFed = estimateFuel(o.memory, { tick, wall: Date.now() }, o.burn).filter((e) => /furnace$|^burner-mining-drill$/.test(e.name) && !supplied(e)).length;
      const beltAdvice = fuelRun && handFed >= HAND_FED_MANY && (beltAdviceAt === undefined || tick - beltAdviceAt >= ADVICE_TICKS);
      if (beltAdvice) { beltAdviceAt = tick; bits.push(`${handFed} furnaces and burner drills live on coal that is carried to them, and these walks take a third of your time: end it with one coal belt from the coal drills past the smelters (route_belt, in stretches), then build_smelter on it and electric drills; add no more furnaces that need coal carried`); }
      const line = r.ok
        ? `${label} (done for you, it walked): ${[...why, ...bits].join('; ')}${fuelRun ? `; the bag now holds about ${r.left} coal` : ''}${where ? `; you stand ${placeOf(o.memory.surface)} at ${at(where)}` : ''}.`
        : `${label} failed: ${r.reason}${added ? ` (${bits.join('; ')})` : ''}. ${fuelDue ? `Low: ${names(low)}.` : ''}`;
      return { ran: true, ok: r.ok, ...(watch.length ? { watch: true } : {}), line, detail: { low: low.length, added, took, unreachable: r.unreachable.length, watched: watch.length } };
    } finally {
      if (claimed) await endRound(); // no coal, or the round failed: a teammate may go
    }
  };

  /** One step. One that an urgent order stopped has used none of the gaps and caps: the next step does the work. */
  const whole = <S extends { signal?: AbortSignal }>(run: (s: S) => Promise<UpkeepReport | undefined>) => async (s: S = {} as S): Promise<UpkeepReport | undefined> => {
    const was = { rounds, nextAt, quick, quickDue, idleWait, shortSince, stockLookAt, sourceTryAt, sourceTries, missingSaid, lastWatch, watchRuns, boilerTries, boilerNextAt }, looked = new Map(beltLookAt);
    try {
      return await run(s);
    } finally {
      if (s.signal?.reason === ORDER_STOP) {
        ({ rounds, nextAt, quick, quickDue, idleWait, shortSince, stockLookAt, sourceTryAt, sourceTries, missingSaid, lastWatch, watchRuns, boilerTries, boilerNextAt } = was);
        beltLookAt.clear();
        for (const [k, t] of looked) beltLookAt.set(k, t);
      }
    }
  };

  /** The final sequence's supply: every remembered burner machine, coal from a remembered chest first (as step does), then the round that hovers them all. */
  const supply = async (s: { signal?: AbortSignal; skip?: Pos[] } = {}): Promise<UpkeepReport> => {
    const tick = await o.tick();
    const now = { tick, wall: 0 };
    tickNow = tick;
    await dropRemoved();
    const machines = rememberedBurners(o.memory, now).filter((m) => !supplied(m));
    if (!machines.length) return { ran: false, ok: false, line: 'no burner machine remembered' };
    const deadline = now_() + (o.finalSeconds ?? FINAL_SECONDS) * 1000;
    const left = () => deadline - now_();
    // The boiler is reckoned as the step reckons it (the draw of the plant, or the measured rate), not at its full 1.8 MW.
    const rate = rateOf(now);
    const est = estimateFuel(o.memory, now, o.burn).map((e) => (e.name === BOILER ? { ...e, seconds: Math.max(0, lastsSeconds(e.items, rate) - e.ageSeconds), unknown: false } : e));
    const need = Math.ceil(machines.reduce((s, m) => { const e = est.find((x) => x.name === m.name && dist(x.position, m.position) < 0.5); return s + (e ? Math.max(0, target - e.items) : target); }, 0));
    const urgent = Math.ceil(machines.reduce((s, m) => { const e = est.find((x) => x.name === m.name && dist(x.position, m.position) < 0.5); return s + (!e || e.seconds < floor || e.unknown ? Math.max(0, target - (e?.items ?? 0)) : 0); }, 0));
    const dark = est.find((e) => e.name === BOILER && e.seconds < BOILER_DRY_SECONDS);
    const { carried, took, refused } = await takeCoal(now, need, left, s.signal, s.skip, urgent, dark ? Math.max(0, target - dark.items) : 0);
    const source = isSource(now);
    // It visits all: the looks are what this agent's own goal checks read. The claim keeps a teammate's upkeep round off them meanwhile.
    if (o.roundTeam && carried > 0) await claimRound(machines, o.finalSeconds ?? FINAL_SECONDS);
    let r: RefuelResult;
    try {
      r = await o.hands.round({ machines, priority: machines.filter(source), target, maxSeconds: Math.max(3, left() / 1000), collect: COLLECT, ...(carried > 0 ? {} : { lookOnly: true }), ...(s.signal ? { signal: s.signal } : {}) });
    } catch (e) {
      o.hands.changed('inventory'); o.hands.changed('at');
      await endRound();
      return { ran: true, ok: false, line: `Final supply failed: ${(e instanceof Error ? e.message : String(e)).slice(0, 200)}`, detail: { took }, ...(refused.length ? { refused } : {}) };
    }
    await endRound(r);
    await byHand(r, deadline - (o.finalSeconds ?? FINAL_SECONDS) * 1000);
    const added = r.machines.reduce((s, m) => s + m.added, 0);
    const bits = [...took, ...(carried > 0 ? [`added ${added} coal to ${r.machines.filter((m) => m.added > 0).length} machines`, ...after(r)] : ['carried no coal, so it only looked']), ...collected(r), ...unreach(r), ...(r.feeds ?? [])];
    return { ran: true, ok: r.ok, line: `Final supply${r.ok ? '' : ` failed: ${r.reason}`}: ${bits.join('; ')}`, detail: { took, added, carried, machines: r.machines.length, unreachable: r.unreachable.length }, ...(refused.length ? { refused } : {}) };
  };
  return { step: withThreatsReminder(whole(rungs), o.memory, o.tick), vital: whole(plant), supply, rounds: () => rounds, notes: () => notes, watches: () => watchRuns };
}
