// look_threats: the map opened round the agent, the nests and the pollution cloud read off what it shows, remembered for some
// minutes, answered in short lines with advice. Also the one-line reminder to look again. Advice only: nothing is blocked.
import type { Looks } from '../../rig/src/looks.ts';
import type { Memory, Clock } from '../../rig/src/memory.ts';
import { rememberedBurners } from '../../rig/src/routines/refuel.ts';
import { nearby, tick } from '../../rig/src/senses.ts';
import { placeNow } from '../../rig/src/place.ts';
import { seenKinds } from '../../rig/src/refuge.ts';
import { lasersKnown } from './losses-lasers.ts';
import { mediumSeen, tooStrong, tooStrongKinds, MEDIUM_PIERCING, PIERCING, nameSpawners, pentapodAdvice } from '../../rig/src/routines/clear-nest.ts';
import { tankAtHand } from '../../rig/src/drive.ts';
import { FETCH_TILES } from '../../rig/src/routines/drive-to.ts';
import { keepKinds } from './losses-nests.ts';
import { assess, direction, forgetNests, knownTo, MAX_NESTS, readThreats, seedNests, seenSoFar, standing, COMPASS, LINK_TILES, type NestBase, type ThreatRead, type Threats } from '../../rig/src/threats.ts';
import { MOST } from '../../rig/src/routines/tank-nest.ts';
import type { Hands, Tool } from './tools.ts';
import type { Upkeep, UpkeepReport } from './upkeep.ts';
import type { BorderRead } from './border.ts';

/** How long an answer is given again without opening the map (game ticks: 5 minutes). */
export const REMEMBER_TICKS = 18000;
/** A look older than this is worth repeating, and the reminder is said at most this often (10 game minutes). */
export const REMIND_TICKS = 36000;
/** With no look yet, the reminder waits for this many burning machines. */
export const REMIND_BURNERS = 5;
/** Half the side of the square shown on the map, widest first: a map window that cannot fit one gets the next. */
const RADII = [320, 224, 160, 96];
/** A nest base this small and this close is worth clearing early. */
export const SMALL = { spawners: 3, worms: 2, distance: 250 };
/** So many nest groups get a line each, the nearest first; of those after them so many are given by position. */
export const LISTED = 24, PLACED = 60;
/** Own gun turrets this near the suggested spot count towards the turrets advised. */
export const TURRET_NEAR = 18;

const at = (p: { x: number; y: number }) => `${Math.round(p.x)}, ${Math.round(p.y)}`;
const nestName = (b: NestBase) => `${b.spawners} spawner${b.spawners === 1 ? '' : 's'}, ${b.worms} worm${b.worms === 1 ? '' : 's'}`;

export function turretsFor(b: NestBase): number {
  const big = b.spawners + b.worms > 5;
  return b.pollution === 'on' ? (big ? 6 : 4) : big ? 4 : 2;
}
/** A spot on the way from the nearest machines to the nest: 12 tiles out, or halfway when the nest is closer than 24. */
export function turretSpot(b: NestBase): { x: number; y: number } {
  const dx = b.nearestNest.x - b.nearestMachine.x, dy = b.nearestNest.y - b.nearestMachine.y;
  const d = Math.hypot(dx, dy) || 1, step = Math.min(12, d / 2);
  return { x: Math.round(b.nearestMachine.x + (dx / d) * step), y: Math.round(b.nearestMachine.y + (dy / d) * step) };
}

/** The nests of one base: those linked to its nearest one, as assess() groups them. */
function membersOf(b: NestBase, nests: ThreatRead['nests']): ThreatRead['nests'] {
  const near = (p: { x: number; y: number }, q: { x: number; y: number }) => Math.hypot(p.x - q.x, p.y - q.y) <= LINK_TILES;
  const group = [b.nearestNest], left = [...nests];
  const found: ThreatRead['nests'] = [];
  for (let i = 0; i < group.length; i++)
    for (let j = left.length - 1; j >= 0; j--) if (near(group[i]!, left[j]!)) { const [n] = left.splice(j, 1); group.push(n!); found.push(n!); }
  return found;
}

/** lasers: laser turrets are researched, so no advice sends ammunition to a gun turret. pentapods: the nests of the read with
 *  their names, given on gleba only: no laser advice there, and the advice for a near nest is that of playbook gleba-base.
 *  unread: places this look did not reach. A group with its centre there and no pollution read near any of its nests is said to
 *  be unread, and nothing is advised for it. */
