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

export async function aimNear(h: AimHands): Promise<void> {
  const v = await h.view(), at = h.toScreen({ x: v.position.x + 1, y: v.position.y }, v);
  await h.moveMouse({ x: at.x + 2, y: at.y + 1 }); // a client that has just joined ignores the first move
  await h.moveMouse(at);
}
