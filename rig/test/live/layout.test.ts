// GUI positions found at run time (layout.ts, bridge op gui) in three world states: nothing researched,
// a mid game and everything researched. Each state: entity slots clicked through findSlot (drill fuel,
// the inventory beside it, furnace output, lab input), a recipe set through the picker twice (without and
// with a recipe, so both ways the picker opens), and a technology started. Needs a client whose bridge
// has the gui op. Prints how far the measured tables are from the screen.
import '../../src/live-guard.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { connect, arena } from './fixture.ts';
import { findSlot } from '../../src/machines.ts';
import { readTree } from '../../src/layout.ts';
import { setRecipe } from '../../src/recipes.ts';
import { startResearch } from '../../src/research.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const { p, truth } = await connect();
const key = `${p.window.w}x${p.window.h}@${(await p.self()).scale}`;

const MID = ['automation-science-pack', 'electronics', 'automation', 'logistics', 'steam-power', 'logistic-science-pack',
  'steel-processing', 'automation-2', 'fast-inserter', 'logistics-2', 'advanced-material-processing', 'military', 'gun-turret'];
const STATES: Record<string, { lua: string; target: string }> = {
  nothing: { lua: `f.reset() f.technologies['automation-science-pack'].researched = true`, target: 'automation' },
  mid: { lua: `f.reset() for _, n in ipairs(helpers.json_to_table('${JSON.stringify(MID)}')) do assert(f.technologies[n], n).researched = true end`, target: 'electric-energy-distribution-1' },
  everything: { lua: `f.research_all_technologies() f.technologies['electric-energy-distribution-1'].researched = false`, target: 'electric-energy-distribution-1' },
};

test('the bridge lists widgets (gui op present)', async () => {
  assert.ok(await readTree(p.bridge, p.window.pxPerPt), 'this client has a bridge without the gui op');
});

for (const [state, s] of Object.entries(STATES)) {
  test(`world state ${state}: slots, recipe picker and research screen found on screen`, async () => {
    await truth(`local f = P.force f.cancel_current_research() f.research_queue = {} ${s.lua} return true`);
    const at = await arena(truth);
    const ents = await truth(`
      local s, x, y = P.surface, math.floor(P.position.x), math.floor(P.position.y)
      for _, e in ipairs(s.find_entities_filtered{position = P.position, radius = 10, force = P.force}) do if e.type ~= 'character' then e.destroy() end end
      local d = s.create_entity{name = 'burner-mining-drill', position = {x + 3, y - 3}, force = P.force}
      d.get_fuel_inventory().insert{name = 'coal', count = 5}
      local fu = s.create_entity{name = 'stone-furnace', position = {x - 3, y - 3}, force = P.force}
      fu.get_output_inventory().insert{name = 'iron-plate', count = 3}
      local l = s.create_entity{name = 'lab', position = {x + 4, y + 3}, force = P.force}
      l.get_inventory(defines.inventory.lab_input).insert{name = 'automation-science-pack', count = 5}
      local a = s.create_entity{name = 'assembling-machine-1', position = {x - 4, y + 3}, force = P.force}
      P.get_main_inventory().insert{name = 'iron-gear-wheel', count = 7}
      local function o(e) return {name = e.name, position = e.position} end
      return {drill = o(d), furnace = o(fu), lab = o(l), asm = o(a)}`);
    await sleep(800);
    const offs: Record<string, number | undefined> = {};
    const t0 = Date.now();
    try {
      // Take a stack out of a slot with a left click (the hand shows it), then put it back.
      const takeBack = async (e: { name: string; position: { x: number; y: number } }, role: string, item: string, count: number) => {
        const o = await p.openEntity(e);
        assert.ok(o.ok, `open ${e.name}: ${!o.ok && o.reason}`);
        if (!o.ok) return;
        const f = await findSlot(p, key, o.opened, role, 1);
        assert.ok(f, `${e.name} ${role}: no point`);
        assert.equal(f!.method, 'widget', `${e.name} ${role} found by ${f!.method}`);
        offs[`${e.name}.${role}`] = f!.off;
        await p.click(f!.at);
        const hand = await p.until(() => p.self(), (x) => x.cursor?.name === item, 1500);
        assert.equal(hand.value.cursor?.name, item, `${e.name} ${role}: hand holds ${hand.value.cursor?.name}`);
        if (role === 'fuel') assert.ok((hand.value.cursor?.count ?? 0) >= count - 1); // the drill burns one meanwhile
        else assert.equal(hand.value.cursor?.count, count);
        await p.click(f!.at);
        const back = await p.until(() => p.self(), (x) => !x.cursor, 1500);
        assert.ok(back.held, 'stack went back into the slot');
        await p.closeGui();
      };
      await takeBack(ents.drill, 'fuel', 'coal', 5);
      await takeBack(ents.drill, 'character', 'iron-gear-wheel', 7);
      await takeBack(ents.furnace, 'output', 'iron-plate', 3);
      await takeBack(ents.lab, 'input', 'automation-science-pack', 5);

      const r1 = await setRecipe(p, ents.asm, 'iron-gear-wheel');
      assert.ok(r1.ok, `set recipe: ${!r1.ok && r1.reason}`);
      const r2 = await setRecipe(p, ents.asm, 'iron-chest'); // the machine has a recipe now: the picker opens from its button
      assert.ok(r2.ok, `change recipe: ${!r2.ok && r2.reason}`);
      assert.equal((r2 as any).layout, 'widget');
      assert.equal(await truth(`return P.surface.find_entity('assembling-machine-1', {${ents.asm.position.x}, ${ents.asm.position.y}}).get_recipe().name`), 'iron-chest');

      const rs = await startResearch(p, s.target);
      assert.ok(rs.ok, `start research ${s.target}: ${!rs.ok && rs.reason}`);
      assert.equal((rs as any).layout, 'widget');
      assert.ok((await truth(`local q = {} for _, t in ipairs(P.force.research_queue) do q[#q+1] = t.name end return q`)).includes(s.target));
      console.log(JSON.stringify({ state, key, seconds: (Date.now() - t0) / 1000, tableOff: offs }));
    } finally {
      await p.closeGui().catch(() => {});
      await p.clearCursor().catch(() => {});
      await truth(`local f = P.force f.cancel_current_research() f.research_queue = {}
        for _, e in ipairs(P.surface.find_entities_filtered{position = {${at.x}, ${at.y}}, radius = 10, force = P.force}) do if e.type ~= 'character' then e.destroy() end end return true`);
    }
  });
}

test('done: the world is left as it was found (nothing researched, empty queue)', async () => {
  await truth(`local f = P.force f.cancel_current_research() f.research_queue = {} f.reset() return true`);
  p.close(); setTimeout(() => process.exit(0), 100);
});
