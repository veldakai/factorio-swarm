// Unit: the production calculator against the dumped game data (data/gamedata.json).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { plan, gap, techCost, formatPlan, CalcError } from '../../src/calc.ts';
import { rateRequires } from '../../../agent/src/goals.ts';
import { loadGameData, energy, reduce } from '../../src/gamedata.ts';

const d = loadGameData();
const tiny = { fluid: { steam: { heat_capacity: '0.2kJ' } }, generator: { 'steam-engine': { fluid_usage_per_tick: 0.5 } }, boiler: { boiler: { energy_consumption: '1.8MW', target_temperature: 165 } }, 'offshore-pump': { 'offshore-pump': { pumping_speed: 20 } } };
const close = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9 * Math.max(1, Math.abs(b)), `${a} != ${b}`);
const step = (p: ReturnType<typeof plan>, r: string) => p.steps.find((s) => s.recipe === r)!;

test('energy strings', () => {
  assert.equal(energy('1.8MW'), 1.8e6);
  assert.equal(energy('75kW'), 75e3);
  assert.equal(energy('4MJ'), 4e6);
});

test('red science: machine count follows from recipe time and speed', () => {
  const r = d.recipes['automation-science-pack']!;
  for (const [preset, asm] of [['burner', 'assembling-machine-1'], ['basic', 'assembling-machine-2']] as const) {
    const p = plan(d, { 'automation-science-pack': 60 }, { machines: preset });
    const s = step(p, 'automation-science-pack');
    assert.equal(s.machine, asm);
    close(s.machinesExact, (r.time / d.machines[asm]!.speed)); // 1 pack per second
    assert.equal(s.machines, Math.ceil(s.machinesExact));
  }
  // At speed 1 it is 5 assemblers and half a gear assembler per pack per second.
  const p = plan(d, { 'automation-science-pack': 60 }, { machines: 'burner' });
  close(step(p, 'iron-gear-wheel').machinesExact / step(p, 'automation-science-pack').machinesExact, d.recipes['iron-gear-wheel']!.time / r.time);
});

test('stone furnace and plates', () => {
  const p = plan(d, { 'iron-plate': 60 }, { machines: 'burner' });
  const s = step(p, 'iron-plate');
  assert.equal(s.machine, 'stone-furnace');
  close(s.machinesExact, 60 / (60 / d.recipes['iron-plate']!.time)); // plates per furnace per minute
  close(p.raw['iron-ore']!, 60);
});

test('3 copper cable assemblers to 2 green circuit assemblers', () => {
  const p = plan(d, { 'electronic-circuit': 60 }, { machines: 'basic' });
  close(step(p, 'copper-cable').machinesExact / step(p, 'electronic-circuit').machinesExact, 1.5);
});

test('power plant: 1 pump, 20 boilers, 40 steam engines', () => {
  const pw = d.power;
  close(pw.pump.perSecond / pw.boiler.steamPerSecond, 20);
  close(pw.boiler.steamPerSecond / pw.engine.steamPerSecond, 2);
  close(pw.boiler.watts / pw.engine.watts, 2);
});

test('property: scaling the rate scales machines, raw inputs, miners and lanes linearly', () => {
  const a = plan(d, { 'logistic-science-pack': 30 }, { machines: 'basic' });
  const b = plan(d, { 'logistic-science-pack': 90 }, { machines: 'basic' });
  for (const s of a.steps) {
    close(step(b, s.recipe).machinesExact, 3 * s.machinesExact);
    s.inputs.forEach((i, k) => { close(step(b, s.recipe).inputs[k]!.perMin, 3 * i.perMin); close(step(b, s.recipe).inputs[k]!.lanes!, 3 * i.lanes!); });
  }
  for (const [k, v] of Object.entries(a.raw)) close(b.raw[k]!, 3 * v);
  a.miners.forEach((m, i) => close(b.miners[i]!.exact, 3 * m.exact));
  close(b.power.electricWatts, 3 * a.power.electricWatts);
});

test('property: raw inputs balance against recipe arithmetic', () => {
  const p = plan(d, { 'logistic-science-pack': 60 }, { machines: 'burner' });
  // Every ingredient consumed (not made raw) is produced by exactly its runs; every raw item is consumed by recipes or fuel.
  for (const s of p.steps) for (const o of s.outputs) {
    const consumed = p.steps.flatMap((t) => t.inputs).filter((i) => i.item === o.item).reduce((x, i) => x + i.perMin, 0) + (p.targets[o.item] ?? 0);
    close(o.perMin - o.surplus, consumed);
  }
  for (const [item, rate] of Object.entries(p.raw)) {
    const used = p.steps.flatMap((t) => t.inputs).filter((i) => i.item === item).reduce((x, i) => x + i.perMin, 0) + (item === p.fuel.item ? p.fuel.perMin : 0);
    close(rate, used);
  }
});

