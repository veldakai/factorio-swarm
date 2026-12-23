// The belt duty: a belt that stands still because of items nobody there takes (rig/src/belt-junk.ts) is found between model
// steps, with no model call. It only says so: one quiet board line per place. With CLEARS on, the team clears it itself:
// what was taken off goes on the board, and the same place clogging again within 20 minutes becomes a team job.
import { judge, beltEnds, sourceText, type End, type Jam } from '../../rig/src/belt-junk.ts';
import { clearBelt, type ClearHands, type ClearResult } from '../../rig/src/routines/clear-belt.ts';
import type { Player } from '../../rig/src/player.ts';
import type { Looks } from '../../rig/src/looks.ts';
import { underAttack } from '../../rig/src/routines/repair-area.ts';
import { readCombat, type Combat } from '../../rig/src/combat.ts';
import type { Board } from './board.ts';
import { recentTrouble } from './self-defence.ts';
import type { UpkeepReport } from './upkeep.ts';

/** Off: the duty only reports; it takes nothing off a belt and walks nowhere. */
export const CLEARS = false;
/** A place is reported at most this often. */
export const SAY_MS = 30 * 60_000;
export const GAP_TICKS = 150 * 60;
export const AGAIN_MS = 20 * 60_000;
/** A jam the duty could not clear is left for this long. */
export const SKIP_TICKS = 10 * 3600;
const CLAIM_KEY = 'belt-junk';
const CLAIM_MS = 150_000;
const WALK_MS = 60_000;
/** A jam further from the agent than this is left to someone nearer. */
export const FAR_TILES = 100;
/** How far from the end a chest is looked for. */
export const CHEST_TILES = 20;
const CHESTS = ['wooden-chest', 'iron-chest', 'steel-chest'];

export type BeltHands = {
  ends(): Promise<End[]>;
  self(): Promise<{ position: { x: number; y: number }; opened: string; cursor: unknown }>;
  combat(): Promise<Combat>;
  walkTo(p: { x: number; y: number }, reach: number, timeoutMs?: number): Promise<{ ok: boolean; reason?: string }>;
  clear(from: { x: number; y: number }, to: { x: number; y: number }): Promise<ClearResult>;
  /** Puts what was taken off into chests nearby that hold the same, never one within 2 tiles of `avoid`; says what went where. */
  stow?(items: Record<string, number>, avoid: { x: number; y: number }[], free?: Free): Promise<string>;
};
/** The duty's hands over guarded power hands. */
export type StowHands = Pick<Player, 'nearby' | 'walkTo' | 'stashInto'> & { looks: Pick<Looks, 'at'> };
/** Whether no teammate's claim holds the place. */
export type Free = (p: { x: number; y: number }) => Promise<boolean>;
/** Only a chest that holds the item already and is no teammate's; what finds none stays in the bag. */
export async function stow(h: StowHands, items: Record<string, number>, avoid: { x: number; y: number }[], free: Free = async () => true): Promise<string> {
  const near = [];
  for (const c of await h.nearby(CHEST_TILES, { names: CHESTS, resources: false, limit: 30 })) {
    if (!avoid.some((a) => Math.hypot(a.x - c.position.x, a.y - c.position.y) <= 2) && await free(c.position)) near.push(c);
  }
  const seen: { name: string; position: { x: number; y: number }; holds: string[] }[] = [];
  for (const c of near) {
    const l = await h.looks.at({ name: c.name, position: c.position }, { refresh: true });
    if (l.ok) seen.push({ name: c.name, position: c.position, holds: (l.value.contents ?? []).map((i) => i.name) });
  }
  const said: string[] = [];
  for (const [item, n] of Object.entries(items)) {
    const c = seen.find((x) => x.holds.includes(item));
    if (!c || !(await h.walkTo(c.position, 6, 20_000)).ok) continue;
    const r = await h.stashInto(c, item, n);
    const moved = 'moved' in r ? Number(r.moved ?? 0) : 0;
    if (moved > 0) said.push(`${moved} ${item} into the chest at ${c.position.x}, ${c.position.y}`);
  }
  return said.length ? `put ${said.join(', ')}` : 'kept in the bag';
}
export const beltHandsOf = (h: ClearHands & StowHands & Pick<BeltHands, 'self'>): BeltHands => ({
  stow: (items, avoid, free) => stow(h, items, avoid, free),
  ends: () => beltEnds(h.bridge, h.name),
  self: () => h.self(), combat: () => readCombat(h.bridge, h.name),
  walkTo: (p, reach, ms) => h.walkTo(p, reach, ms),
  clear: (a, z) => clearBelt(h, a, z, { maxSeconds: 60 }),
});

export type BeltDutyOptions = {
  agent: string;
  hands: BeltHands;
  tick: () => Promise<number>;
  board?: Pick<Board, 'claimFuel' | 'message' | 'list' | 'post' | 'allTasks' | 'events' | 'check'>;
  /** Default CLEARS. */
  clears?: boolean;
  trouble?: () => boolean;
  now?: () => number;
};

const where = (j: Jam) => `${j.at.x}, ${j.at.y}`;
const head = (j: Jam) => `Belt unblocked at ${where(j)}`;