export function threatLines(t: Threats, radius: number, book = 'defence', lasers = false, pentapods?: ThreatRead['nests'], unread: (p: { x: number; y: number }) => boolean = () => false): string[] {
  const notRead = (b: NestBase) => b.pollution === 'no' && unread(b.center);
  if (pentapods) lasers = false;
  const lines: string[] = [];
  const reach = COMPASS.filter((d) => t.reach[d] !== undefined).map((d) => `${d} ${t.reach[d]}`);
  lines.push(reach.length ? `Pollution reaches from the base (tiles): ${reach.join(', ')}.` : 'No pollution on the map yet.');
  if (!t.machines) lines.push('None of your machines is in the area shown: distances are from where you stand.');
  // on gleba: what the rafts of a group are, as far as their names are known
  const rafts = (b: NestBase): string => {
    const s = pentapods ? membersOf(b, pentapods).filter((n) => !n.worm) : [];
    if (!s.length) return '';
    if (s.every((n) => n.name === 'gleba-spawner-small')) return 'only small egg rafts; ';
    return s.some((n) => n.name && n.name !== 'gleba-spawner-small') ? 'has bigger egg rafts; ' : 'raft sizes not seen; ';
  };
  const nearest = [...t.bases].sort((a, b) => a.distance - b.distance);
  const full = nearest.filter((b, i) => i < LISTED || rafts(b) === 'only small egg rafts; '), rest = nearest.filter((b) => !full.includes(b));
  for (const b of full) {
    const state = notRead(b) ? 'remembered, pollution there not read' : b.pollution === 'on' ? 'pollution is on it' : b.pollution === 'near' ? 'pollution is near it' : 'no pollution near it';
    lines.push(`Nest at ${at(b.center)}, ${b.direction}, ${Math.round(b.distance)} tiles from your machines: ${nestName(b)}; ${rafts(b)}${state}.`);
  }
  if (rest.length) lines.push(`${rest.length} more nest groups farther off, at ${rest.slice(0, PLACED).map((b) => at(b.center)).join('; ')}${rest.length > PLACED ? ` and ${rest.length - PLACED} more (walk towards them and call look_threats again after 5 minutes to see those)` : ''}.`);
  const threat = t.bases.filter((b) => b.pollution !== 'no');
  for (const b of threat.slice(0, 2)) {
    const why = b.pollution === 'on' ? 'Pollution reaches' : 'Pollution is close to';
    const spot = turretSpot(b), side = direction(t.base, b.nearestNest);
    const standing = t.turrets.filter((p) => Math.hypot(p.x - spot.x, p.y - spot.y) <= TURRET_NEAR).length;
    const more = turretsFor(b) - standing;
    const stand = `${standing} gun turret${standing === 1 ? ' stands' : 's stand'}`;
    const advice = lasers ? `Have ${turretsFor(b)} laser-turrets on power on the ${side} side of the base at about ${at(spot)}.${standing ? ` ${stand} there: take ${standing === 1 ? 'it' : 'them'} down with robot_remove once the lasers have power; their rounds go to military science.` : ''}`
      : more <= 0 ? `${stand} at about ${at(spot)} already: keep ${standing === 1 ? 'it' : 'each'} loaded.`
      : `${standing ? `${stand} there already. ` : ''}Put ${more}${standing ? ' more' : ''} gun turret${more === 1 ? '' : 's'} with 10 firearm magazines each on the ${side} side of the base at about ${at(spot)}.`;
    lines.push(`${why} the nest at ${at(b.center)} (${b.direction})${b.pollution === 'on' ? ': attacks come' : ''}. ${advice}`);
  }
  if (!threat.length) lines.push(t.bases.length ? 'No attack expected from these yet.' : `Nothing near: no nest charted within about ${radius} tiles.`);
  const small = t.bases.filter((b) => b.spawners <= SMALL.spawners && b.worms <= SMALL.worms && b.distance <= SMALL.distance && !notRead(b)).sort((a, b) => a.distance - b.distance)[0];
  if (small && pentapods) lines.push(`Pentapod nest at ${at(small.center)} (${nestName(small)}): ${pentapodAdvice(membersOf(small, pentapods))}`);
  else if (small) lines.push(`The small nest at ${at(small.center)} (${nestName(small)}) is near enough to clear: ${lasers ? `call laser_strike at ${at(small.center)} with dry_run true` : 'turret creep with 4 or more turrets, spare magazines, and a teammate or the human told in chat'} (playbook ${book}).`);
  lines.push('Places outside your view are as the map shows them.');
  return lines;
}

