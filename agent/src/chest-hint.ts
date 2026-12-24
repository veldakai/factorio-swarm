// A craft or a build that fails for want of goods says which chests held them: the agent's own looks (also old ones, with their age),
// and the teammates' chests the board records. run.ts puts it round every tool of a task.
import type { Memory } from '../../rig/src/memory.ts';
import type { Pos } from '../../rig/src/senses.ts';
import type { Board } from './board.ts';
import { allTeamChests, mergeChests, ownChests, type Chest } from './chests.ts';
import { ago } from './seen-lying.ts';
import { ToolRegistry, type ToolResult } from './tools.ts';

const SHOWN = 3;
/** The hint takes at most this long: a stopped tool has 2 s to end, and the board's lock can take 10 s. */
export const HINT_MS = 300;
/** It names the chests itself. */
const NAMES_THEM = new Set(['rebuild_losses']);

/** What a tool's answer says the bag is short of, by item. */
export function lackingIn(input: Record<string, unknown>, r: ToolResult): Record<string, number> {
  const m = (r.missing ?? r.short_of) as Record<string, unknown> | undefined;
  if (m && typeof m === 'object') {
    if (typeof m.item === 'string') return { [m.item]: Math.max(1, Number(m.need) - Number(m.have) || 1) }; // upgrade
    const out = Object.entries(m).filter((e): e is [string, number] => typeof e[1] === 'number' && e[1] > 0);
    if (out.length) return Object.fromEntries(out);
  }
  if (r.ok) return {};
  const said = /^missing ([a-z0-9-]+): have (\d+), need (?:at least )?(\d+)/.exec(String(r.reason));
  if (said) return { [said[1]!]: Math.max(1, Number(said[3]) - Number(said[2])) };
  return r.reason === 'not in inventory' && typeof input.item === 'string' ? { [input.item]: Math.max(1, Number(input.count) || 1) } : {};
}

/** Up to three chests, those with the most of what is lacking first, each with its place, what it held and how old the look is; "" when none is known. A chest that feeds a machine is left out. */
export function chestsHolding(list: Chest[], lacking: Record<string, number>, from: Pos, tick: number): string {
  const open = { ...lacking }, left = list.filter((c) => !c.feeds && Object.keys(lacking).some((i) => c.items[i])), out: Chest[] = [];
  const covers = (c: Chest) => Object.entries(open).reduce((n, [i, k]) => n + Math.min(c.items[i] ?? 0, k) / lacking[i]!, 0);
  const far = (c: Chest) => Math.hypot(c.x - from.x, c.y - from.y);
  while (out.length < SHOWN && left.length) {
    const best = left.reduce((a, b) => (covers(b) - covers(a) || far(a) - far(b)) > 0 ? b : a);
    if (!covers(best)) break; // the ones named hold enough
    left.splice(left.indexOf(best), 1);
    out.push(best);
    for (const i of Object.keys(open)) open[i] = Math.max(0, open[i]! - (best.items[i] ?? 0));
  }
  return out.map((c) => `${c.name} at ${c.x}, ${c.y}: ${Object.keys(lacking).filter((i) => c.items[i]).map((i) => `${c.items[i]} ${i}`).join(' and ')} (seen ${ago((tick - c.tick) * 1000 / 60)})`).join('; ');
}

/** The same tools; an answer that names goods the bag lacks also names the chests that held them: in the reason of a failure, else in in_chests. */
export function namesChests(reg: ToolRegistry, team?: { board: Board; agent: string }): ToolRegistry {
  const out = new ToolRegistry();
  for (const { name } of reg.specs()) {
    const tool = reg.get(name)!;
    out.add(NAMES_THEM.has(name) ? tool : { ...tool, async run(h, i, ctx): Promise<ToolResult> {
      const r = await tool.run(h, i, ctx), lacking = lackingIn(i, r);
      if (!Object.keys(lacking).length) return r;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<undefined>((done) => { timer = setTimeout(() => done(undefined), HINT_MS); });
      /** What it gives, or nothing when it fails or the time is over (then it ends unheard). */
      const inTime = <T>(p: Promise<T>): Promise<T | undefined> => Promise.race([p.catch(() => undefined), late]);
      try {
        const memory = h.looks.memory as Memory, me = await inTime(h.self());
        if (!me) return r;
        const { tick, position } = me;
        // A busy board, or a call that was stopped: the own looks do.
        const shared = team && !ctx?.signal.aborted ? await inTime(allTeamChests(team.board, team.agent, memory, tick)) : undefined;
        const at = chestsHolding(mergeChests(shared ?? [], ownChests(memory, true), tick, Infinity), lacking, position, tick);
        if (!at) return r;
        return r.ok ? { ...r, in_chests: at } : { ...r, reason: `${r.reason}. In chests: ${at}. Fetch it with take_from` };
      } catch { return r; } finally { clearTimeout(timer); } // the tool's own answer stands
    } });
  }
  return out;
}
