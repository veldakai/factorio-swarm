// Live: the refuel round on real burner machines, compared with RCON ground truth (the fuel slot of every machine and the
// coal in the bag), and the tools that keep Memory true (insert_into reads the machine again, place remembers the machine).
import '../../src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { connect, arena } from './fixture.ts';
import { Looks } from '../../src/looks.ts';
import { refuelRound, type RefuelHands } from '../../src/routines/refuel.ts';
import { defaultTools, type Hands } from '../../../agent/src/tools.ts';
import { knownLines } from '../../../agent/src/known.ts';

const ctx = await connect();
const { p, truth } = ctx;
after(async () => { await p.releaseAll().catch(() => {}); await p.closeGui().catch(() => {}); await p.clearCursor().catch(() => {}); p.close(); ctx.rcon.close(); });
const home = await arena(truth);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const looks = new Looks(p);
const hands = Object.assign(p, { looks });
type Ent = { name: string; position: { x: number; y: number } };

async function build(name: string, dx: number, dy: number, coal = 0): Promise<Ent> {
  const x = Math.floor(home.x) + dx + 1, y = Math.floor(home.y) + dy + 1;
  await truth(`local e = P.surface.create_entity{name = '${name}', position = {${x}, ${y}}, force = P.force}
    if not e then error('cannot create ${name}') end
    if ${coal} > 0 then e.get_fuel_inventory().insert{name = 'coal', count = ${coal}} end return true`);
  return { name, position: { x, y } };
}
const fuelOf = (e: Ent): Promise<number> => truth(`local e = P.surface.find_entities_filtered{position = {${e.position.x}, ${e.position.y}}, radius = 0.3, name = '${e.name}'}[1] return e.get_fuel_inventory().get_item_count('coal')`);
const bag = (): Promise<number> => truth(`return P.get_main_inventory().get_item_count('coal') + (P.cursor_stack.valid_for_read and P.cursor_stack.name == 'coal' and P.cursor_stack.count or 0)`);
const give = async (item: string, n: number) => { await truth(`P.clear_cursor() P.get_main_inventory().clear() P.insert{name = '${item}', count = ${n}} return true`); await sleep(400); };
const clean = () => truth(`for _, e in ipairs(P.surface.find_entities_filtered{position = {${home.x}, ${home.y}}, radius = 40, name = {'stone-furnace', 'burner-mining-drill'}}) do e.destroy() end return true`);

await clean();

test('refuel_round tops every machine it looked at up to the target and leaves the facts fresh', async () => {
  const ents = [await build('burner-mining-drill', -5, -3, 5), await build('stone-furnace', -5, 3), await build('burner-mining-drill', 6, 2, 20)];
  await give('coal', 100);
  for (const e of ents) assert.ok((await looks.at(e)).ok, 'hover ' + e.name); // the agent has looked at them
  const r = await refuelRound(hands as unknown as RefuelHands, { maxSeconds: 120 });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(r.unreachable, []);
  for (const e of ents) assert.equal(await fuelOf(e), 20, e.name);
  // what each machine held is what its hover showed (a fuelled burner has taken one coal into its burner at once, so 5 shows as 4)
  assert.equal(await bag(), 100 - r.machines.reduce((s, m) => s + m.added, 0), JSON.stringify(r.machines));
  for (const m of r.machines) assert.equal(m.had! + m.added, 20, JSON.stringify(m));
  assert.equal(r.machines.length, 3);
  const now = { tick: await (await import('../../src/senses.ts')).tick(p.bridge), wall: Date.now() };
  for (const k of looks.memory.keys('at')) assert.equal(looks.memory.recall('at', k, now)!.stale, false, k);
});

