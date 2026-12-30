// A held capsule (grenade, cliff explosives, artillery targeting remote) is used by the game's control "use item", the right mouse button,
// and not by the left one. Shows both buttons on each, and that the left click still builds and opens. Prints what the server counts.
//   ./swarm server create SERVER && ./swarm server start SERVER && ./swarm client start CLIENT --server SERVER
//   node rig/lab/capsule-click.ts SERVER CLIENT
// OPERATOR FIXTURE (RCON, on the lab server only): clears and fills the ground round the player, gives the items, researches artillery,
// sets up a gun with 5 shells. Every click and key is the client's own. For a new lab server; it refuses the live server and clients.
import { sockPath } from '../src/client.ts';
import { KEYS, MOUSE } from '../src/keys.ts';
import { Looks } from '../src/looks.ts';
import { Player } from '../src/player.ts';
import { sleep } from '../src/proc.ts';
import { Rcon } from '../src/rcon.ts';
import { loadServer } from '../src/server.ts';

const [server, client] = process.argv.slice(2);
if (!server || !client || server === 'first' || ['a1', 'a2', 'juno', 'kit', 'mira', 'otto'].includes(client)) throw new Error('usage: node rig/lab/capsule-click.ts SERVER CLIENT (a lab server and client, never live ones)');
setTimeout(() => { console.error('gave up after 4 minutes'); process.exit(1); }, 240_000).unref();

const info = loadServer(server);
const rcon = await Rcon.connect('127.0.0.1', info.rconPort, info.rconPassword);
const truth = async (code: string) => {
  const out = await rcon.lua(`local P = game.get_player('${client}') local S, F = P.physical_surface, P.force rcon.print(helpers.table_to_json({(function() ${code.replace(/\n/g, ' ')} end)()}))`);
  try { return JSON.parse(out)[0]; } catch { throw new Error('rcon: ' + out); }
};
const p = await Player.connect(sockPath(client), client);
const up = await p.ready();
if (!up.ok) throw new Error(up.reason);
await truth('return true').catch(() => {}); // a new game answers its first command with a warning

let failed = 0;
const check = (what: string, ok: boolean, seen: unknown) => { if (!ok) failed++; console.log(ok ? 'ok  ' : 'FAIL', what, JSON.stringify(seen)); };
const BUTTONS = [['left', MOUSE.left], ['use item', MOUSE.useItem]] as const;

const o = await truth(`P.opened = nil P.clear_cursor() P.get_main_inventory().clear()
local c = {x = math.floor(P.position.x), y = math.floor(P.position.y)}
for _, e in ipairs(S.find_entities_filtered{area = {{c.x - 30, c.y - 20}, {c.x + 30, c.y + 20}}}) do if e.type ~= 'character' then e.destroy() end end
local tiles = {} for x = -30, 30 do for y = -20, 20 do tiles[#tiles+1] = {name = 'grass-1', position = {c.x + x, c.y + y}} end end S.set_tiles(tiles)
P.teleport{c.x + 0.5, c.y + 0.5}
return P.position`) as { x: number; y: number };
await sleep(1000);
const at = (dx: number, dy: number) => ({ x: o.x + dx, y: o.y + dy });
const press = async (dx: number, dy: number, button: number) => { await p.click(p.toScreen(at(dx, dy), await p.view()), button); await sleep(2500); };

for (const item of ['grenade', 'cliff-explosives']) {
  // explosives are thrown only at a cliff: without one near the pointer the click does nothing
  if (item === 'cliff-explosives') await truth(`S.create_entity{name = 'cliff', position = {${o.x + 8}, ${o.y}}, cliff_orientation = 'west-to-east', force = 'neutral'} return true`);
  await truth(`P.clear_cursor() P.cursor_stack.set_stack{name = '${item}', count = 5} return true`);
  await sleep(500);
  const held = () => truth(`return {n = P.cursor_stack.valid_for_read and P.cursor_stack.name == '${item}' and P.cursor_stack.count or 0}`).then((r) => r.n as number);
  for (const [name, button] of BUTTONS) {
    const before = await held();
    await press(8, 0, button);
    const after = await held();
    check(`${item}, ${name}: in the hand`, before - after === (button === MOUSE.left ? 0 : 1), { before, after });
    if (item === 'cliff-explosives') {
      const { n } = await truth(`return {n = S.count_entities_filtered{type = 'cliff', position = {${o.x + 8}, ${o.y}}, radius = 6}}`);
      check(`${item}, ${name}: cliffs at the target`, n === (button === MOUSE.left ? 1 : 0), { cliffs: n });
    }
  }
}

