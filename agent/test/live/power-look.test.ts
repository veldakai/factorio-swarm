// Live: the click on an electric pole about 11 tiles off (beyond build reach), with a fed plant and with the boiler out of coal, and the hover
// of a belt that carries coal. Needs a running server and client (FSWARM_SOCK, FSWARM_PLAYER, FSWARM_RCON, FSWARM_RCON_PASS).
import '../../../rig/src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { connect, arena } from '../../../rig/test/live/fixture.ts';
import { Looks } from '../../../rig/src/looks.ts';
import { upkeepHandsOf, powerShort } from '../../src/upkeep.ts';

const ctx = await connect();
const { p, truth } = ctx;
after(async () => { await p.releaseAll().catch(() => {}); await p.closeGui().catch(() => {}); p.close(); ctx.rcon.close(); });
const home = await arena(truth);
const hands = upkeepHandsOf(Object.assign(p, { looks: new Looks(p) }) as never);
const bx = Math.floor(home.x) + 0.5, by = Math.floor(home.y) - 10;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test('a pole look shows a fed network, then a failed one; a belt hover shows its coal', { timeout: 120_000 }, async () => {
  await truth(`
    local s, f = P.surface, P.force
    for _, e in ipairs(s.find_entities_filtered{area = {{${bx - 12}, ${by - 14}}, {${bx + 16}, ${by + 24}}}}) do if e.type ~= 'character' and e.type ~= 'resource' then e.destroy() end end
    local function mk(name, x, y) local e = s.create_entity{name = name, position = {x, y}, direction = defines.direction.north, force = f} if not e then error('cannot create ' .. name) end return e end
    local b = mk('boiler', ${bx}, ${by}) b.insert{name = 'coal', count = 40}
    local w = mk('infinity-pipe', ${bx - 2}, ${by + 0.5}) w.set_infinity_pipe_filter{name = 'water', percentage = 1, mode = 'at-least'}
    mk('steam-engine', ${bx}, ${by - 3.5})
    for _, q in ipairs({{3, -3.5}, {3, 2.5}, {3, 6.5}}) do mk('small-electric-pole', ${bx} + q[1], ${by} + q[2]) end
    local a = mk('assembling-machine-2', ${bx + 6}, ${by - 3.5}) a.set_recipe('iron-gear-wheel') a.insert{name = 'iron-plate', count = 400}
    mk('transport-belt', ${bx - 6}, ${by + 10.5}).get_transport_line(1).insert_at_back{name = 'coal'}
    for _, e in ipairs(s.find_entities_filtered{area = {{${bx - 12}, ${by + 6}}, {${bx - 4}, ${by + 12}}}, name = {'small-electric-pole'}}) do e.destroy() end
    P.teleport({${bx + 3 - 11}, ${by + 6.5 + 2}})
    return true`);
  await sleep(2000);
  const pole = await hands.pole!();
  assert.ok(pole, 'a pole within 12 tiles');
  const me = await hands.position();
  console.log('pole at', Math.hypot(pole.position.x - me.x, pole.position.y - me.y).toFixed(1), 'tiles');
  const full = await hands.powerLook!(pole);
  console.log('fed', full);
  assert.ok(full && !powerShort(full) && full.output > 0);
  assert.equal((await p.self()).opened, 'none');
  assert.deepEqual((await p.self()).position, me, 'no walk');
  await truth(`local b = P.surface.find_entities_filtered{name = 'boiler', position = {${bx}, ${by}}, radius = 1}[1] b.get_fuel_inventory().clear() b.burner.remaining_burning_fuel = 0 b.clear_fluid_inside() P.surface.find_entities_filtered{name = 'steam-engine', position = {${bx}, ${by - 3.5}}, radius = 1}[1].clear_fluid_inside() return true`);
  await sleep(3000);
  const failed = await hands.powerLook!(pole);
  console.log('failing', failed);
  assert.ok(failed && powerShort(failed));
  assert.equal(await hands.beltCoal!({ name: 'transport-belt', position: { x: bx - 6, y: by + 10.5 } }), true);
});