test('refuel_round keeps the reserve: 25 coal, reserve 10, two empty drills share the 15 as 7 and 8', async () => {
  await clean();
  const ents = [await build('burner-mining-drill', -4, -3), await build('burner-mining-drill', 5, 3)];
  looks.memory.forget('at');
  await give('coal', 25);
  for (const e of ents) assert.ok((await looks.at(e)).ok);
  const r = await refuelRound(hands as unknown as RefuelHands, { maxSeconds: 120 });
  assert.equal(r.ok, true, JSON.stringify(r));
  const got = (await Promise.all(ents.map(fuelOf))).sort((a, b) => a - b);
  assert.deepEqual(got, [7, 8]); // scarce fuel is shared over the machines still to visit
  assert.equal(await bag(), 10);
});

test('insert_into leaves the fact fresh with the fuel it now holds; place remembers the machine', async () => {
  await clean();
  looks.memory.forget();
  const e = await build('burner-mining-drill', -3, -2);
  await give('coal', 30);
  const tools = defaultTools();
  const r: any = await tools.get('insert_into')!.run(hands as Hands, { name: e.name, x: e.position.x, y: e.position.y, item: 'coal', count: 7 });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(await fuelOf(e), 7);
  assert.deepEqual((r.now_in_it?.fuel ?? []).map((i: any) => [i.name, i.count]), [['coal', 7]], JSON.stringify(r));
  const now = { tick: await (await import('../../src/senses.ts')).tick(p.bridge), wall: Date.now() };
  const f = looks.memory.recall<any>('at', `burner-mining-drill@${e.position.x},${e.position.y}`, now)!;
  assert.equal(f.stale, false);
  assert.equal(f.value.fuel[0].count, 7);
  await truth(`P.insert{name = 'stone-furnace', count = 1} return true`);
  await sleep(400);
  const placed: any = await tools.get('place')!.run(hands as Hands, { item: 'stone-furnace', x: home.x + 6, y: home.y - 5 });
  assert.equal(placed.ok, true, JSON.stringify(placed));
  const known = knownLines(looks.memory, now).join('\n');
  assert.match(known, /stone-furnace at .*(you placed it|looked \d+ s ago)/); // place looks at what it built, so the line is fresh (or, if not yet looked at, 'you placed it')
});

test('refuel_round with an empty bag fetches coal from a chest 15 tiles away and fuels two drills and a furnace in one call', async () => {
  await clean();
  looks.memory.forget();
  const ents = [await build('burner-mining-drill', -4, -3), await build('burner-mining-drill', -4, 3), await build('stone-furnace', -2, 0)];
  const cx = Math.floor(home.x) + 14.5, cy = Math.floor(home.y) + 1.5;
  await truth(`P.get_main_inventory().clear() P.clear_cursor()
    for _, e in ipairs(P.surface.find_entities_filtered{position = {${cx}, ${cy}}, radius = 2, name = 'wooden-chest'}) do e.destroy() end
    local c = P.surface.create_entity{name = 'wooden-chest', position = {${cx}, ${cy}}, force = P.force}
    c.insert{name = 'coal', count = 40} return true`);
  await sleep(600);
  for (const e of ents) assert.ok((await looks.at(e)).ok, 'hover ' + e.name);
  // the agent looked at the chest earlier, when it stood next to it (15 tiles is off screen from here): the fact is in Memory
  looks.memory.remember('at', `wooden-chest@${cx},${cy}`, { name: 'wooden-chest', type: 'container', position: { x: cx, y: cy }, contents: [{ name: 'coal', count: 40 }] }, { tick: await (await import('../../src/senses.ts')).tick(p.bridge), wall: Date.now() });
  const t0 = Date.now();
  const r: any = await defaultTools().get('refuel_round')!.run(hands as Hands, { target: 10, reserve: 0, machines: [] });
  const seconds = Math.round((Date.now() - t0) / 100) / 10;
  console.log('refuel_round fetch live seconds:', seconds, JSON.stringify(r.fetch));
  assert.equal(r.ok, true, JSON.stringify(r));
  for (const e of ents) assert.ok((await fuelOf(e)) > 0, e.name + ' fuelled');
  const chestLeft = await truth(`return P.surface.find_entities_filtered{position = {${cx}, ${cy}}, radius = 0.5, name = 'wooden-chest'}[1].get_inventory(defines.inventory.chest).get_item_count('coal')`);
  assert.equal(chestLeft, 10, 'the chest keeps its goal of 10');
});


