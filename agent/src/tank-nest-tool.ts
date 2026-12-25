// The tank_nest tool: opens the map on the nest, then clears it from inside a tank with a block of turrets behind it
// (rig/src/routines/tank-nest.ts). The model names the nest; the driving, shooting and going back are code.
import { endWanted, type StopReason } from '../../rig/src/cancel.ts';
import { readVehicle } from '../../rig/src/drive.ts';
import type { Looks } from '../../rig/src/looks.ts';
import type { Player } from '../../rig/src/player.ts';
import { inSight, linkedBase, noteSight, sightAge, type Nest } from '../../rig/src/routines/clear-nest.ts';
import { HOME_SECONDS, LARGE_SECONDS, MAX_SECONDS, MEDIUM, MOST, needs, PLAIN, SHELLS_ENOUGH, SMALL, tankNest, TANK_NEST, type Block, type TankNestResult } from '../../rig/src/routines/tank-nest.ts';
import type { Pos } from '../../rig/src/senses.ts';
import { shootFrom, type Fired } from '../../rig/src/tank.ts';
import { knownTo, MAX_NESTS, readThreats } from '../../rig/src/threats.ts';
import { carBook, driveHands } from './hands-guard.ts';
import { keepKinds } from './losses-nests.ts';
import { oldSight } from './nest-tool.ts';
import { lookOwnTank, ownTank } from './own-tank.ts';
import { ago } from './seen-lying.ts';
import { dropNests, recallNests } from './threats-tool.ts';
import { hasDied, type Hands, type Tool, type ToolResult } from './tools.ts';

/** Half the side of the map looked at, widest first: the nest, the block 58 tiles off, and the nests that block has to keep from. */
const HALVES = [200, 160, 120];
/** Seconds after the time of a call until the loop gives it up: the way back, the repair, the map. */
const MARGIN_SECONDS = 60;
const NEWS_HALF = 110;
const KEPT = 'tank_nest';

/** Opens the map there and reads the nests it shows, those the team told of among them, and the own turrets; closes it. */
async function lookThere(looks: Looks, at: Pos): Promise<{ nests: Nest[]; turrets: Pos[] }> {
  const { bridge, name } = looks.p;
  let why = 'the map did not open';
  try {
    for (const r of HALVES) {
      const shown = await looks.map({ left_top: { x: at.x - r, y: at.y - r }, right_bottom: { x: at.x + r, y: at.y + r } }, { refresh: true, keepOpen: true });
      if (!shown.ok) { why = shown.reason; await looks.p.closeMap(); if (/fit/.test(why)) continue; break; }
      recallNests(looks); // after a restart the fogged nests are only in the agent's memory
      const { left_top: a, right_bottom: b } = shown.value.rect;
      const t = await readThreats(bridge, name, shown.value.rect, ((await knownTo(bridge)?.dangers().catch(() => [])) ?? []).filter((n) => !n.died));
      const now = await inSight(bridge, name, t.nests);
      noteSight(bridge, t.nests.filter((_, k) => now[k]));
      if (t.nests.length < MAX_NESTS) dropNests(looks, (n) => n.x >= a.x && n.x < b.x && n.y >= a.y && n.y < b.y && !t.nests.some((m) => Math.hypot(m.x - n.x, m.y - n.y) < 1.5));
      return { nests: t.nests, turrets: t.turrets };
    }
  } finally {
    await looks.p.closeMap().catch(() => {});
  }
  throw new Error(`could not look at the map there: ${why}`);
}

/** For self-defence: the tank the agent sits in shoots where it stands until nothing is in reach or until holds. */
export const tankShoots = (h: Hands, maxMs: number, until?: (s: { health: number; maxHealth: number }) => boolean): Promise<Fired> => shootFrom(driveHands(h) as unknown as Player, { gun: 'machine gun', maxMs, ...(until ? { until } : {}) });

const kit = (size: number) => { const n = needs([], size); return `${n.shells} cannon-shell, ${n.magazines} piercing-rounds-magazine, ${n.turrets} gun-turret, ${n.packs} repair-pack`; };

