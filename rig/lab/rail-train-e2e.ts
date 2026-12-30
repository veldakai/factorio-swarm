// Runs rail_bridge, place and train as a game agent calls them (defaultTools, board-guarded hands, callTool) on a LAB COPY of the play
// save, on Fulgora row y 49: an elevated line over the sea (ramps x -92 and -186), ground rail at both ends, a stop at each, a train,
// its schedule, then one round: 40 tanks loaded at the east stop, unloaded at the west stop, and the empty train back.
//   ./swarm server create SERVER --from-play first && ./swarm server start SERVER && ./swarm client start CLIENT --server SERVER
//   node rig/lab/rail-train-e2e.ts SERVER CLIENT
// OPERATOR FIXTURE (RCON, lab only): teleports, fills the bag, turns the belt at x -201.5 into an underground pair where the line
// crosses it, and puts a chest, an inserter and power beside each stop. Nothing else on the ground is removed: the cliffs stay.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Board } from '../../agent/src/board.ts';
import { guardHands } from '../../agent/src/hands-guard.ts';
import { callTool } from '../../agent/src/loop.ts';
import { Ownership } from '../../agent/src/ownership.ts';
import { defaultTools } from '../../agent/src/tools.ts';
import { sockPath } from '../src/client.ts';
import { Looks } from '../src/looks.ts';
import { Player } from '../src/player.ts';
import { sleep } from '../src/proc.ts';
import { Rcon } from '../src/rcon.ts';
import { loadServer } from '../src/server.ts';

const [server, client] = process.argv.slice(2);
const LIVE = ['a1', 'a2', 'juno', 'kit', 'mira', 'otto'];
if (!server || !client || server === 'first' || LIVE.includes(client)) throw new Error(`usage: node rig/lab/rail-train-e2e.ts SERVER CLIENT (a lab server, never first; a lab client, never ${LIVE.join(', ')})`);
setTimeout(() => { console.error('gave up after 9 minutes'); process.exit(1); }, 540_000).unref();

const Y = 49, EAST_RAMP = -92, WEST_RAMP = -186, EAST_STOP = -55, WEST_STOP = -209, FRONT = -58, CARGO = 40;
const info = loadServer(server);
const rcon = await Rcon.connect('127.0.0.1', info.rconPort, info.rconPassword);
const lua = async (code: string) => (await rcon.lua(code.replace(/\n/g, ' '))).trim();
const p = await Player.connect(sockPath(client), client);
const P = `game.get_player('${client}')`, S = 'game.surfaces.fulgora';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rail-'));
const hands = guardHands(Object.assign(p, { looks: new Looks(p) }), { board: new Board(dir), agent: client, own: new Ownership(dir, client), mode: 'norm' });
const tools = defaultTools();
const t0 = Date.now(), stamp = () => `${Math.round((Date.now() - t0) / 1000)} s`;
/** One tool call as the agent's loop makes it; a refusal ends the run with the tool's words. */
async function call(name: string, input: Record<string, unknown>, say = true): Promise<Record<string, any>> {
  const tool = tools.get(name)!;
  const r = (await callTool(tool, hands, input, { limitMs: (tool.deadlineSeconds?.(input) ?? 120) * 1000 })).result as Record<string, any>;
  if (say || !r.ok) console.log(stamp(), name, JSON.stringify(input), '->', JSON.stringify(r));
  if (!r.ok) throw new Error(`${name}: ${r.reason}`);
  return r;
}
const train = (action: string, x: number, y: number, o: { heading?: string; fuel?: string; load?: string; unload?: string } = {}) =>
  call('train', { action, x, y, heading: '', fuel: '', load: '', unload: '', reason: '', ...o });

