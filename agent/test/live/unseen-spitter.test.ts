// Live: in the dark a spitter 12 tiles north is off the screen and hits. Self-defence takes one zoomed-out look, fights it and
// puts the zoom back. Needs a server and a client (see rig/test/live/fixture.ts).
import '../../../rig/src/live-guard.ts';
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { connect, arena } from '../../../rig/test/live/fixture.ts';
import { readCombat } from '../../../rig/src/combat.ts';
import { farLook, fight } from '../../../rig/src/routines/fight.ts';
import { flightStep, selfDefence } from '../../src/self-defence.ts';

const { p, rcon, truth } = await connect();
await truth(`return true`).catch(() => {}); // the first command on a fresh server is eaten by the achievements warning
const clean = () => truth(`for _, e in ipairs(P.surface.find_entities_filtered{position = P.position, radius = 90, force = 'enemy'}) do e.destroy() end
  P.surface.freeze_daytime = false; return true`);
after(async () => { await p.releaseAll().catch(() => {}); await clean().catch(() => {}); p.close(); rcon.close(); });

test('a spitter 12 tiles north in the dark is found and killed', { timeout: 120_000 }, async () => {
  await arena(truth);
  await clean();
  const usual = (await p.view()).zoom;
  await truth(`P.character.health = P.character.max_health
    P.surface.daytime = 0.5; P.surface.freeze_daytime = true
    P.get_inventory(defines.inventory.character_guns).clear(); P.get_inventory(defines.inventory.character_ammo).clear()
    P.get_inventory(defines.inventory.character_guns)[1].set_stack{name = 'submachine-gun', count = 1}
    P.get_inventory(defines.inventory.character_ammo)[1].set_stack{name = 'firearm-magazine', count = 20}
    return true`);
  await new Promise((r) => setTimeout(r, 500));
  const read = () => readCombat(p.bridge, p.name);
  assert.equal((await read()).enemies.length, 0);
  let looks = 0;
  const steps: unknown[] = [], seen: unknown[] = [];
  const d = selfDefence({
    read, hands: p,
    farLook: async () => { looks++; const c = await farLook(p); seen.push(c.enemies); return c; },
    fight: (target, maxSeconds, signal) => fight(p, { target, maxSeconds, signal, leash: 20 }),
    stepAway: async (to) => { steps.push(to); await flightStep(p)(to); },
  });
  await truth(`P.surface.create_entity{name = 'small-spitter', position = {P.position.x, P.position.y - 12}, force = 'enemy'} return true`);
  const from = Date.now(), alive = () => truth(`return P.surface.count_entities_filtered{position = P.position, radius = 60, force = 'enemy', type = 'unit'}`);
  while (Date.now() - from < 60_000 && await alive()) { await d.defend(); await new Promise((r) => setTimeout(r, 300)); }
  const line = d.lines();
  console.log('unseen', Date.now() - from, 'ms, looks', looks, JSON.stringify({ seen, steps, line, usual, zoom: (await p.view()).zoom }));
  assert.equal(await alive(), 0);
  assert.equal(looks, 1);
  assert.ok(Math.abs((await p.view()).zoom - usual) < 0.02, 'zoom not back');
});
