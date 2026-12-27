// Yumako trees and jellystems (type plant) are picked by hand like trees, and how grown they are is said.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { Player, PLANT_FRUIT } from '../../src/player.ts';
import { forgetNoTrees, gather, KINDS, type GatherHands } from '../../src/routines/gather.ts';
import { GROWN } from '../../src/senses.ts';

const RECT = { left_top: { x: -13, y: -8 }, right_bottom: { x: 13, y: 8 } };
const noLua = spawnSync('lua', ['-v']).status !== 0;

type Plant = { x: number; grown: number };
/** Gleba with a row of yumako trees; map: what the read of the charted chunks answers. */
function gleba(plants: Plant[], map: object[] = []) {
  forgetNoTrees();
  const st = { things: [...plants], asked: [] as string[], mined: [] as number[], options: [] as unknown[], walks: 0, ms: 0, inv: 0 };
  const seen = <T>(value: T) => ({ ok: true, value, tick: 1, ageTicks: 0, remembered: false });
  const hands = {
    self: async () => ({ name: 'mira', position: { x: 0, y: 0 }, opened: 'none', tick: 1 }),
    call: async (req: { code: string }) => {
      st.asked.push(req.code);
      const kinds = req.code.includes('mineable_properties');
      return { ok: true, result: JSON.stringify(kinds ? { surface: 'gleba', kinds: [{ name: 'yumako-tree', time: 0.5, gives: ['yumako'], here: true }] } : req.code.includes('is_chunk_charted') ? map : { ok: true }) };
    },
    walkTo: async () => { st.walks++; st.ms += 1000; return { ok: true }; },
    releaseAll: async () => {},
    nearby: async () => st.things.map((t) => ({ name: 'yumako-tree', type: 'plant', position: { x: t.x, y: 0 }, minable: true, grown: t.grown, dist: Math.abs(t.x) })).sort((a, b) => a.dist - b.dist),
    mine: async (t: { position: { x: number } }, _ms: number, _want: number, o: unknown) => {
      st.things = st.things.filter((q) => q.x !== t.position.x);
      st.mined.push(t.position.x);
      st.options.push(o);
      st.ms += 1000;
      st.inv += 50;
      return { ok: true, gained: { yumako: 50 } };
    },
    looks: { around: async () => seen({ rect: RECT, entities: [], resources: [] }), inventory: async () => seen([{ name: 'yumako', count: st.inv }]), map: async () => seen({ patches: [] }), changed: () => {} },
  };
  const run = (count: number) => gather(hands as unknown as GatherHands, { resource: 'yumako-tree', count, maxSeconds: 60, now: () => st.ms });
  return { st, run, hands };
}

test('gather yumako-tree: count is the number of plants, the fruit is named', async () => {
  const w = gleba([{ x: 3, grown: 100 }, { x: 5, grown: 100 }]);
  const r = await w.run(2);
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual([r.gathered, r.gained, r.tiles], [2, { yumako: 100 }, 2]);
  assert.match(w.st.asked[0]!, /"type":"plant","gives":"yumako"/);
  assert.deepEqual(w.st.options, [{ alike: true }, { alike: true }]);
});

test('gather never mines a young plant, not when it stands nearer: 99 percent is young, 100 is grown', async () => {
  const w = gleba([{ x: 1, grown: 40 }, { x: 2, grown: 99 }, { x: 5, grown: 100 }, { x: 7, grown: 100 }]);
  const r = await w.run(2);
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual(w.st.mined, [5, 7]);
  assert.equal(r.not_grown, undefined, 'all that was asked for came');
});

test('only young plants left: it says so with the most grown one, and does not search on foot', async () => {
  const none = gleba([{ x: 1, grown: 40 }, { x: 2, grown: 84 }], [{ n: 0, young: 6 }]);
  const r = await none.run(2);
  assert.equal(r.ok, false);
  assert.equal((r as { reason: string }).reason, 'no grown yumako-tree near here: 6 seen, none fully grown (the most grown 84 percent, at 2, 0). They are left to grow: gather again later, or walk_to other ones');
  assert.deepEqual([r.not_grown, none.st.mined, none.st.walks], [[{ x: 2, y: 0, grown: 84 }, { x: 1, y: 0, grown: 40 }], [], 0]);
  const some = gleba([{ x: 1, grown: 40 }, { x: 3, grown: 100 }], [{ n: 0, young: 1 }]);
  const s = await some.run(2);
  assert.deepEqual([s.gathered, some.st.mined], [1, [3]]);
  assert.match((s as { reason: string }).reason, /^no more grown yumako-tree near here: 1 seen/);
});

