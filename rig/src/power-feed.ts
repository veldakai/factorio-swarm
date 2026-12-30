// What feeds the electric network an entity is on, as the electricity window of a pole beside it lists it: the energy made per producer
// prototype since the network exists (output_counts; input_counts is what was used). Read only. Every caller opens that window first
// (looks.power) and, with no window, knows nothing. The game renumbers networks, so an answer is kept for minutes at most.
// The totals are history, not the present: after a line is cut or a pole mined, one half (the larger one) keeps all of it, the other
// starts empty (measured 2.1.28). So an empty list says nothing, and a listed steam engine may stand on a line cut off since.
import type { Bridge } from './bridge.ts';
import { covers } from './pole-geometry.ts';
import { CHARTED, query, type Box, type Pos } from './senses.ts';

/** network: false, the entity is on none. producers: prototype name to energy made, empty when nothing was ever made. */
export type PowerFeed = { network: boolean; producers: Record<string, number> };
/** Entities one read takes. */
export const FEED_MAX = 100;

export const POWER_FEED = `local P = game.get_player(A.player)
${CHARTED}local out = {}
for i, m in ipairs(A.list) do
  local e = P.surface.find_entities_filtered{name = m.name, position = m.position, radius = 0.5, force = P.force, limit = 1}[1]
  if not e or not shown(e) then out[i] = false
  elseif not e.electric_network_id then out[i] = {network = false}
  else
    local sub = e.electric_network
    out[i] = {network = true, producers = sub and sub.parent_network.statistics.output_counts or nil}
  end
end
return helpers.table_to_json(out)`;

/** One answer per entity, in order (at most FEED_MAX); null: it is not there or not shown to this player. */
export async function powerFeeds(b: Bridge, player: string, list: { name: string; position: Pos }[]): Promise<(PowerFeed | null)[]> {
  const asked = list.slice(0, FEED_MAX).map((m) => ({ name: m.name, position: { x: m.position.x, y: m.position.y } }));
  if (!asked.length) return [];
  const r = await query(b, POWER_FEED, { player, list: asked });
  return asked.map((_, i) => {
    const v = (Array.isArray(r) ? r[i] : undefined) as { network?: boolean; producers?: unknown } | false | undefined;
    if (!v) return null;
    const made = v.producers && !Array.isArray(v.producers) ? (v.producers as Record<string, number>) : {}; // an empty Lua table arrives as {}
    return { network: !!v.network, producers: Object.fromEntries(Object.entries(made).filter(([, n]) => n > 0)) };
  });
}

const STEAM = new Set(['steam-engine', 'steam-turbine']);
/** steam: an engine or turbine has fed this network. other: only something else has. unknown: on no network, not read, or nothing ever made. */
export function feedKind(f: PowerFeed | null | undefined): 'steam' | 'other' | 'unknown' {
  const names = f?.network ? Object.keys(f.producers) : [];
  return !names.length ? 'unknown' : names.some((n) => STEAM.has(n)) ? 'steam' : 'other';
}

/** Of the things on screen, the pole whose supply square covers the machine: the one to click for its network's window. */
export function coveringPole(screen: { name: string; type: string; position: Pos; box?: Box }[], kinds: Record<string, { supplyArea?: number } | undefined>, machine: { name: string; position: Pos }): { name: string; position: Pos } | undefined {
  const far = (p: Pos) => Math.hypot(p.x - machine.position.x, p.y - machine.position.y);
  const { x, y } = machine.position;
  const box = screen.find((e) => e.name === machine.name && far(e.position) < 0.5)?.box ?? { left_top: { x: x - 0.5, y: y - 0.5 }, right_bottom: { x: x + 0.5, y: y + 0.5 } };
  return screen.filter((e) => e.type === 'electric-pole' && covers({ position: e.position, supply: kinds[e.name]?.supplyArea ?? 2.5 }, box)).sort((a, b) => far(a.position) - far(b.position))[0];
}
