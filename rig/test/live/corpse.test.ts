// Live: the body of a dead player. One item out of any slot, everything in one call, what stays when the bag is too full, a body
// beside a second one, a window that scrolls, and what the hover panel says. After each part the server asks for a full checksum
// (game.force_crc). RCON is for the fixture, the server's truth and the checksum only.
import '../../src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { connect, env } from './fixture.ts';
import { Looks } from '../../src/looks.ts';
import type { Pos } from '../../src/senses.ts';

const { p, rcon, truth } = await connect();
const NAME = 'character-corpse';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const logs = [path.join(path.dirname(env.sock), 'factorio-current.log'), env.serverLog], from = logs.map((f) => fs.statSync(f).size);
async function noDesync(): Promise<void> {
  await truth('game.force_crc() return true');
  await sleep(4000);
  assert.deepEqual(logs.flatMap((f, i) => fs.readFileSync(f).subarray(from[i]).toString('utf8').split('\n').filter((l) => /desync/i.test(l))), []);
  assert.ok((await truth('return P.connected')) && (await p.self()).tick > 0, 'still in the game');
}
type Body = { at: Pos; items: [string, number][] };
const bodies = (): Promise<Body[]> => truth(`local out = {} for _, e in ipairs(P.surface.find_entities_filtered{name = '${NAME}'}) do
  local l = {} local v = e.get_inventory(1) for i = 1, #v do if v[i].valid_for_read then l[#l + 1] = {v[i].name, v[i].count} end end out[#out + 1] = {at = e.position, items = l} end return #out > 0 and out or nil`).then((l) => l ?? []);
const bag = (): Promise<Record<string, number>> => truth('local c = {} for _, s in pairs(P.get_main_inventory().get_contents()) do c[s.name] = (c[s.name] or 0) + s.count end return c');
const total = (l: [string, number][]) => { const o: Record<string, number> = {}; for (const [n, c] of l) o[n] = (o[n] ?? 0) + c; return o; };

/** A character dies with n slots used, the last `belts` of them full stacks of transport-belt; the next one stands 3 tiles off with an empty bag. */
async function die(n: number, belts = 0, x = 20, keep = false): Promise<Body> {
  await truth(`P.opened = nil P.clear_cursor() P.get_main_inventory().clear() -- a smaller bag would drop the rest on the ground
    if not ${keep} then for _, e in ipairs(P.surface.find_entities_filtered{name = '${NAME}'}) do e.destroy() end end
    for _, e in ipairs(P.surface.find_entities_filtered{position = {20, 20}, radius = 8, type = {'simple-entity', 'tree', 'item-entity'}}) do e.destroy() end
    P.character_inventory_slots_bonus = ${Math.max(0, n - 80)} P.teleport({${x}, 20})
    local m, k = P.get_main_inventory(), 0 m.clear()
    for _, i in ipairs{defines.inventory.character_guns, defines.inventory.character_ammo, defines.inventory.character_armor} do P.character.get_inventory(i).clear() end
    for name, it in pairs(prototypes.item) do
      if k == ${n - belts} then break end
      if not it.hidden and not it.parameter and name ~= 'transport-belt' and not it.spoil_result and (it.type == 'item' or it.type == 'item-with-entity-data' or it.type == 'tool' or it.type == 'module' or it.type == 'capsule') then k = k + 1 m[k].set_stack{name = name, count = it.stack_size} end
    end
    while k < ${n} do k = k + 1 if not m[k].valid_for_read then m[k].set_stack{name = 'transport-belt', count = 100} end end return true`);
  await sleep(1000);
  await truth('P.character.die() P.ticks_to_respawn = 0 return true');
  await sleep(1000);
  await p.until(() => p.life(), (l) => l.alive, 20_000);
  assert.ok((await p.ready(30_000)).ok);
  await truth(`P.get_main_inventory().clear() P.character_inventory_slots_bonus = 0 P.character.get_inventory(defines.inventory.character_guns).clear() P.character.get_inventory(defines.inventory.character_ammo).clear() P.teleport({${x}, 23}) return true`);
  await sleep(700);
  return (await bodies()).find((b) => Math.abs(b.at.x - x) < 0.5)!;
}
const leaveFree = async (n: number) => { await truth(`local m = P.get_main_inventory() for i = 1, #m - ${n} do m[i].set_stack{name = 'wood', count = 100} end return true`); await sleep(500); };
after(async () => { await truth(`P.get_main_inventory().clear() P.character_inventory_slots_bonus = 0 for _, e in ipairs(P.surface.find_entities_filtered{name = '${NAME}'}) do e.destroy() end return true`).catch(() => {}); p.close(); rcon.close(); });

