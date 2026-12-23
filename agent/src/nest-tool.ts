// The clear_nest tool: reads the nest off the map as a player would, then runs the turret creep (rig/src/routines/clear-nest.ts).
import type { Looks } from '../../rig/src/looks.ts';
import { readCombat } from '../../rig/src/combat.ts';
import type { StopReason } from '../../rig/src/cancel.ts';
import { readThreats } from '../../rig/src/threats.ts';
import { clearNest, bring, lacking, linkedBase, mergeNests, readScreen, tooBig, biters, CLEAR_NEST, PIERCING, MEDIUM_SPAWNERS, MEDIUM_SMALL, MEDIUM_WORMS, MEDIUM_NEST, MEDIUM_TURRETS, MEDIUM_AMMO, MEDIUM_PIERCING, CROWD_MEASURED, SEE_HALF, MAX_NOTCHES, MAX_CLEAR_SECONDS, HOME_MAX_MS, MAX_SPAWNERS, MAX_WORMS, MAX_NEST, WIDE_SPAWNERS, WIDE_WORMS, WIDE_NEST, WIDE_TURRETS, WIDE_AMMO, NEST_RADIUS, TURRET, type Nest, type NestHands } from '../../rig/src/routines/clear-nest.ts';
import { LINK_TILES } from '../../rig/src/threats.ts';
import { dropNests, recallNests } from './threats-tool.ts';
import { powerHands } from './hands-guard.ts';
import { hasDied, type Hands, type Tool, type ToolResult } from './tools.ts';

/** As far round the target as the map is read: a base reaches past the point aimed at. */
const MAP_RADIUS = NEST_RADIUS + 2 * LINK_TILES;

/** The biters on screen zoomed out as far as the run does, then zoomed back. */
async function lookAround(h: NestHands): Promise<number> {
  let zoomed = 0;
  try {
    for (; zoomed < MAX_NOTCHES; zoomed++) {
      const { box } = await readScreen(h.bridge, h.name);
      if ((box.y2 - box.y1) / 2 >= SEE_HALF) break;
      await h.wheel(-1);
      await new Promise((r) => setTimeout(r, 150));
    }
    return biters(await readCombat(h.bridge, h.name));
  } finally {
    if (zoomed) await h.wheel(zoomed);
  }
}

const STEEL_FOR_ARMOUR = 50;
/** What to say about armour: none worn, or the steel for heavy armour is in the bag. */
export function armourAdvice(worn: string | null, steel: number): string | undefined {
  if (worn && (worn !== 'light-armor' || steel < STEEL_FOR_ARMOUR)) return undefined;
  return steel >= STEEL_FOR_ARMOUR ? 'you carry the steel: call gear_up first, it makes and wears heavy armour'
    : `you wear no armour: call gear_up (heavy armour takes ${STEEL_FOR_ARMOUR} steel-plate and its research)`;
}

type Charted = { nests: Nest[]; own: { x: number; y: number }[]; standing: (t: { x: number; y: number }) => boolean };

/** Open the map on the nest, read every worm, spawner and own turret it shows there, close it. */
async function charted(h: Hands, x: number, y: number): Promise<Charted> {
  const looks = h.looks as unknown as Looks; // the sense needs the bridge; it only reads
  const r = MAP_RADIUS;
  try {
    const shown = await looks.map({ left_top: { x: x - r, y: y - r }, right_bottom: { x: x + r, y: y + r } }, { refresh: true, keepOpen: true });
    if (!shown.ok) throw new Error(`could not look at the map there: ${shown.reason}`);
    recallNests(looks); // after a restart the fogged nests are only in the agent's memory
    const t = await readThreats(looks.p.bridge, looks.p.name, shown.value.rect);
    const { left_top: a, right_bottom: b } = shown.value.rect;
    const listed = (n: { x: number; y: number }) => t.nests.some((m) => Math.hypot(m.x - n.x, m.y - n.y) < 1.5);
    dropNests(looks, (n) => n.x >= a.x && n.x < b.x && n.y >= a.y && n.y < b.y && !listed(n));
    // A turret left out there that the map does not show has been fetched; off the map nothing is known.
    return { nests: t.nests, own: t.turrets, standing: (p) => p.x < a.x || p.x > b.x || p.y < a.y || p.y > b.y || t.turrets.some((u) => Math.hypot(u.x - p.x, u.y - p.y) < 1.5) };
  } finally {
    await h.closeMap().catch(() => {});
  }
}

