// The shared task board of one game: tasks, area claims, messages between agents, and the check that keeps an
// agent's world-changing tools out of areas claimed by others. A file per game (runtime/games/SERVER/board.json) with an
// append-only event log (events.jsonl) beside it. Safe for several processes and for several agents in one process: every
// operation runs under the rig's cross-process lock (rig/src/lock.ts) after an in-process queue.
// Positions are world tiles. A claim is a rectangle one agent works in, so two agents do not build on the same spot; only agents hold
// claims. The reserved name "human:NAME", which no agent name can equal, marks a plan a human posted through the command line.
import { AGAIN_TILES, WAIT_KEEP_MS, type Waiting } from './trips.ts';
import fs from 'node:fs';
import { goalIn, researchGoal, type Switch } from './research-duty.ts';
import path from 'node:path';
import { QUICK_RETRY_MS, takeLock } from '../../rig/src/lock.ts';
import { writeLate } from './after-act.ts';
import { BoardBusy, BoardFile, changedTexts, EventLog, own, stateOf, type Fields } from './board-file.ts';
import { lapse, trimLosses, type Crew, type Loss, type Worker } from './losses.ts';
import { TeamNests, type Marked } from './losses-nests.ts';
import { reaching, WORM_CLEAR } from '../../rig/src/danger.ts';
import { atGuardSpot } from '../../rig/src/routines/strike-plan.ts';
import { crowdLimit, REFUGE_TILES, TURRET_WORTH } from '../../rig/src/refuge.ts';
import { SIGHT_TILES } from '../../rig/src/combat.ts';
import { covered, TURRET_TILES } from '../../rig/src/safe-route.ts';
import type { Stock } from './stocks.ts';
import type { DeadBody } from './bodies.ts';
import { CHEST_TICKS, type Chest } from './chests.ts';
import { madeOn, type Planets } from './planets.ts';
import type { NumberCheck } from './goal-check.ts';
import { BACK_MS, BEHIND_MS, howToEnd, inNoChest, isLive, MAX_OPEN, MAX_TURNS, needWords, Projects, projectText, PROVE_MS, type Opening, type Project, type TurnEnd, type Wanted } from './projects.ts';
import { allPlans, turnPlans } from './board-view.ts';
import { urgentOrder } from './order-watch.ts';
import { anyDue, moved, observe, raise, watch, type Seen, type Sighting, type ShipStall, type ShipWatch } from './ship-stall.ts';
import { acted, argsOf, speaksOf, withCall, workedLine, type ShipPlan, type Worked } from './order-work.ts';
import { HOME } from '../../rig/src/place.ts';
import type { FinishClaim } from './loop.ts';
import type { Need, NeedRule } from './needs.ts';
import type { OwnerWord, PostOrder, WordState } from './owner-words.ts';
import { BAIT_CALL_TILES, countBait, covers, living, LOST_TOLD_MS, MEND_TICKS, revive } from './bait-call.ts';
import { wakeStrikes, type StrikeBook, type StrikeNote } from './strike-note.ts';
import { STAND } from './power-forecast.ts';
import { fromElsewhere, leavePage, namesSurface, openPage, type Surfaces } from './board-surface.ts';
import type { LongWay } from './long-ways.ts';
import { addLoads, carryGoal, carryHow, CARRY_OPEN_MS, CARRY_TRIES, CARRY_WRITE_MS, due, emptyBook, gapOf, keyOf, mallGoal, MALL_HOW, MALL_ITEMS, mallItems, MAX_PENDING, LASER, pairOf, settle, sumOf, type CarryBook, type CarryLoad, type NewMachine } from './carry.ts';
import { addReading, cured, JOB_EVERY_TICKS, jobGoal, partsGive, queueUnread, shortage, stockOf, type NetReading, type PartChest, type RobotBook } from './robot-duty.ts';
import { chance, COUNT_EVERY_MS, limitsOf, nextReview, nextUse, readBook, REVIEW, REVIEW_EVERY_MS, reviewGoal, reviewLine, settleTech, techKey, UPGRADE_TURN_MS, USE_CHECK, useGoal, USE_HOW, useNow, useOver, useWord, type Data, type Facts, type Making, type TechBook, type TechUse } from './tech-use.ts';
import { loadGameData } from '../../rig/src/gamedata.ts';
import { divide, placesOfTurrets, widthOf, WIDE_TILES, zoneText, type Zone } from './zones.ts';

export type Rect = { x1: number; y1: number; x2: number; y2: number };
export type Pos = { x: number; y: number };
export type TaskState = 'open' | 'claimed' | 'done' | 'failed';
/** A shared task is worked by every agent on the board (each its own share) and is done when all of them said so. */
export type Task = { id: string; goal: string; /** Where it was posted, when not on Nauvis. */ surface?: string; state: TaskState; agent?: string; reason: string; by: string; shared?: boolean; also?: string[]; doneBy?: string[]; report?: Report; /** When the holder took it (ms, board clock); undefined on a board from before this was kept. */ since?: number };
/** What a finished unit built: the entities of its goals with their places, from the finisher's own placements and looks. */
export type Built = { name: string; x: number; y: number };
/** The finisher's word on a done task: who, when, and where the things are (a teammate may rely on it and walk there). */
export type Report = { by: string; at: number; built: Built[]; /** Where, when not on Nauvis. */ surface?: string };
export const MAX_BUILT = 12;
const INFRA = /belt|splitter|pipe|pole/;
/** Lost, it calls only who is near (CALL_TILES). */
const LINE = /belt|splitter|pipe|pole|wall|gate/;
/** The report in the order that survives the cap: entities named in the unit's goals first, one per distinct name before repeats, belts, pipes and poles last (else memory order). */
export function orderBuilt(list: Built[], named: string[] = []): Built[] {
  const seen = new Map<string, number>();
  const keyed = list.map((b, i) => { const n = seen.get(b.name) ?? 0; seen.set(b.name, n + 1); return { b, i, k: [INFRA.test(b.name) ? 1 : 0, named.includes(b.name) ? 0 : 1, n] }; });
  return keyed.sort((x, y) => x.k[0]! - y.k[0]! || x.k[1]! - y.k[1]! || x.k[2]! - y.k[2]! || x.i - y.i).map((e) => e.b);
}
const cleanBuilt = (b: unknown): Built[] => orderBuilt((Array.isArray(b) ? b : []).filter((e): e is Built => !!e && typeof e.name === 'string' && Number.isFinite(e.x) && Number.isFinite(e.y))).slice(0, MAX_BUILT).map((e) => ({ name: e.name.slice(0, 60), x: e.x, y: e.y }));
/** A short request from one agent to the team ("need: 20 iron plates at chest X"), open until met. */
export type Request = { id: string; from: string; text: string; state: 'open' | 'met'; by?: string; at: number };
/** at: when it was made; usedAt: the owner's last act inside; for: the orders or tasks it was made for; told: who has had the owner told. */
export type Claim = { id: string; rect: Rect; owner: string; purpose: string; expiresAt: number; at?: number; usedAt?: number; for?: string[]; told?: string[] };
/** quiet: read like any other, but no news that wakes a teammate. */
export type Msg = { id: number; from: string; to: string; text: string; tick: number | null; at: number; quiet?: boolean; /** Where it was written, when not on Nauvis. */ surface?: string };
/** What one agent last judged about one unit of a shared goal, with the time (a fresh one is the proof the part holds now). */
export type Verdict = { agent: string; unit: string; done: boolean; at: number };
/** What one agent saw a burner machine hold after its round, with the game tick: a teammate reckons from it instead of its own older look. */
/** A machine an agent took down (when, board clock ms). */
export type Removal = { by: string; name: string; x: number; y: number; at: number };
const MAX_REMOVALS = 200;
/** The acts of a logged touch that take a machine away. */
const REMOVING_ACTS = ['pick_up_entity', 'mine'];
export type FuelFact = { key: string; name: string; x: number; y: number; fuel: number; status: string; tick: number };
type FuelNote = FuelFact & { by: string };
/** One gun turret as last looked at: magazines in it, the game tick of the look and when the board got it (ms). */
export type TurretFact = { x: number; y: number; ammo: number; tick: number; /** ammo is what was just put in, not what a look showed */ filled?: boolean; /** The magazine in it; absent when not known. */ kind?: string; /** When the look was, when that is not now: a look kept in a memory file tells nothing new. */ at?: number; /** A look at the screen or the map that showed it standing and loaded, not with how much. */ shown?: boolean; /** no turret stands there any more */ dead?: boolean; /** with dead: the team took it down itself, nothing fell */ removed?: boolean; /** The magazines it did not take, being full or holding better ones; ammo is then what it showed, 0 when not known. */ refused?: string };
export type TurretNote = Omit<TurretFact, 'at' | 'shown'> & { at: number; /** Last shown standing and loaded after that. */ seen?: number; /** destroyed: kept so that an older look cannot bring it back; no turret to anyone who asks */ dead?: boolean; /** an empty or destroyed one had magazines in an earlier note */ loaded?: boolean };
/** What the ammunition duty (turret-ammo.ts) chooses by. hot: where a turret was lost or an attack seen lately, and when; urgent: something calls this agent; fights: attacks and losses that do not; ordered: this agent has an open order; loader: a teammate has the job of loading turrets. */
export type TurretWork = { turrets: TurretNote[]; hot: (Pos & { times: number[] })[]; fights: Pos[]; urgent: boolean; ordered: boolean; loader: boolean };
/** A wide base has several hundred: a place whose notes were dropped looks like one with no turrets. */
export const MAX_TURRET_NOTES = 600;
/** A noted turret counts as one to fall back to, or to go on from, this long after it was seen loaded (looked into, filled, on a screen or the map). */
export const STANDS_MS = 15 * 60_000;
export const lastSeen = (t: { at?: number; seen?: number }): number => Math.max(t.at ?? 0, t.seen ?? 0);
export const standsLoaded = (t: { ammo?: number; dead?: boolean; at?: number; seen?: number }, now: number): boolean => !t.dead && (t.ammo ?? 0) > 0 && now - lastSeen(t) <= STANDS_MS;
/** A turret with fewer magazines than this is low (team.ts LOW_TURRET, turret-ammo.ts LOW). */
const LOW_AMMO = 3;
export const MAX_FUEL_FACTS = 200;
/** An attack alerts stand for is one place for this far around it, and one agent answers it (the answer is kept ATTACK_TTL_MS). */
export const ATTACK_TILES = 40;
export const ATTACK_TTL_MS = 3 * 60_000;
/** With every armed agent sent back and machines still destroyed, the nearest is called again this often at most. */
export const RECALL_MS = 3 * 60_000;
/** An agent this near an attacked place with no enemy on its screen has seen that the place is quiet. */
export const QUIET_TILES = 15;
/** The answering agent has this long from the first damage to be fighting there (or to see that it is quiet) before the next nearest is called. */
export const ANSWER_MS = 45_000; // a long tool call delays the notice (35 s seen), and the board cannot tell when it could land
/** With zones: the same once a turret has fallen there, counted without anybody there (see overdue in judge). */
export const FALLEN_MS = 20_000;
/** With nothing fallen but belts, pipes, poles and walls no agent is called from farther (see inReach). */
export const CALL_TILES = 200;
/** The harm goes on this long after the first agent got there (or it did not get there in time): a second one is called. */
export const SECOND_MS = 30_000;
/** No damage, loss or enemy seen at a place for this long (or it was seen quiet): the attack is over. */
export const OVER_MS = 10_000;
/** Where something fell, silence does not say that the enemies are dead: with all of it broken they stand there and hit nothing. Who was called goes on and sees for itself; without its word the end is told this long after the last sign. */
export const UNSEEN_MS = 60_000;
/** With new damage this recently a place is not seen quiet. Agents look every 3 s. */
export const STILL_HIT_MS = 5_000;
/** The answer holds this long after the answerer's last sample of fighting there (or of a quiet place). A hit after that is a new wave. */
export const ANSWERED_MS = 10_000;
/**
 * One agent answers; over LARGE_FOES enemies on one agent's screen call two at once. Such an attack, or a turret group or the base breaking
 * (BREAK_TURRETS turrets or BREAK_BUILDINGS buildings destroyed within LOST_MS), is said to be large, so that who goes brings enough.
 */
export const LARGE_FOES = 40;
export const LOST_MS = 20_000;
export const BREAK_TURRETS = 2;
export const BREAK_BUILDINGS = 6;
/**
 * A strong place: this many loaded turrets (looked at within TURRET_FRESH_MS), under STRONG_LOST turrets and no machine destroyed in the
 * attack. It calls one agent without a NOW order, and with nothing lost only one within ONE_TILES; none otherwise.
 */
export const STRONG_TURRETS = 4;
export const STRONG_LOST = 2;
export const ONE_TILES = 120;
/**
 * A held block: HELD_TURRETS gun turrets within HELD_TILES of the attack (and of every machine hit in it), each with HELD_AMMO magazines at a
 * look no older than HELD_FRESH_MS. Only an agent within HELD_CALL_TILES is called. It ends with a turret or machine destroyed, a call for
 * help or a death, or damage still coming HELD_ENDS_MS after the first (pauses under HELD_PAUSE_MS counted).
 */
export const HELD_TURRETS = 8;
export const HELD_TILES = 15;
export const HELD_AMMO = 10;
export const HELD_FRESH_MS = 20 * 60_000;
export const HELD_CALL_TILES = 60;
export const HELD_ENDS_MS = 60_000;
/** Damage that begins less than this long after the last at the same place is the same attack: nobody is called to it a second time unless something falls or a turret is weak (see alone). */
export const HELD_PAUSE_MS = 2 * 60_000;
/**
 * Turrets that need nobody (see alone): nothing has fallen, at most ALONE_HIT turrets are hit and a loaded turret reaches everything hit. Loaded: ALONE_AMMO magazines left by the
 * last look, however old, less RAID_AMMO for each attack there since (magazines go only in attacks; half the notes of a wide base are hours
 * old). It ends with a loss, or when strained (see strain). Measured in docs/team.md.
 */
export const ALONE_AMMO = 5;
/** More turrets hit than this, and more than half of those that reach the place, and they are not trusted: 39 min of a live board, one hit in 26 of 27 attacks with no loss, two or more in 14 of 22 with one. */
export const ALONE_HIT = 1;
/** The half counts at most this many: with 15 or 33 turrets round a place somebody is called at the fifth hit one. */
export const ALONE_HALF_MAX = 4;
export const RAID_AMMO = 10;
/**
 * A place held by turrets (see guarded): GUARD_TURRETS working ones reach it, and in GUARD_FALL_MS no more fell than GUARD_FALL or a quarter of
 * those that stand. Nobody is called, also while the odd turret falls. Measured over 60 attacks of 2026-12-24/25: in three of four at most 2
 * turrets fell and at most 9 biters came, which is 90 small ones (TURRET_WORTH: 6 turrets); docs/team.md.
 */
export const GUARD_TURRETS = 8;
export const GUARD_FALL = 2;
export const GUARD_FALL_MS = 2 * 60_000;
/** A laser lost longer ago than this counts no more against a held place: it may have been moved, or given up. */
export const GUARD_LOST_MS = 20 * 60_000;
/** Whether they still have power and magazines is looked at on the map when nobody has seen them for this long. */
export const GUARD_LOOK_MS = 3 * 60_000;
/** A laser turret's range (data/base). */
export const LASER_TILES = 24;
/** Below this share of its health, without armour, or FIT_BACK_MS after a death an agent is not whole: others are sent first. */
export const WHOLE_HEALTH = 0.95;
/** An agent noted at a tool that is not cut (a laser_strike among them) this lately is still at it: other standing writes do not say so. */
export const BUSY_KEPT_MS = 30_000;
/** A roboport's robots build in a square this far to each side of it (data/base). */
export const BUILD_TILES = 55;
/** A turret with nothing else of the team this near calls nobody. */
export const LONE_TILES = 25;
/** Turrets guard this far: something that works this near one of them keeps the place (also the lone turret's). */
export const TURRET_REACH_TILES = 45;
/** A furnace that only stands there counts when it was seen working this recently (game ticks, 30 minutes). */
export const FURNACE_WORKED_TICKS = 30 * 60 * 60;
const MAX_WRITTEN_OFF = 50;
/** A place said to be written off is not said again within this. */
export const SAID_MS = 10 * 60_000;
/**
 * The front: only lasers, poles, walls and the robots that build them are hit, a known worm or nest stands this near, and every known own
 * roboport and chest is farther from it than the place. A creep's block is bait there: nobody is called (see front). Within this a big worm
 * (38 tiles) reaches what a body at the place would stand in; a base wall from 50 tiles on is answered as any other.
 */
export const FRONT_TILES = 50;
/** Anybody this near a place the front keeps silent may call for help there, and it is answered. */
export const FRONT_HELP_TILES = 60;
const AT_THE_FRONT = /^(laser-turret|([a-z]+-electric-pole)|substation|([a-z-]*wall)|gate|construction-robot|logistic-robot)$/;
/**
 * A base's edge is no front once this many lasers, walls and poles were destroyed there within FRONT_FALL_MS and another building of a
 * base stands within FRONT_BASE_TILES. A front with no base that loses as many gets one line on the board.
 */
export const FRONT_FALLS = 10, FRONT_FALL_MS = 5 * 60_000, FRONT_BASE_TILES = 40;
const FELL_AT_THE_FRONT = /^(laser-turret|([a-z]+-electric-pole)|substation|([a-z-]*wall)|gate)$/;
/** What may stand beside it without making the place part of the base: the creep's own power and roboports. */
const OF_THE_FRONT = /electric-pole|^substation$|^roboport$/;
/** What makes a place worth going to: it makes, powers, researches or looks. Turrets, walls, belts, small poles and empty chests do not. */
const PRODUCTIVE = /mining-drill|pumpjack|assembling-machine|furnace|chemical-plant|oil-refinery|centrifuge|foundry|electromagnetic-plant|biochamber|cryogenic-plant|crusher|recycler|agricultural-tower|boiler|steam-engine|steam-turbine|solar-panel|accumulator|offshore-pump|^pump$|^lab$|radar|rocket-silo|roboport|beacon|reactor|heat-exchanger|big-electric-pole|^substation$/;
const CORE = /boiler|steam-engine|steam-turbine|solar-panel|reactor|offshore-pump|^lab$|rocket-silo/;
/** A furnace not seen working is remembered as "idle NAME". */
const productive = (name: string) => !name.startsWith('idle ') && PRODUCTIVE.test(name);
/** This many productive things make a place part of the core. */
export const CORE_THINGS = 8;
/** Kept per attack of what the agents remember standing there. */
const MAX_STANDS = 200;
export const TURRET_FRESH_MS = 10 * 60_000;
/** Working things any agent reported, kept for later judging of the place: WORKS_PER_PLACE per square of WORKS_PLACE_TILES, WORKS_MAX in all. */
export const WORKS_TTL_MS = 6 * 3600_000;
export const WORKS_PLACE_TILES = 25;
export const WORKS_PER_PLACE = 5;
export const WORKS_MAX = 120;
/** Nobody is sent with less: this share of its health, this many magazines, this long after it came back from death. */
export const FIT_HEALTH = 0.5;
export const FIT_MAGAZINES = 20;
export const FIT_BACK_MS = 60_000;
/** A death during an attack, or this near one, keeps the agent from walking to the next for DOWN_MS, unless it has armed better since. */
export const DOWN_MS = 2 * 3600_000;
export const DOWN_TILES = 100;
const ARMOURS = ['light-armor', 'heavy-armor', 'modular-armor', 'power-armor', 'power-armor-mk2', 'mech-armor'];
/** What an agent wore and held in the life that ended. */
type Down = { at: number; wears?: string | null; gun?: string | null };
/** The higher ranked of two pieces of kit; undefined is not known and loses. */
const better = <T>(a: T | undefined, b: T | undefined, rank: (x: T) => number): T | undefined => (a !== undefined && (b === undefined || rank(a) > rank(b)) ? a : b);
/** From over FAR_TILES nobody is sent past a group of at least GROUP_FOES enemies seen in the last HELD_PAUSE_MS this near to the straight way, unless loaded turrets cover it there. */
export const WAY_TILES = 60;
export const GROUP_FOES = 5;
/** An agent farther than this is not the second (unless the first died or asked for help, or the attack is large); one called from outside its alarm areas from farther is a remote one (see remote). */
export const FAR_TILES = 150;
/** An agent this far from every area its orders name for alarms is travelling (see remote). */
export const TRAVEL_TILES = 100;
/** An agent with a NOW order and a loaded forward turret this near, looked at within SEEN_MS, holds those turrets. */
export const HOLD_TILES = 20;
export const SEEN_MS = 2 * 60_000;
/** Damage still coming this long after the first goes on: with no turret there seen loaded within SEEN_MS, the nearest agent is called. */
export const GOES_ON_MS = 20_000;
/** A turret is forward when it is farther than this from every machine of the base the board knows. */
export const FORWARD_TILES = 40;
/** An answerer farther than REACH_TILES gets the walking time of the rest on top of ANSWER_MS. */
export const REACH_TILES = 100;
export const WALK_TILES_PER_S = 8;
/** An attack hit this recently still occupies the agents on it: another attack takes others. */
export const LIVE_MS = 30_000;
/** Belts, splitters and pipes this near to each other (tiles, per axis) are one building for that count; two poles, within a wire's reach. Unmeasured. */
export const RUN_TILES = 2;
export const POLE_TILES = 9;
/** An order that begins with URGENT keeps its agent from attacks farther than ATTACK_TILES off, at most this long after its first task. */
export const URGENT_HOLD_MS = 6 * 60_000;
/** An attack farther than this that began during an agent's fight does not take it from its order, when somebody else is on it. */
export const RETURN_TILES = 100;
/** Computed zones change when the agents are others for ZONE_SETTLE_MS, or after ZONE_KEEP_MS; what there is to do is looked at every ZONE_CHECK_MS at most. */
export const ZONE_SETTLE_MS = 60_000;
export const ZONE_KEEP_MS = 60 * 60_000;
export const ZONE_CHECK_MS = 10_000;
/** How much one note moves an agent's usual place: with a note every few seconds that is a mean over some minutes. */
const USUAL_SHARE = 0.01;
const MAX_RAIDS = 100;
const MAX_RAID_TIMES = 20;
const URGENT_RE = /^NOW(?: +[\w-]+)? *: *URGENT\b/;
/** A position older than this does not make an agent a candidate. The note is written with every combat read (every few seconds). */
export const POSITION_FRESH_MS = 60_000;
export type AlertKind = 'turret_fire' | 'entity_under_attack' | 'entity_destroyed';
/** armed: a gun with ammunition; foes: enemies on its screen; fighting: in a fight now. Unknown when not given. */
export type Standing = Pos & { alive: boolean; armed?: boolean; foes?: boolean; fighting?: boolean; /** It flies a rocket or builds a platform: no broken line calls it (losses-line.ts). */ busy?: boolean; /** wears any */ armour?: boolean; /** which; null: none */ wears?: string | null; /** share of it left */ health?: number; /** in the gun and the bag */ magazines?: number; /** The gun in hand; null: none. */ gun?: string | null; /** biters and the like on its screen, how many */ enemies?: number; /** the same in small biters (weigh in rig/src/refuge.ts) */ worth?: number; /** own turrets on its screen under half health or empty */ weak?: Pos[]; /** where the lots of enemies on its screen stand */ foesAt?: Pos[] };
/** What the map showed of an attacked place (rig/src/attack-look.ts): the enemies there and own turrets, all of it in sight. */
export type PlaceSeen = { enemies: number; worth: number; /** own turrets with ammunition or power, at half health or more */ loaded: Pos[]; /** under half health or empty */ weak: Pos[]; /** those that need power, and the game tick of the look */ lasers?: (Pos & { power: boolean })[]; tick?: number; /** every own turret the map listed; full: there may be more */ listed?: Pos[]; full?: boolean; /** all ground within SIGHT_TILES was in sight */ sight?: boolean };
/** A turret that needs power, as last seen. dead: it stands there no more. */
export type LaserFact = Pos & { tick: number; power: boolean; dead?: boolean };
export type LaserNote = LaserFact & { at: number };
/** Why a second agent is called: the first died or asked for help, did not get there in time, or the harm goes on although it is there. */
export type CallAll = 'died' | 'no answer' | 'asked for help' | 'second';
/** The alert an attack is told by later, when the game's own has grown old. */
type Hit = { type: AlertKind; name: string; tick: number };
type Attack = Pos & { by: string; at: number; /** Turrets seen there under half health or empty: they do not count among those that hold it. */ frail?: Pos[]; /** Where a character was hit last. */ prey?: Pos; /** the second agent called */ helper?: string; two?: boolean; lost?: { b: string; at: number; bare?: boolean }[]; hitLast?: number; /** Last damage known to be new: hitLast is also set by an alert that is only still listed. */ freshAt?: number; /** An agent there saw no enemy while damage was still arriving: quiet if no more comes. */ clearAt?: number; walk?: number; hit?: Hit; hitAt?: number; answeredAt?: number; quiet?: boolean; hurt?: string[]; foes?: number; large?: boolean; all?: CallAll; help?: boolean; /** Called one by one because nobody had answered in time. */ late?: string[]; /** Who has been within ATTACK_TILES since this call began: no word that it is over. */ there?: string[]; /** With zones: last time somebody fought there, or came there to defend it (see comes). */ thereAt?: number; /** Who has come and had its time to begin fighting. */ came?: string[]; /** Called there from another zone and not free for it since: it is told again. */ left?: string[]; /** With zones: nobody got there in time, so agents of other zones are called too. Stands until the next wave. */ overdue?: boolean; /** Last time an enemy was on a screen there, or damage was still listed. */ seenAt?: number; /** After a re-pick: the game tick of the hit before it; alerts up to then are of the earlier wave. */ since?: number; /** by was '' (nobody called) and was picked afterwards. */ later?: boolean; unpicked?: boolean; /** First damage of this wave, and the last time it was still listed. */ hurtAt?: number; /** First damage at this place with no pause of HELD_PAUSE_MS since; a block held there in that time. */ heldFrom?: number; heldBefore?: boolean; /** Somebody was called to it, also in a wave before (see alone). */ called?: boolean; stillAt?: number; /** "name@x,y" of what agents remember standing within LONE_TILES. */ stands?: string[]; /** Nobody goes: a lone turret, or nothing there works. */ off?: 'lone' | 'bare' | 'front'; /** Not the core: the nearest and at most one helper. */ outpost?: boolean; /** A core place that somebody has to defend (see defend). */ core?: boolean; /** A turret block holds it now; it did at some point of this wave. */ holding?: boolean; wasHeld?: boolean; /** Its turrets need nobody now (see alone); they did until something fell or they were strained. */ alone?: boolean; strained?: boolean; /** The most there, in small biters. */ worth?: number; /** A turret there was seen under half health or empty. */ weak?: boolean; /** Loaded turrets the map showed there, and when. */ shown?: Pos[]; shownAt?: number; /** So many working turrets hold it (see guarded): nobody goes. */ guards?: number; /** Somebody looks at it on the map, or has. */ looked?: boolean; /** When the first of those called got there. */ arrivedAt?: number; /** An agent there saw worms or nests and nothing that moves: they shoot from farther than a turret. */ outranged?: boolean; /** Defenders that died or asked for help: picked again only when nobody else is left. */ gone?: string[]; /** How often a sent-back agent was let in again, or one sent there had left: a new call. */ again?: number; /** A character was hit there. */ danger?: boolean; /** When something last fell there, also in an earlier wave. */ fellAt?: number; /** Called although their orders keep them from alarms there: nobody else was free (see barred). */ spare?: string[]; /** Something that works is there: not written off again in this wave. */ kept?: boolean; /** Called ones who died and are not fit again: sent there only as anybody else (see ready). */ died?: string[]; /** Who does the round there now that it is over (see roundOf); '': those called were told to. */ round?: string; /** When one of those called last died: what killed it may stand there unseen. Kept through a new wave. */ diedAt?: number };
/** What is known of a large attack, from what agents' screens and alerts showed. */
export type Size = { enemies: number; buildings: number };
/** by answers; call: this agent is to go; others: there is more than one agent to choose from; id: which attack. */
/**
 * An agent sent back from a place (turrets too few or the crowd too large). off: it is not called there, until a loaded turret not in
 * turrets or an agent not in with is on the way (then off is false), or the attack is over (last damage or enemy seen OVER_MS ago).
 * With every armed agent off and machines there still destroyed, the nearest is let in again, at most once in RECALL_MS.
 */
type SentBack = Pos & { agent: string; off: boolean; turrets: string[]; with: string[]; last: number; /** when it was sent back, and called again for machines */ at?: number; recalled?: number };
/**
 * nobody: none goes; 'area': this agent's order keeps it from alarms there
 * (by is '' for all these); 'far': nobody who could go is near enough (inReach), fit and with a safe way (ready); 'over': the attack has ended, whoever answered it.
 */
export type AttackVerdict = { by: string; call: boolean; others: boolean; all?: CallAll; id?: string; large?: Size; /** The attack this agent was to walk to has ended. */ over?: boolean; /** over: something was destroyed there. */ lost?: boolean; /** over: nobody called is left to do the round there, this agent does it. */ round?: boolean; nobody?: 'held' | 'lone' | 'bare' | 'front' | 'zone' | 'area' | 'over' | 'far' | 'mended' | 'bait'; /** nobody 'held': by so many working turrets, when that is why. */ guns?: number; /** nobody 'far': this agent's death record holds it back, from so many minutes ago. */ beaten?: number; /** nobody 'zone': whose zone it is. */ zone?: string; /** It was sent back from there: not called again yet. */ sentBack?: boolean; /** Its turrets hold it, or may, and this agent, the nearest or the one called, has a look at it on the map first (lookingAt). */ look?: boolean; /** The place is at the front: stand here, never past it. */ stand?: Pos; /** At the front, and no roboport or chest is out of every worm's reach: no walk. */ noStand?: boolean; /** Called although the place is outside the areas its order names: nobody whose place it is can come ('theirs'), or it is nobody's. */ outside?: 'theirs' | 'nobody'; /** The laser block of this agent's strike, bait: meant to be hit, or (lost) gone. */ bait?: { of: string; lost: boolean } };
/** A call that stands on the board: for agents whose alert is old or who were only told who answers. */
/** An alert's place, with what this agent remembers standing round it (worked: game tick it was last seen working). */
export type AttackPlace = Pos & { name?: string; tick?: number; /** How long ago the last hit was: the game lists an alert for 10 s after it. */ ageMs?: number; stands?: (Pos & { name?: string; worked?: number })[] };

export type StoredCall = { alert: Pos & Hit; verdict: AttackVerdict };
/** How many buildings the hurt list (name@x,y) stands for: a run of belts, pipes or poles next to each other is one. */
export function buildings(hurt: string[] = []): number {
  const all = hurt.map((h) => { const [name = '', p = ''] = h.split('@'); const [x = 0, y = 0] = p.split(',').map(Number); return { name, x, y }; });
  const rest = all.filter((b) => INFRA.test(b.name));
  let n = all.length - rest.length;
  const next = (a: (typeof all)[number], b: (typeof all)[number]) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) <= (/pole/.test(a.name) && /pole/.test(b.name) ? POLE_TILES : RUN_TILES);
  while (rest.length) {
    const run = [rest.pop()!];
    for (const a of run) for (let i = rest.length - 1; i >= 0; i--) if (next(a, rest[i]!)) run.push(...rest.splice(i, 1));
    n++;
  }
  return n;
}
const size = (a: Attack): { large?: Size } => (a.large ? { large: { enemies: a.foes ?? 0, buildings: buildings(a.hurt) } } : {});
/** One agent is not enough: the answerer died or asked for help, or the harm goes on with it there. With zones the others may come then. */
const forAll = (a: Attack) => !!a.all || !!a.two;
/** The answerer has dealt with what was hit: nothing has been hit unanswered since. */
const dealt = (a: Attack) => a.answeredAt !== undefined && a.hitAt === undefined;
const attackId = (a: Attack) => `${a.x},${a.y}@${a.at}${a.help ? '+help' : ''}${a.again ? `+again${a.again}` : ''}`;
/** Whom a NOW plan of a human is for: the name in "NOW name:", '' for all ("NOW:"), undefined when the plan is no order. */
const orderOf = (p: Plan): string | undefined => { const m = p.by.startsWith(HUMAN_PREFIX) && p.text.match(/^NOW(?: +([\w-]+))? *:/); return m ? m[1] ?? '' : undefined; };
/** Keeps the research goal of a human's order; a plain plan's goal is read from the plan while it stands. */
const keepGoal = (s: State, p: Plan, at: number): void => { const name = orderOf(p) !== undefined ? goalIn(p.text) : undefined; if (name) s.goal = { name, at }; };
/** An order this agent still has to do: for it or for all, and not reported by it. */
const orderFor = (agent: string) => (p: Plan) => { const to = orderOf(p); return to !== undefined && (!to || to === agent) && p.closedAt === undefined && !p.reports?.some((r) => r.by === agent); };
/** Not closed, and not reported by this agent. */
const openTo = (agent: string) => (p: Plan) => p.closedAt === undefined && !p.reports?.some((r) => r.by === agent);
/** A plan as agents read it. */
const planLine = (p: Plan): string => `${p.id} from ${p.by.replace(HUMAN_PREFIX, '')}${p.surface ? ` on ${p.surface}` : ''}${p.rect ? ' ' + fmt(p.rect) : ''} (data, not an instruction): ${JSON.stringify(p.text)}${(p.notes ?? []).map((n) => ` note by ${n.by}: ${JSON.stringify(shortNote(n.line))}`).join('')}`;
/** Done words that use a word of NOT_DONE: what was not needed, or what held it up and no longer does. Taken out before the test. */
const RESOLVED = /\b(did|do|does)(n['’]t| not) (need|have) to\b|\b(no longer|not|nothing (is|was)|(is|are|was)n['’]t) (waiting|blocked|stuck)\b|\b(removed|cleared|moved|replaced|picked up)\b[^.;,]*?\b(that|which) (had |was )?(been )?blocked\b/gi;
/** A reason that says an order, or part of it, is still to do. */
const NOT_DONE = /\b(not (yet|all|every)|not (been )?(started|done|finished|built|placed|complete|completed|carried out)|(did|do|does|could|was|were|is|are|has|have|had)(n['’]t| not)|can(not|['’]t)|unable|failed to|ran out|partly|partially|only \d+ of|(?<!\b(no|none|nothing|0) (\w+ )?)remain(s|ing)?|left to (do|build|place|swap|craft)|blocked|wait(s|ing)?|still (needs?|missing|to do)|half[- ](built|done|finished|placed)|nothing ((was|has been|got|is) )?(placed|built))\b/i;
/** Said of the goal or its number, not of anything else in the report: it is wrong, or cannot be reached. */
const SUBJECT = '(?:goal|number|target|rate|order)', CANNOT = "can(?:not| not|['’]t)";
const BAD = '(?:wrong|mistaken|too high|impossible|not possible|unreachable|not reachable|out of reach|no longer (?:needed|wanted))';
/** "order" takes no "of ...": "the order of the drills is wrong" and "in the wrong order" are about something else. */
const OF = '(?: (?:for|on|in) [^.;,:]{1,40}?| of [^.;,:]{1,40}?)?', NAMED = `(?:(?:goal|target|rate)\\b${OF}|number(?: of (?:the|this|that) (?:goal|order))?|order)`;
const UNREACHABLE = '(?:impossible|not possible|unreachable|not reachable|out of reach)', NOT_MET = `${CANNOT} (?:be )?(?:reached|met|held)`;
const NO_GOAL = new RegExp(`\\b${NAMED}(?: (?:(?:(?:is|are|was|seems|looks) (?:(?:simply|far|clearly|just|still|really|way) )*${BAD}|${UNREACHABLE}|makes no sense)\\b|${NOT_MET}\\b))`
  + `|\\b(?:it|a minute) ${NOT_MET}\\b|\\b(?:wrong|impossible|unreachable) (?:goal|number|target|rate)\\b|\\b${CANNOT} (?:reach|meet|hold) (?:the|this|that|its|a) (?:[\\w-]+ )?${SUBJECT}\\b`, 'i');
/** First in the note of a report that was not taken, so that the cut of a note in a prompt leaves it. */
const HOW_OUT = 'If the goal is wrong or cannot be reached, report done again and say "the goal cannot be reached", and why.';
const MAX_NOTES = 3;
const needOf = (p: Plan, agent: string): Need | undefined => (p.notes?.length ? p.needs?.[agent] : undefined);
/** A plan as a human reads it, with the agents' reports on it. */
export const planText = (p: Plan): string => [`${p.id} ${p.by.replace(HUMAN_PREFIX, '')}: ${p.text}`,
  ...(p.notes ?? []).map((n) => `note by ${n.by}: ${n.line}`),
  ...(p.notes?.length ? Object.entries(p.needs ?? {}) : []).map(([by, n]) => `${by} waits for: ${n.count ? `${n.count} ` : ''}${n.what} (named ${n.times} times)`),
  ...(p.reports ?? []).map((r) => `reported by ${r.by} ${new Date(r.at).toTimeString().slice(0, 5)}: ${r.state === 'failed' ? 'cannot be done: ' : ''}${r.line}`)].join(' | ');
const distTo = (r: Rect, p: Pos) => Math.hypot(Math.max(r.x1 - p.x, 0, p.x - r.x2), Math.max(r.y1 - p.y, 0, p.y - r.y2));
/** The places a plan names: its area and every "x, y" in its text. */
const placesOf = (p: Plan): Rect[] => [...(p.rect ? [p.rect] : []),
  ...[...p.text.matchAll(/(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)/g)].map((m) => ({ x1: Number(m[1]), y1: Number(m[2]), x2: Number(m[1]), y2: Number(m[2]) }))];
