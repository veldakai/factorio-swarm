// Unit: find_on_map and the read under it: sorting, limit and omitted count, the map gesture, and Lua that only reads.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { FIND, find } from '../../../rig/src/senses.ts';
import { Looks } from '../../../rig/src/looks.ts';
import { defaultTools, validateInput } from '../../src/tools.ts';
import { fakeHands } from './helpers.ts';

const thing = (x: number, status?: string) => ({ position: { x, y: 0 }, ...(status ? { status } : {}) });
/** A bridge that answers the search with these, and the tick. */
const bridge = (answer: unknown) => ({ raw: async (r: { code: string }) => ({ ok: true, result: JSON.stringify(r.code.includes('find_entities_filtered') || r.code.includes('prototypes.entity') ? answer : { tick: 5 }) }) }) as any;

test('the read sorts by distance from the player; no thing and no such name differ', async () => {
  const r = await find(bridge({ from: { x: 10, y: 0 }, total: 3, things: [thing(100), thing(12), thing(-5)] }), 'a', 'radar');
  assert.deepEqual(r!.things.map((t) => t.position.x), [12, -5, 100]);
  assert.deepEqual(await find(bridge({ from: { x: 0, y: 0 }, total: 0, things: {} }), 'a', 'radar'), { total: 0, things: [] });
  assert.equal(await find(bridge({ unknown: true }), 'a', 'reactor'), null);
});

test('the tool lists the first 30 by default or `limit`, and counts the rest', async () => {
  const things = Array.from({ length: 40 }, (_, i) => thing(i + 0.04, i ? undefined : 'working'));
  const { hands } = fakeHands({}, { find: async () => ({ ok: true, value: { total: 120, things }, tick: 1, ageTicks: 0, remembered: false }) });
  const tool = defaultTools().get('find_on_map')!;
  const all: any = await tool.run(hands, { name: 'radar' });
  assert.deepEqual([all.found, all.things.length, all.omitted], [120, 30, 90]);
  assert.deepEqual(all.things.slice(0, 2), [{ x: 0, y: 0, status: 'working' }, { x: 1, y: 0 }]);
  const two: any = await tool.run(hands, { name: 'radar', limit: 2 });
  assert.deepEqual([two.things.length, two.omitted], [2, 118]);
  assert.equal(((await tool.run(hands, { name: 'radar', limit: 0 })) as any).things.length, 30);
  assert.equal(validateInput(tool.input_schema, { name: 'radar' }), null);
});

test('the look opens the map, reads, closes, and remembers until something is built', async () => {
  const done: string[] = [];
  const p: any = {
    name: 'a', bridge: bridge({ from: { x: 0, y: 0 }, total: 1, things: [thing(3)] }),
    openMap: async () => (done.push('open'), { ok: true }), closeMap: async () => (done.push('close'), { ok: true }),
  };
  const looks = new Looks(p);
  assert.equal((await looks.find('radar') as any).remembered, false);
  assert.equal((await looks.find('radar') as any).remembered, true);
  assert.deepEqual(done, ['open', 'close']);
  looks.changed('around');
  assert.equal((await looks.find('radar') as any).remembered, false);
});

test('the Lua only reads, and only own things on charted chunks', () => {
  assert.doesNotMatch(FIND, /[.:](insert|destroy|die|teleport|create_\w+|set_\w+|print|chart|chart_all|order_\w+|clear\w*|remove\w*|mine\w*)\s*[({]/);
  assert.doesNotMatch(FIND, /\b(e|P|f|surf)\.\w+\s*=[^=]|storage\.|script\./);
  assert.match(FIND, /force = f\}/);
  assert.match(FIND, /is_chunk_charted/);
});

const noLua = spawnSync('lua', ['-v']).status === 0 ? false : 'no lua program';

/** Runs FIND in a real Lua on made-up entities: chunk 0 is visible, chunk 1 charted only, chunk 2 not charted. */
function onMap(xs: number[], limit: number): { total: number; things: string; charted: number; visible: number; status: number } {
  const world = `local asked = {charted = 0, visible = 0, status = 0}
local f = {
  is_chunk_charted = function(_, c) asked.charted = asked.charted + 1 return c[1] < 2 end,
  is_chunk_visible = function(_, c) asked.visible = asked.visible + 1 return c[1] == 0 end,
}
local list = {}
for _, x in ipairs{${xs.join(',')}} do
  list[#list+1] = setmetatable({position = {x = x, y = 0}}, {__index = function(_, k) if k == 'status' then asked.status = asked.status + 1 return 1 end end})
end
local surf = {find_entities_filtered = function() return list end}
prototypes = {entity = {radar = {}}}
defines = {entity_status = {working = 1}}
game = {get_player = function() return {physical_surface = surf, force = f, physical_position = {x = 0, y = 0}} end}
local A = {player = 'a', name = 'radar', limit = ${limit}}
helpers = {table_to_json = function(r)
  local o = {}
  for _, t in ipairs(r.things) do o[#o+1] = t.position.x .. ':' .. (t.status or '-') end
  return table.concat({r.total, #o > 0 and table.concat(o, ',') or 'none', asked.charted, asked.visible, asked.status}, ' ')
end}
`;
  const r = spawnSync('lua', ['-'], { input: `${world}\nprint((function()\n${FIND}\nend)())`, encoding: 'utf8', timeout: 10_000 });
  assert.equal(r.status, 0, r.stderr);
  const [total, things, charted, visible, status] = r.stdout.trim().split(' ');
  return { total: Number(total), things: things!, charted: Number(charted), visible: Number(visible), status: Number(status) };
}

test('a status only where the chunk is visible now, position only under fog, nothing uncharted', { skip: noLua }, () => {
  const r = onMap([70, 40, 5], 100);
  assert.deepEqual([r.total, r.things], [2, '5:working,40:-']);
  assert.equal(r.status, 1);
});

test('the chart is asked once per chunk, and the status only of the listed; the total counts all charted', { skip: noLua }, () => {
  const r = onMap([9, 1, 2, 3, 4, 5, 6, 7, 8, 33, 34, 65, 66], 3);
  assert.deepEqual([r.total, r.things], [11, '1:working,2:working,3:working']);
  assert.deepEqual([r.charted, r.visible, r.status], [3, 2, 3]);
});