test('fuel: burner drills and furnaces burn coal that is mined by burner drills', () => {
  const p = plan(d, { 'iron-plate': 60 }, { machines: 'burner' });
  assert.ok(p.raw.coal! > 0);
  close(p.fuel.perMin, (p.fuel.watts * 60) / d.fuels.coal!.joules);
  const coal = p.miners.find((m) => m.item === 'coal')!;
  close(coal.perMin, p.fuel.perMin);
});

test('several products, preference and refusals', () => {
  assert.throws(() => plan(d, { 'plastic-bar': 60 }, { machines: 'basic' }), /petroleum-gas|several recipes/);
  const p = plan(d, { 'plastic-bar': 60 }, { machines: 'basic', prefer: { 'petroleum-gas': 'basic-oil-processing' } });
  assert.ok(p.raw['crude-oil']! > 0);
  assert.throws(() => plan(d, { 'uranium-235': 10 }, { prefer: { 'uranium-235': 'kovarex-enrichment-process' } }), CalcError);
  assert.throws(() => plan(d, { 'iron-plate': -1 }), /positive/);
  assert.throws(() => plan(d, { 'no-such-item': 1 }), /nothing makes/);
  assert.throws(() => plan(d, { 'iron-plate': 1 }, { machines: 'nope' }), /preset/);
});

test('detects a recipe loop', () => {
  const loop = reduce({
    recipe: { a: { name: 'a', ingredients: [{ type: 'item', name: 'b', amount: 1 }], results: [{ type: 'item', name: 'a', amount: 1 }] }, b: { name: 'b', ingredients: [{ type: 'item', name: 'a', amount: 1 }], results: [{ type: 'item', name: 'b', amount: 1 }] } },
    fluid: d && { steam: { heat_capacity: '0.2kJ' } }, generator: { 'steam-engine': { fluid_usage_per_tick: 0.5 } }, boiler: { boiler: { energy_consumption: '1.8MW', target_temperature: 165 } }, 'offshore-pump': { 'offshore-pump': { pumping_speed: 20 } },
    'assembling-machine': { m: { name: 'm', crafting_categories: ['crafting'], crafting_speed: 1, energy_usage: '1kW' } },
    item: { coal: { name: 'coal', fuel_value: '4MJ' } }, 'transport-belt': { 'transport-belt': { name: 'transport-belt', speed: 0.03125 } },
  }, 'test');
  assert.throws(() => plan(loop, { a: 1 }), /loop not solved: a -> b -> a/);
});

test('gap: all short items whose own inputs are fine, worst first; unmeasured inputs are not fine', () => {
  const p = plan(d, { 'automation-science-pack': 60 }, { machines: 'burner' });
  // Packs short because gears are short, gears short because iron plates are short: plates are the bottleneck.
  let g = gap(p, { 'automation-science-pack': 10, 'iron-gear-wheel': 20, 'iron-plate': 30, 'copper-plate': 60, 'iron-ore': 120, 'copper-ore': 60 });
  assert.deepEqual(g.bottlenecks.map((b) => b.item), ['iron-plate']);
  close(g.bottlenecks[0]!.shortfall, 90);
  // Plates fine, gears short: gears.
  g = gap(p, { 'automation-science-pack': 10, 'iron-gear-wheel': 20, 'iron-plate': 120, 'copper-plate': 60, 'iron-ore': 120, 'copper-ore': 60 });
  assert.deepEqual(g.bottlenecks.map((b) => b.item), ['iron-gear-wheel']);
  // Two independent shortages, the larger share missing first.
  g = gap(p, { 'automation-science-pack': 10, 'iron-gear-wheel': 60, 'iron-plate': 120, 'copper-plate': 30, 'copper-ore': 60, 'iron-ore': 120 });
  assert.deepEqual(g.bottlenecks.map((b) => b.item), ['copper-plate']);
  g = gap(p, { 'automation-science-pack': 10, 'iron-gear-wheel': 15, 'iron-plate': 120, 'copper-plate': 30, 'iron-ore': 120, 'copper-ore': 60 });
  assert.deepEqual(g.bottlenecks.map((b) => b.item), ['iron-gear-wheel', 'copper-plate']);
  // Gears never measured: the pack shortage is not blamed on the pack; the unmeasured input is named.
  g = gap(p, { 'automation-science-pack': 10, 'copper-plate': 60 });
  assert.deepEqual(g.bottlenecks, []);
  assert.deepEqual(g.unmeasured, ['iron-gear-wheel']);
  // Boundary: exactly at the tolerance is not short.
  g = gap(p, { 'automation-science-pack': 57, 'iron-gear-wheel': 60, 'copper-plate': 60 });
  assert.deepEqual(g.bottlenecks, []);
  g = gap(p, { 'automation-science-pack': 56.9, 'iron-gear-wheel': 60, 'copper-plate': 60 });
  assert.deepEqual(g.bottlenecks.map((b) => b.item), ['automation-science-pack']);
});

