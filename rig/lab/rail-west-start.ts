// Runs the rail_bridge tool (dry run, then build) as a game agent calls it, on a LAB COPY of the play save, on a row where cliffs
// stand under the line, and logs each click with the elevated end the server has at that moment: shows the pair from the west ramp.
//   node rig/lab/rail-west-start.ts SERVER CLIENT Y WEST_RAMP_X EAST_RAMP_X
// OPERATOR FIXTURE (RCON, lab only): removes rail of an earlier run, charts, teleports, fills the bag. Cliffs are never touched.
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

const [server, client, ...at] = process.argv.slice(2);
const LIVE = ['a1', 'a2', 'juno', 'kit', 'mira', 'otto'];
const [y, west, east] = at.map(Number);
if (!server || !client || at.length !== 3 || server === 'first' || LIVE.includes(client)) throw new Error('usage: node rig/lab/rail-west-start.ts SERVER CLIENT Y WEST EAST (lab names only)');
setTimeout(() => { console.error('gave up after 5 minutes'); process.exit(1); }, 300_000).unref();

const info = loadServer(server);
const rcon = await Rcon.connect('127.0.0.1', info.rconPort, info.rconPassword);
const lua = async (code: string) => (await rcon.lua(code.replace(/\n/g, ' '))).trim();
const p = await Player.connect(sockPath(client), client);
const P = `game.get_player('${client}')`, S = 'game.surfaces.fulgora';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rail-'));
const tip = () => lua(`local m=1/0 for _,e in ipairs(${S}.find_entities_filtered{name='elevated-straight-rail',area={{-200,${y}-1},{-50,${y}+1}}}) do m=math.min(m,e.position.x) end rcon.print(m==1/0 and 'none' or tostring(m-1))`);
let aimed = { x: 0, y: 0 };
const toScreen = p.toScreen.bind(p), click = p.click.bind(p);
p.toScreen = ((w: { x: number; y: number }, v: never) => { aimed = w; return toScreen(w, v); }) as typeof p.toScreen;
p.click = (async (...a: Parameters<typeof click>) => {
  console.log('click at', aimed.x, aimed.y, '| elevated end before it', await tip());
  return click(...a);
}) as typeof p.click;
const hands = guardHands(Object.assign(p, { looks: new Looks(p) }), { board: new Board(dir), agent: client, own: new Ownership(dir, client), mode: 'norm' });
const tool = defaultTools().get('rail_bridge')!;
const input = { x: east!, y: y!, to_x: west!, to_y: y! };
const call = async (dry_run: boolean) => (await callTool(tool, hands, { ...input, dry_run }, { limitMs: tool.deadlineSeconds!({ ...input, dry_run }) * 1000 })).result;
const bag = () => lua(`local o={} for _,n in ipairs({'rail','rail-ramp','rail-support'}) do o[#o+1]=n..' '..${P}.get_item_count(n) end rcon.print(table.concat(o,', '))`);
try {
  await lua(`for _,e in ipairs(${S}.find_entities_filtered{name={'elevated-straight-rail','rail-ramp','rail-support'},area={{-220,30},{-40,100}}}) do e.destroy() end`);
  await lua(`${P}.teleport(${S}.find_non_colliding_position('character',{${east}+4,${y}+5},20,0.5),'fulgora') ${P}.character.destructible=false ${P}.clear_cursor() local i=${P}.get_main_inventory() i.clear() for n,c in pairs({rail=80,['rail-ramp']=2,['rail-support']=10}) do i.insert{name=n,count=c} end ${P}.force.chart(${S}, {{-256,0},{0,128}})`);
  await sleep(4000);
  const up = await p.ready();
  if (!up.ok) throw new Error(up.reason);
  console.log('bag before', await bag());
  console.log('dry run', JSON.stringify(await call(true)));
  const t0 = Date.now();
  console.log('build', JSON.stringify(await call(false)), `${Math.round((Date.now() - t0) / 1000)} s`);
  console.log('bag after', await bag(), '| elevated end', await tip());
  console.log(await lua(`local o={} for _,e in ipairs(${S}.find_entities_filtered{name='rail-support',area={{-200,${y}-3},{-50,${y}+3}}}) do o[#o+1]=e.position.x end rcon.print('supports at x '..table.concat(o,' '))`));
} finally {
  await p.clearCursor().catch(() => {});
  p.close();
  rcon.close();
  fs.rmSync(dir, { recursive: true, force: true });
}
process.exit(0);