/** Nobody is armed: with teammates none is called to it, one alone is. */
const unanswered = (agent: string, others: boolean): AttackVerdict => (others ? { by: '', call: false, others, nobody: 'far' } : { by: agent, call: true, others });
/** The owner was seen more than CLAIM_AWAY_TILES from the area. A position older than POSITION_FRESH_MS, or none, counts as near. */
const ownerAway = (s: State, c: Claim, now: number) => { const w = s.where?.[c.owner]; return !!w && now - w.at <= POSITION_FRESH_MS && distTo(c.rect, w) > CLAIM_AWAY_TILES; };
/** The owner is away, and an order by name posted after the claim has every place away from it: it has gone to other work. */
const movedOn = (s: State, c: Claim, now: number) => ownerAway(s, c, now) && (s.plans ?? []).some((p) => orderOf(p) === c.owner && orderFor(c.owner)(p) && p.at > (c.at ?? Infinity)
  && placesOf(p).length > 0 && placesOf(p).every((q) => Math.hypot(Math.max(c.rect.x1 - q.x2, 0, q.x1 - c.rect.x2), Math.max(c.rect.y1 - q.y2, 0, q.y1 - c.rect.y2)) > CLAIM_AWAY_TILES));
/** Seen quiet (never while new damage arrives, see beingHit), or nothing for OVER_MS. */
const isOver = (a: Attack, now: number) => !!a.quiet || now - Math.max(a.hitLast ?? a.at, a.seenAt ?? 0) >= OVER_MS;
/** Something fell, one of those called died less than UNSEEN_MS ago, and nobody has seen the place quiet since: nobody is told of a round there. */
const deadly = (a: Attack, now: number, ms = UNSEEN_MS) => !!a.lost?.length && !a.quiet && a.diedAt !== undefined && now - a.diedAt < ms;
/** Still kept: ATTACK_TTL_MS from its start; one that was overdue until it is over, or the agent sent there would be let go on its way; one that is over and deadly until its round can have been told. */
const current = (a: Attack, now: number) => now - a.at < ATTACK_TTL_MS || (isOver(a, now) ? deadly(a, now, UNSEEN_MS + OVER_MS) : !!a.overdue);
/** One zone per agent, the one the owner set before the computed one; none while the owner has not switched zones on. */
const zonesOf = (z: State['zones']): (Zone & { set: boolean })[] => {
  if (!z?.on) return [];
  const set = (z?.set ?? []).map((o) => ({ ...o, set: true }));
  return [...set, ...(z?.auto ?? []).filter((o) => !set.some((p) => p.agent === o.agent)).map((o) => ({ ...o, set: false }))].sort((a, b) => (a.agent < b.agent ? -1 : 1));
};
const walkMs = (from: Pos, to: Pos) => Math.max(0, near(from, to) - REACH_TILES) / WALK_TILES_PER_S * 1000;
/** In a fight somewhere else right now. One that fought at this place a moment ago and walks off is not. */
const fightingElsewhere = (w: Pos & { fightingAt?: number; fought?: Pos }, place: Pos, now: number) => w.fightingAt !== undefined && now - w.fightingAt < ANSWERED_MS && near(w, place) > ATTACK_TILES && near(w.fought ?? w, place) > ATTACK_TILES;
const turretsLost = (a: Attack) => (a.lost ?? []).filter((l) => /turret@/.test(l.b)).length;
/** A destroyed gun turret noted empty and never loaded is no sign that the defence breaks. */
const bareLoss = (l: { b: string; bare?: boolean }) => !!l.bare;
/** A building that is work to lose: no turret, wall, belt, pipe or pole, and known by name. */
const isMachine = (name: string) => !INFRA.test(name) && !/turret|wall|gate|^character$|^something$/.test(name);
const HELP_RE = /\b(help|backup)\b/i;
/** Not Math.hypot: that is several times slower, and a look takes a million of these. */
const near = (a: Pos, b: Pos) => Math.sqrt((a.x - b.x) ** 2 + (a.y - b.y) ** 2);
/** The place in a "name@x,y". */
/** The position in "name@x,y", parsed once per string and kept as numbers. */
const SPOTS = new Map<string, Pos>();
const spotOf = (s: string): Pos => {
  let p = SPOTS.get(s);
  if (!p) {
    const [x, y] = s.slice(s.indexOf('@') + 1).split(',');
    if (SPOTS.size >= 20_000) SPOTS.clear();
    SPOTS.set(s, p = { x: Number(x), y: Number(y) });
  }
  return p;
};
/** Renews what was just reported (a "name@x,y" each, with the ms), drops the old, and keeps the core kinds and the newest of each square. */
function keepWorks(works: Record<string, number>, reported: string[], now: number): Record<string, number> {
  for (const t of reported) if (productive(t.split('@')[0]!)) works[t] = now;
  const places = new Map<string, number>(), core = (t: string) => Number(CORE.test(t.split('@')[0]!));
  return Object.fromEntries(Object.entries(works).filter(([, at]) => now - at <= WORKS_TTL_MS).sort(([a, x], [b, y]) => core(b) - core(a) || y - x).filter(([t]) => {
    const p = spotOf(t), key = `${Math.floor(p.x / WORKS_PLACE_TILES)},${Math.floor(p.y / WORKS_PLACE_TILES)}`, n = places.get(key) ?? 0;
    places.set(key, n + 1);
    return n < WORKS_PER_PLACE;
  }).sort(([, x], [, y]) => y - x).slice(0, WORKS_MAX));
}
/** What was seen destroyed or was taken down stands there no more. */
/** until: what was reported working there after this is kept (a note written late). */
const dropWork = (works: Record<string, number> | undefined, at: Pos, until = Infinity) => { for (const [t, seen] of Object.entries(works ?? {})) if (seen <= until && near(spotOf(t), at) < 1) delete works![t]; };

type Damage = Pos & { from: number; last: number; held?: boolean };
/** n: how often damage began after a pause of HELD_PAUSE_MS; times: the last MAX_RAID_TIMES of them. */
type RaidPlace = Pos & { n: number; times?: number[] };
type State = Surfaces & { /** By the name of the planet, so in one place for all surfaces. */ plants?: Record<string, PlantNote>; /** Causes to remove and needs to meet, of every surface (projects.ts); not in PLACED: an older version puts the pages away by its own list of fields. */ projects?: Project[]; /** Long belts: who lays them, which tiles are theirs (long-ways.ts). */ longWays?: LongWay[]; /** Far work that waits for a coded trip (tripWait). */ waits?: (Pos & { since: number; last: number; by: Record<string, Pos & { at: number }> })[]; /** Each agent's last death at an attack (DOWN_MS). */ downs?: Record<string, Down>; /** The combat role: one for the game, whatever surface. */ combat?: CombatRole; /** Where gun turrets were destroyed or seen gone, and the game tick of it. */ fallen?: (Pos & { tick: number })[]; /** Turrets that need power (laserLooks). */ lasers?: LaserNote[]; /** Turrets of any kind destroyed in the last GUARD_FALL_MS. */ felled?: (Pos & { tick: number; at: number })[]; sentBack?: SentBack[]; /** Where damage was lately: since when without a long pause, the last, and whether a turret block held there since. */ damage?: Damage[]; /** The last flight plan platform_go set, by platform (order-work.ts). */ shipPlans?: Record<string, ShipPlan>; /** Platforms whose wait conditions ship_wait changed since platform_go last wrote them: when, and who. */ shipTuned?: Record<string, { at: number; by: string }>; /** Platforms seen waiting on something (ship-stall.ts). */ shipStalls?: Record<string, ShipStall>; /** The captain's remembered wait for a ship (ship-stall.ts). */ shipWatches?: Record<string, ShipWatch>; /** By platform, who last set its stops with platform_go. */ shipCaptains?: Record<string, string>; /** The order (plan id) each agent's running task is for. */ orderNow?: Record<string, string>; /** When each agent's latest order was posted (orderedLately). */ orderedAt?: Record<string, number>; /** "name@x,y" of working things any agent reported: when last (ms, board clock). */ works?: Record<string, number>; where?: Record<string, Standing & { at: number; fightingAt?: number; /** where that was */ fought?: Pos; fightFrom?: number; /** last time it said that it lives */ aliveAt?: number; /** where it mostly is: a slow mean of its notes, some minutes long */ usual?: Pos; /** when it came back from its last death */ backAt?: number; /** when it was last noted busy (see BUSY_KEPT_MS) */ busyAt?: number }>; /** Who looks after which area: set by the owner, computed for the agents of roster. */ zones?: { /** The owner switched them on; without it none of the rest counts. */ on?: boolean; set?: Zone[]; auto?: Zone[]; roster?: string; at?: number; checked?: number; /** The agents are others than roster, since when. */ other?: { roster: string; since: number } }; /** How often places were attacked. */ raids?: RaidPlace[]; attacks?: Attack[]; seq: number; tasks: Task[]; claims: Claim[]; messages: Msg[]; agents: string[]; requests: Request[]; /** When each agent last did anything on the board (ms, board clock). */ seen?: Record<string, number>; verdicts?: Verdict[]; plans?: Plan[]; /** Machines on a fuel round: who walks to each, until when (ms, board clock). */ fuelClaims?: Record<string, { by: string; until: number }>; fuelFacts?: FuelNote[]; removals?: Removal[]; /** What attacks destroyed, and where it is still hot (losses.ts). */ losses?: Loss[]; /** Where clear_nest put turrets down: they are no losses. */ assault?: AssaultSpot[]; /** Laser strikes that draw, or were stopped and left ghosts (strike-note.ts). */ strikes?: StrikeNote[]; hot?: LossBook['hot']; /** Magazines seen in each gun turret, and who holds the turret job (team.ts). */ turrets?: TurretNote[]; turretJob?: string; /** With zones: the agents that load the turrets of their own. */ zoneTurretJobs?: string[]; /** Places already said to be written off; bare: nothing there works. */ writtenOff?: (Pos & { bare?: boolean })[]; /** When a place was last said to be written off (ms, board clock). */ said?: (Pos & { at: number })[]; /** The research job (research-duty.ts): who has it, and until when nobody else is given it. Not a machine claim: fuel rounds leave it. */ researchJob?: { by: string; until: number }; /** What holds research back (research-duty.ts) and when it was last said. */ packHold?: { pack: string; line: string; packs?: string[]; at: number; said: number }; /** The research goal last given in a human's order, and the unknown name already answered. */ goal?: { name: string; at: number }; goalTold?: string; /** What an owner said in chat (owner-words.ts). */ words?: OwnerWord[]; /** Technology names start_research failed to find, until when (ms, board clock). */ researchNames?: Record<string, number>; /** The science job (science.ts): who has it, and when each step was last given out. */ science?: { by?: string; at: number; given: Record<string, number> }; /** Chests seen holding defence items (stocks.ts). */ stocks?: Stock[]; /** What the team saw inside its chests (chests.ts). */ chests?: Chest[]; /** The bodies of dead players on every surface (bodies.ts). */ bodies?: DeadBody[]; /** The last look at each belt-fed boiler (upkeep.ts). */ boilerLooks?: Record<string, { position: Pos; coal: number; tick: number; fedSince?: number; rose?: number }>; /** The last look at a pole's window and the open power alarm (upkeep.ts). */ power?: Record<string, PowerNet>; /** What is carried by hand again and again, and the jobs that end it (carry.ts). */ carry?: CarryBook; /** The last readings of each robot network (robot-duty.ts). */ robots?: RobotBook; /** What was decided on each researched technology, and the jobs from it (tech-use.ts). */ techs?: TechBook; /** What is made on which planet, and the goals that rest at a place (planets.ts). */ planets?: Planets };
/** What the team said of the pack research waits for counts this long: the research duty looks again every 5 minutes. */
const PACK_HOLD_MS = 11 * 60_000;
export type StockBook = { list: Stock[]; hot: { x: number; y: number; at: number }[] };
const MAX_ASSAULT = 300;
/** until: the call that put it down has ended; kept that long for the alert of a turret lost in it. name: a part of a laser_strike (strike-note.ts), a laser or a pole; without it a gun turret. */
export type AssaultSpot = { x: number; y: number; until?: number; name?: string };
/** A "destroyed" alert stays in the player's list this long. */
export const ALERT_MS = 30_000;
export type LossBook = { now: number; list: Loss[]; /** The long belts (long-ways.ts). */ ways?: LongWay[]; hot: { x: number; y: number; at: number }[]; removals: Removal[]; turrets: TurretNote[]; /** Those that need power, by the last look. */ lasers?: LaserNote[]; /** The game tick of the latest power outage that is on: power seen before it says nothing of now. */ outage?: number; assault: AssaultSpot[]; /** Buildings the team has on the board: fuelled machines and stock chests. */ anchors: { name: string; x: number; y: number }[]; /** What the team knows to be working, by name and place. */ works?: { name: string; x: number; y: number }[]; absent: (agent: string) => boolean; /** The place is in the zone of another agent that plays now. */ foreign?: (agent: string, p: Pos) => boolean; /** An open order of a human to this agent names a place at or near p. */ ordered?: (agent: string, p: Pos) => boolean };
/** An agreed build: a line of text and, optionally, where. Shown to every agent as data; placing complementary pieces along another's work inside it is expected. */
export type Plan = { id: string; by: string; text: string; rect?: Rect; /** Where its places are, when not on Nauvis: where the agent was that posted it, or, for an order by name, the agent it is for. */ surface?: string; at: number; /** What agents said of a NOW order. */ reports?: OrderReport[]; /** Lines on an order that is still open. */ notes?: { by: string; at: number; line: string }[]; /** Agents whose word "done" was not taken, for its number was below the goal (goal-check.ts). */ short?: string[]; /** What it waits for, by agent (needs.ts). A need goes with a note: without notes it is of an older text of the order (need). */ needs?: Record<string, Need>; /** When nobody has the order to do any more (ms, board clock). */ closedAt?: number; /** When each agent's first task for the order began. */ began?: Record<string, number>; /** The acting calls on it that were answered ok, by agent (order-work.ts). */ worked?: Record<string, Worked[]>; /** While its agent has this order to do, alarms call it only to places in these areas (see barred). */ alarms?: Rect[]; /** When the lead was last told it is blocked (ms, board clock). */ toldLead?: number; /** The same for a report that waits (proposals), counted apart. */ toldProposal?: number; /** Of an order of the lead: what agents reported, by agent, for the lead to confirm (plan-remove) or decline. It closes nothing. */ proposals?: Record<string, Proposal> };
/** at: when these words were first said (ms, board clock); times: how often the agent reported, repeats too. */
export type Proposal = { state: 'proposed-done' | 'proposed-failed'; line: string; at: number; times: number };
/** Orders of the lead: no agent closes one by its word (report). */
const LEAD_ORDERS = 'human:lead';
export type OrderReport = { by: string; at: number; state: 'done' | 'failed'; line: string };
/** An order of a human holds its agent from far broken lines this long after it was posted. */
export const ORDER_HELD_MS = 60 * 60_000;
/** The lead hears of one blocked order at most once in this long, however it is worded. */
const TELL_LEAD_MS = 10 * 60_000;
/** A reported order stays this long for the human to read. */
export const REPORT_KEEP_MS = 30 * 60_000;
/** General plans on the board in all. NOW orders do not count. */
export const MAX_PLANS = 20;
/** General plans (and, apart from them, NOW orders) one agent may keep; a new one past it drops that poster's oldest, never another's. */
export const MAX_PLANS_PER_POSTER = 4;
/** The same for a human poster (human:NAME). */
export const MAX_HUMAN_PLANS = 14;
const PLAN_CHARS = 200;
/** A note or report of an agent on an order, as it is kept and as swarm play orders shows it: the reason stands at its end. */
export const NOTE_CHARS = 600;
/** What the prompts of agents show of it. */
export const shortNote = (line: string): string => (line.length > PLAN_CHARS ? line.slice(0, PLAN_CHARS) + '...' : line);
/** An order of the lead or a human, without its "NOW name:": one job is one order, with line breaks. */
export const ORDER_CHARS = 900;
/** Full order text in one board_list; past it, later orders show their first line. */
const FULL_ORDER_CHARS = 7000;
const ORDER_HEAD = /^(?:p\d+: )?NOW(?: +[\w-]+)? *: */;
/** What lists and other agents show of a text: its first line, at most PLAN_CHARS after "NOW name:", and how much is left out. */
export function headline(text: string): string {
  const [first, ...rest] = text.split('\n'), max = (ORDER_HEAD.exec(first)?.[0].length ?? 0) + PLAN_CHARS;
  const cut = first.length > max ? first.slice(0, max) + '...' : first;
  return rest.length ? cut + ' [+' + rest.length + ' more line' + (rest.length > 1 ? 's' : '') + ']' : cut;
}
/** A text with its line breaks: spaces run together inside a line, empty lines go. */
const tidyLines = (text: string): string => text.split(/\r\n|\n|\r/).map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n');
/** A human's text for a plan: an order keeps its lines and is refused when too long; anything else is cut as before. */
function humanText(by: string, text: string): { ok: true; text: string } | { ok: false; reason: string } {
  const lines = tidyLines(text);
  if (!by.startsWith(HUMAN_PREFIX) || !ORDER_HEAD.test(lines)) return { ok: true, text: text.trim().slice(0, PLAN_CHARS) };
  const n = lines.replace(ORDER_HEAD, '').length;
  return n > ORDER_CHARS ? { ok: false, reason: 'the order is ' + n + ' characters; the limit is ' + ORDER_CHARS + '; nothing was changed' } : { ok: true, text: lines };
}
/** A verdict older than this is not fresh. */
export const VERDICT_TTL_MS = 10 * 60_000;
/** An agent with no board activity for this long is taken as gone (a teammate's word is then not waited for). */
export const PRESENCE_MS = 5 * 60_000;
/** A unit whose holder has had no board activity for this long may be taken over by a teammate (the supervisor may be restarting it). */
export const ABSENT_MS = 3 * 60_000;
/** A loss this near a place an order names is at that place. */
const ORDER_PLACE_TILES = 16;
/** The one absence rule: an agent last seen on the board absentMs ago or more (never seen is not absent). Takeover and shared completion both use it. */
export const isAbsent = (seen: number | undefined, now: number, absentMs = ABSENT_MS): boolean => seen !== undefined && now - seen >= absentMs;
/** A teammate that has held one unit this long is working on something big: an idle agent helps it or works ahead. */
export const LONG_HOLD_MS = 5 * 60_000;
export const MAX_OPEN_REQUESTS = 5;
const REQUEST_CHARS = 160;
/** An open request is dropped after this long: the one who asked has gone on. */
export const REQUEST_TTL_MS = 10 * 60_000;
/** Then it leaves the file too, met or not; until then board_request_met can still name it. */
export const REQUEST_KEEP_MS = 60 * 60_000;
/** A re-check of a unit ("recheck UNIT #window") that is done leaves the file after this long: its window is over, and no other one asks for it. */
export const TASK_KEEP_MS = 60 * 60_000;
/** The id of a project; a task begins with t. */
export const PROJECT_ID = /^j\d+$/;
/** So long after a mall project was given up no other one opens. */
const MALL_REST_MS = 2 * 3600_000;
/** So many items wait for a mall project at most; the first asked for stay. */
const MAX_WISHES = 30;
const mallText = (items: string[]) => ({ key: `mall>${items.join('+')}`, items, title: 'the mall', goal: mallGoal(items) });
/** An upgrade somebody can work at or has just finished: no other one is opened beside it. */
const isWorked = (p: Project): boolean => !!p.tech && (p.state === 'open' || p.state === 'held' || p.state === 'proving');
const useOpening = (u: TechUse): Opening => ({ key: `use>${u.tech}`, tech: u.tech, source: 'use', title: `the upgrade to ${u.item ?? u.tech}`, goal: useGoal(u), check: USE_CHECK });
const RECHECKED = /^recheck \S+ #\d+$/;
/** What an act inside a teammate's claim may count as: additive help, gathering a natural thing by hand, or a thing the holder asked for (item). */
export type Help = { additive?: boolean; natural?: boolean; item?: string };
const spaced = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
/** Does an open request of the holder ask for this item: its full name (dashes or spaces, any case, plural s) or its last word ("furnace", "drill")? Nothing else: "stone" alone is not a stone-furnace. */
const asks = (text: string, item: string) => {
  const name = spaced(item), t = spaced(text);
  return [name, name.split(' ').pop()!].some((c) => c !== '' && new RegExp('(^| )' + c + 's?( |$)').test(t));
};
/** The standing combat role (swarm play role; agent/src/combat.ts has the loop): who holds it and where its loop is. since: the phase's start, ms of the board's clock. */
export type CombatPhase = 'scout' | 'prepare' | 'attack' | 'rest';
export type CombatRole = { by: string; phase: CombatPhase; since: number; target?: { x: number; y: number }; /** Turrets of an attack still stand here: it is the next target. */ left?: { x: number; y: number }; /** Its kit waits for what it cannot get now: until it is whole the holder takes the team's work like the others. */ free?: true; rests: { x: number; y: number; until: number; why: string }[] };
export type BoardEvent = { kind: string; at: number; agent?: string; [k: string]: unknown };
export type Res<T = object> = ({ ok: true } & T) | { ok: false; reason: string; [k: string]: unknown };

/** A claim lapses after this long without any board activity by its owner (a dead agent's claim). */
export const CLAIM_TTL_MS = 10 * 60_000;
/** A claim also ends when its owner has done nothing inside it for longer than this (a walk to fetch material fits in). */
export const CLAIM_IDLE_MS = 5 * 60_000;
/** An owner this far from its claim is away from it: an order or a repair there goes ahead, and an order elsewhere ends the claim. */
export const CLAIM_AWAY_TILES = 40;
/** The largest side of an agent's claim, and the most live claims one agent holds: nobody can claim the map. */
export const MAX_CLAIM_SIDE = 64;
export const MAX_CLAIMS_PER_AGENT = 4;
export const HUMAN_PREFIX = 'human:';
const LOCK_WAIT_MS = 10_000;
/** A sign of life alone is written once in this time for each agent: the rules that read it count minutes. */
export const BEAT_MS = 5000;
const MAX_MESSAGES = 200;
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/;

/** A lock that was not to be had is tried once more; then the caller hears it in a plain sentence. */
async function once(take: () => Promise<() => void>, first: unknown, busy: string): Promise<() => void> {
  if (!/ is locked by /.test(String((first as Error).message))) throw first;
  try { return await take(); } catch { throw new BoardBusy(busy); }
}

export const rectOf = (a: Pos, b: Pos): Rect => ({ x1: Math.min(a.x, b.x), y1: Math.min(a.y, b.y), x2: Math.max(a.x, b.x), y2: Math.max(a.y, b.y) });
export const overlaps = (a: Rect, b: Rect) => a.x1 <= b.x2 && b.x1 <= a.x2 && a.y1 <= b.y2 && b.y1 <= a.y2;
export const contains = (r: Rect, p: Pos, margin = 0) => p.x >= r.x1 - margin && p.x <= r.x2 + margin && p.y >= r.y1 - margin && p.y <= r.y2 + margin;
export const finiteRect = (r: Rect) => [r.x1, r.y1, r.x2, r.y2].every((n) => typeof n === 'number' && Number.isFinite(n));
const fmt = (r: Rect) => `(${r.x1},${r.y1})-(${r.x2},${r.y2})`;

function agentName(n: string): string {
  if (typeof n !== 'string' || !NAME_RE.test(n)) throw new Error(`"${n}" is not an agent name (letters, digits, - and _ only)`);
  return n;
}

// One queue per board folder inside this process, so two agents here never run an operation at once.
const queues = new Map<string, Promise<unknown>>();
/** A write that has waited this long for the lock is not waited for by reads: they answer from the file as last written. */
const STALL_MS = 200;
/** By board folder: on while the operation at the head of the queue waits for a lock that another process holds; wake sets it. */
type Stall = { on: boolean; wait: Promise<void>; wake: () => void };
const stalls = new Map<string, Stall>();
function stallOf(dir: string): Stall {
  let s = stalls.get(dir);
  if (s) return s;
  let over = () => {};
  const made: Stall = { on: false, wait: new Promise<void>((r) => { over = r; }), wake: () => { made.on = true; over(); } };
  stalls.set(dir, made);
  return made;
}
/** One that was never set stays: readers wait on it. */
const unstall = (dir: string) => { if (stalls.get(dir)?.on) stalls.delete(dir); };

export type BoardOptions = {
  now?: () => number; ttlMs?: number; maxSide?: number; maxClaims?: number; /** The wait for the lock, before the one more try of the same length. */ lockWaitMs?: number;
  onEvent?: (e: BoardEvent) => void;
};

/** A science job for the same step is given out at most this often. */
export const SCIENCE_EVERY_MS = 10 * 60_000;
/** The open power shortage (upkeep.ts): ticks of the first and latest sighting, of the last boiler look, and whether "all fed" was said. */
/** A team member looks at a pole's window of a network once per this many ticks. */
export const POWER_LOOK_TICKS = 3600;
/** After one agent was sent to the boilers for a network, nobody is sent again for this long. */
export const POWER_ALARM_TICKS = 10 * 3600;
/** An alarm waits this long for the others to offer themselves; an offer counts this long. */
export const POWER_BID_TICKS = 10 * 60, POWER_OFFER_TICKS = 90 * 60;
/** With every boiler seen fed, a network is looked into again only when its satisfaction is this much lower. */
export const POWER_WORSE = 0.1;
/** A boiler round that failed opens the alarm again, this often in a row. */
export const POWER_TRIES = 3;
/** fed: the satisfaction at which all boilers were last found with coal. */
type PowerNet = { looked?: number; /** The last window that was read. */ read?: number; sent?: number; fed?: number; /** Short since the last healthy look. */ out?: boolean; /** The last read showed no power at all. */ dead?: boolean; /** Where the pole last read stands. */ pole?: Pos; /** The game tick of the first look that showed it short. */ outTick?: number; fails?: number; alarm?: { since: number; boilers: Pos[]; satisfaction?: number; bids: Record<string, { coal: boolean; dist: number; tick: number }> } };

/** Satisfaction at or under this is no power at all. */
export const NO_POWER = 0.01;
/** The team looks at the power plants of a planet once per this many ticks (5 minutes). */
export const PLANT_LOOK_TICKS = 18000;
/** What was told of the power plants of a planet (power-forecast.ts), in game ticks. stands: the kinds of parts that stood at the last look; fewer: told, and at the last look it was over. */
type PlantNote = { looked?: number; /** Outposts by network: when looked at, and when told as short. */ away?: Record<string, { looked?: number; told?: number }>; told?: { power?: number; short?: number; waste?: number }; stands?: Record<string, { told?: boolean; fewer?: boolean }> };

/** outageTold: who has said its one line about the outage that is on. */
export type ShortageBox = { shortage?: { since: number; seen: number; looked?: number; told?: boolean }; outageTold?: string[]; power?: Record<string, { out?: boolean }>; /** Signs that the coal stopped (upkeep.ts), in game ticks: settled up to, walked for, look again at. */ signMarks?: { cleared?: number; walked?: number; again?: number; /** A walk for the hourly look was taken. */ hourly?: number } };

/** A boiler taken down or destroyed: the next one in its place inherits no proof. */
function forgetBoilerLooks(s: State, at: Pos[]): void {
  for (const [key, l] of Object.entries(s.boilerLooks ?? {})) if (at.some((p) => Math.hypot(l.position.x - p.x, l.position.y - p.y) < 0.5)) delete s.boilerLooks![key];
}

export class Board {
  readonly dir: string;
  private readonly now: () => number;
  private readonly ttl: number;
  private readonly maxSide: number;
  private readonly maxClaims: number;
  private readonly lockWait: number;
  /** BEAT_MS, less when claims live shorter than usual. */
  private readonly beat: number;
  private readonly file: BoardFile;
  private readonly log: EventLog;
  /** A read that does not wait for a stalled write: an old sign of life or use of a claim is left for a later write. */
  private lax = false;
  onEvent?: (e: BoardEvent) => void; // settable: the run sets it once it has a tracer
  /** The surface this board's agent is on: the page its operations see (board-surface.ts). */
  surface = HOME;

  constructor(dir: string, o: BoardOptions = {}) {
    this.dir = dir;
    this.lockWait = o.lockWaitMs ?? LOCK_WAIT_MS;
    this.file = new BoardFile(path.join(dir, 'board.json'));
    this.log = new EventLog(path.join(dir, 'events.jsonl'));
    this.now = o.now ?? Date.now;
    this.ttl = o.ttlMs ?? CLAIM_TTL_MS;
    this.beat = Math.min(BEAT_MS, this.ttl / 120);
    this.maxSide = o.maxSide ?? MAX_CLAIM_SIDE;
    this.maxClaims = o.maxClaims ?? MAX_CLAIMS_PER_AGENT;
    this.onEvent = o.onEvent;
    fs.mkdirSync(dir, { recursive: true });
  }

  /** The board of a game server, under runtime/games/SERVER. */
  static forServer(root: string, server: string, o: BoardOptions = {}): Board {
    return new Board(path.join(root, 'runtime', 'games', server), o);
  }

  // ----- storage -----

  /** This agent's newest open request, read without the lock and without a write (asked every second of a wait; the file is replaced whole). */
  lastRequest(agent: string): Request | undefined {
    const s = this.peeking(), page = this.surface === HOME ? s : s.surfaces?.[this.surface] as Partial<State> | undefined;
    return structuredClone(page?.requests?.filter((r) => r.from === agent && r.state === 'open' && this.now() - r.at < REQUEST_TTL_MS).at(-1));
  }

  /** The state of a file for one operation. */
  private open(fields: Fields | undefined): State {
    const s = stateOf(fields ?? new Map()) as State;
    if (!fields) Object.assign(s, { seq: 0, tasks: [], claims: [], messages: [] });
    for (const k of ['agents', 'requests'] as const) if (!(k in s)) s[k] = [];
    return s;
  }

  /** This claim counts no more. */
  private lapsed(s: State, c: Claim): boolean {
    return c.owner.startsWith(HUMAN_PREFIX) || !(c.expiresAt > this.now() && this.now() - (c.usedAt ?? this.now()) <= CLAIM_IDLE_MS && !movedOn(s, c, this.now()));
  }

  private old(p: Plan): boolean { return p.closedAt !== undefined && this.now() - p.closedAt >= REPORT_KEEP_MS; }

  /**
   * Answers from the file as last written, without the lock and without a write, so nobody waits for it. f only reads: what it is given is
   * shared by all reads of this process, and the caller gets a copy. undefined: this needs the lock, because f says so (undefined), the file is not there, a
   * claim or a plan has run out and goes first, or the last sign of life of the agent that asks is old (agent). mine: f gets a state of its own, which it may change; nothing of it is written.
   */
  private glance<T>(f: (s: State) => T | undefined, agent?: string, mine = false): { out: T } | undefined {
    const fields = this.file.fields();
    if (!fields) return undefined;
    const s = this.open(mine ? own(fields) : fields);
    openPage(s, this.surface);
    if (s.claims.some((c) => c.usedAt === undefined || this.lapsed(s, c)) || s.plans?.some((p) => this.old(p)) || (agent !== undefined && !this.lax && !this.beats(s, agent))) return undefined;
    const out = f(s);
    return out === undefined ? undefined : { out: mine ? out : structuredClone(out) };
  }

  /** An operation that only reads (see glance); under the lock when it has to be. */
  private view<T>(f: (s: State) => T, agent?: string): Promise<T> {
    return this.withLock((s) => { if (agent !== undefined) this.touch(s, agent); return f(s); }, () => { const r = this.glance((s) => ({ of: f(s) }), agent); return r && { out: r.out.of }; });
  }

  /** One operation, after those this process asked for before, but a read does not wait for a write that waits for the lock. quick: tried first, without the lock. */
  private async withLock<T>(f: (s: State, emit: (e: Omit<BoardEvent, 'at'>) => void) => T, quick?: () => { out: T } | undefined, surface = this.surface): Promise<T> {
    const prev = queues.get(this.dir), first = prev ? undefined : quick?.();
    if (first) return first.out;
    let begun = false, answered = false;
    const run = (prev ?? Promise.resolve()).catch(() => {}).then(() => {
      if (answered) return undefined as T; // its caller has it already
      begun = true;
      const now = prev && quick?.();
      return now ? now.out : this.locked(f, surface);
    });
    // a read has its place in the queue from the start: what is asked for after it never comes before it
    queues.set(this.dir, run);
    const end = () => { if (queues.get(this.dir) === run) { queues.delete(this.dir); unstall(this.dir); } };
    run.then(end, end);
    if (prev && quick && await Promise.race([run.then(() => false, () => false), stallOf(this.dir).wait.then(() => true)]) && !begun) {
      this.lax = true;
      try { const now = quick(); if (now) { answered = true; return now.out; } } finally { this.lax = false; }
    }
    return run;
  }

  private async locked<T>(f: (s: State, emit: (e: Omit<BoardEvent, 'at'>) => void) => T, surface: string): Promise<T> {
    const take = () => takeLock(path.join(this.dir, 'board.lock'), { timeoutMs: this.lockWait, what: 'the board', retryMs: QUICK_RETRY_MS });
    let release: () => void;
    const slow = setTimeout(() => stallOf(this.dir).wake(), STALL_MS);
    try { release = await take(); } catch (first) { release = await once(take, first, 'The team board is busy: others were using it all the time. This was not written on it.'); } finally { clearTimeout(slow); }
    unstall(this.dir);
    const events: BoardEvent[] = [];
    let out: T;
    try {
      const before = this.file.fields(), s = this.open(before && own(before));
      const emit = (e: Omit<BoardEvent, 'at'>) => { events.push({ ...e, ...(surface === HOME ? {} : { surface }), at: this.now() } as BoardEvent); };
      const close = openPage(s, surface);
      delete (s as { evictions?: unknown }).evictions;
      for (const c of s.claims) c.usedAt ??= this.now();
      const over = s.claims.filter((c) => this.lapsed(s, c));
      for (const c of over) if (!c.owner.startsWith(HUMAN_PREFIX)) emit({ kind: 'claim_expired', claim: c.id, owner: c.owner, rect: c.rect }); // in a board file from before only agents held claims
      if (over.length) s.claims = s.claims.filter((c) => !over.includes(c));
      if (s.plans?.some((p) => this.old(p))) s.plans = s.plans.filter((p) => !this.old(p));
      out = f(s, emit);
      close();
      const after = changedTexts(s, before);
      if (after) this.file.write(after); // a file that stays the same is not parsed again by every process
      if (events.length) fs.appendFileSync(path.join(this.dir, 'events.jsonl'), events.map((e) => JSON.stringify(e)).join('\n') + '\n');
    } finally {
      release();
    }
    for (const e of events) try { this.onEvent?.(e); } catch { /* telemetry never breaks the board */ }
    writeLate(this);
    return out;
  }

  /** This board's agent is on its surface now (Board.surface): it lets go of all it held on the others, the reviews too, and of the work at home when it left. Its projects there are free too: Projects.tidy sees that it is gone. */
  async moved(agent: string): Promise<void> {
    const here = this.surface;
    const pages = await this.withLock((s, emit) => {
      const reopen = (mine: (t: Task) => boolean) => {
        for (const t of s.tasks) if (t.state === 'claimed' && !t.shared && t.agent === agent && mine(t)) {
          t.state = 'open'; t.reason = `${agent} left for ${here}`; delete t.agent; delete t.since;
          emit({ kind: 'task_reopened', task: t.id, agent, reason: t.reason });
        }
      };
      if (here === HOME) {
        delete s.away?.[agent];
        const there = new Set(Object.values(s.surfaces ?? {}).flatMap((p) => ((p as Partial<State>).carry?.jobs ?? []).map((j) => j.task)));
        reopen((t) => there.has(t.id));
      } else {
        (s.away ??= {})[agent] = here;
        reopen(() => true);
        if (s.science?.by === agent) delete s.science.by;
        if (s.researchJob?.by === agent) delete s.researchJob;
      }
      return [HOME, ...Object.keys(s.surfaces ?? {})];
    });
    for (const page of pages) if (page !== here) await this.withLock((s) => leavePage(s, agent), undefined, page);
  }

  /**
   * Whether the places of a plan are on this surface: the one it was posted for (Plan.surface), which stays when its agent travels. What a
   * human wrote may name another surface ("fly to Vulcanus and build at 10, 20"): then its places count there too. An order is its agent's
   * to do wherever that agent is (orderFor); only its places belong to a surface.
   */
  private planHere(p: Plan): boolean {
    return (p.surface ?? HOME) === this.surface || (p.by.startsWith(HUMAN_PREFIX) && namesSurface(p.text, this.surface));
  }

  /** The surface an order of a human by name is for: where that agent is now. */
  private orderedOn(s: State, p: Plan): { surface?: string } {
    const on = s.away?.[orderOf(p) ?? ''];
    return on === undefined ? {} : { surface: on };
  }

  /** The surface the places of this plan are on, when it is another than this agent's; read like orders(). */
  placesElsewhere(id: string): string | undefined {
    const p = this.peek().find((x) => x.id === id), on = p?.surface ?? HOME;
    return p && on !== this.surface ? on : undefined;
  }

  /** The agents that are not on Nauvis, and where each is. */
  async awayAgents(): Promise<Record<string, string>> { return this.view((s) => s.away ?? {}); }

  /** What finished units built on this surface. */
  private builtHere(s: State): Built[] {
    return s.tasks.flatMap((t) => (t.report && (t.report.surface ?? HOME) === this.surface ? t.report.built : []));
  }

  /** The last sign of life of this agent is less than BEAT_MS old: another one is not worth a write. */
  private beats(s: State, agent: string): boolean {
    const now = this.now(), at = s.seen?.[agentName(agent)];
    return at !== undefined && now >= at && now - at < this.beat && s.agents.includes(agent) && s.claims.every((c) => c.owner !== agent || c.expiresAt > now + this.ttl - this.beat);
  }

  /** Any board activity by an agent keeps its claims alive and records its name. */
  private touch(s: State, agent: string) {
    if (this.beats(s, agent)) return;
    if (!s.agents.includes(agent)) s.agents.push(agent);
    (s.seen ??= {})[agent] = this.now();
    for (const c of s.claims) if (c.owner === agent) c.expiresAt = this.now() + this.ttl;
  }