test('a plant tried in vain is the reason, not "none in view" or "none fully grown", and a repeat tries again', async () => {
  for (const [plants, map] of [[[{ x: 3, grown: 100 }], []], [[{ x: 3, grown: 100 }, { x: 5, grown: 40 }], [{ n: 0, young: 1 }]]] as [Plant[], object[]][]) {
    const w = gleba(plants, map);
    let tries = 0;
    const mine = w.hands.mine;
    w.hands.mine = async () => { tries++; w.st.ms += 1000; return { ok: false, reason: 'inventory did not open' } as never; };
    const r = await w.run(2) as { ok: boolean; reason: string };
    assert.equal(r.ok, false);
    assert.match(r.reason, /^no yumako-tree mined: yumako-tree at 3, 0 could not be mined: inventory did not open\. Call gather again/);
    assert.ok(tries > 0);
    w.hands.mine = mine;
    const again = await w.run(1);
    assert.ok(again.ok, JSON.stringify(again)); // not refused for two minutes
  }
});

/** Runs a query the routine sent in plain Lua, A given as a Lua table, on a stand-in for the game. */
const inLua = (code: string, A: string, game: string) => execFileSync('lua', ['-'], { encoding: 'utf8', timeout: 10_000, input: `
    local function show(v) if type(v) ~= 'table' then return tostring(v) end local k, o = {}, {} for n in pairs(v) do k[#k + 1] = n end table.sort(k) for _, n in ipairs(k) do o[#o + 1] = n .. '=' .. show(v[n]) end return '{' .. table.concat(o, ' ') .. '}' end
    helpers = {json_to_table = function() return ${A} end, table_to_json = show}
    ${game}
    print((function() ${code} end)())` }).trim().replace(/\.0\b/g, '');

test('the map read leaves young plants out of the groups and counts them', { skip: noLua }, async () => {
  const w = gleba([]);
  await w.run(1);
  const code = w.st.asked.find((c) => c.includes('is_chunk_charted'))!;
  const out = inLua(code, "{player = 'mira', x = 0, y = 0, r = 1, names = {'yumako-tree'}}", `
    local function p(x, at) return {type = 'plant', position = {x = x, y = 1}, tick_grown = at, prototype = {growth_ticks = 400}} end
    local s = {find_entities_filtered = function(f) local x = f.area[1][1] if f.area[1][2] ~= 0 then return {} end return x == 0 and {p(1, 1100), p(9, 900)} or {p(-3, 1100)} end}
    game = {tick = 1000, get_player = function() return {surface = s, force = {is_chunk_charted = function() return true end}} end}`);
  assert.equal(out, '{1={n=0 young=1} 2={n=1 x=9 y=1 young=1}}');
});

test('room in the bag is read from the slots, never asked of the game: a fruit there throws the client out', { skip: noLua }, async () => {
  const w = gleba([{ x: 3, grown: 100 }]);
  await w.run(1);
  const code = w.st.asked.find((c) => c.includes('get_main_inventory'))!;
  assert.ok(w.st.asked.every((c) => !/can_insert|get_insertable_count/.test(c)));
  const room = (slots: string, hand = 'nil', filter = 'nil') => inLua(code, "{player = 'mira', items = {'yumako'}}", `
    local function s(name, count, q) return {valid_for_read = name ~= nil, name = name, count = count, quality = {name = q or 'normal'}} end
    local inv = ${slots} inv.index = 1 inv.get_filter = function() return ${filter} end
    prototypes = {item = {yumako = {stack_size = 50}}}
    game = {get_player = function() return {hand_location = ${hand}, get_main_inventory = function() return inv end} end}`);
  assert.equal(room("{s('coal', 50), s()}"), '{ok=true}');
  assert.equal(room("{s('coal', 50), s('yumako', 49)}"), '{ok=true}');
  assert.equal(room("{s('coal', 50), s('yumako', 50)}"), '{ok=false}');
  assert.equal(room("{s('yumako', 10, 'rare')}"), '{ok=false}');
  assert.equal(room('{s()}', '{inventory = 1, slot = 1}'), '{ok=false}', 'the slot kept for the stack in the hand');
  assert.equal(room('{s()}', 'nil', "{name = 'coal'}"), '{ok=false}', 'a slot kept for another item');
});