export function beltDuty(o: BeltDutyOptions): (signal?: AbortSignal) => Promise<UpkeepReport | undefined> {
  const trouble = o.trouble ?? recentTrouble, now = o.now ?? Date.now;
  let last = -Infinity;
  const skip = new Map<string, number>(); // place -> tick
  const cleared = new Map<string, number>(); // place -> ms; the board's messages say what teammates cleared
  const report = (line: string, ran: boolean, ok: boolean) => ({ line, ran, ok, reminder: true }) as UpkeepReport;
  const lately = async (j: Jam) => {
    if (now() - (cleared.get(where(j)) ?? -Infinity) < AGAIN_MS) return true;
    const msgs = o.board ? (await o.board.list(o.agent)).messages : [];
    return msgs.some((m) => m.text.startsWith(`${head(j)}:`) && now() - m.at < AGAIN_MS);
  };
  const told = new Set<string>();
  /** Left alone for a while, and on the board once. */
  const stuck = async (j: Jam, tick: number, why: string) => {
    skip.set(where(j), tick + SKIP_TICKS);
    const start = `Belt blocked at ${where(j)}:`, line = `${start} ${why}.`;
    const said = told.has(where(j)) || !!(o.board && (await o.board.list(o.agent)).messages.some((m) => m.text.startsWith(start)));
    told.add(where(j));
    if (!said) await o.board?.message(o.agent, 'all', line, tick, true);
    return report(line, false, false);
  };
  const reported = new Map<string, number>(); // place -> ms
  /** Says a jam not said lately, by any agent or before a restart (the board's events keep every line). */
  const tell = async (jams: Jam[], tick: number) => {
    const sent = o.board?.events('message') ?? [];
    const jam = jams.find((j) => now() - (reported.get(where(j)) ?? -Infinity) >= SAY_MS
      && !sent.some((m) => String(m.text).startsWith(`Belt blocked at ${where(j)}:`) && now() - m.at < SAY_MS));
    if (!jam || !o.board || !(await o.board.claimFuel(o.agent, [CLAIM_KEY], CLAIM_MS)).length) return;
    reported.set(where(jam), now());
    const waits = [...new Set(jam.waiting.map((t) => t.name))].join(' and ');
    await o.board.message(o.agent, 'all', `Belt blocked at ${where(jam)}: ${jam.foreign.join(', ')} stands there, ${waits} waits; likely from ${sourceText(jam.sources)}.`, tick, true);
  };
  return async (signal) => {
    if (signal?.aborted || trouble()) return undefined;
    try {
      const tick = await o.tick();
      if (tick - last < GAP_TICKS) return undefined;
      if (!(o.clears ?? CLEARS)) {
        last = tick;
        await tell(judge(await o.hands.ends()), tick);
        return undefined;
      }
      const me = await o.hands.self();
      if (me.opened !== 'none' || me.cursor || underAttack(await o.hands.combat())) return undefined;
      const far = (j: Jam) => Math.hypot(j.at.x - me.position.x, j.at.y - me.position.y);
      const jams = judge(await o.hands.ends()).filter((j) => far(j) <= FAR_TILES && tick >= (skip.get(where(j)) ?? 0)).sort((a, b) => far(a) - far(b));
      let jam: Jam | undefined = jams[0];
      if (!jam) { last = tick; return undefined; }
      if (o.board && !(await o.board.claimFuel(o.agent, [CLAIM_KEY], CLAIM_MS)).length) return undefined;
      last = tick;
      const names = jam.foreign.join(', '), source = sourceText(jam.sources);
      if (await lately(jam)) {
        skip.set(where(jam), tick + SKIP_TICKS);
        const goal = `Stop the source of ${names} on the belt that ends at ${where(jam)}: it clogged twice in 20 minutes and ${jam.waiting[0]!.name} waits. It comes from ${source}. Change that, then clear_belt from ${jam.from.x}, ${jam.from.y} to ${where(jam)}.`;
        const open = o.board ? (await o.board.allTasks(o.agent)).some((t) => (t.state === 'open' || t.state === 'claimed') && t.goal.includes(`ends at ${where(jam!)}:`)) : false;
        if (!open) await o.board?.post(goal, o.agent);
        return report(`Belt: ${goal}`, false, false);
      }
      const w = await o.hands.walkTo(jam.from, 3, WALK_MS);
      if (!w.ok) return await stuck(jam, tick, `${names} block it and there is no way there (${w.reason})`);
      // looked at again on the spot: it may have been seen to meanwhile
      jam = judge(await o.hands.ends()).find((j) => where(j) === where(jam!));
      if (!jam || signal?.aborted || trouble()) return undefined;
      const r = await o.hands.clear(jam.from, jam.at);
      if (!r.ok) {
        if (r.interrupted) { skip.set(where(jam), tick + SKIP_TICKS); return report(`Belt: could not clear ${names} at ${where(jam)}: ${r.reason}`, false, false); }
        return await stuck(jam, tick, `could not take ${names} off: ${r.reason}`);
      }
      cleared.set(where(jam), now());
      const line = `${head(jam)}: took ${jam.foreign.join(', ')} off (${jam.waiting[0]!.name} was waiting); it comes from ${sourceText(jam.sources)}.`;
      await o.board?.message(o.agent, 'all', line, tick, true);
      let put = '';
      if (o.hands.stow && r.gained && Object.keys(r.gained).length) put = await o.hands.stow(r.gained, jam.sources, async (p) => !o.board || (await o.board.check(o.agent, [{ x1: p.x, y1: p.y, x2: p.x, y2: p.y }], 'stash_into', { probe: true })).ok).catch((e) => `kept in the bag (${(e as Error).message.slice(0, 80)})`);
      return report(put ? `${line} Then ${put}.` : line, true, true);
    } catch (e) {
      return report(`Belt: the belt ends could not be checked (${(e as Error).message.slice(0, 120)}).`, false, false);
    }
  };
}
