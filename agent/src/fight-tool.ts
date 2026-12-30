// The fight tool, and the notice of an attack: one line for the next prompt when an attack alert is new. With a board one agent is
// called to it (board.answerAttack), and only when its turrets do not hold it; the others get a short line, and a second one is called only when
// the first is not enough. A called agent that is still away hears when the attack is over, and its walk there ends. Before a far walk and on
// it the place is looked at on the map (rig/src/attack-look.ts): with no enemy there, or turrets that can beat them, it does not go.
import type { Alert, Combat } from '../../rig/src/combat.ts';
import type { Memory } from '../../rig/src/memory.ts';
import { lasersKnown } from './losses-lasers.ts';
import { REFUGE_TILES } from '../../rig/src/refuge.ts';
import { APPROACH_MS, ARRIVE_TILES, fight, FIGHT, MAX_FIGHT_SECONDS, NEST_TILES, STILL_LOSING_MS, threatening, type FightHands, type FightResult } from '../../rig/src/routines/fight.ts';
import { fallBackText, weigh, crowdLimit } from '../../rig/src/refuge.ts';
import { endIt, nestTeam, noClearing } from './losses-nests.ts';
import { reaching, WORM_CLEAR, wormText, type Worm } from '../../rig/src/danger.ts';
import type { StopReason } from '../../rig/src/cancel.ts';
import { lookAtAttack, weakTurrets, type AttackLook, type AttackLookHands } from '../../rig/src/attack-look.ts';
import { knownStanding } from './losses.ts';
import { ATTACK_TILES, CALL_TILES, FIT_BACK_MS, FIT_MAGAZINES, FRONT_TILES, LONE_TILES, OVER_MS, STILL_HIT_MS, TURRET_REACH_TILES, WHOLE_HEALTH, type AttackVerdict, type Board, type CallAll, type Standing, type StoredCall } from './board.ts';
import { powerHands } from './hands-guard.ts';
import { DEATH_KIND, FOES_KIND, type DeathFact } from './death.ts';
import { noteAttackSide } from './safe-side.ts';
import { behindLine, behindTurret, beyondLine } from './turret-line.ts';
import { nestsFor, turrets as teamTurrets } from './walk-nests.ts';
import { hasDied, type Tool, type ToolResult } from './tools.ts';

/** An alert older than this is not news. */
export const NEW_ALERT_TICKS = 30 * 60;
/** One attack: alerts this near to one already told, this soon after. */
export const SAME_TILES = ATTACK_TILES;
export const SAME_TICKS = 60 * 60;
const READ_EVERY_MS = 3000;
/** Round a place given up to a worm: the ghosts named for remove_ghosts. */
const GIVEN_UP_TILES = 12;
/** A call for a place farther than this lets a short tool end first (loop.ts). */
export const FAR_CALL_TILES = 60;
/** The longest the notice waits for the board; then as one alone. */
const BOARD_WAIT_MS = 2000;
/** A loaded turret this near to the attacked place is fought from. */
const POST_WITHIN = 40;
const OVER_POLL_MS = 1000;
/** Damage going on in this moment: a hit this fresh. An older one counts by its own time, or the 5 s without a hit would begin 5 s late. */
const STILL_TICKS = 60;
/** While it walks to an attack the alerts are read this often. */
const WAY_READ_MS = 900;
/** Damage at a place this recent: the attack there is not over, also when an agent saw no enemy (a turret fell 0.3 s before such an end). */
export const OVER_TICKS = OVER_MS * 0.06;
/** A damage alert is listed for 10 s after the last hit, its tick the one of that hit (measured, 2.1.25). One older than this is no damage going on. */
export const HIT_TICKS = STILL_HIT_MS * 0.06;
/** called false: only told who answers, so a later call for the place is still news. */
type Told = { x: number; y: number; tick: number; called?: boolean };
const KIND = 'attack';
const told = (m: Memory, tick: number): Told[] => (m.recall<Told[]>(KIND, 'told', { tick, wall: 0 })?.value ?? []).filter((t) => tick - t.tick < SAME_TICKS && tick >= t.tick);
const tell = (m: Memory, x: number, y: number, tick: number, called = true): void => m.remember(KIND, 'told', [...told(m, tick), { x, y, tick, called }], { tick, wall: Date.now() });
/** Calls to everybody already told, by attack: a call that stands on the board is said once. */
const heard = (m: Memory, tick: number): string[] => m.recall<string[]>(KIND, 'calls', { tick, wall: 0 })?.value ?? [];
/** The enemies that move: not nests and worms. */
const biters = (e: Combat['enemies']) => e.filter((x) => x.kind !== 'unit-spawner' && x.kind !== 'turret');
/** What this agent's screen says of it, for the board. */
export const standingOf = (c: Combat, fighting = false): Standing => {
  const { worth } = weigh(c, c.position), weak = weakTurrets({ turrets: c.turrets ?? [] });
  const foesAt = biters(c.enemies).flatMap((e): { x: number; y: number }[] => (e.groups?.length ? e.groups : [e.nearest])).slice(0, 8).map((p) => ({ x: Math.round(p.x), y: Math.round(p.y) }));
  return { x: c.position.x, y: c.position.y, alive: c.health !== null, armed: c.loadedSlot !== null, foes: threatening(c.enemies).length > 0, fighting, health: (c.health ?? 0) / c.maxHealth, ...(c.armour === undefined ? {} : { armour: c.armour !== null, wears: c.armour }), magazines: c.magazines + c.spare, gun: c.gun, enemies: biters(c.enemies).reduce((n, e) => n + e.count, 0), ...(worth ? { worth } : {}), ...(weak.length ? { weak } : {}), ...(foesAt.length ? { foesAt } : {}) };
};

