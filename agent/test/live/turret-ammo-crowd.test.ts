// Live: the ammunition duty of the turrets with 20 medium biters that run across its way of 60 tiles, ahead of the body or from behind it.
// The body has to run to loaded turrets on the other side: those where it began, or the one at the end of the way. Health and distance are sampled on the server. RCON is for fixtures and comparing only.
import '../../../rig/src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { connect, arena, env } from '../../../rig/test/live/fixture.ts';
import { Looks } from '../../../rig/src/looks.ts';
import { readCombat } from '../../../rig/src/combat.ts';
import { underAttack } from '../../../rig/src/routines/repair-area.ts';
import { ammoHandsOf } from '../../../rig/src/routines/turret-ammo.ts';
import { Board } from '../../src/board.ts';
import { Stocks } from '../../src/stocks.ts';
import { PIERCING, turretAmmoDuty, type Round } from '../../src/turret-ammo.ts';

const { p, truth, rcon } = await connect();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const clean = () => truth(`for _, e in ipairs(P.surface.find_entities_filtered{name = 'gun-turret', position = P.position, radius = 250}) do e.destroy() end
  for _, e in ipairs(P.surface.find_entities_filtered{force = 'enemy', position = P.position, radius = 300}) do e.destroy() end return true`);
after(async () => { await p.releaseAll().catch(() => {}); await clean().catch(() => {}); p.close(); rcon.close(); });

type Pos = { x: number; y: number };
const WAY = 60;
/** Flat ground, 8 turrets with piercing rounds round the body and one with plain ones WAY tiles east of it. */
async function field(): Promise<{ from: Pos; far: Pos; home: Pos[] }> {
  await arena(truth);
  await clean();
  const at = await truth(`
    local s, c = P.surface, P.character
    local x, y = math.floor(P.position.x), math.floor(P.position.y)
    s.request_to_generate_chunks({x, y}, 5) s.force_generate_chunk_requests()
    for _, e in ipairs(s.find_entities_filtered{area = {{x - 60, y - 80}, {x + 110, y + 80}}, type = {'tree', 'simple-entity', 'cliff', 'resource'}}) do e.destroy() end
    for _, e in ipairs(s.find_entities_filtered{force = 'enemy', position = {x, y}, radius = 300}) do e.destroy() end
    local tiles = {} for dx = -60, 110 do for dy = -80, 80 do tiles[#tiles+1] = {name = 'grass-1', position = {x + dx, y + dy}} end end
    s.set_tiles(tiles)
    P.force.chart(s, {{x - 96, y - 96}, {x + 128, y + 96}})
    for _, i in ipairs{defines.inventory.character_guns, defines.inventory.character_ammo} do c.get_inventory(i).clear() end
    c.get_inventory(defines.inventory.character_guns)[1].set_stack{name = 'submachine-gun', count = 1}
    c.get_inventory(defines.inventory.character_ammo)[1].set_stack{name = '${PIERCING}', count = 10}
    P.insert{name = '${PIERCING}', count = 300}
    c.health = c.max_health
    local out = {from = P.position, home = {}}
    for k = 0, 7 do
      local e = s.create_entity{name = 'gun-turret', position = {x - 8 - math.floor(k / 4) * 4, y - 6 + (k % 4) * 4}, force = P.force}
      e.insert{name = '${PIERCING}', count = 10}
      out.home[k + 1] = e.position
    end
    local t = s.create_entity{name = 'gun-turret', position = {x + ${WAY}, y}, force = P.force}
    t.insert{name = 'firearm-magazine', count = 10}
    out.far = t.position
    return out`);
  await sleep(1500);
  for (let i = 0; i < 60 && underAttack(await readCombat(p.bridge, p.name)); i++) await sleep(1000); // the alerts of the run before
  return at;
}

