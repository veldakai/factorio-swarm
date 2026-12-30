// Runs rail_bridge on a LAB COPY of the play save and checks it against the server: ramps x -100 and -166 on row y 61 (Fulgora).
//   node rig/lab/rail-bridge.ts SERVER CLIENT      after ./swarm server create SERVER --from-play first, server start, client start
// OPERATOR FIXTURE (RCON, lab only): clears the strip, teleports to the east shore, fills the bag. It refuses the name "first".
import { sockPath } from '../src/client.ts';
import { Player } from '../src/player.ts';
import { sleep } from '../src/proc.ts';
import { lineBox, lineOf } from '../src/rail-line.ts';
import { readRails } from '../src/rails.ts';
import { Rcon } from '../src/rcon.ts';
import { railBridge } from '../src/routines/rail-bridge.ts';
import { loadServer } from '../src/server.ts';

const [server, client] = process.argv.slice(2);
if (!server || !client || server === 'first') throw new Error('usage: node rig/lab/rail-bridge.ts SERVER CLIENT (a lab server, never first)');
setTimeout(() => { console.error('gave up after 8 minutes'); process.exit(1); }, 480_000).unref();

const info = loadServer(server);
const rcon = await Rcon.connect('127.0.0.1', info.rconPort, info.rconPassword);
const lua = async (code: string) => (await rcon.lua(code.replace(/\n/g, ' '))).trim();
const p = await Player.connect(sockPath(client), client);
const P = `game.get_player('${client}')`, S = 'game.surfaces.fulgora';
const got = lineOf({ x: -100, y: 61 }, { x: -166, y: 61 });
if (!got.ok) throw new Error(got.reason);
try {
  await lua(`for _,e in ipairs(${S}.find_entities_filtered{area={{-190,40},{-60,80}}}) do if e.type~='character' and e.type~='resource' then e.destroy() end end`);
  await lua(`${P}.teleport({-93,67},'fulgora') ${P}.character.destructible=false ${P}.clear_cursor() local i=${P}.get_main_inventory() i.clear() for n,c in pairs({rail=60,['rail-ramp']=2,['rail-support']=10}) do i.insert{name=n,count=c} end`);
  await lua(`${P}.force.chart(${S}, {{-224,0},{-32,128}})`);
  await sleep(3000);
  const up = await p.ready();
  if (!up.ok) throw new Error(up.reason);
  console.log('dry run', JSON.stringify(await railBridge(p, got.line, { dryRun: true })));
  console.log('refused west ramp on oil', JSON.stringify(await railBridge(p, { ...got.line, west: -164 }, { dryRun: true })));
  const t0 = Date.now();
  console.log('build', JSON.stringify(await railBridge(p, got.line)), `${Math.round((Date.now() - t0) / 1000)} s`);
  console.log('again', JSON.stringify(await railBridge(p, got.line)));
  const sensed = await readRails(p.bridge, client, lineBox(got.line));
  console.log('sense', sensed.rails.length, sensed.rails.map((r) => `${r.layer}@${r.x},${r.y}d${r.direction}`).join(' '));
  console.log(await lua(`local r=${S}.find_entities_filtered{name='rail-ramp'} if #r<2 then rcon.print('ramps '..#r) return end local seen={[r[1].unit_number]=true} local q={r[1]} local n,other=0,false
while #q>0 and n<200 do local e=table.remove(q) n=n+1 if e.name=='rail-ramp' and e~=r[1] then other=true end
for _,d in pairs(defines.rail_direction) do for _,c in ipairs({defines.rail_connection_direction.left,defines.rail_connection_direction.straight,defines.rail_connection_direction.right}) do local k=e.get_connected_rail{rail_direction=d,rail_connection_direction=c} if k and not seen[k.unit_number] then seen[k.unit_number]=true q[#q+1]=k end end end end
rcon.print('server: pieces connected from one ramp '..n..', the other ramp among them '..tostring(other))`));
} finally {
  await p.clearCursor().catch(() => {});
  p.close();
  rcon.close();
}
process.exit(0);