/** A front place the agent is told not to walk to asks it to its stand at most once in this; other alerts there are only information. */
export const FRONT_ASK_TICKS = 30 * 60 * 60;
/** The information line of one front place is said at most once in this. */
export const FRONT_SAY_TICKS = 10 * 60 * 60;
/** Hits this close together are one alert in that line's count (the game lists an alert for 10 s). */
const FRONT_ALERT_TICKS = 10 * 60;
/** since, seen: the first and the newest alert counted (n); asked, said: when the agent was asked to stand there, or had the line. */
type Front = { x: number; y: number; since: number; seen: number; n: number; asked?: number; said?: number };
const fronts = (m: Memory, tick: number): Front[] => (m.recall<Front[]>(KIND, 'front', { tick, wall: 0 })?.value ?? []).filter((f) => tick >= f.since && tick - (f.asked ?? f.since) < FRONT_ASK_TICKS);
const nearFront = (list: Front[], p: { x: number; y: number }) => list.find((f) => Math.hypot(f.x - p.x, f.y - p.y) <= FRONT_TILES);
const keepFronts = (m: Memory, list: Front[], tick: number): void => m.remember(KIND, 'front', list.slice(-20), { tick, wall: Date.now() });
const atTheFront = (v?: AttackVerdict) => !!v && (!!v.stand || !!v.noStand || v.nobody === 'front');
/** A character that was hit, and a call for help (the board adds +help to the id): somebody is in danger, so never quietened. */
const inDanger = (a: Alert, v?: AttackVerdict) => a.name === 'character' || !!v?.id?.includes('+help');
/** Attacks seen with a front verdict: their end calls for no round, whatever else ends near a front. */
const frontIds = (m: Memory, tick: number): string[] => m.recall<string[]>(KIND, 'front-ids', { tick, wall: 0 })?.value ?? [];
const endsAtFront = (m: Memory, tick: number, v: AttackVerdict) => frontIds(m, tick).includes(v.id?.replace(/(\+round)?\+over$/, '') ?? '');
function countFront(m: Memory, a: Alert, tick: number): void {
  const list = fronts(m, tick), f = nearFront(list, a);
  if (!f) list.push({ x: a.x, y: a.y, since: a.tick, seen: a.tick, n: 1 });
  else if (a.tick - f.seen >= FRONT_ALERT_TICKS) { f.seen = a.tick; f.n++; }
  else return;
  keepFronts(m, list, tick);
}
export function frontText(f: Pick<Front, 'x' | 'y' | 'n' | 'since'>, tick: number): string {
  const minutes = Math.max(1, Math.round((tick - f.since) / 3600));
  return `Front at ${Math.round(f.x)}, ${Math.round(f.y)} is under attack again (${f.n} alerts in ${minutes} minute${minutes === 1 ? '' : 's'}): lasers and robots hold it; nests there are a job for artillery.`;
}

/** The newest attack alert that is new and not told yet. */
const WHY: Record<CallAll, (by: string) => string> = {
  second: (by) => `${by} goes too and is not enough: you are the second`,
  died: (by) => `${by} was answering and died`,
  'no answer': (by) => `${by} was to answer and has not got there`,
  'asked for help': (by) => `${by} asked for help`,
};
/** How much is known of a large attack, so that an agent brings enough. */
const sizeText = ({ enemies, buildings }: { enemies: number; buildings: number }) => {
  const known = [enemies ? `${enemies} enemies seen there` : '', buildings ? `${buildings} building${buildings === 1 ? '' : 's'} hit` : ''].filter(Boolean).join(', ');
  return ` Large attack: ${known}. Bring ammunition and turrets.`;
};

type SeenTurret = { x: number; y: number; tick: number };
/** Turrets are remembered this long (as in rig/src/refuge.ts), in the agent's memory so that a restart does not lose them. */
const TURRET_TICKS = 30 * 60 * 60, MOST_TURRETS = 80;
const GROUP = 8;
export const knownTurrets = (m: Memory, tick: number): SeenTurret[] => (m.recall<SeenTurret[]>(KIND, 'turrets', { tick, wall: 0 })?.value ?? []).filter((t) => tick - t.tick < TURRET_TICKS && tick >= t.tick);
/** What this screen shows of own turrets: loaded ones are kept, one seen empty is dropped. */
export function noteTurrets(m: Memory | undefined, c: Pick<Combat, 'tick' | 'turrets'>): void {
  if (!m || !c.turrets?.length) return;
  const there = new Set(c.turrets.map((t) => `${t.x},${t.y}`));
  const loaded = c.turrets.filter((t) => t.loaded).map((t) => ({ x: t.x, y: t.y, tick: c.tick }));
  m.remember(KIND, 'turrets', [...loaded, ...knownTurrets(m, c.tick).filter((t) => !there.has(`${t.x},${t.y}`))].slice(0, MOST_TURRETS), { tick: c.tick, wall: Date.now() });
}

/** For a large attack: where the nearest loaded turrets are, so that the place named to fight is not in the crowd. */
export function turretLine(at: { x: number; y: number }, known: SeenTurret[], lasers = false): string {
  const d = (t: { x: number; y: number }, p: { x: number; y: number }) => Math.hypot(t.x - p.x, t.y - p.y);
  const first = [...known].sort((a, b) => d(a, at) - d(b, at))[0];
  if (!first || d(first, at) > REFUGE_TILES) return ` No loaded gun turret is known near it: do not walk in; ${lasers ? 'put a laser-turret on power there' : 'take gun turrets and magazines'}, or go with a second agent.`;
  const group = known.filter((t) => d(t, first) <= GROUP);
  const x = Math.round(group.reduce((n, t) => n + t.x, 0) / group.length), y = Math.round(group.reduce((n, t) => n + t.y, 0) / group.length);
  return ` Nearest loaded turrets you know: ${group.length} at ${x}, ${y}, ${Math.round(d({ x, y }, at))} tiles from it. Call fight there, not at a place among the enemy.`;
}

