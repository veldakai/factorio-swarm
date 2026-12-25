// The remove_ghosts tool: takes the ghosts of an area off the map, from afar, so that robots stop rebuilding a place that is given up
// (rig/src/routines/remove-ghosts.ts). What a teammate has claimed or a running laser_strike has drawn stays; the board closes the losses and jobs
// of the ghosts that went, and the others get one line.
import { removeGhosts, REMOVE_GHOSTS, REMOVE_SECONDS, type GhostHands } from '../../rig/src/routines/remove-ghosts.ts';
import { LASER, type Thing } from '../../rig/src/routines/strike-plan.ts';
import { dropGaps } from './ghost-sweep.ts';
import { powerHands } from './hands-guard.ts';
import { nestTeam } from './losses-nests.ts';
import { isLeft } from './strike-note.ts';
import { bookOf, ghostKey } from './unbuildable.ts';
import type { Tool, ToolResult } from './tools.ts';

type Hands = Parameters<Tool['run']>[0];
type Area = { x1: number; y1: number; x2: number; y2: number };
const near = (a: Thing, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y) < 0.5;
const middle = (l: Thing[]) => [l.map((t) => t.x), l.map((t) => t.y)].map((v) => Math.round((Math.min(...v) + Math.max(...v)) / 2)).join(', ');

/** Why some of these ghosts stay: a teammate works with them. A claimed one goes when the call names it and its area lies in the claim. */
export async function teamGhosts(h: Hands, ghosts: Thing[], call: Area, names: string[]): Promise<Map<Thing, string>> {
  const out = new Map<Thing, string>(), team = nestTeam(h.looks.memory);
  if (!team) return out;
  const { board, agent } = team, shut = (await board.closedTo?.(agent)) ?? [];
  const claims = shut.length ? ((await board.list?.(agent))?.claims ?? []).filter((c) => c.owner !== agent && shut.some((r) => r.x1 === c.rect.x1 && r.y1 === c.rect.y1 && r.x2 === c.rect.x2 && r.y2 === c.rect.y2)) : [];
  const strikes = (await board.strikes?.(agent, (b) => b.list.filter((n) => n.by !== agent && n.asleep === undefined && !isLeft(n, b.now)))) ?? [];
  for (const g of ghosts) {
    const strike = strikes.find((n) => (g.name === LASER && n.lasers.some((l) => near(g, l))) || [...n.poles, ...n.ways].some((p) => p.name === g.name && near(g, p)));
    if (strike) { out.set(g, `${strike.by} is making a laser_strike with it now`); continue; }
    const c = claims.find(({ rect: r }) => g.x >= r.x1 && g.x <= r.x2 && g.y >= r.y1 && g.y <= r.y2);
    if (!c) continue;
    const r = c.rect, meant = names.includes(g.name) && call.x1 >= r.x1 - 1 && call.x2 <= r.x2 + 1 && call.y1 >= r.y1 - 1 && call.y2 <= r.y2 + 1;
    if (!meant) out.set(g, `${c.owner} has claimed ${r.x1}, ${r.y1} to ${r.x2}, ${r.y2} for "${c.purpose}". If they must go all the same, ask ${c.owner}, or call with that area and their names`);
  }
  return out;
}

/** The team forgets what belonged to these ghosts, and hears of it in one line. */
async function forget(h: Hands, gone: Thing[]): Promise<void> {
  const memory = h.looks.memory, team = nestTeam(memory), tick = (await h.self()).tick, keys = gone.map((g) => ghostKey(g.name, g));
  await bookOf(memory)?.remove(keys, tick);
  if (!team) return;
  await team.board.ghostsRemoved?.(team.agent, gone, tick);
  await dropGaps(team.board.dir, new Set(keys));
  const count: Record<string, number> = {};
  for (const g of gone) count[g.name] = (count[g.name] ?? 0) + 1;
  await team.board.message?.(team.agent, 'all', `Took ${gone.length} ghost${gone.length === 1 ? '' : 's'} off the map round ${middle(gone)} (${Object.entries(count).map(([n, c]) => `${c} ${n}`).join(', ')}): the place is given up, do not rebuild it.`, tick, true);
}

export const removeGhostsTool = (watch: Tool['watch'], remove: typeof removeGhosts = removeGhosts): Tool => ({
  name: 'remove_ghosts',
  description:
    'Take ghosts (planned or destroyed things that robots or players would build) off the map in an area, from wherever you stand: nobody walks there. ' +
    'Use it for a place given up, in reach of a worm or nest, where robots rebuild turrets that are shot again and again, and for old drawings nobody needs. ' +
    'Only ghosts go: what stands, trees and items stay, and check says that a second look found no new cross on them. The team forgets the losses that belong to the ghosts. ' +
    'What a teammate has claimed stays, see left. Not for a place the base needs: there clear the nest or put loaded turrets first.',
  input_schema: {
    type: 'object', additionalProperties: false, required: ['x1', 'y1', 'x2', 'y2', 'names', 'dry_run'],
    properties: {
      x1: { type: 'number', description: 'West edge of the area, world x.' }, y1: { type: 'number', description: 'North edge, world y.' },
      x2: { type: 'number', description: 'East edge; at most 200 tiles from x1.' }, y2: { type: 'number', description: 'South edge; at most 200 tiles from y1.' },
      names: { type: 'string', description: 'Only ghosts of these, for example "laser-turret, gun-turret"; "" for all.' },
      dry_run: { type: 'boolean', description: 'true: only say what would go and what stays.' },
    },
  },
  routine: { name: REMOVE_GHOSTS.name, version: REMOVE_GHOSTS.version },
  effect: 'global', // it judges the claims ghost by ghost (teamGhosts)
  watch,
  deadlineSeconds: () => REMOVE_SECONDS + 10,
  async run(h, i): Promise<ToolResult> {
    const [a, b, c, d] = [i.x1, i.y1, i.x2, i.y2].map(Number) as [number, number, number, number];
    if (![a, b, c, d].every(Number.isFinite)) return { ok: false, reason: 'x1, y1, x2, y2 are the edges of the area with the ghosts' };
    const area = { x1: Math.min(a, c), y1: Math.min(b, d), x2: Math.max(a, c), y2: Math.max(b, d) };
    const names = String(i.names ?? '').split(/[\s,;"'[\]]+/).filter(Boolean);
    try {
      const { gone, ...r } = await remove(Object.assign(powerHands(h), { looks: h.looks }) as unknown as GhostHands, {
        ...area, ...(names.length ? { names } : {}), dryRun: i.dry_run === true || String(i.dry_run) === 'true', spare: (ghosts) => teamGhosts(h, ghosts, area, names),
      });
      if (gone?.length) try { await forget(h, gone); } catch (e) {
        return { ...r, team: `the board could not note it (${(e as Error).message.slice(0, 80)}): tell the others that this place is given up` } as unknown as ToolResult;
      }
      return r as unknown as ToolResult;
    } finally { for (const k of ['at', 'around', 'map']) h.looks.changed(k); }
  },
});