/** What to do about a nest clear_nest refuses, with a tank at hand. */
export const tankStep = (p: { x: number; y: number }): string => `your tank is at hand: call tank_nest at ${at(p)} with dry_run true, it clears up to ${MOST} spawners and worms together`;

/** Whether a tank is at hand for tank_nest; what cannot be read counts as none. */
export const hasTank = async (h: Pick<Hands, 'self' | 'looks'>): Promise<boolean> => {
  try { const p = (h.looks as unknown as Looks).p; return await tankAtHand(p.bridge, p.name, (await h.self()).inventory ?? [], FETCH_TILES); } catch { return false; }
};

/** The advice to clear a nest, turned round once clear_nest refuses every nest: else the two send each other in a circle. tank: one is at hand. */
export function noCircle(lines: string[], owner: object, tank = false, lasers = false, laserTurrets = lasers): string[] {
  const surface = placeNow(owner).surface;
  if (!tooStrong(owner, surface)) {
    if (!mediumSeen(owner, surface)) return lines;
    return lines.map((l) => (l.startsWith('The small nest at ') ? l.replace('spare magazines', `${MEDIUM_PIERCING} ${PIERCING} (medium biters or spitters were seen on this map)`) : l));
  }
  return lines.map((l) => (l.startsWith('The small nest at ') ? `${l.slice(0, l.indexOf(' is near enough'))} is near, but do not clear it: ${tooStrongKinds(seenKinds(owner, surface)).join(' and ')} seen on this map and clear_nest refuses; ${lasers ? `call laser_strike at ${at(spotOf(l))} with dry_run true.` : `${tank ? `${tankStep(spotOf(l))}.` : 'a tank is what clears it.'} Hold that side with ${laserTurrets ? 'laser-turrets on power' : 'gun turrets'} (playbook defence).`}` : l));
}

/** Whether the last look at the research screen showed robots and laser turrets researched. */
export const hasLasers = (memory: Memory): boolean => {
  const done = memory.recall<{ researched?: string[] }>('technologies', 'me', { tick: 0, wall: 0 })?.value.researched ?? [];
  return done.includes('laser-turret') && done.includes('construction-robotics');
};

/** The same for artillery. */
export const hasArtillery = (memory: Memory): boolean =>
  !!memory.recall<{ researched?: string[] }>('technologies', 'me', { tick: 0, wall: 0 })?.value.researched?.includes('artillery');

const spotOf = (line: string) => { const [, x, y] = /at (-?\d+), (-?\d+)/.exec(line)!; return { x: Number(x), y: Number(y) }; };

/** last: the game tick of the look that had the nest, for one the newest look did not reach. */
type Remembered = { lines: string[]; radius: number; nests?: (Parameters<typeof seedNests>[1][number] & { last?: number })[] };

/** Before a walk: after a restart the nests under fog are those the agent's memory holds. */
export function recallNests(looks: unknown): void {
  const l = looks as Partial<Looks> | undefined;
  const bridge = l?.p?.bridge, nests = l?.memory?.recall<Remembered>('threats', 'me', { tick: 0, wall: 0 })?.value.nests;
  if (bridge && nests) seedNests(bridge, nests);
  if (bridge && l!.memory) void keepKinds(l!.memory, bridge).catch(() => {}); // the team's file is read at once, written when the lock is free
}

/** Nests seen to be gone leave the client's memory and the remembered look, so a restart does not bring them back. */
export function dropNests(looks: unknown, gone: (n: { x: number; y: number }) => boolean): void {
  const l = looks as Partial<Looks> | undefined;
  if (l?.p?.bridge) forgetNests(l.p.bridge, gone);
  const old = l?.memory?.recall?.<Remembered>('threats', 'me', { tick: 0, wall: 0 });
  const nests = old?.value.nests?.filter((n) => !gone(n));
  if (!old || !nests || nests.length === old.value.nests!.length) return;
  l!.memory!.remember('threats', 'me', { ...old.value, nests }, { tick: old.tick, wall: old.wall });
  l!.memory!.invalidate('threats', 'me'); // its lines still name them
}