/** With laser turrets researched no gun turret gets ammunition. */
const LASERS_THERE = 'laser-turrets on power there; once a laser-turret there has power, take down with robot_remove only gun turrets that no inserter feeds, their rounds to military science';
const round = (lasers: boolean) => `do one round there (rebuild what fell, repair, ${lasers ? LASERS_THERE : 'magazines into the turrets'}), then go back to your order`;
export const turnedBackText = (lasers: boolean) => `You turned back hurt. Do not go there alone again: ${lasers ? 'put a laser-turret on power there first' : 'take gun turrets'}, or a teammate.`;
export const overAdvice = (rebuild: boolean, lasers: boolean) => `The attack there is over: ${rebuild ? round(lasers) : 'turn back to your work'}.`;

/** me and v: with a board and teammates; without them the line is the one for a player alone. */
export function attackText(a: Alert, c: Pick<Combat, 'tick' | 'enemies'>, me?: string, v?: AttackVerdict, lasers = false): string {
  const at = `${Math.round(a.x)}, ${Math.round(a.y)}`;
  if (v?.bait && !v.bait.lost) return `Attack at ${at}: ${v.bait.of === me ? 'your' : `${v.bait.of}'s`} laser bait block, meant to be hit; nobody goes. Keep on with your work.`;
  if (v?.bait) {
    const whose = v.bait.of === me ? 'your laser_strike' : `${v.bait.of}'s laser_strike`;
    return v.call ? `ATTACK at ${at}: the bait block of ${whose} is lost. See to it: laser_strike with dry_run true looks from where you are; a nest's worms may reach the place.`
      : `Attack at ${at}: the bait block of ${whose} is lost; ${v.by ? `${v.by} sees to it` : 'nobody near can'}. Keep on with your work.`;
  }
  if (v?.over) return `The attack at ${at} is over${v.lost ? `: ${round(lasers)}` : ': turn back to your work'}. No chat line is wanted.`;
  if (v?.sentBack) return `Attack at ${at}: you were sent back from there. Keep on with your work; you are called again if more loaded turrets or help make a difference. No chat line is wanted.`;
  if (v?.nobody === 'lone') return `Attack at ${at}: a lone turret, written off; nobody goes. Keep on with your work.`;
  if (v?.nobody === 'bare') return `Attack at ${at}: nothing of ours works there, written off; nobody goes. Keep on with your work.`;
  if (v?.nobody === 'front') return `Attack at ${at}: at the front, lasers or poles under a nest's worms. They are meant to be shot at: nobody goes. Keep on with your work.`;
  if (v?.nobody === 'over') return `The attack at ${at} is over; keep on with your work. No chat line is wanted.`;
  if (v?.nobody === 'area') return `Attack at ${at}: outside the area your order gives you for alarms, and nothing has fallen there. Keep on with your work; you are called if it needs you.`;
  if (v?.nobody === 'far') return `Attack at ${at}: nobody goes: who could is too far off, has no safe way there, or is not fit (half of its health, a gun with ${FIT_MAGAZINES} magazines, a minute after a death).${v.beaten === undefined ? '' : ` For you: you were beaten at an attack ${v.beaten} minutes ago with this kit.`} Keep on with your work; you are called if it needs you.`;
  if (v?.nobody === 'mended') return `Attack at ${at}: turrets and robots hold it, do not walk there. Check from the map that robots have ${lasers ? 'laser-turret' : 'gun-turret'} and repair-pack; go on with your task.`;
  if (v?.nobody === 'zone') return `Attack at ${at}: in the zone of ${v.zone}, who cannot answer now; nobody else is near and free. Keep on with your work.`;
  if (v?.nobody === 'held' && v.guns) return `Attack at ${at}: held by ${v.guns} turrets. Keep on with your work.`;
  if (v?.nobody) return `Attack at ${at}: the turrets there hold it; nobody is called. Keep on with your work.`;
  if (v && !v.call && v.by === me) return `Attack at ${at}: yours too, after the one you are at. You are told when it is its turn.`;
  if (v && !v.call) return `Attack at ${at}: ${v.by} answers it. Keep on with your work; you are called if it needs you, and no chat line is wanted.`;
  const what = a.type === 'turret_fire' ? `${a.name} firing` : a.type === 'entity_destroyed' ? `${a.name} destroyed` : `${a.name} hit`;
  const seen = biters(c.enemies).map((e) => `${e.count} ${e.name}`).join(', ');
  const todo = !v || !v.others ? 'Go and fight (fight tool), or say who does.'
    : v.all && (v.all === 'second' || v.by !== me) ? `${WHY[v.all]?.(v.by) ?? 'You are called to it'}: go and fight (fight tool).` // a board file may hold a call of older code
    : 'You are the nearest and answer it for the team: go and fight (fight tool). If you need the others, send board_message with the word help.';
  const out = v?.outside ? ` The place is outside the area your order gives you for alarms. You are called because something has fallen there and ${v.outside === 'nobody' ? 'it is in nobody\'s area' : 'nobody whose area it is can come now'}.` : '';
  if (v?.stand || v?.noStand) return `ATTACK at the front, ${at}: ${v.all ? WHY[v.all]?.(v.by) ?? 'you are called to it' : 'you are called to it'}. Do not go there: a nest's worms reach it. ${v.stand ? `Stand at the roboport at ${Math.round(v.stand.x)}, ${Math.round(v.stand.y)}, never past it.` : 'No roboport is out of their reach: do not walk, keep on with your work.'}`;
  return `ATTACK at ${at}: ${what} ${Math.max(0, Math.round((c.tick - a.tick) / 60))} s ago${seen ? `, ${seen} seen` : ''}. ${todo}${out}${v?.large ? sizeText(v.large) : ''} When it is over, ${round(lasers)}.`;
}

