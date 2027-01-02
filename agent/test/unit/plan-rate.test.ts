// Unit: plan_rate against numbers worked out by hand from the game's data files (2.1.28).
import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultTools, validateInput } from '../../src/tools.ts';
import { LOOK_TOOLS } from '../../src/tool-work.ts';
import { fakeHands } from './helpers.ts';

const tool = defaultTools().get('plan_rate')!;
const plan = async (input: Record<string, unknown>): Promise<any> => {
  const { hands, calls } = fakeHands();
  const r = await tool.run(hands, input);
  assert.deepEqual(calls, [], 'no game read and no gesture');
  return r;
};

test('a read and a look; the optional fields may be left out; texts within their limits', () => {
  assert.equal(tool.effect, 'read');
  assert.ok(LOOK_TOOLS.has('plan_rate'));
  assert.equal(validateInput(tool.input_schema, { item: 'rail', per_minute: 30 }), null);
  assert.ok(tool.description.length < 500, String(tool.description.length));
});

// base/prototypes/recipe.lua: production-science-pack 21 s, 1 electric-furnace + 1 productivity-module + 30 rail -> 3;
// rail 0.5 s, stone + iron-stick + steel-plate -> 2; electric-furnace 5 s, 10 steel + 10 stone-brick + 5 advanced-circuit;
// productivity-module 15 s, 5 electronic + 5 advanced circuits. assembling-machine-3: crafting_speed 1.25 (entities.lua).
// 30/min: pack 10 crafts/min -> 10*21/60/1.25 = 2.8; rail 300 -> 150 crafts*0.5/60/1.25 = 1.0;
// furnace 10*5/60/1.25 = 0.667; module 10*15/60/1.25 = 2.0.
test('production science at 30 a minute, assembling machine 3, no modules', async () => {
  const r = await plan({ item: 'production-science-pack', per_minute: 30, machine: 'assembling-machine-3' });
  assert.deepEqual(r.steps, [
    '3x assembling-machine-3 (2.8) production-science-pack 30 (0.03) <- electric-furnace 10 (0.01), productivity-module 10 (0.01), rail 300 (0.33)',
    '1x assembling-machine-3 (0.67) electric-furnace 10 (0.01) <- steel-plate 100 (0.11), advanced-circuit 50 (0.06), stone-brick 100 (0.11)',
    '2x assembling-machine-3 (2) productivity-module 10 (0.01) <- advanced-circuit 50 (0.06), electronic-circuit 50 (0.06)',
    '1x assembling-machine-3 (1) rail 300 (0.33) <- stone 150 (0.17), iron-stick 150 (0.17), steel-plate 150 (0.17)',
  ]);
  assert.equal(r.not_expanded, 'steel-plate 250 (0.28), advanced-circuit 100 (0.11), stone-brick 100 (0.11), electronic-circuit 50 (0.06), iron-stick 150 (0.17)');
  assert.deepEqual(r.raw, ['stone 150 (0.17): 5x electric-mining-drill (5)']);
  assert.ok(r.assumed.some((a: string) => /research productivity .* not read/.test(a)));
  assert.ok(JSON.stringify(r).length < 1500, String(JSON.stringify(r).length));
});

// productivity-module-3: productivity 0.1, speed -0.15 (base/prototypes/item.lua), 4 slots: +40 %, speed 1.25*0.4 = 0.5.
// The pack allows productivity: 30/(3*1.4) = 7.143 crafts -> 7.143*21/60/0.5 = exactly 5. Rail does not: left out,
// 214.3 rail = 107.1 crafts*0.5/60/1.25 = 0.71.
test('productivity modules: fewer crafts, slower machines, none where the recipe takes none', async () => {
  const r = await plan({ item: 'production-science-pack', per_minute: 30, modules: 'productivity-module-3' });
  assert.match(r.steps[0], /^5x assembling-machine-3 \(5\) .*\+40% prod <- .*rail 214\.3 /);
  assert.match(r.steps.at(-1), /^1x assembling-machine-3 \(0\.71\) rail 214\.3 \(0\.24\) <- /);
  assert.match(r.assumed.join('|'), /productivity-module-3 in every slot, not in: .*rail/);
});

// space-age: metallurgic-science-pack 10 s in a foundry (speed 4, base productivity 0.5): 30/min = 20 crafts -> 0.83.
// tungsten-ore: mining_time 5, only big-mining-drill (speed 2.5) digs it: 30 a minute each.
test('a foundry brings its own productivity, and ore leaves are sized in big drills', async () => {
  const r = await plan({ item: 'metallurgic-science-pack', per_minute: 30 });
  assert.match(r.steps[0], /^1x foundry \(0\.83\) .*\+50% prod <- tungsten-carbide 60 .*tungsten-plate 40 .*molten-copper 4000 fluid/);
  assert.match(r.raw.join('|'), /tungsten-ore [\d.]+ \([\d.]+\): \d+x big-mining-drill/);
  assert.ok(JSON.stringify(r).length < 1500);
});

test('unknown item, machine and module are refused; a raw item is sized in drills', async () => {
  assert.deepEqual([(await plan({ item: 'unobtainium', per_minute: 1 })).ok, (await plan({ item: 'rail', per_minute: 1, machine: 'x' })).ok, (await plan({ item: 'rail', per_minute: 1, modules: 'x' })).ok], [false, false, false]);
  const ore = await plan({ item: 'iron-ore', per_minute: 60 });
  assert.deepEqual([ore.steps, ore.raw], [[], ['iron-ore 60 (0.07): 2x electric-mining-drill (2)']]);
});

test('every item at the default depth answers under 1500 characters', async () => {
  for (const item of ['fusion-reactor-equipment', 'rocket-silo', 'tesla-turret', 'big-mining-drill']) assert.ok(JSON.stringify(await plan({ item, per_minute: 60 })).length < 1500, item);
});

// base/prototypes/recipe.lua: uranium-processing and solid-fuel-from-light-oil; oxide-asteroid-crushing (space-age).
test('items with no recipe of their own name take the usual route; steam is not sized', async () => {
  const u = await plan({ item: 'uranium-235', per_minute: 1 });
  assert.match(u.steps[0], / uranium-235 1 .*<- uranium-ore /);
  assert.match(u.raw.join('|'), /uranium-ore .*, needs sulfuric-acid/);
  assert.match((await plan({ item: 'uranium-238', per_minute: 60 })).assumed.join('|'), /recipe uranium-processing/);
  assert.match((await plan({ item: 'ice', per_minute: 60 })).assumed.join('|'), /recipe oxide-asteroid-crushing/);
  const fuel = await plan({ item: 'rocket-fuel', per_minute: 30, depth: 4 });
  assert.match(fuel.assumed.join('|'), /solid-fuel-from-light-oil/);
  assert.doesNotMatch(JSON.stringify(fuel), /ammonia/);
  assert.deepEqual((await plan({ item: 'steam', per_minute: 60 })).steps, []);
});

// transport-belts.lua speeds * 480 = items a second on a belt: yellow lane 450 a minute, fast 900, turbo 1800.
test('the assumed assembler is flagged first, and the belt tiers are stated', async () => {
  const r = await plan({ item: 'rail', per_minute: 30 });
  assert.match(r.assumed[0], /^ASSUMED assembling-machine-3: .*assembling-machine-2 needs 1\.67x/);
  assert.match(r.assumed.join('|'), /yellow 450, fast 900, turbo 1800 a minute a lane/);
  const named = await plan({ item: 'rail', per_minute: 30, machine: 'assembling-machine-2' });
  assert.doesNotMatch(named.assumed.join('|'), /ASSUMED/);
});
