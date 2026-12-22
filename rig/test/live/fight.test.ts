// Live: the combat sense sees the alert and the biters, and the fight routine kills them with the real shoot key.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { connect, arena } from './fixture.ts';
import { readCombat } from '../../src/combat.ts';
import { fight } from '../../src/routines/fight.ts';

const { p, rcon, truth } = await connect();
const enemies = () => truth(`return P.surface.count_entities_filtered{position = P.position, radius = 80, force = 'enemy', type = 'unit'}`);
const clean = () => truth(`for _, e in ipairs(P.surface.find_entities_filtered{position = P.position, radius = 120, force = 'enemy'}) do e.destroy() end
  for _, e in ipairs(P.surface.find_entities_filtered{position = P.position, radius = 60, name = 'stone-furnace'}) do e.destroy() end
  return true`);
after(async () => { await p.releaseAll().catch(() => {}); await clean().catch(() => {}); p.close(); rcon.close(); });

test('fight: alert read, biters shot with the pistol, shoot key let go', { timeout: 120_000 }, async () => {
  const home = await arena(truth);
  await clean();
  await truth(`P.character.health = P.character.max_health
    P.get_inventory(defines.inventory.character_guns).clear(); P.get_inventory(defines.inventory.character_ammo).clear()
    P.get_inventory(defines.inventory.character_guns)[1].set_stack{name = 'pistol', count = 1}
    P.get_inventory(defines.inventory.character_ammo)[1].set_stack{name = 'firearm-magazine', count = 20}
    local s, at = P.surface, {P.position.x + 25, P.position.y}
    local f = s.create_entity{name = 'stone-furnace', position = s.find_non_colliding_position('stone-furnace', {at[1] - 3, at[2]}, 10, 1), force = P.force}
    for i = 1, 3 do
      local b = s.create_entity{name = 'small-biter', position = s.find_non_colliding_position('small-biter', at, 10, 1), force = 'enemy'}
      b.commandable.set_command{type = defines.command.attack, target = f}
    end
    return true`);
  let c = await readCombat(p.bridge, p.name);
  for (let i = 0; i < 40 && !c.alerts.length; i++) { await new Promise((r) => setTimeout(r, 250)); c = await readCombat(p.bridge, p.name); }
  assert.equal(c.gun, 'pistol');
  assert.equal(c.magazines, 20);
  assert.ok(c.health! > 0 && c.maxHealth >= c.health!);
  console.log('sense', JSON.stringify({ enemies: c.enemies, alerts: c.alerts.slice(0, 3) }));
  assert.equal(c.alerts[0]?.name, 'stone-furnace');

  const r = await fight(p, { target: { x: home.x + 22, y: home.y }, maxSeconds: 60 });
  console.log('fight', JSON.stringify(r));
  assert.equal(r.ok, true, r.reason);
  assert.equal(await enemies(), 0);
  assert.equal(await truth(`return P.shooting_state.state == defines.shooting.not_shooting`), true);
  assert.ok(r.magazines_left > 0);
});
