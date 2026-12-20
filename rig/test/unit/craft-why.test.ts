// Unit: why a hand craft cannot be done (craft-why.ts) and how the craft primitive says it (Player.craft with a fake bridge).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadGameData } from '../../src/gamedata.ts';
import { shortfall, missingText, intermediatesToCraft } from '../../src/craft-why.ts';
import { Player } from '../../src/player.ts';

const data = loadGameData();
const HAND = new Set(['crafting', 'hand-crafting', 'electromagnetics', 'basic-crafting', 'advanced-crafting']);
const bag = (o: Record<string, number>) => new Map(Object.entries(o));

test('missing raw material is counted through the intermediates', () => {
  const s = shortfall(data.recipes, 'inserter', 3, bag({ 'iron-plate': 20, 'copper-plate': 1 }), HAND);
  assert.deepEqual(s.short.map((n) => [n.item, n.short, n.have, n.need]), [['copper-plate', 4, 1, 5]]); // 3 circuits = 9 cables = 5 crafts = 5 plates
  assert.deepEqual([...s.via].sort(), ['copper-cable', 'electronic-circuit', 'iron-gear-wheel']);
  const text = missingText('inserter', 3, s);
  assert.match(text, /^missing for 3 inserter: 4 copper plate \(have 1, need 5 counting the electronic circuit/);
  assert.match(text, /made in a furnace, not by hand/);
});

test('exactly enough raw material is not short, one less is (boundary)', () => {
  assert.deepEqual(shortfall(data.recipes, 'inserter', 3, bag({ 'iron-plate': 12, 'copper-plate': 5 }), HAND).short, []);
  assert.deepEqual(shortfall(data.recipes, 'inserter', 3, bag({ 'iron-plate': 12, 'copper-plate': 4 }), HAND).short.map((n) => [n.item, n.short]), [['copper-plate', 1]]);
});

test('intermediates in the bag are used before their ingredients', () => {
  const s = shortfall(data.recipes, 'inserter', 3, bag({ 'electronic-circuit': 3, 'iron-plate': 9 }), HAND);
  assert.deepEqual(s.short, []);
  assert.deepEqual(s.via, ['iron-gear-wheel']); // the circuits come from the bag, the gears are still counted
});

test('a direct ingredient is named without the intermediates (wood for a pole)', () => {
  const s = shortfall(data.recipes, 'small-electric-pole', 1, bag({ 'copper-plate': 5 }), HAND);
  assert.equal(missingText('small-electric-pole', 1, s), 'missing for 1 small electric pole: 1 wood (have 0, need 1)');
});

test('intermediates to craft first come in ingredient order, only what the bag lacks', () => {
  const todo = intermediatesToCraft(data.recipes, 'inserter', 2, bag({ 'iron-plate': 9, 'electronic-circuit': 1 }), HAND);
  assert.deepEqual(todo, [['electronic-circuit', 1], ['iron-gear-wheel', 2]]);
  assert.deepEqual(intermediatesToCraft(data.recipes, 'inserter', 1, bag({ 'electronic-circuit': 1, 'iron-gear-wheel': 1 }), HAND), []);
});

// ---------- the primitive, with a fake bridge ----------

type Info = Record<string, unknown>;
const hand = ['crafting', 'hand-crafting', 'electromagnetics'];
const INSERTER_PEERS = [['burner-inserter', 'inserter'], ['inserter', 'inserter'], ['long-handed-inserter', 'inserter']];
function fake(infos: Record<string, Info>, inv: { name: string; count: number }[], accept: (recipe: string, clicks: number) => boolean) {
  const clicks: { x: number; y: number }[] = [];
  const queue: { recipe: string; count: number }[] = [];
  let current = '';
  let reads = 0;
  const bridge = { raw: async (r: any) => {
    if (r.op === 'lua') {
      const a = JSON.parse(/json_to_table\(\[==\[(.*)\]==\]\)/.exec(r.code)![1]!);
      current = a.recipe;
      return { ok: true, result: JSON.stringify(infos[a.recipe] ?? { known: false }) };
    }
    return { ok: false, error: 'unknown op gui' }; // no widget tree: the measured table is used
  } };
  const p = new Player(bridge as any, 't') as any;
  p.self = async () => { if (++reads % 3 === 0) queue.splice(0, queue.length, ...queue.filter((q) => q.recipe === 'inserter')); return { scale: 1.25, opened: 'controller', inventory: inv, crafting: queue }; };
  p.openInventory = async () => ({ ok: true });
  p.closeGui = async () => ({ ok: true });
  p.type = async () => {};
  p.click = async (pt: { x: number; y: number }) => { clicks.push(pt); if (pt.y !== 208 && accept(current, clicks.length)) queue.push({ recipe: current, count: 1 }); }; // y 208: the search button
  return { p: p as Player, clicks, queue };
}
const info = (extra: Info): Info => ({ known: true, enabled: true, craftable: 5, label: 'inserter', cats: hand, hand: true, peers: INSERTER_PEERS, tab: 0, landing: 0, ...extra });

test('a recipe that is not available names the technology that unlocks it', async () => {
  const { p } = fake({ inserter: info({ enabled: false, techs: [['electronics', false]] }) }, [], () => true);
  const r = await p.craft('inserter', 3) as any;
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'recipe not researched');
  assert.equal(r.why, 'inserter is not available yet: it needs the technology electronics researched');
  assert.equal(r.fix, 'research electronics first');
});