export type AttackWatch = {
  /** True while a call to an attack waits to be told. */
  pending(): Promise<boolean>;
  /** True once per attack this agent is called to: ends a wait, not every wait after it. */
  wake(): Promise<boolean>;
  /** Was the place of the last wake over FAR_CALL_TILES away? */
  far?(): boolean;
  /** The line, once per attack: the call, or who answers. */
  line(): Promise<string | undefined>;
  /** Where the attack of the last line is. */
  place?(): { x: number; y: number } | undefined;
};
/** The shared board of a team, and this agent's name on it. see: a look at a place on the map; undefined when it showed nothing certain. */
export type AttackTeam = { board: Board; agent: string; see?: (place: { x: number; y: number }) => Promise<AttackLook | undefined> };
/** front: an alert of a front place, a task (the verdict calls) or only the information line. */
type News = { a: Alert; v?: AttackVerdict; stored?: boolean; front?: Front };
/** Was this agent called to the attack whose end v reports? */
const wasCalled = (calls: string[], v: AttackVerdict) => calls.some((c) => c.startsWith(v.id!.replace(/\+over$/, '')));
/** An attack's id without what is added to it later (+help, +over). */
const attackOf = (id?: string) => id?.split('+')[0];
/** By an agent's memory: is the attack it was called to at this place over? For the fight tool's walk there. */
const overAt = new WeakMap<Memory, (place: { x: number; y: number }) => Promise<boolean>>();
/** By an agent's memory: tells the board what the map showed of this place; and asks it whether a look there could spare the walk. */
const placeSeenAt = new WeakMap<Memory, { tell: (place: { x: number; y: number }, seen: AttackLook) => Promise<'quiet' | 'held' | undefined>; worth: (place: { x: number; y: number }) => Promise<boolean> }>();
/** By an agent's memory: how many working turrets hold this attacked place, by the board; undefined: they do not. */
const heldAt = new WeakMap<Memory, (place: { x: number; y: number }) => Promise<number | undefined>>();
/** By an agent's memory: tells the board that the fight sent it back from this place. */
const sentBackFrom = new WeakMap<Memory, (place: { x: number; y: number }) => Promise<void>>();

/** The promise's value, or a failure after ms. */
const within = <T>(p: Promise<T>, ms: number): Promise<T> => new Promise((res, rej) => {
  const t = setTimeout(() => rej(new Error('the board is slow')), ms);
  p.then(res, rej).finally(() => clearTimeout(t));
});

