// Runs the train routines on a LAB COPY of a play session's save: a 60 tile rail on a laid-out piece of Nauvis, two stops, a train,
// its schedule, then a shuttle with a steel chest of electric furnaces (a stack of 50: quick to move) loading and another taking the cargo, watched by RCON.
//   ./swarm server create SERVER --from-play first && ./swarm server start SERVER
//   ./swarm client start CLIENT --server SERVER
//   node rig/lab/train-gestures.ts SERVER CLIENT
// OPERATOR FIXTURE (RCON, on the lab server only): clears and paves an area, lays the rail, teleports, fills the bag, and puts the
// chests and inserters at the stops. The stops, the train, its fuel and its schedule are the client's own mouse and keys.
import { sockPath } from '../src/client.ts';
import { Player } from '../src/player.ts';
import { sleep } from '../src/proc.ts';
import { Rcon } from '../src/rcon.ts';
import { placeTrain, placeTrainStop } from '../src/routines/train-place.ts';
import { setTrainSchedule, trainStatus } from '../src/routines/train-schedule.ts';
import { loadServer } from '../src/server.ts';

const [server, client] = process.argv.slice(2);
if (!server || !client || server === 'first') throw new Error('usage: node rig/lab/train-gestures.ts SERVER CLIENT (a lab server, never first)');
setTimeout(() => { console.error('gave up after 10 minutes'); process.exit(1); }, 590_000).unref();

const info = loadServer(server);
const rcon = await Rcon.connect('127.0.0.1', info.rconPort, info.rconPassword);
const lua = async (code: string) => (await rcon.lua(code.replace(/\n/g, ' '))).trim();
const p = await Player.connect(sockPath(client), client);
const P = `game.get_player('${client}')`, S = 'game.surfaces.nauvis';

try {
  await p.closeGui();
  await p.closeMap();
  console.log(await lua(`local s=${S} s.request_to_generate_chunks({1030,1001},4) s.force_generate_chunk_requests()
for _,e in ipairs(s.find_entities_filtered{area={{970,970},{1100,1040}}}) do if e.type~='character' then e.destroy() end end
local t={} for x=970,1100 do for y=970,1040 do t[#t+1]={name='grass-1',position={x,y}} end end s.set_tiles(t)
for x=1001,1061,2 do s.create_entity{name='straight-rail',position={x,1001},direction=defines.direction.east,force='player'} end
${P}.teleport({1045,1008},'nauvis') ${P}.character.destructible=false ${P}.force.chart(s,{{960,960},{1120,1050}})
${P}.clear_cursor() local i=${P}.get_main_inventory() i.clear() for n,c in pairs({['train-stop']=2,locomotive=2,['cargo-wagon']=1,['solid-fuel']=100}) do i.insert{name=n,count=c} end rcon.print('fixture laid')`));
  await sleep(3000);
  const ready = await p.ready();
  if (!ready.ok) throw new Error(ready.reason);
  const load = await placeTrainStop(p, { rail: { x: 1053, y: 1001 }, heading: 'east' });
  console.log('load stop', JSON.stringify(load));
  const unload = await placeTrainStop(p, { rail: { x: 1009, y: 1001 }, heading: 'west' });
  console.log('unload stop', JSON.stringify(unload));
  if (!load.ok || !unload.ok) throw new Error('no stops');
  const train = await placeTrain(p, { at: { x: 1035, y: 1001 }, heading: 'east', fuel: 'solid-fuel' });
  console.log('train', JSON.stringify(train));
  if (!train.ok) throw new Error('no train');
  const set = await setTrainSchedule(p, { locomotive: train.locomotive, load: load.stop.name, unload: unload.stop.name });
  console.log('schedule', JSON.stringify(set), 'view', (await p.self()).render_mode);

  const wagon = () => lua(`local e=${S}.find_entities_filtered{name='cargo-wagon'}[1] local t=e.train rcon.print(string.format('%.1f %s %s %d', e.position.x, t.station and t.station.backer_name or '-', tostring(t.speed~=0), e.get_inventory(defines.inventory.cargo_wagon).get_item_count()))`);
  /** Waits until the train stands at the stop, then says where its wagon is. */
  const arrive = async (name: string): Promise<number> => {
    for (const end = Date.now() + 90_000; Date.now() < end; await sleep(500)) {
      const [x, at, moving] = (await wagon()).replace(name, 'HERE').split(' ');
      if (at === 'HERE' && moving === 'false') { console.log(`at ${name}: wagon at x ${x}, stop at rail x ${name === load.stop.name ? load.rail.x : unload.rail.x}`); return Number(x); }
    }
    throw new Error(`the train did not arrive at ${name}: ${await wagon()}`);
  };
  const leaves = async (name: string) => {
    for (const end = Date.now() + 180_000; Date.now() < end; await sleep(500)) if (!(await wagon()).includes(name)) { console.log(`left ${name}: ${await wagon()}`); return; }
    throw new Error(`the train did not leave ${name}: ${await wagon()}`);
  };
  /** A chest and an inserter south of the wagon where it stands, powered by an interface. */
  const dock = (x: number, out: boolean) => lua(`local s=${S} local x=math.floor(${x})+0.5
s.create_entity{name='substation',position={x+4,1008},force='player'} s.create_entity{name='electric-energy-interface',position={x+7,1008},force='player'}
local c=s.create_entity{name='steel-chest',position={x,1003.5},force='player'} ${out ? '' : "c.insert{name='electric-furnace',count=200}"}
s.create_entity{name='bulk-inserter',position={x,1002.5},direction=${out ? 'defines.direction.north' : 'defines.direction.south'},force='player'} rcon.print('dock')`);
  const full = () => lua(`local i=${S}.find_entities_filtered{name='cargo-wagon'}[1].get_inventory(defines.inventory.cargo_wagon) for n=1,#i do i[n].clear() end for n=1,#i-1 do i[n].set_stack{name='electric-furnace',count=50} end rcon.print('filled but one slot')`);

  const at = await arrive(load.stop.name);
  await sleep(3000);
  console.log('still waiting while not full:', await wagon());
  await full();
  await dock(at, false);
  await leaves(load.stop.name);
  const there = await arrive(unload.stop.name);
  await dock(there, true);
  await leaves(unload.stop.name);
  await arrive(load.stop.name);
  // The train waits there, empty: its window is read, and a schedule that is another one is cleared and set anew (stops swapped).
  const here = async () => JSON.parse(await lua(`local e=${S}.find_entities_filtered{name='locomotive'}[1] rcon.print(helpers.table_to_json(e.position))`));
  const loco = await here();
  await lua(`${P}.teleport({${loco.x},1008},'nauvis')`);
  await sleep(2000);
  console.log('status', JSON.stringify(await trainStatus(p, loco)));
  console.log('swapped', JSON.stringify(await setTrainSchedule(p, { locomotive: loco, load: unload.stop.name, unload: load.stop.name })));
} finally {
  await p.clearCursor().catch(() => {});
  p.close();
  rcon.close();
}
process.exit(0);
