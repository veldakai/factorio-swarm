// robot_remove on a COPY of a real save, never the live game: a lab server from the copy and one client on it, then
//   FSWARM_LIVE=1 FSWARM_SOCK=... FSWARM_PLAYER=... FSWARM_RCON=... FSWARM_RCON_PASS=... node rig/lab/robot-remove.ts
// It takes two assembling machines inside a working robot network near the body, says what a dry run would do, turns the first and takes
// the second down, and prints the server's truth about both. To see: whether R turned the first on the map ("turned on the map") or it
// was built again (rebuilt), and that nothing else got a cross.
import { connect } from '../test/live/fixture.ts';
import { Looks } from '../src/looks.ts';
import { robotRemove } from '../src/routines/robot-remove.ts';

const { p, truth } = await connect();
const hands = Object.assign(p, { looks: new Looks(p) });
const found = await truth(`local out = {} for _, e in ipairs(P.surface.find_entities_filtered{type = 'assembling-machine', force = P.force, position = P.position, radius = 200}) do
  local n = P.surface.find_logistic_networks_by_construction_area(e.position, P.force)[1]
  if n and n.all_construction_robots > 0 and #out < 2 then out[#out+1] = {name = e.name, x = e.position.x, y = e.position.y, dir = e.direction} end
end return out`) as { name: string; x: number; y: number; dir: number }[];
if (!Array.isArray(found) || found.length < 2) { console.log('fewer than two machines in a robot network near the body'); process.exit(1); }
const [a, b] = found as [typeof found[number], typeof found[number]];
const entities = [{ name: a.name, x: a.x, y: a.y, direction: a.dir === 4 ? 'south' as const : 'east' as const }, { name: b.name, x: b.x, y: b.y }];
for (const dryRun of [true, false, false]) console.log(JSON.stringify(await robotRemove(hands, { entities, reason: 'lab run', dryRun })));
console.log(JSON.stringify(await truth(`local out = {marked = P.surface.count_entities_filtered{to_be_deconstructed = true, force = P.force}}
for _, c in ipairs{{${a.x}, ${a.y}}, {${b.x}, ${b.y}}} do for _, e in ipairs(P.surface.find_entities_filtered{position = c, force = P.force}) do out[#out+1] = {e.name, e.direction, e.to_be_deconstructed()} end end return out`)));
process.exit(0);