type Sample = { x: number; y: number; health: number; near: number; biters: number };
for (const [side, start, goal, when] of [['ahead of the body', { x: 62, y: -50 }, { x: 40, y: 60 }, 12], ['from behind it', { x: -10, y: -45 }, { x: 35, y: 45 }, 25]] as const) {
  test(`20 medium biters run across the way ${side}: it runs to loaded turrets on the other side, unhurt`, { timeout: 120_000 }, async () => {
    const at = await field(), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'turret-ammo-crowd-'));
    const looks = new Looks(p), board = new Board(dir), log: { r: Round; detail: Record<string, unknown> }[] = [], tick = async () => (await p.self()).tick;
    await board.turretLooks(p.name, [...at.home.map((t) => ({ ...t, ammo: 10, kind: PIERCING, tick: 1 })), { ...at.far, ammo: 10, kind: 'firearm-magazine', tick: 1 }]);
    const duty = turretAmmoDuty({
      agent: p.name, hands: ammoHandsOf(p), memory: looks.memory, tick, stocks: new Stocks({ agent: p.name, memory: looks.memory, tick, board }), fetch: async () => undefined, board, nests: () => [], medium: () => true,
      ingredients: () => [], stop: p, log: (r, detail) => log.push({ r, detail }), waits: (why) => console.log(`no round: ${why}`), trouble: () => false,
    });
    const samples: Sample[] = [];
    let on = true, down = -1;
    const watch = (async () => {
      while (on) {
        const s: Sample = await truth(`local near, n = 999, 0
          for _, e in ipairs(P.surface.find_entities_filtered{name = 'medium-biter', position = P.position, radius = 200}) do n = n + 1 near = math.min(near, math.sqrt((e.position.x - P.position.x) ^ 2 + (e.position.y - P.position.y) ^ 2)) end
          return {x = P.position.x, y = P.position.y, health = P.character and P.character.health or 0, near = near, biters = n}`);
        samples.push(s);
        if (down < 0 && s.x >= at.from.x + when) {
          down = samples.length;
          await truth(`for k = 0, 19 do
            local e = P.surface.create_entity{name = 'medium-biter', position = {${at.from.x + start.x} + (k % 5) * 1.5, ${at.from.y + start.y} + math.floor(k / 5) * 1.5}, force = 'enemy'}
            e.commandable.set_command{type = defines.command.go_to_location, destination = {${at.from.x + goal.x}, ${at.from.y + goal.y}}, distraction = defines.distraction.by_enemy}
          end return true`);
        }
        await sleep(100);
      }
    })();
    const began = Date.now(), r = await duty(), seconds = (Date.now() - began) / 1000;
    await sleep(6000); // what follows it comes to the turrets
    on = false;
    await watch;
    const rel = (s: Sample) => `${Math.round(s.x - at.from.x)},${Math.round(s.y - at.from.y)} ${s.near > 900 ? '-' : Math.round(s.near)}t ${Math.round(s.health)}h ${s.biters}b`;
    console.log(`${side}: ${seconds.toFixed(1)} s; ${r?.line}; ${JSON.stringify(log[0]?.detail)}`);
    console.log(samples.filter((_, i) => i % 5 === 0).map(rel).join(' | '));
    const walk = samples.slice(down), last = walk.at(-1)!;
    console.log(`${side}: least health ${Math.min(...samples.map((s) => s.health))}, nearest biter ${Math.min(...walk.map((s) => s.near)).toFixed(1)} tiles, farthest ${Math.round(Math.max(...samples.map((s) => s.x)) - at.from.x)} of ${WAY} tiles, biters left ${last.biters}`);
    assert.ok(down > 0, 'the group was set down');
    assert.equal(log[0]!.r.changed, 0);
    assert.ok(log[0]!.detail.turned_back, JSON.stringify(log[0]));
    assert.ok(Math.min(...samples.map((s) => s.health)) >= 125, 'not badly hurt');
    assert.ok(Math.min(...[...at.home, at.far].map((t) => Math.hypot(t.x - last.x, t.y - last.y))) <= 15, 'by loaded turrets at the end');
    fs.rmSync(dir, { recursive: true, force: true });
  });
}

test('the client is still in the game', async () => {
  assert.ok((await p.self()).position);
  if (fs.existsSync(env.serverLog)) assert.doesNotMatch(fs.readFileSync(env.serverLog, 'utf8'), /desync/i);
});