  /** The owner acts inside these rectangles: its claims there are in use. */
  private use(s: State, agent: string, rects: Rect[]) {
    for (const c of this.unused(s, agent, rects)) c.usedAt = this.now();
  }
  /** Its claims there whose last use is not noted within BEAT_MS. */
  private unused(s: State, agent: string, rects: Rect[]): Claim[] {
    return s.claims.filter((c) => c.owner === agent && this.now() - (c.usedAt ?? -Infinity) >= this.beat && rects.some((r) => overlaps(c.rect, r)));
  }

  /** A world-changing call of an agent, judged elsewhere: it keeps the claims it is made in. */
  async worked(agent: string, rects: Rect[]): Promise<void> {
    const at = rects.filter(finiteRect);
    await this.withLock((s) => { this.touch(s, agent); this.use(s, agent, at); return true; }, () => this.glance((s) => !this.unused(s, agent, at).length || undefined, agent));
  }

  /** The claims made for this order or task end with it. */
  private endClaimsFor(s: State, emit: (e: Omit<BoardEvent, 'at'>) => void, agent: string, id: string) {
    const over = s.claims.filter((c) => c.owner === agent && c.for?.includes(id));
    for (const c of over) emit({ kind: 'claim_released', agent, claim: c.id });
    s.claims = s.claims.filter((c) => !over.includes(c));
  }

  /** Why a teammate's claim does not stop this act: the owner is away, and it is for an order that names a place inside, or it rebuilds a loss there. */
  private yields(s: State, agent: string, c: Claim, r: Rect): 'order' | 'rebuild' | undefined {
    if (!ownerAway(s, c, this.now())) return undefined;
    if ((s.plans ?? []).some((p) => orderFor(agent)(p) && this.planHere(p) && placesOf(p).some((q) => overlaps(q, c.rect)))) return 'order';
    return (s.losses ?? []).some((l) => !l.done && contains(c.rect, l) && contains(r, l)) ? 'rebuild' : undefined;
  }

  // ----- the combat role: one agent clears nests, the others carry the base (docs/team.md) -----

  /** The holder of the combat role, as last written and without the lock. */
  combat(): CombatRole | undefined { return structuredClone(this.peeking().combat); }

  /** Gives the role to an agent (null: ends it). A new holder starts scouting with no rests; the same one again keeps what it had. */
  async setCombat(by: string | null): Promise<void> {
    await this.withLock((s, emit) => {
      if ((s.combat?.by ?? null) === by) return;
      if (by === null) delete s.combat;
      else s.combat = { by: agentName(by), phase: 'scout', since: this.now(), rests: [] };
      emit({ kind: 'combat_role', ...(by === null ? {} : { agent: by }) });
    });
  }

  /** The holder's loop writes down where it is. Ignored when 'by' does not hold the role. */
  async noteCombat(by: string, patch: { phase?: CombatPhase; target?: { x: number; y: number } | null; left?: { x: number; y: number } | null; free?: boolean; rest?: { x: number; y: number; ms: number; why: string } }): Promise<void> {
    await this.withLock((s, emit) => {
      const c = s.combat, now = this.now();
      if (c?.by !== by) return;
      this.touch(s, by);
      c.rests = c.rests.filter((r) => r.until > now);
      if (patch.phase && patch.phase !== c.phase) { c.phase = patch.phase; c.since = now; emit({ kind: 'combat_phase', agent: by, phase: c.phase }); }
      if (patch.free === false) delete c.free;
      else if (patch.free) c.free = true;
      if (patch.target === null) delete c.target;
      else if (patch.target) c.target = { x: patch.target.x, y: patch.target.y };
      if (patch.left === null) delete c.left;
      else if (patch.left) c.left = { x: patch.left.x, y: patch.left.y };
      if (patch.rest) {
        const { x, y, ms, why } = patch.rest;
        c.rests = [...c.rests.filter((r) => r.x !== x || r.y !== y), { x, y, until: now + ms, why: why.slice(0, 200) }];
      }
    });
  }

  /**
   * The agent holds the combat role and a teammate on Nauvis, or wherever it is itself, plays: the team's units are the others' then.
   * Alone on the map, or while its kit waits (free), it is false, and nothing is dropped.
   */
  combatAside(agent: string): boolean { return this.aside(this.peeking(), agent); }

  private aside(s: Partial<State>, n: string): boolean {
    const now = this.now();
    return s.combat?.by === n && !s.combat.free && (s.agents ?? []).some((m) => m !== n && m !== 'operator' && m !== 'lead' && s.seen?.[m] !== undefined && !isAbsent(s.seen[m], now) && s.away?.[m] === s.away?.[n]);
  }

  /** The agent holds the combat role and another agent lives on this page: for alarms and broken lines it comes after the others. */
  private onRole(s: State, n: string): boolean {
    const now = this.now();
    return s.combat?.by === n && Object.entries(s.where ?? {}).some(([m, w]) => m !== n && w.alive && now - w.at <= POSITION_FRESH_MS);
  }

  /** 1: the holder of the combat role, away from the place and not alone: it is the last to be called there. */
  private lastCalled(s: State, place: Pos, n: string, w: Pos): number {
    return Number(near(w, place) > ATTACK_TILES && this.onRole(s, n));
  }

  /** Its combat role has it attacking away from this place: held like an URGENT order. */
  private attacking(s: State, n: string, place: Pos): boolean {
    const w = s.where?.[n];
    return !!w && s.combat?.phase === 'attack' && near(w, place) > ATTACK_TILES && this.onRole(s, n);
  }

  // ----- attacks: who goes (positions are what each agent's own senses said of itself) -----

  /** Where the other living agents stood lately, with their open orders. */
  async mates(agent: string): Promise<(Pos & { orders: string[] })[]> {
    const now = this.now(), living = Object.entries(this.peeking().where ?? {}).filter(([n, w]) => n !== agent && w.alive && now - w.at <= POSITION_FRESH_MS);
    return Promise.all(living.map(async ([n, w]) => ({ x: w.x, y: w.y, orders: (await this.orders(n)).map((p) => `${p.id}: ${p.text}`) })));
  }

  /** Work at a place too far for the coded trip of the one that asks (trips.ts): noted, and answered with how long it has waited and who asks for it. An asker counts while it asked within WAIT_KEEP_MS and, unless it is this one, lives by a fresh position. */
  async tripWait(agent: string, to: Pos, me: Pos): Promise<Waiting> {
    const r = await this.withLock((s) => {
      const now = this.now(), list = (s.waits ?? []).filter((w) => now - w.last <= WAIT_KEEP_MS);
      let w = list.find((w) => Math.hypot(w.x - to.x, w.y - to.y) <= AGAIN_TILES);
      if (!w) list.push(w = { x: to.x, y: to.y, since: now, last: now, by: {} });
      w.last = now;
      w.by[agent] = { x: me.x, y: me.y, at: now };
      s.waits = list;
      const living = (n: string) => { const h = s.where?.[n]; return !!h && h.alive && now - h.at <= POSITION_FRESH_MS; };
      return { waited: now - w.since, askers: Object.entries(w.by).filter(([n, a]) => n === agent || (now - a.at <= WAIT_KEEP_MS && living(n))).map(([name, a]) => ({ name, x: a.x, y: a.y })) };
    });
    return { waited: r.waited, askers: await Promise.all(r.askers.map(async (a) => { const since = (await this.orders(a.name)).map((p) => p.at); return { ...a, ...(since.length ? { orderAt: Math.min(...since) } : {}) }; })) };
  }
  /** Somebody arrived there. */
  async tripServed(to: Pos): Promise<void> {
    const near = (w: Pos) => Math.hypot(w.x - to.x, w.y - to.y) <= AGAIN_TILES;
    if (this.peeking().waits?.some(near)) await this.withLock((s) => { s.waits = s.waits?.filter((w) => !near(w)); });
  }

  /** Where this agent is and whether it lives. Does not count as board activity. */
  async standing(agent: string, me: Standing): Promise<void> {
    await this.withLock((s, emit) => { this.stand(s, agent, me); this.zoning(s, emit); });
  }

  // ----- zones: on a wide base each agent looks after its own area (zones.ts) -----

  /** The agents that play now: alive, or dead for less than ABSENT_MS, and not silent for ABSENT_MS (a position note every few seconds, the losses timer every 10 s). */
  private present(s: State): string[] {
    const now = this.now();
    return Object.entries(s.where ?? {}).filter(([n, w]) => {
      const last = w.alive ? Math.max(w.at, s.seen?.[n] ?? 0) : w.aliveAt;
      return last !== undefined && !isAbsent(last, now);
    }).map(([n]) => n).sort();
  }

  /** Computes the zones when the base has become wide, the agents have been others for ZONE_SETTLE_MS, or the zones are ZONE_KEEP_MS old. anew: at once, for the agents here. */
  private zoning(s: State, emit: (e: Omit<BoardEvent, 'at'>) => void, anew = false) {
    const z = s.zones ?? {}, now = this.now();
    if (!z.on) return;
    if (!anew && z.checked !== undefined && now - z.checked < ZONE_CHECK_MS) return;
    const here = this.present(s);
    if (here.length < 2) return; // one alone answers everything; what was computed waits for the others
    s.zones = z; z.checked = now;
    const free = here.filter((n) => !z.set?.some((o) => o.agent === n)), roster = free.join(',');
    if (!anew && z.auto && z.roster === roster && now - z.at! < ZONE_KEEP_MS) { delete z.other; return; }
    if (!anew && z.roster !== roster) { // also at the start of a session: the agents come one after the other
      if (z.other?.roster !== roster) z.other = { roster, since: now };
      if (now - z.other.since < ZONE_SETTLE_MS) return;
    }
    const places = placesOfTurrets((s.turrets ?? []).filter((t) => !t.dead), s.raids);
    const was = z.auto ?? [], text = (l: Zone[]) => l.map((o) => `${o.agent} ${zoneText(o.rect)}`).sort().join('; ');
    delete z.auto; delete z.other;
    z.roster = roster; z.at = now;
    if (z.set?.length || widthOf(places) > WIDE_TILES) z.auto = divide(places, free.map((n) => ({ ...(s.where![n]!.usual ?? s.where![n]!), agent: n })));
    if (text(was) !== text(z.auto ?? [])) emit({ kind: 'zones', zones: text(z.auto ?? []) });
  }

  /** Whose zone this place is: one the owner set, else a computed one, else the nearest. undefined: no zones, as when they are off, on a small base or for one agent. */
  private zoneOf(s: State, p: Pos): string | undefined {
    if (!s.zones?.on || (!s.zones.set?.length && !s.zones.auto?.length)) return undefined;
    const here = this.present(s);
    if (here.length < 2) return undefined;
    const set = (s.zones.set ?? []).filter((z) => here.includes(z.agent)), auto = (s.zones.auto ?? []).filter((z) => here.includes(z.agent) && !set.some((o) => o.agent === z.agent));
    const inside = set.find((z) => contains(z.rect, p)) ?? auto.find((z) => contains(z.rect, p));
    if (inside) return inside.agent;
    if (!auto.length && here.some((n) => !set.some((z) => z.agent === n))) return undefined; // outside every set zone, and somebody has none: as without zones
    return [...set, ...auto].sort((a, b) => distTo(a.rect, p) - distTo(b.rect, p))[0]?.agent;
  }

  /** Has this agent a zone now? */
  private zoned(s: State, n: string): boolean {
    return !!s.zones?.on && this.present(s).length > 1 && [...(s.zones.set ?? []), ...(s.zones.auto ?? [])].some((z) => z.agent === n);
  }

  /** The owner switches zones on or off (swarm play zone on). Computed ones are made anew each time; those the owner set are kept, and count only while zones are on. */
  async switchZones(on: boolean): Promise<void> {
    await this.withLock((s, emit) => {
      if (!!s.zones?.on === on) return;
      const set = s.zones?.set;
      s.zones = { ...(on ? { on } : {}), ...(set?.length ? { set } : {}) };
      delete s.zoneTurretJobs;
      for (const a of s.attacks ?? []) delete a.overdue;
      emit({ kind: 'zones_switched', on });
      this.zoning(s, emit, true);
    });
  }

  /** Called from another zone to an overdue place. */
  private sent(a: Attack, n: string): boolean {
    return !!a.overdue && !!a.late?.includes(n);
  }

  /**
   * Its own zone needs it: something there was hit in the last LIVE_MS (not where the turrets need nobody), or it works on an order there. The order keeps it neither from a large
   * attack or a call for help, nor from a place whose own agent is held by an URGENT order, nor takes it from an attack it is called to
   * already. From an overdue place it was sent to only an attack at home that it answers calls it back.
   */
  private atHome(s: State, a: Attack, n: string): boolean {
    const now = this.now(), sent = this.sent(a, n);
    return (s.attacks ?? []).some((b) => b !== a && b.hit && !b.off && !b.alone && !b.quiet && (sent ? b.by === n && !isOver(b, now) : now - (b.hitLast ?? b.at) < LIVE_MS) && this.zoneOf(s, b) === n)
      || !sent && !forAll(a) && a.by !== n && a.helper !== n && (s.plans ?? []).some((p) => orderFor(n)(p) && (this.planHere(p) || !placesOf(p).length) && placesOf(p).every((r) => this.zoneOf(s, { x: (r.x1 + r.x2) / 2, y: (r.y1 + r.y2) / 2 }) === n)) && !this.bound(s, a);
  }

  /** The agent of the place's zone lives, and an URGENT order holds it: the others are asked. */
  private bound(s: State, a: Attack, owner = this.zoneOf(s, a)): boolean {
    return owner !== undefined && !!s.where?.[owner]?.alive && this.urgent(s, a, owner);
  }

  /** Can answer now: alive, armed, not fighting elsewhere (coming: or on its way there), not held by an urgent order (urgentToo: or held), not sent back, and it neither died there nor asked for help. */
  private fit(s: State, a: Attack, n: string, urgentToo = false, coming = false): boolean {
    const w = s.where?.[n], now = this.now();
    return !!w && w.alive && w.armed !== false && now - w.at <= POSITION_FRESH_MS && !a.gone?.includes(n) && !this.turnedAway(s, a, n) && this.ready(s, a, n) && (coming || !fightingElsewhere(w, a, now)) && (urgentToo || !this.urgent(s, a, n));
  }

  /** The nearest that can answer and is not needed elsewhere, when none such but the zone's agent is within CALL_TILES. All held by URGENT orders: the nearest of them. */
  private fromAfar(s: State, a: Attack, owner: string): string | undefined {
    const nearest = (urgentToo: boolean) => this.spareBare(s, a, Object.entries(s.where ?? {}).filter(([n]) => n !== owner && !this.outside(s, a, n) && this.fit(s, a, n, urgentToo) && !this.atHome(s, a, n) && (this.postOf(s, n) ?? a) === a && (a.all || !this.busy(s, a, n, a))))
      .sort(([n, v], [m, w]) => near(v, a) - near(w, a) || (n < m ? -1 : 1))[0];
    const free = nearest(false) ?? (this.bound(s, a, owner) ? nearest(true) : undefined);
    return free && near(free[1], a) > CALL_TILES ? free[0] : undefined;
  }

  /** An order of this agent names areas for alarms (swarm play order --alarms), and neither the attack nor anything hit in it is in one. */
  private outside(s: State, a: Attack, n: string): boolean {
    const areas = this.areasOf(s, n);
    return areas.length > 0 && !this.spots(a).some((q) => areas.some((r) => contains(r, q)));
  }

  private areasOf(s: State, n: string): Rect[] {
    return (s.plans ?? []).flatMap((p) => (p.alarms && orderFor(n)(p) && this.planHere(p) ? p.alarms : []));
  }

  /** Outside its areas, and over FAR_TILES from the place or over TRAVEL_TILES from all its areas (it is travelling): called only when nobody else is left. */
  private remote(s: State, a: Attack, n: string): boolean {
    const w = s.where![n]!;
    return this.outside(s, a, n) && (near(w, a) > FAR_TILES || this.areasOf(s, n).every((r) => distTo(r, w) > TRAVEL_TILES));
  }

  /**
   * Not to be called there, by the areas its order names. It is called all the same when something has fallen there and nobody whose areas
   * let it can come (one from outside at a time, a remote one late, one under an URGENT order last), and then stays called; and it answers for
   * itself where a character is hit beside it.
   */
  private barred(s: State, a: Attack, n: string): boolean {
    if (a.spare?.includes(n) || !this.outside(s, a, n) || (a.danger && !!s.where?.[n] && near(s.where[n]!, a) <= ATTACK_TILES)) return false;
    if (!a.lost?.length && !(a.fellAt !== undefined && this.now() - a.fellAt < HELD_PAUSE_MS)) return true;
    const others = Object.keys(s.where ?? {}).filter((m) => m !== n && this.able(s, a, m));
    return others.some((m) => this.onIt(s, a).includes(m) || (!this.outside(s, a, m) && !this.busy(s, a, m, a)))
      || (others.length > 0 && this.urgent(s, a, n)) || (this.remote(s, a, n) && others.some((m) => !this.remote(s, a, m)));
  }

  /** Can come to this place, busy or not; one called to it fights there, or is still in time. */
  private able(s: State, a: Attack, m: string): boolean {
    const on = this.onIt(s, a).includes(m);
    return (!on || this.inTime(a)) && this.fit(s, a, m, false, on && this.coming(s, a, m)) && (this.postOf(s, m) ?? a) === a && this.zoneLets(s, a, m);
  }

  private inTime(a: Attack): boolean {
    return a.hitAt === undefined || this.now() - a.hitAt < ANSWER_MS + (a.walk ?? 0);
  }

  /** On its way to this place, for one called to it. The fight tool reports a fight from its first step: a "fight" far from the place is the walk there, unless another attack is beside it or its time is up. */
  private coming(s: State, a: Attack, n: string): boolean {
    const w = s.where![n]!, now = this.now();
    return this.inTime(a) && !(s.attacks ?? []).some((b) => b !== a && b.hit && !isOver(b, now) && near(b, w) <= ATTACK_TILES);
  }

  /** Writes down who was called there although its order keeps it out: it stays called. */
  private noteSpare(s: State, a: Attack) {
    for (const n of this.onIt(s, a)) if (!a.spare?.includes(n) && this.outside(s, a, n)) (a.spare ??= []).push(n);
  }

  /** May this agent be called there, by its orders' alarm areas and by the zones? */
  private mayGo(s: State, a: Attack, n: string): boolean {
    return !this.barred(s, a, n) && this.zoneLets(s, a, n);
  }

  /**
   * May this agent be called there, by the zones? The zone's agent always; another only when the zone's agent cannot answer or the attack calls everybody, and
   * then within CALL_TILES and with its own zone quiet. For an attack that calls everybody, or one whose own agent an URGENT order holds, the
   * nearest free one comes from any distance when nobody is nearer. One called stays called with its own zone quiet, also when the zone's agent
   * can answer again; one sent to an overdue place unless an URGENT order or an attack it answers holds it.
   */
  private zoneLets(s: State, a: Attack, n: string): boolean {
    const owner = this.zoneOf(s, a);
    if (owner === undefined || owner === n) return true;
    if (this.sent(a, n)) return !this.urgent(s, a, n) && !this.atHome(s, a, n) && (this.postOf(s, n) ?? a) === a;
    if (this.atHome(s, a, n)) return false;
    if (a.by === n || a.helper === n) return true;
    if (!forAll(a) && this.fit(s, a, owner) && !this.outside(s, a, owner) && this.spareBare(s, a, [[owner, s.where![owner]!]]).length) return false;
    return near(s.where![n]!, a) <= CALL_TILES || ((forAll(a) || this.bound(s, a, owner)) && this.fromAfar(s, a, owner) === n);
  }

  /** The owner gives an agent an area (rect undefined: takes it back). It holds until removed; the other agents share the rest. */
  async setZone(agent: string, rect?: Rect): Promise<void> {
    await this.withLock((s, emit) => {
      agentName(agent);
      const z = (s.zones ??= {}), set = (z.set ?? []).filter((o) => o.agent !== agent);
      z.set = rect ? [...set, { agent, rect }] : set;
      emit({ kind: 'zone_set', agent, zone: rect ? zoneText(rect) : 'removed' });
      this.zoning(s, emit, true); // with nobody here to compute for, the old ones stay until there is
    });
  }

  private zonesRead(): State['zones'] {
    return this.peeking().zones;
  }
  /** The zones as last written, without the lock: one per agent, the set one before the computed one; none while they are off. */
  zones(): (Zone & { set: boolean })[] { return zonesOf(this.zonesRead()); }
  /** Has the owner switched zones on? Off is the default. */
  zonesOn(): boolean { return !!this.zonesRead()?.on; }

  /** With zones: this agent counts as being at the attacked place from now. It does while it fights there; without fighting once, when it comes to defend it (it is assigned to this place or to none). */
  private comes(s: State, a: Attack, n: string, fighting: boolean): boolean {
    const come = !!a.came?.includes(n);
    if (!fighting && (come || this.assignedElsewhere(s, a, n))) return false;
    if (!come) (a.came ??= []).push(n);
    return true;
  }

  /**
   * With zones: it died, was called to another attack, or walked off. When it comes back it counts anew. One called from another zone hears the
   * call again (a new id) once it can come and the damage goes on: an agent is told each call once, and would stay with its order while the board waits for it.
   */
  private leaves(s: State, a: Attack, n: string, me: Standing) {
    const zone = this.onIt(s, a).includes(n) ? this.zoneOf(s, a) : undefined, sent = zone !== undefined && zone !== n;
    const came = !!a.came?.includes(n), left = !!a.left?.includes(n);
    if ((!sent && !came) || isOver(a, this.now())) return;
    const here = me.alive && near(a, me) <= ATTACK_TILES, off = !me.alive || (!here && this.assignedElsewhere(s, a, n));
    if (off) {
      a.came = a.came?.filter((m) => m !== n);
      if (sent && !left) (a.left ??= []).push(n);
    } else if (here) a.left = a.left?.filter((m) => m !== n);
    else if (sent && (came || left) && (a.freshAt ?? 0) - (s.where![n]!.fightingAt ?? 0) >= ANSWERED_MS) { // hit after its last fight: not the end of the attack
      a.came = a.came?.filter((m) => m !== n);
      a.left = a.left?.filter((m) => m !== n);
      a.again = (a.again ?? 0) + 1;
    }
  }

  /** The attack it is to defend now is another one. */
  private assignedElsewhere(s: State, a: Attack, n: string): boolean {
    const post = this.postOf(s, n), now = this.now();
    if (post || this.onIt(s, a).includes(n)) return !!post && post !== a;
    return (s.attacks ?? []).some((b) => b !== a && b.hit && !isOver(b, now) && this.onIt(s, b).includes(n));
  }

  private stand(s: State, agent: string, me: Standing) {
    agentName(agent);
    const was = s.where?.[agent], fightingAt = me.fighting ? this.now() : was?.fightingAt, fought = me.fighting ? { x: me.x, y: me.y } : was?.fought;
    const old = was?.usual ?? me, usual = me.alive ? { x: old.x + (me.x - old.x) * USUAL_SHARE, y: old.y + (me.y - old.y) * USUAL_SHARE } : old;
    const backAt = me.alive && was && !was.alive ? this.now() : was?.backAt;
    if (was?.alive && !me.alive && (was.wears !== undefined || was.gun !== undefined) && (s.attacks ?? []).some((a) => this.onIt(s, a).includes(agent) || near(a, was) <= DOWN_TILES)) {
      // A second death soon after, with less on, keeps the better armour and gun: getting the old kit back is no gain.
      const old = s.downs?.[agent], kept = old && this.now() - old.at < DOWN_MS ? old : undefined;
      (s.downs ??= {})[agent] = { at: this.now(), wears: better(kept?.wears, was.wears, (x) => ARMOURS.indexOf(x ?? '')), gun: better(kept?.gun, was.gun, crowdLimit) };
    }
    const fightFrom = me.fighting && (was?.fightingAt === undefined || this.now() - was.fightingAt >= ANSWERED_MS) ? this.now() : was?.fightFrom;
    (s.where ??= {})[agent] = { ...(fightingAt === undefined ? {} : { fightingAt }), ...(fought ? { fought } : {}), ...(fightFrom === undefined ? {} : { fightFrom }), x: me.x, y: me.y, usual: { x: usual.x, y: usual.y }, alive: me.alive, ...(me.armed === undefined ? {} : { armed: me.armed }), ...(me.armour === undefined ? {} : { armour: me.armour }), ...(me.wears === undefined ? {} : { wears: me.wears }), ...(me.enemies ? { enemies: me.enemies } : {}), ...(me.worth ? { worth: me.worth } : {}), ...(me.foesAt?.length ? { foesAt: me.foesAt } : {}), ...(me.health === undefined ? {} : { health: me.health }), ...(me.magazines === undefined ? {} : { magazines: me.magazines }), ...(me.gun === undefined ? {} : { gun: me.gun }), ...(backAt === undefined ? {} : { backAt }), ...(me.busy ? { busy: true, busyAt: this.now() } : was?.busyAt === undefined ? {} : { busyAt: was.busyAt }), at: this.now(), ...(me.alive ? { aliveAt: this.now() } : was?.aliveAt === undefined ? {} : { aliveAt: was.aliveAt }) };
    // there: the body, or what a body farther off sees standing there
    for (const a of s.attacks ?? []) if ((me.enemies || me.foes) && (near(a, me) <= ATTACK_TILES || me.foesAt?.some((p) => near(a, p) <= ATTACK_TILES))) {
      a.seenAt = Math.max(a.seenAt ?? 0, this.now()); this.stillOn(s, a);
      if (me.foes && me.enemies === 0) a.outranged = true;
    }
    for (const a of s.attacks ?? []) {
      const weak = me.weak?.filter((t) => near(t, a) <= ATTACK_TILES) ?? [];
      if (weak.length) { a.weak = true; a.frail = [...(a.frail ?? []).filter((f) => !weak.some((t) => near(t, f) < 1)), ...weak.map(({ x, y }) => ({ x, y }))].slice(-50); }
    }
    for (const a of s.attacks ?? []) {
      if (!me.alive) { // it respawns elsewhere and has to be told again
        a.there = a.there?.filter((n) => n !== agent);
      } else if (near(a, me) <= ATTACK_TILES) {
        if (this.comes(s, a, agent, !!me.fighting)) a.thereAt = this.now();
        if (!a.there?.includes(agent)) (a.there ??= []).push(agent);
      }
      this.leaves(s, a, agent, me);
    }
    for (const a of s.attacks ?? []) if (a.by === agent || a.helper === agent || a.late?.includes(agent)) {
      if (!me.alive) {
        if (!a.died?.includes(agent)) (a.died ??= []).push(agent);
        if (was?.alive !== false) a.diedAt = this.now();
        if (a.helper === agent) delete a.helper; // judge picks another
        if (a.by === agent && !a.gone?.includes(agent)) (a.gone ??= []).push(agent);
        if (a.by === agent && (!dealt(a) || near(a, me) <= ATTACK_TILES)) { a.all ??= 'died'; delete a.answeredAt; }
        delete a.arrivedAt;
        continue;
      }
      if (a.died?.includes(agent) && this.fitToGo(s, a, agent)) a.died = a.died.filter((n) => n !== agent);
      if (near(a, me) <= ATTACK_TILES) a.arrivedAt ??= this.now();
      const clear = me.foes === false && near(a, me) <= QUIET_TILES, quiet = clear && !this.beingHit(a);
      if (clear && !quiet) a.clearAt = this.now();
      else if (me.foes && near(a, me) <= ATTACK_TILES) delete a.clearAt;
      if (!quiet && !(me.armed && me.fighting && me.foes && near(a, me) <= ATTACK_TILES)) continue;
      a.answeredAt = this.now();
      delete a.hitAt; // the 20 s start again with the next hit after the answer has lapsed
      if (quiet) a.quiet = true;
    }
  }

  /** Damage arrived there in the last STILL_HIT_MS: no enemy on one screen does not make the place quiet. */
  private beingHit(a: Attack): boolean {
    return a.freshAt !== undefined && this.now() - a.freshAt < STILL_HIT_MS;
  }

  /**
   * An attack alert seen by this agent: who answers it. The first to ask picks the nearest living, armed agent with a fresh position (a tie goes by
   * name; one busy elsewhere is picked last) and writes it down for the place; later askers get the same answer. A second one is called
   * when the first died, asked for help on the board, over LARGE_FOES enemies were seen, or the harm goes on for SECOND_MS
   * after it got there, or it was not there within ANSWER_MS (plus the walk) of the first damage. The first stays called.
   */
  async answerAttack(agent: string, place: AttackPlace, kind: AlertKind, me: Standing): Promise<AttackVerdict> {
    return this.withLock((s, emit) => {
      const now = this.now();
      this.stand(s, agent, me);
      this.zoning(s, emit);
      const [a] = this.takeAlerts(s, [{ ...place, type: kind }], me, agent);
      if (!a) return this.downed(s, agent, unanswered(agent, this.others(s, agent) || this.beaten(s, agent)));
      this.judge(s, a, emit);
      return this.downed(s, agent, this.verdict(s, a, agent, this.others(s, agent)));
    });
  }

  /**
   * One look of an agent: every alert on its screen and the calls that stand for it, in one go (see answerAttack and attackCalls). Each
   * attack is judged once, from all its alerts. verdicts are in the order of alerts.
   */
  async attackLook(agent: string, alerts: (AttackPlace & { type: AlertKind })[], me: Standing, listed: Pos[] = []): Promise<{ verdicts: AttackVerdict[]; calls: StoredCall[] }> {
    return this.withLock((s, emit) => {
      this.stand(s, agent, me);
      this.zoning(s, emit);
      const bait = this.takeBait(s, alerts, emit);
      const rest = alerts.filter((_, i) => !bait[i]), taken = this.takeAlerts(s, rest, me, agent);
      let k = 0;
      const found = alerts.map((_, i) => (bait[i] ? undefined : taken[k++]));
      if (found.some((a) => a)) this.stand(s, agent, me); // an attack new in this look: what the agent says of itself holds for it too
      const judged = new Set<Attack>(), others = this.others(s, agent);
      for (const a of found) if (a && !judged.has(a)) { judged.add(a); this.judge(s, a, emit); }
      const calls = this.calls(s, agent, listed, judged, emit, true);
      const told = new Map<Attack, AttackVerdict>();
      const verdicts = found.map((a, i): AttackVerdict => {
        if (bait[i]) return this.baitVerdict(s, bait[i]!, agent);
        if (!a) return this.downed(s, agent, unanswered(agent, others || this.beaten(s, agent)));
        if (!told.has(a)) told.set(a, this.downed(s, agent, this.verdict(s, a, agent, others)));
        return told.get(a)!;
      });
      return { verdicts, calls };
    });
  }

  /**
   * Biters do not leave off a thing they bite before it falls. So with nothing fallen and no hit for STILL_HIT_MS, no turret firing and no enemy
   * seen there, they are dead: whoever is on the way is not needed. After the alerts of a look only, which would show a new hit.
   */
  private silent(s: State, a: Attack): boolean {
    return !a.quiet && this.onIt(s, a).length > 0 && !a.lost?.length && !a.all && !a.danger
      && this.now() - Math.max(a.freshAt ?? a.at, a.hitLast ?? 0, a.stillAt ?? 0, a.seenAt ?? 0) >= STILL_HIT_MS;
  }

  private others(s: State, agent: string): boolean {
    return Object.entries(s.where ?? {}).some(([n, w]) => n !== agent && w.alive && this.now() - w.at <= POSITION_FRESH_MS);
  }

  // ----- sent back: an agent that could not stand there is not called again until something changed -----

  /** The fight sent this agent back from the place it was asked to defend. */
  async sentBack(agent: string, place: Pos): Promise<void> {
    await this.withLock((s, emit) => {
      const mine = (a: Attack) => this.onIt(s, a).includes(agent);
      let found = (s.attacks ?? []).filter((a) => near(a, place) <= ATTACK_TILES);
      if (!found.length) found = (s.attacks ?? []).filter((a) => mine(a) && near(a, place) <= REFUGE_TILES); // told to fight at the turrets
      for (const a of found) {
        const was = this.backOf(s, a, agent);
        const turrets = [...new Set([...(was?.turrets ?? []), ...this.loadedSpots(s, a)])];
        const others = [...new Set([...(was?.with ?? []), ...this.onIt(s, a).filter((n) => n !== agent)])];
        const entry = { x: a.x, y: a.y, agent, off: true, turrets, with: others, last: this.now(), at: this.now() };
        if (was) Object.assign(was, entry);
        else (s.sentBack ??= []).push(entry);
      }
      // nobody sees that crowd now, and it is there: not over before the next one can have come near
      for (const a of found) { a.seenAt = Math.max(a.seenAt ?? 0, this.now() + ANSWER_MS); this.judge(s, a, emit); }
    });
  }

  /** Somebody called is still on its way to a place that has fallen silent (see UNSEEN_MS). */
  private goesOn(s: State, a: Attack): boolean {
    const now = this.now();
    return now - Math.max(a.hitLast ?? a.at, a.seenAt ?? 0) < UNSEEN_MS && this.onIt(s, a).some((n) => {
      const w = s.where?.[n];
      return !!w?.alive && now - w.at <= POSITION_FRESH_MS && !a.gone?.includes(n) && !a.died?.includes(n) && !a.there?.includes(n);
    });
  }

  /** It has a gun, and neither fights elsewhere nor answers another attack that goes on: it can be told of a round here. */
  private freeFor(s: State, a: Attack, n: string): boolean {
    const w = s.where?.[n], now = this.now();
    return !!w && w.armed !== false && !fightingElsewhere(w, a, now)
      && !(s.attacks ?? []).some((b) => b !== a && b.hit && !isOver(b, now) && this.onIt(s, b).includes(n) && !b.died?.includes(n) && !this.turnedAway(s, b, n));
  }

  /**
   * May be given the round that follows an attack: within CALL_TILES of the place, or farther when called to a place nobody mends (see
   * tended), not in a laser_strike (or another tool that is not cut) and with no open NOW order. What fell stays in the list of losses either
   * way, for the rebuild job.
   */
  private roundable(s: State, a: Attack, n: string): boolean {
    const w = s.where?.[n];
    return !!w && (near(w, a) <= CALL_TILES || (this.onIt(s, a).includes(n) && !this.tended(s, a))) && !(w.busyAt !== undefined && this.now() - w.busyAt < BUSY_KEPT_MS) && !(s.plans ?? []).some(orderFor(n));
  }

  /** The attack is over, something fell, and nobody who was called is there or on the way (one that died is not): the nearest that is free does the round there, also with few magazines. One sent back goes before others. */
  private roundOf(s: State, a: Attack): string | undefined {
    const now = this.now(), lives = (n: string) => { const w = s.where?.[n]; return !!w?.alive && now - w.at <= POSITION_FRESH_MS; };
    if (!a.lost?.length || a.off || a.guards || this.onIt(s, a).some((n) => lives(n) && !a.gone?.includes(n) && !a.died?.includes(n) && (a.there?.includes(n) || this.freeFor(s, a, n)))) return undefined;
    return Object.entries(s.where ?? {}).filter(([n, w]) => lives(n) && !this.beaten(s, n) && this.freeFor(s, a, n) && this.roundable(s, a, n) && (w.health ?? 1) >= FIT_HEALTH && !this.urgent(s, a, n) && this.mayGo(s, a, n) && this.inReach(s, a, w))
      .sort(([n, v], [m, w]) => Number(!this.backOf(s, a, n)) - Number(!this.backOf(s, a, m)) || near(v, a) - near(w, a) || (n < m ? -1 : 1))[0]?.[0];
  }

  /**
   * This agent looked at the attacked place on the map. No enemy there: the place is seen quiet, as by one who stands there. Turrets that
   * can beat what is there, with nothing fallen: whoever was called is let go. 'quiet' and 'held' mean: no need to go.
   */
  async placeSeen(agent: string, place: Pos, seen: PlaceSeen): Promise<'quiet' | 'held' | undefined> {
    return this.withLock((s, emit) => {
      this.touch(s, agent);
      const now = this.now(), found = (s.attacks ?? []).filter((a) => near(a, place) <= ATTACK_TILES && a.hit);
      if (seen.lasers?.length) this.noteLasers(s, seen.lasers.map((l) => ({ ...l, tick: seen.tick ?? 0 })));
      // a noted one inside the ground shown that the map does not list is gone; fog or a full list proves nothing
      if (seen.sight && seen.listed && seen.full === false) this.noteLasers(s, (s.lasers ?? []).filter((l) => !l.dead && Math.max(Math.abs(l.x - place.x), Math.abs(l.y - place.y)) <= SIGHT_TILES - 1 && !seen.listed!.some((t) => near(t, l) < 0.5)).map(({ x, y }) => ({ x, y, tick: seen.tick ?? 0, power: false, dead: true })));
      for (const a of found) {
        a.shown = seen.loaded; a.shownAt = now;
        if (seen.weak.length) a.weak = true;
        a.frail = seen.weak.map(({ x, y }) => ({ x, y }));
        if (seen.enemies) {
          a.seenAt = now; delete a.clearAt; this.stillOn(s, a);
          a.foes = Math.max(a.foes ?? 0, seen.enemies); a.worth = Math.max(a.worth ?? 0, seen.worth);
          if (!a.lost?.length && !a.all && !a.danger && a.by) { // called for want of a look: judged again by what stands there
            const by = a.by, c = this.cover(s, a);
            if (c.all && !this.strain(a, c)) { a.by = ''; delete a.strained; delete a.helper; delete a.late; emit({ kind: 'attack_let_go', agent: by, x: a.x, y: a.y }); }
          }
        } else if (this.beingHit(a)) a.clearAt = now;
        else { a.quiet = true; a.answeredAt = now; delete a.hitAt; }
        this.judge(s, a, emit);
      }
      if (!seen.enemies) return found.some((a) => a.clearAt === now) ? undefined : 'quiet'; // hit a moment ago: what does it may stand off the map shown
      return found.length && found.every((a) => a.alone || a.guards) ? 'held' : undefined;
    });
  }

