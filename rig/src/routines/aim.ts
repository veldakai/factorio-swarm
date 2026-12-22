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

export async function aimNear(h: AimHands): Promise<void> {
  const v = await h.view(), at = h.toScreen({ x: v.position.x + 1, y: v.position.y }, v);
  await h.moveMouse({ x: at.x + 2, y: at.y + 1 }); // a client that has just joined ignores the first move
  await h.moveMouse(at);
}
