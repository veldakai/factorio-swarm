// artillery_aim on a lab server (a new map will do), never the live game: one client on it, then
//   FSWARM_LIVE=1 FSWARM_SOCK=... FSWARM_PLAYER=... FSWARM_RCON=... FSWARM_RCON_PASS=... node rig/lab/artillery-aim.ts
// Fixtures by RCON: artillery researched, a gun with 5 shells near the body, powered lasers round it, a charted target 360 tiles away.
// Then the tool itself: refused without the lasers, fired with them, and the server's own shell count.
import { connect } from '../test/live/fixture.ts';
import { Looks } from '../src/looks.ts';
import { platformView } from '../src/routines/platform-view.ts';
import { readScreen } from '../src/routines/platform-look.ts';
import { artilleryAimTool } from '../../agent/src/artillery-aim-tool.ts';

const LIVE = ['a1', 'a2', 'juno', 'kit', 'mira', 'otto'];
// The fixture falls back to the client a1 where a variable is unset: both are required here.
if (!process.env.FSWARM_PLAYER || !process.env.FSWARM_SOCK) throw new Error('set FSWARM_PLAYER and FSWARM_SOCK to your own lab client');
if (LIVE.includes(process.env.FSWARM_PLAYER) || LIVE.some((n) => process.env.FSWARM_SOCK!.includes(`/clients/${n}/`))) throw new Error('never a live client name');
const { p, truth } = await connect();
const looks = new Looks(p);
const tool = artilleryAimTool(undefined);
const setUp = await truth(`local F, S = P.force, P.physical_surface
F.technologies.artillery.researched = true
for _, e in ipairs(S.find_entities_filtered{force = F, type = {'artillery-turret', 'artillery-wagon'}}) do e.destroy() end -- only the fixture's gun answers
local c = {x = math.floor(P.position.x) + 40, y = math.floor(P.position.y)}
local area = {{c.x - 32, c.y - 32}, {c.x + 32, c.y + 32}}
for _, e in ipairs(S.find_entities_filtered{area = area}) do if e.type ~= 'character' then e.destroy() end end
local tiles = {}
for x = -32, 32 do for y = -32, 32 do tiles[#tiles+1] = {name = 'landfill', position = {c.x + x, c.y + y}} end end
S.set_tiles(tiles)
local g = S.create_entity{name = 'artillery-turret', position = c, force = F}
g.artillery_auto_targeting = false -- every shell gone is then one of the remote's
g.insert{name = 'artillery-shell', count = 5}
local t = {x = g.position.x, y = g.position.y + 360}
F.chart(S, {{t.x - 64, t.y - 64}, {t.x + 64, t.y + 64}})
return {x = g.position.x, y = g.position.y, tx = t.x, ty = t.y}`) as { x: number; y: number; tx: number; ty: number };
console.log('gun and target', JSON.stringify(setUp));
const shells = () => truth(`return {n = P.physical_surface.find_entities_filtered{name = 'artillery-turret', position = {${setUp.x}, ${setUp.y}}}[1].get_item_count('artillery-shell')}`);
const hands = Object.assign(p, { looks }) as unknown as Parameters<typeof tool.run>[0];
const fire = () => tool.run(hands, { x: setUp.tx, y: setUp.ty, shots: 3 }, {} as Parameters<typeof tool.run>[2]);
// Another planet with lasers at the gun's coordinates, and the map left on it: a cover read there would pass the bare gun.
await truth(`local F = P.force
F.unlock_space_location('vulcanus')
local S = game.planets.vulcanus.surface or game.planets.vulcanus.create_surface()
S.request_to_generate_chunks({${setUp.x}, ${setUp.y}}, 2)
S.force_generate_chunk_requests()
F.chart(S, {{${setUp.x} - 64, ${setUp.y} - 64}, {${setUp.x} + 64, ${setUp.y} + 64}})
local area = {{${setUp.x} - 32, ${setUp.y} - 32}, {${setUp.x} + 32, ${setUp.y} + 32}}
for _, e in ipairs(S.find_entities_filtered{area = area}) do e.destroy() end
local tiles = {}
for x = -32, 32 do for y = -32, 32 do tiles[#tiles+1] = {name = 'landfill', position = {${setUp.x} + x, ${setUp.y} + y}} end end
S.set_tiles(tiles)
for _, side in ipairs{{1, 0}, {-1, 0}, {0, 1}, {0, -1}} do for i = -5, 4 do
  S.create_entity{name = 'gun-turret', position = {${setUp.x} + side[1] * 20 + side[2] * i * 2, ${setUp.y} + side[2] * 20 + side[1] * i * 2}, force = F}.insert{name = 'firearm-magazine', count = 10}
end end
return true`);
await new Promise((r) => setTimeout(r, 2000));
const view = platformView(hands as unknown as Parameters<typeof platformView>[0], { ok: true });
await view.openSurface('vulcanus', true);
// view() names the body's surface; what the map shows is read by readScreen. The map is left open for the first call.
const viewed = async () => (await readScreen(p)).surface;
console.log('map left open on', await viewed());
// The surfaces the map showed as it was closed: the cover is read just before that.
const shown: string[] = [];
const close = p.closeMap.bind(p);
p.closeMap = async () => { if ((await p.view()).render_mode !== 'game') shown.push(await viewed()); return close(); };
const left = () => truth(`return {hand = P.cursor_stack.valid_for_read and P.cursor_stack.name or '', map_open = P.render_mode ~= defines.render_mode.game}`);
console.log('unprotected:', JSON.stringify(await fire()), 'map showed on closing', JSON.stringify(shown), 'server shells', JSON.stringify(await shells()), 'left', JSON.stringify(await left()));
console.log('lasers', JSON.stringify(await truth(`local F, S = P.force, P.physical_surface
local made = 0
for _, side in ipairs{{1, 0}, {-1, 0}, {0, 1}, {0, -1}} do for i = -5, 4 do
  local t = S.create_entity{name = 'laser-turret', position = {${setUp.x} + side[1] * 20 + side[2] * i * 2, ${setUp.y} + side[2] * 20 + side[1] * i * 2}, force = F}
  if t then made = made + 1 end
end end
for _, d in ipairs{{13, 13}, {-13, 13}, {13, -13}, {-13, -13}} do
  S.create_entity{name = 'substation', position = {${setUp.x} + d[1], ${setUp.y} + d[2]}, force = F}
  S.create_entity{name = 'electric-energy-interface', position = {${setUp.x} + d[1] * 0.6, ${setUp.y} + d[2] * 0.6}, force = F}
end
for _, d in ipairs{{26, 0}, {-26, 0}, {0, 26}, {0, -26}} do S.create_entity{name = 'substation', position = {${setUp.x} + d[1], ${setUp.y} + d[2]}, force = F} end
return {made = made}`)));
await new Promise((r) => setTimeout(r, 3000));
console.log('protected:', JSON.stringify(await fire()), 'server shells', JSON.stringify(await shells()), 'left', JSON.stringify(await left()));
process.exit(0);
