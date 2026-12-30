// Measures four rail gestures of a bridge-driven client on Fulgora, on a LAB COPY of a play session's save. Prints what it reads.
//   ./swarm server create SERVER --from-play first && ./swarm server start SERVER
//   ./swarm client start CLIENT --server SERVER
//   node rig/lab/rail-gestures.ts SERVER CLIENT
// The coordinates are those of that copy (the oil sea between x -169 and -98 at y 61), so the script is for this one lab only.
// OPERATOR FIXTURE (RCON, on the lab server only): destroys what stands on the ground of the strip, teleports, fills the bag.
// Every build and click is the client's own mouse and keys. Never run it on a live server: it refuses the name "first".
import { sockPath } from '../src/client.ts';
import { descendants, readTree, schedulePane } from '../src/layout.ts';
import { Player } from '../src/player.ts';
import { sleep } from '../src/proc.ts';
import { Rcon } from '../src/rcon.ts';
import { loadServer } from '../src/server.ts';
import type { Pos } from '../src/senses.ts';

const [server, client] = process.argv.slice(2);
if (!server || !client || server === 'first') throw new Error('usage: node rig/lab/rail-gestures.ts SERVER CLIENT (a lab server, never first)');
setTimeout(() => { console.error('gave up after 5 minutes'); process.exit(1); }, 300_000).unref();

const info = loadServer(server);
const rcon = await Rcon.connect('127.0.0.1', info.rconPort, info.rconPassword);
const lua = async (code: string) => (await rcon.lua(code.replace(/\n/g, ' '))).trim();
const p = await Player.connect(sockPath(client), client);
const P = `game.get_player('${client}')`, S = 'game.surfaces.fulgora';
const RAILS = "{'straight-rail','half-diagonal-rail','curved-rail-a','curved-rail-b','rail-ramp','elevated-straight-rail','elevated-half-diagonal-rail','elevated-curved-rail-a','elevated-curved-rail-b','rail-support','entity-ghost','locomotive'}";
const AREA = '{{-200,30},{-50,90}}';

const bag = () => lua(`local c={} for _,n in ipairs({'rail','rail-ramp','rail-support'}) do c[#c+1]=n..' '..${P}.get_item_count(n) end rcon.print(table.concat(c,', '))`);
const rails = () => lua(`local l={} for _,e in ipairs(${S}.find_entities_filtered{area=${AREA},type=${RAILS}}) do local b=e.bounding_box l[#l+1]=e.name..' @'..e.position.x..','..e.position.y..' d'..e.direction..(e.type=='rail-ramp' and string.format(' box %.1f,%.1f..%.1f,%.1f',b.left_top.x,b.left_top.y,b.right_bottom.x,b.right_bottom.y) or '') end rcon.print(table.concat(l,' ; '))`);
const wipe = () => lua(`for _,e in ipairs(${S}.find_entities_filtered{area=${AREA},type='locomotive'}) do e.destroy() end for _,e in ipairs(${S}.find_entities_filtered{area=${AREA},type=${RAILS}}) do e.destroy() end`);
/** The westmost elevated rail piece (its centre); 0 when there is none. */
const end = async () => Number(await lua(`local m=0 for _,e in ipairs(${S}.find_entities_filtered{area=${AREA},type='elevated-straight-rail'}) do if e.position.x<m then m=e.position.x end end rcon.print(m)`));

async function stand(x: number, y: number) {
  await lua(`${P}.teleport({${x},${y}},'fulgora') ${P}.character.destructible=false`);
  for (const stop = Date.now() + 15_000; ; await sleep(200)) {
    const me = await p.self();
    if (Math.hypot(me.position.x - x, me.position.y - y) < 1) break;
    if (Date.now() > stop) throw new Error(`the client does not see itself at ${x},${y}`);
  }
  await sleep(1000);
  const up = await p.ready();
  if (!up.ok) throw new Error(up.reason);
}
const refill = () => lua(`${P}.clear_cursor() local i=${P}.get_main_inventory() i.clear() for n,c in pairs({rail=200,['rail-ramp']=10,['rail-support']=40,locomotive=1}) do i.insert{name=n,count=c} end`);
/** Puts the mouse on a world point (with no walk and no check), and returns the window point. */
async function move(w: Pos) {
  const at = p.toScreen(w, await p.view());
  await p.moveMouse(at);
  await sleep(400);
  return at;
}
async function hold(item: string) {
  await p.clearCursor();
  const got = await p.pickItem(item);
  if (!got.ok) throw new Error(`${item}: ${got.reason}`);
  await p.closeGui();
}
/** Takes the item, presses R so many times, clicks once, says what stands, takes it away again. */
async function trial(item: string, presses: number, x: number, y: number) {
  await hold(item);
  for (let i = 0; i < presses; i++) await p.tap('rotate');
  await p.click(await move({ x, y }));
  await sleep(600);
  console.log(`  ${item}, ${presses} x R, cursor ${x},${y} -> ${(await rails()) || 'nothing'}`);
  await wipe();
}
/** Elevated rail: a click on the elevated end (drawn 3 tiles above its ground position), then one click ahead. */
async function extend(fromX: number, toX: number) {
  await hold('rail');
  await p.click(await move({ x: fromX, y: 58 }));
  await sleep(600);
  const before = await end(), me = (await p.self()).position;
  await p.click(await move({ x: toX, y: 58 }));
  await sleep(1500);
  const after = await end();
  console.log(`  from ${fromX} click ${toX} (${Math.abs(toX - me.x)} tiles from the character at ${me.x}): westmost piece ${before} -> ${after}; ${await bag()}`);
}