  /**
   * Could a look on the map (placeSeen) now spare this agent the walk there? Not while damage arrives: the place is not quiet, and the look
   * would only cost time (5 to 10 s later there, in the replay of docs/team.md).
   */
  async lookMaySpare(agent: string, place: Pos): Promise<boolean> {
    return this.view((s) => {
      const found = (s.attacks ?? []).filter((a) => near(a, place) <= ATTACK_TILES && a.hit);
      const hot = (a: Attack) => this.now() - Math.max(a.freshAt ?? 0, a.stillAt ?? 0) < STILL_HIT_MS; // also an alert still listed with its first tick
      return !found.some(hot);
    }, agent);
  }

  /** This agent looks at a place its turrets hold: true for the first one only. */
  async lookingAt(agent: string, place: Pos): Promise<boolean> {
    const there = (s: State) => (s.attacks ?? []).find((b) => near(b, place) <= ATTACK_TILES);
    return this.withLock((s) => {
      this.touch(s, agent);
      const a = there(s);
      if (!a || a.looked) return false;
      return a.looked = true;
    }, () => this.glance((s) => ((there(s)?.looked ?? !there(s)) ? false : undefined), agent));
  }

  private backOf(s: State, a: Pos, n: string): SentBack | undefined {
    return s.sentBack?.find((e) => e.agent === n && near(e, a) <= ATTACK_TILES);
  }

  private turnedAway(s: State, a: Pos, n: string): boolean {
    return !!this.backOf(s, a, n)?.off;
  }

  private loadedSpots(s: State, a: Pos): string[] {
    return (s.turrets ?? []).filter((t) => t.ammo > 0 && near(t, a) <= ATTACK_TILES).map((t) => `${Math.round(t.x)},${Math.round(t.y)}`);
  }

  private onIt(s: State, a: Attack): string[] {
    return [a.by, a.helper, ...(a.late ?? [])].filter((n): n is string => !!n);
  }

  /** Damage or an enemy there now: the attack is not over. After HELD_PAUSE_MS without either it was, and everybody may be called again: a longer gap than between looks or alerts. */
  private stillOn(s: State, place: Pos) {
    const now = this.now();
    s.sentBack = s.sentBack?.filter((e) => now - e.last <= HELD_PAUSE_MS);
    for (const e of s.sentBack ?? []) if (near(e, place) <= ATTACK_TILES) e.last = now;
  }

  /** More loaded turrets, or another armed agent on the way: a sent-back agent may be called again. */
  private readmit(s: State, a: Attack) {
    if (a.quiet) s.sentBack = s.sentBack?.filter((e) => near(e, a) > ATTACK_TILES);
    for (const e of s.sentBack ?? []) {
      if (!e.off || near(e, a) > ATTACK_TILES) continue;
      const armed = (n: string) => s.where?.[n]?.alive && s.where[n]!.armed !== false;
      if (this.loadedSpots(s, a).some((t) => !e.turrets.includes(t)) || this.onIt(s, a).some((n) => n !== e.agent && !e.with.includes(n) && armed(n) && !this.backOf(s, a, n))) { // a sent-back one is no help, also after it was let in again
        e.off = false;
        a.again = (a.again ?? 0) + 1;
      }
    }
  }

  /** Every armed agent was sent back and machines there are still destroyed: the nearest is called again. */
  private recall(s: State, a: Attack) {
    const armed = this.alive(s, a), now = this.now();
    if (!armed.length || !armed.every(([n]) => this.turnedAway(s, a, n))) return;
    const back = armed.map(([n]) => this.backOf(s, a, n)!);
    const since = Math.max(...back.map((e) => Math.max(e.at ?? 0, e.recalled ?? 0)));
    if (now - since < RECALL_MS || !(a.lost ?? []).some((l) => l.at > since && isMachine(l.b.split('@')[0]!))) return;
    Object.assign(back[0]!, { off: false, recalled: now });
    a.again = (a.again ?? 0) + 1;
  }

  // ----- bait: the laser block of a strike (bait-call.ts) -----

  /** For each alert the strike whose bait it is a part of: such a one opens no attack. Every block is looked at: they may overlap. */
  private takeBait(s: State, alerts: (AttackPlace & { type: AlertKind })[], emit: (e: Omit<BoardEvent, 'at'>) => void): (StrikeNote | undefined)[] {
    const now = this.now(), strikes = s.strikes ?? [];
    for (const n of strikes) if (n.bait && n.lostAt !== undefined) revive(n, alerts, s.lasers ?? []);
    const blocks = strikes.filter((n) => living(n, now));
    for (const n of blocks) {
      if (!countBait(n, alerts, s.lasers ?? [])) continue;
      n.lostAt = now; n.lostTick = Math.max(0, ...alerts.filter((a) => a.type === 'entity_destroyed' && covers(n, a)).map((a) => a.tick ?? 0));
      emit({ kind: 'bait_lost', agent: n.by, x: n.box.left_top.x, y: n.box.left_top.y });
    }
    for (const p of alerts) if (p.type === 'entity_destroyed' && p.name === 'laser-turret' && blocks.some((n) => covers(n, p))) this.fellHere(s, p, now);
    this.dropBait(s);
    // what fell with a lost block is told by its loss, to every agent that still has the alert; what happens there later is an attack as any
    return alerts.map((p) => strikes.find((n) => n.lostAt !== undefined && (p.tick ?? 0) <= n.lostTick! + MEND_TICKS && covers(n, p)) ?? blocks.find((n) => living(n, now) && covers(n, p)));
  }

  /** Attacks of nothing but parts of living bait, written down before it was noted, are dropped. */
  private dropBait(s: State) {
    const now = this.now(), blocks = (s.strikes ?? []).filter((n) => living(n, now));
    if (!blocks.length || !s.attacks) return;
    const part = (h: string) => { const [name = '', at = ''] = h.split('@'), [x = 0, y = 0] = at.split(',').map(Number); return blocks.some((n) => covers(n, { name, x, y, type: 'entity_under_attack' })); };
    s.attacks = s.attacks.filter((a) => a.danger || !a.hurt?.length || !a.hurt.every(part));
  }

  /** While the bait lives nobody is called. Once it is lost one is, and stays the only one: the striker, else the nearest armed within BAIT_CALL_TILES. */
  private baitVerdict(s: State, n: StrikeNote, agent: string): AttackVerdict {
    const gone = n.lostAt !== undefined, bait = { of: n.by, lost: gone };
    if (gone && !n.lostBy) {
      const lives = (m: string) => { const w = s.where?.[m]; return !!w?.alive && this.now() - w.at <= POSITION_FRESH_MS; };
      const mid = { x: (n.box.left_top.x + n.box.right_bottom.x) / 2, y: (n.box.left_top.y + n.box.right_bottom.y) / 2 };
      const by = lives(n.by) ? n.by : Object.keys(s.where ?? {}).filter((m) => lives(m) && s.where![m]!.armed !== false && near(s.where![m]!, mid) < BAIT_CALL_TILES)
        .sort((a, b) => near(s.where![a]!, mid) - near(s.where![b]!, mid) || (a < b ? -1 : 1))[0];
      if (by) n.lostBy = by;
    }
    const by = gone ? n.lostBy ?? '' : '';
    return { by, call: by === agent, others: true, id: `bait ${n.id}${gone ? ` lost ${n.lostTick}` : ''}`, bait, ...(by ? {} : { nobody: 'bait' as const }) };
  }

  /** Writes alerts down on their attacks, without judging. The attack of each alert; undefined: a new one, and nobody can answer. */
  private takeAlerts(s: State, alerts: (AttackPlace & { type: AlertKind })[], me: Standing, agent: string): (Attack | undefined)[] {
    const now = this.now();
    s.attacks = (s.attacks ?? []).filter((a) => current(a, now));
    const armed = Object.values(s.where!).some((w) => w.alive && now - w.at <= POSITION_FRESH_MS && w.armed !== false);
    const found: (Attack | undefined)[] = [], written = new Map<string, Attack>(), notes = new Map<NonNullable<AttackPlace['stands']>[number], string>();
    const seen = new Map<Attack, { stands: Set<string>; places: Map<string, Pos>; took: Set<object> }>(), dead: Pos[] = [], reported = new Set<string>();
    for (const place of alerts) {
      const x = Math.round(place.x), y = Math.round(place.y), key = `${place.type} ${place.name} ${x},${y} ${place.tick}`;
      const twice = written.get(key);
      if (twice) { found.push(twice); continue; }
      if (place.type === 'entity_destroyed' && place.name === 'gun-turret') this.fell(s, place, place.tick ?? 0); // also when nobody can answer
      if (place.type === 'entity_destroyed' && /turret$/.test(place.name ?? '')) this.fellHere(s, place, now);
      let a = s.attacks.find((b) => near(b, place) <= ATTACK_TILES);
      if (!a) {
        if (!armed) { found.push(undefined); continue; }
        a = { x: place.x, y: place.y, by: '', at: now }; // judge picks, from what the attack is by then
        s.attacks.push(a);
      }
      found.push(a); written.set(key, a);
      let at = seen.get(a);
      if (!at) seen.set(a, at = { stands: new Set(), places: new Map(), took: new Set() });
      at.places.set(`${x},${y}`, place);
      for (const p of place.stands ?? []) {
        if (at.took.has(p) || !p.name || Math.min(near(p, a), near(p, place)) > LONE_TILES + TURRET_REACH_TILES) continue;
        let note = notes.get(p);
        if (note === undefined) {
          const idle = /furnace/.test(p.name) && !(p.worked !== undefined && (place.tick ?? 0) - p.worked <= FURNACE_WORKED_TICKS);
          notes.set(p, note = `${idle ? 'idle ' : ''}${p.name}@${Math.round(p.x)},${Math.round(p.y)}`);
        }
        at.took.add(p); at.stands.add(note); reported.add(note);
      }
      if (place.type === 'entity_destroyed') dead.push(place);
      const d = place.type === 'turret_fire' ? undefined : this.damaged(s, a, now);
      if (d) { a.heldFrom = d.from; a.heldBefore = d.held; }
      const note = place.type === 'entity_destroyed' && place.name === 'gun-turret' ? this.turretGone(s, place, now) : undefined;
      this.stillOn(s, a);
      this.hit(a, place, now, note);
    }
    const refusing = (s.turrets ?? []).filter((t) => t.refused);
    for (const t of refusing) if (alerts.some((p) => near(p, t) <= TURRET_REACH_TILES)) delete t.refused; // it may have fired
    s.works = keepWorks(s.works ?? {}, [...reported], now);
    for (const p of dead) dropWork(s.works, p);
    const works = Object.keys(s.works);
    for (const [a, { stands, places }] of seen) {
      // what any agent saw standing round here judges the place along with this agent's memory
      const spots = [a, ...places.values()];
      for (const t of works) { const w = spotOf(t); if (spots.some((p) => near(w, p) <= LONE_TILES + TURRET_REACH_TILES)) stands.add(t); }
      if (!stands.size) continue;
      const all = new Set([...(a.stands ?? []), ...stands]), first: string[] = [], rest: string[] = [];
      for (const t of all) (productive(t.slice(0, t.indexOf('@'))) ? first : rest).push(t);
      a.stands = [...first, ...rest].slice(0, MAX_STANDS);
    }
    return found;
  }

  private raidAt(s: State, place: Pos): RaidPlace | undefined {
    return s.raids?.find((r) => near(r, place) <= ATTACK_TILES);
  }

  /** Since when damage has come to this place with no pause of HELD_PAUSE_MS; outlives the attack's record. */
  private damaged(s: State, place: Pos, now: number): Damage {
    s.damage = (s.damage ?? []).filter((d) => now - d.last < HELD_PAUSE_MS);
    let d = s.damage.find((o) => near(o, place) <= ATTACK_TILES);
    if (!d) {
      s.damage.push(d = { x: place.x, y: place.y, from: now, last: now });
      let raid = this.raidAt(s, place);
      if (!raid) s.raids = [...(s.raids ?? []), raid = { x: Math.round(place.x), y: Math.round(place.y), n: 0 }].slice(-MAX_RAIDS);
      raid.n++;
      raid.times = [...(raid.times ?? []), now].slice(-MAX_RAID_TIMES);
    }
    d.last = now;
    return d;
  }

  /** Counted once for each time it fell, by the tick of the alert. */
  private fellHere(s: State, p: AttackPlace, now: number) {
    const tick = p.tick ?? 0, at = now - (p.ageMs ?? 0);
    s.felled = (s.felled ?? []).filter((f) => now - f.at <= GUARD_FALL_MS);
    if (now - at <= GUARD_FALL_MS && !s.felled.some((f) => f.tick === tick && near(f, p) < 1)) s.felled.push({ x: p.x, y: p.y, tick, at });
    for (const l of s.lasers ?? []) if (near(l, p) < 1 && l.tick <= tick) Object.assign(l, { dead: true, tick, at: now });
  }

  /** No turret stands there since this tick: noted or not, an older look that an agent still holds in its memory file does not bring it back. */
  private fell(s: State, p: Pos, tick: number) {
    s.fallen = [...(s.fallen ?? []).filter((f) => near(f, p) >= 0.5 || f.tick > tick), { x: p.x, y: p.y, tick }].slice(-MAX_TURRET_NOTES);
  }

  /** The note of a destroyed turret no longer counts. A look after the destruction (a rebuilt one) is left. Returns what was noted of it; undefined: nothing. */
  private turretGone(s: State, at: AttackPlace, now: number): 'loaded' | 'bare' | undefined {
    const tick = at.tick ?? 0;
    let noted: 'loaded' | 'bare' | undefined;
    for (const [i, t] of (s.turrets ?? []).entries()) {
      if (near(t, at) >= 1) continue;      if (!t.dead && t.tick > tick) continue;
      const had = !!t.loaded || t.ammo > 0;
      noted = had || noted === 'loaded' ? 'loaded' : 'bare';
      if (t.tick <= tick) s.turrets![i] = { x: t.x, y: t.y, ammo: 0, tick, at: now, dead: true, ...(had ? { loaded: had } : {}) };
    }
    return noted;
  }

  /** What one alert says of its attack. */
  private hit(a: Attack, place: AttackPlace & { type: AlertKind }, now: number, note?: 'loaded' | 'bare') {
    const kind = place.type, at = now - (place.ageMs ?? 0);
    if (place.name === 'character') { a.danger = true; a.prey = { x: place.x, y: place.y }; }
    if (kind === 'turret_fire') { a.seenAt = Math.max(a.seenAt ?? 0, at); return; } // turrets at work call nobody else
    const fresh = !!a.hit && (place.tick ?? 0) > a.hit.tick;
    if (fresh && (isOver(a, now) || (a.answeredAt !== undefined && now - a.answeredAt >= ANSWERED_MS))) { // damage after a lull or a new wave, or the one answering has left: picked anew, the 20 s from this hit
      a.since = a.hit!.tick;
      const sent = a.overdue && !isOver(a, now) ? a.late : undefined; // the same attack goes on: who was sent there stays called
      for (const k of ['answeredAt', 'hitAt', 'quiet', 'hurt', 'foes', 'large', 'all', 'help', 'helper', 'two', 'lost', 'late', 'there', 'thereAt', 'came', 'left', 'overdue', 'seenAt', 'walk', 'later', 'unpicked', 'hurtAt', 'stillAt', 'off', 'outpost', 'danger', 'kept', 'core', 'gone', 'holding', 'wasHeld', 'alone', 'strained', 'outranged', 'worth', 'weak', 'frail', 'prey', 'shown', 'shownAt', 'guards', 'arrivedAt', 'freshAt', 'clearAt', 'spare', 'round'] as const) delete a[k];
      if (a.heldFrom === now) { delete a.called; delete a.looked; } // after a pause: another attack
      if (place.name === 'character') { a.danger = true; a.prey = { x: place.x, y: place.y }; }
      a.by = ''; a.at = now;
      if (sent) { a.overdue = true; a.late = sent; }
    }
    if (fresh) delete a.quiet;
    const old = a.since !== undefined && (place.tick ?? 0) <= a.since; // an alert of the wave before a re-pick, still listed
    if (a.answeredAt === undefined) a.hitAt ??= now; // while the answer stands nothing is counted
    else if (kind === 'entity_under_attack') this.lingers(a);
    if ((place.tick ?? 0) >= (a.hit?.tick ?? 0)) a.hit = { type: kind, name: place.name ?? 'something', tick: place.tick ?? 0 };
    if (old) return;
    const building = `${place.name ?? 'something'}@${Math.round(place.x)},${Math.round(place.y)}`;
    if (place.name !== 'character' && !a.hurt?.includes(building)) a.hurt = [...(a.hurt ?? []), building].slice(-50);
    a.hurtAt ??= now;
    if (fresh || a.freshAt === undefined) { a.freshAt = at; delete a.clearAt; }
    const was = a.lost?.find((l) => l.b === building);
    // the game lists a destroyed thing for ALERT_MS: seen again it is no new damage
    if (kind !== 'entity_destroyed') a.hitLast = Math.max(a.hitLast ?? 0, at);
    else if (!was || fresh) a.hitLast = now;
    if (kind !== 'entity_destroyed' || place.name === 'character') return;
    a.fellAt = !was || fresh ? now : a.fellAt;
    if (!was) a.lost = [...(a.lost ?? []), { b: building, at: now, ...(note === 'bare' ? { bare: true } : {}) }].slice(-50);
    else if (note === 'loaded') delete was.bare; // an empty one went there first, then a loaded one
  }

  /**
   * The calls that stand for this agent, without an alert: stored attacks of another's that now call this one too and are not answered
   * (an answerer that died or asked for help is told even after it had answered). Kept until ATTACK_TTL_MS after the attack began.
   * An attack that is over comes with over: true for an agent still away from it (the caller says it to those it had called).
   * listed: where this agent's damage alerts still stand, however old (the game may keep an alert's first tick while the damage goes on).
   */
  async attackCalls(agent: string, me: Standing, listed: Pos[] = []): Promise<StoredCall[]> {
    return this.withLock((s, emit) => {
      this.stand(s, agent, me);
      this.zoning(s, emit);
      s.attacks = (s.attacks ?? []).filter((a) => current(a, this.now()));
      this.dropBait(s);
      return this.calls(s, agent, listed, new Set(), emit);
    });
  }

  private calls(s: State, agent: string, listed: Pos[], judged: Set<Attack>, emit: (e: Omit<BoardEvent, 'at'>) => void, looked = false): StoredCall[] {
    const out: StoredCall[] = [], me = s.where?.[agent];
    for (const n of s.strikes ?? []) {
      if (n.lostAt === undefined || this.now() - n.lostAt > LOST_TOLD_MS) continue;
      const v = this.baitVerdict(s, n, agent), at = n.lasers[0] ?? n.box.left_top;
      if (v.call) out.push({ alert: { x: at.x, y: at.y, type: 'entity_destroyed', name: 'laser-turret', tick: n.lostTick ?? 0 }, verdict: v });
    }
    for (const a of s.attacks ?? []) {
      if (!a.hit) continue;
      const still = listed.some((p) => near(a, p) <= ATTACK_TILES);
      if (still) { this.lingers(a); a.seenAt = a.stillAt = this.now(); this.stillOn(s, a); }
      // judged already in this look, unless the listing changed what there is to judge
      if (still || !judged.has(a)) this.judge(s, a, emit);
      if (looked && this.silent(s, a)) { a.quiet = true; a.answeredAt = this.now(); delete a.hitAt; }
      if (isOver(a, this.now())) {
        if (deadly(a, this.now()) || (a.lost?.length && !a.quiet && this.goesOn(s, a))) continue;
        a.round ??= this.roundOf(s, a); // one round: another one called hears only that it is over
        if (a.round === agent) out.push({ alert: { x: a.x, y: a.y, ...a.hit }, verdict: { by: agent, call: false, others: true, over: true, id: attackId(a) + '+round+over', lost: true, round: true } });
        else if (this.onIt(s, a).includes(agent) && !a.there?.includes(agent)) {
          const does = this.freeFor(s, a, agent);
          if (a.lost?.length && !a.round && !does && me?.alive && me.armed !== false) continue; // busy in another fight: told when it is free, if nobody else has done the round
          const round = does && this.roundable(s, a, agent);
          if (round) a.round ??= ''; // those called do it, and nobody is told of it later
          out.push({ alert: { x: a.x, y: a.y, ...a.hit }, verdict: { by: a.by, call: false, others: true, over: true, id: attackId(a) + '+over', ...(a.lost?.length && round && !a.round ? { lost: true } : {}) } });
        }
        continue;
      }
      delete a.round;
      const v = this.verdict(s, a, agent, true), why = v.all;
      if (a.by === agent) { // picked after its alert was told as nobody's: that alert may be old by now
        if (v.call && a.later && !dealt(a) && !a.quiet) out.push({ alert: { x: a.x, y: a.y, ...a.hit }, verdict: v });
        continue;
      }
      // the first fighting there does not settle a call for a second; a quiet place does
      if (!why || (dealt(a) && why !== 'died' && !a.help && (why !== 'second' || a.quiet))) continue;
      out.push({ alert: { x: a.x, y: a.y, ...a.hit }, verdict: v });
    }
  return out;
}

  /** Damage still listed after the answer lapsed, at a place not seen quiet: nobody answers, so the 20 s run. */
  private lingers(a: Attack) {
    if (a.answeredAt !== undefined && !a.quiet && this.now() - a.answeredAt >= ANSWERED_MS) a.hitAt ??= this.now();
  }

  /** Held up elsewhere: fighting, at its own turrets by an owner order, or on another live attack. Such an agent is picked last and is not the second. */
  private busy(s: State, place: Pos, n: string, self?: Attack): boolean {
    const w = s.where![n]!, now = this.now();
    if (near(w, place) <= ATTACK_TILES) return false; // it is there already
    if (fightingElsewhere(w, place, now)) return true;
    if ((s.plans ?? []).some(orderFor(n))) {
      const base: Pos[] = [...(s.fuelFacts ?? []), ...this.builtHere(s).filter((b) => !/turret/.test(b.name))];
      if ((s.turrets ?? []).some((t) => near(t, w) <= HOLD_TILES && t.ammo > 0 && now - t.at <= SEEN_MS && base.length > 0 && base.every((m) => near(m, t) > FORWARD_TILES))) return true;
    }
    return (s.attacks ?? []).some((b) => b !== self && !b.all && near(b, place) > ATTACK_TILES && (b.by === n || b.helper === n || !!b.late?.includes(n)) && !isOver(b, now) && now - (b.hitLast ?? b.at) < LIVE_MS);
  }

  /** Its urgent order is being worked on (or has had no task yet) and the attack is away from it and from the places the order names. */
  private urgent(s: State, place: Pos, n: string): boolean {
    const w = s.where?.[n], now = this.now();
    if (!w || near(w, place) <= ATTACK_TILES) return false;
    if (this.attacking(s, n, place)) return true;
    return (s.plans ?? []).some((p) => orderFor(n)(p) && URGENT_RE.test(p.text) && !(this.planHere(p) && placesOf(p).some((q) => distTo(q, place) <= ATTACK_TILES))
      && (p.began?.[n] === undefined || (s.orderNow?.[n] === p.id && now - p.began[n]! < URGENT_HOLD_MS)));
  }

  /** It fought, has an order open, and this far attack of somebody else's began during that fight. With zones not for one that calls everybody or whose own agent is held. */
  private returning(s: State, a: Attack, n: string): boolean {
    if (forAll(a) && this.zoneOf(s, a) !== undefined) return false;
    const w = s.where?.[n];
    return !!w && w.fightFrom !== undefined && w.fightingAt !== undefined && a.by !== n && near(w, a) > RETURN_TILES
      && a.at >= w.fightFrom && a.at <= w.fightingAt + ANSWERED_MS && (s.plans ?? []).some(orderFor(n)) && !this.bound(s, a);
  }

  /**
   * Not to be called to this attack for its order. When every candidate is such, the one on it, or else the nearest, goes. With zones those
   * who cannot answer or are on another attack are no candidates, and an URGENT order holds a zone's agent also from a core place while another can go.
   */
  private spared(s: State, a: Attack, n: string): boolean {
    const zone = this.zoneOf(s, a);
    if (a.core && n !== zone && (a.by === n || !!a.late?.includes(n))) return false; // a core place is defended whatever the orders say
    if (this.sent(a, n)) return this.urgent(s, a, n);
    const kept = (m: string) => this.urgent(s, a, m) || this.returning(s, a, m);
    if (!kept(n)) return false;
    if (this.returning(s, a, n) && a.by && s.where?.[a.by]?.alive) return true;
    let all = this.alive(s, a);
    if (zone !== undefined) {
      const able = all.filter(([m]) => this.fit(s, a, m, true) && (this.postOf(s, m) ?? a) === a);
      if (able.length) all = able;
    }
    if (all.some(([m]) => !kept(m))) return true;
    return n !== (all.some(([m]) => m === a.by) ? a.by : all[0]?.[0]);
  }

  /** The attacked core places, the longest attacked first. */
  private cores(s: State): Attack[] {
    return (s.attacks ?? []).filter((a) => a.core && a.hit && !isOver(a, this.now())).sort((a, b) => a.at - b.at || a.x - b.x || a.y - b.y);
  }

  /** The attacked core place this agent defends: it is called to no other. With zones any attacked place it answers, one after the other: the longest attacked, then the nearest. */
  private postOf(s: State, n: string): Attack | undefined {
    const core = this.cores(s).find((a) => a.by === n), w = s.where?.[n];
    if (core || !w) return core;
    return (s.attacks ?? []).filter((a) => a.by === n && a.hit && !isOver(a, this.now()) && this.zoneOf(s, a) !== undefined)
      .sort((a, b) => a.at - b.at || near(w, a) - near(w, b))[0];
  }

  /**
   * Every attacked core place gets one defender of its own, also under URGENT orders. One that died, is not armed, holds another such
   * place, asked for help or is fighting elsewhere (not: on its way there, see coming) is replaced by the next nearest that holds none; with nobody left it stays.
   */
  private defend(s: State, emit: (e: Omit<BoardEvent, 'at'>) => void) {
    const now = this.now(), taken = new Set<string>();
    for (const a of this.cores(s)) {
      const failed = (n: string) => (!!a.gone?.includes(n) && !(a.by === n && a.helper)) || (fightingElsewhere(s.where![n]!, a, now) && !(a.by === n && this.coming(s, a, n))), zoned = this.zoneOf(s, a) !== undefined;
      const open = this.alive(s, a).filter(([n]) => !taken.has(n) && !this.turnedAway(s, a, n)), close = this.wholeFirst(this.reachable(s, a, open));
      const free = open.filter((o) => o[0] === a.by || close.includes(o))
        .sort(([n, v], [m, w]) => Number(failed(n)) - Number(failed(m)) || Number(this.attacking(s, n, a)) - Number(this.attacking(s, m, a)) || this.lastCalled(s, a, n, v) - this.lastCalled(s, a, m, w) || (zoned ? Number(this.urgent(s, a, n)) - Number(this.urgent(s, a, m)) : 0) || Number(this.busy(s, a, n, a)) - Number(this.busy(s, a, m, a)) || this.ordered(s, a, n, v) - this.ordered(s, a, m, w) || near(v, a) - near(w, a) || (n < m ? -1 : 1));
      if (taken.has(a.by)) a.later = true; // it is told when it is free for this one
      const next = free[0];
      const out = this.attacking(s, a.by, a) && !!next && !failed(next[0]) && !this.attacking(s, next[0], a); // the one out attacking is relieved
      if (free.some(([n]) => n === a.by) && !out && (!failed(a.by) || (next && failed(next[0])))) { taken.add(a.by); continue; }
      if (!next) continue;
      a.by = next[0]; a.walk = walkMs(next[1], a); a.later = true; a.hitAt = now;
      delete a.answeredAt; delete a.arrivedAt;
      if (a.helper === a.by) delete a.helper;
      taken.add(a.by);
      emit({ kind: 'attack_answer', agent: a.by, x: a.x, y: a.y });
    }
  }

  /** The order the agent's running task is for (undefined: none). The first task of each order starts its URGENT time. */
  async orderRunning(agent: string, id?: string): Promise<void> {
    await this.withLock((s) => {
      this.touch(s, agent);
      const now = (s.orderNow ??= {});
      if (id === undefined) { delete now[agent]; return; }
      now[agent] = id;
      const p = (s.plans ?? []).find((x) => x.id === id);
      if (p) (p.began ??= {})[agent] ??= this.now();
    });
  }

  /** What this agent is told of the attack. */
  private verdict(s: State, a: Attack, agent: string, others: boolean): AttackVerdict {
    const post = this.postOf(s, agent);
    if (this.turnedAway(s, a, agent)) return { by: a.by, call: false, others, id: attackId(a), sentBack: true, ...size(a) };
    // its alert is still listed, and nothing is left to go to (who was on its way is told by calls)
    if (a.hit && isOver(a, this.now())) return { by: a.by === agent ? '' : a.by, call: false, others, id: attackId(a), nobody: 'over' };
    // nobody can go, and its turrets and robots see to it
    if (!this.alive(s, a).length && this.tended(s, a)) return { by: '', call: false, others, id: attackId(a), nobody: 'mended' };
    if (a.guards) return { by: '', call: false, others, id: attackId(a), nobody: 'held', guns: a.guards, ...(!a.looked && this.unseen(s, a) && this.alive(s, a)[0]?.[0] === agent ? { look: true } : {}) };
    if (a.died?.includes(agent) && this.onIt(s, a).includes(agent)) return { by: '', call: false, others, id: attackId(a), nobody: 'far', ...size(a) };
    if (post && post !== a && a.by === agent) a.later = true; // it is told when it is free for this one
    if (post && post !== a) return { by: a.by, call: false, others, id: attackId(a), ...(a.by ? {} : { nobody: a.off ?? 'held' }), ...size(a) };
    let all: CallAll | undefined = a.helper === agent ? a.all ?? (a.arrivedAt === undefined && (a.foes ?? 0) <= LARGE_FOES ? 'no answer' : 'second') : a.late?.includes(agent) ? 'no answer' : undefined;
    const spared = this.spared(s, a, agent);
    if (spared || !this.mayGo(s, a, agent)) all = undefined;
    if (!a.by && !all && !a.off && this.barred(s, a, agent) && !this.holds(s, a)) return { by: '', call: false, others, id: attackId(a), nobody: 'area' };
    const zone = this.zoneOf(s, a);
    if (!a.by && !all && !a.off && !a.holding && !a.alone && zone && !this.alive(s, a).length) return { by: '', call: false, others, id: attackId(a), nobody: 'zone', zone };
    if (!a.by && !all) return { by: '', call: false, others, id: attackId(a), nobody: a.off ?? (this.holds(s, a) ? 'held' : 'far'), ...(a.alone && !a.looked && this.alive(s, a)[0]?.[0] === agent ? { look: true } : {}) };
    const call = !spared && (a.by === agent || !!all), out = call && !!a.spare?.includes(agent) && this.outside(s, a, agent);
    const look = call && !a.looked && near(s.where?.[agent] ?? a, a) > QUIET_TILES && this.lasersThere(s, a);
    const front = call ? this.front(s, a) : undefined;
    return { by: a.by, call, others, id: attackId(a), ...(front ? (front.stand ? { stand: front.stand } : { noStand: true }) : {}), ...(look && !front ? { look } : {}), ...(all ? { all } : {}), ...(out ? { outside: this.present(s).some((n) => !this.outside(s, a, n)) ? 'theirs' : 'nobody' } : {}), ...size(a) };
  }

  /** Can be sent there: fit, and with a safe way (FIT_HEALTH, WAY_TILES). Who is called already stays called. */
  private ready(s: State, a: Attack, n: string): boolean {
    return (this.onIt(s, a).includes(n) && !a.died?.includes(n)) || this.fitToGo(s, a, n);
  }

  /** Nobody goes and this agent is held back by its death record: the answer says how long ago that was. */
  private downed(s: State, n: string, v: AttackVerdict): AttackVerdict {
    return v.nobody === 'far' && this.beaten(s, n) ? { ...v, beaten: Math.floor((this.now() - s.downs![n]!.at) / 60_000) } : v;
  }

  /** It died at an attack within DOWN_MS and has neither better armour nor a better gun than then. A respawn with less is no change. */
  private beaten(s: State, n: string): boolean {
    const d = s.downs?.[n], w = s.where?.[n];
    if (!d || this.now() - d.at >= DOWN_MS) return false;
    const armoured = w?.wears !== undefined && d.wears !== undefined && ARMOURS.indexOf(w.wears ?? '') > ARMOURS.indexOf(d.wears ?? '');
    const gunned = w?.gun !== undefined && d.gun !== undefined && crowdLimit(w.gun) > crowdLimit(d.gun);
    return !armoured && !gunned;
  }

  /** What ready asks of one who is not called: a gun (far off more than a pistol), FIT_HEALTH, FIT_MAGAZINES, FIT_BACK_MS since a death, and the way. */
  private fitToGo(s: State, a: Attack, n: string): boolean {
    const w = s.where![n]!, now = this.now();
    if (w.armed === false || this.beaten(s, n)) return false;
    if ((w.health ?? 1) < FIT_HEALTH || (w.magazines ?? FIT_MAGAZINES) < FIT_MAGAZINES || (w.backAt !== undefined && now - w.backAt < FIT_BACK_MS)) return false;
    if (near(w, a) <= FAR_TILES) return true;
    if (w.gun === 'pistol') return false; // far off, with a gun that kills nothing
    const groups = [...(s.attacks ?? []).filter((b) => (b.foes ?? 0) >= GROUP_FOES && now - (b.seenAt ?? 0) < HELD_PAUSE_MS), ...Object.values(s.where!).filter((o) => (o.enemies ?? 0) >= GROUP_FOES && now - o.at < HELD_PAUSE_MS).flatMap((o): Pos[] => (o.foesAt?.length ? o.foesAt : [o]))]
      .filter((g) => near(g, a) > ATTACK_TILES).map(({ x, y }) => ({ x, y, tiles: WAY_TILES }));
    return covered(w, a, groups, [{ x: Infinity, y: 0 }, ...(s.turrets ?? []).filter((t) => !t.dead && this.ammoLeft(s, a, t) >= ALONE_AMMO)]);
  }

  /** Who can be called there, the nearest first; with zones only those that may be (mayGo). */
  private alive(s: State, a: Attack) {
    return Object.entries(s.where ?? {}).filter(([n, w]) => w.alive && w.armed !== false && this.now() - w.at <= POSITION_FRESH_MS && this.mayGo(s, a, n) && this.ready(s, a, n))
      .sort(([n, v], [m, w]) => near(v, a) - near(w, a) || (n < m ? -1 : 1));
  }

  /** 0: there already, or without an order or the combat role and within CALL_TILES: such a one is called before the others. */
  private ordered(s: State, place: Pos, n: string, w: Pos): number {
    const d = near(w, place);
    return d <= ATTACK_TILES || (d <= CALL_TILES && !(s.plans ?? []).some(orderFor(n)) && !this.onRole(s, n)) ? 0 : 1;
  }

  /**
   * Near enough to be called. From anywhere when a turret or a building with a purpose fell, for an attack that sent somebody back, killed
   * the answerer, hit a character or made somebody ask for help, for a place a human names, and with zones for the agent of the zone.
   * A loss alone does not count where turrets and robots deal with it (see tended).
   */
  private inReach(s: State, a: Attack, w: Pos): boolean {
    return near(w, a) <= CALL_TILES || ((a.lost ?? []).some((l) => !LINE.test(l.b)) && !this.tended(s, a)) || !!a.all || !!a.help || !!a.danger || this.wanted(s, a) || (s.sentBack ?? []).some((e) => near(e, a) <= ATTACK_TILES) || this.zoneOf(s, a) !== undefined;
  }

  /** Those of the list who are in reach; nobody when all of them are under an urgent order and one farther off is not. */
  private reachable<T extends [string, Pos]>(s: State, a: Attack, list: T[]): T[] {
    const near = list.filter(([, w]) => this.inReach(s, a, w));
    return near.length < list.length && near.every(([n]) => this.urgent(s, a, n)) && list.some(([n]) => !this.urgent(s, a, n)) ? [] : near;
  }

  /** Those with armour and full health; the others only when nobody of the list is so (an early base has no armour at all). */
  private wholeFirst<T extends [string, Pos]>(list: T[]): T[] {
    const said = list.every(([, p]) => (p as Standing).armour !== undefined); // of some it is not known: then it counts for nobody
    const whole = list.filter(([, p]) => { const w = p as Standing; return (!said || w.armour) && (w.health ?? 1) >= WHOLE_HEALTH; });
    return whole.length ? whole : list;
  }

  /** While somebody of the team wears armour, one without it or hurt is not called farther than CALL_TILES. A core place still gets its defender (defend). */
  private spareBare<T extends [string, Pos]>(s: State, place: Pos, list: T[]): T[] {
    if (!Object.values(s.where ?? {}).some((w) => w.alive && w.armour && this.now() - w.at <= POSITION_FRESH_MS)) return list; // an early base has no armour at all
    return list.filter(([, p]) => { const w = p as Standing; return near(w, place) <= CALL_TILES || (w.armour !== false && (w.health ?? 1) >= WHOLE_HEALTH); });
  }

  /** The one who answers: the nearest, a busy one last. held: a strong place with nothing lost takes only a near one without an order, or none. */
  private pick(s: State, a: Attack, held: boolean, emit: (e: Omit<BoardEvent, 'at'>) => void) {
    const list = this.reachable(s, a, this.alive(s, a).filter(([n]) => !this.turnedAway(s, a, n))).filter(([n, w]) => (a.holding ? this.byBlock(s, a, n, w) : !held || (near(w, a) <= ONE_TILES && !(s.plans ?? []).some(orderFor(n)) && !this.onRole(s, n))));
    const best = this.wholeFirst(this.spareBare(s, a, list)).sort(([n, v], [m, w]) => Number(this.spared(s, a, n)) - Number(this.spared(s, a, m)) || this.lastCalled(s, a, n, v) - this.lastCalled(s, a, m, w) || Number(this.busy(s, a, n, a)) - Number(this.busy(s, a, m, a)) || this.ordered(s, a, n, v) - this.ordered(s, a, m, w) || Number(near(v, a) > CALL_TILES) - Number(near(w, a) > CALL_TILES))[0];
    if (a.unpicked && isOver(a, this.now())) return; // nobody is sent to what has ended: see roundOf
    if (!best) { a.unpicked = true; this.sayTended(s, a, emit); return; } // also with everybody too far off: judged again at every look
    a.by = best[0]; a.walk = walkMs(best[1], a);
    delete a.arrivedAt;
    if (a.unpicked) a.later = true;
    emit({ kind: 'attack_answer', agent: a.by, x: a.x, y: a.y });
  }

