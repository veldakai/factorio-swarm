// The duty that empties landed cargo pods (duties.ts gives it its turn): an agent with free hands goes to the unclaimed items within reach
// of the base, takes them and puts each item into a chest that holds it already, else into one that no machine or inserter touches. A chest
// that something takes from may feed a line: it gets an item only when it holds nothing else. No model call. At most one trip in TRIP_GAP_MS per surface for the whole team (the board's messages keep that over a restart), one agent at a time
// (a board claim), never near enemies or an attack; a full bag ends the taking. What was taken and not yet put away is kept in this process:
// after a restart it stays in the bag.
import type { Combat } from '../../rig/src/combat.ts';
import { demolisherAreas, inAreas } from '../../rig/src/demolishers.ts';
import { readCombat } from '../../rig/src/combat.ts';
import { takesFrom } from '../../rig/src/fed.ts';
import { viewRect, type Looks } from '../../rig/src/looks.ts';
import type { Player } from '../../rig/src/player.ts';
import { underAttack } from '../../rig/src/routines/repair-area.ts';
import type { Pos } from '../../rig/src/senses.ts';
import { readUnclaimed, type Pod } from '../../rig/src/unclaimed.ts';
import type { Board } from './board.ts';
import { afterAct } from './after-act.ts';
import type { Chest } from './chests.ts';
import { recentTrouble } from './self-defence.ts';
import { itemsText } from './unclaimed.ts';
import { podTaken } from './drops.ts';
import type { UpkeepReport } from './upkeep.ts';

export const LOOK_MS = 60_000;
/** One trip in this time per surface, whoever makes it. */
export const TRIP_GAP_MS = 10 * 60_000;
/** After this no further pod or chest is walked to. */
export const TRIP_MS = 4 * 60_000;
const CLAIM_MS = TRIP_MS + 60_000, CLAIM_KEY = 'unclaimed-items', WALK_MS = 60_000;
/** A pod farther from the agent than this is left to one nearer. */
export const REACH_TILES = 150;
/** A pod is within reach of the base when a chest of the team is this near to it. */
export const BASE_TILES = 100;
/** No pod this near to an enemy in sight, a known nest, or the area of a demolisher. */
export const ENEMY_TILES = 40, NEST_TILES = 60, AREA_TILES = 10;
/** With fewer empty bag slots than this no trip begins. */
export const ROOM = 5;
const MAX_PODS = 8, MAX_CHESTS = 6;
/** Turns that try to put away what one trip brought, when something else ends them each time. */
export const TURNS = 5;
/** A pod nobody could walk to is left alone this long, by the whole team (it goes by the board line). */
export const NO_WAY_MS = 60 * 60_000;
/** Where things of all kinds may lie; a requester or buffer chest asks for its own. */
const STORES = /^(wooden|iron|steel|storage|passive-provider)-chest$/;

type Bag = Record<string, number>;
type Target = { name: string; position: Pos };
export type UnclaimedHands = {
  self(): Promise<{ position: Pos; opened: string; cursor: unknown; inventory: { name: string; count: number }[] }>;
  combat(): Promise<Combat>;
  /** The pods on the screen and those the game has an alert for. */
  pods(): Promise<Pod[]>;
  /** Whether the place lies in or beside the area of a living demolisher. */
  hunted(p: Pos): Promise<boolean>;
  freeSlots(): Promise<number>;
  walkTo(p: Pos, reach: number, timeoutMs: number): Promise<{ ok: boolean; reason?: string }>;
  /** in_ammo_slots: what of taken went into the slots of the gun and not into the bag. */
  take(pod: Target): Promise<{ ok: boolean; reason?: string; taken?: Bag; in_ammo_slots?: Bag }>;
  /** What the chest holds, as pointing at it shows; undefined: it is not there. */
  look(chest: Target): Promise<Bag | undefined>;
  /** out: an inserter or loader may take from the chest. any: that, or an inserter puts into it, or a drill stands at it. */
  worked(chest: Target): Promise<{ out: boolean; any: boolean }>;
  /** n absent: all of the item there is in the bag. */
  put(chest: Target, item: string, n?: number): Promise<{ ok: boolean; reason?: string; moved?: number }>;
  /** The looks this work has made untrue. */
  changed(): void;
};

