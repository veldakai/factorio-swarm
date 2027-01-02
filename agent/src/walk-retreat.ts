// A tool call cut by the alarm (loop.ts callTool), of an agent that cannot fight: it walks back the way it came (or straight away, where that way leads at a mover) before the model is asked, so that it does not
// stand in reach while the model thinks. The way is the one the walking keys noted (player.ts trail); nothing is read that the fight does not read.
import { stoppable, type StopHands } from '../../rig/src/cancel.ts';
import type { Combat, Enemy } from '../../rig/src/combat.ts';
import { isWorm, seenMobs } from '../../rig/src/refuge.ts';
import { nestReach, SEEN_TILES, TURRET_TILES } from '../../rig/src/safe-route.ts';
import type { Pos } from '../../rig/src/senses.ts';
import { powerHands } from './hands-guard.ts';
import type { Hands, ToolResult } from './tools.ts';
import { canFight, nestsFor } from './walk-nests.ts';

/** The farthest a retreat goes back along the way. */
export const BACK_TILES = 60;
/** An enemy this near is what cut the walk: a medium strafer reaches 28 tiles. */
const CLOSE_TILES = 30;
/** With health lost and none that near, one this near is taken for what took it. */
const HURT_TILES = 40;
/** Tiles between the points of the way that are walked back to. */
const LEG_TILES = 10;
const RETREAT_MS = 20_000;

const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
const at = (p: Pos) => `${Math.round(p.x)}, ${Math.round(p.y)}`;
/** The points to walk back through: to the last one that is clear, at the most BACK_TILES of the way. */
export function wayBack(way: Pos[], here: Pos, clear: (p: Pos) => boolean): Pos[] {
  const out: Pos[] = [];
  let last = here, gone = 0, kept = here;
  for (let i = way.length - 1; i >= 0; i--) {
    const p = way[i]!, step = dist(last, p);
    const end = clear(p) || gone + step >= BACK_TILES || i === 0;
    gone += step;
    last = p;
    if (end || dist(kept, p) >= LEG_TILES) { out.push(p); kept = p; }
    if (end) break;
  }
  return out;
}

/** The way from a to b comes nearer to u than a is. */
const nearer = (u: Pos, a: Pos, b: Pos) => {
  const dx = b.x - a.x, dy = b.y - a.y, t = Math.max(0, Math.min(1, ((u.x - a.x) * dx + (u.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
  return dist(u, { x: a.x + t * dx, y: a.y + t * dy }) < dist(u, a) - 0.5;
};

/** The answer of a cut walk once the body is out of it; the cut answer as it was when the agent can fight or nothing is at it. With full health, what a loaded turret of ours on the screen covers together with the body is the turret's. */
export async function retreat(h: Hands, result: ToolResult): Promise<ToolResult> {
  const c: Combat | undefined = await (async () => await h.looks.combat())().catch(() => undefined);
  if (!c || c.health == null || !c.enemies || canFight(c)) return result;
  const movers = c.enemies.filter((e) => (e.kind !== 'turret' && e.kind !== 'unit-spawner') || isWorm(e));
  const whole = c.health >= (c.maxHealth ?? c.health), guns = (c.turrets ?? []).filter((t) => t.loaded);
  const held = (e: Enemy) => whole && guns.some((t) => dist(t, c.position) <= TURRET_TILES && dist(t, e.nearest) <= TURRET_TILES);
  const foe: Enemy | undefined = movers.find((e) => e.distance <= CLOSE_TILES && !held(e)) ?? (c.health < (c.maxHealth ?? c.health) ? movers.find((e) => e.distance <= HURT_TILES) : undefined);
  if (!foe) return result;
  const bridge = (h.looks as unknown as { p?: { bridge?: object } }).p?.bridge;
  const here: Pos[] = movers.flatMap((e) => e.groups ?? [e.nearest]);
  const units: Pos[] = [...here, ...(bridge ? seenMobs(bridge, c.tick) : [])], nests = nestsFor(h);
  const clear = (p: Pos) => units.every((u) => dist(u, p) >= SEEN_TILES) && nests.every((n) => dist(n, p) >= nestReach(n));
  let points = wayBack([...((powerHands(h) as unknown as { trail?: Pos[] }).trail ?? [])], c.position, clear);
  const into = points.some((p, i) => here.some((u) => nearer(u, points[i - 1] ?? c.position, p)));
  const away = into || !points.length || dist(points.at(-1)!, c.position) < LEG_TILES; // no way back, or one that leads at a mover: straight away
  if (away) {
    const d = dist(foe.nearest, c.position) || 1;
    points = [{ x: c.position.x + ((c.position.x - foe.nearest.x) * CLOSE_TILES) / d, y: c.position.y + ((c.position.y - foe.nearest.y) * CLOSE_TILES) / d }];
  }
  let failed = '';
  const walked = await stoppable(async (signal) => {
    for (const p of points) {
      if (signal.aborted) return;
      const r = await h.walkTo(p, 2, RETREAT_MS, 4, false);
      if (!r.ok) { failed = r.reason; return; }
    }
  }, { hands: h as unknown as StopHands, limitMs: RETREAT_MS });
  if (walked.error !== undefined) failed = (walked.error as Error).message;
  else if (walked.why) failed = walked.words ?? walked.why;
  const now = await h.self().then((s) => s.position, () => undefined);
  const where = now ? `you stand at ${at(now)}, ${Math.round(dist(c.position, now))} tiles from where it happened` : 'where you stand could not be read';
  return {
    ...result, ok: false, ...(now ? { position: now } : {}),
    reason: `stopped: attacked on the way by ${foe.name} at ${at(foe.nearest)} and you cannot fight, so you ${failed ? `tried to get away and could not (${failed})` : `${away ? 'went straight away from it' : 'walked back the way you came'} (done for you)`}; ${where}. Next: look_threats, then walk_to a place well to the side of ${at(foe.nearest)}; or put on heavy armour first (gear_up)`,
  } as ToolResult;
}