// Use item with the pointer on an own chest: thrown at it, and the chest is not mined into the bag.
await truth(`P.clear_cursor() P.get_main_inventory().clear() S.create_entity{name = 'steel-chest', position = {${o.x - 8}, ${o.y}}, force = F} P.cursor_stack.set_stack{name = 'grenade', count = 5} return true`);
await sleep(500);
await press(-8, 0, MOUSE.useItem);
const chest = await truth(`local e = S.find_entities_filtered{name = 'steel-chest'}[1] return {hand = P.cursor_stack.valid_for_read and P.cursor_stack.count or 0, health = e and e.health or 0, bag = P.get_item_count('steel-chest')}`);
check('grenade on an own chest: thrown, not mined', chest.hand === 4 && chest.bag === 0, chest);

// The left click as before: builds one entity and opens its window.
await truth(`P.clear_cursor() P.get_main_inventory().clear() P.insert{name = 'iron-chest', count = 2} return true`);
await sleep(500);
const built = await p.place('iron-chest', at(3, 3));
check('left click builds', built.ok && (await truth(`return {n = S.count_entities_filtered{name = 'iron-chest'}}`)).n === 1, built.ok ? built.entity.position : built.reason);
await p.clearCursor();
const opened = await p.openEntity({ name: 'iron-chest', position: at(3, 3) });
check('left click opens a window', opened.ok && (await truth(`return {n = P.opened and P.opened.name or ''}`)).n === 'iron-chest', opened.ok ? 'open' : opened.reason);
await p.closeGui();

// The remote on the map: automatic targeting is off, so every shell gone is one of the remote's.
const FAR = 100;
await truth(`P.clear_cursor() F.technologies.artillery.researched = true
local g = S.create_entity{name = 'artillery-turret', position = {${o.x}, ${o.y - 10}}, force = F}
g.artillery_auto_targeting = false g.insert{name = 'artillery-shell', count = 5}
F.chart(S, {{${o.x + FAR - 64}, ${o.y - 64}}, {${o.x + FAR + 64}, ${o.y + 64}}})
return true`);
await sleep(3000);
const target = at(FAR, 0);
const seen = await new Looks(p).map({ left_top: { x: target.x - 24, y: target.y - 16 }, right_bottom: { x: target.x + 24, y: target.y + 16 } }, { refresh: true, keepOpen: true });
if (!seen.ok) throw new Error(seen.reason);
await p.seq([{ op: 'key', key: KEYS['show-info'], down: true }, { op: 'wait', ms: 40 }, { op: 'key', key: 'T', down: true }, { op: 'wait', ms: 40 }, { op: 'key', key: 'T', down: false }, { op: 'key', key: KEYS['show-info'], down: false }]);
const hand = await p.until(() => p.self(), (s) => s.cursor?.name === 'artillery-targeting-remote', 2000);
check('ALT+T gives the remote', hand.held, hand.value.cursor);
const gun = () => truth(`return {shells = S.find_entities_filtered{name = 'artillery-turret'}[1].get_item_count('artillery-shell'), flares = S.count_entities_filtered{type = 'artillery-flare'}}`) as Promise<{ shells: number; flares: number }>;
for (const [name, button] of BUTTONS) {
  const before = await gun();
  await p.click(p.toScreen(target, await p.view()), button);
  await sleep(500);
  const flares = (await gun()).flares;
  await sleep(15_000);
  const after = await gun();
  check(`remote on the map, ${name}: shells in the gun`, before.shells - after.shells === (button === MOUSE.left ? 0 : 1), { before: before.shells, flares, after: after.shells });
}
await p.clearCursor();
await p.closeMap();
const ping = await p.call({ op: 'ping' });
check('window parked, app not active', ping.app_active === false && ping.ns_windows.every((w: { key: boolean }) => !w.key), { app_active: ping.app_active, levels: ping.ns_windows.map((w: { level: number }) => w.level) });
console.log(failed ? `${failed} checks failed` : 'all checks passed');
process.exit(failed ? 1 : 0);
