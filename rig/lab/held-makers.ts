// The look at what holds the makers of a short item (agent/src/held-makers.ts) on a COPY of a real save. Read-only.
//   ./swarm lab real-save --run rig/lab/held-makers.ts --only [--server first | --save FILE]
// For an agent on nauvis and three items: the makers by state, the stops found, the line that would be added and the milliseconds. No map is
// opened: the hands show the box asked for. Fails when a read throws or takes over SLOW_MS. The save may hold no fault, so none is demanded.
import { heldText, lookAtHeld } from '../../agent/src/held-makers.ts';
import { readMakers } from '../src/product-falls.ts';
import { query, type Box } from '../src/senses.ts';
import { readStops } from '../src/stops.ts';
import type { SenseRead } from '../src/sense-smoke.ts';

const ITEMS = ['automation-science-pack', 'chemical-science-pack', 'rocket-fuel'], SLOW_MS = 1000;

const WHO = `for _, p in pairs(game.players) do
  if p.surface.name == 'nauvis' and not p.name:find('^rsv%-') then return helpers.table_to_json{agent = p.name} end
end
return helpers.table_to_json{}`;

const read: SenseRead = {
  name: 'held makers', file: 'stops.ts',
  async run(s) {
    const { agent }: { agent?: string } = await query(s.b, WHO, {});
    if (!agent) throw new Error('no agent on nauvis in this save');
    const slow: string[] = [], out: Record<string, number> = {};
    // every read the look makes goes through here and is timed by itself
    const bridge = Object.create(s.b) as typeof s.b;
    let longest = 0;
    bridge.raw = async (m) => {
      const t0 = Date.now();
      try { return await s.b.raw(m); } finally { longest = Math.max(longest, Date.now() - t0); }
    };
    const hands = { bridge, name: agent, closeMap: async () => {}, looks: { map: async (box: Box) => ({ ok: true, value: { rect: box } }) } } as unknown as Parameters<typeof lookAtHeld>[0];
    for (const item of ITEMS) {
      longest = 0;
      const t0 = Date.now(), all = await readMakers(hands, item);
      const got = await lookAtHeld(hands, item, { stops: readStops });
      const ms = Date.now() - t0, states = new Map<string, number>();
      for (const m of got?.makers ?? []) states.set(m.status ?? '?', (states.get(m.status ?? '?') ?? 0) + 1);
      console.log(`${item} for ${agent}: ${all.length} makers, looked at: ${[...states].map(([k, n]) => `${n} ${k}`).join(', ') || 'none'}; ${ms} ms, longest read ${longest} ms`);
      for (const st of got?.stops ?? []) console.log(`  stop: ${st.machines.length} machines, ${st.at.k} at ${st.at.x},${st.at.y}`);
      console.log(`  line: ${heldText(item, got) || '(nothing added)'}`);
      if (longest > SLOW_MS) slow.push(`${item} ${longest} ms`);
      out[item] = longest;
    }
    if (slow.length) throw new Error(`a read took over ${SLOW_MS} ms: ${slow.join(', ')}`);
    return out;
  },
};
export default read;
