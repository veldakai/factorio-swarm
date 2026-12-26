// What the robots' store holds: the chests of the robot networks on the planet the agent is on, as the network window of the map lists them.
import { readRobots, type RobotView } from '../../rig/src/robots.ts';
import type { Bridge } from '../../rig/src/bridge.ts';
import type { Pos } from '../../rig/src/senses.ts';
import type { Memory } from '../../rig/src/memory.ts';
import type { Board } from './board.ts';
import { allTeamChests, chestsWith, mergeChests, ownChests } from './chests.ts';
import type { FinishClaim } from './loop.ts';
import { needIn } from './needs.ts';
import { askedFor } from './request-chests.ts';
import { FINISH_TOOL, ToolRegistry, type Hands, type ToolResult } from './tools.ts';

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
/** A chest that no robot network counts. */
export const PLAIN_CHEST = /^(wooden|iron|steel)-chest$/;
/** How many of the item all networks together hold. */
export const inStore = (v: RobotView, item: string): number => v.networks.reduce((s, n) => s + holds(n, item), 0);

/** Where to get the item from the robots: the network that holds the most of it, and its roboport nearest to the agent. */
export function storeLine(v: RobotView, item: string, count: number, from: Pos): string {
  const net = v.networks.filter((n) => n.logistic.all > 0).sort((a, b) => holds(b, item) - holds(a, item))[0], n = net ? holds(net, item) : 0;
  if (!n) return '';
  const far = (p: Pos) => Math.hypot(p.x - from.x, p.y - from.y), port = v.ports.filter((p) => p.network === net!.id).sort((a, b) => far(a.position) - far(b.position))[0]?.position;
  return `the robots' store on this planet holds ${n.toLocaleString('en-US')} ${item}: bag_request ${item} ${Math.min(n, count)}, robots bring it while you stand in that network${port ? ` (its roboport nearest to you is at ${port.x}, ${port.y})` : ''}`;
}

/** What a request asks for and the store holds. enough: all of it; part: some of it. "" when nothing. */
export async function storeAnswer(h: StoreHands & Pick<Hands, 'self'>, text: string, read: typeof readRobots = readRobots): Promise<{ enough: string; part: string }> {
  const v = await lookAtStore(h, read).catch(() => undefined);
  if (!v) return { enough: '', part: '' };
  const asked = Object.entries(askedFor(text, v.networks.flatMap((n) => n.items.map((i) => i.name)))), from = (await h.self()).position;
  const lines = asked.map(([item, n]) => storeLine(v, item, n, from)).filter(Boolean).join('; ');
  return asked.length && asked.every(([item, n]) => inStore(v, item) >= n && storeLine(v, item, n, from)) ? { enough: lines, part: '' } : { enough: '', part: lines };
}

/** So much of an ore in store is worth a word before a mine for it is built. */
export const ORE_WORTH = 100;
/** So few of an item are no answer to a task that ends for want of it, unless it wants no more. */
const FEW = 5;

/** The robots' store and the team's chests on this planet that hold at least so many of the item, in words; "" when none. */
async function placesOf(h: Hands, item: string, atLeast: number, wanted: number, team?: { board: Board; agent: string }): Promise<string> {
  const { position, tick } = await h.self(), memory = h.looks.memory as Memory, v = await lookAtStore(h as unknown as StoreHands);
  const chests = team ? await allTeamChests(team.board, team.agent, memory, tick).catch(() => ownChests(memory)) : mergeChests([], ownChests(memory), tick);
  const at = chestsWith(chests, item.replace(/-/g, ' '), position, tick, atLeast);
  return [v && inStore(v, item) >= atLeast ? storeLine(v, item, wanted, position) : '', at && `chests here hold it (take_from): ${at}`].filter(Boolean).join('; ');
}

/**
 * The same tools of one task: build_mine says when the ore lies in store already (it builds all the same), and finish_task with status
 * blocked for an item that lies there is refused once, in the first half of the steps, with the way to get it.
 */
export function namesStore(reg: ToolRegistry, maxSteps: number, team?: { board: Board; agent: string }): ToolRegistry {
  const out = new ToolRegistry();
  let used = 0, refused = false;
  for (const { name } of reg.specs()) {
    const tool = reg.get(name)!;
    out.add({ ...tool, async run(h, i, ctx): Promise<ToolResult> {
      used++;
      if (name === FINISH_TOOL && i.status === 'blocked' && !refused && used * 2 < maxSteps && String(i.reason ?? '').trim()) {
        const want = needIn(i as unknown as FinishClaim), n = want?.count ?? FEW;
        const at = want?.kind === 'item' ? await placesOf(h, want.what, Math.min(n, FEW), n, team).catch(() => '') : '';
        if (at) { refused = true; return { ok: false, reason: `the task goes on: ${want!.what} is there: ${at}. Get it and go on; if you cannot, call finish_task again and say why.` }; }
      }
      const r = await tool.run(h, i, ctx);
      if (name !== 'build_mine' || i.move_empty === true || ctx?.signal.aborted) return r;
      const at = await placesOf(h, String(i.ore), ORE_WORTH, ORE_WORTH, team).catch(() => '');
      return at ? { ...r, in_store: `${at}. Take that first if it is enough for what you need now` } as ToolResult : r;
    } });
  }
  return out;
}
