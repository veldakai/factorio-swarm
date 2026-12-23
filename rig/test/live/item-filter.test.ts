// Live: the item filter of an inserter and a splitter, set and cleared by mouse, compared with the server's truth.
import '../../src/live-guard.ts';
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { arena, connect } from './fixture.ts';
import { filterText, setItemFilter } from '../../src/item-filter.ts';
import * as senses from '../../src/senses.ts';
import type { Pos } from '../../src/senses.ts';

const { p, truth } = await connect();
for (let i = 0; i < 3; i++) { try { await truth('return true'); break; } catch { await new Promise((r) => setTimeout(r, 500)); } } // the first RCON command on a fresh server can fail once
/** A fresh map has unlocked neither long-handed inserters nor solid fuel, and the selection window shows only what is unlocked. */
const TECHS = ['automation', 'oil-processing', 'advanced-oil-processing'];
const had: Record<string, boolean> = await truth(`local r = {} for _, n in ipairs{'${TECHS.join("', '")}'} do local t = P.force.technologies[n] r[n] = t.researched t.researched = true end return r`);
let places: Record<string, Pos> = {};
/** Takes the machines of this test away again, at the end and before a new start. */
const clear = () => truth(`for _, e in ipairs(P.surface.find_entities_filtered{position = P.position, radius = 14, force = P.force, type = {'inserter', 'splitter'}}) do e.destroy() end return 1`);
const quality = (on: boolean) => truth(`P.force.technologies['quality-module'].researched = ${on} return 1`);
const setup = async () => {
  await arena(truth);
  await clear();
  places = await truth(`
    local s, x, y, out = P.surface, math.floor(P.position.x), math.floor(P.position.y), {}
    for _, e in ipairs(s.find_entities_filtered{area = {{x - 7, y - 5}, {x + 7, y + 5}}}) do if e.type ~= 'character' and e.type ~= 'resource' then e.destroy() end end
    for n, at in pairs{inserter = {x + 3.5, y + 0.5}, ['burner-inserter'] = {x + 3.5, y + 3.5}, splitter = {x - 3, y + 0.5}} do
      out[n] = s.create_entity{name = n, position = at, force = P.force, direction = defines.direction.north}.position
    end
    return out`);
  assert.ok((await p.until(() => p.nearby(8, { types: ['inserter', 'splitter'] }), (l) => l.length === 3, 5000)).held);
};
const at = (name: string) => ({ name, position: places[name] });
const real = (name: string) => truth(`
  local e = P.surface.find_entity('${name}', {${places[name].x}, ${places[name].y}})
  if e.type == 'splitter' then return {item = e.splitter_filter and e.splitter_filter.name or '-', out = e.splitter_output_priority, inp = e.splitter_input_priority} end
  local l = {}
  for i = 1, e.filter_slot_count do local f = e.get_filter(i) if f then l[#l + 1] = f.name end end
  return {on = e.use_filters, mode = e.inserter_filter_mode, items = table.concat(l, ',')}`);
const shut = async () => assert.equal((await p.self()).opened, 'none');
/** What the hover panel's entity shows in alt mode. */
const icons = async (name: string) => {
  await p.ensureAltMode();
  assert.ok((await p.hover(places[name])).ok);
  const h = await senses.hovered(p.bridge, p.name);
  assert.equal(h?.name, name);
  return h!.filter && filterText(h!.type, h!.filter, true);
};
after(async () => { await clear().catch(() => {}); await quality(true).catch(() => {}); await truth(`for n, on in pairs(helpers.json_to_table('${JSON.stringify(had)}')) do P.force.technologies[n].researched = on end return 1`).catch(() => {}); setTimeout(() => process.exit(), 200).unref(); });