export function unclaimedHandsOf(p: Player & { looks: Pick<Looks, 'at' | 'changed'> }): UnclaimedHands {
  return {
    self: () => p.self(), combat: () => readCombat(p.bridge, p.name), freeSlots: () => p.freeSlots(),
    pods: async () => { const v = await p.view(); return (await readUnclaimed(p.bridge, p.name, v.render_mode === 'game' ? viewRect(p, v) : undefined)).pods; },
    hunted: async (at) => inAreas(await demolisherAreas(p.bridge, p.name), at, AREA_TILES),
    walkTo: (to, reach, ms) => p.walkTo(to, reach, ms),
    take: async (pod) => {
      const r2 = (n: number) => Math.round(n * 100) / 100; // the key of a hover look (looks.ts)
      try {
        const r = await p.takeFrom(pod) as Awaited<ReturnType<UnclaimedHands['take']>>;
        podTaken((p.looks as Partial<Looks>).memory, pod.name, r.taken);
        return r;
      } finally { p.looks.changed('at', `${pod.name}@${r2(pod.position.x)},${r2(pod.position.y)}`); }
    },
    look: async (chest) => {
      const r = await p.looks.at(chest, { refresh: true });
      return r.ok ? totals(r.value.contents ?? []) : undefined;
    },
    worked: async (chest) => {
      const c = chest.position, by = await p.nearby(2.6, { center: c, types: ['inserter', 'mining-drill', 'loader', 'loader-1x1'], resources: false });
      // a loader in line with the chest counts as one that takes, whichever way it runs
      const out = by.some((i) => (/^loader/.test(i.type) ? Math.min(Math.abs(i.position.x - c.x), Math.abs(i.position.y - c.y)) < 0.5 && dist(i.position, c) < 2 : takesFrom(i, c)));
      return { out, any: out || by.some((i) => i.type === 'mining-drill' || (i.direction !== undefined && takesFrom({ ...i, direction: (i.direction + 8) % 16 }, c))) };
    },
    put: (chest, item, n) => (n === undefined ? p.insertInto(chest, item) : p.insertInto(chest, item, n, { about: true })) as Promise<{ ok: boolean; reason?: string; moved?: number }>,
    changed: () => { for (const k of ['inventory', 'around']) p.looks.changed(k); },
  };
}

export type UnclaimedDutyOptions = {
  agent: string;
  hands: UnclaimedHands;
  /** The chests known on this surface, however old the look. */
  chests: () => Promise<Chest[]>;
  board?: Pick<Board, 'claimFuel' | 'message' | 'events' | 'check'>;
  nests?: () => Pos[];
  /** A coded trip there has to wait (trips.ts). */
  waits?: (to: Pos) => Promise<boolean>;
  /** A new order or a chat line waits: no trip begins, and none goes on. */
  interrupt?: () => Promise<boolean>;
  trouble?: () => boolean;
  /** An error the duty does not pass on (duties.ts tells it). */
  failed?: (e: unknown) => void;
  now?: () => number;
};

const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
const at = (p: Pos) => `${Math.round(p.x * 10) / 10}, ${Math.round(p.y * 10) / 10}`;
const totals = (list: { name: string; count: number }[]): Bag => { const o: Bag = {}; for (const i of list) o[i.name] = (o[i.name] ?? 0) + i.count; return o; };
const text = (b: Bag) => itemsText(Object.entries(b).map(([name, count]) => ({ name, count })));
const keyOf = (c: Pos & { name: string }) => `${c.name}@${c.x},${c.y}`;
/** Whether the item is all there is, or nothing is. */
const alone = (b: Bag, item: string) => Object.entries(b).every(([name, n]) => name === item || n <= 0);
const noWay = (p: Pos) => `Unclaimed items at ${at(p)} cannot be reached`;
/** The board line a trip begins with; the gap between trips goes by it. */
const STARTED = /^Unclaimed items near .*: \S+ takes them\.$/;

/** Where each item goes: the nearest chest known to hold it (one that feeds something: to hold it alone), else the nearest that may store anything. no: "chest" or "chest item" found unfit. */
export function placesFor(items: string[], chests: Chest[], from: Pos, no: Set<string>): Map<string, { chest: Chest; items: string[]; /** Holds none of them yet. */ store: string[] }> {
  const near = [...chests].filter((c) => !no.has(keyOf(c))).sort((a, b) => dist(a, from) - dist(b, from));
  const out = new Map<string, { chest: Chest; items: string[]; store: string[] }>();
  for (const item of items) {
    const holder = near.find((c) => (c.items[item] ?? 0) > 0 && (!c.feeds || alone(c.items, item)) && !no.has(`${keyOf(c)} ${item}`));
    const chest = holder ?? near.find((c) => STORES.test(c.name) && !c.feeds && !no.has(`${keyOf(c)} store`) && !no.has(`${keyOf(c)} ${item}`));
    if (!chest) continue;
    const e = out.get(keyOf(chest)) ?? { chest, items: [], store: [] };
    (holder ? e.items : e.store).push(item);
    out.set(keyOf(chest), e);
  }
  return out;
}

