// What the robots' store holds: the chests of the robot networks on the planet the agent is on, as the network window of the map lists them.
import { readRobots, type RobotView } from '../../rig/src/robots.ts';
import type { Bridge } from '../../rig/src/bridge.ts';
import type { Pos } from '../../rig/src/senses.ts';
import type { Memory } from '../../rig/src/memory.ts';
import { loadGameData } from '../../rig/src/gamedata.ts';
import type { Board } from './board.ts';
import { allTeamChests, chestsWith, mergeChests, ownChests } from './chests.ts';
import type { FinishClaim } from './loop.ts';
import { needIn } from './needs.ts';
import { askedFor } from './request-chests.ts';
import { isRate } from './store-check.ts';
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

/** So long the numbers of a look serve the code that asks beside other work, and so long it opens no map again (game ticks). */
export const STORE_TICKS = 5 * 3600;
const looked = new WeakMap<Memory, { v: RobotView; tick: number; surface: string }>();
/** Keeps what a look with the map open showed (look_robots too), for this run only. One that left roboports out does not show who reaches a place. */
export function noteStore(memory: Memory | undefined, v: RobotView, tick: number): void {
  if (memory && !v.omitted?.ports) looked.set(memory, { v, tick, surface: memory.surface });
}
const young = (memory: Memory | undefined, tick: number): RobotView | undefined => { const l = memory && looked.get(memory); return l && l.surface === memory!.surface && tick >= l.tick && tick - l.tick < STORE_TICKS ? l.v : undefined; };
/** The last look at this planet's store, however old, with its tick; undefined: not read in this run. */
export const lastStore = (memory: Memory, tick: number): { v: RobotView; tick: number } | undefined => { const l = looked.get(memory); return l && l.surface === memory.surface && tick >= l.tick ? l : undefined; };
/** The networks for an answer to the agent: the last look on this planet when it is younger than STORE_TICKS, else one with the map open. */
async function seenOrLook(h: StoreHands, tick: number, read: typeof readRobots = readRobots): Promise<RobotView | undefined> {
  const memory = (h.looks as { memory?: Memory } | undefined)?.memory, seen = young(memory, tick);
  if (seen) return seen;
  const v = await lookAtStore(h, read).catch(() => undefined);
  if (v) noteStore(memory, v, tick);
  return v;
}
/** The same for code that asks beside other work: the last look, else one with the map open, at most one in that time. quiet runs a look when hands and screen are free. */
export function storeEyes(o: { hands: StoreHands; memory: Memory; tick: () => Promise<number>; quiet: (look: () => Promise<void>) => Promise<void> }, read: typeof readRobots = readRobots): () => Promise<RobotView | undefined> {
  let opened = -Infinity, under: Promise<void> | undefined;
  const last = (tick: number) => young(o.memory, tick);
  return async () => {
    const tick = await o.tick(), seen = last(tick);
    if (seen || (!under && tick >= opened && tick - opened < STORE_TICKS)) return seen;
    await (under ??= o.quiet(async () => {
      opened = tick;
      const v = await lookAtStore(o.hands, read);
      if (v) noteStore(o.memory, v, tick);
    }).finally(() => { under = undefined; }));
    return last(tick);
  };
}

type Net = RobotView['networks'][number];
/** Never below 0: a network's list can say less than nothing. */
const holds = (n: Net, item: string): number => Math.max(0, n.items.reduce((s, i) => s + (i.name === item ? i.count : 0), 0));
/** A chest that no robot network counts. */
export const PLAIN_CHEST = /^(wooden|iron|steel)-chest$/;
/** How many of the item all networks together hold. */
export const inStore = (v: RobotView, item: string): number => v.networks.reduce((s, n) => s + holds(n, item), 0);
/** Numbers that count lines or steps of an order are no places. */
const COUNTED = /\b(?:(?:line|step)\s+\d+|(?:lines|steps)\s+\d+(?:\s*(?:,|and|to|-)\s*\d+)*)\b/gi;
/** Clock times, so that a list of them is no place. */
const CLOCK = /\b\d{1,2}:\d{2}(?::\d{2})?(?!\d)/g;
/** A number written like 2,000. A signed or decimal one is a coordinate. */
const THOUSANDS = /(?<![-\d.])\d{1,3}(?:,\d{3})+(?!\d|\.\d)/g;
const GOODS = 'calcite|plates?|ore|coal|stone|science|packs?';
/** What stands after a count, or before it. */
const UNIT_AFTER = new RegExp(`^(?:[kM]\\b|\\s*(?:[kMG]W\\b|/\\s*min\\b|(?:a|per) minute\\b|(?:${GOODS})\\b))`, 'i');
const COUNT_BEFORE = new RegExp(`(?:\\b(?:${GOODS})|[<>≤≥]=?)\\s*$`, 'i');
/** 115,110 is a place, as coordinates are often written so. It is a count with a group that starts with 0 (no coordinate does), with two commas, or beside a unit, goods or a comparison sign. */
const uncounted = (m: string, at: number, text: string): string =>
  /,0|,.*,/.test(m) || UNIT_AFTER.test(text.slice(at + m.length)) || COUNT_BEFORE.test(text.slice(0, at)) ? ';' : m;
