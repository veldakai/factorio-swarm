// The shore look on a COPY of a real save: pump places at shallow water (gleba) and at a lake as before (nauvis). Read-only.
//   ./swarm lab real-save --run rig/lab/shore-shallow.ts --only [--server first | --save FILE]
// Looks for agent kit on gleba near 8,-63 and for an agent on nauvis near its offshore pump, over a square of 300 tiles each.
import { shoreSpots } from '../src/build.ts';
import { query } from '../src/senses.ts';
import { readShoreAvoiding } from '../src/shore.ts';
import type { Sample, SenseRead } from '../src/sense-smoke.ts';

const HALF = 150, GLEBA_WITHIN = 80;

/** Which surface kit is on, and an agent on nauvis with the offshore pump there nearest to the spawn (a known lake). */
const WHO = `local kit, out = game.get_player('kit'), {}
out.kit = kit and kit.surface.name
for _, p in pairs(game.players) do
  if p.surface.name == 'nauvis' and not p.name:find('^rsv%-') and not out.agent then out.agent = p.name end
end
local s = game.surfaces['nauvis']
local best
for _, e in ipairs(s.find_entities_filtered{name = 'offshore-pump'}) do
  local d = e.position.x^2 + e.position.y^2
  if not best or d < best then best, out.lake = d, e.position end
end
return helpers.table_to_json(out)`;

async function look(s: Sample, name: string, near: { x: number; y: number }) {
  const area = { left_top: { x: near.x - HALF, y: near.y - HALF }, right_bottom: { x: near.x + HALF, y: near.y + HALF } };
  const t0 = Date.now();
  const v = await readShoreAvoiding({ bridge: s.b, name }, area, near, []);
  console.log(`${name} near ${near.x},${near.y}: ${v.spots.length} spots, ${v.water} water tiles, ${Date.now() - t0} ms`);
  for (const p of v.spots) console.log(`  ${p.position.x},${p.position.y} facing ${p.direction}, stand ${p.stand.x},${p.stand.y}, ${p.distance} tiles`);
  const t1 = Date.now();
  const near55 = { left_top: { x: near.x - 55, y: near.y - 55 }, right_bottom: { x: near.x + 55, y: near.y + 55 } };
  const plain = await shoreSpots(s.b, name, near55, near, 24); // the read setup_power uses
  console.log(`  shoreSpots within 55 tiles: ${plain.spots.length} spots, ${plain.water} water tiles, ${Date.now() - t1} ms`);
  if (!plain.spots.length) throw new Error(`shoreSpots finds nothing near ${near.x},${near.y}`);
  return v.spots;
}

const read: SenseRead = {
  name: 'shore at shallow water', file: 'shore.ts',
  async run(s) {
    const who: { kit?: string; agent?: string; lake?: { x: number; y: number } } = await query(s.b, WHO, {});
    if (who.kit !== 'gleba') throw new Error(`kit is ${who.kit ? `on ${who.kit}` : 'not in this save'}, not on gleba`);
    if (!who.agent || !who.lake) throw new Error('no agent or no offshore pump on nauvis');
    const wet = await look(s, 'kit', { x: 8, y: -63 });
    const lake = await look(s, who.agent, who.lake);
    if (!wet.some((p) => p.distance <= GLEBA_WITHIN)) throw new Error(`no spot within ${GLEBA_WITHIN} tiles on gleba`);
    if (!lake.length) throw new Error('no spot at the lake on nauvis');
    return { gleba: wet.length, nauvis: lake.length };
  },
};
export default read;
