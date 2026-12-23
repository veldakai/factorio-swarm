// Live: a walk to a fight with 10 small spitters beside the way: the body shoots them, or turns back when hurt, and lives.
// Needs a server and a client (see fixture.ts).
import '../../src/live-guard.ts';
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { connect, arena } from './fixture.ts';
import { fight } from '../../src/routines/fight.ts';

const { p, rcon, truth } = await connect();
await truth(`return true`).catch(() => {}); // the first command on a fresh server is eaten by the achievements warning
const clean = () => truth(`for _, e in ipairs(P.surface.find_entities_filtered{position = P.position, radius = 150, force = 'enemy'}) do e.destroy() end return true`);
after(async () => { await p.releaseAll().catch(() => {}); await clean().catch(() => {}); p.close(); rcon.close(); });

test('fight: 10 small spitters beside the way to the place, the body survives', { timeout: 150_000 }, async () => {
  const home = await arena(truth);
  await clean();
  await truth(`P.character.health = P.character.max_health
    P.get_inventory(defines.inventory.character_guns).clear(); P.get_inventory(defines.inventory.character_ammo).clear()
    P.get_inventory(defines.inventory.character_guns)[1].set_stack{name = 'submachine-gun', count = 1}
    P.get_inventory(defines.inventory.character_ammo)[1].set_stack{name = 'firearm-magazine', count = 40}
    local s, o = P.surface, P.position
    for i = 0, 9 do
      local at = s.find_non_colliding_position('small-spitter', {o.x + 28 + i % 5 * 2, o.y - 12 - math.floor(i / 5) * 2}, 10, 0.5)
      s.create_entity{name = 'small-spitter', position = at, force = 'enemy'}
    end
    return true`);
  await new Promise((r) => setTimeout(r, 300));
  const r = await fight(p, { target: { x: home.x + 70, y: home.y }, maxSeconds: 60 });
  const end = await truth(`return {alive = P.character ~= nil, health = P.character and P.character.health, x = P.position.x, left = P.surface.count_entities_filtered{position = P.position, radius = 100, force = 'enemy', type = 'unit'}}`);
  console.log('walk', JSON.stringify({ home, end, r }));
  assert.equal(end.alive, true, r.reason);
  assert.ok(r.enemies_seen['small-spitter']! > 0, 'the spitters were never met');
});

test('fight: hurt on the way, it turns back to where it started', { timeout: 100_000 }, async () => {
  const home = await arena(truth);
  await clean();
  await truth(`P.character.health = P.character.max_health return true`);
  await new Promise((r) => setTimeout(r, 300));
  const running = fight(p, { target: { x: home.x + 120, y: home.y }, maxSeconds: 60 });
  await new Promise((r) => setTimeout(r, 5000));
  await truth(`P.character.health = 110 return true`);
  const r = await running;
  const end = await truth(`return P.position`);
  console.log('back', JSON.stringify({ home, end, r }));
  assert.ok(r.turned_back, r.reason);
  assert.ok(Math.hypot(end.x - home.x, end.y - home.y) < 6, 'not back at the start');
});
