// Live: insert_into with a count into a fuel slot, again and again from several stacks, also after a call stopped in the middle.
import '../../src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { connect, arena } from './fixture.ts';
import { stoppable, Cancelled } from '../../src/cancel.ts';

const ctx = await connect();
const { p, truth } = ctx;
after(async () => { await p.releaseAll().catch(() => {}); await p.clearCursor().catch(() => {}); p.close(); ctx.rcon.close(); });
await ctx.rcon.lua('rcon.print(1)'); // the first command on a fresh server only warns about achievements
const home = await arena(truth);
const x = Math.floor(home.x) + 4, y = Math.floor(home.y);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const clear = `for _, e in ipairs(P.surface.find_entities_filtered{position = {${x}, ${y}}, radius = 8, name = {'boiler', 'stone-furnace'}}) do e.destroy() end`;
after(() => truth(`${clear} return true`).catch(() => {}));

async function setUp(name: string, stacks: number[], hand = 0) {
  await truth(`P.opened = nil P.clear_cursor() local m = P.get_main_inventory() m.clear() ${clear}
    P.surface.create_entity{name = '${name}', position = {${x}, ${y}}, force = P.force}
    ${stacks.map((n, i) => `m[${i + 1}].set_stack{name = 'coal', count = ${n}}`).join(' ')}
    ${hand ? `P.cursor_stack.set_stack{name = 'coal', count = ${hand}}` : ''} return true`);
  await sleep(800);
  const [e] = await p.nearby(8, { names: [name], limit: 1 });
  return e;
}
const state = () => truth(`local e = P.surface.find_entities_filtered{position = {${x}, ${y}}, radius = 2, name = {'boiler', 'stone-furnace'}}[1]
  local h = P.cursor_stack
  return {inside = e.get_fuel_inventory().get_item_count('coal'), bag = P.get_main_inventory().get_item_count('coal'), hand = h.valid_for_read and h.count or 0}`);
const empty = () => truth(`P.surface.find_entities_filtered{position = {${x}, ${y}}, radius = 2, name = {'boiler', 'stone-furnace'}}[1].get_fuel_inventory().clear() return true`);

async function insert(e: any, n: number, label: string) {
  const t = Date.now();
  const r: any = await p.insertInto(e, 'coal', n);
  const ms = Date.now() - t;
  console.log(label, ms, 'ms', JSON.stringify(r), JSON.stringify(await state()));
  return { r, ms };
}

for (const [name, stacks, hand] of [['boiler', [50, 50, 50, 50], 0], ['stone-furnace', [50, 50, 50, 50], 0], ['boiler', [25, 50, 50], 0], ['boiler', [50, 50], 30]] as const) {
  test(`${name}, stacks ${stacks}, hand ${hand}: 20 each time, quickly`, async () => {
    const e = await setUp(name, [...stacks], hand);
    for (let i = 0; i < 6; i++) {
      await empty();
      const have = (await state()).bag;
      if (have < 20) break;
      const { r, ms } = await insert(e, 20, `#${i}`);
      assert.ok(r.ok && r.moved >= 16 && r.moved <= 50 && ms < 5000, JSON.stringify(r) + ' ' + ms);
    }
  });
}

test('out of time: the half stack goes in as it is', async () => {
  const e = await setUp('boiler', [50, 50, 50, 50]);
  const r: any = await p.putInSlot(e, 'fuel', 1, { item: 'coal', n: 20, min: 16, until: 0 });
  await p.clearCursor();
  assert.deepEqual([r.ok, r.count, (await state()).inside, (await state()).hand], [true, 25, 25, 0], JSON.stringify(r));
});

for (const at of [300, 800, 1200, 1800]) {
  test(`a call stopped after ${at} ms leaves an empty hand; the next is quick`, async () => {
    const e = await setUp('boiler', [50, 50, 50, 50]);
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(new Cancelled('alarm')), at);
    const s = await stoppable(() => p.insertInto(e, 'coal', 20), { hands: p, limitMs: 20000, signals: [ctl.signal] });
    clearTimeout(timer);
    console.log('stopped', JSON.stringify(s.value), JSON.stringify(await state()));
    assert.equal((await state()).hand, 0);
    for (let i = 0; i < 3; i++) {
      await empty();
      const { r, ms } = await insert(e, 20, `after #${i}`);
      assert.ok(r.ok && r.moved >= 16 && ms < 5000, JSON.stringify(r) + ' ' + ms);
    }
  });
}
