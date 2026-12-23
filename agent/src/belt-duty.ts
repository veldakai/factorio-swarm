// The belt duty: a belt that stands still because of items nobody there takes (rig/src/belt-junk.ts) is found and cleared by
// the team itself, between model steps, with no model call. One holder at a time, about every 2.5 minutes, after fuel and
// repair and never in a fight. What was taken off and where it comes from goes on the board; the same place clogging again
// within 20 minutes becomes a team job to stop the source.
import { judge, beltEnds, sourceText, type End, type Jam } from '../../rig/src/belt-junk.ts';
import { clearBelt, type ClearHands, type ClearResult } from '../../rig/src/routines/clear-belt.ts';
import { underAttack } from '../../rig/src/routines/repair-area.ts';
import { readCombat, type Combat } from '../../rig/src/combat.ts';
import type { Board } from './board.ts';
import { recentTrouble } from './self-defence.ts';
import type { UpkeepReport } from './upkeep.ts';

export const GAP_TICKS = 150 * 60;
export const AGAIN_MS = 20 * 60_000;
/** A jam the duty could not clear is left for this long. */
export const SKIP_TICKS = 10 * 3600;
const CLAIM_KEY = 'belt-junk';
const CLAIM_MS = 150_000;
const WALK_MS = 60_000;

export type BeltHands = {
  ends(): Promise<End[]>;
  self(): Promise<{ position: { x: number; y: number }; opened: string; cursor: unknown }>;
  combat(): Promise<Combat>;
  walkTo(p: { x: number; y: number }, reach: number, timeoutMs?: number): Promise<{ ok: boolean; reason?: string }>;
  clear(from: { x: number; y: number }, to: { x: number; y: number }): Promise<ClearResult>;
};
/** The duty's hands over guarded power hands. */
export const beltHandsOf = (h: ClearHands & Pick<BeltHands, 'self'>): BeltHands => ({
  ends: () => beltEnds(h.bridge, h.name),
  self: () => h.self(), combat: () => readCombat(h.bridge, h.name),
  walkTo: (p, reach, ms) => h.walkTo(p, reach, ms),
  clear: (a, z) => clearBelt(h, a, z, { maxSeconds: 60 }),
});

export type BeltDutyOptions = {
  agent: string;
  hands: BeltHands;
  tick: () => Promise<number>;
  board?: Pick<Board, 'claimFuel' | 'message' | 'list' | 'post' | 'allTasks'>;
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
  return async (signal) => {
    if (signal?.aborted || trouble()) return undefined;
    try {
      const tick = await o.tick();
      if (tick - last < GAP_TICKS) return undefined;
      const me = await o.hands.self();
      if (me.opened !== 'none' || me.cursor || underAttack(await o.hands.combat())) return undefined;
      if (o.board && !(await o.board.claimFuel(o.agent, [CLAIM_KEY], CLAIM_MS)).length) return undefined;
      last = tick;
      const far = (j: Jam) => Math.hypot(j.at.x - me.position.x, j.at.y - me.position.y);
      const jams = judge(await o.hands.ends()).filter((j) => tick >= (skip.get(where(j)) ?? 0)).sort((a, b) => far(a) - far(b));
      let jam: Jam | undefined = jams[0];
      if (!jam) return undefined;
      const names = jam.foreign.join(', '), source = sourceText(jam.sources);
      if (await lately(jam)) {
        skip.set(where(jam), tick + SKIP_TICKS);
        const goal = `Stop the source of ${names} on the belt that ends at ${where(jam)}: it clogged twice in 20 minutes and ${jam.waiting[0]!.name} waits. It comes from ${source}. Change that, then clear_belt from ${jam.from.x}, ${jam.from.y} to ${where(jam)}.`;
        const open = o.board ? (await o.board.allTasks(o.agent)).some((t) => (t.state === 'open' || t.state === 'claimed') && t.goal.includes(`ends at ${where(jam!)}:`)) : false;
        if (!open) await o.board?.post(goal, o.agent);
        return report(`Belt: ${goal}`, false, false);
      }
      const w = await o.hands.walkTo(jam.from, 3, WALK_MS);
      if (!w.ok) { skip.set(where(jam), tick + SKIP_TICKS); return report(`Belt: ${names} block the belt at ${where(jam)}; no way there (${w.reason}).`, false, false); }
      // looked at again on the spot: it may have been seen to meanwhile
      jam = judge(await o.hands.ends()).find((j) => where(j) === where(jam!));
      if (!jam || signal?.aborted || trouble()) return undefined;
      const r = await o.hands.clear(jam.from, jam.at);
      if (!r.ok) { skip.set(where(jam), tick + SKIP_TICKS); return report(`Belt: could not clear ${names} at ${where(jam)}: ${r.reason}`, false, false); }
      cleared.set(where(jam), now());
      const line = `${head(jam)}: took ${jam.foreign.join(', ')} off (${jam.waiting[0]!.name} was waiting); it comes from ${sourceText(jam.sources)}.`;
      await o.board?.message(o.agent, 'all', line, tick);
      return report(line, true, true);
    } catch (e) {
      return report(`Belt: the belt ends could not be checked (${(e as Error).message.slice(0, 120)}).`, false, false);
    }
  };
}