test('refuel_round fetch: a chest with 20 iron plates in its first slot and 300 coal, a boiler at 3 and two drills at 0: the machines reach their targets, the bag keeps at most one stack plus the reserve, the rest of the coal is in the chest, the plates are untouched', async () => {
  await clean();
  await truth(`for _, e in ipairs(P.surface.find_entities_filtered{position = {${home.x}, ${home.y}}, radius = 40, name = {'boiler', 'wooden-chest'}}) do e.destroy() end return true`);
  looks.memory.forget();
  const boilerAt = await truth(`local b = P.surface.create_entity{name = 'boiler', position = {${Math.floor(home.x) + 0.5}, ${Math.floor(home.y) + 1}}, direction = defines.direction.north, force = P.force}
    b.get_fuel_inventory().insert{name = 'coal', count = 3} return {x = b.position.x, y = b.position.y}`);
  const ents = [await build('burner-mining-drill', -4, -3), await build('burner-mining-drill', -4, 3), { name: 'boiler', position: boilerAt }];
  const cx = Math.floor(home.x) + 8.5, cy = Math.floor(home.y) + 1.5;
  await truth(`P.get_main_inventory().clear() P.clear_cursor()
    local c = P.surface.create_entity{name = 'wooden-chest', position = {${cx}, ${cy}}, force = P.force}
    c.insert{name = 'iron-plate', count = 20} c.insert{name = 'coal', count = 300} return true`);
  await sleep(600);
  for (const e of ents) assert.ok((await looks.at(e)).ok, 'hover ' + e.name);
  looks.memory.remember('at', `wooden-chest@${cx},${cy}`, { name: 'wooden-chest', type: 'container', position: { x: cx, y: cy }, contents: [{ name: 'iron-plate', count: 20 }, { name: 'coal', count: 300 }] }, { tick: await (await import('../../src/senses.ts')).tick(p.bridge), wall: Date.now() });
  const t0 = Date.now();
  const r: any = await defaultTools().get('refuel_round')!.run(hands as Hands, { target: 10, reserve: 0, machines: [] });
  const seconds = Math.round((Date.now() - t0) / 100) / 10;
  console.log('refuel_round whole-stack return live seconds:', seconds, JSON.stringify(r.fetch));
  const chest = (item: string) => truth(`return P.surface.find_entities_filtered{position = {${cx}, ${cy}}, radius = 0.5, name = 'wooden-chest'}[1].get_inventory(defines.inventory.chest).get_item_count('${item}')`);
  const fuel = await Promise.all(ents.map(fuelOf));
  assert.equal(r.ok, true, JSON.stringify([r, 'bag', await bag(), 'chest', await chest('coal'), fuel]));
  const inBag = await bag(), inChest = await chest('coal');
  console.log('fuel', fuel, 'bag', inBag, 'chest', inChest);
  for (const [i, e] of ents.entries()) assert.ok(fuel[i] >= (r.machines.find((m: any) => m.name === e.name && Math.abs(m.x - e.position.x) < 1 && Math.abs(m.y - e.position.y) < 1)?.now ?? 99) - 1, e.name + ' at its target: ' + JSON.stringify(r.machines));
  assert.ok(inBag <= 59, 'the bag keeps at most one stack plus a few: ' + inBag);
  assert.equal(await chest('iron-plate'), 20, 'the plates were not touched');
  const total = inChest + inBag + fuel.reduce((s, n) => s + n, 0);
  assert.ok(total <= 303 && total >= 300, 'no coal lost (the boiler started with 3 more; a burning item is one less in the slot, one per machine): ' + total);
});
