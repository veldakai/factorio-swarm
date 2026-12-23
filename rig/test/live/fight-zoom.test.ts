// Live: a spitter 11.5 tiles north and one 13 tiles south are off the screen at the usual zoom; the fight zooms out, kills both
// and zooms back, and a build_plan right after it works. Needs a server and a client (see fixture.ts).
import '../../src/live-guard.ts';
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { connect, arena } from './fixture.ts';
import { fight } from '../../src/routines/fight.ts';
import { buildPlan, type PlanEntry } from '../../src/routines/build-plan.ts';
import { Looks } from '../../src/looks.ts';

const { p, rcon, truth } = await connect();
await truth(`return true`).catch(() => {}); // the first command on a fresh server is eaten by the achievements warning
const hands = Object.assign(p, { looks: new Looks(p) });
const clean = () => truth(`for _, e in ipairs(P.surface.find_entities_filtered{position = P.position, radius = 90, force = 'enemy'}) do e.destroy() end
  for _, e in ipairs(P.surface.find_entities_filtered{position = P.position, radius = 30, name = 'transport-belt'}) do e.destroy() end
  return true`);
after(async () => { await p.releaseAll().catch(() => {}); await clean().catch(() => {}); p.close(); rcon.close(); });

test('fight: a biter already on screen is shot at before the zoom', { timeout: 100_000 }, async () => {
  const home = await arena(truth);
  await clean();
  await truth(`P.character.health = P.character.max_health
    P.get_inventory(defines.inventory.character_guns).clear(); P.get_inventory(defines.inventory.character_ammo).clear()
    P.get_inventory(defines.inventory.character_guns)[1].set_stack{name = 'submachine-gun', count = 1}
    P.get_inventory(defines.inventory.character_ammo)[1].set_stack{name = 'firearm-magazine', count = 20}
    local e = P.surface.create_entity{name = 'small-biter', position = {P.position.x, P.position.y - 6}, force = 'enemy'}
    e.commandable.set_command{type = defines.command.stop, distraction = defines.distraction.none}
    return true`);
  await new Promise((r) => setTimeout(r, 300));
  const events: [string, number][] = [];
  const key = p.key.bind(p), wheel = p.wheel.bind(p);
  p.key = async (c: string, down: boolean) => { events.push([down ? 'down' : 'up', Date.now()]); await key(c, down); };
  p.wheel = async (n: number) => { events.push(['wheel', Date.now()]); return wheel(n); };
  const from = Date.now();
  try {
    const r = await fight(p, { target: home, maxSeconds: 20 });
    console.log('first shot', events.find((e) => e[0] === 'down')![1] - from, 'ms, first wheel', (events.find((e) => e[0] === 'wheel')?.[1] ?? from) - from, 'ms', r.reason);
    assert.equal(events[0]![0], 'down');
    assert.equal(r.ok, true, r.reason);
  } finally { p.key = key; p.wheel = wheel; }
});

test('fight: spitters 11.5 north and 13 south are killed, the zoom goes back and a build_plan works', { timeout: 150_000 }, async () => {
  const home = await arena(truth);
  await clean();
  const usual = (await p.view()).zoom;
  await truth(`P.character.health = P.character.max_health
    P.get_inventory(defines.inventory.character_guns).clear(); P.get_inventory(defines.inventory.character_ammo).clear()
    P.get_inventory(defines.inventory.character_guns)[1].set_stack{name = 'submachine-gun', count = 1}
    P.get_inventory(defines.inventory.character_ammo)[1].set_stack{name = 'firearm-magazine', count = 20}
    P.insert{name = 'transport-belt', count = 10}
    local s, o = P.surface, P.position
    for _, dy in ipairs{-11.5, 13} do
      local e = s.create_entity{name = 'small-spitter', position = {o.x, o.y + dy}, force = 'enemy'}
      e.commandable.set_command{type = defines.command.stop, distraction = defines.distraction.none}
    end
    return true`);
  await new Promise((r) => setTimeout(r, 300));
  const r = await fight(p, { target: home, maxSeconds: 40 });
  console.log('fight', usual, (await p.view()).zoom, JSON.stringify(r));
  assert.equal(r.ok, true, r.reason);
  assert.ok((r.enemies_seen['small-spitter'] ?? 0) >= 1); // the most at once: one can die before the other shows
  assert.equal(await truth(`return P.surface.count_entities_filtered{position = P.position, radius = 60, force = 'enemy', type = 'unit'}`), 0);
  assert.ok(Math.abs((await p.view()).zoom - usual) < 0.02, 'zoom not back'); // the wheel has fixed steps: 1.5 comes back as 1.486

  await truth(`for _, e in ipairs(P.surface.find_entities_filtered{position = P.position, radius = 30, force = 'enemy'}) do e.destroy() end
    for _, e in ipairs(P.surface.find_entities_filtered{position = P.position, radius = 30, name = 'transport-belt'}) do e.destroy() end return true`);
  const at = await truth(`return P.position`);
  const anchor = { x: Math.floor(at.x), y: Math.floor(at.y) };
  const plan: PlanEntry[] = Array.from({ length: 10 }, (_, i) => ({ name: 'transport-belt', x: i - 4.5, y: -3.5, direction: 'east' }));
  const b = await buildPlan(hands, { entities: plan, anchor });
  console.log('build', JSON.stringify(b));
  assert.equal(b.ok, true);
  assert.equal(await truth(`return P.surface.count_entities_filtered{position = P.position, radius = 30, name = 'transport-belt'}`), 10);
});
