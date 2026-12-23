// Live: among belts and assemblers, a small spitter 11 tiles to the west attacks a belt. With the mouse by the body the game's
// shoot-enemy key never fired at it; the fight must kill it. Needs a server and a client (see fixture.ts).
import '../../src/live-guard.ts';
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { connect, arena } from './fixture.ts';
import { fight } from '../../src/routines/fight.ts';

const { p, rcon, truth } = await connect();
await truth(`return true`).catch(() => {}); // the first command on a fresh server is eaten by the achievements warning
const clean = () => truth(`for _, e in ipairs(P.surface.find_entities_filtered{position = P.position, radius = 90, force = 'enemy'}) do e.destroy() end
  for _, e in ipairs(P.surface.find_entities_filtered{position = P.position, radius = 30, name = {'transport-belt', 'inserter', 'assembling-machine-1', 'gun-turret', 'entity-ghost'}}) do e.destroy() end
  return true`);
after(async () => { await p.releaseAll().catch(() => {}); await clean().catch(() => {}); p.close(); rcon.close(); });

test('fight: a lone small spitter 11 tiles west of a body among a factory is killed', { timeout: 90_000 }, async () => {
  const home = await arena(truth);
  await clean();
  await truth(`P.character.health = P.character.max_health
    P.get_inventory(defines.inventory.character_guns).clear(); P.get_inventory(defines.inventory.character_ammo).clear()
    P.get_inventory(defines.inventory.character_guns)[1].set_stack{name = 'submachine-gun', count = 1}
    P.get_inventory(defines.inventory.character_ammo)[1].set_stack{name = 'firearm-magazine', count = 20}
    local s, o = P.surface, P.position
    local function put(n, dx, dy) return s.create_entity{name = n, position = {o.x + dx, o.y + dy}, force = P.force} end
    for i = -8, 6 do put('transport-belt', i, 2) put('transport-belt', i, -3) end
    for i = -8, 6, 3 do put('assembling-machine-1', i, 5) put('inserter', i, 3) end
    local belt = put('transport-belt', -11, 2)
    local e = s.create_entity{name = 'small-spitter', position = {o.x - 11, o.y}, force = 'enemy'}
    e.commandable.set_command{type = defines.command.attack, target = belt, distraction = defines.distraction.none}
    return true`);
  await new Promise((r) => setTimeout(r, 300));
  const t0 = Date.now();
  const r = await fight(p, { target: home, maxSeconds: 30 });
  console.log('fight', ((Date.now() - t0) / 1000).toFixed(1), JSON.stringify(r));
  assert.equal(r.ok, true, r.reason);
  assert.equal(await truth(`return P.surface.count_entities_filtered{position = P.position, radius = 60, force = 'enemy', type = 'unit'}`), 0);
  assert.equal(await truth(`return P.shooting_state.state == defines.shooting.not_shooting`), true);
  assert.ok(Date.now() - t0 < 15_000, 'slow');
});
