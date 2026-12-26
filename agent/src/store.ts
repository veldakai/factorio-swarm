// What the robots' store holds: the chests of the robot networks on the planet the agent is on, as the network window of the map lists them.
import { readRobots, type RobotView } from '../../rig/src/robots.ts';
import type { Bridge } from '../../rig/src/bridge.ts';
import type { Pos } from '../../rig/src/senses.ts';

type Eyes = { p?: { bridge?: Bridge; name?: string } };
export type StoreHands = { looks: object; openMap?: () => Promise<{ ok: boolean }>; closeMap?: () => Promise<unknown> };

/** The networks of this planet, quietly (for code that asks beside other work). Undefined: they could not be read. */
export async function networksOf(h: Pick<StoreHands, 'looks'>, read: typeof readRobots = readRobots): Promise<RobotView | undefined> {
  const eyes = (h.looks as Eyes).p;
  if (!eyes?.bridge || !eyes.name) return undefined;
  try { return await read(eyes.bridge, eyes.name, 0); } catch { return undefined; }
}
/** The same for an answer to the agent: with the map open, the gesture that shows it. */
export async function lookAtStore(h: StoreHands, read: typeof readRobots = readRobots): Promise<RobotView | undefined> {
  if (!(h.looks as Eyes | undefined)?.p?.bridge) return undefined;
  if (!(await h.openMap?.().catch(() => undefined))?.ok) return undefined;
  try { return await networksOf(h, read); } finally { await h.closeMap?.(); }
}

const holds = (n: RobotView['networks'][number], item: string): number => n.items.reduce((s, i) => s + (i.name === item ? i.count : 0), 0);
/** How many of the item all networks together hold. */
export const inStore = (v: RobotView, item: string): number => v.networks.reduce((s, n) => s + holds(n, item), 0);

/** Where to get the item from the robots: the network that holds the most of it, and its roboport nearest to the agent. */
export function storeLine(v: RobotView, item: string, count: number, from: Pos): string {
  const net = [...v.networks].sort((a, b) => holds(b, item) - holds(a, item))[0], n = net ? holds(net, item) : 0;
  if (!n) return '';
  const far = (p: Pos) => Math.hypot(p.x - from.x, p.y - from.y), port = v.ports.filter((p) => p.network === net!.id).sort((a, b) => far(a.position) - far(b.position))[0]?.position;
  return `the robots' store on this planet holds ${n.toLocaleString('en-US')} ${item}: bag_request ${item} ${Math.min(n, count)}, robots bring it while you stand in that network${port ? ` (its roboport nearest to you is at ${port.x}, ${port.y})` : ''}`;
}