/** The tool; interrupted tells when a chat line is waiting; note, for tests, gets the routine's steps. */
export const tankNestTool = (interrupted?: () => Promise<boolean>, note?: (line: string) => void, run: typeof tankNest = tankNest): Tool => ({
  name: 'tank_nest',
  description:
    `Destroy a biter nest of at most ${MOST} spawners and worms together from inside a tank, also when big biters, spitters and big worms are there (clear_nest refuses those). You only name the nest: it drives to 58 tiles from it, puts gun turrets down with a lane between them, shoots the nest from the tank, drives back to them when many biters follow (above ${PLAIN} together to a place behind them), repairs, and picks the turrets up at the end. ` +
    `Bring in your bag, by spawners and worms together: up to ${SMALL}: ${kit(SMALL)}; up to ${PLAIN}: ${kit(PLAIN)}; up to ${MEDIUM}: ${kit(MEDIUM)}; up to ${MOST}: ${kit(MOST)}; of the shells ${SHELLS_ENOUGH * 100} % are enough to go. Also 60 coal (or 20 solid-fuel, 3 rocket-fuel), heavy-armor or better worn, your tank within 50 tiles or in the bag. What lies in its gun and trunk counts, also when you parked it farther away: dry_run then says where it stands, what it held and to walk to it. ` +
    `First call it with dry_run true: it says what stands there as far as the team has seen it, what is lacking, where the turrets go and the way there, or which other nest has to go first. A nest with no side where a tank has room to turn (18 tiles free of water, cliffs and trees up to it) it refuses and names the side that came nearest: take another nest. With solid-fuel or rocket-fuel instead of coal the tank gets out of spitter acid better. A call takes up to ${MAX_SECONDS + HOME_SECONDS} seconds, above ${MEDIUM} together up to ${LARGE_SECONDS + HOME_SECONDS}. Above ${PLAIN}, with half the turrets gone or the tank under 40 % and not repairable, it gives the nest up, drives back and leaves the turrets. When it breaks off (time, a new order, tank under 40 % health, no shells) you sit in the tank between the turrets, and the same call goes on from there; above ${PLAIN} a tank under 40 % that cannot be repaired does not wait there: it gives the nest up as said. An attack on the base does not end it.`,
  input_schema: {
    type: 'object', additionalProperties: false, required: ['x', 'y', 'dry_run'],
    properties: {
      x: { type: 'number', description: 'World x of the nest.' }, y: { type: 'number', description: 'World y of it.' },
      dry_run: { type: 'boolean', description: 'true: only look at the map and report, do not go.' },
    },
  },
  routine: { name: TANK_NEST.name, version: TANK_NEST.version },
  effect: 'global', // turrets go down far from the base and come back
  ownAlarm: true,
  // The size is only known once the call has looked: the routine keeps to its own shorter limit for up to MEDIUM.
  deadlineSeconds: (i) => (i.dry_run ? 60 : Math.max(MAX_SECONDS, LARGE_SECONDS) + HOME_SECONDS + MARGIN_SECONDS),
  // Chat is not watched here: a stopped call may send no input, and the tank has to come back first (the routine asks).
  watch: (h) => {
    const died = hasDied(h);
    return async (): Promise<StopReason | undefined> => ((await died?.()) ? 'died' : undefined);
  },
  async run(h: Hands, i) {
    const looks = h.looks as unknown as Looks, p = driveHands(h) as unknown as Player, target = { x: Number(i.x), y: Number(i.y) }, book = carBook(h);
    const memory = (h.looks as Partial<Looks>).memory, clock = { tick: 0, wall: Date.now() };
    const kept = memory?.recall?.<Block>(KEPT, 'block', clock)?.value;
    const again = kept && Math.hypot(kept.centre.x - target.x, kept.centre.y - target.y) < 140 ? kept : undefined;
    let seen: Nest[] = [], stood: Pos | undefined;
    const unread = await lookOwnTank(h), me = memory && await p.self?.().then((s) => s.position, () => undefined), own = me && ownTank(h, memory, me);
    const r: TankNestResult = await run(p, {
      target, dryRun: i.dry_run === true, ...(again ? { again } : {}), ...(note ? { note } : {}),
      look: async () => { const l = await lookThere(looks, target); seen = l.nests; return l; },
      news: async (from) => (await readThreats(p.bridge, p.name, { left_top: { x: from.x - NEWS_HALF, y: from.y - NEWS_HALF }, right_bottom: { x: from.x + NEWS_HALF, y: from.y + NEWS_HALF } })).nests,
      ask: async () => endWanted() || !!(await interrupted?.()),
      ...(own && !own.inSight ? { away: { position: own.position, ...(own.holds ? { holds: own.holds } : {}) } } : {}),
      ...(book ? { mine: (c) => book.owns(c.name, c.position, c) } : {}), boarded: (at) => { stood = at; },
    });
    if (book && stood) { // drive_to finds the tank again by this record
      const v = await readVehicle(p.bridge, p.name).catch(() => null);
      if (v) book.moved('tank', stood, v.position, true, { speed: v.speed, tick: v.tick }); else if (r.tank_health === 'destroyed') book.gone('tank', stood);
    }
    if (i.dry_run !== true) await lookOwnTank(h); // where it stands now and what is left in it
    if (memory) await keepKinds(memory, p.bridge).catch(() => {}); // what the run met is known after a restart
    const { killed, left, standing, tank, ...rest } = r;
    const said = { ...rest, ...(tank ? { tank: { ...tank, ...(tank.where === 'away' && own?.seen ? { seen: ago(Date.now() - own.seen) } : {}), ...(own?.holds?.maxHealth ? { health: own.holds.health, max_health: own.holds.maxHealth } : {}) } } : {}), ...(unread ? { tank_unread: unread } : {}), spawners_left: left.filter((n) => !n.worm).length, worms_left: left.filter((n) => n.worm).length };
    if (i.dry_run === true) { const old = r.ok ? oldSight(sightAge(p.bridge, linkedBase(seen, target))) : undefined; return { ...said, ...(old ? { sight: old } : {}) } as unknown as ToolResult; }
    if (killed.length) dropNests(h.looks, (n) => killed.some((m) => Math.hypot(m.x - n.x, m.y - n.y) < 1.5));
    if (memory) { if (standing) memory.remember(KEPT, 'block', standing, clock); else if ((again && r.cleared) || r.broke_off) memory.forget(KEPT, 'block'); }
    try { for (const k of ['around', 'at', 'inventory', 'map', 'threats']) h.looks.changed(k); h.looks.memory.invalidate('threats', 'me'); } catch { /* only notes */ }
    return { ...said, ...(killed.length ? { killed: `${killed.filter((n) => !n.worm).length} spawners, ${killed.filter((n) => n.worm).length} worms` } : {}) } as unknown as ToolResult;
  },
});
