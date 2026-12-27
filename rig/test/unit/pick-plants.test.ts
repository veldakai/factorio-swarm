// Yumako trees and jellystems (type plant) are picked by hand like trees, and how grown they are is said.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { Player, PLANT_FRUIT } from '../../src/player.ts';
import { gather, KINDS, type GatherHands } from '../../src/routines/gather.ts';
import { GROWN } from '../../src/senses.ts';

const RECT = { left_top: { x: -13, y: -8 }, right_bottom: { x: 13, y: 8 } };
const noLua = spawnSync('lua', ['-v']).status !== 0;

test('gather yumako-tree: count is the number of plants, the fruit is named, an ungrown one is said', async () => {
  let things = [{ x: 3, grown: 100 }, { x: 5, grown: 40 }, { x: 7, grown: 100 }];
  const asked: string[] = [];
  let ms = 0, inv = 0;
  const seen = <T>(value: T) => ({ ok: true, value, tick: 1, ageTicks: 0, remembered: false });
  const hands = {
    self: async () => ({ name: 'mira', position: { x: 0, y: 0 }, opened: 'none' }),
    call: async (req: { code: string }) => {
      const kinds = req.code.includes('mineable_properties');
      if (kinds) asked.push(req.code);
      return { ok: true, result: JSON.stringify(kinds ? { surface: 'gleba', kinds: [{ name: 'yumako-tree', time: 0.5, gives: ['yumako'], here: true }] } : { ok: true }) };
    },
    walkTo: async () => ({ ok: true }),
    releaseAll: async () => {},
    nearby: async () => things.map((t) => ({ name: 'yumako-tree', type: 'plant', position: { x: t.x, y: 0 }, minable: true, grown: t.grown, dist: t.x })),
    mine: async (t: { position: { x: number } }) => {
      things = things.filter((q) => q.x !== t.position.x);
      ms += 1000;
      const n = t.position.x === 5 ? 20 : 50;
      inv += n;
      return { ok: true, gained: { yumako: n } };
    },
    looks: { around: async () => seen({ rect: RECT, entities: [], resources: [] }), inventory: async () => seen([{ name: 'yumako', count: inv }]), map: async () => seen({ patches: [] }), changed: () => {} },
  };
  const r = await gather(hands as unknown as GatherHands, { resource: 'yumako-tree', count: 3, maxSeconds: 60, now: () => ms });
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual([r.gathered, r.gained, r.not_grown], [3, { yumako: 120 }, [{ x: 5, y: 0, grown: 40 }]]);
  assert.match(asked[0]!, /"type":"plant","gives":"yumako"/);
});

test('the kinds are read by the fruit: a jellystem, never an egg raft', { skip: noLua }, () => {
  const out = execFileSync('lua', ['-'], { encoding: 'utf8', timeout: 10_000, input: `
    local function e(name, item) return {name = name, mineable_properties = {minable = true, mining_time = 0.5, products = {{name = item}}}, autoplace_specification = {control = 'g'}} end
    local A = {player = 'mira', type = 'plant', gives = 'jellynut'}
    game = {get_player = function() return {surface = {planet = {name = 'gleba'}, map_gen_settings = {autoplace_controls = {g = {}}}}} end}
    prototypes = {get_entity_filtered = function(f) assert(f[1].type == 'plant') return {jellystem = e('jellystem', 'jellynut'), ['yumako-tree'] = e('yumako-tree', 'yumako')} end}
    helpers = {table_to_json = function(t) local o = {} for _, k in ipairs(t.kinds) do o[#o + 1] = k.name end return table.concat(o, ' ') end}
    print((function() ${KINDS} end)())` }).trim();
  assert.equal(out, 'jellystem');
});

test('how grown: percent of the growth time, 100 once grown, nothing for what is no plant', { skip: noLua }, () => {
  const out = execFileSync('lua', ['-'], { encoding: 'utf8', timeout: 10_000, input: `
    game = {tick = 1000}
    ${GROWN}
    local function p(at) return {type = 'plant', tick_grown = at, prototype = {growth_ticks = 400}} end
    print(grown(p(1300)), grown(p(1000)), grown(p(0)), grown({type = 'tree'}))` }).trim();
  assert.equal(out.replace(/\s+/g, ' ').replace(/\.0\b/g, ''), '25 100 100 nil');
});

test('mine takes a plant for a thing of the short reach: it walks within it, not to 10 tiles', async () => {
  const walks: number[] = [];
  const p: any = Object.create(Player.prototype);
  Object.assign(p, {
    self: async () => ({ reach: { reach: 10, resource: 2.7 }, opened: 'none', position: { x: 0, y: 0 }, inventory: [] }),
    nearby: async () => [{ name: 'jellystem', type: 'plant', position: { x: 20, y: 0 }, reachable: false, box: { left_top: { x: 19.5, y: -0.5 }, right_bottom: { x: 20.5, y: 0.5 } } }],
    walkTo: async (_to: unknown, tol: number) => { walks.push(tol); return { ok: true }; },
  });
  const r = await p.mine({ name: 'jellystem', position: { x: 20, y: 0 } });
  assert.deepEqual([r.ok, r.reason], [false, 'out of reach']);
  assert.ok(walks.length > 0 && walks.every((t) => t < 3), String(walks));
  assert.deepEqual(PLANT_FRUIT, { 'yumako-tree': 'yumako', jellystem: 'jellynut' });
});