test('probabilistic outputs are expected amounts', () => {
  const u = d.recipes['uranium-processing']!;
  close(u.results.find((r) => r.name === 'uranium-235')!.amount, 0.007);
  close(u.results.find((r) => r.name === 'uranium-238')!.amount, 0.993);
  close(d.recipes['scrap-recycling']!.results.find((r) => r.name === 'iron-gear-wheel')!.amount, 0.2);
  close(d.recipes['copper-bacteria']!.results.find((r) => r.name === 'copper-bacteria')!.amount, 0.1);
  const r = reduce({ ...tiny, recipe: { x: { name: 'x', ingredients: [], results: [{ type: 'item', name: 'y', amount_min: 2, amount_max: 4, probability: 0.5 }, { type: 'item', name: 'z', amount: 3, shared_probability: { min: 0.25, max: 0.75 } }] } } }, 't');
  assert.deepEqual(r.recipes.x!.results, [{ name: 'y', amount: 1.5 }, { name: 'z', amount: 1.5 }]);
});

test('uranium: electric drill with a fluid input, acid made by recipe, fluids by pipe; kovarex solved, reactor loop refused', () => {
  const p = plan(d, { 'uranium-235': 10 }, { machines: 'burner', prefer: { 'uranium-235': 'kovarex-enrichment-process', 'petroleum-gas': 'basic-oil-processing' } });
  const m = p.miners.find((x) => x.item === 'uranium-ore')!;
  assert.ok(d.drills[m.machine]!.fluidInput && d.drills[m.machine]!.source === 'electric', m.machine);
  assert.ok(!p.miners.some((x) => x.item === 'sulfuric-acid'));
  assert.ok(step(p, 'sulfuric-acid'));
  const acid = step(p, 'uranium-processing') && p.fluids;
  assert.ok(p.steps.some((s) => s.inputs.some((i) => i.pipeFlowPerSecond !== undefined && i.lanes === undefined)), String(acid));
  assert.throws(() => plan(d, { 'uranium-235': 10 }, { prefer: { 'uranium-235': 'kovarex-enrichment-process', 'uranium-238': 'nuclear-fuel-reprocessing', 'petroleum-gas': 'basic-oil-processing' } }), /loop not solved.*reactor/);
  assert.throws(() => plan(d, { 'uranium-ore': 1 }, { machines: { 'basic-solid': 'burner-mining-drill' }, prefer: { 'petroleum-gas': 'basic-oil-processing' } }), /burner-mining-drill cannot do/);
});

test('crude oil is a pipe input', () => {
  const p = plan(d, { 'plastic-bar': 60 }, { machines: 'basic', prefer: { 'petroleum-gas': 'basic-oil-processing' } });
  assert.ok(p.fluids.includes('crude-oil'));
  assert.match(formatPlan(p), /crude-oil: .*pipe/);
});

test('rate goal asks the calculator', () => {
  const need = rateRequires({ kind: 'rate', item: 'iron-plate', perMinute: 60, windowMinutes: 10 }, { machines: 'burner' });
  close(need.raw['iron-ore']!, 60);
});

test('technology cost', () => {
  const t = d.techs.logistics!;
  const one = techCost(d, 'logistics');
  assert.deepEqual(one.packs, { 'automation-science-pack': t.count! });
  const all = techCost(d, 'logistic-science-pack', true);
  assert.ok(all.techs.includes('automation-science-pack') || all.techs.length >= 1);
  assert.throws(() => techCost(d, 'nope'), /unknown technology/);
  assert.throws(() => techCost(d, 'research-productivity'), /formula/);
});