try {
  console.log(await lua(`${P}.teleport({-70,56},'fulgora') ${P}.character.destructible=false ${P}.force.chart(${S}, {{-288,0},{0,128}}) ${P}.clear_cursor()
local i=${P}.get_main_inventory() i.clear() for n,c in pairs({rail=80,['rail-ramp']=2,['rail-support']=10,['train-stop']=2,locomotive=2,['cargo-wagon']=1,['solid-fuel']=100}) do i.insert{name=n,count=c} end
local s=${S} local d,was=nil,{} for _,e in ipairs(s.find_entities_filtered{area={{-202,47},{-201,51}},type='transport-belt'}) do d=e.direction was[#was+1]=e.name..'@'..e.position.y e.destroy() end
if d then local up=d==defines.direction.north
s.create_entity{name='underground-belt',position={-201.5,up and 50.5 or 47.5},direction=d,type='input',force='player'}
s.create_entity{name='underground-belt',position={-201.5,up and 47.5 or 50.5},direction=d,type='output',force='player'} end
rcon.print('fixture: at x -201.5 removed '..table.concat(was,' ')..' for an underground pair, direction '..tostring(d))`));
  await sleep(4000);
  const up = await p.ready();
  if (!up.ok) throw new Error(up.reason);

  const line = { x: EAST_RAMP, y: Y, to_x: WEST_RAMP, to_y: Y };
  await call('rail_bridge', { ...line, dry_run: true });
  await call('rail_bridge', { ...line, dry_run: false });
  let laid = 0;
  for (let x = EAST_RAMP + 9; x <= EAST_STOP; x += 2, laid++) await call('place', { item: 'rail', x, y: Y, direction: 'east' }, false);
  for (let x = WEST_RAMP - 9; x >= WEST_STOP; x -= 2, laid++) await call('place', { item: 'rail', x, y: Y, direction: 'east' }, false);
  console.log(stamp(), `ground rail: ${laid} place calls (x ${EAST_RAMP + 9}..${EAST_STOP} and ${WEST_RAMP - 9}..${WEST_STOP})`);
  const load = await train('stop', EAST_STOP, Y, { heading: 'east' });
  const unload = await train('stop', WEST_STOP, Y, { heading: 'west' });
  await train('train', FRONT, Y, { heading: 'east', fuel: 'solid-fuel' });

  /** A chest and a bulk inserter south of where the wagon halts, with power; the east chest holds the cargo. */
  const dock = (x: number, out: boolean) => lua(`local s=${S}
s.create_entity{name='substation',position={${x}+4,55},force='player'} s.create_entity{name='electric-energy-interface',position={${x}+7,55},force='player'}
local c=s.create_entity{name='steel-chest',position={${x}+0.5,51.5},force='player'} ${out ? '' : `c.insert{name='tank',count=${CARGO}}`}
local i=s.create_entity{name='bulk-inserter',position={${x}+0.5,50.5},direction=${out ? 'defines.direction.north' : 'defines.direction.south'},force='player'} rcon.print(c and i and 'dock at '..(${x}+0.5) or 'dock failed')`);
  console.log(await dock(EAST_STOP - 10, false), '/', await dock(WEST_STOP + 10, true));

  const see = async () => JSON.parse(await lua(`local s=${S} local e=s.find_entities_filtered{name='cargo-wagon'}[1] local t=e.train
local function chest(x) local c=s.find_entities_filtered{name='steel-chest',position={x,51.5}}[1] return c and c.get_item_count('tank') or -1 end
rcon.print(helpers.table_to_json{x=e.position.x, at=t.station and t.station.backer_name or '', moving=t.speed~=0, wagon=e.get_item_count('tank'), east=chest(${EAST_STOP - 9.5}), west=chest(${WEST_STOP + 10.5}), rail=t.front_end.rail.name, back=t.back_end.rail.name, manual=t.manual_mode})`));
  console.log('before the schedule', JSON.stringify(await see()));
  await train('schedule', FRONT, Y, { load: load.stop.name, unload: unload.stop.name });

  const over = new Set<string>();
  /** Watches the server until the wagon is as wanted; notes the rails the train's ends stand on meanwhile. */
  const until = async (what: string, ok: (s: any) => boolean) => {
    for (const end = Date.now() + 150_000; Date.now() < end; await sleep(250)) {
      const s = await see();
      for (const [at, rail] of [['front', s.rail], ['back', s.back]]) if (/elevated|ramp/.test(rail) && !over.has(at + rail)) { over.add(at + rail); console.log(stamp(), `${at} of the train on ${rail}, wagon x ${s.x.toFixed(1)}, ${s.wagon} tanks aboard`); }
      if (ok(s)) { console.log(stamp(), what, JSON.stringify(s)); return; }
    }
    throw new Error(`never ${what}: ${JSON.stringify(await see())}`);
  };
  const stands = (name: string, s: any) => s.at === name && !s.moving;
  // The train leaves the moment its wait condition holds, so each step is one that stays true long enough to be seen.
  await until('loaded at the east stop and left it, going west', (s) => s.wagon === CARGO && s.moving && s.x < EAST_STOP - 12);
  await until('crossed and stands at the west stop', (s) => stands(unload.stop.name, s));
  await until('unloaded into the west chest', (s) => s.west === CARGO);
  over.clear();
  await until('crossed back and stands at the east stop, empty', (s) => stands(load.stop.name, s) && s.wagon === 0);
  await train('status', FRONT, Y);
  const bag = await lua(`local o={} for _,n in ipairs({'rail','rail-ramp','rail-support','train-stop','locomotive','cargo-wagon','solid-fuel'}) do o[#o+1]=n..' '..${P}.get_item_count(n) end rcon.print(table.concat(o,', '))`);
  console.log('left in the bag:', bag, '(started: rail 80, rail-ramp 2, rail-support 10, train-stop 2, locomotive 2, cargo-wagon 1, solid-fuel 100)');
  console.log('PASS', stamp());
} finally {
  await p.clearCursor().catch(() => {});
  p.close();
  rcon.close();
  fs.rmSync(dir, { recursive: true, force: true });
}
process.exit(0);