/** More of ours than this on one map is not expected; the nearest to its middle are kept. */
const MOST_OWN = 2000;
/** Our roboports and artillery turrets on the map that is open on this box. */
async function ownGuns(p: Looks['p'], box: NonNullable<BorderRead['box']>): Promise<Pick<BorderRead, 'ports' | 'guns' | 'unread'>> {
  const { left_top: a, right_bottom: z } = box;
  try {
    const list = (await nearby(p.bridge, p.name, Math.hypot(z.x - a.x, z.y - a.y) / 2, { center: { x: (a.x + z.x) / 2, y: (a.y + z.y) / 2 }, names: ['roboport', 'artillery-turret'], resources: false, limit: MOST_OWN }))
      .filter(({ position: q }) => q.x >= a.x && q.x < z.x && q.y >= a.y && q.y < z.y);
    const of = (name: string) => list.filter((e) => e.name === name).map((e) => ({ x: e.position.x, y: e.position.y }));
    return { ports: of('roboport'), guns: of('artillery-turret') };
  } catch (e) { return { unread: `our roboports and guns could not be read: ${(e instanceof Error ? e.message : String(e)).slice(0, 120)}` }; }
}

/** For the combat role: the map opened over the base and the cloud (around `from`), and what it shows, the team's nests among them; for the border our roboports and guns too. */
export async function lookTargets(h: Pick<Hands, 'looks' | 'closeMap'>, from: { x: number; y: number }, border = false): Promise<BorderRead | undefined> {
  const looks = h.looks as unknown as Looks;
  recallNests(looks);
  for (const radius of RADII) {
    try {
      const shown = await looks.map({ left_top: { x: from.x - radius, y: from.y - radius }, right_bottom: { x: from.x + radius, y: from.y + radius } }, { refresh: true, keepOpen: true });
      if (!shown.ok) { if (/fit/.test(shown.reason)) continue; return undefined; }
      const told = ((await knownTo(looks.p.bridge)?.dangers().catch(() => [])) ?? []).filter((n) => !n.died);
      const box = shown.value.rect;
      return { ...await readThreats(looks.p.bridge, looks.p.name, box, told), from, ...(border ? { box, ...await ownGuns(looks.p, box) } : {}) };
    } finally {
      await h.closeMap().catch(() => {});
    }
  }
  return undefined;
}