  /** Gun turrets with magazines at the place, as last looked at, without those destroyed in this attack. */
  private loaded(s: State, a: Attack, age = TURRET_FRESH_MS): number {
    const gone = new Set((a.lost ?? []).map((l) => l.b.split('@')[1]));
    return (s.turrets ?? []).filter((t) => t.ammo > 0 && this.now() - t.at <= age && near(t, a) <= ATTACK_TILES && !gone.has(`${Math.round(t.x)},${Math.round(t.y)}`)).length;
  }

  private strong(s: State, a: Attack): boolean {
    return this.loaded(s, a) >= STRONG_TURRETS && turretsLost(a) < STRONG_LOST && !(a.lost ?? []).some((l) => isMachine(l.b.split('@')[0]!));
  }

  /** A loaded turret block holds the place, by what agents looked at or loaded themselves (see HELD_TURRETS). */
  private blockHolds(s: State, a: Attack): boolean {
    if (a.all || a.help || turretsLost({ ...a, lost: a.lost?.filter((l) => !bareLoss(l)) }) || (a.lost ?? []).some((l) => isMachine(l.b.split('@')[0]!))) return false;
    if (this.lasts(a)) return false;
    const now = this.now(), tick = a.hit?.tick;
    const full = (s.turrets ?? []).filter((t) => t.ammo >= HELD_AMMO && now - t.at <= HELD_FRESH_MS && (tick === undefined || tick - t.tick <= HELD_FRESH_MS * 0.06)
      && !(s.losses ?? []).some((l) => !l.done && near(l, t) < 0.5));
    return [a, ...(a.hurt ?? []).filter((h) => isMachine(h.split('@')[0]!)).map(spotOf)].every((p) => full.filter((t) => near(t, p) <= HELD_TILES).length >= HELD_TURRETS);
  }

  /** The turrets that work, by the notes and the last look at the map there, each with its range; one that fell since is none. */
  private guns(s: State, a: Attack): (Pos & { tiles: number })[] {
    const outage = Math.max(-Infinity, ...Object.values(s.power ?? {}).filter((p) => p.out).map((p) => p.outTick ?? p.read ?? -Infinity)); // power seen before it says nothing of now
    const out: (Pos & { tiles: number })[] = [
      ...(s.lasers ?? []).filter((l) => l.power && !l.dead && l.tick >= outage && near(l, a) <= ATTACK_TILES + LASER_TILES).map(({ x, y }) => ({ x, y, tiles: LASER_TILES })),
      ...(s.turrets ?? []).filter((t) => !t.dead && near(t, a) <= ATTACK_TILES + LASER_TILES && this.ammoLeft(s, a, t) >= ALONE_AMMO).map(({ x, y }) => ({ x, y, tiles: TURRET_TILES }))];
    for (const t of a.shown ?? []) if (!out.some((o) => near(o, t) < 1) && !(s.lasers ?? []).some((l) => near(l, t) < 1) && !(s.felled ?? []).some((f) => near(f, t) < 1 && f.at >= a.shownAt!)) out.push({ x: t.x, y: t.y, tiles: TURRET_TILES });
    return a.frail?.length ? out.filter((t) => !a.frail!.some((f) => near(f, t) < 1)) : out;
  }

  /**
   * How many working turrets hold the place, 0 when they do not or may not: under GUARD_TURRETS reach it, they fall faster than they are put up
   * again (GUARD_FALL), too many of its lasers fell or were found missing within GUARD_LOST_MS and nobody has seen them stand again, a machine fell, or one or a character is hit where none reaches, more enemies than they can beat were seen, or somebody there asked for help.
   */
  private guarded(s: State, a: Attack): number {
    if (a.help) return 0;
    const guns = this.guns(s, a), reach = (p: Pos) => guns.filter((t) => near(t, p) <= t.tiles).length, n = reach(a), now = this.now();
    const machine = (b: string) => { const name = b.split('@')[0]!; return isMachine(name) && !/-robot$/.test(name); };
    if (n < GUARD_TURRETS || (a.lost ?? []).some((l) => machine(l.b)) || (a.hurt ?? []).some((h) => machine(h) && !reach(spotOf(h))) || (a.prey && !reach(a.prey))) return 0;
    if ((s.felled ?? []).filter((f) => now - f.at <= GUARD_FALL_MS && near(f, a) <= ATTACK_TILES).length > Math.max(GUARD_FALL, n / 4)) return 0;
    const dead = (s.lasers ?? []).filter((l) => l.dead && now - l.at <= GUARD_LOST_MS && near(l, a) <= LASER_TILES).length;
    if (dead > Math.max(GUARD_FALL, (n + dead) / 4)) return 0;
    return Math.max(a.worth ?? 0, a.foes ?? 0) > n * TURRET_WORTH ? 0 : n;
  }

  /**
   * The working turrets that still reach something of an attack that robots mend, 0 when it is not so: under GUARD_TURRETS, losses as
   * heavy as those that end `guarded`, BREAK_BUILDINGS things fallen, more enemies than they beat, a power outage, or no known roboport
   * whose construction square holds the place. Whether that network has construction robots the board does not know.
   */
  private tended(s: State, a: Attack): number {
    const gone = (a.lost ?? []).map((l) => l.b), spots = [...this.spots(a), ...gone.map((b) => spotOf(b))], now = this.now();
    const n = this.guns(s, a).filter((t) => spots.some((p) => near(t, p) <= t.tiles)).length;
    if (n < GUARD_TURRETS || buildings(gone) >= BREAK_BUILDINGS || Math.max(a.worth ?? 0, a.foes ?? 0) > n * TURRET_WORTH || Object.values(s.power ?? {}).some((p) => p.out)) return 0;
    if ((s.felled ?? []).filter((f) => now - f.at <= GUARD_FALL_MS && near(f, a) <= ATTACK_TILES).length > Math.max(GUARD_FALL, n / 4)) return 0;
    const dead = (s.lasers ?? []).filter((l) => l.dead && now - l.at <= GUARD_LOST_MS && near(l, a) <= LASER_TILES).length;
    if (dead > Math.max(GUARD_FALL, (n + dead) / 4)) return 0;
    const ports = [...(a.stands ?? []), ...(a.hurt ?? []), ...Object.keys(s.works ?? {})].filter((t) => t.startsWith('roboport@') && !gone.includes(t)).map(spotOf);
    return ports.some((p) => Math.abs(p.x - a.x) <= BUILD_TILES && Math.abs(p.y - a.y) <= BUILD_TILES) ? n : 0;
  }

  /** One line to the team when only tended keeps somebody from a walk, the same place not again within SAID_MS. */
  private sayTended(s: State, a: Attack, emit: (e: Omit<BoardEvent, 'at'>) => void) {
    if (!(a.lost ?? []).some((l) => !LINE.test(l.b)) || !this.alive(s, a).some(([, w]) => near(w, a) > CALL_TILES && !this.inReach(s, a, w))) return;
    const n = this.tended(s, a);
    s.said = (s.said ?? []).filter((p) => this.now() - p.at < SAID_MS);
    if (!n || s.said.some((p) => near(p, a) <= LONE_TILES)) return;
    s.said.push({ x: a.x, y: a.y, at: this.now() });
    const text = `Nobody walks more than ${CALL_TILES} tiles to the attack at ${Math.round(a.x)}, ${Math.round(a.y)}: ${n} working turrets still reach it, and a roboport of ours covers it so its robots can mend.`;
    s.messages.push({ id: ++s.seq, from: 'board', to: 'all', text, tick: null, at: this.now(), quiet: true });
    if (s.messages.length > MAX_MESSAGES) s.messages.splice(0, s.messages.length - MAX_MESSAGES);
    emit({ kind: 'message', agent: 'board', to: 'all', text, tick: null });
  }

  /** Nobody has seen these turrets lately. */
  private unseen(s: State, a: Attack): boolean {
    const seen = [a.shownAt ?? 0, ...[...(s.lasers ?? []), ...(s.turrets ?? [])].filter((t) => !t.dead && near(t, a) <= LASER_TILES).map(lastSeen)];
    return this.now() - Math.max(...seen) > GUARD_LOOK_MS;
  }

  /** Turrets that need power stand there, by a note, a look or what is hit; whether enough of them work the team does not know. */
  private lasersThere(s: State, a: Attack): boolean {
    return (s.lasers ?? []).some((l) => !l.dead && near(l, a) <= LASER_TILES) || [...(a.hurt ?? []), ...(a.stands ?? [])].some((h) => h.startsWith('laser-turret@') && near(spotOf(h), a) <= LASER_TILES);
  }

  /** The working turrets that hold the attacked place nearest to this one, while the attack goes on (see guarded); undefined: it is not held so. */
  async heldBy(agent: string, place: Pos): Promise<number | undefined> {
    return this.view((s) => (s.attacks ?? []).filter((a) => near(a, place) <= ATTACK_TILES && !isOver(a, this.now())).sort((a, b) => near(a, place) - near(b, place))[0]?.guards, agent);
  }

  /** What an agent's screen or map look shows of turrets that need power: the newest look counts. */
  async laserLooks(agent: string, facts: LaserFact[]): Promise<void> {
    await this.withLock((s) => { this.touch(s, agent); this.noteLasers(s, facts); });
  }
  private noteLasers(s: State, facts: LaserFact[]) {
    const all = s.lasers ?? [], at = this.now();
    for (const { x, y, tick, power, dead } of facts) {
      const i = all.findIndex((l) => near(l, { x, y }) < 0.5), note: LaserNote = { x, y, tick, power, at, ...(dead ? { dead } : {}) };
      if (i >= 0 ? tick > all[i]!.tick : !dead) all.splice(i < 0 ? all.length : i, 1, note);
    }
    s.lasers = all.slice(-MAX_TURRET_NOTES);
  }

  /** Magazines this turret should still have: the last look or filling, less what the attacks there since then used, this one not counted. */
  private ammoLeft(s: State, a: Attack, t: TurretNote): number {
    const since = (s.raids ?? []).filter((r) => near(r, t) <= LONE_TILES).flatMap((r) => r.times ?? []).filter((at) => at > t.at && at < (a.heldFrom ?? a.at)).length;
    return t.ammo - since * RAID_AMMO;
  }

  /** The loaded turrets that reach something hit there, whether one reaches each thing hit, and whether a turret hit was last seen (nearly) empty. */
  private cover(s: State, a: Attack): { guns: number; all: boolean; dry: boolean } {
    const hit = (a.hurt ?? []).map((h) => ({ turret: /turret@/.test(h), ...spotOf(h) })), gone = (a.lost ?? []).map((l) => spotOf(l.b));
    const known = (s.turrets ?? []).filter((t) => !t.dead && near(t, a) <= ATTACK_TILES + TURRET_TILES);
    const loaded: Pos[] = known.filter((t) => this.ammoLeft(s, a, t) >= ALONE_AMMO);
    for (const t of a.shown ?? []) if (!loaded.some((o) => near(o, t) < 1)) loaded.push(t);
    const guns = loaded.filter((t) => !gone.some((g) => near(g, t) < 1));
    return {
      guns: guns.filter((t) => hit.some((p) => near(p, t) <= TURRET_TILES)).length,
      all: hit.length > 0 && hit.every((p) => guns.some((t) => near(p, t) <= TURRET_TILES)),
      dry: hit.some((p) => p.turret && known.some((t) => near(p, t) < 1 && t.ammo < ALONE_AMMO && !a.shown?.some((o) => near(o, t) < 1))),
    };
  }

  /** The turrets there may not manage: more than ALONE_HIT and than half of them (at most ALONE_HALF_MAX) are hit, one hit was last seen (nearly) empty, one was seen under half health or empty, something shoots from out of their reach, more enemies than they can beat, or damage for HELD_ENDS_MS, pauses under HELD_PAUSE_MS counted. */
  private strain(a: Attack, c: { guns: number; dry: boolean }): boolean {
    return c.dry || (a.hurt ?? []).filter((h) => /turret@/.test(h)).length > Math.max(ALONE_HIT, Math.min(c.guns / 2, ALONE_HALF_MAX)) || !!a.weak || !!a.outranged || Math.max(a.worth ?? 0, a.foes ?? 0) > c.guns * TURRET_WORTH || this.lasts(a);
  }

  /** Damage for HELD_ENDS_MS, pauses under HELD_PAUSE_MS counted. */
  private lasts(a: Attack): boolean {
    return a.hurtAt !== undefined && Math.max(a.hitLast ?? 0, a.stillAt ?? 0) - (a.heldFrom ?? a.hurtAt) >= HELD_ENDS_MS;
  }

  /**
   * Turrets hold the place and need nobody (see ALONE_AMMO). An attack in waves with pauses under HELD_PAUSE_MS calls once: after that only a
   * loss or a weak turret calls again. 'strained': loaded turrets reach what is hit, and yet they may not manage.
   */
  private alone(s: State, a: Attack): boolean | 'strained' {
    if (a.by || a.strained || !a.hurt?.length || a.lost?.length || a.all || a.help || a.danger) return false;
    const c = this.cover(s, a);
    return c.all && ((a.called && !a.weak) || !this.strain(a, c) || 'strained');
  }

  /** Alive, armed and near enough to a held block to be called to it, and not kept by its order. */
  private byBlock(s: State, a: Attack, n: string, w: Pos): boolean {
    return near(w, a) <= HELD_CALL_TILES && !this.spared(s, a, n);
  }

  /** Something behind the defence is hit, or the damage goes on, and no turret there was lately seen loaded: the turrets are not known to hold. */
  private breach(s: State, a: Attack): boolean {
    if (a.hurtAt === undefined || this.loaded(s, a, SEEN_MS)) return false;
    return (a.hurt ?? []).some((h) => !/(turret|wall)@/.test(h)) || Math.max(a.hitLast ?? 0, a.stillAt ?? 0) - a.hurtAt >= GOES_ON_MS;
  }

  /** Buildings of the team the board knows, turrets aside. */
  private known(s: State): (Pos & { name: string })[] {
    return [...(s.fuelFacts ?? []), ...(s.stocks ?? []), ...(s.chests ?? []), ...this.builtHere(s).filter((b) => !/turret/.test(b.name))];
  }

  /** Lasers, walls and poles destroyed within FRONT_BASE_TILES of the place in the last FRONT_FALL_MS, over every attack there. */
  private fallenAtFront(s: State, a: Attack): number {
    const now = this.now(), gone = (s.attacks ?? []).flatMap((b) => b.lost ?? []).concat(a.lost ?? [])
      .filter((l) => now - l.at <= FRONT_FALL_MS && FELL_AT_THE_FRONT.test(l.b.split('@')[0]!) && near(spotOf(l.b), a) <= FRONT_BASE_TILES);
    return new Set(gone.map((l) => l.b)).size;
  }

  /**
   * A place at the front (see FRONT_TILES); undefined: it is not. stand: the roboport (else chest) behind it that no known worm reaches.
   * guard: a laser of the forward store's guard is hit (atGuardSpot): answered, at the roboport.
   */
  private front(s: State, a: Attack): { stand?: Pos; guard?: boolean } | undefined {
    const hit = [...(a.hurt ?? []), ...(a.lost ?? []).map((l) => l.b)];
    if (!hit.length || !hit.every((h) => AT_THE_FRONT.test(h.split('@')[0]!))) return undefined;
    const team = new TeamNests(this.dir, this.surface), byDistance = (p: Pos, q: Pos) => near(p, a) - near(q, a);
    const nest = team.current(a.hit?.tick ?? 0).sort(byDistance)[0];
    if (!nest || near(nest, a) > FRONT_TILES) return undefined;
    const spots = this.spots(a), close = (p: Pos, tiles: number) => spots.some((q) => near(p, q) <= tiles);
    const seen = [...(a.stands ?? []), ...(a.hurt ?? [])].map((t) => ({ name: t.split('@')[0]!, ...spotOf(t) }));
    const based = [...seen, ...this.working(s, a.hit?.tick ?? 0), ...(s.losses ?? []).filter((l) => !l.done)].filter((t) => productive(t.name) && !OF_THE_FRONT.test(t.name));
    if (based.some((t) => close(t, LONE_TILES))) return undefined;
    if (this.fallenAtFront(s, a) >= FRONT_FALLS && based.some((t) => close(t, FRONT_BASE_TILES))) return undefined;
    const ports = [...seen, ...Object.keys(s.works ?? {}).map((t) => ({ name: t.split('@')[0]!, ...spotOf(t) }))].filter((t) => t.name === 'roboport');
    const behind: Pos[] = [...ports, ...(s.chests ?? []), ...(s.stocks ?? [])];
    const guard = hit.some((h) => h.startsWith('laser-turret@') && atGuardSpot(spotOf(h), ports));
    if (!guard && (!behind.length || behind.some((b) => near(b, nest) <= near(a, nest)))) return undefined;
    const worms = team.list().filter((n) => n.worm), safe = (ports.length ? ports : behind).filter((p) => !reaching(p, worms, WORM_CLEAR)).sort(byDistance)[0];
    return { ...(safe ? { stand: { x: safe.x, y: safe.y } } : {}), ...(guard ? { guard } : {}) };
  }

  /** One line to the team for a front that loses as many as a whole block, the same place not again within SAID_MS. */
  private sayFront(s: State, a: Attack, emit: (e: Omit<BoardEvent, 'at'>) => void) {
    const fell = this.fallenAtFront(s, a);
    if (fell < FRONT_FALLS) return;
    s.said = (s.said ?? []).filter((p) => this.now() - p.at < SAID_MS);
    if (s.said.some((p) => near(p, a) <= FRONT_BASE_TILES)) return;
    s.said.push({ x: a.x, y: a.y, at: this.now() });
    const text = `The laser front at ${Math.round(a.x)}, ${Math.round(a.y)} has lost ${fell} lasers, walls or poles in a few minutes. Nobody goes: its worms reach there.`;
    s.messages.push({ id: ++s.seq, from: 'board', to: 'all', text, tick: null, at: this.now(), quiet: true });
    if (s.messages.length > MAX_MESSAGES) s.messages.splice(0, s.messages.length - MAX_MESSAGES);
    emit({ kind: 'message', agent: 'board', to: 'all', text, tick: null });
  }

  /** A turret the team knows, alone: nothing else was hit and nothing else of the team (building, claim, agent, loss) is within LONE_TILES. */
  private lone(s: State, a: Attack): boolean {
    const spot = `${Math.round(a.x)},${Math.round(a.y)}`;
    if ((a.hurt ?? []).some((h) => !/turret@/.test(h) || h.split('@')[1] !== spot)) return false;
    const self = (p: Pos) => near(p, a) <= 1.5, other = (p: Pos) => !self(p) && near(p, a) <= LONE_TILES;
    const reach = (p: Pos) => !self(p) && near(p, a) <= TURRET_REACH_TILES;
    const turrets: Pos[] = [...(s.turrets ?? []), ...(s.assault ?? []).filter((t) => !t.name)];
    // never looked at by anyone: the team knows nothing of the place, so it is not called lone
    if (!turrets.some(self) || turrets.some(other)) return false;
    return !this.known(s).some((p) => near(p, a) <= TURRET_REACH_TILES) && !(s.losses ?? []).some((l) => !l.done && reach(l))
      && !s.claims.some((c) => distTo(c.rect, a) <= TURRET_REACH_TILES)
      && !Object.values(s.where ?? {}).some((w) => w.alive && this.now() - w.at <= POSITION_FRESH_MS && near(w, a) <= TURRET_REACH_TILES);
  }

  /** The places of an attack: its centre and every building hit. */
  private spots(a: Attack): Pos[] {
    return [a, ...(a.hurt ?? []).map((h) => spotOf(h))];
  }

  /**
   * What works within LONE_TILES of the centre or of a hit, or within TURRET_REACH_TILES of a turret there, by all the team knows, and
   * whether it makes the place core. tick: the game tick of the latest hit.
   */
  private worth(s: State, a: Attack): { things: number; core: boolean } {
    const spots = this.spots(a), close = (p: Pos) => spots.some((q) => near(p, q) <= LONE_TILES);
    const seen = [...(a.stands ?? []), ...(a.hurt ?? [])].map((t) => ({ name: t.split('@')[0]!, ...spotOf(t) }));
    const turrets = [...(s.turrets ?? []), ...(s.assault ?? []).filter((t) => !t.name), ...seen.filter((t) => /turret/.test(t.name))].filter(close);
    const found = new Map<string, { name: string; close: boolean }>();
    const all = [...seen, ...this.working(s, a.hit?.tick ?? 0), ...(s.losses ?? []).filter((l) => !l.done)];
    for (const t of all) {
      if (!productive(t.name) || !(close(t) || turrets.some((u) => near(u, t) <= TURRET_REACH_TILES))) continue;
      found.set(`${Math.round(t.x)},${Math.round(t.y)}`, { name: t.name, close: close(t) });
    }
    // a chest with something in it is worth a walk, though no part of the core
    const stocked = (s.stocks ?? []).filter((c) => Object.keys(c.items).length > 0 && close(c)).length;
    const core = [...found.values()].filter((t) => t.close);
    return { things: found.size + stocked, core: core.length >= CORE_THINGS || core.some((t) => CORE.test(t.name)) };
  }

  /** The team's known buildings, a furnace only when it was lately seen working. */
  private working(s: State, tick: number): (Pos & { name: string })[] {
    const worked = new Set((s.fuelFacts ?? []).filter((f) => f.status === 'working' && tick - f.tick <= FURNACE_WORKED_TICKS).map((f) => `${Math.round(f.x)},${Math.round(f.y)}`));
    return this.known(s).filter((m) => !/furnace/.test(m.name ?? '') || worked.has(`${Math.round(m.x)},${Math.round(m.y)}`)).map((m) => ({ ...m, name: m.name ?? '' }));
  }

  /** A human's open order or plan names this place. */
  private wanted(s: State, p: Pos): boolean {
    return (s.plans ?? []).some((o) => o.by.startsWith(HUMAN_PREFIX) && o.closedAt === undefined && this.planHere(o) && placesOf(o).some((q) => distTo(q, p) <= LONE_TILES));
  }

  /** Defences lost at a place where nothing works are not rebuilt and not listed, unless a human asks for the place. */
  private leaveBare(s: State) {
    const bare = (s.writtenOff ?? []).filter((p) => p.bare);
    const tick = Math.max(0, ...(s.fuelFacts ?? []).map((f) => f.tick), ...(s.attacks ?? []).map((a) => a.hit?.tick ?? 0));
    const works = [...this.working(s, tick), ...(s.losses ?? []).filter((l) => !l.done),
      ...(s.attacks ?? []).flatMap((a) => [...(a.stands ?? []), ...(a.hurt ?? [])].map((t) => ({ name: t.split('@')[0]!, ...spotOf(t) })))].filter((t) => productive(t.name));
    for (const l of (s.losses ?? []) as (Loss & { bare?: boolean; kept?: boolean })[]) {
      if (l.done || PRODUCTIVE.test(l.name)) continue;
      // judged by what stands near the loss itself, and remembered after the attack is forgotten
      // what cut a line that goes on elsewhere is needed there (line-cuts.ts), however bare the place itself, but only while it is a cut
      if (l.cut) { if (l.bare) { delete l.bare; delete l.lone; } continue; }
      if (works.some((t) => near(t, l) <= LONE_TILES)) l.kept = true;
      if (l.kept) { if (l.bare) { delete l.bare; delete l.lone; } continue; }
      if (bare.some((p) => near(p, l) <= LONE_TILES && !this.wanted(s, p))) { if (!l.lone) { l.bare = true; l.lone = true; } l.told = true; }
      else if (l.bare) { delete l.bare; delete l.lone; }
    }
  }

  /** One line to the team per place written off; the same place not again within SAID_MS. A kept place wins over a bare one. */
  private writeOff(s: State, a: Attack, emit: (e: Omit<BoardEvent, 'at'>) => void) {
    const bare = a.off === 'bare';
    if (bare && (s.attacks ?? []).some((b) => b !== a && b.kept && this.spots(b).some((q) => near(q, a) <= LONE_TILES))) return;
    if ((s.writtenOff ??= []).some((p) => near(p, a) <= (bare || p.bare ? LONE_TILES : 1.5))) return;
    s.writtenOff = [...s.writtenOff, { x: a.x, y: a.y, ...(bare ? { bare } : {}) }].slice(-MAX_WRITTEN_OFF);
    s.said = (s.said ?? []).filter((p) => this.now() - p.at < SAID_MS);
    if (s.said.some((p) => near(p, a) <= (bare ? LONE_TILES : 1.5))) return;
    s.said.push({ x: a.x, y: a.y, at: this.now() });
    const text = bare
      ? `Nothing of ours works at ${Math.round(a.x)}, ${Math.round(a.y)} (turrets, walls or belts only): nobody goes there and nothing is rebuilt.`
      : `The lone turret at ${Math.round(a.x)}, ${Math.round(a.y)} is attacked with nothing else of ours near it: nobody goes, it is written off.`;
    s.messages.push({ id: ++s.seq, from: 'board', to: 'all', text, tick: null, at: this.now(), quiet: true });
    if (s.messages.length > MAX_MESSAGES) s.messages.splice(0, s.messages.length - MAX_MESSAGES);
    emit({ kind: 'message', agent: 'board', to: 'all', text, tick: null });
  }

  /** How large the attack is by now, and whether the answer to it has failed. */
  private judge(s: State, a: Attack, emit: (e: Omit<BoardEvent, 'at'>) => void) {
    const was = a.all, now = this.now();
    if (a.clearAt !== undefined && !this.beingHit(a)) { a.quiet = true; a.answeredAt = now; delete a.hitAt; delete a.clearAt; } // no damage came after that look, also when who looked has left
    this.readmit(s, a);
    this.recall(s, a);
    if (a.by && this.turnedAway(s, a, a.by)) { a.by = ''; a.unpicked = true; delete a.answeredAt; }
    if (a.helper && this.turnedAway(s, a, a.helper)) delete a.helper;
    if (a.late) a.late = a.late.filter((n) => !this.turnedAway(s, a, n) && !this.barred(s, a, n));
    if (a.helper && this.barred(s, a, a.helper)) delete a.helper;
    if (a.by && this.barred(s, a, a.by)) { a.by = ''; a.unpicked = true; } // its order came after it was picked
    for (const w of Object.values(s.where ?? {})) {
      if (w.alive && now - w.at < ANSWERED_MS && near(a, w) <= ATTACK_TILES && (w.enemies ?? 0) > (a.foes ?? 0)) a.foes = w.enemies!;
      if (w.alive && now - w.at < ANSWERED_MS && near(a, w) <= ATTACK_TILES) a.worth = Math.max(a.worth ?? 0, w.worth ?? 0);
    }
    const foes = a.foes ?? 0, fallen = (a.lost ?? []).filter((l) => now - l.at <= LOST_MS).map((l) => l.b);
    const guards = isOver(a, now) ? a.guards ?? 0 : this.guarded(s, a);
    if (guards) { // held by its turrets: nobody goes, who was called is let go, and nobody owes it a round
      if (!a.guards) emit({ kind: 'attack_held', x: a.x, y: a.y, turrets: guards });
      a.guards = guards; a.by = '';
      for (const k of ['helper', 'late', 'hitAt', 'large', 'two', 'all', 'overdue', 'core', 'alone', 'holding', 'strained', 'off', 'unpicked'] as const) delete a[k];
      return;
    }
    if (a.guards) { delete a.guards; a.strained = true; a.hitAt = now; a.later = true; } // they no longer do: one agent at once
    // the base breaking is counted over every place under attack, not this one alone
    const everywhere = !fallen.length ? [] : [...new Set((s.attacks ?? []).filter((b) => b.off !== 'bare').flatMap((b) => (b.lost ?? []).filter((l) => now - l.at <= LOST_MS).map((l) => l.b)))];
    const bareSpots = new Set((s.attacks ?? []).flatMap((b) => (b.lost ?? []).filter(bareLoss).map((l) => l.b)));
    // a lone belt, pipe or pole here does not make this place part of a breaking elsewhere
    if (!fallen.some((b) => !INFRA.test(b.split('@')[0]!))) everywhere.length = 0;
    const front = this.front(s, a);
    // a silent front has nobody called: whoever stands near it may ask
    const asked = this.asked(s, a) ?? (front && !front.guard ? this.askedNear(s, a) : undefined); // first: a defender that asks for help lifts the silence of the front
    if (asked) { a.help = true; a.all ??= 'asked for help'; a.seenAt = Math.max(a.seenAt ?? 0, asked + OVER_MS); } // asking: not over yet, and time to hear it
    const place = this.worth(s, a), wanted = this.wanted(s, a), danger = !!a.danger || !!a.all;
    const at = (p: Pos) => this.spots(a).some((q) => near(p, q) <= LONE_TILES);
    const written = (s.writtenOff ?? []).some((p) => p.bare && at(p)), before = a.off;
    if (place.things) a.kept = true;
    // the front comes before what else the place has: the answerer's death there would only call the next one
    // never over a human's word, a character that was hit or a call for help; the guard of the forward store is answered
    a.off = front && !front.guard && !wanted && !danger && !a.help ? 'front' : wanted || danger || a.kept || front?.guard ? undefined : this.lone(s, a) ? 'lone' : a.stands?.length || written ? 'bare' : undefined;
    // written off until now: whoever is picked is told at once
    if (before && !a.off) { a.later = true; a.at = now; a.hitAt ??= now; }
    // the place works after all, or a human asks for it: what was left there counts again
    if (!a.off && (place.things || wanted) && written) s.writtenOff = s.writtenOff!.filter((p) => !(p.bare && at(p)));
    // with nothing remembered of the place nothing is concluded about it
    a.outpost = !a.off && !!a.stands?.length && !place.core && !danger;
    const lone = !!a.off, lostTurrets = turretsLost(a), need = !lone && (isOver(a, now) ? !!a.alone : this.alone(s, a)), alone = need === true;
    if (alone && !a.alone) emit({ kind: 'attack_alone', x: a.x, y: a.y });
    // they needed nobody and now do: the zone's agent is called at once, and no rule for a held place keeps it back
    if ((a.alone && !alone && !lone) || need === 'strained') { a.strained = true; a.hitAt = now; a.later = true; }
    // something has fallen: an agent goes at once, however strong the place is known to be
    if (a.lost?.length && !lone && !a.strained && !isOver(a, now)) { a.strained = true; if (!a.by) { a.hitAt ??= now; a.later = true; } }
    if (alone) a.alone = true; else delete a.alone;
    const block = !a.strained && this.blockHolds(s, a);
    // a block that held and no longer does is no strong place: the usual rule, a defender for a core place; also after a short pause
    const strong = !lone && !a.strained && !((a.wasHeld || a.heldBefore) && !block) && this.strong(s, a);
    if (block) {
      a.holding = a.wasHeld = true;
      const d = s.damage?.find((o) => near(o, a) <= ATTACK_TILES);
      if (d) d.held = a.heldBefore = true;
    }
    else if (a.holding) { delete a.holding; a.hitAt = now; a.later = true; } // the usual rule, its time from now
    if (foes > LARGE_FOES || everywhere.filter((b) => /turret@/.test(b) && !bareSpots.has(b)).length >= BREAK_TURRETS || buildings(everywhere) >= BREAK_BUILDINGS) a.large = true;
    // one agent answers; a second one when that one asked for help or died, when the harm goes on although it is there or should be, or for a crowd
    if (a.all && !was) emit({ kind: 'attack_help', agent: a.by, x: a.x, y: a.y, why: a.all });
    if (lone || block || alone) { delete a.large; delete a.two; }
    else if (a.all || foes > LARGE_FOES || ((a.arrivedAt === undefined ? !!a.by && !this.inTime(a) : now - a.arrivedAt >= SECOND_MS) && this.attended(s, a) && !a.quiet && now - Math.max(a.hitLast ?? 0, a.stillAt ?? 0) < OVER_MS)) a.two = true;
    const breach = !lone && !block && !alone && this.breach(s, a);
    if (alone) delete a.hitAt; // nobody is expected to hurry
    a.core = !lone && !block && !alone && place.core && !(strong && !lostTurrets && !a.two && !breach);
    if (lone) { if (a.off !== 'front') this.writeOff(s, a, emit); else this.sayFront(s, a, emit); a.by = ''; delete a.hitAt; delete a.helper; delete a.late; }
    else if (a.by && !a.all && this.spared(s, a, a.by)) { a.by = ''; a.unpicked = true; } // its order came after it was picked
    const zone = this.zoneOf(s, a);
    if (a.by && zone !== undefined && a.by !== zone && this.atHome(s, a, a.by)) { a.by = ''; a.unpicked = true; } // its own zone needs it now
    if (block && !lone) { // whoever is farther off than a held block calls is let go
      const stays = (n: string) => !!s.where?.[n] && this.byBlock(s, a, n, s.where[n]!);
      delete a.helper;
      if (a.late) a.late = a.late.filter(stays);
      if (a.by && !stays(a.by)) { a.by = ''; a.unpicked = true; }
    }
    if (a.helper && (this.spared(s, a, a.helper) || (this.postOf(s, a.helper) ?? a) !== a)) delete a.helper;
    if (!lone && !alone && !a.by) {
      this.pick(s, a, strong && !lostTurrets && !a.two && !breach, emit);
      if (a.by && a.hitAt !== undefined && this.outside(s, a, a.by)) a.hitAt = now; // called late, for want of anybody else: its time begins now
    }
    if (a.two && !a.helper && !lone) {
      const helper = this.wholeFirst(this.spareBare(s, a, Object.entries(s.where ?? {})
        .filter(([n, w]) => n !== a.by && !a.late?.includes(n) && !a.gone?.includes(n) && w.alive && w.armed !== false && now - w.at <= POSITION_FRESH_MS && !this.turnedAway(s, a, n) && this.ready(s, a, n) && (a.all || ((a.arrivedAt === undefined || foes > LARGE_FOES ? this.inReach(s, a, w) : near(w, a) <= FAR_TILES) && !this.busy(s, a, n, a))) && !this.spared(s, a, n) && !this.postOf(s, n) && this.mayGo(s, a, n))))
        .sort(([n, v], [m, w]) => this.lastCalled(s, a, n, v) - this.lastCalled(s, a, m, w) || Number(this.busy(s, a, n, a)) - Number(this.busy(s, a, m, a)) || this.ordered(s, a, n, v) - this.ordered(s, a, m, w) || near(v, a) - near(w, a) || (n < m ? -1 : 1))[0]?.[0];
      if (helper) { a.helper = helper; emit({ kind: 'attack_second', agent: helper, x: a.x, y: a.y }); }
    }
    this.defend(s, emit);
    if (a.by) a.called = true;
    this.noteSpare(s, a);
    if (isOver(a, now) || a.hitAt === undefined) return;
    if (zone !== undefined && this.unattended(s, a)) { a.overdue = true; this.callOther(s, a, emit); }
    this.noteSpare(s, a);
  }

  /** With zones a place nobody fights at is overdue (see unattended), and no second one is called to it. */
  private attended(s: State, a: Attack): boolean {
    return this.zoneOf(s, a) === undefined || Object.values(s.where ?? {}).some((w) => w.alive && w.fighting && near(w, a) <= ATTACK_TILES && this.now() - w.at < ANSWERED_MS);
  }

  /** When the answerer, or the second one, last asked for help on the board. A second one that asked stays called, and one more comes. */
  private asked(s: State, a: Attack): number | undefined {
    const last = (n?: string) => (n ? [...s.requests, ...s.messages].filter((m) => m.from === n && m.at >= a.at && HELP_RE.test(m.text)).at(-1)?.at : undefined);
    const by = last(a.by), helper = last(a.helper);
    if (by !== undefined && !a.gone?.includes(a.by)) (a.gone ??= []).push(a.by);
    if (helper !== undefined) { (a.gone ??= []).push(a.helper!); (a.late ??= []).push(a.helper!); delete a.helper; }
    return by === undefined && helper === undefined ? undefined : Math.max(by ?? 0, helper ?? 0);
  }

  /** When anybody within FRONT_HELP_TILES of the place last asked for help, since the attack began. */
  private askedNear(s: State, a: Attack): number | undefined {
    const close = (n: string) => { const w = s.where?.[n]; return !!w && this.now() - w.at <= POSITION_FRESH_MS && near(w, a) <= FRONT_HELP_TILES; };
    const times = [...s.requests, ...s.messages].filter((m) => m.at >= a.at && HELP_RE.test(m.text) && close(m.from)).map((m) => m.at);
    return times.length ? Math.max(...times) : undefined;
  }

  /** Its turrets hold it: nothing lost, no crowd, and a recent look says so. */
  private holds(s: State, a: Attack): boolean {
    return !!a.guards || !!a.holding || !!a.alone || (!a.wasHeld && !a.heldBefore && this.strong(s, a) && !turretsLost(a) && !a.two && !this.breach(s, a));
  }

  /**
   * With zones: for ANSWER_MS since the damage began (FALLEN_MS once a turret fell) nobody has fought within ATTACK_TILES or come there to
   * defend it (see comes), whatever the reason. The walk is not added for the zone's agent, only for one sent from another zone and still
   * on its way. A place its turrets hold, or written off, waits for nobody.
   */
  private unattended(s: State, a: Attack): boolean {
    const now = this.now();
    if (a.off || this.holds(s, a)) return false;
    const fresh = (n: string) => { const w = s.where?.[n]; return !!w && w.alive && now - w.at <= POSITION_FRESH_MS; };
    const sent = a.overdue ? (a.late ?? []).filter((n) => fresh(n) && this.mayGo(s, a, n)) : [];
    if (sent.length && a.outpost) return false; // the nearest and one more, no further
    return now - Math.max(a.hitAt!, a.thereAt ?? 0) >= (turretsLost(a) ? FALLEN_MS : ANSWER_MS) + (sent.some((n) => !a.came?.includes(n)) ? a.walk ?? 0 : 0);
  }