/** read is asked at most every 3 s, and only when somebody asks here. A failed read is no news; a failed board calls this agent. */
export function attackWatch(read: () => Promise<Combat>, memory: Memory, now: () => number = Date.now, team?: AttackTeam): AttackWatch {
  let at = -Infinity, c: Combat | undefined, woken = -1, verdicts = new Map<Alert, AttackVerdict>(), stored: StoredCall[] = [];
  const wokenIds = new Set<string>();
  let reading: Promise<void> | undefined; // the read under way: callers that overlap wait for it, none sees half of it
  // a told mark does not hide a building destroyed after it
  const open = (a: Alert, before: Told[]) => !before.some((t) => t.called !== false && Math.hypot(t.x - a.x, t.y - a.y) <= SAME_TILES && !(a.type === 'entity_destroyed' && a.tick > t.tick));
  const ask = async (now: Combat, t: AttackTeam): Promise<Map<Alert, AttackVerdict>> => {
    const out = new Map<Alert, AttackVerdict>();
    const me = standingOf(now);
    stored = [];
    try {
      await within((async () => {
        const fresh = now.alerts.filter((a) => now.tick - a.tick <= NEW_ALERT_TICKS), anchors = knownStanding(memory);
        const look = await t.board.attackLook(t.agent, fresh.map((a) => ({ ...a, ageMs: Math.max(0, now.tick - a.tick) / 0.06, stands: anchors.filter((p) => Math.hypot(p.x - a.x, p.y - a.y) <= LONE_TILES + TURRET_REACH_TILES) })), me, now.alerts.filter((a) => a.type === 'entity_under_attack' && now.tick - a.tick < STILL_TICKS));
        fresh.forEach((a, i) => out.set(a, look.verdicts[i]!));
        stored = look.calls;
      })(), BOARD_WAIT_MS);
    } catch { /* no board this moment: as one alone */ }
    return out;
  };
  const news = async (): Promise<News | undefined> => {
    if (!reading && now() - at >= READ_EVERY_MS) {
      at = now();
      reading = (async () => {
        const next = await read().catch(() => undefined);
        if (next) noteTurrets(memory, next);
        const v = next && team ? await ask(next, team) : new Map<Alert, AttackVerdict>();
        c = next; verdicts = v; // together: a new screen never stands beside old verdicts
        if (next) for (const [a, verdict] of v) if (atTheFront(verdict) && !inDanger(a, verdict)) countFront(memory, a, next.tick);
      })().finally(() => { reading = undefined; });
    }
    await reading;
    // a screen of another surface: the agent has moved since
    if (!c || (c.place && c.place.surface !== memory.surface)) return undefined;
    const before = told(memory, c.tick);
    const calls = heard(memory, c.tick);
    let quiet: News | undefined, info: News | undefined;
    const known = fronts(memory, c.tick);
    /** A front alert: the one task of its place and interval, else at most the information line. */
    const front = (a: Alert, v: AttackVerdict | undefined, stored?: boolean): News | undefined => {
      if (v?.id && !frontIds(memory, c!.tick).includes(v.id)) memory.remember(KIND, 'front-ids', [...frontIds(memory, c!.tick), v.id].slice(-40), { tick: c!.tick, wall: Date.now() });
      const f = nearFront(known, a) ?? { x: a.x, y: a.y, since: a.tick, seen: a.tick, n: 1 };
      const reach = !!v?.stand && Math.hypot(v.stand.x - c!.position.x, v.stand.y - c!.position.y) <= CALL_TILES;
      if (v?.call && reach && f.asked === undefined) return { a, v, front: f, ...(stored ? { stored } : {}) };
      if (f.n > 1 && f.seen > (f.asked ?? -Infinity) && (f.said === undefined || c!.tick - f.said >= FRONT_SAY_TICKS)) info ??= { a, front: f };
      return undefined;
    };
    for (const a of c.alerts) {
      if (c.tick - a.tick > NEW_ALERT_TICKS) continue;
      const v = verdicts.get(a);
      // without a verdict (the board is slow) a known front place stays one
      if (!inDanger(a, v) && (atTheFront(v) || (!v && nearFront(known, a)))) { const n = front(a, v); if (n) return n; continue; }
      if (v?.over && endsAtFront(memory, c.tick, v)) continue; // no round of repair where nobody is to go
      // a call the board has not been heard to make (a new pick, a new wave) is told whatever was told of the place
      if (!open(a, before) && !(v?.call && v.id && !calls.includes(v.id))) continue;
      if (!v || v.call) return { a, ...(v ? { v } : {}) };
      if (!quiet && !before.some((t) => Math.hypot(t.x - a.x, t.y - a.y) <= SAME_TILES)) quiet = { a, v };
    }
    for (const x of stored) {
      if (calls.includes(x.verdict.id!) || (x.verdict.over && !x.verdict.round && !wasCalled(calls, x.verdict))) continue;
      if (x.verdict.over && endsAtFront(memory, c.tick, x.verdict)) continue;
      if (!inDanger(x.alert, x.verdict) && atTheFront(x.verdict)) { const n = front(x.alert, x.verdict, true); if (n) return n; continue; }
      return { a: x.alert, v: x.verdict, stored: true };
    }
    return quiet ?? info;
  };
  overAt.set(memory, async (place) => {
    if (now() - at >= WAY_READ_MS) at = -Infinity; // on the way every second counts: 9 tiles
    await news();
    if (!c || (c.place && c.place.surface !== memory.surface)) return false;
    const seen = c, off = (p: { x: number; y: number }, q: { x: number; y: number }) => Math.hypot(p.x - q.x, p.y - q.y);
    // the place may be the turrets named for another attack, called later than the one that ended near them
    if (lastCall && off(lastCall, place) <= REFUGE_TILES + GROUP && !stored.some((x) => x.verdict.over && attackOf(x.verdict.id) === lastCall!.id)) return false;
    const hot = (p: { x: number; y: number }) => seen.alerts.some((a) => off(a, p) <= SAME_TILES && seen.tick - a.tick < (a.type === 'entity_destroyed' ? OVER_TICKS : HIT_TICKS));
    return !hot(place) && stored.some((x) => x.verdict.over && wasCalled(heard(memory, seen.tick), x.verdict) && off(x.alert, place) <= SAME_TILES && !hot(x.alert));
  });
  const placeSeen = team && (async (place: { x: number; y: number }, seen: AttackLook) => {
    const r = await within(team.board.placeSeen(team.agent, place, seen), BOARD_WAIT_MS);
    at = -Infinity; // what the board said before that look is old
    return r;
  });
  if (placeSeen) placeSeenAt.set(memory, { tell: placeSeen, worth: (place) => within(team!.board.lookMaySpare(team!.agent, place), BOARD_WAIT_MS) });
  /** One look at that place on the map, told to the board. */
  const look = async (place: { x: number; y: number }) => {
    const seen = await team?.see?.(place).catch(() => undefined);
    return seen && (await placeSeen!(place, seen).catch(() => undefined));
  };
  if (team) heldAt.set(memory, (place) => within(team.board.heldBy(team.agent, place), BOARD_WAIT_MS));
  if (team) sentBackFrom.set(memory, async (place) => {
    await within(team.board.sentBack(team.agent, place), BOARD_WAIT_MS);
    at = -Infinity; // the verdicts of before call it there again
  });
  let lastPlace: { x: number; y: number } | undefined, far = false;
  let lastCall: { x: number; y: number; id: string } | undefined; // the newest call told, also after its end
  const called = (n: News | undefined): n is News => !!n && (n.front ? !!n.v : n.v?.call !== false);
  return {
    place: () => lastPlace,
    far: () => far,
    pending: async () => called(await news()),
    async wake() {
      const n = await news();
      if (!n?.v?.over && (!called(n) || n.a.type === 'turret_fire')) return false; // turrets at work: told in the next step, nothing is broken off
      const id = n.v?.id;
      // once per attack and call of the board; without a board's id, an alert newer than the last one that woke is news
      if (id ? wokenIds.has(id) : n.stored || n.a.tick <= woken) return false;
      if (id) wokenIds.add(id);
      if (!n.stored) woken = c!.tick;
      const to = n.v?.stand ?? n.a; // at the front the walk ends at the stand
      far = Math.hypot(to.x - c!.position.x, to.y - c!.position.y) > FAR_CALL_TILES;
      return true;
    },
    async line() {
      let n = await news();
      // the turrets hold it, as far as the board knows: the nearest looks once on the map whether they do
      if (n?.v?.look && !biters(c!.enemies).length && (await team?.board.lookingAt(team.agent, n.a).catch(() => false))) {
        await look(n.a);
        n = await news();
      }
      if (!n) return undefined;
      const list = fronts(memory, c!.tick), f = nearFront(list, n.a);
      if (n.front) {
        const entry = f ?? n.front;
        if (n.v) entry.asked = c!.tick; else entry.said = c!.tick;
        keepFronts(memory, f ? list : [...list, entry], c!.tick);
        lastPlace = undefined; // nobody walks or brings ammunition there
        return n.v ? attackText(n.a, c!, team?.agent, n.v, lasersKnown(memory)) : frontText(entry, c!.tick);
      }
      tell(memory, n.a.x, n.a.y, c!.tick, called(n) && !n.v?.over);
      lastPlace = n.v?.over || atTheFront(n.v) ? undefined : { x: n.a.x, y: n.a.y };
      if (n.v?.id && n.v.call && !n.v.over) lastCall = { x: n.a.x, y: n.a.y, id: attackOf(n.v.id)! };
      if (n.v?.id && (n.v.call || n.v.over)) memory.remember(KIND, 'calls', [...heard(memory, c!.tick), n.v.id].slice(-20), { tick: c!.tick, wall: Date.now() });
      // where it was when called, to go back to
      const at = `${Math.round(n.a.x)},${Math.round(n.a.y)}`, from = memory.recall<Record<string, string>>(KIND, 'from', { tick: c!.tick, wall: 0 })?.value ?? {};
      if (called(n) && !n.v?.over && n.v) memory.remember(KIND, 'from', { ...from, [at]: `${Math.round(c!.position.x)}, ${Math.round(c!.position.y)}` }, { tick: c!.tick, wall: Date.now() });
      const back = n.v?.over && from[at] ? ` You were at ${from[at]}.` : '';
      const large = !!n.v?.large || weigh({ enemies: c!.enemies, position: n.a }, n.a).worth > crowdLimit('submachine-gun');
      const cover = large && !n.v?.over && !atTheFront(n.v) && called(n) ? turretLine(n.a, knownTurrets(memory, c!.tick), lasersKnown(memory)) : '';
      return attackText(n.a, c!, team?.agent, n.v, lasersKnown(memory)) + cover + back;
    },
  };
}