test('not enough in the bag: the sentence counts through the intermediates and the code stays missing ingredients', async () => {
  const { p, clicks } = fake({ inserter: info({ craftable: 0 }) }, [{ name: 'iron-plate', count: 20 }, { name: 'copper-plate', count: 1 }], () => true);
  const r = await p.craft('inserter', 3) as any;
  assert.equal(r.reason, 'missing ingredients');
  assert.equal(r.craftable, 0);
  assert.match(r.why, /^missing for 3 inserter: 4 copper plate \(have 1, need 5 counting the electronic circuit/);
  assert.match(r.fix, /get 4 more copper plate/);
  assert.equal(r.bag, 'copper-plate:1,iron-plate:20');
  assert.equal(clicks.length, 0); // nothing was clicked
});

test('a recipe a hand cannot craft says a machine makes it', async () => {
  const { p } = fake({ 'stone-brick': info({ hand: false }) }, [], () => true);
  assert.match(((await p.craft('stone-brick')) as any).why, /cannot be crafted by hand: a machine makes it/);
});

test('the click goes to the recipe\'s own cell, not the first result (burner-inserter comes first)', async () => {
  const { p, clicks } = fake({ inserter: info({}) }, [{ name: 'iron-plate', count: 20 }], () => true);
  const r = await p.craft('inserter', 1) as any;
  assert.equal(r.ok, true);
  // table fallback: first cell centre 650.5 + 12.5; the second cell is one slot (25) to the right; search click was first
  assert.deepEqual(clicks.slice(1).map((c) => [c.x, c.y]), [[650.5 + 25 + 12.5, 273.5 + 12.5]]);
});

test('a recipe the search does not list is named, with no click on a cell', async () => {
  const { p, clicks } = fake({ inserter: info({ peers: [['burner-inserter', 'inserter']] }) }, [], () => true);
  const r = await p.craft('inserter') as any;
  assert.equal(r.reason, 'not listed by the search');
  assert.equal(clicks.length, 0);
});

test('when the click does not queue it, the missing intermediates are crafted first, in order, then the item', async () => {
  const state = { circuitsMade: false };
  const infos = {
    inserter: info({}),
    'electronic-circuit': info({ label: 'electronic circuit', peers: [['electronic-circuit', 'intermediate']] }),
    'iron-gear-wheel': info({ label: 'iron gear wheel', peers: [['iron-gear-wheel', 'intermediate']] }),
  };
  const order: string[] = [];
  const f = fake(infos, [{ name: 'iron-plate', count: 20 }, { name: 'copper-plate', count: 20 }], (recipe) => {
    if (recipe !== 'inserter') { order.push(recipe); if (recipe === 'iron-gear-wheel') state.circuitsMade = true; return true; }
    order.push('inserter-click');
    return state.circuitsMade; // the top recipe is refused until the intermediates were made
  });
  const r = await f.p.craft('inserter', 1) as any;
  assert.equal(r.ok, true);
  assert.deepEqual(r.madeFirst, ['electronic-circuit x1', 'iron-gear-wheel x1']);
  assert.deepEqual(order, ['inserter-click', 'electronic-circuit', 'iron-gear-wheel', 'inserter-click']);
});

test('when even that fails the answer says the queue did not take it', async () => {
  const f = fake({ inserter: info({}) }, [{ name: 'iron-plate', count: 20 }, { name: 'electronic-circuit', count: 1 }, { name: 'iron-gear-wheel', count: 1 }], () => false);
  const r = await f.p.craft('inserter', 1) as any;
  assert.equal(r.reason, 'click did not queue the recipe');
  assert.match(r.why, /^the craft queue did not take inserter: I clicked its cell in the crafting list \(cell 2 of 3\)/);
});