/** The places a text gives as x, y. */
export const placesIn = (text: string): Pos[] => [...text.replace(COUNTED, ' ').replace(CLOCK, ';').replace(THOUSANDS, uncounted).matchAll(/(-?\d+(?:\.\d+)?)\s*,\s*(?:y\s*)?(-?\d+(?:\.\d+)?)/g)].map((m) => ({ x: Number(m[1]), y: Number(m[2]) }));
/** The networks whose logistic robots come to one of these places: it lies in the logistic square of a roboport of theirs that is not known to be off. */
export function netsAt(v: RobotView, places: Pos[]): Net[] {
  const ids = new Set(v.ports.filter((p) => p.on !== false && places.some((q) => Math.abs(p.position.x - q.x) <= p.logistic && Math.abs(p.position.y - q.y) <= p.logistic)).map((p) => p.network));
  return v.networks.filter((n) => n.logistic.all > 0 && ids.has(n.id));
}
const most = (nets: Net[], item: string): Net | undefined => [...nets].sort((a, b) => holds(b, item) - holds(a, item))[0];
/** How many of the item robots can bring to these places: what the one network holds that has most of it. */
export const storeAt = (v: RobotView, item: string, places: Pos[]): number => { const net = most(netsAt(v, places), item); return net ? holds(net, item) : 0; };

/** Where to get the item from the robots: of these networks (else those that reach the agent) the one that holds the most of it, and its roboport nearest to the agent. */
export function storeLine(v: RobotView, item: string, count: number, from: Pos, nets = netsAt(v, [from]), /** What the bag holds of it: bag_request fills up to its number. */ bag = 0): string {
  const net = most(nets, item), n = net ? holds(net, item) : 0;
  if (!n) return '';
  const far = (p: Pos) => Math.hypot(p.x - from.x, p.y - from.y), port = v.ports.filter((p) => p.network === net!.id).sort((a, b) => far(a.position) - far(b.position))[0]?.position;
  return `the robots' store on this planet holds ${n.toLocaleString('en-US')} ${item}: bag_request ${item} ${bag + Math.max(1, Math.min(n, count))}, robots bring it while you stand in that network${port ? ` (its roboport nearest to you is at ${port.x}, ${port.y})` : ''}`;
}

/** What the bag holds of the item. */
const bagged = (inventory: { name: string; count: number }[] | undefined, item: string): number => (inventory ?? []).reduce((n, s) => n + (s.name === item ? s.count : 0), 0);

/** What a request asks for and the store can bring to the agent or to a place the request names. enough: one network holds all of it; part: some is there. "" when nothing. */
export async function storeAnswer(h: StoreHands & Pick<Hands, 'self'>, text: string, read: typeof readRobots = readRobots): Promise<{ enough: string; part: string }> {
  const { position: from, tick, inventory } = await h.self(), v = await seenOrLook(h, tick, read);
  if (!v) return { enough: '', part: '' };
  const asked = Object.entries(askedFor(text, v.networks.flatMap((n) => n.items.map((i) => i.name))));
  const nets = netsAt(v, [from, ...placesIn(text)]), all = nets.find((n) => asked.every(([item, k]) => holds(n, item) >= Math.max(1, k)));
  const lines = asked.map(([item, n]) => storeLine(v, item, n, from, all ? [all] : nets, bagged(inventory, item))).filter(Boolean).join('; ');
  return asked.length && all ? { enough: lines, part: '' } : { enough: '', part: lines };
}

/** So much of an ore in store is worth a word before a mine for it is built. */
export const ORE_WORTH = 100;
/** So few of an item are no answer to a task that ends for want of it, unless it wants no more. */
const FEW = 5;

/** The robots' store that reaches the agent or a place of the text and the team's chests on this planet, where they hold at least so many of the item, in words; "" when none. */
async function placesOf(h: Hands, item: string, atLeast: number, wanted: number, team?: { board: Board; agent: string }, text = ''): Promise<string> {
  const { position, tick, inventory } = await h.self(), memory = h.looks.memory as Memory, v = await seenOrLook(h as unknown as StoreHands, tick), near = [position, ...placesIn(text)];
  const chests = team ? await allTeamChests(team.board, team.agent, memory, tick).catch(() => ownChests(memory)) : mergeChests([], ownChests(memory), tick);
  const at = chestsWith(chests, item.replace(/-/g, ' '), position, tick, atLeast);
  return [v && storeAt(v, item, near) >= atLeast ? storeLine(v, item, wanted, position, netsAt(v, near), bagged(inventory, item)) : '', at && `chests here hold it (take_from): ${at}`].filter(Boolean).join('; ');
}

/** A place farther than this many tiles from the agent is not named to be opened. */
const OPEN_REACH = 100;
/** A chest or machine looked into within this many game ticks (3 minutes) is known. */
export const OPENED_TICKS = 3 * 3600;
/** So many places at most are named to be opened. */
const TO_OPEN = 3;
type Kept = { name?: string; position?: Pos; recipe?: string; contents?: { name: string }[] };