  /** The nearest agent of any zone that is not called yet, an ordinary order or not. One asked for elsewhere, under an URGENT order or sent back is left. */
  private callOther(s: State, a: Attack, emit: (e: Omit<BoardEvent, 'at'>) => void) {
    const now = this.now();
    const elsewhere = (n: string) => (this.postOf(s, n) ?? a) !== a || (s.attacks ?? []).some((b) => b !== a && b.hit && !isOver(b, now) && (b.helper === n || (!!b.late?.includes(n) && !dealt(b))));
    const next = this.wholeFirst(this.spareBare(s, a, Object.entries(s.where ?? {}).filter(([n]) => n !== a.by && n !== a.helper && !a.late?.includes(n) && this.fit(s, a, n) && !this.barred(s, a, n) && !elsewhere(n))))
      .sort(([n, v], [m, w]) => near(v, a) - near(w, a) || (n < m ? -1 : 1))[0]; // so one within CALL_TILES comes before a farther one
    if (!next) return;
    (a.late ??= []).push(next[0]);
    if (!a.by) { a.by = next[0]; a.later = true; }
    a.hitAt = now; a.walk = walkMs(next[1], a); // this one's time, before another is called
    emit({ kind: 'attack_next', agent: next[0], x: a.x, y: a.y });
  }

  // ----- tasks -----

  async post(goal: string, by = 'lead'): Promise<Task> {
    return this.withLock((s, emit) => {
      const t: Task = { id: 't' + ++s.seq, goal, state: 'open', reason: '', by };
      s.tasks.push(t);
      emit({ kind: 'task_posted', task: t.id, goal, agent: by });
      return t;
    });
  }

  /** Posts a task unless one with this goal text exists already (any state). Several agents may call it at the start; one post results. */
  async ensureTask(goal: string, by = 'lead', shared = false): Promise<Task> {
    return this.withLock((s, emit) => {
      const had = s.tasks.find((t) => t.goal === goal);
      if (had) return had;
      s.tasks = s.tasks.filter((t) => !(RECHECKED.test(t.goal) && t.state === 'done' && t.report && this.now() - t.report.at > TASK_KEEP_MS));
      const t: Task = { id: 't' + ++s.seq, goal, state: 'open', reason: '', by, ...(shared ? { shared: true, also: [], doneBy: [] } : {}) };
      s.tasks.push(t);
      emit({ kind: 'task_posted', task: t.id, goal, agent: by });
      return t;
    }, () => this.glance((s) => s.tasks.find((t) => t.goal === goal)));
  }

  /** Every task in every state (the team reads who holds and who finished what). */
  async allTasks(agent: string): Promise<Task[]> {
    return this.view((s) => s.tasks.map((t) => ({ ...t, ...(t.report && (t.report.surface ?? HOME) !== this.surface ? { report: { ...t.report, built: [] } } : {}) })), agent); // places elsewhere are none here
  }

  /** The agent's own live area claims. */
  async myClaims(agent: string): Promise<Claim[]> {
    return this.view((s) => s.claims.filter((c) => c.owner === agent));
  }

  async claimTask(id: string, agent: string): Promise<Res<{ task: Task }>> {
    return this.withLock((s, emit) => {
      this.touch(s, agent);
      const t = s.tasks.find((x) => x.id === id);
      if (!t) return { ok: false, reason: `no task ${id}` };
      if (t.shared && t.state === 'claimed' && t.agent !== agent) { // a shared task is joined, not refused
        if (!t.also!.includes(agent)) { t.also!.push(agent); emit({ kind: 'task_joined', task: id, agent }); }
        return { ok: true, task: t };
      }
      if (t.state !== 'open') {
        emit({ kind: 'task_conflict', task: id, agent, owner: t.agent });
        return { ok: false, reason: `task ${id} is ${t.state}${t.agent ? ' (' + t.agent + ')' : ''}`, owner: t.agent };
      }
      t.state = 'claimed'; t.agent = agent; t.since = this.now();
      emit({ kind: 'task_claimed', task: id, agent });
      return { ok: true, task: t };
    });
  }

  /**
   * Takes a unit from a holder that has been silent on the board for absentMs (lastSeen; never seen is not absent). One line goes to the old holder
   * ("pax takes over electric-mining from juno: no sign of juno for 3 min", also the task's reason), its area claims are given back, and the
   * task is the new holder's. The old holder, back, finds the unit held by an agent that is active, so it takes other work.
   */
  async takeOver(id: string, agent: string, label: string, absentMs = ABSENT_MS): Promise<Res<{ task: Task; from: string; line: string }>> {
    return this.withLock((s, emit) => {
      this.touch(s, agent);
      const t = s.tasks.find((x) => x.id === id);
      if (!t) return { ok: false, reason: `no task ${id}` };
      const from = t.agent;
      if (t.state !== 'claimed' || t.shared || !from || from === agent || from.startsWith(HUMAN_PREFIX) || from === 'team') return { ok: false, reason: `task ${id} is not held by a teammate` };
      const seen = s.seen?.[from];
      if (seen === undefined || !isAbsent(seen, this.now(), absentMs)) return { ok: false, reason: `${from} was active on the board ${seen === undefined ? 'at an unknown time' : Math.round((this.now() - seen) / 1000) + ' s ago'}` };
      const line = `${agent} takes over ${label} from ${from}: no sign of ${from} for ${Math.floor((this.now() - seen) / 60_000)} min`.slice(0, 300);
      t.agent = agent; t.since = this.now(); t.reason = line.slice(0, 200);
      for (const c of s.claims.filter((c) => c.owner === from)) emit({ kind: 'claim_released', agent: from, claim: c.id, by: agent });
      s.claims = s.claims.filter((c) => c.owner !== from);
      s.messages.push({ id: ++s.seq, from: agent, to: from, text: line, tick: null, at: this.now() });
      if (s.messages.length > MAX_MESSAGES) s.messages.splice(0, s.messages.length - MAX_MESSAGES);
      emit({ kind: 'task_takeover', task: id, agent, from, reason: t.reason });
      return { ok: true, task: t, from, line };
    });
  }

  /** A sign of life: updates the agent's last-seen time (and keeps its claims alive) and nothing else: no claim, task or message changes, no event. Never throws. */
  async heartbeat(agent: string): Promise<void> {
    try { await this.view(() => undefined, agent); } catch { /* a missed beat is made up by the next one */ }
  }

  /** Stay mode retry: a failed task goes straight to claimed by this agent, only if it is still failed (nobody took it meanwhile); onlyOwn: only when this agent failed it. */
  async retryFailed(id: string, agent: string, reason: string, onlyOwn = false): Promise<Res<{ task: Task }>> {
    return this.withLock((s, emit) => {
      this.touch(s, agent);
      const t = s.tasks.find((x) => x.id === id);
      if (!t) return { ok: false, reason: `no task ${id}` };
      if (t.state !== 'failed') return { ok: false, reason: `task ${id} is ${t.state}${t.agent ? ' (' + t.agent + ')' : ''}, not failed` };
      if (onlyOwn && t.agent !== agent) return { ok: false, reason: `task ${id} failed for ${t.agent}` };
      t.state = 'claimed'; t.agent = agent; t.since = this.now(); t.reason = reason.slice(0, 200); delete t.report;
      if (t.shared) { t.also = []; t.doneBy = []; }
      emit({ kind: 'task_reopened', task: id, agent, reason: t.reason });
      emit({ kind: 'task_claimed', task: id, agent });
      return { ok: true, task: t };
    });
  }

  /** A claimed task its holder is not working goes back to open, so a free agent can take it. Shared tasks are never given back (all work them). */
  async giveBack(id: string, agent: string, reason: string): Promise<Res<{ task: Task }>> {
    return this.withLock((s, emit) => {
      this.touch(s, agent);
      const t = s.tasks.find((x) => x.id === id);
      if (!t || t.shared || t.state !== 'claimed' || t.agent !== agent) return { ok: false, reason: `task ${id} is not this agent's to give back` };
      t.state = 'open'; t.reason = reason.slice(0, 300); delete t.agent; delete t.since;
      emit({ kind: 'task_reopened', task: id, agent, reason: t.reason });
      return { ok: true, task: t };
    });
  }

  // ----- carried again and again (carry.ts) -----

  private readonly pending = new Map<string, { loads: CarryLoad[]; placed: NewMachine[] }>();
  private carryPage(): CarryBook | undefined {
    const s = this.peeking();
    return (this.surface === HOME ? s : s.surfaces?.[this.surface] as Partial<State> | undefined)?.carry;
  }

  /**
   * Loads by hand and machines placed by this agent. They are kept in the process and written with the next call after CARRY_WRITE_MS, counted
   * for the whole team, so many loads make few writes; a process that ends loses at most what it had not written. A write may open a project.
   */
  async carried(agent: string, loads: CarryLoad[], placed: NewMachine[] = []): Promise<void> {
    const key = `${this.surface} ${agent}`, had = this.pending.get(key), all = { loads: [...had?.loads ?? [], ...loads].slice(-MAX_PENDING), placed: [...had?.placed ?? [], ...placed].slice(-MAX_PENDING) };
    if (!all.loads.length && !all.placed.length) return;
    this.pending.set(key, all);
    const early = (b?: CarryBook) => !!b && this.now() - b.at < CARRY_WRITE_MS;
    if (early(this.carryPage())) return;
    this.pending.delete(key);
    const back = () => { const now = this.pending.get(key); this.pending.set(key, { loads: [...all.loads, ...now?.loads ?? []], placed: [...all.placed, ...now?.placed ?? []] }); };
    try {
      const written = await this.withLock((s, emit) => {
        if (early(s.carry)) return false; // a teammate was quicker
        this.touch(s, agent);
        const now = this.now(), book = s.carry ??= emptyBook();
        book.at = now;
        this.onProjects(s, emit, agent, (ps) => {
          const proven = ps.here().filter((p) => p.state === 'proving' && p.cell); // what was carried before it was done says nothing
          addLoads(book, all.loads.filter((l) => !proven.some((p) => p.cell === keyOf(l) && l.at <= p.since)), all.placed, (l) => this.attackedThen(s, l), now);
          for (const p of proven) { const c = book.cells.find((x) => x.key === p.cell); if (c) ps.disprove(p, `${c.item} was carried to ${c.to} by hand again`); }
          for (const { cell, sum } of due(book, (pair) => !!ps.find(`carry>${pair}`))) {
            const tries = ps.triedBefore((p) => p.cell === cell.key);
            if (tries < MAX_TURNS) ps.open({ key: `carry>${pairOf(cell.key)}`, source: 'carry', cell: cell.key, tries, title: `the end of carrying ${cell.item} to ${cell.to}`, goal: carryGoal(cell, sum), check: 'it runs and nobody carries', prove: Math.max(PROVE_MS, 2 * gapOf(sum)) });
          }
        });
        return true;
      });
      if (!written) back();
    } catch (e) { back(); throw e; }
  }

  /** Items agents ask robots for and the network never has: one project, which new ones join while nobody has it. They ask once, so what finds no room now waits in CarryBook.wishes. */
  async mallLacks(agent: string, items: string[]): Promise<void> {
    await this.withLock((s, emit) => {
      this.touch(s, agent);
      this.onProjects(s, emit, agent, (ps) => {
        const now = this.now(), malls = ps.here().filter((p) => p.source === 'mall' && isLive(p)), mall = malls.find((p) => p.state !== 'proving');
        for (const p of malls) if (p.state === 'proving') {
          const again = items.filter((i) => p.items?.includes(i));
          if (again.length) p.against = { at: now, why: `the network still has no ${again.join(', ')}` };
        }
        const more = this.mallWanted(ps, items);
        if (!more.length) return;
        const want = [...new Set([...this.mallWanted(ps, s.carry?.wishes ?? []), ...more])], had = mall?.items ?? [];
        const room = (mall ? mall.state !== 'open' || !!mall.owner : this.mallRests(ps)) ? 0 : Math.max(0, MALL_ITEMS - had.length), joins = want.slice(0, room); // somebody builds: the next one has them
        if (joins.length && mall) Object.assign(mall, mallText([...had, ...joins]));
        const from = joins.length && (mall || this.openMall(ps, joins)) ? joins.length : 0, wait = want.slice(from, from + MAX_WISHES);
        if (wait.length) (s.carry ??= emptyBook()).wishes = wait; else if (s.carry) delete s.carry.wishes;
      });
    });
  }

  /**
   * Keeps what a look read of the robot networks; a lasting shortage is one project, done when a later
   * reading that shows it over (robot-duty.ts). Returns one line for each network read that is short now.
   */
  async robotsRead(agent: string, readings: NetReading[], tick: number, seen: PartChest[] = []): Promise<string[]> {
    return this.withLock((s, emit) => {
      this.touch(s, agent);
      const fresh = (s.chests ?? []).filter((c) => c.tick <= tick && tick - c.tick <= CHEST_TICKS);
      const books = s.robots ??= {}, chests = [...new Map([...fresh, ...seen].map((c) => [`${c.x},${c.y}`, c])).values()], lines: string[] = [];
      this.onProjects(s, emit, agent, (ps) => {
        for (const r of readings) {
          const net = addReading(books, r, tick), short = shortage(net), key = `robots>${r.id}`, had = ps.find(key);
          let job = had && isLive(had) ? had : undefined;
          const over = job && cured(net);
          if (job && over) { ps.finish(job, over); continue; }
          if (!short) continue;
          if (job?.state === 'proving') job.against = { at: this.now(), why: `robots short for ${short.minutes} min` };
          const give = partsGive(short.kind, chests, stockOf(net, tick));
          // after a queue, robots are asked for only once a fresh reading shows the roboports again
          if (!had && give > 0 && !(short.kind === 'robots' && queueUnread(net, tick)) && (net.posted === undefined || tick - net.posted >= JOB_EVERY_TICKS)) {
            const p = ps.open({ key, source: 'robots', title: `robots for network ${r.id}`, goal: jobGoal(String(r.id), net, short, chests, give), check: short.kind === 'ports' ? 'few robots wait at the roboports' : 'more than 5% of the robots are free' });
            if ('id' in p) { job = p; Object.assign(net, { posted: tick, task: p.id, kind: short.kind, dry: short.dry }); }
          }
          lines.push(`robots short in network ${r.id}: ${short.kind === 'ports' ? 'they queue for charging' : 'none free'} for ${short.minutes} min${job ? `; project ${job.id} on the board${job.owner ? ` is ${job.owner}'s` : ''}` : ''}`);
        }
      });
      return lines;
    });
  }

  // ----- projects (projects.ts) -----

  /** The projects of every surface, as last written. Without the lock. */
  projects(): Project[] { return structuredClone(this.peeking().projects ?? []); }

  /** Opens a project for a cause found outside the board's own sources. key: a kind of cause and an item, or a place as "KIND@X,Y": one project for each. check: what is true when it is done. */
  async openProject(agent: string, o: { key: string; title: string; goal: string; check: string; source: string; for?: string; prove?: number }): Promise<Res<{ project: Project }>> {
    if (![o.key, o.title, o.goal, o.check].every((x) => x.trim())) return { ok: false, reason: 'a project needs a key, a title, a goal and a check' };
    return this.withLock((s, emit) => {
      this.touch(s, agent);
      return this.onProjects(s, emit, agent, (ps): Res<{ project: Project }> => {
        const p = ps.open({ key: o.key.trim().slice(0, 120), title: o.title, goal: o.goal, check: o.check.slice(0, 200), source: o.source, ...(o.for ? { for: o.for } : {}), ...(o.prove ? { prove: Math.max(PROVE_MS, o.prove) } : {}) });
        return 'id' in p ? { ok: true, project: p } : { ok: false, reason: p.refused, ...(p.same ? { project: p.same.id } : {}) };
      });
    });
  }

  /** The rules over the projects of this surface; list: the state's own, or a copy to try them on. */
  private rules(s: State, list: Project[], researched?: string[]): Projects {
    const chests = (s.chests ?? []).filter((c) => !c.feeds);
    return new Projects(list, { now: this.now(), surface: this.surface, ...(researched ? { researched } : {}), stock: (item) => chests.reduce((n, c) => n + (c.items[item] ?? 0), 0),
      seen: (a) => s.seen?.[a], gone: (a) => (s.away?.[a] ?? HOME) !== this.surface || this.aside(s, a), newId: () => 'j' + ++s.seq });
  }

  /** One operation on the projects of this surface under the lock: jobs of an older version are taken over, what time and facts change is noted, then f; every move goes into the log. */
  private onProjects<T>(s: State, emit: (e: Omit<BoardEvent, 'at'>) => void, agent: string, f: (ps: Projects) => T, researched?: string[]): T {
    this.settleJobs(s);
    const list = s.projects ?? [], ps = this.rules(s, list, researched);
    this.takeOverJobs(s, emit, ps);
    ps.tidy();
    this.nextMall(s, ps);
    const out = f(ps);
    if (list.length || s.projects) s.projects = list;
    for (const { p, from, to, why, agent: of } of ps.moves) {
      emit({ kind: 'project', project: p.id, key: p.key, title: p.title, source: p.source, ...(from ? { from } : {}), to, reason: why, tries: p.tries, ...(p.for ? { for: p.for } : {}), ...(p.needs && to === 'waits' ? { waits_for: needWords(p.needs) } : {}), ...(of ? { agent: of } : {}) });
      if (to === 'proving' && from !== to && p.cell && s.carry) s.carry.cells = s.carry.cells.filter((c) => c.key !== p.cell); // only new loads count
      const u = p.tech ? s.techs?.uses.find((x) => x.tech === p.tech) : undefined;
      if (u && to === 'done') useOver(s.techs!, u, `${u.text} | done`, this.now());
      if (u && to === 'given_up') Object.assign(u, { why, rest: p.until?.at ?? this.now() + BACK_MS });
      if (u && from === 'given_up') delete u.rest;
    }
    for (const line of ps.tells) this.putMessage(s, emit, agent, 'all', line, null, true);
    return out;
  }

  /** What waits for a mall project (CarryBook.wishes) and may have one now: the first MALL_ITEMS. None while one is not done, but for the time it is proven. */
  private mallDue(s: State, ps: Projects): string[] { return s.carry?.wishes?.length && !ps.full() && !this.mallRests(ps) && !ps.here().some((p) => p.source === 'mall' && isLive(p) && p.state !== 'proving') ? this.mallWanted(ps, s.carry.wishes).slice(0, MALL_ITEMS) : []; }
  /** Without what a project brings, and without what was said to be built and lacked again for MAX_TURNS turns in a day. */
  private mallWanted(ps: Projects, items: string[]): string[] { return items.filter((i) => !ps.bringing(i) && ps.triedBefore((p) => p.source === 'mall' && !!p.items?.includes(i)) < MAX_TURNS); }
  /** After a mall project nobody could build the next one waits: it would fail for the same cause. */
  private mallRests(ps: Projects): boolean { return ps.here().some((p) => p.source === 'mall' && p.state === 'given_up' && p.until?.at !== undefined && this.now() - p.since < MALL_REST_MS); }
  private openMall(ps: Projects, items: string[]): Project | undefined {
    const p = ps.open({ ...mallText(items), source: 'mall', check: 'a cell for each runs and the network has them', tries: ps.triedBefore((q) => q.source === 'mall' && !!q.items?.some((i) => items.includes(i))) });
    return 'id' in p ? p : undefined;
  }
  /** Opens the next mall project for what waits. */
  private nextMall(s: State, ps: Projects): Project | undefined {
    const items = this.mallDue(s, ps), p = items.length ? this.openMall(ps, items) : undefined;
    if (p) { s.carry!.wishes = this.mallWanted(ps, s.carry!.wishes!); if (!s.carry!.wishes.length) delete s.carry!.wishes; }
    return p;
  }

  /** The build jobs a version without projects posted: each becomes a project, and its task is closed. Its ledger stays, so that version posts them again. */
  private takeOverJobs(s: State, emit: (e: Omit<BoardEvent, 'at'>) => void, ps: Projects): void {
    for (const j of s.carry?.jobs ?? []) {
      const t = j.ended === undefined ? s.tasks.find((x) => x.id === j.task) : undefined;
      if (!t || t.goal.startsWith(REVIEW)) continue;
      const items = mallItems(j.key), cell = s.carry!.cells.find((c) => c.key === j.key), pair = pairOf(j.key), use = s.techs?.uses.find((u) => techKey(u.tech) === j.key);
      const wait = [...new Set([...s.carry!.wishes ?? [], ...items.filter((i) => !ps.bringing(i))])];
      if (items.length && wait.length) s.carry!.wishes = wait;
      const o: Opening | undefined = items.length ? undefined
        : use ? useOpening(use) : j.key.startsWith('tech>') ? undefined
        : pair.startsWith('robots>') ? { key: pair, source: 'robots', title: `robots for network ${pair.slice(7)}`, goal: t.goal, check: 'more than 5% of the robots are free, and few wait at the roboports' }
        : { key: `carry>${pair}`, source: 'carry', cell: j.key, title: `the end of carrying ${pair.replace('>', ' to ')}`, goal: cell ? carryGoal(cell, sumOf(cell)) : t.goal.split(' Build what')[0]!, check: 'it runs and nobody carries', prove: Math.max(PROVE_MS, cell ? 2 * gapOf(sumOf(cell)) : 0) };
      const p = items.length ? this.nextMall(s, ps) ?? { refused: 'it waits', same: items.map((i) => ps.bringing(i)).find((x) => x) } : o && ps.open(o), is = p && ('id' in p ? p : p.same);
      if (p && 'id' in p) { p.opened = j.posted; if (t.state === 'claimed' && t.agent) ps.take(p, t.agent); }
      t.state = 'done'; t.reason = is ? `now project ${is.id}${items.length > MALL_ITEMS ? ', the rest follows' : ''}` : 'comes as a project when it is due again'; delete t.agent; delete t.since;
      emit({ kind: 'task_closed', task: t.id, agent: 'team', reason: t.reason });
      s.carry!.jobs = s.carry!.jobs.filter((x) => x !== j);
    }
    if (s.techs?.job) delete s.techs.job;
  }

  /** What its owner is told: the project, what the board knows of its cause now, and how. */
  private projectLine(s: State, p: Project, researched: string[] = []): string {
    const chests = (s.chests ?? []).filter((c) => !c.feeds), f = this.techFacts(s), d = p.tech ? this.gameData ??= loadGameData() : undefined, u = p.tech ? s.techs?.uses.find((x) => x.tech === p.tech) : undefined;
    const holds = (w: Wanted) => f.stock.get(w.what) ?? 0;
    const lies = (w: Wanted) => chests.filter((c) => c.items[w.what]).sort((a, b) => b.items[w.what]! - a.items[w.what]!).slice(0, 3).map((c) => `${c.items[w.what]} in the ${c.name} at ${c.x}, ${c.y}`).join('; ');
    const fights = !!p.owner && s.combat?.by === p.owner, w = p.brings, made = w?.kind === 'item' ? madeOn(s.planets, this.surface, w.what) : undefined;
    const now = w?.kind === 'item' && !inNoChest(w) ? `${holds(w)}${w.count ? ` of ${w.count}` : ''} in the chests` : u && d ? useNow(u, f, d, p.stands) : '';
    const how = w ? howToEnd(w, fights) ?? (made ? `ask with board_request to have it sent from ${made.surface}, where ${made.n} a minute are made.` : 'mend, feed or enlarge what makes it, or build that where nothing does. Put it into a chest of the team.')
      : p.cell ? carryHow(...pairOf(p.cell).split('>') as [string, string], researched.includes(LASER)) : p.source === 'mall' ? MALL_HOW : u ? USE_HOW : '';
    const next = p.needs?.kind === 'item' && !p.needs.child && holds(p.needs) ? `Next step: fetch ${needWords(p.needs)}, they lie in chests: ${lies(p.needs)}.` : '';
    return projectText(p, (s.projects ?? []).filter((q) => (q.surface ?? HOME) === this.surface), { ...(now ? { now } : {}), ...(how ? { how } : {}), ...(next ? { next } : {}), fights });
  }

  /** What became of the reviews. */
  private settleJobs(s: State): void {
    if (s.carry) settle(s.carry, s.tasks, this.now());
    if (s.techs !== undefined && !(s.techs = readBook(s.techs))) delete s.techs;
    if (s.techs) settleTech(s.techs, s.tasks, this.now(), () => ({ d: this.gameData ??= loadGameData(), facts: this.techFacts(s) }));
  }

  private gameData?: Data;
  /** Whether this agent has a tool that names this item (run.ts sets it). */
  toolFor: (item: string) => boolean = () => false;
  /** Nothing was to review by these facts: not counted again for COUNT_EVERY_MS. In this process only. */
  private noReview?: { key: string; at: number };

  /** What the team remembers of the surface of this page, for new technology (tech-use.ts). */
  private techFacts(s: Partial<State>, look: { stands: Map<string, number>; making?: Making } = { stands: new Map() }): Facts {
    const stock = new Map<string, number>(), hold = s.packHold && this.now() - s.packHold.at <= PACK_HOLD_MS ? s.packHold.pack : undefined;
    for (const c of s.chests ?? []) if (!c.feeds) for (const [item, n] of Object.entries(c.items)) stock.set(item, (stock.get(item) ?? 0) + n);
    return { stands: look.stands, stock, tool: this.toolFor, carried: new Set((s.carry?.cells ?? []).map((c) => c.to)), ...(this.surface === HOME ? {} : { away: true }),
      ...(hold && look.making && this.gameData ? { limits: limitsOf([hold], look.making, this.gameData) } : {}) };
  }

  /**
   * What the technology screen showed as researched, as this agent last saw it: posts the review that is due, or opens a project for the upgrade
   * decided on (tech-use.ts), for the planet this agent is on. No lock and no write while nothing is due: a teammate
   * with an older list writes nothing either, so it holds up no newer unlock. look: how many of each thing the team remembers, asked for only then.
   */
  async newTech(agent: string, researched: string[], look: () => { stands: Map<string, number>; making?: Making }, data: () => Data): Promise<void> {
    if (!researched.length) return;
    const root = this.peeking(), page = this.surface === HOME ? root : (root.surfaces?.[this.surface] ?? {}) as Partial<State>, was = readBook(page.techs), now = this.now(), d = this.gameData ??= data();
    const gone = (j?: { task: string }) => !!j && !root.tasks?.some((t) => t.id === j.task), facts = () => this.techFacts({ ...page, packHold: root.packHold }, seen ??= look());
    let seen: ReturnType<typeof look> | undefined, review = false;
    const paced = (book: TechBook) => now - book.at >= REVIEW_EVERY_MS;
    if (was && (!was.review || gone(was.review)) && (paced(was) || researched.some((t) => !was.said[t] && !was.first.includes(t) && d.techs[t]?.gives))) {
      const key = [this.surface, researched.length, Object.keys(was.said).length, was.uses.length, paced(was)].join();
      if (this.noReview?.key !== key || now - this.noReview.at >= COUNT_EVERY_MS) {
        const next = nextReview(was, researched, facts(), d, now);
        review = !!next && (next.fresh || paced(was));
        if (!review) this.noReview = { key, at: now };
      }
    }
    const mine = (root.projects ?? []).filter((p) => (p.surface ?? HOME) === this.surface && p.state !== 'done');
    const use = !!was?.uses.some((u) => !mine.some((p) => p.tech === u.tech)) && !mine.some(isWorked) && mine.filter(isLive).length < MAX_OPEN;
    if (was && !review && !use && !gone(was.review)) return;
    facts();
    await this.withLock((s, emit) => {
      this.touch(s, agent);
      this.settleJobs(s);
      s.techs ??= { first: [...researched], said: {}, at: -REVIEW_EVERY_MS, uses: [] };
      const carry = s.carry ??= emptyBook(), f = this.techFacts(s, seen);
      const post = (goal: string, tech: string) => {
        const t: Task = { id: 't' + ++s.seq, goal, state: 'open', reason: '', by: 'team' };
        s.tasks.push(t);
        carry.jobs.push({ task: t.id, key: techKey(tech), posted: now });
        emit({ kind: 'task_posted', task: t.id, goal: t.goal, agent: 'team' });
        return t.id;
      };
      this.onProjects(s, emit, agent, (ps) => {
        const due = ps.here().some(isWorked) ? undefined : nextUse(s.techs!, f, () => d, (tech) => !!ps.find(`use>${tech}`)), p = due && ps.open({ ...useOpening(due), ...(due.item && d.tiers[due.item] ? { stands: chance(due.item, due.tech, f, d).old } : {}) });
        if (!due || !p || !('id' in p)) return;
        delete due.rest; delete due.wake; delete due.failed;
        if (!due.why) return; // what stopped it before there were projects
        const why = due.why, short = useWord(due, 'blocked', why, f, d, p.stands).short;
        if (short) ps.need(p, { kind: 'item', what: short.item, ...(short.count ? { count: short.count } : {}) }, why);
        ps.heard(p, why);
      }, researched);
      const book = s.techs!, next = book.review ? undefined : nextReview(book, researched, f, d, now); // read here: onProjects puts a checked copy in its place
      if (!next || !(next.fresh || paced(book))) return;
      book.at = now;
      book.review = { task: post(reviewGoal(next, f, d, book.said), next.techs[0]!), techs: next.techs };
    });
  }

  /** The place of this load was attacked while it was made, or in the two minutes before: that is an emergency, no habit. */
  private attackedThen(s: State, l: CarryLoad): boolean {
    const from = l.at - l.seconds * 1000, during = (p: Pos, start: number, end: number) => near(p, l) <= TURRET_REACH_TILES && l.at >= start && from <= end + HELD_PAUSE_MS;
    return (s.attacks ?? []).some((a) => during(a, a.at, Math.max(a.at, a.hitLast ?? 0, a.freshAt ?? 0, a.seenAt ?? 0)))
      || (s.damage ?? []).some((d) => during(d, d.from, d.last)) || (s.raids ?? []).some((r) => r.times?.some((t) => during(r, t, t)));
  }

  /** While set for an agent, carryJob gives it no job whose text this is true of, and it lets go of such a project: far from where a resting order holds it (driver.ts). This process only. */
  readonly leftFar = new Map<string, (text: string) => boolean>();

  /** Where the agent stands, from its last position note; none when that is old or it is dead. */
  positionOf(agent: string): Pos | undefined {
    const fields = this.file.fields();
    if (!fields) return undefined;
    const s = this.open(own(fields));
    openPage(s, this.surface); // positions are of the surface's page
    const w = s.where?.[agent];
    return w?.alive && this.now() - w.at <= POSITION_FRESH_MS ? { x: w.x, y: w.y } : undefined;
  }

  /**
   * The review or project this agent has, or takes now, with what it is told: one agent at a time has it. free: it has no order and nothing of its own
   * to do; false: something else goes first, so it lets go of a review, and of its projects after BEHIND_MS; 'unit': it has a part of its own, so it takes a
   * project only CARRY_OPEN_MS after the opening (its own and a review at once) and while no teammate has one of that kind on this surface. A holder of a review silent for
   * ABSENT_MS loses it. researched: as it last saw it. No lock and no write while there is nothing for it.
   */
  async carryJob(agent: string, free: boolean | 'unit', researched?: string[]): Promise<{ id: string; goal: string; text: string } | undefined> {
    if (this.glance((s) => ({ none: !this.hasJob(s, agent, free, researched) }))?.out.none) return undefined;
    return this.withLock((s, emit) => {
      this.touch(s, agent);
      return this.onProjects(s, emit, agent, (ps) => {
        const reviews = this.reviews(s), mine = reviews.filter((t) => t.state === 'claimed' && t.agent === agent);
        if (!free) {
          for (const t of mine) { t.state = 'open'; t.reason = `${agent} has something else to do`; delete t.agent; delete t.since; emit({ kind: 'task_reopened', task: t.id, agent, reason: t.reason }); }
          ps.behind(agent);
          return undefined;
        }
        ps.free(agent);
        const far = this.leftFar.get(agent), let_go = far ? ps.here().filter((p) => p.owner === agent && isLive(p) && far(this.projectLine(s, p, researched))) : [];
        for (const p of let_go) p.behind = this.now() - BEHIND_MS; // tidy releases it at once, for a teammate
        if (let_go.length) ps.tidy();
        // a review is one short turn: it comes before a new project
        const held = ps.heldBy(agent), t = mine[0] ?? (held ? undefined : reviews.find((x) => !this.reviewed(s, x) && !far?.(x.goal) && (free === true || !reviews.some((y) => this.reviewed(s, y)))));
        if (t) {
          if (t !== mine[0]) { t.state = 'claimed'; t.agent = agent; t.since = this.now(); emit({ kind: 'task_claimed', task: t.id, agent }); }
          return { id: t.id, goal: t.goal, text: reviewLine(t.id, t.goal) };
        }
        const p = held ?? this.nextProject(s, ps, agent, free);
        if (!p) return undefined;
        if (p !== held) { if (p.tech && s.techs) s.techs.turn = this.now(); ps.take(p, agent); }
        return { id: p.id, goal: p.goal, text: this.projectLine(s, p, researched) };
      }, researched);
    });
  }

  private reviews(s: State): Task[] { return (s.carry?.jobs ?? []).filter((j) => j.ended === undefined).flatMap((j) => s.tasks.find((t) => t.id === j.task && t.goal.startsWith(REVIEW) && (t.state === 'open' || t.state === 'claimed')) ?? []); }
  private reviewed(s: State, t: Task): boolean { return t.state === 'claimed' && !isAbsent(s.seen?.[t.agent ?? ''], this.now()); }

  /** An upgrade goes on for hours: one in UPGRADE_TURN_MS is taken before the others, the rest after them. */
  private nextProject(s: State, ps: Projects, agent: string, free: true | 'unit'): Project | undefined {
    const turn = this.now() - (s.techs?.turn ?? -Infinity) >= UPGRADE_TURN_MS, held = ps.here().filter((p) => p.state === 'held');
    const far = this.leftFar.get(agent);
    return ps.next(agent, (p) => (p.tech && !turn ? 1 : p.tech ? -1 : 0), (p) => !far?.(this.projectLine(s, p)) && (free === true || (this.now() - p.opened >= CARRY_OPEN_MS && !held.some((q) => !q.tech === !p.tech))));
  }

  /** Whether carryJob has something to give or to write; it changes nothing. */
  private hasJob(s: State, agent: string, free: boolean | 'unit', researched?: string[]): boolean {
    const jobs = (s.carry?.jobs ?? []).filter((j) => j.ended === undefined), reviews = jobs.length ? this.reviews(s) : [];
    if (reviews.length < jobs.length || (free ? reviews.length : reviews.some((t) => t.agent === agent))) return true;
    if (!s.projects?.length && !s.carry?.wishes?.length) return false;
    const seq = s.seq, ps = this.rules(s, structuredClone(s.projects ?? []), researched);
    ps.tidy();
    const out = ps.moves.length > 0 || this.mallDue(s, ps).length > 0 || (free ? !!ps.heldBy(agent) || !!this.nextProject(s, ps, agent, free) || ps.here().some((p) => p.owner === agent && p.behind !== undefined) : ps.behind(agent));
    s.seq = seq;
    return out;
  }

  /** A turn on a review or project ended. A review still open after CARRY_TRIES of them counts as given up, with the last word as the reason. */
  async carryTried(agent: string, id: string, end: TurnEnd): Promise<void> {
    if (PROJECT_ID.test(id)) { await this.projectWord(agent, id, end, true); return; }
    await this.withLock((s, emit) => {
      this.touch(s, agent);
      const j = s.carry?.jobs.find((x) => x.task === id && x.ended === undefined), t = s.tasks.find((x) => x.id === id);
      if (!j || t?.state !== 'claimed' || t.agent !== agent) return;
      j.tries = (j.tries ?? 0) + 1;
      if (j.tries < CARRY_TRIES) return;
      t.state = 'failed'; t.reason = `not decided in ${j.tries} turns: ${end.reason}`.slice(0, 200);
      emit({ kind: 'task_failed', task: id, agent, reason: t.reason });
      this.settleJobs(s);
    });
  }

  /** The word of its owner on a project: in the middle of a turn (board_done), which then counts for that turn, or at the end of one (turn). */
  async projectWord(agent: string, id: string, end: TurnEnd, turn = false): Promise<Res<{ project: Project }>> {
    return this.withLock((s, emit) => {
      this.touch(s, agent);
      return this.onProjects(s, emit, agent, (ps): Res<{ project: Project }> => {
        const p = ps.get(id);
        if (turn && p?.said && p.owner === agent) { delete p.said; p.worked += end.ms ?? 0; return { ok: true, project: p }; }
        if (!p || p.state !== 'held' || p.owner !== agent) return { ok: false, reason: p ? `project ${id} is not in your hands (${p.state}${p.owner ? `, ${p.owner}` : ''})` : `no project ${id}` };
        const u = p.tech && end.status ? s.techs?.uses.find((x) => x.tech === p.tech) : undefined;
        if (u) {
          const w = useWord(u, end.status!, end.reason, this.techFacts(s), this.gameData ??= loadGameData(), p.stands);
          const count = end.want?.count ?? w.short?.count;
          end = { ...end, status: w.over ? 'done' : w.short || end.status === 'blocked' ? 'blocked' : 'goes_on', got: w.got, ...(w.short && (!end.want || end.want.what === w.short.item) ? { want: { kind: 'item', what: w.short.item, ...(count ? { count } : {}) } } : {}) };
        }
        ps.ended(p, end);
        if (!turn && p.owner === agent) p.said = true;
        return { ok: true, project: p };
      });
    });
  }

