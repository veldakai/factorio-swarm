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
  description: `Destroy a biter nest of at most ${MOST} spawners and worms together from inside a tank; the choice when big biters, spitters or big worms rule out clear_nest. x, y of the nest; dry_run true first: what stands there, what is missing, where turrets go, or which nest must go first. Bring, by nest size (spawners+worms): up to ${SMALL}: ${kit(SMALL)}; up to ${PLAIN}: ${kit(PLAIN)}; up to ${MEDIUM}: ${kit(MEDIUM)}; up to ${MOST}: ${kit(MOST)} (${SHELLS_ENOUGH * 100} % of the shells are enough to go); plus 60 coal (or 20 solid-fuel, 3 rocket-fuel), heavy-armor worn, your tank within 50 tiles or in the bag. It needs 18 free tiles for the tank on one side. A call takes up to ${MAX_SECONDS + HOME_SECONDS} seconds (above ${MEDIUM}: ${LARGE_SECONDS + HOME_SECONDS}); an attack on the base does not end it. On a break the same call goes on; above ${PLAIN} it gives the nest up when half the turrets are gone or the tank is under 40 % and cannot be repaired.`,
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