/**
 * The chests and machine outputs on this planet the agent built or remembers, not looked into for OPENED_TICKS, that may hold the item:
 * it was seen in them, their recipe makes it, a recycler for what scrap gives, or a chest never looked into. The nearest within
 * OPEN_REACH, in words. A chest never looked into is named once: that is remembered.
 */
export function unopened(memory: Memory, item: string, from: Pos, tick: number): string {
  let recipes: ReturnType<typeof loadGameData>['recipes'] = {};
  try { recipes = loadGameData().recipes; } catch { /* no game data: only what was seen in them counts */ }
  const gives = (recipe: string | undefined) => !!recipe && !!recipes[recipe]?.results.some((p) => p.name === item);
  const places = new Map<string, { name: string; position: Pos; recipe?: string; seen?: Kept; tick?: number }>();
  for (const kind of ['built', 'placed', 'recipe', 'at']) for (const k of memory.keys(kind)) {
    const f = memory.recall<Kept>(kind, k, { tick, wall: 0 }), v = f?.value;
    if (!f || !v?.position || !v.name || !/chest$|furnace$|assembling-machine|^recycler$|^electromagnetic-plant$|^foundry$|^biochamber$|^chemical-plant$|^cryogenic-plant$/.test(v.name)) continue;
    const key = `${v.name}@${v.position.x},${v.position.y}`, was = places.get(key);
    places.set(key, { ...was, name: v.name, position: v.position, ...(v.recipe ? { recipe: v.recipe } : {}), ...(kind === 'at' ? { seen: v, tick: f.tick, recipe: v.recipe ?? was?.recipe } : {}) });
  }
  const far = (p: Pos) => Math.hypot(p.x - from.x, p.y - from.y);
  const key = (p: { name: string; position: Pos }) => `${p.name}@${p.position.x},${p.position.y}`;
  const never = (p: { name: string; seen?: Kept }) => /chest$/.test(p.name) && !p.seen;
  const named = new Set(memory.keys('named'));
  const open = [...places.values()].filter((p) => (p.tick === undefined || tick - p.tick >= OPENED_TICKS)
    && far(p.position) <= OPEN_REACH && !(never(p) && named.has(key(p)))
    && (p.seen?.contents?.some((c) => c.name === item) || gives(p.recipe)
      || (p.name === 'recycler' && gives('scrap-recycling')) || never(p)))
    .sort((a, b) => far(a.position) - far(b.position)).slice(0, TO_OPEN);
  for (const p of open.filter(never)) memory.remember('named', key(p), true, { tick, wall: 0 });
  return open.map((p) => `the ${p.name} at ${p.position.x}, ${p.position.y}`).join(', ');
}

/**
 * The same tools of one task: build_mine says when the ore lies in store already (it builds all the same), and finish_task with status
 * blocked for an item that lies there, or may lie in an own chest or machine not looked into lately, is refused once, in the first half
 * of the steps, with the way to get it.
 */
export function namesStore(reg: ToolRegistry, maxSteps: number, team?: { board: Board; agent: string }): ToolRegistry {
  const out = new ToolRegistry();
  let used = 0, refused = false;
  for (const { name } of reg.specs()) {
    const tool = reg.get(name)!;
    out.add({ ...tool, async run(h, i, ctx): Promise<ToolResult> {
      used++;
      if (name === FINISH_TOOL && i.status === 'blocked' && !refused && used * 2 < maxSteps && String(i.reason ?? '').trim()) {
        const need = needIn(i as unknown as FinishClaim), n = need?.count ?? FEW;
        // A rate is too low: what lies in a store or a chest does not end that.
        const want = need && isRate(`${i.reason} ${i.waits_for ?? ''}`.toLowerCase(), need.what) ? undefined : need;
        const at = want?.kind === 'item' ? await placesOf(h, want.what, Math.min(n, FEW), n, team, `${i.reason} ${i.waits_for ?? ''}`).catch(() => '') : '';
        if (at) { refused = true; return { ok: false, reason: `the task goes on: ${want!.what} is there: ${at}. Get it and go on; if you cannot, call finish_task again and say why.` }; }
        const open = want?.kind === 'item' ? await h.self().then((s) => unopened(h.looks.memory as Memory, want.what, s.position, s.tick)).catch(() => '') : '';
        if (open) { refused = true; return { ok: false, reason: `the task goes on: ${want!.what} may lie where you have not looked for 3 minutes: ${open}. Open them (machines: their output) and go on; if it is not there, call finish_task again and say why.` }; }
      }
      const r = await tool.run(h, i, ctx);
      if (name !== 'build_mine' || i.move_empty === true || ctx?.signal.aborted) return r;
      const at = await placesOf(h, String(i.ore), ORE_WORTH, ORE_WORTH, team).catch(() => '');
      return at ? { ...r, in_store: `${at}. Take that first if it is enough for what you need now` } as ToolResult : r;
    } });
  }
  return out;
}