/** Two plants of which the cursor always meets the second (late: only while the button is down); mine() gets the first. */
function covered(other: { name?: string; grown: number }, late = false) {
  const at = (x: number) => ({ x, y: 0 });
  const plants = [{ name: 'yumako-tree', x: 1, grown: 100 }, { name: 'yumako-tree', x: 2, ...other }];
  const st = { standing: new Set(plants), down: false, held: 0, presses: 0 };
  const top = () => (late && !st.down && st.standing.size === 2 ? plants[0]! : st.standing.has(plants[1]!) ? plants[1]! : null);
  const p: any = Object.create(Player.prototype);
  Object.assign(p, {
    stopped: () => undefined,
    self: async () => {
      if (st.down && ++st.held > 2 && top()) st.standing.delete(plants[1]!);
      const s = top();
      return { reach: { reach: 10, resource: 2.7 }, opened: 'none', position: at(0), mining: { mining: st.down }, selected: s && { name: s.name, type: 'plant', position: at(s.x) }, inventory: st.standing.size === 2 ? [] : [{ name: 'yumako', count: 50 }] };
    },
    nearby: async (r: number, o: { center: { x: number }; names?: string[] }) => [...st.standing].filter((t) => Math.abs(t.x - o.center.x) <= r && (!o.names || o.names.includes(t.name)))
      .map((t) => ({ name: t.name, type: 'plant', position: at(t.x), grown: t.grown, reachable: true, minable: true, box: { left_top: at(t.x), right_bottom: at(t.x) } })),
    select: async () => (late ? { ok: true, screen: at(0), at: at(1) } : { ok: false, reason: 'not selectable', selected: null }),
    hover: async () => { const s = top(); return { ok: true, screen: at(0), selected: s && { name: s.name, type: 'plant', position: at(s.x) } }; },
    aim: async () => ({ ok: true, screen: at(0) }),
    view: async () => ({}),
    toScreen: () => at(0),
    moveMouse: async () => {},
    call: async (r: { down: boolean }) => { st.down = r.down; st.held = 0; if (r.down) st.presses++; },
    letGo: async () => { st.down = false; },
  });
  return { p, st };
}

test('mine, alike: a grown plant of the same name over the target is mined instead, and said', async () => {
  const w = covered({ grown: 100 });
  const r = await w.p.mine({ name: 'yumako-tree', position: { x: 1, y: 0 } }, 5000, Infinity, { alike: true });
  assert.deepEqual([r.ok, r.gained, r.instead, r.also_mined], [true, { yumako: 50 }, { x: 2, y: 0 }, undefined], JSON.stringify(r));
  assert.deepEqual([[...w.st.standing].map((t) => t.x), w.st.down], [[1], false]);
});

test('mine, alike: the cursor meets another plant only once the button is down: a grown one is mined in one press, a young one never', async () => {
  const w = covered({ grown: 100 }, true);
  const r = await w.p.mine({ name: 'yumako-tree', position: { x: 1, y: 0 } }, 5000, Infinity, { alike: true });
  assert.deepEqual([r.ok, r.instead, w.st.presses, w.st.down], [true, { x: 2, y: 0 }, 1, false], JSON.stringify(r));
  const y = covered({ grown: 99 }, true);
  const no = await y.p.mine({ name: 'yumako-tree', position: { x: 1, y: 0 } }, 5000, Infinity, { alike: true });
  assert.deepEqual([no.ok, y.st.standing.size, y.st.down], [false, 2, false], JSON.stringify(no));
  assert.match(no.reason, /is under the cursor instead of yumako-tree/);
});

test('mine: a young plant, another name, or no leave to take another over the target: nothing is pressed', async () => {
  for (const [other, o] of [[{ grown: 99 }, { alike: true }], [{ name: 'jellystem', grown: 100 }, { alike: true }], [{ grown: 100 }, undefined]] as const) {
    const w = covered(other);
    const r = await w.p.mine({ name: 'yumako-tree', position: { x: 1, y: 0 } }, 5000, Infinity, o);
    assert.deepEqual([r.ok, r.reason, w.st.presses, w.st.standing.size], [false, 'not selectable', 0, 2]);
  }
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