try {
  await refill();
  await wipe(); // a locomotive left by an earlier run holds its rail
  await lua(`for _,e in ipairs(${S}.find_entities_filtered{area={{-190,40},{-60,80}}}) do if e.type~='character' and e.type~='resource' then e.destroy() end end`);

  console.log('Q1 rail on land');
  await stand(-80, 68);
  for (let n = 0; n <= 4; n++) await trial('rail', n, -80.5, 60.5);
  for (const [x, y] of [[-81.5, 58.5], [-80.5, 59.5], [-79.5, 60.5]]) await trial('rail', 0, x!, y!);

  console.log('Q2 rail-ramp on land');
  await refill();
  await stand(-74, 66);
  for (let n = 0; n <= 3; n++) await trial('rail-ramp', n, -80.5, 60.5);
  console.log('Q2 east shore (land from x -97), high end west over shallow oil');
  await stand(-93, 67);
  for (const x of [-100, -102]) await trial('rail-ramp', 3, x, 61);
  console.log('Q2 east shore, ground end over oil');
  await trial('rail-ramp', 1, -100, 61);
  console.log('Q2 ground rail on shallow oil');
  await trial('rail', 2, -101, 61);
  console.log('Q2 west shore (oil from x -169), high end east');
  await stand(-174, 66);
  for (const x of [-166, -164]) await trial('rail-ramp', 1, x, 61);

  console.log('Q3 elevated rail; the rail-layer key G is never pressed');
  await refill();
  await stand(-95, 66);
  const east = await p.place('rail-ramp', { x: -96, y: 61 }, { direction: 'west', walk: false });
  console.log(`  place() ramp west: ${east.ok ? 'ok' : east.reason}`);
  await extend(-103.5, -114);
  await p.wheel(-4);
  await sleep(1000);
  await extend(-113.5, -133.5);
  await stand(-112, 66);
  await extend(-113.5, -133.5);
  console.log(`  ${await rails()}`);
  for (const d of [36, 33, 30]) await extend((await end()) - 0.5, -112 - d);
  await p.wheel(4);
  await sleep(1000);
  await stand(-146, 66);
  await extend((await end()) - 0.5, -158.5);
  await stand(-171, 64);
  await p.clearCursor();
  const west = await p.place('rail-ramp', { x: -166, y: 61 }, { direction: 'east', walk: false });
  console.log(`  place() ramp east on the west shore: ${west.ok ? 'ok' : west.reason}; ${await bag()}`);
  console.log('  ' + await lua(`local r=${S}.find_entities_filtered{name='rail-ramp'} local seen={[r[1].unit_number]=true} local q={r[1]} local n,other=0,false
while #q>0 and n<200 do local e=table.remove(q) n=n+1 if e.name=='rail-ramp' and e~=r[1] then other=true end
for _,d in pairs(defines.rail_direction) do for _,c in ipairs({defines.rail_connection_direction.left,defines.rail_connection_direction.straight,defines.rail_connection_direction.right}) do local k=e.get_connected_rail{rail_direction=d,rail_connection_direction=c} if k and not seen[k.unit_number] then seen[k.unit_number]=true q[#q+1]=k end end end end
rcon.print('pieces connected from one ramp: '..n..', the other ramp among them: '..tostring(other))`));

  console.log('Q4 locomotive on a ground rail on land');
  await p.clearCursor();
  await stand(-78, 75);
  for (const x of [-83, -81, -79, -77, -75, -73]) {
    const r = await p.place('rail', { x, y: 71 }, { direction: 'east', walk: false });
    if (!r.ok) console.log(`  rail at ${x}: ${r.reason}`);
  }
  const loco = await p.place('locomotive', { x: -78, y: 71 }, { walk: false });
  console.log(`  place() locomotive: ${loco.ok ? `ok at ${loco.entity.position.x},${loco.entity.position.y}` : loco.reason}`);
  const open = await p.openEntity({ name: 'locomotive', position: { x: -78, y: 71 } });
  await sleep(800);
  console.log(`  openEntity: ${open.ok ? 'ok' : open.reason}, render_mode ${(await p.self()).render_mode}`);
  const tree = await readTree(p.bridge, p.window.pxPerPt);
  const win = tree?.widgets.find((w) => w.cls === 'TrainGui');
  if (!tree || !win) throw new Error('no TrainGui in the widget tree');
  const chain: string[] = [];
  for (let i = win.parent; i >= 0; i = tree.widgets[i]!.parent) chain.push(tree.widgets[i]!.cls);
  console.log(`  TrainGui at depth ${win.depth}, under ${chain.join(' < ')}`);
  for (const w of descendants(tree, win.i)) {
    if (/ScheduleGui|LabeledSwitch|TextButton|TabbedPane|Tab$|ScrollPane|EntityButton/.test(w.cls)) console.log(`    ${w.cls} [${[w.rect.x, w.rect.y, w.rect.w, w.rect.h].map(Math.round).join(',')}]`);
  }
  console.log(`  schedulePane() as it is: ${schedulePane(tree) ? 'found' : 'null'}`);
  // Would its reading of the inside hold? The window is passed off as the hub window, on this copy of the tree only.
  win.cls = 'SpacePlatformHubGui';
  win.depth = 1;
  const pane = schedulePane(tree);
  console.log(`  schedulePane() with TrainGui taken for the hub window: ${pane ? `stops ${pane.stops.size}, add ${JSON.stringify(pane.add?.rect)}` : 'null'}`);
  await p.closeGui();
} finally {
  await p.clearCursor().catch(() => {});
  p.close();
  rcon.close();
}
process.exit(0);
