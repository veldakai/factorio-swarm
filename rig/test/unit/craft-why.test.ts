// Unit: why a hand craft cannot be done (craft-why.ts) and how the craft primitive says it (Player.craft with a fake bridge).
import './skip-waits.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadGameData } from '../../src/gamedata.ts';
import { shortfall, missingText, partialText, scrapOn, gridIndexes, queueNames, wrongGain } from '../../src/craft-why.ts';
import { SHOWN_NAMES, shownName } from '../../src/shown-names.ts';
import { Player, CRAFTABLE } from '../../src/player.ts';

const data = loadGameData();
const HAND = new Set(['crafting', 'hand-crafting', 'electromagnetics', 'basic-crafting', 'advanced-crafting']);
const bag = (o: Record<string, number>) => new Map(Object.entries(o));

test('missing raw material is counted through the intermediates', () => {
  const s = shortfall(data.recipes, 'inserter', 3, bag({ 'iron-plate': 20, 'copper-plate': 1 }), HAND);
  assert.deepEqual(s.short.map((n) => [n.item, n.short, n.have, n.need]), [['copper-plate', 4, 1, 5]]); // 3 circuits = 9 cables = 5 crafts = 5 plates
  assert.deepEqual([...s.via].sort(), ['copper-cable', 'electronic-circuit', 'iron-gear-wheel']);
  const text = missingText('inserter', 3, s);
  assert.match(text, /^missing for 3 inserter: 4 copper-plate \(have 1, need 5 counting the electronic-circuit/);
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

test('need counts every use of a raw item, so missing = need - have', () => {
  const cases: [string, number, Record<string, number>, number, number][] = [
    // recipe, count, bag, missing iron-plates, needed iron-plates
    ['submachine-gun', 1, { 'iron-plate': 20, 'copper-plate': 5 }, 10, 30],
    ['radar', 2, { 'iron-plate': 30, 'copper-plate': 15 }, 20, 50],
    ['radar', 2, { 'iron-plate': 20, 'copper-plate': 15 }, 30, 50],
    ['submachine-gun', 1, { 'iron-plate': 5, 'copper-plate': 5, 'iron-gear-wheel': 4 }, 17, 22], // 4 gears from the bag
    ['radar', 2, { 'iron-plate': 30, 'copper-plate': 15, 'iron-gear-wheel': 4 }, 12, 42],
  ];
  for (const [recipe, count, have, short, need] of cases) {
    const s = shortfall(data.recipes, recipe, count, bag(have), HAND);
    assert.deepEqual(s.short.map((n) => [n.item, n.short, n.have, n.need]), [['iron-plate', short, have['iron-plate'], need]], `${recipe} ${JSON.stringify(have)}`);
  }
});

test('a direct ingredient is named without the intermediates (wood for a pole)', () => {
  const s = shortfall(data.recipes, 'small-electric-pole', 1, bag({ 'copper-plate': 5 }), HAND);
  assert.equal(missingText('small-electric-pole', 1, s), 'missing for 1 small-electric-pole: 1 wood (have 0, need 1)');
});

test('some can be made: the number first, then the nearest level short, raw parts after', () => {
  const have = bag({ 'steel-plate': 100, 'copper-plate': 100, 'advanced-circuit': 20, 'electronic-circuit': 100, 'copper-cable': 100 });
  const s = shortfall(data.recipes, 'substation', 7, have, HAND);
  const t = partialText(data.recipes, 'substation', 7, 4, have, HAND, s);
  assert.match(t.why, /^4 of 7 can be made now, craft count 4; short for the other 3: 15 advanced-circuit \(have 20, need 35\); raw parts: \d+ plastic-bar \(have 0, need \d+; made in a furnace, not by hand\)$/);
  assert.match(t.fix, /^craft count 4 now, then get 15 more advanced-circuit$/);
  assert.deepEqual(Object.keys(t.missing), ['advanced-circuit', 'plastic-bar']);
});

test('what comes out of scrap is said so on Fulgora only', () => {
  const have = bag({ 'processing-unit': 100, 'steel-plate': 100, 'iron-gear-wheel': 100 });
  const s = shortfall(data.recipes, 'recycler', 1, have, HAND);
  assert.match(missingText('recycler', 1, s, scrapOn(data.recipes, 'fulgora')), /concrete \(have 0, need 20; comes out of scrap in a recycler or by hand\)/);
  assert.doesNotMatch(missingText('recycler', 1, s, scrapOn(data.recipes, 'nauvis')), /scrap/);
});

test('an ingredient the hand can cover from the bag is not named', () => {
  const have = bag({ 'copper-cable': 3, 'advanced-circuit': 14, 'steel-plate': 100, 'copper-plate': 200 });
  const t = partialText(data.recipes, 'substation', 7, 2, have, HAND, shortfall(data.recipes, 'substation', 7, have, HAND));
  assert.doesNotMatch(t.why, /copper-cable/);
  assert.doesNotMatch(t.fix, /copper-cable/);
  assert.equal(t.missing['copper-cable'], undefined);
});

test('nothing can be made: a substation with no advanced-circuit names it before plastic-bar', () => {
  const have = bag({ 'steel-plate': 100, 'copper-plate': 200, 'electronic-circuit': 100, 'copper-cable': 100 });
  const t = partialText(data.recipes, 'substation', 7, 0, have, HAND, shortfall(data.recipes, 'substation', 7, have, HAND));
  assert.match(t.why, /^0 of 7 can be made now; short: 35 advanced-circuit \(have 0, need 35\); raw parts: .*plastic-bar/);
  assert.equal(t.fix, 'get 35 more advanced-circuit first, or craft fewer');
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
  p.self = async () => { ++reads; return { scale: 1.25, opened: 'controller', inventory: inv, crafting: queue.map((q) => ({ ...q })) }; };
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
  assert.match(r.why, /^0 of 3 can be made now; short: 3 electronic-circuit \(have 0, need 3\); raw parts: 4 copper-plate \(have 1, need 5; made in a furnace/);
  assert.equal(r.fix, 'get 3 more electronic-circuit first, or craft fewer');
  assert.deepEqual(r.missing, { 'electronic-circuit': 3, 'copper-plate': 4 }); // by item, for who looks where it lies
  assert.equal(r.bag, 'copper-plate:1,iron-plate:20');
  assert.equal(clicks.length, 0); // nothing was clicked
});

test('fewer than asked can be made: the refusal begins with how many', async () => {
  const { p, clicks } = fake({ inserter: info({ craftable: 1 }) }, [{ name: 'iron-plate', count: 20 }, { name: 'copper-plate', count: 2 }], () => true);
  const r = await p.craft('inserter', 3) as any;
  assert.equal(r.craftable, 1);
  assert.match(r.why, /^1 of 3 can be made now, craft count 1; short for the other 2: 3 electronic-circuit \(have 0, need 3\)/);
  assert.equal(clicks.length, 0);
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

test('when the click queues nothing the answer says the queue did not take it', async () => {
  const f = fake({ inserter: info({}) }, [{ name: 'iron-plate', count: 20 }, { name: 'electronic-circuit', count: 1 }, { name: 'iron-gear-wheel', count: 1 }], () => false);
  const r = await f.p.craft('inserter', 1) as any;
  assert.equal(r.reason, 'click did not queue the recipe');
  assert.match(r.why, /^the craft queue did not take inserter: I clicked its cell in the crafting list \(cell 2 of 3\)/);
});

// ---------- the cell: real recipe names, a fake panel with a widget tree ----------

const label = (r: string) => r.replace(/-/g, ' ');
/** What the search lists: every recipe of the game data whose name contains the label (as the CRAFTABLE query matches). */
const matches = (recipe: string) => Object.keys(data.recipes).filter((n) => n.replace(/-/g, ' ').includes(label(recipe))).sort();

test('names that are prefixes of others or share a search, from the real recipe data', () => {
  const m = (r: string) => matches(r);
  assert.ok(m('pipe').includes('pipe') && m('pipe').includes('pipe-to-ground'));
  assert.ok(m('transport-belt').includes('transport-belt') && m('transport-belt').includes('fast-transport-belt'));
  assert.ok(!m('transport-belt').includes('underground-belt') && !m('transport-belt').includes('splitter'));
  assert.ok(m('inserter').includes('burner-inserter') && m('inserter').includes('inserter') && m('inserter').includes('long-handed-inserter'));
  assert.ok(m('iron-chest').includes('iron-chest') && m('small-electric-pole').includes('small-electric-pole'));
  assert.ok(m('electronic-circuit').includes('electronic-circuit') && m('lab').includes('lab') && m('boiler').includes('boiler'));
  assert.ok(m('iron-gear-wheel').includes('iron-gear-wheel'));
});

test('the search types the words the game shows: names whose words differ are found', () => {
  assert.equal(shownName('long-handed-inserter'), 'long-handed inserter');
  assert.equal(shownName('stone-wall'), 'wall');
  assert.equal(shownName('uranium-235'), 'uranium-235'); // chest_request looked for "uranium 235" and found nothing
  assert.equal(shownName('uranium-238'), 'uranium-238');
  assert.equal(shownName('fast-inserter'), 'fast inserter');
  assert.equal(shownName('teslagun'), 'tesla gun');
  assert.equal(shownName('fluoroketone-cooling'), 'cooling hot fluoroketone');
  const products = new Set(Object.values(data.recipes).flatMap((r) => r.results.map((p) => p.name))); // uranium-235 comes out of a recipe of another name
  for (const n of Object.keys(SHOWN_NAMES)) assert.ok(data.recipes[n] ?? products.has(n), n);
});

const COLS = 10;
type Fake2 = { p: Player; clicks: { x: number; y: number }[]; queue: { recipe: string; count: number }[]; order: string[] };
/**
 * A panel with a widget tree: the search bar, one RecipeSlot per peer in the grid (each subgroup starts a row), one CraftingQueueSlot per
 * queue entry. A click on a recipe cell queues `queues(cellRecipe)`; a click on a queue entry removes one of it unless `stuck`.
 */
function fake2(recipe: string, peers: [string, string][], opts: { craftable?: number; perRight?: number; queues?: (r: string) => string | null; stuck?: boolean; noTree?: boolean; shift?: number; cells?: number; lateRight?: number; finished?: number } = {}): Fake2 {
  const queue: { recipe: string; count: number }[] = [];
  const clicks: { x: number; y: number }[] = [];
  const order: string[] = [];
  const grid = gridIndexes(peers, COLS);
  const cell = (k: number) => ({ x: 600 + (grid[k]! % COLS) * 25, y: 270 + Math.floor(grid[k]! / COLS) * 25 });
  const slot = (i: number) => ({ x: 100 + i * 30, y: 690 });
  const inv = [{ name: 'iron-plate', count: 50 }];
  let pxPerPt = 1;
  const bridge = { raw: async (r: any) => {
    if (r.op === 'lua') {
      order.push('lua');
      const info = { known: true, enabled: true, craftable: opts.craftable ?? 5, label: label(recipe), cats: hand, hand: true, peers, tab: 0, landing: 0 };
      return { ok: true, result: JSON.stringify(info) };
    }
    if (r.op === 'gui' && !opts.noTree) {
      const w: unknown[][] = [['N4agui6WindowE', 0, 0, 3000, 2000, 0, 0, -1, null], ['9SearchBar', 10 * pxPerPt, 10 * pxPerPt, 100 * pxPerPt, 20 * pxPerPt, 1, 0, 0, null]];
      const n = opts.cells ?? peers.length;
      for (let k = 0; k < n; k++) { const c = cell(k); w.push(['10RecipeSlot', c.x * pxPerPt, c.y * pxPerPt, 25 * pxPerPt, 25 * pxPerPt, 2, grid[k]! + (opts.shift ?? 0), 0, null]); }
      queue.forEach((_, i) => { const s = slot(i); w.push(['17CraftingQueueSlot', s.x * pxPerPt, s.y * pxPerPt, 25 * pxPerPt, 25 * pxPerPt, 2, i, 0, null]); });
      return { ok: true, fields: ['class', 'x', 'y', 'w', 'h', 'depth', 'index', 'parent', 'toggled'], widgets: w };
    }
    return { ok: false, error: 'unknown op gui' };
  } };
  const p = new Player(bridge as any, 't') as any;
  pxPerPt = p.window.pxPerPt;
  p.self = async () => ({ scale: 1.25, opened: 'controller', inventory: inv.map((i) => ({ ...i })), crafting: queue.map((q) => ({ ...q })) });
  p.openInventory = async () => { order.push('open'); return { ok: true }; };
  p.closeGui = async () => ({ ok: true });
  p.type = async () => {};
  p.click = async (pt: { x: number; y: number }, button = 1) => {
    clicks.push(pt);
    const n = button === 3 ? opts.perRight ?? 5 : 1;
    if (n === 0) return;
    const k = peers.findIndex((_, i) => Math.abs(cell(i).x + 12.5 - pt.x) < 1 && Math.abs(cell(i).y + 12.5 - pt.y) < 1);
    if (k >= 0) {
      const q = opts.queues ? opts.queues(peers[k]![0]) : peers[k]![0];
      const add = () => {
        if (!q) return;
        if (opts.finished) { inv.push({ name: q, count: n * opts.finished }); return; } // done before any look: in the bag, never in the queue
        const e = queue.find((x) => x.recipe === q);
        if (e) e.count += n; else queue.push({ recipe: q, count: n });
      };
      if (button === 3 && opts.lateRight) setTimeout(add, opts.lateRight); else add();
      return;
    }
    const s = queue.findIndex((_, i) => Math.abs(slot(i).x + 12.5 - pt.x) < 1 && Math.abs(slot(i).y + 12.5 - pt.y) < 1);
    if (s >= 0 && !opts.stuck && --queue[s]!.count <= 0) queue.splice(s, 1);
  };
  return { p: p as Player, clicks, queue, order };
}
const panelOrder = (recipe: string): [string, string][] => matches(recipe).map((n) => [n, n.includes('pipe') ? 'pipes' : 'sub'] as [string, string]);

for (const name of ['pipe', 'transport-belt', 'inserter', 'small-electric-pole', 'iron-chest', 'electronic-circuit', 'boiler', 'lab', 'iron-gear-wheel']) {
  test(`the cell of ${name} is the one clicked, the others are not`, async () => {
    const peers = panelOrder(name);
    const f = fake2(name, peers);
    const r = await f.p.craft(name, 1) as any;
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.deepEqual(f.queue, [{ recipe: name, count: 1 }]);
    assert.equal(f.clicks.length, 2); // the search, the cell
  });
}

test('many at once: a right click queues five, single clicks make up the rest', async () => {
  for (const [count, perRight, clicks] of [[4, 5, 4], [5, 5, 1], [12, 5, 4], [7, 1, 7], [6, 0, 7]] as const) { // perRight 1 or 0: the game does not craft five on a right click
    const f = fake2('pipe', panelOrder('pipe'), { craftable: 20, perRight });
    const r = await f.p.craft('pipe', count) as any;
    assert.deepEqual([r.ok, r.queued], [true, count]);
    assert.deepEqual(f.queue, [{ recipe: 'pipe', count }]);
    assert.equal(f.clicks.length - 1, clicks, `${count} with ${perRight} a right click`); // the first click is the search
  }
});

test('a right click that shows after the first wait is counted, nothing is clicked on top of it', async () => {
  for (const [count, clicks] of [[5, 1], [9, 5], [12, 4]] as const) {
    const f = fake2('pipe', panelOrder('pipe'), { craftable: 20, lateRight: 1100 });
    const r = await f.p.craft('pipe', count) as any;
    assert.deepEqual([r.ok, r.queued], [true, count]);
    assert.deepEqual(f.queue, [{ recipe: 'pipe', count }]);
    assert.equal(f.clicks.length - 1, clicks, `${count}`);
  }
});

test('a right click that never shows: single clicks, no more than asked (4, 5, 9, 12)', async () => {
  for (const count of [4, 5, 9, 12]) {
    const f = fake2('pipe', panelOrder('pipe'), { craftable: 20, perRight: 0 });
    const r = await f.p.craft('pipe', count) as any;
    assert.deepEqual([r.ok, r.queued], [true, count]);
    assert.deepEqual(f.queue, [{ recipe: 'pipe', count }]);
    assert.equal(f.clicks.length - 1, count < 5 ? count : count + 1, `${count}`);
  }
});

test('crafts finished before the look are counted from the bag (transport-belt gives 2 a craft)', async () => {
  for (const [count, clicks] of [[4, 4], [5, 1], [9, 5], [12, 4]] as const) {
    const f = fake2('transport-belt', panelOrder('transport-belt'), { craftable: 20, finished: 2 });
    const r = await f.p.craft('transport-belt', count) as any;
    assert.deepEqual([r.ok, r.queued], [true, count]);
    assert.equal(f.clicks.length - 1, clicks, `${count}`);
  }
});

test('machine-only recipes are in the list too: the search list is not filtered by hand categories', async () => {
  const list = CRAFTABLE.slice(CRAFTABLE.indexOf('for n, rc in pairs(F.recipes)'), CRAFTABLE.indexOf('local function before'));
  assert.match(list, /rc\.enabled and not rc\.hidden and not p\.hide_from_player_crafting then/);
  assert.doesNotMatch(list, /handok/);
  const peers: [string, string][] = [['thruster', 'space-platform'], ['thruster-fuel', 'space-processing'], ['thruster-oxidizer', 'space-processing']];
  assert.deepEqual(gridIndexes(peers, COLS), [0, 10, 11]); // the places seen in the live fault
  const f = fake2('thruster', peers);
  const r = await f.p.craft('thruster', 1) as any;
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(f.queue, [{ recipe: 'thruster', count: 1 }]);
});

test('the cell count differs from the expected recipes: nothing is clicked on a cell', async () => {
  const peers = panelOrder('pipe');
  const f = fake2('pipe', peers, { cells: peers.length - 1 });
  const r = await f.p.craft('pipe', 1) as any;
  assert.equal(r.reason, 'crafting list differs');
  assert.equal(f.clicks.length, 1);
  assert.deepEqual(f.queue, []);
});

test('a cell at another grid place than the order predicts: crafting list differs, nothing is clicked', async () => {
  const peers = panelOrder('inserter');
  const f = fake2('inserter', peers, { shift: 1 });
  const r = await f.p.craft('inserter', 1) as any;
  assert.equal(r.reason, 'crafting list differs');
  assert.equal(f.clicks.length, 1);
});

test('grid places: a subgroup starts a row, a full row wraps (boundary at the column count)', () => {
  assert.deepEqual(gridIndexes([['a', 'x'], ['b', 'x'], ['c', 'y']], 10), [0, 1, 10]);
  const ten = Array.from({ length: 11 }, (_, i) => [`r${i}`, 'x'] as [string, string]);
  const g = gridIndexes(ten, 10);
  assert.equal(g[9], 9);
  assert.equal(g[10], 10);
  assert.deepEqual(gridIndexes([], 10), []);
});

test('the recipe facts are read after the character screen is open', async () => {
  const f = fake2('pipe', panelOrder('pipe'));
  await f.p.craft('pipe', 1);
  assert.deepEqual(f.order.slice(0, 2), ['open', 'lua']);
});

test('queue names: the recipe and its ingredients, not the neighbour with the same search', () => {
  const a = queueNames(data.recipes, 'inserter');
  assert.ok(a.has('inserter') && a.has('electronic-circuit') && a.has('iron-gear-wheel') && a.has('copper-cable'));
  assert.ok(!a.has('burner-inserter'));
  const q = (recipe: string, count: number) => ({ recipe, count });
  assert.deepEqual(wrongGain([], [q('burner-inserter', 1), q('iron-gear-wheel', 1)], a), [{ recipe: 'burner-inserter', gained: 1 }]);
  assert.deepEqual(wrongGain([q('burner-inserter', 1)], [q('burner-inserter', 1)], a), []); // an older entry is not a gain
  assert.deepEqual(wrongGain([q('burner-inserter', 1)], [q('burner-inserter', 2)], a), [{ recipe: 'burner-inserter', gained: 1 }]);
});

test('a wrong item queued is cancelled in the queue and the answer says so', async () => {
  const peers = panelOrder('inserter');
  const f = fake2('inserter', peers, { queues: (r) => (r === 'inserter' ? 'burner-inserter' : r) }); // the click on inserter's cell queues the neighbour
  const r = await f.p.craft('inserter', 1) as any;
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'wrong recipe queued');
  assert.match(r.why, /queued burner-inserter instead of inserter; I cancelled it/);
  assert.deepEqual(f.queue, []);
  assert.equal(r.queued, 0);
});

test('a wrong item that cannot be cancelled is named: cancel it', async () => {
  const f = fake2('inserter', panelOrder('inserter'), { queues: () => 'burner-inserter', stuck: true });
  const r = await f.p.craft('inserter', 1) as any;
  assert.equal(r.reason, 'wrong recipe queued');
  assert.equal(r.why, 'queued burner-inserter by mistake: cancel it in the crafting queue (bottom left)');
  assert.deepEqual(f.queue, [{ recipe: 'burner-inserter', count: 1 }]);
});

test('with no widget tree a wrong item is named, not clicked blind', async () => {
  const f = fake2('inserter', panelOrder('inserter'), { queues: () => 'burner-inserter', noTree: true });
  const click = (f.p as any).click;
  (f.p as any).click = async (pt: { x: number; y: number }) => { await click(pt); if (pt.y !== 208) f.queue.push({ recipe: 'burner-inserter', count: 1 }); }; // the table's cell is somewhere else than the fake's grid
  const r = await f.p.craft('inserter', 1) as any;
  assert.match(r.why, /^queued burner-inserter by mistake: cancel it/);
  assert.equal(f.clicks.length, 2); // search and cell only
});

test('a crafted intermediate in the queue is not a wrong click', async () => {
  const f = fake2('inserter', panelOrder('inserter'));
  const click = (f.p as any).click;
  (f.p as any).click = async (pt: { x: number; y: number }) => { await click(pt); if (f.queue.length === 1) f.queue.unshift({ recipe: 'iron-gear-wheel', count: 1 }); };
  const r = await f.p.craft('inserter', 1) as any;
  assert.equal(r.ok, true);
});
