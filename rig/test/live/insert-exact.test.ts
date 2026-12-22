// Live: insert_into with a count puts exactly that many into a gun turret and a lab (drop-item key), against RCON ground truth.
import '../../src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { connect, arena } from './fixture.ts';

const ctx = await connect();
const { p, truth } = ctx;
after(async () => { await p.releaseAll().catch(() => {}); await p.clearCursor().catch(() => {}); p.close(); ctx.rcon.close(); });
await ctx.rcon.lua('rcon.print(1)'); // the first command on a fresh server only warns about achievements
const home = await arena(truth);
const x = Math.floor(home.x) + 3, y = Math.floor(home.y);
const area = `position = {${x}, ${y}}, radius = 8`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const inside = (name: string, item: string) => truth(`return P.surface.find_entities_filtered{${area}, name = '${name}'}[1].get_item_count('${item}')`);
const have = () => truth(`local a = P.get_inventory(defines.inventory.character_ammo) local m = P.get_main_inventory()
  return {gun = a.get_item_count('firearm-magazine'), bag = m.get_item_count('firearm-magazine'), packs = m.get_item_count('automation-science-pack'),
  ground = P.surface.count_entities_filtered{${area}, name = 'item-on-ground'}}`);

async function setUp(give: string) {
  await truth(`P.clear_cursor() P.get_main_inventory().clear() P.get_inventory(defines.inventory.character_ammo).clear()
    for _, e in ipairs(P.surface.find_entities_filtered{${area}, name = {'gun-turret', 'lab', 'assembling-machine-1', 'item-on-ground'}}) do e.destroy() end
    P.surface.create_entity{name = 'gun-turret', position = {${x}, ${y - 3}}, force = P.force}
    P.surface.create_entity{name = 'lab', position = {${x + 0.5}, ${y + 2.5}}, force = P.force}
    ${give} return true`);
  await sleep(800);
  const [turret] = await p.nearby(8, { names: ['gun-turret'], limit: 1 });
  const [lab] = await p.nearby(8, { names: ['lab'], limit: 1 });
  return { turret, lab };
}
after(() => truth(`for _, e in ipairs(P.surface.find_entities_filtered{${area}, name = {'gun-turret', 'lab', 'assembling-machine-1'}}) do e.destroy() end return true`).catch(() => {}));

test('5 magazines from the bag into a turret and 20 packs into a lab, exactly', async () => {
  const { turret, lab } = await setUp(`P.get_main_inventory().insert{name = 'firearm-magazine', count = 20} P.get_main_inventory().insert{name = 'automation-science-pack', count = 60}`);
  const a: any = await p.insertInto(turret, 'firearm-magazine', 5);
  assert.deepEqual([a.ok, a.moved], [true, 5], JSON.stringify(a));
  const b: any = await p.insertInto(lab, 'automation-science-pack', 20);
  assert.deepEqual([b.ok, b.moved], [true, 20], JSON.stringify(b));
  assert.equal(await inside('gun-turret', 'firearm-magazine'), 5);
  assert.equal(await inside('lab', 'automation-science-pack'), 20);
  assert.deepEqual(await have(), { gun: 0, bag: 15, packs: 40, ground: 0 });
  assert.equal((await p.self()).cursor, null);
});

test('a turret armed from the own gun leaves 2 magazines in it', async () => {
  const { turret } = await setUp(`P.get_inventory(defines.inventory.character_ammo)[1].set_stack{name = 'firearm-magazine', count = 10}`);
  const r: any = await p.insertInto(turret, 'firearm-magazine', 10);
  assert.deepEqual([r.ok, r.moved], [true, 8], JSON.stringify(r));
  assert.equal(await inside('gun-turret', 'firearm-magazine'), 8);
  assert.deepEqual(await have(), { gun: 2, bag: 0, packs: 0, ground: 0 });
});

test('a full turret, a full lab and an assembler that does not take the item: nothing moves, nothing on the ground', async () => {
  const { turret, lab } = await setUp(`P.get_main_inventory().insert{name = 'firearm-magazine', count = 20} P.get_main_inventory().insert{name = 'automation-science-pack', count = 60}
    P.surface.find_entities_filtered{${area}, name = 'gun-turret'}[1].insert{name = 'firearm-magazine', count = 1000}
    P.surface.find_entities_filtered{${area}, name = 'lab'}[1].insert{name = 'automation-science-pack', count = 1000}
    P.surface.create_entity{name = 'assembling-machine-1', position = {${x + 3.5}, ${y + 0.5}}, force = P.force, recipe = 'iron-gear-wheel'}`);
  const [assembler] = await p.nearby(8, { names: ['assembling-machine-1'], limit: 1 });
  for (const [e, item] of [[turret, 'firearm-magazine'], [lab, 'automation-science-pack'], [assembler, 'automation-science-pack']] as const) {
    const r: any = await p.insertInto(e, item, 5);
    console.log(e.name, JSON.stringify(r));
    assert.deepEqual([r.ok, r.moved], [false, 0]);
  }
  assert.deepEqual(await have(), { gun: 0, bag: 20, packs: 60, ground: 0 });
  assert.equal((await p.self()).cursor, null);
});

test('timing: 20 and 50 inserts', async () => {
  const { turret, lab } = await setUp(`P.get_main_inventory().insert{name = 'firearm-magazine', count = 80} P.get_main_inventory().insert{name = 'automation-science-pack', count = 120}`);
  for (const [e, item, n] of [[turret, 'firearm-magazine', 20], [lab, 'automation-science-pack', 20], [lab, 'automation-science-pack', 50]] as const) {
    const t = Date.now();
    const r: any = await p.insertInto(e, item, n);
    console.log(e.name, n, JSON.stringify(r), `${Date.now() - t} ms`);
    assert.deepEqual([r.ok, r.moved], [true, n]);
  }
  assert.equal((await have()).ground, 0);
});
