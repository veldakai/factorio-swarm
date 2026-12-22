// Live: the combat sense sees the alert and the biters, and the fight routine kills them with the real shoot key.
import '../../src/live-guard.ts';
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
  const since = await truth(`return game.tick`) - 60; // alerts of an earlier run stay on the screen
  let c = await readCombat(p.bridge, p.name);
  for (let i = 0; i < 80 && !(c.alerts[0]?.tick >= since); i++) { await new Promise((r) => setTimeout(r, 250)); c = await readCombat(p.bridge, p.name); }
  assert.equal(c.gun, 'pistol');
  assert.equal(c.magazines, 20);
  assert.ok(c.health! > 0 && c.maxHealth >= c.health!);
  console.log('sense', JSON.stringify({ enemies: c.enemies, alerts: c.alerts.slice(0, 3) }));
  assert.equal(c.alerts[0]?.name, 'stone-furnace');

  // Past the biters: the screen reaches only 13 tiles either way, and the walk stops 15 short of the target.
  const r = await fight(p, { target: { x: home.x + 30, y: home.y }, maxSeconds: 60 });
  console.log('fight', JSON.stringify(r));
  assert.equal(r.ok, true, r.reason);
  assert.equal(await enemies(), 0);
  assert.equal(await truth(`return P.shooting_state.state == defines.shooting.not_shooting`), true);
  assert.ok(r.magazines_left > 0);
});

const rounds = () => truth(`local a = P.get_inventory(defines.inventory.character_ammo)[1] return a.valid_for_read and (a.count - 1) * 10 + a.ammo or 0`);

test('fight: the gun fires at biters while the mouse rests on a worm out of its range', { timeout: 120_000 }, async () => {
  await arena(truth);
  await clean();
  const worm = await truth(`P.character.health = P.character.max_health
    P.get_inventory(defines.inventory.character_guns).clear(); P.get_inventory(defines.inventory.character_ammo).clear()
    P.get_inventory(defines.inventory.character_guns)[1].set_stack{name = 'pistol', count = 1}
    P.get_inventory(defines.inventory.character_ammo)[1].set_stack{name = 'firearm-magazine', count = 20}
    local s, o = P.surface, P.position
    local w = s.create_entity{name = 'small-worm-turret', position = s.find_non_colliding_position('small-worm-turret', {o.x - 22, o.y}, 6, 1), force = 'enemy'}
    w.disabled_by_script = true
    for i = 1, 3 do
      local b = s.create_entity{name = 'small-biter', position = s.find_non_colliding_position('small-biter', {o.x + 10, o.y + i - 2}, 10, 1), force = 'enemy'}
      b.commandable.set_command{type = defines.command.attack, target = P.character}
    end
    return w.position`);
  await new Promise((r) => setTimeout(r, 300));
  const v = await p.view(), onWorm = p.toScreen(worm, v);
  await p.moveMouse({ x: onWorm.x + 2, y: onWorm.y + 1 });
  await p.moveMouse(onWorm);
  const before = await rounds();
  const t0 = Date.now(), trace: number[][] = [];
  const sampler = setInterval(() => void truth(`local n, d = 0, 99 for _, e in ipairs(P.surface.find_entities_filtered{position = P.position, radius = 80, force = 'enemy', type = 'unit'}) do
    n = n + 1 d = math.min(d, ((e.position.x - P.position.x)^2 + (e.position.y - P.position.y)^2)^0.5) end
    local w = P.surface.find_entities_filtered{position = P.position, radius = 80, type = 'turret', force = 'enemy'}[1]
    local a = P.get_inventory(defines.inventory.character_ammo)[1]
    return {a.valid_for_read and (a.count - 1) * 10 + a.ammo or 0, math.floor(P.character and P.character.health or 0), n, math.floor(d), w and math.floor(w.health) or -1, math.floor(P.position.x)}`)
    .then((s) => { trace.push([Math.round((Date.now() - t0) / 100) / 10, ...s]); }).catch(() => {}), 400);
  const r = await fight(p, { target: await truth(`return P.position`), maxSeconds: 15 });
  clearInterval(sampler);
  console.log('trace [s, rounds, health, biters, nearest, worm health, x]', JSON.stringify(trace));
  const after = { fired: before - await rounds(), left: await enemies(), health: await truth(`return P.character and math.floor(P.character.health) or 0`) };
  console.log('silent gun', JSON.stringify({ ...after, reason: r.reason }));
  // Before the mouse was placed: no round until the retreat happened to bring the worm into range, 4 s and 150 health later.
  assert.ok(after.fired > 0, 'no round fired');
  const first = trace.find((s) => s[1]! < 200);
  assert.ok(first && first[2]! > 180, `first round late: ${JSON.stringify(first)}`);
  assert.equal(after.left, 0, 'biters left');
  assert.equal(await truth(`return P.shooting_state.state == defines.shooting.not_shooting`), true);
});