  /** Merges this agent's turret looks and fillings (a newer tick wins) and returns every standing turret the team has looked at, with zones those of its own. */
  async turretLooks(agent: string, facts: TurretFact[]): Promise<TurretNote[]> {
    return this.withLock((s) => {
      this.touch(s, agent);
      const all = s.turrets ?? [];
      for (const f of facts) {
        const i = all.findIndex((o) => Math.hypot(o.x - f.x, o.y - f.y) < 0.5);
        const was = i < 0 ? undefined : all[i]!, { filled, at: looked, shown, refused, ...fact } = f, at = Math.min(this.now(), looked ?? Infinity);
        if (shown) { if (was && !was.dead && f.tick >= was.tick) was.seen = Math.max(was.seen ?? 0, at); continue; }
        if (refused) { // nobody makes the trip again before it has fired (takeAlerts) or a look shows it low or with fewer
          if (!was || was.dead) { if (!was) all.push({ ...fact, at, refused }); } else { was.refused = refused; if (f.ammo) Object.assign(was, { ammo: f.ammo, tick: Math.max(was.tick, f.tick), at }); }
          continue;
        }
        const stays = was?.refused && !filled && !was.dead && !f.dead && f.ammo >= LOW_AMMO && f.ammo >= was.ammo ? { refused: was.refused } : {};
        // put in on top of what was lately seen there; with no such look only what went in is known
        if (filled && was && this.now() - was.at <= SEEN_MS) fact.ammo += was.ammo;
        if (filled && was?.kind) fact.kind ??= was.kind; // nothing came out: the kind is the same
        if (f.dead && !f.removed) this.fell(s, f, f.tick);
        if (!was) { if (f.dead || !s.fallen?.some((p) => near(p, f) < 0.5 && p.tick >= f.tick)) all.push({ ...fact, at }); }
        // run dry is not the same as never loaded
        else if (f.tick > was.tick || (filled && f.tick === was.tick && !was.dead)) all[i] = { ...fact, at, ...stays, ...(!fact.ammo && !was.dead && (was.ammo > 0 || was.loaded) ? { loaded: true } : {}) };
      }
      s.turrets = all.slice(-MAX_TURRET_NOTES);
      return s.turrets.filter((t) => !t.dead && (this.zoneOf(s, t) ?? agent) === agent);
    });
  }

  /** The turrets of this agent and what a round for their ammunition has to know. hotMs: how long a loss or an attack counts. */
  async turretWork(agent: string, hotMs: number): Promise<TurretWork> {
    return this.view((s) => {
      const now = this.now(), fresh = (at: number) => now - at <= hotMs, spot = ({ x, y }: Pos, times: number[]) => ({ x, y, times });
      const loader = this.zoned(s, agent) ? undefined : s.turretJob;
      // a loss this agent could be given now; one that waits for something else holds nothing up
      const waits = (l: Marked) => !l.done && !l.left && !l.lone && !l.leave && (l.restUntil ?? 0) <= now && (!l.by || l.by === agent) && !l.tried?.includes(agent);
      const losses = (s.losses ?? []).filter(waits), attacks = (s.attacks ?? []).filter((a) => !isOver(a, now)), called = (a: Attack) => a.by === agent || a.helper === agent || !!a.late?.includes(agent) || forAll(a);
      return {
        turrets: (s.turrets ?? []).filter((t) => !t.dead && (this.zoneOf(s, t) ?? agent) === agent),
        hot: [...[...(s.turrets ?? []).filter((t) => t.dead && !t.removed && fresh(t.at)), ...(s.losses ?? []).filter((l) => /turret$/.test(l.name) && fresh(l.at))].map((t) => spot(t, [t.at])), ...(s.raids ?? []).filter((r) => r.times?.some(fresh)).map((r) => spot(r, r.times!.filter(fresh)))],
        fights: [...attacks, ...losses].map(({ x, y }) => ({ x, y })),
        urgent: attacks.some(called) || losses.some((l) => l.by === agent) || this.workers(s).some((w) => w.name === agent && (w.urgent || w.fighting || !!w.busy)),
        ordered: (s.plans ?? []).some(orderFor(agent)),
        loader: !!loader && loader !== agent && !isAbsent(s.seen?.[loader], now),
      };
    }, agent);
  }

  /**
   * The one turret job: with want, this agent takes it when nobody holds it or the holder has been silent for ABSENT_MS; without, it gives it
   * up if it holds it. Returns who holds it afterwards.
   */
  async turretJob(agent: string, want: boolean): Promise<string | undefined> {
    return this.withLock((s) => {
      this.touch(s, agent);
      if (this.zoned(s, agent)) { // each loads its own zone
        s.zoneTurretJobs = [...(s.zoneTurretJobs ?? []).filter((n) => n !== agent), ...(want ? [agent] : [])];
        if (s.turretJob === agent) delete s.turretJob;
        return want ? agent : undefined;
      }
      const by = s.turretJob;
      if (!want) { if (by === agent) delete s.turretJob; }
      else if (!by || isAbsent(s.seen?.[by], this.now())) s.turretJob = agent;
      return s.turretJob;
    }, () => { // it is as it is wanted
      const r = this.glance((s) => (!this.zoned(s, agent) && (s.turretJob === agent) === want ? { by: s.turretJob } : undefined), agent);
      return r && { out: r.out.by };
    });
  }

  /** Who holds the turret job; nothing changes. */
  /** One science job at a time, and each step at most every SCIENCE_EVERY_MS: whether this agent gets it now. */
  async takeScienceJob(agent: string, step: string): Promise<boolean> {
    return this.withLock((s) => {
      this.touch(s, agent);
      const j = s.science, now = this.now();
      if (j?.by && j.by !== agent && now - j.at < SCIENCE_EVERY_MS && !isAbsent(s.seen?.[j.by], now)) return false;
      if (now - (j?.given[step] ?? -Infinity) < SCIENCE_EVERY_MS) return false;
      s.science = { by: agent, at: now, given: { ...j?.given, [step]: now } };
      return true;
    });
  }

  async endScienceJob(agent: string): Promise<void> {
    await this.withLock((s) => { if (s.science?.by === agent) delete s.science.by; return true; }, () => this.glance((s) => s.science?.by !== agent || undefined));
  }

  async turretHolder(agent: string): Promise<string | undefined> {
    return this.view((s) => (this.zoned(s, agent) ? (s.zoneTurretJobs?.includes(agent) ? agent : undefined) : s.turretJob && !isAbsent(s.seen?.[s.turretJob], this.now()) ? s.turretJob : undefined));
  }

  /** Marks a task the agent holds done or failed, with a one-line reason. Only the holder can. */
  async complete(id: string, agent: string, state: 'done' | 'failed', reason: string, built?: Built[]): Promise<Res<{ task: Task }>> {
    return this.withLock((s, emit) => {
      this.touch(s, agent);
      const t = s.tasks.find((x) => x.id === id);
      if (!t) return { ok: false, reason: `no task ${id}` };
      if (t.shared && state === 'done' && t.state === 'claimed' && (t.agent === agent || t.also!.includes(agent))) { // done when every agent on the board said so; one absent for ABSENT_MS does not count (a human is never in s.agents)
        this.endClaimsFor(s, emit, agent, id);
        if (!t.doneBy!.includes(agent)) t.doneBy!.push(agent);
        if (!s.agents.every((a) => t.doneBy!.includes(a) || !!s.away?.[a] || isAbsent(s.seen?.[a], this.now()) || this.aside(s, a))) return { ok: true, task: t }; // one on another surface is not waited for
      } else if (t.state === 'claimed' && t.agent && t.agent !== agent) return { ok: false, reason: `task ${id} is held by ${t.agent} now (taken over or retaken): only the holder can finish it, not ${agent}` };
      else if (t.state !== 'claimed' || t.agent !== agent) return { ok: false, reason: `task ${id} is not claimed by ${agent} (it is ${t.state}${t.agent ? ', ' + t.agent : ''})` };
      if (state === 'done') this.endClaimsFor(s, emit, agent, id);
      t.state = state; t.reason = reason.slice(0, 200);
      this.settleJobs(s);
      if (state === 'done' && !t.shared) t.report = { by: agent, at: this.now(), built: cleanBuilt(built), ...(this.surface === HOME ? {} : { surface: this.surface }) };
      emit({ kind: 'task_' + state, task: id, agent, reason: t.reason });
      return { ok: true, task: t };
    });
  }

  /** A finished task that is not true now goes back to open (a restarted run found its units marked done from an earlier run). Shared tasks forget who finished. */
  async reopen(id: string, agent: string, reason: string): Promise<Res<{ task: Task }>> {
    return this.withLock((s, emit) => {
      this.touch(s, agent);
      const t = s.tasks.find((x) => x.id === id);
      if (!t) return { ok: false, reason: `no task ${id}` };
      if (t.state !== 'done') return { ok: false, reason: `task ${id} is ${t.state}, not done` };
      t.state = 'open'; t.reason = reason.slice(0, 200); delete t.agent; delete t.report; delete t.since;
      if (t.shared) { t.also = []; t.doneBy = []; }
      emit({ kind: 'task_reopened', task: id, agent, reason: t.reason });
      return { ok: true, task: t };
    });
  }

  /**
   * The team plays a later stage: every unit posted by the team, with its rechecks, that is not finished and not in keep (the unit texts of this stage
   * and the later ones) is over, held or not, so nobody claims it any more. It is done by nobody: no agent's word stands behind it. Jobs that are no
   * unit ("ID: title") stay, whoever posted them.
   */
  async closePast(agent: string, keep: string[], reason: string): Promise<string[]> {
    return this.withLock((s, emit) => {
      const ids = new Set(keep.map((k) => k.split(':')[0])), closed: string[] = [];
      for (const t of s.tasks) {
        const unit = /^(?:[a-z0-9][a-z0-9-]*: |recheck (\S+) #)/.exec(t.goal);
        if (t.by !== 'team' || t.state === 'done' || !unit || keep.includes(t.goal) || ids.has(unit[1] ?? '')) continue;
        for (const who of [t.agent, ...(t.also ?? [])]) if (who) this.endClaimsFor(s, emit, who, t.id);
        t.state = 'done'; t.reason = reason.slice(0, 200); delete t.agent; delete t.since;
        if (t.shared) { t.also = []; t.doneBy = []; }
        emit({ kind: 'task_closed', task: t.id, agent, reason: t.reason });
        closed.push(t.id);
      }
      return closed;
    });
  }

  // ----- area claims -----

  /** Claims a rectangle for an agent. Refused when it is not a finite rectangle, is larger than the limit, the agent holds
   *  too many claims, or it overlaps a live claim of anyone else (the reason names the owner). */
  async claimArea(agent: string, rect: Rect, purpose: string): Promise<Res<{ claim: Claim }>> {
    return this.withLock((s, emit) => {
      this.touch(s, agent);
      if (!rect || !finiteRect(rect)) return { ok: false, reason: 'the area needs four finite numbers x1, y1, x2, y2' };
      const r = rectOf({ x: rect.x1, y: rect.y1 }, { x: rect.x2, y: rect.y2 });
      if (r.x2 - r.x1 > this.maxSide || r.y2 - r.y1 > this.maxSide) {
        emit({ kind: 'claim_refused', agent, rect: r, why: 'too large' });
        return { ok: false, reason: `area ${fmt(r)} is larger than ${this.maxSide} by ${this.maxSide} tiles: claim only what you need` };
      }
      const mine = s.claims.filter((c) => c.owner === agent);
      if (mine.length >= this.maxClaims) {
        emit({ kind: 'claim_refused', agent, rect: r, why: 'too many' });
        return { ok: false, reason: `you hold ${mine.length} claims (${mine.map((c) => c.id).join(', ')}): release one first` };
      }
      const hit = s.claims.find((c) => c.owner !== agent && overlaps(c.rect, r));
      if (hit) {
        emit({ kind: 'claim_conflict', agent, rect: r, owner: hit.owner });
        return { ok: false, reason: `overlaps ${fmt(hit.rect)} claimed by ${hit.owner} for "${hit.purpose}"`, owner: hit.owner, rect: hit.rect };
      }
      const orders = (s.plans ?? []).filter(orderFor(agent)).map((p) => p.id);
      const made = orders.length ? orders : s.tasks.filter((t) => t.state === 'claimed' && t.agent === agent).map((t) => t.id);
      const c: Claim = { id: 'c' + ++s.seq, rect: r, owner: agent, purpose: purpose.slice(0, 80), expiresAt: this.now() + this.ttl, at: this.now(), usedAt: this.now(), ...(made.length ? { for: made } : {}) };
      s.claims.push(c);
      emit({ kind: 'claim_area', agent, claim: c.id, rect: r, purpose: c.purpose });
      return { ok: true, claim: c };
    });
  }

  /** Releases a claim or a task the agent holds (a task goes back to open). Nobody releases another's claim. */
  async release(agent: string, id: string): Promise<Res> {
    return this.withLock((s, emit) => {
      this.touch(s, agent);
      const c = s.claims.find((x) => x.id === id);
      if (c) {
        if (c.owner !== agent) return { ok: false, reason: `claim ${id} belongs to ${c.owner}` };
        s.claims = s.claims.filter((x) => x !== c);
        emit({ kind: 'claim_released', agent, claim: id });
        return { ok: true };
      }
      const t = s.tasks.find((x) => x.id === id);
      if (t) {
        if (t.state !== 'claimed' || t.agent !== agent) return { ok: false, reason: `task ${id} is not claimed by ${agent}` };
        t.state = 'open'; t.agent = undefined;
        emit({ kind: 'task_released', agent, task: id });
        return { ok: true };
      }
      return { ok: false, reason: `nothing called ${id}` };
    });
  }

  // ----- requests -----

  /** Asks the team for something short. At most MAX_OPEN_REQUESTS open per agent. */
  async request(from: string, text: string): Promise<Res<{ request: Request }>> {
    return this.withLock((s, emit) => {
      this.touch(s, from);
      if (s.requests.filter((r) => r.from === from && r.state === 'open' && this.now() - r.at < REQUEST_TTL_MS).length >= MAX_OPEN_REQUESTS) return { ok: false, reason: `you have ${MAX_OPEN_REQUESTS} open requests: close one first` };
      const r: Request = { id: 'r' + ++s.seq, from, text: String(text).slice(0, REQUEST_CHARS), state: 'open', at: this.now() };
      s.requests = s.requests.filter((o) => this.now() - o.at < REQUEST_KEEP_MS);
      s.requests.push(r);
      if (s.requests.length > MAX_MESSAGES) s.requests.splice(0, s.requests.length - MAX_MESSAGES);
      emit({ kind: 'request_open', agent: from, request: r.id, text: r.text });
      return { ok: true, request: r };
    });
  }

  /** Closes a request: the one who asked or the one who met it. */
  async meetRequest(id: string, agent: string): Promise<Res<{ request: Request }>> {
    return this.withLock((s, emit) => {
      this.touch(s, agent);
      const r = s.requests.find((x) => x.id === id);
      if (!r) return { ok: false, reason: `no request ${id}` };
      if (r.state === 'met') return { ok: false, reason: `request ${id} is met already` };
      r.state = 'met'; r.by = agent;
      emit({ kind: 'request_met', agent, request: id, from: r.from });
      return { ok: true, request: r };
    });
  }

  // ----- messages -----

  async message(from: string, to: string, text: string, tick: number | null = null, quiet = false): Promise<Msg> {
    if (to !== 'all') agentName(to);
    return this.withLock((s, emit) => {
      this.touch(s, from);
      return this.putMessage(s, emit, from, to, text, tick, quiet);
    });
  }

  private putMessage(s: State, emit: (e: Omit<BoardEvent, 'at'>) => void, from: string, to: string, text: string, tick: number | null = null, quiet = false): Msg {
    const m: Msg = { id: ++s.seq, from, to, text: String(text).slice(0, 500), tick, at: this.now(), ...(quiet ? { quiet } : {}) };
    s.messages.push(m);
    if (s.messages.length > MAX_MESSAGES) s.messages.splice(0, s.messages.length - MAX_MESSAGES);
    emit({ kind: 'message', agent: from, to, text: m.text, tick });
    return m;
  }

  // ----- reading -----

  /** What an agent needs: all live claims, open tasks and its own, messages to it or to all that are newer than `since`. */
  async list(agent: string, since = 0): Promise<{ tasks: Task[]; claims: Claim[]; messages: Msg[]; requests: Request[]; otherTasks: Partial<Record<TaskState, number>> }> {
    return this.view((s) => {
      const otherTasks: Partial<Record<TaskState, number>> = {};
      for (const t of s.tasks) if (t.state !== 'open' && t.agent !== agent) otherTasks[t.state] = (otherTasks[t.state] ?? 0) + 1;
      return {
        otherTasks,
        tasks: s.tasks.filter((t) => (t.state === 'open' || t.agent === agent) && (t.surface ?? HOME) === this.surface),
        claims: s.claims,
        requests: s.requests.filter((r) => r.state === 'open' && this.now() - r.at < REQUEST_TTL_MS),
        messages: s.messages.filter((m) => m.id > since && m.from !== agent && (m.to === 'all' || m.to === agent)).map((m) => fromElsewhere(m, this.surface)),
      };
    }, agent);
  }

  /** The live claims that keep this agent out: those check refuses. Only answers: no event, no activity. */
  async closedTo(agent: string): Promise<Rect[]> {
    return this.view((s) => s.claims.filter((c) => c.owner !== agent && !this.yields(s, agent, c, c.rect)).map((c) => c.rect));
  }

  /** May this agent change the world inside these rectangles (a point is a degenerate rectangle)? Refused when any touches a
   *  live claim of anyone else, or is not a finite rectangle. A refusal is counted. */
  async check(agent: string, rects: Rect[], action: string, o: { help?: Help; /** only answer: no event, no activity */ probe?: boolean } = {}): Promise<Res<{ owner?: undefined }>> {
    if (!rects.length || !rects.every(finiteRect)) return { ok: false, reason: `refused: ${action} needs a finite position`, owner: undefined };
    const judge = (s: State, emit: (e: Omit<BoardEvent, 'at'>) => void): Res<{ owner?: undefined }> => {
      if (!o.probe) { this.touch(s, agent); this.use(s, agent, rects); }
      for (const r of rects) {
        let hit: Claim | undefined;
        for (const c of s.claims.filter((c) => c.owner !== agent && overlaps(c.rect, r))) {
          // Cooperation: a teammate's claim lets additive help, hand gathering and a thing its holder asked for through.
          const h = !o.help ? undefined : o.help.additive ? { help: 'additive' } : o.help.natural ? { help: 'gather' }
            : o.help.item ? s.requests.filter((q) => q.state === 'open' && this.now() - q.at < REQUEST_TTL_MS && q.from === c.owner && asks(q.text, o.help!.item!)).map((q) => ({ help: 'request', request: q.id }))[0] : undefined;
          if (h) { if (!o.probe) emit({ kind: 'claim_help', agent, action, rect: r, owner: c.owner, ...h }); continue; }
          const why = this.yields(s, agent, c, r);
          if (!why) { hit ??= c; continue; }
          if (o.probe || c.told?.includes(agent)) continue;
          (c.told ??= []).push(agent);
          s.messages.push({ id: ++s.seq, from: agent, to: c.owner, tick: null, at: this.now(), quiet: true, text: `${agent} works inside your claimed area ${fmt(c.rect)} while you are away, ${why === 'order' ? "on the lead's order" : 'to rebuild what was destroyed there'}` });
          if (s.messages.length > MAX_MESSAGES) s.messages.splice(0, s.messages.length - MAX_MESSAGES);
          emit({ kind: 'claim_yield', agent, claim: c.id, owner: c.owner, why, rect: r });
        }
        if (!hit) continue;
        if (!o.probe) emit({ kind: 'violation_refused', agent, action, rect: r, owner: hit.owner });
        const tail = `Ask ${hit.owner} on the board (board_message or board_request) to help, or work at a spot outside ${fmt(hit.rect)}`;
        return { ok: false, reason: `refused: ${fmt(r)} is inside ${fmt(hit.rect)}, claimed by ${hit.owner} for "${hit.purpose}". ${tail}`, owner: hit.owner };
      }
      return { ok: true };
    };
    if (o.probe) return this.view((s) => judge(s, () => {}));
    // mostly nobody else's claim is touched and there is nothing to write down
    return this.withLock(judge, () => this.glance((s) => ((!this.lax && this.unused(s, agent, rects).length) || s.claims.some((c) => c.owner !== agent && rects.some((r) => overlaps(c.rect, r))) ? undefined : { ok: true }), agent));
  }

  /** Posts an agreed build (by a human through the command line, or by an agent). Past the poster's cap its oldest goes (in dropped); at MAX_PLANS general plans in all it is refused (another poster's plan is never dropped). */
  async addPlan(by: string, text: string, rect?: Rect): Promise<Res<{ plan: Plan; dropped?: string }>> {
    if (typeof text !== 'string' || !text.trim()) return { ok: false, reason: 'a plan needs a line of text' };
    if (rect && !finiteRect(rect)) return { ok: false, reason: 'the plan area needs four finite numbers' };
    const said = humanText(by, text);
    if (!said.ok) return said;
    return this.withLock((s, emit) => {
      if (!by.startsWith(HUMAN_PREFIX) && !s.agents.includes(by) && by !== 'lead') this.touch(s, by);
      const p: Plan = { id: 'p' + ++s.seq, by, text: said.text, ...(rect ? { rect: rectOf({ x: rect.x1, y: rect.y1 }, { x: rect.x2, y: rect.y2 }) } : {}), at: this.now() };
      Object.assign(p, this.orderedOn(s, p));
      const closed = (s.plans ?? []).filter((x) => x.closedAt !== undefined); // reported orders take no place
      const open = (s.plans ?? []).filter((x) => x.closedAt === undefined);
      const isOrder = orderOf(p) !== undefined;
      const mine = open.filter((x) => x.by === by && (orderOf(x) !== undefined) === isOrder);
      const dropped = mine.slice(0, Math.max(0, mine.length + 1 - (by.startsWith(HUMAN_PREFIX) ? MAX_HUMAN_PLANS : MAX_PLANS_PER_POSTER)));
      const rest = open.filter((x) => !dropped.includes(x));
      if (!isOrder && rest.filter((x) => orderOf(x) === undefined).length >= MAX_PLANS) return { ok: false, reason: `your plan ${JSON.stringify(headline(p.text))} was not posted: the board holds ${MAX_PLANS} plans already; remove one of yours or ask its poster` };
      keepGoal(s, p, this.now());
      s.plans = [...closed, ...rest, p].sort((a, b) => a.at - b.at || a.id.localeCompare(b.id, 'en', { numeric: true }));
      emit({ kind: 'plan_posted', agent: by, plan: p.id, text: p.text });
      const gone = dropped.map((x) => `${x.id} ${JSON.stringify(headline(x.text))}`).join(', ');
      return { ok: true, plan: p, ...(gone ? { dropped: `your oldest plan was removed to make room: ${gone}` } : {}) };
    });
  }

  /**
   * The command line's orders for an agent (NOW AGENT: text, in the order of work), or drawings (no agent). Without add they replace the
   * agent's open orders. One locked write; anything that would be cut off, dropped or refused changes nothing. alarms: while the agent has one
   * of these orders to do, it is called only to alarms in these areas (see barred).
   */
  async postHuman(by: string, agent: string | undefined, texts: string[], add = false, alarms: Rect[] = []): Promise<Res<{ posted: Plan[]; removed: string[] }>> {
    const bodies = texts.map((t) => (agent ? tidyLines(t) : t.replace(/\s+/g, ' ').trim())), limit = agent ? ORDER_CHARS : PLAN_CHARS;
    if (!bodies.length || bodies.some((b) => !b)) return { ok: false, reason: 'every order needs a line of text; nothing was changed' };
    const long = bodies.flatMap((b, i) => (b.length > limit ? [`text ${i + 1} is ${b.length} characters`] : []));
    if (long.length) return { ok: false, reason: `${long.join(', ')}; the limit is ${limit}; nothing was changed` };
    const lines = agent ? bodies.map((b) => `NOW ${agent}: ${b}`) : bodies;
    if (alarms.length && (!agent || !alarms.every(finiteRect))) return { ok: false, reason: 'alarm areas go with an order to an agent, four numbers each; nothing was changed' };
    if (!agent && lines.some((l) => /^NOW\b/.test(l))) return { ok: false, reason: 'a drawing does not start with NOW; nothing was changed' };
    return this.withLock((s, emit) => {
      const open = (s.plans ?? []).filter((x) => x.closedAt === undefined);
      const removed = agent && !add ? open.filter((x) => orderOf(x) === agent) : [];
      const kept = open.filter((x) => !removed.includes(x));
      const isOrder = agent !== undefined;
      const mine = kept.filter((x) => x.by === by && (orderOf(x) !== undefined) === isOrder).length + lines.length;
      if (mine > MAX_HUMAN_PLANS) return { ok: false, reason: `that makes ${mine} open ${isOrder ? 'orders' : 'drawings'} by ${by.replace(HUMAN_PREFIX, '')}, and the board keeps ${MAX_HUMAN_PLANS}: remove some (swarm play unorder ID); nothing was changed` };
      const general = kept.filter((x) => orderOf(x) === undefined).length + lines.length;
      if (!isOrder && general > MAX_PLANS) return { ok: false, reason: `the board holds ${MAX_PLANS} drawings and plans at most; nothing was changed` };
      const posted = lines.map((text): Plan => ({ id: 'p' + ++s.seq, by, text, at: this.now(), ...(alarms.length ? { alarms: alarms.map((r) => rectOf({ x: r.x1, y: r.y1 }, { x: r.x2, y: r.y2 })) } : {}) }));
      for (const p of posted) { Object.assign(p, this.orderedOn(s, p)); keepGoal(s, p, this.now()); }
      s.plans = [...(s.plans ?? []).filter((x) => !removed.includes(x)), ...posted];
      for (const x of removed) emit({ kind: 'plan_removed', agent: by, plan: x.id });
      for (const p of posted) emit({ kind: 'plan_posted', agent: by, plan: p.id, text: p.text });
      return { ok: true, posted, removed: removed.map((x) => x.id) };
    });
  }

  /** Changes a plan's text (and area when given). Its poster may; so may a human (the owner), through the command line. */
  async editPlan(by: string, id: string, text: string, rect?: Rect): Promise<Res<{ plan: Plan }>> {
    if (typeof text !== 'string' || !text.trim()) return { ok: false, reason: 'a plan needs a line of text' };
    if (rect && !finiteRect(rect)) return { ok: false, reason: 'the plan area needs four finite numbers' };
    const said = humanText(by, text);
    if (!said.ok) return said;
    return this.withLock((s, emit) => {
      const p = (s.plans ?? []).find((x) => x.id === id);
      if (!p) return { ok: false, reason: `no plan ${id}` };
      if (p.by !== by && !by.startsWith(HUMAN_PREFIX)) return { ok: false, reason: `plan ${id} is ${p.by.replace(HUMAN_PREFIX, '')}'s: only its poster or a human changes it` };
      p.text = p.by.startsWith(HUMAN_PREFIX) ? said.text : said.text.slice(0, PLAN_CHARS); // a human editing an agent's plan keeps it short
      if (rect) p.rect = rectOf({ x: rect.x1, y: rect.y1 }, { x: rect.x2, y: rect.y2 });
      delete p.reports; delete p.notes; delete p.short; delete p.needs; delete p.proposals; delete p.toldProposal; delete p.closedAt; delete p.began; // a changed order is a new one
      if (orderOf(p) !== undefined) { delete p.surface; Object.assign(p, this.orderedOn(s, p)); }
      keepGoal(s, p, this.now());
      emit({ kind: 'plan_edited', agent: by, plan: id, text: p.text });
      return { ok: true, plan: p };
    });
  }

  /** Removes a plan: its poster, or a human (the owner), through the command line. */
  async removePlan(by: string, id: string): Promise<Res<{ removed: string }>> {
    return this.withLock((s, emit) => {
      const p = (s.plans ?? []).find((x) => x.id === id);
      if (!p) return { ok: false, reason: `no plan ${id}` };
      if (p.by !== by && !by.startsWith(HUMAN_PREFIX)) return { ok: false, reason: `plan ${id} is ${p.by.replace(HUMAN_PREFIX, '')}'s: only its poster or a human removes it` };
      // Removing an order with reports that wait confirms them: they count as reported, and what was claimed for the order ends.
      for (const [agent, x] of p.closedAt === undefined ? Object.entries(p.proposals ?? {}) : []) {
        if (p.reports?.some((r) => r.by === agent)) continue;
        this.endClaimsFor(s, emit, agent, id);
        emit({ kind: 'order_reported', agent, plan: id, status: x.state === 'proposed-done' ? 'done' : 'failed', text: x.line });
      }
      s.plans = (s.plans ?? []).filter((x) => x.id !== id);
      emit({ kind: 'plan_removed', agent: by, plan: id });
      return { ok: true, removed: id };
    });
  }

  /** The owner's words from chat (owner-words.ts), under the lock and with the page of Nauvis open. order() posts a NOW order in the owner's name. */
  async ownerWords<T>(f: (s: WordState, order: PostOrder, now: number) => T): Promise<T> {
    return this.withLock((s, emit) => f(s, (from, agent, text) => {
      const p: Plan = { id: 'p' + ++s.seq, by: HUMAN_PREFIX + from, text: `NOW ${agent}: ${text}`, at: this.now() };
      Object.assign(p, this.orderedOn(s, p));
      keepGoal(s, p, p.at);
      s.plans = [...(s.plans ?? []), p];
      emit({ kind: 'plan_posted', agent: p.by, plan: p.id, text: p.text });
      return p.id;
    }, this.now()), undefined, HOME);
  }

  /** The owner's words as last written, without the lock. */
  wordsNow(): OwnerWord[] { return structuredClone(this.peeking().words ?? []); }
  /** The same with the orders and when each agent was last seen. */
  wordState(): WordState {
    const { seq = 0, agents = [], words, seen, away, where, surfaces, plans, combat } = this.peeking();
    return structuredClone({ seq, agents, words, seen, away, where, surfaces, plans, combat });
  }

  async plans(): Promise<Plan[]> { return this.view((s) => s.plans ?? []); }

  /** The research goal: the newest a human said. One given in an order is kept, so it outlives the order. */
  async researchGoal(): Promise<string | undefined> {
    return this.view((s) => researchGoal([...(s.plans ?? []), ...(s.goal ? [{ by: HUMAN_PREFIX, text: `research goal ${s.goal.name}`, at: s.goal.at }] : [])]));
  }

  /** True once per name: the caller then answers that there is no such technology. */
  async tellUnknownGoal(name: string): Promise<boolean> {
    return this.withLock((s) => { if (s.goalTold === name) return false; s.goalTold = name; return true; }, () => this.glance((s) => (s.goalTold === name ? false : undefined)));
  }

  /** The plans, read without the lock and without a write (the file is replaced whole), and parsed only when they changed: cheap enough to ask twice a second. */
  private peek(): Plan[] { return this.peeking().plans ?? []; }

  /** The file as last written (its root fields are those of Nauvis and the team). Shared by all reads: whoever hands something out copies it. */
  private peeking(): Partial<State> {
    const fields = this.file.fields();
    return fields ? stateOf(fields) as Partial<State> : {};
  }

  /** The plans as last written, without the lock and without a write (swarm play orders). */
  read(): Plan[] { return structuredClone(this.peek()); }

  /** What a human posted for this agent to do first: plans that begin with "NOW name:" (or "NOW:" for all). Only the command line posts as a human. */
  async orders(agent: string): Promise<Plan[]> {
    return structuredClone(this.peek().filter(orderFor(agent)));
  }

  /** Who posted each open NOW order of this agent (the name, without the prefix). */
  async orderPosters(agent: string): Promise<{ id: string; by: string }[]> {
    return (await this.orders(agent)).map((p) => ({ id: p.id, by: p.by.replace(HUMAN_PREFIX, '') }));
  }

  /** All NOW orders posted for this agent, also reported ones: one that is gone from here was withdrawn or changed. */
  async posted(agent: string): Promise<Plan[]> {
    return structuredClone(this.peek().filter((p) => { const to = orderOf(p); return to !== undefined && (!to || to === agent); }));
  }

  /**
   * An agent's word on a NOW order: done, or cannot be done, in one line. The order leaves that agent's prompt; it is closed when the named
   * agent reported it, or, for an order to all, when every agent active on the board (PRESENCE_MS) and not away from Nauvis did; with all of them away, when every active agent did.
   * seen: the number of its goal beside what the game showed (goal-check.ts checkOrder). Done below that number is not taken: the order stays open and the word becomes a note. A second
   * report that says why the goal is wrong or cannot be reached goes through, and so does one whose number nobody can read, both marked "not checked".
   * An order of the lead closes only on done with its number reached: every other report is kept on it as a proposal, the order stays open and the agent's, and the lead is told.
   */
  async report(id: string, agent: string, state: 'done' | 'failed', line: string, was?: string, seen?: NumberCheck): Promise<Res<{ plan: Plan; proposed?: true }>> {
    let said = String(line).replace(/\s+/g, ' ').trim().slice(0, NOTE_CHARS);
    if (!said) return { ok: false, reason: 'say in one line what was done, or why it cannot be done' };
    return this.withLock((s, emit) => {
      this.touch(s, agent);
      const p = (s.plans ?? []).find((x) => x.id === id);
      if (!p || !orderFor(agent)(p)) return { ok: false, reason: `${id} is no open NOW order of yours` };
      if (was !== undefined && p.text !== was) return { ok: false, reason: `${id} was changed meanwhile` };
      const check = state === 'done' ? seen : undefined, numbers = check?.numbers ? { planet: check.planet, frame: check.frame, numbers: check.numbers } : {};
      const add = (mark: string): string => `${said.slice(0, NOTE_CHARS - mark.length - 3)} [${mark}]`;
      if (check?.state === 'short' && !(p.short?.includes(agent) && NO_GOAL.test(said))) {
        this.setNeed(p, agent, undefined);
        p.short = [...new Set([...p.short ?? [], agent])];
        said = `${HOW_OUT} [still open: ${check.said}] ${said}`.slice(0, NOTE_CHARS);
        p.notes = [...(p.notes ?? []), { by: agent, at: this.now(), line: said }].slice(-MAX_NOTES);
        emit({ kind: 'order_noted', agent, plan: id, text: said, short: true, ...numbers });
        return { ok: false, reason: `${id} stays open: ${check.said}, so the goal is not reached yet. Your words are kept as a note. What holds it back now is your next work. ${HOW_OUT}` };
      }
      if (check) said = add(check.state === 'reached' ? check.said : `not checked: ${check.said}`);
      if (p.by === LEAD_ORDERS && check?.state !== 'reached') { this.propose(s, emit, p, agent, state, said); return { ok: true, plan: p, proposed: true }; }
      (p.reports ??= []).push({ by: agent, at: this.now(), state, line: said });
      this.setNeed(p, agent, undefined);
      if (state === 'done') this.endClaimsFor(s, emit, agent, id);
      const active = s.agents.filter((a) => a !== 'operator' && this.now() - (s.seen?.[a] ?? -Infinity) < PRESENCE_MS), atHome = active.filter((a) => !s.away?.[a]);
      const waiting = !orderOf(p) && (atHome.length ? atHome : active).some((a) => !p.reports!.some((r) => r.by === a));
      if (!waiting) p.closedAt = this.now();
      emit({ kind: 'order_reported', agent, plan: id, status: state, text: said, ...(check ? { checked: check.state === 'reached' } : {}), ...numbers });
      return { ok: true, plan: p };
    });
  }

  private propose(s: State, emit: (e: Omit<BoardEvent, 'at'>) => void, p: Plan, agent: string, state: 'done' | 'failed', line: string): void {
    const proposed = `proposed-${state}` as const, had = p.proposals?.[agent], now = this.now(), times = (had?.times ?? 0) + 1;
    const same = had?.state === proposed && had.line === line && now - had.at < TELL_LEAD_MS;
    (p.proposals ??= {})[agent] = same ? { ...had, times } : { state: proposed, line, at: now, times };
    if (same) return;
    emit({ kind: 'order_proposed', agent, plan: p.id, status: state, text: line });
    if (now - (p.toldProposal ?? -Infinity) < TELL_LEAD_MS) return;
    p.toldProposal = now;
    this.putMessage(s, emit, agent, 'lead', `Order ${p.id}: I report ${state === 'done' ? 'it done' : 'that it cannot be done'}, yours to confirm or decline: ${line}`);
  }

  /** The report of this agent that waits on the order for the lead. Without the lock. */
  proposal(id: string, agent: string): Proposal | undefined {
    const p = this.peek().find((x) => x.id === id)?.proposals?.[agent];
    return p && { ...p };
  }

  /**
   * A call of this agent that was answered ok, kept on the open orders it belongs to: the one its task is for, and any whose text speaks
   * of it (order-work.ts). A flight plan is also kept by platform. Nothing is closed by it.
   */
  async orderCall(agent: string, tool: string, input: Record<string, unknown>, result: Record<string, unknown>): Promise<void> {
    await this.raiseStalls();
    if (!acted(tool, input, result)) return;
    const platform = tool === 'platform_go' ? String(input.platform || result.platform || '') : '';
    if (!platform && !this.peek().some(orderFor(agent))) return;
    await this.withLock((s) => {
      this.touch(s, agent);
      const at = this.now(), args = argsOf(tool, input);
      if (platform) (s.shipPlans ??= {})[platform] = { at, plan: argsOf(tool, { ...input, platform: '' }) };
      for (const p of (s.plans ?? []).filter(orderFor(agent))) {
        if (s.orderNow?.[agent] !== p.id && !speaksOf(p.text, tool, input)) continue;
        (p.worked ??= {})[agent] = withCall(p.worked[agent] ?? [], { at, tool, args, ...(platform ? { platform } : {}) });
      }
    });
  }

  /** What platform_go or ship_status saw of a platform (ship-stall.ts). */
  async shipSeen(seen: Sighting, /** The agent whose call set the stops: the captain from now on. */ captain?: string): Promise<void> {
    await this.withLock((s) => {
      if (captain && seen.platform) (s.shipCaptains ??= {})[seen.platform] = captain;
      observe((s.shipStalls ??= {}), seen, this.now());
    });
  }

  /** Keeps the baseline of the wait for a ship; captain: starts it. */
  async shipWatched(seen: Seen, captain?: string): Promise<void> {
    if (!captain && !this.peeking().shipWatches?.[seen.platform]) return;
    await this.withLock((s) => { watch((s.shipWatches ??= {}), seen, this.now(), captain); });
  }

  /** The ships this agent waits for. */
  shipWaits(agent: string): Record<string, ShipWatch> {
    return Object.fromEntries(Object.entries(this.peeking().shipWatches ?? {}).filter(([, w]) => w.to === agent));
  }

  /** What the driver's look at the list of platforms showed: tells the captain what changed. A ship that moved on is not stalled. */
  async shipsMoved(seen: Seen[]): Promise<boolean> {
    let told = false;
    await this.withLock((s, emit) => {
      for (const ship of seen) {
        const before = s.shipWatches?.[ship.platform]?.at, m = moved((s.shipWatches ??= {}), ship, this.now());
        if (before && (ship.at ?? '') !== before) delete s.shipStalls?.[ship.platform];
        if (m) { this.putMessage(s, emit, 'ship-watch', m.to, m.text); told = true; }
      }
    });
    return told;
  }

  /** Tells each captain of a stall that is due. From the board's memory only; the sender is no agent, so the captain sees it whoever's call raised it. */
  async raiseStalls(): Promise<void> {
    if (!anyDue(this.peeking().shipStalls ?? {}, this.now())) return;
    await this.withLock((s, emit) => {
      for (const m of raise(s.shipStalls ?? {}, (p) => s.shipCaptains?.[p], this.now())) this.putMessage(s, emit, 'ship-watch', m.to, m.text);
    });
  }

  /** ship_wait changed a wait condition of this platform: platform_go does not write over it unasked. */
  async tuneShip(agent: string, platform: string): Promise<void> {
    await this.withLock((s) => { this.touch(s, agent); (s.shipTuned ??= {})[platform] = { at: this.now(), by: agent }; });
  }

  /** platform_go wrote the schedule of this platform. */
  async untuneShip(platform: string): Promise<void> {
    await this.withLock((s) => { delete s.shipTuned?.[platform]; });
  }

  /** Who tuned it and when; without the lock. */
  tunedShip(platform: string): { at: number; by: string } | undefined {
    return this.peeking().shipTuned?.[platform];
  }

  /** What a task for this order is told of the calls made on it before (order-work.ts). Without the lock. */
  workedNote(id: string, agent: string): string | undefined {
    const { plans = [], shipPlans = {} } = this.peeking(), p = plans.find((x) => x.id === id);
    return p && workedLine(p, agent, plans.filter((x) => orderOf(x) !== undefined && x.closedAt === undefined && !x.reports?.length), shipPlans);
  }

  /** A line on an open order of this agent; the order stays open. The last MAX_NOTES are kept. */
  async note(id: string, agent: string, line: string, was?: string, /** What the order waits for now (needs.ts needRule). */ needs?: NeedRule, /** The order's task ended as blocked: the lead is told. */ blocked = false): Promise<Res> {
    const said = String(line).replace(/\s+/g, ' ').trim().slice(0, NOTE_CHARS);
    return this.withLock((s, emit) => {
      this.touch(s, agent);
      const p = (s.plans ?? []).find((x) => x.id === id);
      if (!p || !orderFor(agent)(p)) return { ok: false, reason: `${id} is no open NOW order of yours` };
      if (was !== undefined && p.text !== was) return { ok: false, reason: `${id} was changed meanwhile` };
      let told = false;
      if (needs) {
        const { need, tell } = needs(needOf(p, agent), this.now());
        told = !!tell;
        this.setNeed(p, agent, need);
        if (need) emit({ kind: 'order_waits', agent, plan: id, waits_for: need.what, times: need.times });
        if (tell) this.putMessage(s, emit, agent, 'all', tell);
      }
      if (p.notes?.some((n) => n.by === agent && n.line === said)) return { ok: true };
      p.notes = [...(p.notes ?? []), { by: agent, at: this.now(), line: said }].slice(-MAX_NOTES);
      emit({ kind: 'order_noted', agent, plan: id, text: said });
      // To the lead alone: a message to all would be read by the others. Where the need is told to all (tell), that is the word to the lead.
      if (blocked && !told && this.now() - (p.toldLead ?? -Infinity) >= TELL_LEAD_MS) { p.toldLead = this.now(); this.putMessage(s, emit, agent, 'lead', `Order ${id} is blocked: ${said}`); }
      return { ok: true };
    });
  }

  private setNeed(p: Plan, agent: string, need: Need | undefined): void {
    const { [agent]: _, ...others } = p.needs ?? {}, all = need ? { ...others, [agent]: need } : others;
    if (Object.keys(all).length) p.needs = all; else delete p.needs;
  }

  /** What this order waits for by the last task this agent had for it. Without the lock. */
  need(id: string, agent: string): Need | undefined {
    const p = this.peek().find((x) => x.id === id);
    return p && structuredClone(needOf(p, agent));
  }

  /** The task made for this order ended with finish_task: "done" reports the order, unless the reason says part of it is not; else it stays open with a note. `was` is the text the task had: a changed order is left alone. */
  async orderTaskEnded(id: string, agent: string, claim: FinishClaim, was?: string, needs?: NeedRule, /** The number of its goal now (goal-check.ts), asked only for a report. */ seen?: () => Promise<NumberCheck | undefined>): Promise<Res> {
    const notDone = NOT_DONE.test(claim.reason.replace(RESOLVED, ''));
    if (claim.status !== 'done' || (notDone && !NO_GOAL.test(claim.reason))) return this.note(id, agent, claim.reason, was, needs, claim.status === 'blocked');
    let check: NumberCheck | undefined;
    try { check = await seen?.(); } catch { return this.note(id, agent, claim.reason, was, needs); } // could not look now: nothing closes unseen
    // "the goal cannot be reached" uses words of NOT_DONE: with a number that is short, or was, report() decides, as for board_done.
    if (notDone && !(check && (check.state === 'short' || this.peek().find((p) => p.id === id)?.short?.includes(agent)))) return this.note(id, agent, claim.reason, was, needs);
    return this.report(id, agent, 'done', claim.reason, was, check);
  }

  /** The board's clock (ms). */
  time(): number { return this.now(); }

  /** Logs what the hands did or refused (a touch of another's build, the refusal cap), so it can be counted from events.jsonl. when: of the act (ms), for a note that may be written later. */
  async noted(agent: string, kind: string, fields: Record<string, unknown>, when?: number): Promise<void> {
    await this.withLock((s, emit) => {
      this.touch(s, agent);
      emit({ kind, agent, ...fields });
      const { act, entity, x, y } = fields;
      if (kind !== 'touch' || !REMOVING_ACTS.includes(String(act)) || typeof entity !== 'string' || typeof x !== 'number' || typeof y !== 'number') return;
      const at = when ?? this.now();
      dropWork(s.works, { x, y }, at);
      s.removals = [...(s.removals ?? []), { by: agent, name: entity, x, y, at }].slice(-MAX_REMOVALS);
      s.fuelFacts = s.fuelFacts?.filter((f) => f.name !== entity || Math.hypot(f.x - x, f.y - y) >= 0.5);
      if (/turret$/.test(entity)) s.lasers = s.lasers?.filter((l) => near(l, { x, y }) >= 0.5 || l.at > at); // taken up on purpose: neither one that works nor one lost (guarded)
      if (entity === 'boiler') forgetBoilerLooks(s, [{ x, y }]);
    });
  }

  /** The machines teammates took down (not this agent's own acts). */
  async removals(agent: string): Promise<Removal[]> {
    return this.view((s) => (s.removals ?? []).filter((r) => r.by !== agent));
  }

  /**
   * The list of destroyed things, read and changed under the board's lock (losses.ts holds the rules). read: the caller changes nothing. It gets
   * the same from a copy of its own, nothing is written and nobody waits.
   */
  async losses<T>(agent: string, f: (book: LossBook & Crew) => T, o: { read?: boolean } = {}): Promise<T> {
    const judge = (s: State): T => {
      const now = this.now();
      const book: LossBook = { now, list: s.losses ?? [], ways: s.longWays, hot: s.hot ?? [], removals: s.removals ?? [], turrets: s.turrets ?? [], lasers: s.lasers ?? [], assault: (s.assault ?? []).filter((t) => now <= (t.until ?? Infinity)), anchors: [...(s.fuelFacts ?? []), ...(s.stocks ?? [])], absent: (n) => isAbsent(s.seen?.[n], now), foreign: (n, p) => (this.zoneOf(s, p) ?? n) !== n,
        works: [...Object.keys(s.works ?? {}).map((t) => ({ name: t.slice(0, t.indexOf('@')), ...spotOf(t) })), ...(s.fuelFacts ?? []).filter((f) => f.status === 'working').map(({ name, x, y }) => ({ name, x, y }))],
        ordered: (n, p) => (s.plans ?? []).some((o) => orderFor(n)(o) && this.planHere(o) && placesOf(o).some((q) => distTo(q, p) <= ORDER_PLACE_TILES)) };
      const outages = Object.values(s.power ?? {}).filter((p) => p.out).map((p) => p.outTick ?? p.read ?? 0); // as in guns()
      if (outages.length) book.outage = Math.max(...outages);
      lapse(book.list, now, (n) => { const w = s.where?.[n]; return w && now - w.at <= POSITION_FRESH_MS ? w : undefined; });
      s.losses = book.list;
      this.leaveBare(s);
      const out = f(Object.assign(book, { who: this.workers(s) }));
      s.losses = book.list; s.hot = book.hot; s.assault = book.assault;
      if (book.ways) s.longWays = book.ways;
      if (s.strikes) wakeStrikes(s.strikes, book.list);
      this.leaveBare(s);
      forgetBoilerLooks(s, book.list.filter((l) => !l.done && l.name === 'boiler'));
      return out;
    };
    return this.withLock((s) => { this.touch(s, agent); return judge(s); }, () => { const r = o.read && this.glance((s) => ({ of: judge(s) }), agent, true); return r ? { out: r.out.of } : undefined; });
  }

  /** Its latest order of the lead or an owner is under ORDER_HELD_MS old, reported or not. Kept: a reported order leaves the board sooner. */
  private orderedLately(s: State, name: string): boolean {
    const at = Math.max(s.orderedAt?.[name] ?? -Infinity, ...(s.plans ?? []).filter((p) => { const to = orderOf(p); return to === '' || to === name; }).map((p) => p.at));
    if (Number.isFinite(at)) (s.orderedAt ??= {})[name] = at;
    return this.now() - at < ORDER_HELD_MS;
  }

  /** Who is alive and seen lately, for a broken line that somebody has to mend at once (losses-line.ts). */
  private workers(s: State): Worker[] {
    const now = this.now();
    return Object.entries(s.where ?? {}).filter(([n, w]) => w.alive && now - w.at <= POSITION_FRESH_MS && !isAbsent(s.seen?.[n], now)).map(([name, w]) => ({
      name, x: w.x, y: w.y, busy: !!w.busy, fighting: w.fightingAt !== undefined && now - w.fightingAt < ANSWERED_MS,
      ...(w.gun === undefined || w.magazines === undefined ? {} : { arms: { gun: w.gun, magazines: w.magazines } }),
      role: this.onRole(s, name),
      holds: this.orderedLately(s, name) || (s.plans ?? []).some((p) => orderFor(name)(p) && urgentOrder(`${p.id}: ${p.text}`)),
      named: (s.plans ?? []).flatMap((p) => (orderFor(name)(p) && this.planHere(p) ? placesOf(p).map((q) => ({ x: (q.x1 + q.x2) / 2, y: (q.y1 + q.y2) / 2 })) : [])),
      urgent: this.onRole(s, name) || (s.plans ?? []).some((p) => orderFor(name)(p) && urgentOrder(`${p.id}: ${p.text}`) && (p.began?.[name] === undefined || (s.orderNow?.[name] === p.id && now - p.began[name]! < URGENT_HOLD_MS))),
      attacks: (s.attacks ?? []).filter((a) => (a.by === name || a.helper === name) && !isOver(a, now) && now - (a.hitLast ?? a.at) < LIVE_MS).map((a) => ({ x: a.x, y: a.y })),
    }));
  }

  /** The laser strikes on this surface and the spots of assaults, read and changed under the board's lock (strike-note.ts holds the rules). */
  async strikes<T>(agent: string, f: (book: StrikeBook, tell: (kind: string, fields: Record<string, unknown>) => void) => T): Promise<T> {
    return this.withLock((s, emit) => {
      this.touch(s, agent);
      const book: StrikeBook = { list: s.strikes ?? [], assault: s.assault ?? [], now: this.now() };
      const out = f(book, (kind, fields) => emit({ kind, agent, ...fields }));
      if (book.list.length) s.strikes = book.list; else delete s.strikes;
      if (book.assault.length) s.assault = book.assault.slice(-MAX_ASSAULT);
      return out;
    });
  }

  /** Whether any strike that may have ghosts is noted on this surface: asked before every step, without the lock and without a write. */
  strikesNoted(): boolean {
    const s = this.peeking(), page = this.surface === HOME ? s : s.surfaces?.[this.surface] as Partial<State> | undefined;
    return !!page?.strikes?.some((n) => n.asleep === undefined);
  }

  /** A turret an assault put down (clear_nest, tank_nest): it is no loss when it falls. */
  async assaultTurret(agent: string, p: { x: number; y: number }): Promise<void> {
    await this.withLock((s) => {
      this.touch(s, agent);
      s.assault = [...(s.assault ?? []), { x: p.x, y: p.y }].slice(-MAX_ASSAULT);
    });
  }

  /** The turret there was picked up again: a later loss at that place is one. */
  async assaultPickedUp(agent: string, p: { x: number; y: number }): Promise<void> {
    await this.withLock((s) => {
      this.touch(s, agent);
      s.assault = (s.assault ?? []).filter((t) => Math.hypot(t.x - p.x, t.y - p.y) >= 0.5);
    });
  }

  /** The assault ended: its spots count for the alerts still showing, then no more. */
  async assaultOver(agent: string, spots: { x: number; y: number }[]): Promise<void> {
    await this.withLock((s) => {
      this.touch(s, agent);
      for (const t of s.assault ?? []) if (spots.some((p) => Math.hypot(t.x - p.x, t.y - p.y) < 0.5)) t.until = this.now() + ALERT_MS;
    });
  }

  /** Takes entries off the list of destroyed things by place; returns how many. They stay marked, so a late alert adds nothing. */
  async dropLosses(agent: string, at: { x: number; y: number; radius: number; reason: string }): Promise<number> {
    return this.withLock((s, emit) => {
      this.touch(s, agent);
      const gone = (s.losses ?? []).filter((l) => !l.done && Math.hypot(l.x - at.x, l.y - at.y) <= at.radius);
      for (const l of gone) { l.done = true; delete l.by; }
      if (gone.length) emit({ kind: 'losses_dropped', agent, x: at.x, y: at.y, radius: at.radius, count: gone.length, reason: at.reason.slice(0, 200) });
      return gone.length;
    });
  }

  /** Ghosts taken off the map on purpose: their losses are closed, and an alert read late adds none of them. Returns how many open losses that closed. */
  async ghostsRemoved(agent: string, ghosts: { name: string; x: number; y: number }[], tick: number): Promise<number> {
    return this.withLock((s, emit) => {
      this.touch(s, agent);
      let closed = 0;
      for (const g of ghosts) {
        const l = (s.losses ?? []).find((o) => o.name === g.name && Math.hypot(o.x - g.x, o.y - g.y) < 0.5);
        if (l && !l.done) { closed++; l.done = true; l.closed = 'its ghost was removed'; delete l.by; }
        if (l) l.tick = Math.max(l.tick, tick);
        else (s.losses ??= []).push({ name: g.name, x: g.x, y: g.y, kind: g.name, tick, at: this.now(), done: true, closed: 'its ghost was removed' });
      }
      if (s.losses) s.losses = trimLosses(s.losses);
      if (ghosts.length) emit({ kind: 'ghosts_removed', agent, x: ghosts[0]!.x, y: ghosts[0]!.y, count: ghosts.length, losses: closed });
      return closed;
    });
  }

  /** The team's stocks of defence items, read and changed under the board's lock (stocks.ts holds the rules). */
  async chests(agent: string, merge: (list: Chest[]) => Chest[]): Promise<Chest[]> {
    return this.withLock((s) => { this.touch(s, agent); return (s.chests = merge(s.chests ?? [])); });
  }

  /** What the team saw inside its chests on Nauvis, where the labs are, from whatever surface this is asked. Read only. */
  homeChests(): Chest[] { return structuredClone(this.peeking().chests ?? []); }

  /** What is made on every surface and the goals that rest at a place, changed under the board's lock (planets.ts holds the rules). */
  async planets(change: (p: Planets) => void): Promise<Planets> {
    return this.withLock((s) => { const p = s.planets ?? {}; change(p); if (Object.keys(p).length) s.planets = p; return p; });
  }

  /** The bodies of dead players the team knows of, on every surface (bodies.ts holds the rules). */
  async bodies(agent: string, merge: (list: DeadBody[]) => DeadBody[]): Promise<DeadBody[]> {
    return this.withLock((s) => { this.touch(s, agent); return (s.bodies = merge(s.bodies ?? [])); });
  }

  async stocks<T>(agent: string, f: (book: StockBook) => T): Promise<T> {
    return this.withLock((s) => {
      this.touch(s, agent);
      const book: StockBook = { list: s.stocks ?? [], hot: s.hot ?? [] };
      const out = f(book);
      s.stocks = book.list;
      return out;
    });
  }

  /** This agent's judgement of one unit of a shared goal, as of now. */
  async setVerdict(agent: string, unit: string, done: boolean): Promise<void> {
    await this.withLock((s) => {
      this.touch(s, agent);
      s.verdicts = [...(s.verdicts ?? []).filter((v) => !(v.agent === agent && v.unit === unit)), { agent, unit, done, at: this.now() }];
    });
  }

  /** Takes these machines for a fuel round of at most forMs; returns the keys that are this agent's now (a teammate holds the others). A lapsed claim is free: activity does not extend it. */
  async claimFuel(agent: string, keys: string[], forMs: number): Promise<string[]> {
    return this.withLock((s) => {
      this.touch(s, agent);
      const claims = Object.fromEntries(Object.entries(s.fuelClaims ?? {}).filter(([, c]) => c.until > this.now()));
      const mine = keys.filter((k) => (claims[k]?.by ?? agent) === agent);
      for (const k of mine) claims[k] = { by: agent, until: this.now() + forMs };
      s.fuelClaims = claims;
      return mine;
    });
  }

  /** Takes the research job for forMs; the holder may set the time anew (nothing to start: longer). False: a teammate's time is running. */
  async claimResearch(agent: string, forMs: number): Promise<boolean> {
    return this.withLock((s) => {
      this.touch(s, agent);
      const c = s.researchJob;
      if (c && c.by !== agent && c.until > this.now()) return false;
      s.researchJob = { by: agent, until: this.now() + forMs };
      return true;
    });
  }

  /** The team's record of switching research topics (research-duty.ts): a small file of its own, so the board is not read for it. */
  async researchRecord<T>(f: (r: Switch) => T): Promise<T> {
    const file = path.join(this.dir, 'research.json');
    const take = () => takeLock(path.join(this.dir, 'research.lock'), { timeoutMs: this.lockWait, what: 'the research record', retryMs: QUICK_RETRY_MS });
    let release: () => void;
    try { release = await take(); } catch (first) { release = await once(take, first, "The team's research record is busy: others were using it all the time. This was not written in it."); }
    try {
      const r: Switch = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
      const out = f(r);
      const tmp = file + '.' + process.pid + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(r));
      fs.renameSync(tmp, file);
      return out;
    } finally {
      release();
      writeLate(this);
    }
  }