/** What the fight's screen shows of enemies and acid, remembered at once: a death is noticed before the fight returns. */
export function noteFoes(memory: Memory | undefined, c: Combat, acid: { x: number; y: number }[]): void {
  if (!memory || c.health === null) return;
  noteAttackSide(memory, c);
  if (!c.enemies.length && !acid.length) return;
  const entities = [...c.enemies.flatMap((e) => Array.from({ length: e.count }, () => ({ name: e.name, position: e.nearest }))), ...acid.map((position) => ({ name: 'acid puddle', position }))];
  memory.remember(FOES_KIND, 'fight', { entities }, { tick: c.tick, wall: Date.now() });
}

/** What stops the walk to an attack that has ended; any other stop has its own reason (rig/src/cancel.ts). */
const OVER = 'the attack there is over', HELD = 'the turrets there hold it';
/** Why this body does not stand before the turrets: no armour, hurt, or back from a death a moment ago. */
export function notWhole(c: Pick<Combat, 'tick' | 'health' | 'maxHealth' | 'armour'>, died?: { tick: number; respawnS?: number }): string | undefined {
  if (c.armour === null) return 'you wear no armour';
  if (c.health !== null && c.health < c.maxHealth * WHOLE_HEALTH) return `your health is ${Math.round(c.health)} of ${c.maxHealth}`;
  const back = died && c.tick - died.tick - (died.respawnS ?? 0) * 60;
  return back !== undefined && back >= 0 && back < FIT_BACK_MS * 0.06 ? 'you came back from a death a moment ago' : undefined;
}
/** The result of a fight stopped by OVER: a success with what was seen and spent, unless its last look shows enemies. */
export function overResult(r: FightResult, target: { x: number; y: number }): FightResult {
  if (r.enemies_left) return { ...r, reason: `stopped on the way, but ${r.enemies_left} ${r.enemies_left === 1 ? 'enemy is' : 'enemies are'} on your screen: call fight again` };
  const seen = Object.entries(r.enemies_seen).map(([name, n]) => `${n} ${name}`).join(', ');
  const lost = [...new Set(r.destroyed.filter((d) => /turret$/.test(d.name) && Math.hypot(d.x - target.x, d.y - target.y) <= SAME_TILES).map((d) => `${d.name} at ${Math.round(d.x)}, ${Math.round(d.y)}`))];
  return { ...r, ok: true, reason: `attack over: nothing left to fight here${r.reason.slice(`stopped: ${OVER}`.length)}. Enemies seen: ${seen || 'none'}. ` +
    `${r.magazines_given ? `Magazines put into turrets: ${r.magazines_given}. ` : ''}Health ${r.health} of ${r.max_health}, ${r.magazines_left} magazines left.` +
    (lost.length ? `\nTurrets lost there: ${lost.slice(0, 5).join('; ')}${lost.length > 5 ? ` and ${lost.length - 5} more` : ''}.` : '') };
}