/** Nests a call began on and did not clear, per player: the next call there goes on with less. Lost with the process. */
export const begun = new WeakMap<object, { at: { x: number; y: number }; left: { x: number; y: number }[] }>();
const goingOn = (key: object, base: Nest[], standing: Charted['standing']) => {
  const b = begun.get(key);
  return b && base.some((n) => Math.hypot(n.x - b.at.x, n.y - b.at.y) <= NEST_RADIUS) ? { left: b.left.filter(standing) } : undefined;
};

/** The tool; interrupted tells when a chat line is waiting. */
export const nestTool = (interrupted?: () => Promise<boolean>): Tool => ({
  name: 'clear_nest',
  description:
    `Destroy a biter nest (at most ${MAX_SPAWNERS} spawners and ${MAX_WORMS} small worms, ${MAX_NEST} of both together; or up to ${WIDE_SPAWNERS} spawners and ${WIDE_WORMS} small worms, ${WIDE_NEST} together, with ${WIDE_TURRETS} gun-turret and ${WIDE_AMMO} firearm-magazine; or with a medium worm up to ${MEDIUM_SPAWNERS} spawners, ${MEDIUM_SMALL} small and ${MEDIUM_WORMS} medium worm, ${MEDIUM_NEST} together, with ${MEDIUM_TURRETS} gun-turret, ${MEDIUM_AMMO} magazines of which ${MEDIUM_PIERCING} piercing-rounds-magazine, a submachine-gun and heavy armor worn; counting all linked to the one aimed at; bigger ones and big worms it refuses) by turret creep and come back: puts gun turrets in range, loads them, shoots what charges, moves the turrets forward and picks them up after. On a nest of more than 2 spawners or 3 worms it first stands a group of turrets far out and draws the biters onto it. ` +
    'With about 10 biters or more on the way it stands a group of turrets where it is and goes on group by group; above 45 it first draws them back to turrets (at most 4 times): bring 14 gun-turret and 500 firearm-magazine then. ' +
    'Bring a gun with ammunition (submachine gun is best; piercing-rounds-magazine counts too and is better). Up to 2 spawners and 3 worms: at least 4 gun-turret and 80 firearm-magazine. Bigger: 8 to 12 gun-turret and 300 to 400 firearm-magazine (dry_run says; for 5 spawners or more than 3 worms 12 turrets, 400 magazines and a submachine gun, as measured; past the first size the numbers above), and teammates hold the base turrets meanwhile. x, y: the nest, from look_threats. Say in chat that you go. ' +
    'First call it with dry_run true: it says what you lack, what this nest needs (bring) and how big it is. If it breaks off or the time runs out, call it again to go on: less is asked for then, except the full kit while a medium worm lives (turrets still standing there count). It ends when the nest is gone, when you are too hurt, half the turrets are lost, parts or time run out, no ground takes a turret, you die, or a person writes in chat (noticed once no worm reaches you and no biters are near; it says where turrets were left, fetch those later). However it ends, it first walks you out of the reach of every living worm. A NOW order on the team board and an attack on the base do not end it: you see them when it returns.',
  input_schema: {
    type: 'object', additionalProperties: false, required: ['x', 'y', 'max_seconds', 'dry_run'],
    properties: {
      x: { type: 'number', description: 'World x of the nest.' }, y: { type: 'number', description: 'World y of it.' },
      max_seconds: { type: 'integer', description: `Seconds for the way out and the fight, 60 to ${MAX_CLEAR_SECONDS}; 240 is usual, 420 for a large nest. The walk home comes on top (at most ${HOME_MAX_MS / 1000} s).` },
      dry_run: { type: 'boolean', description: 'true: only look and report, do not go.' },
    },
  },
  routine: { name: CLEAR_NEST.name, version: CLEAR_NEST.version },
  effect: 'global', // turrets go down far from the base and come back
  deadlineSeconds: (i) => (i.dry_run ? 60 : Math.min(Math.max(Number(i.max_seconds) || MAX_CLEAR_SECONDS, 60), MAX_CLEAR_SECONDS) + 45 + HOME_MAX_MS / 1000),
  // Chat is not watched here: a stopped call may send no input, and the body has to walk out first (the routine asks).
  watch: (h) => {
    const died = hasDied(h);
    return async (): Promise<StopReason | undefined> => ((await died?.()) ? 'died' : undefined);
  },
  async run(h, i, ctx) {
    const target = { x: Number(i.x), y: Number(i.y) };
    const hands = powerHands(h) as unknown as NestHands;
    let nests: Nest[], own: Charted['own'], standing: Charted['standing'];
    try { ({ nests, own, standing } = await charted(h, target.x, target.y)); } catch (e) { return { ok: false, reason: (e as Error).message }; }
    let base = linkedBase(nests, target);
    if (!base.length) return { ok: false, reason: `no worm or spawner is charted within ${NEST_RADIUS} tiles of there` };
    if (i.dry_run) {
      try {
        const c = await readCombat(hands.bridge, hands.name);
        const seen = await lookAround(hands);
        const near = (await readScreen(hands.bridge, hands.name)).nests; // worm sizes show only when on screen
        base = linkedBase(mergeNests(nests, near), target);
        const again = goingOn((h.looks as unknown as Looks).p, base, standing);
        const inventory = (await h.self()).inventory;
        const carried = inventory.reduce((n, s) => n + (s.name === TURRET ? s.count : 0), 0);
        const armour = armourAdvice(c.armour, inventory.reduce((n, s) => n + (s.name === 'steel-plate' ? s.count : 0), 0));
        const crowd = seen > CROWD_MEASURED;
        const piercing = inventory.reduce((n, s) => n + (s.name === PIERCING ? s.count : 0), c.ammo === PIERCING ? c.magazines : 0);
        const lack = lacking(c, carried + (again?.left.length ?? 0), base, !!again, carried, crowd, piercing);
        const big = tooBig(base, true);
        const spawners = base.filter((n) => !n.worm).length, worms = base.length - spawners;
        return {
          ok: true, dry_run: true, spawners, worms, distance: Math.round(Math.hypot(c.position.x - target.x, c.position.y - target.y)),
          biters_seen: seen, way: crowd ? 'thinned first: they are drawn back to turrets before the assault' : `direct (counted again from the edge of sight; above ${CROWD_MEASURED} they are thinned first)`,
          bring: bring(base, !!again, crowd), lacking: lack, ...(armour ? { armour } : {}), advice: big ? `do not: ${big}` : lack.length ? 'get what is lacking first' : 'go: worm sizes are checked again on arrival',
        };
      } catch (e) { return { ok: false, reason: (e as Error).message }; }
    }
    const key = (h.looks as unknown as Looks).p, again = goingOn(key, base, standing);
    const r = await clearNest(hands, { target, charted: nests, own, ...(again ? { again } : {}), maxSeconds: Math.max(Number(i.max_seconds) || MAX_CLEAR_SECONDS, 60), ...(interrupted ? { chat: interrupted } : {}), ...(ctx ? { signal: ctx.signal } : {}) });
    if (r.cleared) { begun.delete(key); dropNests(h.looks, (n) => base.some((m) => Math.hypot(m.x - n.x, m.y - n.y) < 1.5)); }
    else if (r.turrets_back + r.turrets_lost + r.left_standing.length) begun.set(key, { at: target, left: r.left_standing });
    try { for (const k of ['around', 'at', 'inventory', 'map', 'threats']) h.looks.changed(k); h.looks.memory.invalidate('threats', 'me'); } catch { /* only notes */ }
    return r as unknown as ToolResult;
  },
});