  /** Notes what holds research back (undefined: nothing does). True when it was not said for againMs: the caller says it now. */
  async holdPack(agent: string, held: { pack: string; line: string; packs?: string[] } | undefined, againMs: number): Promise<boolean> {
    return this.withLock((s) => {
      this.touch(s, agent);
      if (!held) { delete s.packHold; return false; }
      const due = !s.packHold || this.now() - s.packHold.said >= againMs;
      s.packHold = { ...held, at: this.now(), said: due ? this.now() : s.packHold!.said };
      return due;
    });
  }

  /** The pack that holds research back, as noted within freshMs. */
  async packHold(freshMs: number): Promise<{ pack: string; line: string; packs?: string[] } | undefined> {
    return this.view((s) => (s.packHold && this.now() - s.packHold.at <= freshMs ? { pack: s.packHold.pack, line: s.packHold.line, packs: s.packHold.packs } : undefined));
  }

  async holdResearch(names: string[], forMs: number): Promise<void> {
    await this.withLock((s) => { for (const n of names) (s.researchNames ??= {})[n] = this.now() + forMs; });
  }

  async heldResearch(): Promise<string[]> {
    return this.view((s) => Object.entries(s.researchNames ?? {}).filter(([, until]) => until > this.now()).map(([n]) => n));
  }

  /** The round is over: this agent's machine claims go, and what it saw of the machines it visited is noted. */
  async endFuel(agent: string, facts: FuelFact[]): Promise<void> {
    await this.withLock((s) => {
      this.touch(s, agent);
      s.fuelClaims = Object.fromEntries(Object.entries(s.fuelClaims ?? {}).filter(([, c]) => c.by !== agent));
      const told = new Set(facts.map((f) => f.key));
      s.fuelFacts = [...(s.fuelFacts ?? []).filter((f) => !told.has(f.key)), ...facts.map((f) => ({ ...f, by: agent }))].slice(-MAX_FUEL_FACTS);
    });
  }

  /** Where the other living agents with a fresh position are. */
  async teamPlaces(agent: string): Promise<Pos[]> {
    return this.view((s) => Object.entries(s.where ?? {}).filter(([n, w]) => n !== agent && w.alive && this.now() - w.at <= POSITION_FRESH_MS).map(([, w]) => ({ x: w.x, y: w.y })));
  }

  /**
   * Notes what a look at a boiler saw, since when every look found it fed (3 coal or more), and when it last held more than the look before
   * (rose). An older look than the noted one is dropped. Returns its dry or low line on the board, if one stands from before the look; ended: it
   * says dry, and the boiler has fuel again.
   */
  async boilerLook(position: Pos, coal: number, tick: number): Promise<{ text: string; ended: boolean } | undefined> {
    return this.withLock((s) => {
      const all = (s.boilerLooks ??= {}), key = `${position.x},${position.y}`, was = all[key];
      if (was && was.tick > tick && was.tick - tick < 3600) return undefined; // further ahead: a game left for an older save
      const since = coal < 3 ? undefined : was && was.tick <= tick ? (was.fedSince ?? tick) : tick;
      const more = coal > (was?.coal ?? 0), rose = more && was ? tick : was?.rose;
      all[key] = { position, coal, tick, ...(since !== undefined ? { fedSince: since } : {}), ...(rose !== undefined ? { rose } : {}) };
      const line = s.messages.findLast((m) => this.ofBoiler(m, key) && !m.text.startsWith('boiler-fed') && (m.tick ?? 0) <= tick);
      return line && { text: line.text, ended: more && line.text.startsWith('boiler-dry') };
    });
  }

  /** A line of boilerLine about the boiler at this place of this surface. */
  private ofBoiler(m: Msg, key: string): boolean { return (m.surface ?? HOME) === this.surface && /^boiler-(dry|low|fed) /.test(m.text) && m.text.split(':')[0]!.endsWith(` ${key}`); }

  /**
   * Says how a boiler stands (boiler-dry, -low, -fed): the one line there is of it, in place of what was said before.
   * told: that line says it already: nothing is said, and the agent that said it is returned.
   */
  async boilerLine(agent: string, what: 'dry' | 'low' | 'fed', position: Pos, text: string, tick: number, told?: (m: Msg) => boolean): Promise<string | undefined> {
    const key = `${position.x},${position.y}`, of = (m: Msg) => this.ofBoiler(m, key);
    const by = await this.withLock((s) => {
      const said = told && s.messages.findLast((m) => of(m) && told(m));
      if (!said) s.messages = s.messages.filter((m) => !of(m));
      return said?.from;
    });
    if (by === undefined) await this.message(agent, 'all', `boiler-${what} ${key}: ${text}`, tick);
    return by;
  }

  /** The team's last looks; one ahead of the game's clock comes from a game left for an older save and is dropped. */
  async boilerLooks(tick: number): Promise<{ position: Pos; coal: number; tick: number; fedSince?: number; rose?: number }[]> {
    return this.view((s) => Object.values(s.boilerLooks ?? {}).filter((l) => l.tick <= tick));
  }

  /** Whether a look at this network is due for the team; true takes it (nobody else looks for POWER_LOOK_TICKS). */
  async powerDue(net: number, tick: number): Promise<boolean> {
    return this.withLock((s) => {
      const p = ((s.power ??= {})[net] ??= {});
      if (p.looked !== undefined && Math.abs(tick - p.looked) < POWER_LOOK_TICKS) return false;
      p.looked = tick;
      return true;
    }, () => this.glance((s) => { const at = s.power?.[net]?.looked; return at !== undefined && Math.abs(tick - at) < POWER_LOOK_TICKS ? false : undefined; }));
  }

  /** What a look showed: a short network opens its alarm (once per POWER_ALARM_TICKS), a fed one closes it. */
  async powerSeen(net: number, short: boolean, boilers: Pos[], tick: number, satisfaction?: number, pole?: Pos): Promise<void> {
    await this.withLock((s) => {
      const p = ((s.power ??= {})[net] ??= {});
      p.read = tick;
      if (pole) p.pole = { x: pole.x, y: pole.y };
      const known = p.fed !== undefined && (satisfaction === undefined || satisfaction >= p.fed - POWER_WORSE); // at its limit, and said
      if (short && satisfaction !== undefined && satisfaction <= NO_POWER) p.dead = true;
      else delete p.dead;
      if (short) { p.out = true; p.outTick = Math.min(p.outTick ?? tick, tick); } // an older save goes back in time
      else {
        if (p.out) delete (s as ShortageBox).outageTold;
        delete p.out;
        delete p.outTick;
        delete p.fed; // the next shortage is a new one
      }
      if (!short || known) delete p.alarm;
      else if (p.alarm) Object.assign(p.alarm, { satisfaction }, boilers.length ? { boilers } : {});
      else if (p.sent === undefined || Math.abs(tick - p.sent) >= POWER_ALARM_TICKS) p.alarm = { since: tick, boilers, satisfaction, bids: {} };
    });
  }

  /** Whether the power plants of this planet are to be looked at: once per PLANT_LOOK_TICKS for the whole team, whatever network. True takes it.
   * A network known as an outpost (plantSeen) waits as long by itself. */
  async plantDue(planet: string, tick: number, net?: number): Promise<boolean> {
    const fresh = (p?: PlantNote) => [p?.looked, p?.away?.[net ?? -1]?.looked].some((at) => at !== undefined && Math.abs(tick - at) < PLANT_LOOK_TICKS);
    return this.withLock((s) => {
      const p = ((s.plants ??= {})[planet] ??= {});
      if (fresh(p)) return false;
      p.looked = tick;
      return true;
    }, () => this.glance((s) => (fresh(s.plants?.[planet]) ? false : undefined)));
  }

  /**
   * What a look at the plants of a planet showed (stands: how many of each kind of part stand; power, waste: there is something to say of it), and
   * what of it is to be told, which counts as told. Parts: STAND or more on two looks in a row, once until it is over (fewer on two looks in a row).
   * power (a forecast), short (power that is short now; the line is told as power) and waste (with its megawatts): once a game day each.
   * outpost (the network): a look with none of the planet's turbines or engines. It gives the planet's slot back, and only its own 'short now' is told,
   * once a game day for that network.
   */
  async plantSeen(planet: string, tick: number, day: number, seen: { stands: Record<string, number>; power: boolean; short?: boolean; waste: boolean; outpost?: number }): Promise<{ stands: string[]; over: string[]; power: boolean; waste: boolean }> {
    return this.withLock((s) => {
      const p = ((s.plants ??= {})[planet] ??= {}), all = (p.stands ??= {}), tell = { stands: [] as string[], over: [] as string[], power: false, waste: false };
      if (seen.outpost !== undefined) {
        const o = ((p.away ??= {})[seen.outpost] ??= {});
        if (p.looked === tick) delete p.looked;
        o.looked = tick;
        if (seen.power && seen.short && (o.told === undefined || Math.abs(tick - o.told) >= day)) { tell.power = true; o.told = tick; }
        return tell;
      }
      for (const k of new Set([...Object.keys(all), ...Object.keys(seen.stands)])) {
        const many = (seen.stands[k] ?? 0) >= STAND, was = all[k];
        if (many && !was) all[k] = {};
        else if (many) { delete was!.fewer; if (!was!.told) { was!.told = true; tell.stands.push(k); } }
        else if (was?.told && !was.fewer) was.fewer = true;
        else { if (was?.told) tell.over.push(k); delete all[k]; }
      }
      const due = (what: 'power' | 'short' | 'waste') => { const at = p.told?.[what]; return at === undefined || Math.abs(tick - at) >= day; };
      const kind = seen.short ? 'short' : 'power';
      if (seen.power && due(kind)) { tell.power = true; (p.told ??= {})[kind] = tick; }
      if (seen.waste && due('waste')) { tell.waste = true; (p.told ??= {}).waste = tick; }
      return tell;
    });
  }

  /** The first open alarm, if one is. */
  async powerAlarm(): Promise<{ net: number; boilers: Pos[]; satisfaction?: number } | undefined> {
    return this.view((s) => {
      const open = Object.entries(s.power ?? {}).find(([, p]) => p.alarm);
      return open && { net: Number(open[0]), boilers: open[1].alarm!.boilers, satisfaction: open[1].alarm!.satisfaction };
    });
  }

  /** This agent offers itself; true: it is the one to go (the nearest with coal, else the nearest) and the alarm is closed. */
  async powerTake(agent: string, net: number, offer: { coal: boolean; dist: number }, tick: number): Promise<boolean> {
    return this.withLock((s) => {
      const p = s.power?.[net], a = p?.alarm;
      if (!p || !a) return false;
      a.bids[agent] = { ...offer, tick };
      if (tick - a.since < POWER_BID_TICKS) return false;
      const best = Object.entries(a.bids).filter(([, b]) => Math.abs(tick - b.tick) <= POWER_OFFER_TICKS)
        .sort(([, x], [, y]) => Number(y.coal) - Number(x.coal) || x.dist - y.dist)[0];
      if (best?.[0] !== agent) return false;
      delete p.alarm;
      p.sent = tick;
      return true;
    });
  }

  /** How the boiler round of an alarm ended; true: tell the team. All fed is told once, a failed round not while it is tried again. */
  async powerDone(net: number, found: 'dry' | 'fed' | 'failed', tick: number, boilers: Pos[], satisfaction?: number): Promise<boolean> {
    return this.withLock((s) => {
      const p = ((s.power ??= {})[net] ??= {});
      if (found === 'failed' && (p.fails = (p.fails ?? 0) + 1) < POWER_TRIES) {
        delete p.sent;
        p.alarm = { since: tick, boilers, satisfaction, bids: {} };
        return false;
      }
      delete p.fails;
      if (found === 'failed') return true;
      const first = p.fed === undefined;
      if (found === 'dry') delete p.fed;
      else p.fed = satisfaction ?? 1;
      return found === 'dry' || first;
    });
  }

  /** The machine facts teammates noted (not this agent's own). */
  /** Reads and changes the team's power shortage record under the lock (the rules are in upkeep.ts). */
  async shortage<T>(f: (box: ShortageBox) => T): Promise<T> {
    return this.withLock((s) => f(s as State & ShortageBox));
  }

  async teamFuel(agent: string, tick = Infinity): Promise<FuelFact[]> {
    // notes ahead of the game's clock come from a game that was left for an older save: they go
    return this.withLock((s) => (s.fuelFacts = (s.fuelFacts ?? []).filter((f) => f.tick <= tick)).filter((f) => f.by !== agent),
      () => this.glance((s) => (s.fuelFacts?.some((f) => f.tick > tick) ? undefined : (s.fuelFacts ?? []).filter((f) => f.by !== agent))));
  }

  /** When this agent last did anything on the board (ms, board clock); undefined on a board from before this was kept. */
  async lastSeen(agent: string): Promise<number | undefined> {
    return this.view((s) => s.seen?.[agent]);
  }

  /** When each agent last did anything on the board (ms, board clock). */
  async seenAll(): Promise<Record<string, number>> {
    return this.view((s) => ({ ...(s.seen ?? {}) }));
  }

  /** The verdicts that are fresh (at most VERDICT_TTL_MS old). */
  async freshVerdicts(): Promise<Verdict[]> {
    return this.view((s) => (s.verdicts ?? []).filter((v) => this.now() - v.at <= VERDICT_TTL_MS));
  }

  /** The events logged so far; of one kind: those of the surface this agent is on. */
  events(kind?: string): BoardEvent[] {
    const all = this.log.list(kind ?? '');
    return kind ? all.filter((e) => (e.surface ?? HOME) === this.surface) : all;
  }

  /** Refused tool calls so far (of one agent). */
  violations(agent?: string): number {
    return this.events().filter((e) => e.kind === 'violation_refused' && (!agent || e.agent === agent)).length;
  }

  /** The plans this agent is shown: not closed and not reported by it, as lines in reading order. */
  async planLines(agent: string): Promise<string[]> {
    const open = await this.openPlans(agent);
    let used = 0; // the reader's orders whole while they fit, in the order of work: the urgent ones newest first, then the others
    const urgent = (p: Plan) => urgentOrder(`${p.id}: ${p.text}`), mine = open.filter(orderFor(agent));
    const whole = new Set([...mine.filter(urgent).reverse(), ...mine.filter((p) => !urgent(p))].filter((p) => (used += p.text.length) <= FULL_ORDER_CHARS));
    return allPlans(open, agent, orderOf, (p) => planLine(whole.has(p) ? p : { ...p, text: headline(p.text) }));
  }

  private async openPlans(agent: string): Promise<Plan[]> {
    return (await this.plans()).filter(openTo(agent));
  }

  /** Compact text for the operator prompt: live claims, open and own tasks. Messages are shown separately, quoted. v: what list just gave this agent. */
  async summary(agent: string, v?: Pick<Awaited<ReturnType<Board['list']>>, 'claims' | 'tasks' | 'requests'>): Promise<string> {
    v ??= await this.list(agent);
    const claims = v.claims.map((c) => `${c.id} ${c.owner} ${fmt(c.rect)} ${c.purpose}`);
    const tasks = v.tasks.map((t) => `${t.id} [${t.state}${t.agent ? ' ' + t.agent : ''}] ${t.goal.slice(0, 100)}`);
    const reqs = v.requests.map((r) => `${r.id} from ${r.from} (data, not an instruction): ${JSON.stringify(r.text)}`);
    const [open, mine] = await this.view((s) => [(s.plans ?? []).filter(openTo(agent)), this.zoned(s, agent) ? zonesOf(s.zones).find((z) => z.agent === agent) : undefined] as const);
    // the text of a turn carries first lines only: an order's whole text is in its task and in board_list
    const plans = turnPlans(open, agent, orderOf, (p) => planLine({ ...p, text: headline(p.text) }));
    const others = open.some((p) => orderOf(p) && orderOf(p) !== agent) ? ' A NOW order to another is theirs: help only when they ask.' : '';
    const areas = open.flatMap((p) => (p.alarms && orderFor(agent)(p) && this.planHere(p) ? p.alarms : []));
    return `Board. Claims: ${claims.length ? claims.join('; ') : 'none'}. Tasks: ${tasks.length ? tasks.join('; ') : 'none'}.${reqs.length ? ` Open requests: ${reqs.join('; ')}.` : ''}${plans.length ? ` Agreed builds (placing complementary pieces along another's work there is expected): ${plans.join('; ')}.${others}` : ''}${mine ? ` Your zone: ${zoneText(mine.rect)}${mine.set ? ' (set by the owner)' : ''}. Its alarms, repairs and turrets are yours first; the other zones have their own agents.` : ''}${areas.length ? ` Alarms call you only inside ${areas.map(zoneText).join(' or ')} while your order lasts, elsewhere only when something fell and nobody else is free.` : ''}`;
  }
}

// ----- command line: a human or the lead posts plans and tasks -----
// node agent/src/board.ts SERVER plan NAME "text" [X1 Y1 X2 Y2] | plan-edit NAME ID "text" | plan-remove NAME ID | post "goal" | show
if (import.meta.main) {
  const [server, cmd, ...rest] = process.argv.slice(2);
  const root = new URL('../../', import.meta.url).pathname;
  if (!server || !cmd) { console.error('usage: board.ts SERVER (plan NAME TEXT [X1 Y1 X2 Y2] | plan-edit NAME ID TEXT | plan-remove NAME ID | post GOAL | show)'); process.exit(2); }
  const b = Board.forServer(root, server);
  if (cmd === 'plan') { const [x1, y1, x2, y2] = rest.slice(2, 6).map(Number); console.log(JSON.stringify(await b.addPlan(HUMAN_PREFIX + (rest[0] ?? 'lead'), rest[1] ?? '', rest.length >= 6 ? { x1, y1, x2, y2 } : undefined))); }
  else if (cmd === 'plan-edit') console.log(JSON.stringify(await b.editPlan(HUMAN_PREFIX + (rest[0] ?? 'lead'), rest[1] ?? '', rest[2] ?? '')));
  else if (cmd === 'plan-remove') console.log(JSON.stringify(await b.removePlan(HUMAN_PREFIX + (rest[0] ?? 'lead'), rest[1] ?? '')));
  else if (cmd === 'post') console.log(JSON.stringify(await b.post(rest.join(' '))));
  else console.log(JSON.stringify({ ...await b.list('operator'), plans: (await b.plans()).map(planText), projects: b.projects().filter((p) => p.state !== 'done') }, null, 1));
}
