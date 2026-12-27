// The look at the power plants on a COPY of a real save: is the Lua right there, how long does it take, does it desync, and what would be said?
//   ./swarm lab real-save --run rig/lab/power-plant.ts --only [--server first | --save FILE] [--spots 8]
// Prints the facts, the lines the team would hear, and every status of the machines of the plants, against which the names in POWER_PLANT are checked.
import { powerText, standing, standText, wasteText } from '../../agent/src/power-forecast.ts';
import { powerLines, powerPlant, query } from '../src/senses.ts';
import type { SenseRead } from '../src/sense-smoke.ts';

const NEAR = 60;
const STATUSES = `local P, names, out = game.get_player(A.player), {}, {}
for k, v in pairs(defines.entity_status) do names[v] = k end
for _, e in ipairs(P.surface.find_entities_filtered{force = P.force, type = {'generator', 'boiler', 'reactor'}}) do
  local k = e.name .. ' ' .. (names[e.status] or 'no status')
  out[k] = (out[k] or 0) + 1
end
return helpers.table_to_json(out)`;

const reads: SenseRead[] = [
  { file: 'power-plant.ts', name: 'statuses of the power plants', run: async (s) => { const r = await query(s.b, STATUSES, { player: s.player }); console.log(r); return r; } },
  { file: 'power-plant.ts', name: 'powerPlant', run: async (s) => {
    const { poles } = await powerLines(s.b, s.player, { left_top: { x: s.pos.x - NEAR, y: s.pos.y - NEAR }, right_bottom: { x: s.pos.x + NEAR, y: s.pos.y + NEAR } });
    if (!poles[0]) { console.log(`no pole within ${NEAR} tiles of ${s.pos.x}, ${s.pos.y}`); return 'no pole near'; }
    const f = await powerPlant(s.b, s.player, poles[0].position);
    if (!f) throw new Error('the pole was not found again');
    const { parts, ...rest } = f, stands = standing(f);
    console.log(rest, Object.fromEntries(Object.entries(parts).map(([k, { off, ...p }]) => [k, { ...p, off: off.length }])));
    console.log([powerText(f), wasteText(f), Object.keys(stands).length ? standText(f, Object.keys(stands)) : undefined].filter(Boolean).join('\n') || 'nothing to say');
    return f;
  } },
];
export default reads;