/** The tool; interrupted tells when a chat line is waiting. */
export const fightTool = (interrupted?: () => Promise<boolean>): Tool => ({
  name: 'fight',
  description:
    'Defend a place against biters: walks towards x, y (from over 60 tiles off round the nests the map shows, refused when there is no way round) and shoots the nearest enemy (holding the shoot key, as a player does) while enemies are on screen, ' +
    'closing in when they are out of range and stepping back when hurt (towards your turrets); gives up under a quarter of your health, earlier against many. ' +
    'When what it sees is more than you can meet in the open (about 15 small biters or 2 medium with a submachine gun) it goes behind loaded gun turrets you have seen and shoots from there, or stays out of reach and says what is missing, in fell_back and advice. Use it at once when an ATTACK line or a player reports one. ' +
    'From over 60 tiles off it looks at the place on the map first and every 10 s of the walk (not while damage arrives there), and ends ok without going when no enemy is there or the turrets there can beat them. ' +
    'Not walked to: a place enough working turrets hold (ok, nobody is needed), and one a worm known to the team reaches. Without armour, hurt, or just back from a death you stand behind the turrets within ' + POST_WITHIN + ' tiles of the place; with none there you go to the place itself. ' +
    `Needs a gun with firearm-magazine in its ammunition slot (4 iron plates each, craft by hand; take 5 or more); a gun holding fewer than 10 is loaded from your bag first. Ends when no enemy is on screen for 3 s, after max_seconds (at most ${MAX_FIGHT_SECONDS}; the walk from over 60 tiles off comes on top, up to ${APPROACH_MS / 1000} s; a result that says the place is still tiles away: call fight again; it does not walk you back: after a far fight use walk_to, which goes round the nests), or out of ammunition; a chat line stops it too. Ends ok as soon as the attack is over while you are on the way. ` +
    'Returns ok, enemies_seen, enemies_left, health, magazines_left and what was destroyed.',
  input_schema: {
    type: 'object', additionalProperties: false, required: ['x', 'y', 'max_seconds'], // required: the registry has no optional parameters left
    properties: {
      x: { type: 'number', description: 'World x of the attacked place.' }, y: { type: 'number', description: 'World y of it.' },
      max_seconds: { type: 'integer', description: `Upper limit in seconds, 10 to ${MAX_FIGHT_SECONDS}; 60 is usual.` },
    },
  },
  routine: { name: FIGHT.name, version: FIGHT.version },
  effect: 'global', // walks and spends ammunition; nothing is built or taken
  deadlineSeconds: (i) => Math.min(Math.max(Number(i.max_seconds) || 60, 10), MAX_FIGHT_SECONDS) + 30 + APPROACH_MS / 1000,
  watch: (h) => {
    const died = hasDied(h);
    return async (): Promise<StopReason | undefined> => {
      if (interrupted && (await interrupted().catch(() => false))) return 'chat';
      return (await died?.()) ? 'died' : undefined;
    };
  },
  async run(h, i, ctx) {
    const target = { x: Number(i.x), y: Number(i.y) };
    // powerHands: the full set of hands (the guard has no narrower one for a routine that only walks and shoots).
    // still on the way when the attack ends: the walk is stopped (the board says so only while this agent is away from the place)
    const over = overAt.get(h.looks?.memory), ended = new AbortController();
    let there = false; // the body is within ARRIVE_TILES of where it fights from
    let asking = false, worth = true, blind = false, foes = false, health: number | null = null, hurtAt = -Infinity;
    const tellSeen = h.looks?.memory && placeSeenAt.get(h.looks.memory);
    const heldNow = async () => heldAt.get(h.looks?.memory)?.(target).catch(() => undefined); // no board this moment: as without it
    let holds: number | undefined;
    const poll = over && setInterval(() => {
      if (asking) return;
      asking = true;
      // not with an enemy on the screen, nor while something hurts the body
      void over(target).then(async (yes) => {
        const calm = !foes && Date.now() - hurtAt > STILL_LOSING_MS;
        if (yes && calm) ended.abort(new Error(OVER));
        else if (calm && !there && (holds = await heldNow())) ended.abort(new Error(HELD));
        else if (tellSeen && !blind) worth = await tellSeen.worth(target);
      }).catch(() => {}).finally(() => { asking = false; });
    }, OVER_POLL_MS);
    const signal = AbortSignal.any([...(ctx ? [ctx.signal] : []), ended.signal]);
    // The place on the map, before the walk and on it: no enemy there, or turrets that can beat them, and the walk is not made.
    const needless = async (): Promise<string | undefined> => {
      if (tellSeen && !(await tellSeen.worth(target).catch(() => true))) return undefined; // damage arrives: no look, go
      const seen = await lookAtAttack(h as unknown as AttackLookHands, target);
      if (!seen) { blind = true; return undefined; } // no radar there: the map will not show it on this trip
      const said = tellSeen ? await tellSeen.tell(target, seen).catch(() => undefined) : seen.enemies ? undefined : 'quiet' as const;
      if (said === 'quiet') return `the map shows no enemy at ${Math.round(target.x)}, ${Math.round(target.y)} any more: not walked there`;
      return said && `the turrets at ${Math.round(target.x)}, ${Math.round(target.y)} hold it (${seen.loaded.length} loaded, ${seen.enemies} enemies on the map): not walked there`;
    };
    let r: FightResult, spared = false; // spared: the map or the board said that nobody is needed there
    // turrets seen before this process started count too
    let known: SeenTurret[] = [];
    try { if (h.looks?.memory) known = knownTurrets(h.looks.memory, (await h.self()).tick); } catch { /* only notes */ }
    // A place at the team's outermost loaded turrets or before them is fought for from behind the turret nearest to it; a nest is gone to.
    let post: { x: number; y: number } | undefined;
    const off = (p: { x: number; y: number }) => Math.hypot(p.x - target.x, p.y - target.y);
    try { if (h.looks?.memory && !nestsFor(h as unknown as Parameters<typeof nestsFor>[0]).some((n) => off(n) <= NEST_TILES)) post = behindLine(target, [...await teamTurrets(h.looks.memory), ...known], POST_WITHIN); } catch { /* a busy board: as without turrets */ }
    // Where a worm the team knows reaches it does not stand: behind the nearest turret out of that reach, or it does not go at all.
    const body = await Promise.resolve(h.looks?.combat?.()).catch(() => undefined);
    /** What fell round the place, as the board knows it: the call that ends its rebuilding, when nobody can clear the worm. */
    const fallenThere = async (worm: Worm): Promise<string> => {
      const memory = h.looks?.memory, team = memory && nestTeam(memory);
      if (!team || !body) return '';
      try { return endIt(await team.board.losses(team.agent, (b) => b.list.filter((l) => !l.done && off(l) <= GIVEN_UP_TILES), { read: true }), [{ ...worm, worm: true }], noClearing(memory, body.tick)); } catch { return ''; } // a busy board
    };
    const nothing = (ok: boolean, reason: string, worm?: Worm, more = ''): ToolResult => {
      if (poll) clearInterval(poll);
      return { ok, reason, enemies_seen: {}, enemies_left: body?.enemies.filter((e) => e.kind !== 'turret' && e.kind !== 'unit-spawner').reduce((n, e) => n + e.count, 0) ?? 0, health: body?.health ?? null, max_health: body?.maxHealth ?? 250, magazines_left: (body?.magazines ?? 0) + (body?.spare ?? 0), destroyed: [], ...(worm ? { worm, advice: `${wormText(worm)}${more}` } : {}) } as unknown as ToolResult;
    };
    const place = `${Math.round(target.x)}, ${Math.round(target.y)}`;
    holds = await heldNow();
    if (holds) return nothing(true, `held by ${holds} turrets at ${place}: not walked there, keep on with your work`);
    let nests: ReturnType<typeof nestsFor> = [], guns: { x: number; y: number }[] = known;
    try { nests = nestsFor(h as unknown as Parameters<typeof nestsFor>[0]); guns = [...await teamTurrets(h.looks.memory), ...known]; } catch { /* only what is known here */ }
    const worms: Worm[] = nests.filter((n) => n.worm), atNest = nests.some((n) => off(n) <= NEST_TILES), hit = reaching(post ?? target, worms, WORM_CLEAR);
    const bad = body && notWhole(body, h.looks?.memory?.recall<DeathFact>(DEATH_KIND, 'me', { tick: body.tick, wall: 0 })?.value), before = !post && (beyondLine(target, guns) ?? 0) > 0;
    // a worm's reach is never walked into, also for a place at a nest: an attack call there would lead the body under it
    if (hit || (!atNest && bad && before)) {
      post = guns.filter((t) => off(t) <= POST_WITHIN).sort((a, b) => off(a) - off(b)).map((t) => behindTurret(t, target)).find((p) => !reaching(p, worms, WORM_CLEAR));
      if (!post && hit) return nothing(false, 'not walking there: a worm reaches that place', hit, await fallenThere(hit)); // no turrets near and no worm: it goes to the place, whole or not, or nobody would
    }
    const stays = (!!bad && !!post) || !!reaching(target, worms, WORM_CLEAR); // at the post, also when it is quiet there
    const seconds = Math.max(Number(i.max_seconds) || 60, 10), begun = Date.now();
    let shown = false, runs = false; // the place was on the screen; by the alerts the attack there goes on
    const go = (from: { x: number; y: number } | undefined, maxSeconds: number) => fight(powerHands(h) as unknown as FightHands, { target: from ?? target, ...(from ? { post: from } : {}), maxSeconds, signal,
        known, ...(worms.length ? { worms } : {}), needless: async () => { const why = await needless(); spared ||= !!why; return why; }, mayLook: () => worth && !blind, onLook: (c, acid) => {
          shown ||= c.half ? Math.abs(c.position.x - target.x) <= c.half.x && Math.abs(c.position.y - target.y) <= c.half.y : off(c.position) <= ARRIVE_TILES;
          runs = c.alerts.some((a) => off(a) <= SAME_TILES && c.tick - a.tick < HIT_TICKS);
          there = Math.hypot(c.position.x - (from ?? target).x, c.position.y - (from ?? target).y) <= ARRIVE_TILES;
          foes = threatening(c.enemies).length > 0;
          if (health !== null && c.health !== null && c.health < health - 0.5) hurtAt = Date.now();
          health = c.health;
          noteFoes(h.looks.memory, c, acid); noteTurrets(h.looks?.memory, c);
        } });
    try {
      r = await go(post, seconds);
      // Quiet at the post says nothing of a place it does not show, nor of an attack that goes on: on to the place itself.
      if (post && !stays && r.ok && !spared && !r.fell_back && !signal.aborted && (!shown || (runs && !Object.keys(r.enemies_seen).length))) {
        const first = r;
        post = undefined;
        r = await go(undefined, Math.max(10, seconds - (Date.now() - begun) / 1000));
        const most = { ...first.enemies_seen };
        for (const [name, n] of Object.entries(r.enemies_seen)) most[name] = Math.max(most[name] ?? 0, n);
        const given = (first.magazines_given ?? 0) + (r.magazines_given ?? 0);
        r = { ...r, enemies_seen: most, ...(given ? { magazines_given: given } : {}) };
      }
    } finally { if (poll) clearInterval(poll); }
    // the first stop counts: a chat line or a death before it keeps its own reason
    const stopped = ended.signal.aborted && signal.reason === ended.signal.reason && r.health !== null && r.reason.startsWith(`stopped: ${OVER}`);
    if (stopped) r = overResult(r, target);
    if (holds && r.health !== null && r.reason.startsWith(`stopped: ${HELD}`)) r = { ...r, ok: true, reason: `held by ${holds} turrets at ${place}: turned back to your work on the way` };
    const done = stopped && r.ok;
    // Turrets too few or the crowd too large (not merely hurt): the board does not call it there again until that changes.
    const f = r.fell_back;
    if (!r.ok && f && !f.why && (f.short || f.need) && r.health !== null && !signal.aborted) {
      await sentBackFrom.get(h.looks?.memory)?.(target).catch(() => {}); // no board this moment: it may be called again
    }
    try { // what was remembered around the fight may be untrue now; a fight that ended well is no news any more
      for (const k of ['around', 'at', 'inventory']) h.looks.changed(k);
      if (done || (r.ok && !r.fell_back)) tell(h.looks.memory, target.x, target.y, (await h.self()).tick);
    } catch { /* only notes */ }
    const advice = [ended.signal.aborted && signal.reason === ended.signal.reason && !r.enemies_left ? overAdvice(!!r.destroyed.length, lasersKnown(h.looks?.memory)) : '', r.turned_back && !done ? turnedBackText(lasersKnown(h.looks?.memory)) : '', r.fell_back && !done ? fallBackText(r.fell_back, lasersKnown(h.looks?.memory)) : '', post && !done && !r.fell_back ? `Fought from behind the loaded turret near ${Math.round(post.x)}, ${Math.round(post.y)}, not before it.` : '', r.worm ? wormText(r.worm) : ''].filter(Boolean).join(' ');
    return { ...r, ...(advice ? { advice } : {}) } as unknown as ToolResult;
  },
});