export const lookThreatsTool = (book: () => string = () => 'defence'): Tool => ({
  name: 'look_threats',
  description:
    `Open the map round you and check the biter threat: how far pollution reaches, every nest group read now or seen before by you or the team (nearest first, ${LISTED} with direction and distance, the rest by position), whether pollution is on them (attacks come), ` +
    'and what to do (where to put gun turrets, which small nest to clear). Use it when the base burns coal or ore is mined, again about every 10 minutes. ' +
    'Only charted land. The answer is remembered for 5 minutes. Takes no arguments.',
  input_schema: { type: 'object', properties: {}, required: [], additionalProperties: false },
  effect: 'read',
  async run(h) {
    const looks = h.looks as unknown as Looks; // the sense needs the bridge; it only reads
    const now: Clock = { tick: await tick(looks.p.bridge), wall: Date.now() };
    const old = looks.memory.recall<Remembered>('threats', 'me', now);
    recallNests(looks);
    if (old && !old.invalid && old.ageTicks <= REMEMBER_TICKS) return { ok: true, lines: noCircle(old.value.lines, looks.p.bridge, await hasTank(h), hasLasers(looks.memory), lasersKnown(looks.memory)), age_ticks: old.ageTicks, remembered: true };
    if (old) looks.memory.invalidate('threats', 'me');
    const me = await h.self();
    let from = me.position;
    let why = 'the map did not open';
    for (const radius of RADII) {
      try {
        const shown = await looks.map({ left_top: { x: from.x - radius, y: from.y - radius }, right_bottom: { x: from.x + radius, y: from.y + radius } }, { refresh: true, keepOpen: true });
        if (!shown.ok) { why = shown.reason; await h.closeMap(); if (/fit/.test(why)) continue; break; }
        const told = ((await knownTo(looks.p.bridge)?.dangers().catch(() => [])) ?? []).filter((n) => !n.died);
        const read = await readThreats(looks.p.bridge, looks.p.name, shown.value.rect, told);
        const { left_top: a, right_bottom: z } = shown.value.rect;
        const outside = (n: { x: number; y: number }) => n.x < a.x || n.x >= z.x || n.y < a.y || n.y >= z.y;
        // what this look did not reach, as remembered: by this agent, by the team, and by this client since it started
        const remembered = standing(looks.p.bridge, [...(old?.value.nests ?? []), ...told, ...seenSoFar(looks.p.bridge)].filter(outside))
          .map((n) => ({ x: n.x, y: n.y, worm: !!n.worm, ...(n.name ? { name: n.name } : {}) }))
          .filter((n, k, all) => all.findIndex((m) => Math.hypot(m.x - n.x, m.y - n.y) < 1.5) === k);
        // on gleba the advice goes by the spawners' names; one under fog is not asked about, and counts as not small unless named before
        const pentapods = me.surface === 'gleba'
          ? [...await nameSpawners(looks.p.bridge, looks.p.name, read.nests.filter((n) => !n.fogged)), ...read.nests.filter((n) => n.fogged), ...remembered]
          : undefined;
        const lines = threatLines(assess({ ...read, nests: [...read.nests, ...remembered] }, from), radius, book(), lasersKnown(looks.memory), pentapods, outside);
        // a fogged nest was not seen by this look: it keeps the time of its last sighting, 0 when none is known
        const seenAt = new Map((old?.value.nests ?? []).map((n) => [`${n.x},${n.y}`, n.last ?? old!.tick]));
        const listed = read.nests.map(({ fogged, ...n }) => (fogged ? { ...n, last: seenAt.get(`${n.x},${n.y}`) ?? 0 } : n));
        const beyond = (old?.value.nests ?? []).filter((n) => outside(n)
          || (read.nests.length >= MAX_NESTS && !read.nests.some((m) => Math.hypot(m.x - n.x, m.y - n.y) < 1.5)))
          .map((n) => ({ ...n, last: n.last ?? old!.tick })); // a cut off read drops nothing
        looks.memory.remember('threats', 'me', { lines, radius, nests: [...beyond, ...listed] }, now); // the nests survive a restart here
        return { ok: true, lines: noCircle(lines, looks.p.bridge, await hasTank(h), hasLasers(looks.memory), lasersKnown(looks.memory)), age_ticks: 0, remembered: false };
      } catch (e) {
        why = e instanceof Error ? e.message : String(e);
        break;
      } finally {
        await h.closeMap().catch(() => {});
      }
    }
    return { ok: false, reason: `could not look for threats: ${why}` };
  },
});
export const lookThreats: Tool = lookThreatsTool();

/** The burner machines Memory knows, belt-fed ones too: they make pollution like the others. */
function knownBurners(memory: Memory, now: Clock): number {
  // rememberedBurners leaves out what a belt feeds (it lists what to fuel by hand): shown no "fed" marks, it lists them all.
  const all = { keys: (kind: string) => (kind === 'fed' ? [] : memory.keys(kind)), recall: memory.recall.bind(memory) };
  return rememberedBurners(all as unknown as Memory, now).length;
}

/** The reminder, when one is due; saying it is remembered, so it comes at most once per REMIND_TICKS. */
export function threatsReminder(memory: Memory, now: Clock): string | undefined {
  const seen = memory.recall('threats', 'me', now);
  if (seen ? seen.ageTicks <= REMIND_TICKS : knownBurners(memory, now) < REMIND_BURNERS) return undefined;
  const said = memory.recall('threats_reminded', 'me', now);
  if (said && said.ageTicks < REMIND_TICKS) return undefined;
  memory.remember('threats_reminded', 'me', true, now);
  return seen
    ? `Biter check: your last look_threats is ${Math.round(seen.ageTicks / 3600)} minutes old; call look_threats when it suits.`
    : 'Biter check: the base makes pollution and you have not looked for nests; call look_threats when it suits.';
}

/** A reminder is told to the model and is nothing else: the driver keeps it out of the "low" line, which wakes waits. */
export type ReminderReport = UpkeepReport & { reminder: true };

/** The upkeep step, with the reminder on a step that has nothing else to say. */
export function withThreatsReminder(step: Upkeep['step'], memory: Memory, tickNow: () => Promise<number>): Upkeep['step'] {
  return async (s) => {
    const r = await step(s);
    if (r) return r;
    const line = threatsReminder(memory, { tick: await tickNow(), wall: Date.now() });
    return line ? ({ line, ran: false, ok: true, reminder: true } satisfies ReminderReport) : undefined;
  };
}
