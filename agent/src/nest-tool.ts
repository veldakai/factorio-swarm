// The clear_nest tool: reads the nest off the map as a player would, then runs the turret creep (rig/src/routines/clear-nest.ts).
import type { Looks } from '../../rig/src/looks.ts';
import { readCombat } from '../../rig/src/combat.ts';
import type { StopReason } from '../../rig/src/cancel.ts';
import { readThreats } from '../../rig/src/threats.ts';
import { clearNest, needs, lacking, linkedBase, mergeNests, readScreen, tooBig, CLEAR_NEST, MAX_CLEAR_SECONDS, MAX_SPAWNERS, MAX_WORMS, NEST_RADIUS, TURRET, type Nest, type NestHands } from '../../rig/src/routines/clear-nest.ts';
import { LINK_TILES } from '../../rig/src/threats.ts';
import { powerHands } from './hands-guard.ts';
import { hasDied, type Hands, type Tool, type ToolResult } from './tools.ts';

/** As far round the target as the map is read: a base reaches past the point aimed at. */
const MAP_RADIUS = NEST_RADIUS + 2 * LINK_TILES;

type Charted = { nests: Nest[]; standing: (t: { x: number; y: number }) => boolean };

/** Open the map on the nest, read every worm, spawner and own turret it shows there, close it. */
async function charted(h: Hands, x: number, y: number): Promise<Charted> {
  const looks = h.looks as unknown as Looks; // the sense needs the bridge; it only reads
  const r = MAP_RADIUS;
  try {
    const shown = await looks.map({ left_top: { x: x - r, y: y - r }, right_bottom: { x: x + r, y: y + r } }, { refresh: true, keepOpen: true });
    if (!shown.ok) throw new Error(`could not look at the map there: ${shown.reason}`);
    const t = await readThreats(looks.p.bridge, looks.p.name, shown.value.rect);
    const { left_top: a, right_bottom: b } = shown.value.rect;
    // A turret left out there that the map does not show has been fetched; off the map nothing is known.
    return { nests: t.nests, standing: (p) => p.x < a.x || p.x > b.x || p.y < a.y || p.y > b.y || t.turrets.some((u) => Math.hypot(u.x - p.x, u.y - p.y) < 1.5) };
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
    `Destroy a biter nest (at most ${MAX_SPAWNERS} spawners and ${MAX_WORMS} small worms; counting all linked to the one aimed at; bigger ones it refuses) by turret creep and come back: puts gun turrets in range, loads them, shoots what charges, moves the turrets forward and picks them up after. On a nest of more than 2 spawners or 3 worms it first stands a group of turrets far out and draws the biters onto it. ` +
    'Bring a gun with ammunition (submachine gun is best). Up to 2 spawners and 3 worms: at least 4 gun-turret and 80 firearm-magazine. Bigger: 8 to 12 gun-turret and 300 to 400 firearm-magazine (dry_run says; for 5 spawners 12 turrets, 400 magazines and a submachine gun, as measured), and teammates hold the base turrets meanwhile. x, y: the nest, from look_threats. Say in chat that you go. ' +
    'First call it with dry_run true: it says what you lack, what this nest needs (bring) and how big it is. If it breaks off or the time runs out, call it again to go on: less is asked for then. It ends when the nest is gone, when you are too hurt, half the turrets are lost, parts or time run out, no ground takes a turret, you die, or a person writes in chat (you then step back out of reach and it says where turrets were left, fetch those later). A NOW order on the team board and an attack on the base do not end it: you see them when it returns.',
  input_schema: {
    type: 'object', additionalProperties: false, required: ['x', 'y', 'max_seconds', 'dry_run'],
    properties: {
      x: { type: 'number', description: 'World x of the nest.' }, y: { type: 'number', description: 'World y of it.' },
      max_seconds: { type: 'integer', description: `Upper limit in seconds, 60 to ${MAX_CLEAR_SECONDS}; 240 is usual, 420 for a large nest.` },
      dry_run: { type: 'boolean', description: 'true: only look and report, do not go.' },
    },
  },
  routine: { name: CLEAR_NEST.name, version: CLEAR_NEST.version },
  effect: 'global', // turrets go down far from the base and come back
  deadlineSeconds: (i) => (i.dry_run ? 60 : Math.min(Math.max(Number(i.max_seconds) || MAX_CLEAR_SECONDS, 60), MAX_CLEAR_SECONDS) + 45),
  // Chat is not watched here: a stopped call may send no input, and the body has to walk out first (the routine asks).
  watch: (h) => {
    const died = hasDied(h);
    return async (): Promise<StopReason | undefined> => ((await died?.()) ? 'died' : undefined);
  },
  async run(h, i, ctx) {
    const target = { x: Number(i.x), y: Number(i.y) };
    const hands = powerHands(h) as unknown as NestHands;
    let nests: Nest[], standing: Charted['standing'];
    try { ({ nests, standing } = await charted(h, target.x, target.y)); } catch (e) { return { ok: false, reason: (e as Error).message }; }
    let base = linkedBase(nests, target);
    if (!base.length) return { ok: false, reason: `no worm or spawner is charted within ${NEST_RADIUS} tiles of there` };
    if (i.dry_run) {
      try {
        const c = await readCombat(hands.bridge, hands.name);
        const near = (await readScreen(hands.bridge, hands.name)).nests; // worm sizes show only when on screen
        base = linkedBase(mergeNests(nests, near), target);
        const again = goingOn((h.looks as unknown as Looks).p, base, standing);
        const carried = (await h.self()).inventory.reduce((n, s) => n + (s.name === TURRET ? s.count : 0), 0);
        const lack = lacking(c, carried + (again?.left.length ?? 0), base, !!again, carried);
        const big = tooBig(base);
        const spawners = base.filter((n) => !n.worm).length, worms = base.length - spawners;
        return {
          ok: true, dry_run: true, spawners, worms, distance: Math.round(Math.hypot(c.position.x - target.x, c.position.y - target.y)),
          bring: needs(base, !!again), lacking: lack, advice: big ? `do not: ${big}` : lack.length ? 'get what is lacking first' : 'go: worm sizes are checked again on arrival',
        };
      } catch (e) { return { ok: false, reason: (e as Error).message }; }
    }
    const key = (h.looks as unknown as Looks).p, again = goingOn(key, base, standing);
    const r = await clearNest(hands, { target, charted: nests, ...(again ? { again } : {}), maxSeconds: Math.max(Number(i.max_seconds) || MAX_CLEAR_SECONDS, 60), ...(interrupted ? { chat: interrupted } : {}), ...(ctx ? { signal: ctx.signal } : {}) });
    if (r.cleared) begun.delete(key);
    else if (r.turrets_back + r.turrets_lost + r.left_standing.length) begun.set(key, { at: target, left: r.left_standing });
    try { for (const k of ['around', 'at', 'inventory', 'map', 'threats']) h.looks.changed(k); h.looks.memory.invalidate('threats', 'me'); } catch { /* only notes */ }
    return r as unknown as ToolResult;
  },
});