export function unclaimedDuty(o: UnclaimedDutyOptions): (signal?: AbortSignal) => Promise<UpkeepReport | undefined> {
  const { hands } = o, now = o.now ?? Date.now, trouble = o.trouble ?? recentTrouble;
  let looked = -Infinity, last = -Infinity;
  const unreached = new Map<string, number>(); // without a board: the line about the pod, and when
  let pending: Bag = {}, turns = 0; // taken out of pods and not put away yet, and the turns spent on that
  const report = (line: string, ran: boolean, ok: boolean) => ({ line, ran, ok, reminder: true }) as UpkeepReport;

  const safe = async (p: Pos, c: Combat): Promise<boolean> =>
    !c.enemies.some((e) => dist(e.nearest, p) <= ENEMY_TILES) && !(o.nests?.() ?? []).some((n) => dist(n, p) <= NEST_TILES) && !(await hands.hunted(p));
  /** Why nothing more is done now. */
  const halt = async (signal: AbortSignal | undefined, until: number, at: Pos[] = []): Promise<string | undefined> => {
    if (signal?.aborted || trouble() || await o.interrupt?.()) return 'something else came first';
    return now() >= until ? 'the time for one trip was over' : underAttack(await hands.combat(), at);
  };

  /** Brings what is pending into chests; says what went where. halted: it goes on at the next turn. */
  const putAway = async (signal: AbortSignal | undefined, until: number): Promise<{ put: string[]; halted?: string }> => {
    const put: string[] = [], no = new Set<string>(), chests = await o.chests();
    for (let visits = 0; visits < MAX_CHESTS; visits++) {
      const me = await hands.self(), bag = totals(me.inventory);
      for (const [item, n] of Object.entries(pending)) { const k = Math.min(n, bag[item] ?? 0); if (k > 0) pending[item] = k; else delete pending[item]; } // used meanwhile
      const c = await hands.combat(), plan = [...placesFor(Object.keys(pending), chests.filter((x) => dist(x, me.position) <= BASE_TILES), me.position, no).values()];
      const next = plan.sort((a, b) => dist(a.chest, me.position) - dist(b.chest, me.position))[0];
      if (!next) break;
      const halted = await halt(signal, until, [next.chest]);
      if (halted) return { put, halted };
      const { chest } = next, key = keyOf(chest), target = { name: chest.name, position: { x: chest.x, y: chest.y } };
      if (!(await safe(target.position, c)) || !(await hands.walkTo(target.position, 5, WALK_MS)).ok) { no.add(key); continue; }
      const work = await hands.worked(target);
      let holds = await hands.look(target);
      if (!holds) { no.add(key); continue; }
      // the chest as it is now decides: what it holds goes in, anything else only when nothing works at it. One that something takes from
      // may feed a line: only an item that is alone in it, now and at the last look (a single stray one among packs is no stock of it)
      if (next.store.length && work.any) no.add(`${key} store`);
      for (const item of [...new Set([...next.items, ...next.store, ...Object.keys(pending).filter((i) => holds![i])])]) {
        const fits: boolean = holds[item] ? !work.out || (alone(holds, item) && alone(chest.items, item)) : !work.any && next.store.includes(item);
        if (!fits) { no.add(`${key} ${item}`); continue; }
        const n = pending[item]!, r = await hands.put(target, item, (bag[item] ?? 0) <= n ? undefined : n), moved = Math.min(n, r.moved ?? 0);
        if (moved > 0) { put.push(`${moved} ${item} into the ${chest.name} at ${at(chest)}`); if (n > moved) pending[item] = n - moved; else delete pending[item]; }
        if (pending[item]) no.add(`${key} ${item}`); // full, or it did not go in
        holds = await hands.look(target); // for the next item, and what it holds now is known to the team
        if (!holds) { no.add(key); break; }
      }
    }
    return { put };
  };

  /** One line for what lies in the bag still, and whether it is given up. */
  const settle = async (signal: AbortSignal | undefined, until: number): Promise<string> => {
    const { put, halted } = await putAway(signal, until), left = text(pending);
    if (!halted || ++turns >= TURNS) { pending = {}; turns = 0; } // no chest for the rest: it is the agent's now
    return [put.length ? `Put ${put.join(', ')}.` : '', left ? (halted && text(pending) ? `Still to put away: ${left} (${halted}).` : `${left} stays in your bag${halted ? '' : ': no fitting chest is known'}.`) : ''].filter(Boolean).join(' ');
  };

  return async (signal) => {
    if (signal?.aborted || trouble()) return undefined;
    try {
      const rest = Object.keys(pending).length > 0;
      if (!rest && now() - looked < LOOK_MS) return undefined;
      const me = await hands.self();
      if (me.opened !== 'none' || me.cursor || await o.interrupt?.()) return undefined;
      const c = await hands.combat();
      if (c.health === null || underAttack(c)) return undefined;
      if (rest) {
        const had = text(pending), said = await settle(signal, now() + TRIP_MS);
        hands.changed();
        return said ? report(`Unclaimed items you took (${had}): ${said}`, true, true) : undefined;
      }
      looked = now();
      if (now() - last < TRIP_GAP_MS) return undefined;
      const pods = await hands.pods(), todo: Pod[] = [];
      if (!pods.length) return undefined;
      const chests = await o.chests(), lines = o.board?.events('message').filter((m) => now() - m.at < NO_WAY_MS).map((m) => String(m.text)) ?? [];
      for (const p of pods.sort((a, b) => dist(a, me.position) - dist(b, me.position))) {
        if (now() - (unreached.get(noWay(p)) ?? -Infinity) < NO_WAY_MS || lines.some((l) => l.startsWith(noWay(p)))) continue;
        if (dist(p, me.position) > REACH_TILES || !chests.some((x) => dist(x, p) <= BASE_TILES) || !(await safe(p, c)) || underAttack(c, [p])) continue;
        if (o.board && !(await o.board.check(o.agent, [{ x1: p.x, y1: p.y, x2: p.x, y2: p.y }], 'take_from', { probe: true })).ok) continue;
        if (await o.waits?.(p)) continue;
        todo.push(p);
      }
      if (!todo.length || (await hands.freeSlots()) < ROOM) return undefined;
      if (o.board) {
        if (!(await o.board.claimFuel(o.agent, [CLAIM_KEY], CLAIM_MS)).length) return undefined;
        const before = o.board.events('message').filter((m) => STARTED.test(String(m.text))).at(-1);
        if (before && now() - before.at < TRIP_GAP_MS) { await o.board.claimFuel(o.agent, [CLAIM_KEY], 0); return undefined; }
        await o.board.message(o.agent, 'all', `Unclaimed items near ${at(todo[0]!)}: ${o.agent} takes them.`, null, true);
      }
      last = now();
      const until = now() + TRIP_MS, from: string[] = [], got: Bag = {}, slots: Bag = {}, far: string[] = [];
      let why = '', here = me.position;
      try {
        for (let n = 0; n < MAX_PODS && todo.length; n++) {
          const pod = todo.sort((a, b) => dist(a, here) - dist(b, here))[0]!;
          const stop = await halt(signal, until, [pod]);
          if (stop) { why = stop; break; }
          todo.shift();
          const w = await hands.walkTo(pod, 4, WALK_MS);
          if (!w.ok) {
            const cut = await halt(signal, until, [pod]);
            if (cut) { why = cut; break; } // the walk was ended: that says nothing about the way
            const line = `${noWay(pod)} (${w.reason}): left alone for an hour.`;
            far.push(line);
            if (o.board) await afterAct(o.board, 'pod out of reach', () => o.board!.message(o.agent, 'all', line, null, true)); else unreached.set(noWay(pod), now());
            continue;
          }
          here = pod;
          const target = { name: pod.name, position: { x: pod.x, y: pod.y } };
          let r = await hands.take(target);
          if (!r.ok && !r.taken && /cursor is not on the target/.test(r.reason ?? '')) r = await hands.take(target); // nothing was clicked: once more
          for (const [item, k] of Object.entries(r.taken ?? {})) {
            const slot = Math.min(k, r.in_ammo_slots?.[item] ?? 0);
            got[item] = (got[item] ?? 0) + k;
            if (slot) slots[item] = (slots[item] ?? 0) + slot; // loaded, not in the bag: nothing to put away
            if (k > slot) pending[item] = (pending[item] ?? 0) + k - slot;
          }
          if (r.taken && Object.keys(r.taken).length) from.push(at(pod));
          else if (!r.ok) why = `nothing came out at ${at(pod)} (${r.reason})`;
          if ((await hands.freeSlots()) === 0) { why = 'your bag is full'; break; }
        }
        const took = from.length ? `Took ${text(got)} out of the landed pod${from.length > 1 ? 's' : ''} at ${from.join('; ')}.${Object.keys(slots).length ? ` Of these ${text(slots)} went into your gun's ammunition slots (in_ammo_slots).` : ''}` : '';
        const said = from.length ? await settle(signal, until) : '';
        const line = [took, said, why ? `Not all: ${why}.` : ''].filter(Boolean).join(' ');
        if (from.length && o.board) await afterAct(o.board, 'items taken', () => o.board!.message(o.agent, 'all', `Unclaimed items: ${line}`, null, true));
        const all = [line, ...far].filter(Boolean).join(' '); // the board has the lines of far already
        return all ? report(`Unclaimed items (done for you): ${all}`, from.length > 0, from.length > 0) : undefined;
      } finally {
        hands.changed();
        await o.board?.claimFuel(o.agent, [CLAIM_KEY], 0).catch(() => []);
      }
    } catch (e) {
      o.failed?.(e);
      return undefined; // no character, or a sense that fails: a later step tries again
    }
  };
}