for (const [n, belts] of [[1, 1], [12, 3], [40, 20], [90, 10], [230, 30]] as const) {
  test(`a body with ${n} used slots: the panel, one item, the last slot, a count, then everything`, { timeout: 120_000 }, async () => {
    const b = await die(n, belts), e = { name: NAME, position: b.at };
    assert.equal(b.items.length, n);
    const l = await new Looks(p).at(e, { refresh: true });
    assert.ok(l.ok, JSON.stringify(l));
    assert.equal(l.value.slots, n);
    assert.deepEqual(total(l.value.contents!.map((i) => [i.name, i.count])), total(b.items));
    let got: Record<string, number> = {};
    if (n > 1) {
      const others = b.items.filter(([i]) => i !== 'transport-belt'), item = others.at(-1)![0];
      const one = await p.takeFrom(e, item);
      assert.ok(one.ok, JSON.stringify(one));
      got = { [item]: total(b.items)[item]! };
      assert.deepEqual(await bag(), got);
      const count = await p.takeFrom(e, 'transport-belt', { count: 130 });
      assert.ok(count.ok, JSON.stringify(count));
      got['transport-belt'] = 130;
      assert.deepEqual(await bag(), got);
      const [last, k] = (await bodies())[0]!.items.at(-1)!;
      const some = Math.min(10, k); // asteroid chunks do not stack
      const end = await p.takeFrom(e, last, { count: some });
      assert.ok(end.ok, last + ' ' + k + JSON.stringify(end));
      got[last] = (got[last] ?? 0) + some;
      assert.deepEqual(await bag(), got);
    }
    await truth('P.get_main_inventory().clear() return true');
    if (n > 80) await truth(`P.character_inventory_slots_bonus = ${n - 80} return true`);
    await sleep(500);
    const rest = total((await bodies())[0]!.items), t0 = Date.now();
    const all = await p.takeFrom(e);
    console.log(`${n} slots: everything in ${Date.now() - t0} ms`);
    assert.ok(all.ok, JSON.stringify(all));
    assert.deepEqual([all.taken, all.left], [rest, undefined]);
    assert.deepEqual(await bag(), rest);
    assert.deepEqual(await bodies(), []);
    await noDesync();
  });
}

test('a bag almost full: what fits comes out, left says the rest; a full bag says so at once', { timeout: 120_000 }, async () => {
  const b = await die(40, 20), e = { name: NAME, position: b.at };
  await leaveFree(10);
  const r = await p.takeFrom(e);
  assert.ok(r.ok, JSON.stringify(r));
  const stays = (await bodies())[0]!.items;
  assert.equal(stays.length, 30);
  assert.equal(r.left!.slots, 30);
  assert.equal(Object.values(r.taken).reduce((s, c) => s + c, 0), Object.values(total(b.items)).reduce((s, c) => s + c, 0) - stays.reduce((s, [, c]) => s + c, 0));
  assert.match(r.why!, /bag is full/);
  for (const f of [() => p.takeFrom(e), () => p.mine(e)]) {
    const t0 = Date.now(), full = await f();
    assert.ok(!full.ok && Date.now() - t0 < 3000);
    assert.match(full.reason, /bag is full/);
    assert.equal((full as { left?: { slots: number } }).left!.slots, 30);
  }
  await truth('P.get_main_inventory()[1].clear() return true');
  await sleep(500);
  const m = await p.mine(e);
  assert.ok(m.ok && m.left!.slots === 29, JSON.stringify(m));
  await noDesync();
});

test('a body beside a second one: only the one named is emptied', { timeout: 120_000 }, async () => {
  const a = await die(12, 3), b = await die(5, 2, 21, true);
  const r = await p.takeFrom({ name: NAME, position: a.at });
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual(r.taken, total(a.items));
  assert.deepEqual(await bodies(), [b]);
  await noDesync();
});
