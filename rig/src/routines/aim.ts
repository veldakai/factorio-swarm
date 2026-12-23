// Where the mouse must be while the shoot key is held. The game's shoot-enemy key fires at the enemy nearest to the mouse, and when that
// one is out of the gun's range (a worm, a spawner) it does not fire at all, not even at biters that bite (measured on 2.1.25). With the
// mouse next to the own body the enemy nearest to the body is the one picked, so the gun fires whenever anything is in range. The body
// is the middle of the screen, so the mouse stays next to it while walking.
import type { View } from '../player.ts';
import type { Pos } from '../senses.ts';

export type AimHands = {
  view(): Promise<View>;
  toScreen(world: Pos, v: View): Pos;
  moveMouse(screen: Pos): Promise<unknown>;
};

/** How far from the body the mouse goes towards an enemy: on screen and clear of the GUI in every direction. */
export const AIM_TILES = 8;

/** With the mouse by the body an enemy this near is shot on any side; a further one needs the mouse its way. */
export const NEAR_REACH = 9;

/** The mouse towards one enemy. The shoot-enemy key only picks enemies about 10 tiles round the mouse (measured on 2.1.25: with the
 *  mouse by the body, a spitter 11 tiles to the far side was never shot), so for an enemy further off the mouse goes its way. */
export async function aimAt(h: AimHands, target: Pos): Promise<void> {
  const v = await h.view(), dx = target.x - v.position.x, dy = target.y - v.position.y;
  const k = Math.min(1, AIM_TILES / (Math.hypot(dx, dy) || 1));
  const at = h.toScreen({ x: v.position.x + dx * k, y: v.position.y + dy * k }, v);
  await h.moveMouse({ x: at.x + 2, y: at.y + 1 }); // a client that has just joined ignores the first move
  await h.moveMouse(at);
}

/** Aims for the shoot key: beside the body, or towards `at` when that is out of the near reach. Returns what was aimed at; pass it as
 *  `was` while the key stays down, so that the mouse moves only when the aim changes. */
export async function aimShot(h: AimHands, from: Pos | undefined, at: Pos | undefined, was?: string): Promise<string> {
  const far = at && from && Math.hypot(at.x - from.x, at.y - from.y) > NEAR_REACH ? at : undefined;
  const tenth = (n: number) => Math.round(n * 10) / 10;
  const key = far ? `${tenth(far.x - from!.x)},${tenth(far.y - from!.y)}` : '';
  if (key !== was) await (far ? aimAt(h, far) : aimNear(h));
  return key;
}

/** The guns' ranges in tiles (prototypes); another gun counts as a pistol. */
const RANGE: Record<string, number> = { pistol: 15, 'submachine-gun': 18 };

/** The enemy to aim at: the nearest one that comes at the body, if the gun reaches it; else the furthest spawner or worm it reaches. */
export function aimTarget(c: { gun: string | null; enemies: { kind: string; distance: number; nearest: Pos }[] }): Pos | undefined {
  const reach = c.enemies.filter((e) => e.distance <= (RANGE[c.gun ?? ''] ?? RANGE.pistol!));
  const still = (e: { kind: string }) => e.kind === 'turret' || e.kind === 'unit-spawner';
  const near = (a: { distance: number }, b: { distance: number }) => a.distance - b.distance;
  return (reach.filter((e) => !still(e)).sort(near)[0] ?? reach.sort(near).at(-1))?.nearest;
}

export async function aimNear(h: AimHands): Promise<void> {
  const v = await h.view(), at = h.toScreen({ x: v.position.x + 1, y: v.position.y }, v);
  await h.moveMouse({ x: at.x + 2, y: at.y + 1 }); // a client that has just joined ignores the first move
  await h.moveMouse(at);
}
