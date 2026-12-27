// Unit: the Lua of the two shore reads, run by a real Lua against a made-up map (skipped where no lua program is there).
// Shallow water (a fluid, but walkable) is water, and water with no land beside it does not use up the scan.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { shoreSpots } from '../../src/build.ts';
import { readShoreAvoiding } from '../../src/shore.ts';
import type { Bridge } from '../../src/bridge.ts';

const noLua = spawnSync('lua', ['-v']).status === 0 ? false : 'no lua program';
const box = { left_top: { x: -40, y: -40 }, right_bottom: { x: 40, y: 40 } };

/** The code a read sends to the client. */
async function sent(run: (b: Bridge) => Promise<unknown>): Promise<string> {
  let code = '';
  await run({ raw: async (m: { code: string }) => { code ||= m.code; return { ok: true, result: '{"spots":[],"water":0}' }; } } as unknown as Bridge);
  return code;
}

/** A map of land with water from x = 10 on, all of one tile; the pump fits on land with water east of it. */
function onMap(code: string, tile: string, scan: number): { spots: number; water: number; first: string } {
  const world = `local function wetAt(x, y) return x >= 10 end
prototypes = {tile = {['${tile}'] = {fluid = 'water'}, grass = {}}}
local s = {
  find_tiles_filtered = function(f)
    assert(f.name[1] == '${tile}' and #f.name == 1)
    local out = {}
    for y = -40, 39 do for x = 10, 39 do out[#out+1] = {position = {x = x, y = y}} end end
    return out
  end,
  can_place_entity = function(e) return e.direction == 4 and not wetAt(math.floor(e.position[1]), 0) and wetAt(math.floor(e.position[1]) + 1, 0) end,
}
game = {get_player = function() return {surface = s, force = {is_chunk_charted = function() return true end}} end}
defines = {build_check_type = {manual = 1}}
helpers = {
  json_to_table = function() return {box = {left_top = {x = -40, y = -40}, right_bottom = {x = 40, y = 40}}, near = {x = 0, y = 0}, avoid = {}, avoid_r = 30, limit = 60, scan = ${scan}} end,
  table_to_json = function(r) return #r.spots .. ' ' .. r.water .. ' ' .. (r.spots[1] and r.spots[1].x .. ',' .. r.spots[1].y or '-') end,
}
`;
  const r = spawnSync('lua', ['-'], { input: `${world}\nprint((function()\n${code}\nend)())`, encoding: 'utf8', timeout: 20000 });
  assert.equal(r.status, 0, r.stderr);
  const [spots, water, first] = r.stdout.trim().split(' ');
  return { spots: Number(spots), water: Number(water), first: first! };
}

const reads: [string, (b: Bridge) => Promise<unknown>][] = [
  ['shoreSpots', (b) => shoreSpots(b, 'a', box, { x: 0, y: 0 })],
  ['readShoreAvoiding', (b) => readShoreAvoiding({ bridge: b, name: 'a' }, box, { x: 0, y: 0 }, [])],
];

for (const [name, run] of reads) {
  test(`${name}: a walkable tile with a fluid is water`, { skip: noLua }, async () => {
    const r = onMap(await sent(run), 'wetland-green-slime', 400);
    assert.equal(r.water, 30 * 80);
    assert.equal(r.first, '9.5,0.5');
    assert.ok(r.spots > 1);
  });
}

test('only water with land beside it counts towards the scan', { skip: noLua }, async () => {
  // the 3 nearest shore tiles give 3 spots, though hundreds of water tiles inside the lake are as near as the far end of the shore
  const code = (await sent(reads[0]![1]));
  assert.equal(onMap(code, 'water', 3).spots, 3);
});
