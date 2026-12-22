// Live: stacks between the bag and an iron chest, any number, in seconds; magazines into a turret; a stopped call. Server truth by RCON.
import '../../src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { connect, arena } from './fixture.ts';
import { stoppable } from '../../src/cancel.ts';

const { p, rcon, truth } = await connect();
after(async () => { await p.closeGui().catch(() => {}); await p.clearCursor().catch(() => {}); p.close(); rcon.close(); });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

await arena(truth);
const ents = await truth(`
  local s, x, y = P.surface, math.floor(P.position.x), math.floor(P.position.y)
  for _, e in ipairs(s.find_entities_filtered{position = P.position, radius = 12}) do if e.type ~= 'character' then e.destroy() end end
  local c = s.create_entity{name = 'iron-chest', position = {x - 2, y + 2}, force = P.force}
  local t = s.create_entity{name = 'gun-turret', position = {x + 4, y}, force = P.force}
  local function o(e) return {name = e.name, position = e.position} end
  return {chest = o(c), turret = o(t)}`);
const { chest, turret } = ents;
const at = (e: any) => `P.surface.find_entity('${e.name}', {${e.position.x}, ${e.position.y}})`;
await sleep(1500);

const setup = async (bag: number, inChest: number, item = 'copper-plate') => {
  await p.closeGui(); await p.clearCursor();
  await truth(`P.clear_cursor() P.get_main_inventory().clear() ${at(chest)}.get_inventory(1).clear() ${at(turret)}.get_inventory(1).clear()
    if ${bag} > 0 then P.get_main_inventory().insert{name = '${item}', count = ${bag}} end
    if ${inChest} > 0 then ${at(chest)}.insert{name = '${item}', count = ${inChest}} end return true`);
  await sleep(1000);
};
const counts = (item = 'copper-plate') => truth(`return {bag = P.get_main_inventory().get_item_count('${item}'), chest = ${at(chest)}.get_item_count('${item}'),
  turret = ${at(turret)}.get_item_count('${item}'), hand = P.cursor_stack.valid_for_read}`);
const timed = async (what: string, f: () => Promise<any>) => {
  const t = Date.now();
  const r = await f();
  const s = (Date.now() - t) / 1000;
  console.log(`TIME ${what}: ${s} s ${JSON.stringify(r)}`);
  await sleep(500);
  return { r, s };
};

for (const [n, bag] of [[1100, 3200], [3000, 3200], [49, 200], [51, 200]] as const) {
  test(`${n} plates into the chest`, async () => {
    await setup(bag, 0);
    const { r, s } = await timed(`insert ${n}`, () => p.insertInto(chest, 'copper-plate', n));
    assert.equal(r.moved, n, JSON.stringify(r));
    assert.deepEqual(await counts(), { bag: bag - n, chest: n, turret: 0, hand: false });
    assert.ok(s < 10, `${s} s`);
  });
}

for (const [n, held] of [[1100, 3200], [3000, 3200], [200, 3200], [1, 3200], [51, 130]] as const) {
  test(`${n} of ${held} plates out of the chest`, async () => {
    await setup(0, held);
    const { r, s } = await timed(`take ${n} of ${held}`, () => p.takeFrom(chest, 'copper-plate', { count: n }));
    assert.deepEqual(r.taken, { 'copper-plate': n }, JSON.stringify(r));
    assert.deepEqual(await counts(), { bag: n, chest: held - n, turret: 0, hand: false });
    assert.ok(s < 10, `${s} s`);
  });
}

test('20 magazines into the turret', async () => {
  await setup(50, 0, 'firearm-magazine');
  const { r, s } = await timed('turret 20', () => p.insertInto(turret, 'firearm-magazine', 20));
  const c = await counts('firearm-magazine');
  assert.equal(c.turret, r.moved, JSON.stringify([r, c]));
  assert.deepEqual([c.bag + c.turret, c.hand], [50, false]);
  assert.ok(s < 10, `${s} s`);
});

for (const dir of ['into', 'out of'] as const) {
  test(`stopped while moving ${dir} the chest: within a second, hand empty, the true number`, async () => {
    await setup(dir === 'into' ? 3200 : 0, dir === 'into' ? 0 : 3200);
    const ctl = new AbortController();
    let aborted = 0;
    const timer = setTimeout(() => { aborted = Date.now(); ctl.abort(); }, 700);
    const ran = await stoppable<any>(() => (dir === 'into' ? p.insertInto(chest, 'copper-plate', 3000) : p.takeFrom(chest, 'copper-plate', { count: 3000 })), { hands: p, limitMs: 60000, signals: [ctl.signal] });
    const r = ran.value;
    assert.ok(r, String(ran.error));
    clearTimeout(timer);
    const late = (Date.now() - aborted) / 1000;
    console.log(`TIME stop ${dir}: ${late} s after the abort ${JSON.stringify(r)}`);
    await sleep(700);
    const c = await counts();
    assert.ok(!r.ok && r.interrupted, JSON.stringify(r));
    assert.equal(dir === 'into' ? r.moved : r.taken['copper-plate'] ?? 0, dir === 'into' ? c.chest : c.bag);
    assert.deepEqual([c.bag + c.chest, c.hand], [3200, false]);
    assert.equal((await p.self()).opened, 'none');
    assert.ok(late < 1.5, `${late} s`);
  });
}

test('a full chest and a full bag end at once', async () => {
  await setup(200, 0);
  await truth(`local v = ${at(chest)}.get_inventory(1) for i = 1, #v do v[i].set_stack{name = 'stone', count = 50} end return true`);
  await sleep(700);
  const a = await timed('full chest', () => p.insertInto(chest, 'copper-plate', 100));
  assert.match(a.r.reason, /is full/);
  await setup(0, 500);
  await truth(`local v = P.get_main_inventory() for i = 1, #v do v[i].set_stack{name = 'stone', count = 50} end return true`);
  await sleep(700);
  const b = await timed('full bag', () => p.takeFrom(chest, 'copper-plate', { count: 100 }));
  assert.match(b.r.reason, /bag is full/);
  assert.ok(a.s < 4 && b.s < 4);
});
