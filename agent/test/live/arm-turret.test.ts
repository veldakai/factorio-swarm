// Live: from a character with a pistol, craft firearm magazines (they land in the weapon's ammo slot) and arm two gun turrets with
// the tools only; set_recipe and feed_lab called from 30 tiles away walk first. Ground truth by RCON (fixtures and comparing only).
import '../../../rig/src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { connect, arena } from '../../../rig/test/live/fixture.ts';
import { Looks } from '../../../rig/src/looks.ts';
import { defaultTools } from '../../src/tools.ts';

const { p, truth, rcon } = await connect();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const clean = () => truth(`for _, e in ipairs(P.surface.find_entities_filtered{name = {'gun-turret', 'lab', 'assembling-machine-1'}, position = P.position, radius = 80}) do e.destroy() end return true`);
after(async () => { await p.releaseAll().catch(() => {}); await clean().catch(() => {}); p.close(); rcon.close(); });
const hands = Object.assign(p, { looks: new Looks(p) });
const run = (name: string, input: Record<string, unknown>) => defaultTools().get(name)!.run(hands as any, input) as Promise<any>;
const dist = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);

await arena(truth);
await clean();
// fixture: a pistol, empty ammo slots, 80 iron plates, two turrets a few tiles away
const turrets: { x: number; y: number }[] = await truth(`
  local c = P.character
  c.get_inventory(defines.inventory.character_ammo).clear()
  local g = c.get_inventory(defines.inventory.character_guns) g.clear() g.insert{name = 'pistol', count = 1}
  P.insert{name = 'iron-plate', count = 80}
  local out = {}
  for k = 1, 2 do
    local at = P.surface.find_non_colliding_position('gun-turret', {P.position.x + 5 * k, P.position.y - 4}, 10, 1)
    out[k] = P.surface.create_entity{name = 'gun-turret', position = at, force = P.force}.position
  end
  return out`);
await sleep(800);
const ammoIn = (t: { x: number; y: number }) => truth(`local e = P.surface.find_entities_filtered{name = 'gun-turret', position = {${t.x}, ${t.y}}, radius = 1}[1] return e.get_inventory(defines.inventory.turret_ammo).get_item_count('firearm-magazine')`);
const waitCrafted = async () => { for (let i = 0; i < 60; i++) { if (await truth('return P.crafting_queue_size') === 0) return; await sleep(1000); } throw new Error('crafting did not finish'); };

test('crafted magazines sit in the ammo slot and look_inventory shows them there', async () => {
  const c = await run('craft', { recipe: 'firearm-magazine', count: 10 });
  assert.equal(c.ok, true, JSON.stringify(c));
  await waitCrafted();
  assert.equal(await truth("return P.get_main_inventory().get_item_count('firearm-magazine')"), 0);
  const look = await run('look_inventory', { refresh: true });
  assert.equal(look.items['firearm-magazine'], undefined, JSON.stringify(look));
  assert.equal(look.ammo_slot['firearm-magazine'], 10, JSON.stringify(look));
  assert.deepEqual(look.guns, { pistol: 1 });
});

test('insert_into arms a turret from the ammo slot', async () => {
  const t0 = Date.now();
  const r = await run('insert_into', { name: 'gun-turret', x: turrets[0].x, y: turrets[0].y, item: 'firearm-magazine', count: 10 });
  assert.equal(r.ok, true, JSON.stringify(r));
  console.log(`turret 1 armed in ${((Date.now() - t0) / 1000).toFixed(1)} s: ${JSON.stringify(r)}`);
  assert.equal(r.moved, 10);
  assert.match(r.note, /ammo slot/);
  assert.ok((await ammoIn(turrets[0])) >= 10);
});

test('a second batch arms the second turret', async () => {
  const t0 = Date.now();
  const c = await run('craft', { recipe: 'firearm-magazine', count: 10 });
  assert.equal(c.ok, true, JSON.stringify(c));
  await waitCrafted();
  const r = await run('insert_into', { name: 'gun-turret', x: turrets[1].x, y: turrets[1].y, item: 'firearm-magazine', count: 10 });
  assert.equal(r.ok, true, JSON.stringify(r));
  console.log(`turret 2 crafted and armed in ${((Date.now() - t0) / 1000).toFixed(1)} s: ${JSON.stringify(r)}`);
  assert.ok((await ammoIn(turrets[1])) >= 10);
  assert.ok((await ammoIn(turrets[0])) >= 10);
});

test('with nothing anywhere the reason is plain', async () => {
  const r = await run('insert_into', { name: 'gun-turret', x: turrets[0].x, y: turrets[0].y, item: 'firearm-magazine', count: 10 });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'not in inventory');
});

test('set_recipe and feed_lab from 30 tiles away walk first', async () => {
  const far: { m: { x: number; y: number }; l: { x: number; y: number } } = await truth(`
    P.insert{name = 'automation-science-pack', count = 5}
    local s, b = P.surface, P.position
    local function put(n, dx, dy) local at = s.find_non_colliding_position(n, {b.x + dx, b.y + dy}, 10, 1) return s.create_entity{name = n, position = at, force = P.force}.position end
    return {m = put('assembling-machine-1', 30, 0), l = put('lab', -30, 0)}`);
  await sleep(1000);
  assert.ok(dist((await p.self()).position, far.m) > 25);
  const a = await run('set_recipe', { name: 'assembling-machine-1', x: far.m.x, y: far.m.y, recipe: 'iron-gear-wheel', reason: '' });
  assert.equal(a.ok, true, JSON.stringify(a));
  assert.ok(a.walked?.tiles > 15, JSON.stringify(a));
  const here = (await p.self()).position;
  assert.ok(dist(here, far.l) > 25, 'distance to the lab ' + dist(here, far.l));
  const f = await run('feed_lab', { name: 'lab', x: far.l.x, y: far.l.y, pack: 'automation-science-pack' });
  assert.equal(f.ok, true, JSON.stringify(f));
  assert.ok(f.walked?.tiles > 15, JSON.stringify(f));
  console.log('set_recipe walked ' + JSON.stringify(a.walked) + '; feed_lab walked ' + JSON.stringify(f.walked) + ' moved ' + f.moved);
});