for (const unlocked of [false, true]) test(`an inserter and a splitter, quality ${unlocked ? 'unlocked (its window has a confirm button)' : 'not unlocked'}`, { timeout: 180_000 }, async () => {
  await quality(unlocked);
  await setup();
  assert.equal(await icons('inserter'), undefined);
  // whitelist of items in three tabs of the selection window
  let r = await setItemFilter(p, at('inserter'), { items: ['coal', 'iron-plate', 'long-handed-inserter'], mode: 'whitelist' });
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.filter, 'takes only coal, iron-plate, long-handed-inserter');
  assert.deepEqual(await real('inserter'), { on: true, mode: 'whitelist', items: 'coal,iron-plate,long-handed-inserter' });
  await shut();
  assert.equal(await icons('inserter'), r.filter);
  // another set: what stays is not clicked again, the rest goes; blacklist
  r = await setItemFilter(p, at('inserter'), { items: ['iron-plate', 'solid-fuel', 'copper-plate', 'stone', 'iron-gear-wheel'], mode: 'blacklist' });
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal((await real('inserter')).mode, 'blacklist');
  assert.deepEqual((await real('inserter')).items.split(',').sort(), ['copper-plate', 'iron-gear-wheel', 'iron-plate', 'solid-fuel', 'stone']);
  assert.match((await icons('inserter'))!, /^takes all but ([a-z-]+, ){3}[a-z-]+ \(only 4 icons show/);
  r = await setItemFilter(p, at('inserter'), { items: [] });
  assert.deepEqual(r.ok && r.filter, 'none');
  assert.deepEqual(await real('inserter'), { on: false, mode: 'blacklist', items: '' });
  assert.equal(await icons('inserter'), undefined);
  // a burner inserter's window has a fuel slot above the filter
  r = await setItemFilter(p, at('burner-inserter'), { items: ['coal'] });
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual(await real('burner-inserter'), { on: true, mode: 'whitelist', items: 'coal' });

  r = await setItemFilter(p, at('splitter'), { items: ['coal'], side: 'right' });
  assert.equal(r.ok && r.filter, 'coal goes to the right output, all else to the left', JSON.stringify(r));
  assert.deepEqual(await real('splitter'), { item: 'coal', out: 'right', inp: 'none' });
  assert.equal(await icons('splitter'), r.ok && r.filter);
  r = await setItemFilter(p, at('splitter'), { items: ['iron-ore'] }); // the side stays
  assert.deepEqual(await real('splitter'), { item: 'iron-ore', out: 'right', inp: 'none' }, JSON.stringify(r));
  r = await setItemFilter(p, at('splitter'), { items: [], side: 'left' });
  assert.deepEqual(await real('splitter'), { item: '-', out: 'left', inp: 'none' }, JSON.stringify(r));
  r = await setItemFilter(p, at('splitter'), { items: [] });
  assert.equal(r.ok && r.filter, 'none');
  assert.deepEqual(await real('splitter'), { item: '-', out: 'none', inp: 'none' });
  await shut();
});

test('refusals click nothing, and a stop in the selection window leaves no window open', { timeout: 90_000 }, async () => {
  await setup();
  for (const [name, wish, why] of [
    ['inserter', { items: ['no-such-item'] }, /no such item: no-such-item/],
    ['inserter', { items: ['coal', 'stone', 'wood', 'iron-ore', 'copper-ore', 'iron-plate'] }, /at most 5 items/],
    ['splitter', { items: ['coal', 'stone'] }, /at most 1 item:/],
  ] as const) {
    const r = await setItemFilter(p, at(name), { items: [...wish.items] });
    assert.match(r.ok ? '' : r.reason, why);
    await shut();
  }
  assert.equal((await real('inserter')).items, '');
  const broken = new Proxy(p, { get: (t, k) => { if (k === 'type') return async (s: string) => { await t.type(s); throw new Error('stopped here'); }; const v = Reflect.get(t, k, t); return typeof v === 'function' ? v.bind(t) : v; } });
  const r = await setItemFilter(broken, at('inserter'), { items: ['coal'] });
  assert.deepEqual([r.ok, r.ok ? '' : r.reason], [false, 'stopped here']);
  await shut();
  assert.equal(await icons('inserter'), undefined); // and nothing covers the entity
});
