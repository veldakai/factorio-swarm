// Live: a tool or round that changes a machine ends by looking at it, so the goal check "with 8 or more fuel" over the machines it
// fuelled is done with no further look, and the recorded fuel equals the server's. Also measures what the look after the act costs.
import '../../src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { connect, arena } from './fixture.ts';
import { Looks } from '../../src/looks.ts';
import { tick as senseTick } from '../../src/senses.ts';
import { refuelRound, takeCoalFromChests, type CoalHands, type RefuelHands } from '../../src/routines/refuel.ts';
import { defaultTools, type Hands } from '../../../agent/src/tools.ts';
import { evaluate, type Charter } from '../../../agent/src/goals.ts';

const ctx = await connect();
const { p, truth } = ctx;
after(async () => { await p.releaseAll().catch(() => {}); await p.closeGui().catch(() => {}); await p.clearCursor().catch(() => {}); p.close(); ctx.rcon.close(); });
const home = await arena(truth);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const looks = new Looks(p);
const hands = Object.assign(p, { looks });
const tools = defaultTools();
type Ent = { name: string; position: { x: number; y: number } };

async function build(name: string, dx: number, dy: number, coal = 0): Promise<Ent> {
  const x = Math.floor(home.x) + dx + 1, y = Math.floor(home.y) + dy + 1;
  await truth(`local e = P.surface.create_entity{name = '${name}', position = {${x}, ${y}}, force = P.force}
    if not e then error('cannot create ${name}') end
    if ${coal} > 0 then e.get_fuel_inventory().insert{name = 'coal', count = ${coal}} end return true`);
  return { name, position: { x, y } };
}
const fuelOf = (e: Ent): Promise<number> => truth(`local e = P.surface.find_entities_filtered{position = {${e.position.x}, ${e.position.y}}, radius = 0.3, name = '${e.name}'}[1] return e.get_fuel_inventory().get_item_count('coal')`);
const give = async (n: number) => { await truth(`P.clear_cursor() P.get_main_inventory().clear() P.insert{name = 'coal', count = ${n}} return true`); await sleep(400); };
const clean = () => truth(`for _, e in ipairs(P.surface.find_entities_filtered{position = {${home.x}, ${home.y}}, radius = 40, name = {'stone-furnace', 'burner-mining-drill'}}) do e.destroy() end return true`);
const charter: Charter = { name: 't', version: 1, text: '', profile: {}, goals: [
  { id: 'drills', title: 'drills', kind: 'task', check: { kind: 'state', is: 'has_fuel', entity: 'burner-mining-drill', count: 2, min: 8 } },
  { id: 'furnace', title: 'furnace', kind: 'task', check: { kind: 'state', is: 'has_fuel', entity: 'stone-furnace', count: 1, min: 8 } }] };
const verdicts = async () => { const r = evaluate(charter, { memory: looks.memory, events: [], tick: await senseTick(p.bridge) }); return Object.fromEntries([...r].map(([k, v]) => [k, v.status + ': ' + v.reason])); };
const seconds = async (f: () => Promise<unknown>) => { const t = Date.now(); await f(); return (Date.now() - t) / 1000; };

await clean();

test('insert_into on two drills and a furnace: the goal check is done with no further look, and the recorded fuel is the server\'s', async () => {
  const ents = [await build('burner-mining-drill', -5, -3), await build('burner-mining-drill', 5, -3), await build('stone-furnace', 0, 4)];
  looks.memory.forget();
  await give(100);
  for (const e of ents) assert.ok((await looks.at(e)).ok);
  assert.deepEqual(Object.values(await verdicts()).map((v) => v.split(':')[0]), ['not_done', 'not_done']);
  for (const e of ents) {
    const r: any = await tools.get('insert_into')!.run(hands as Hands, { name: e.name, x: e.position.x, y: e.position.y, item: 'coal', count: 12 });
    assert.equal(r.ok, true, JSON.stringify(r));
  }
  const v = await verdicts();
  assert.match(v.drills, /^done/, JSON.stringify(v));
  assert.match(v.furnace, /^done/, JSON.stringify(v));
  const now = { tick: await senseTick(p.bridge), wall: Date.now() };
  for (const e of ents) {
    const f = looks.memory.recall<any>('at', `${e.name}@${e.position.x},${e.position.y}`, now)!;
    assert.equal(f.stale, false);
    assert.equal(f.value.fuel[0].count, await fuelOf(e), e.name + ' recorded fuel equals the server\'s');
  }
});

test('refuel_round over them: the goal check is done with no further look, and each recorded fuel is the server\'s', async () => {
  await clean();
  const ents = [await build('burner-mining-drill', -5, -3, 2), await build('burner-mining-drill', 5, -3, 3), await build('stone-furnace', 0, 4, 1)];
  looks.memory.forget();
  await give(100);
  for (const e of ents) assert.ok((await looks.at(e)).ok);
  const r = await refuelRound(hands as unknown as RefuelHands, { target: 20, reserve: 0, maxSeconds: 120 });
  assert.equal(r.ok, true, JSON.stringify(r));
  const v = await verdicts();
  assert.match(v.drills, /^done/, JSON.stringify(v));
  assert.match(v.furnace, /^done/, JSON.stringify(v));
  for (const e of ents) {
    const f = looks.memory.recall<any>('at', `${e.name}@${e.position.x},${e.position.y}`, { tick: await senseTick(p.bridge), wall: 0 })!;
    assert.equal(f.value.fuel[0].count, await fuelOf(e), e.name);
  }
});

test('put_in_slot: the fact holds the values the window and the hover showed after the change; the cost of the look after the act', async () => {
  await clean();
  const e = await build('stone-furnace', 0, 4, 2);
  await give(100);
  const tag = { name: e.name, x: e.position.x, y: e.position.y };
  const rawHover = await seconds(() => hands.insertInto(e, 'coal', 1));
  const toolHover = await seconds(() => tools.get('insert_into')!.run(hands as Hands, { ...tag, item: 'coal', count: 1 }));
  const rawWin = await seconds(async () => { await hands.openEntity(e); await hands.putInSlot(e, 'fuel', 1, { item: 'coal', n: 2 }); });
  await p.closeGui(); await p.clearCursor();
  const toolWin = await seconds(async () => { await hands.openEntity(e); const r: any = await tools.get('put_in_slot')!.run(hands as Hands, { ...tag, role: 'fuel', slot: 1, item: 'coal', n: 2 }); assert.equal(r.ok, true, JSON.stringify(r)); });
  const f = looks.memory.recall<any>('at', `${e.name}@${e.position.x},${e.position.y}`, { tick: await senseTick(p.bridge), wall: 0 })!;
  assert.equal(f.stale, false);
  assert.equal(f.value.fuel[0].count, await fuelOf(e), 'the open window was read after the change');
  console.log(`added seconds per machine: insert_into hover ${(toolHover - rawHover).toFixed(2)} (raw ${rawHover.toFixed(2)}, tool ${toolHover.toFixed(2)}); put_in_slot window read ${(toolWin - rawWin).toFixed(2)} (raw ${rawWin.toFixed(2)}, tool ${toolWin.toFixed(2)})`);
});

test('a coal chest take (the fuel upkeep\'s first step) leaves the looks at fuelled machines fresh: the goal stays done with no look', async () => {
  await clean();
  looks.memory.forget();
  const ents = [await build('burner-mining-drill', -5, -3, 15), await build('burner-mining-drill', 5, -3, 15), await build('stone-furnace', 0, 4, 15)];
  const cx = Math.floor(home.x) + 8, cy = Math.floor(home.y) + 6;
  await truth(`local c = P.surface.create_entity{name = 'iron-chest', position = {${cx}, ${cy}}, force = P.force} c.insert{name = 'coal', count = 50} P.clear_cursor() P.get_main_inventory().clear() return true`);
  await sleep(400);
  const chest = { name: 'iron-chest', position: { x: cx + 0.5, y: cy + 0.5 } };
  for (const e of [...ents, chest]) assert.ok((await looks.at(e)).ok, e.name);
  assert.match((await verdicts()).drills, /^done/);
  const carried = async () => ((await hands.self()).inventory as { name: string; count: number }[]).filter((i) => i.name === 'coal').reduce((s, i) => s + i.count, 0);
  const coalHands: CoalHands = { position: async () => (await hands.self()).position, carried, walkTo: (to: { x: number; y: number }, tol?: number, ms?: number) => hands.walkTo(to, tol, ms), takeFrom: (e: Ent, item: string) => hands.takeFrom(e, item),
    changed: (k: string) => looks.changed(k), look: async (e: Ent) => { await looks.at(e, { refresh: true }); } } as unknown as CoalHands;
  const r = await takeCoalFromChests(coalHands, looks.memory, { now: { tick: await senseTick(p.bridge), wall: 0 }, need: 20, left: () => 60000, keep: 0 });
  assert.ok(r.carried > 0, JSON.stringify(r));
  const v = await verdicts();
  assert.match(v.drills, /^done/, JSON.stringify(v));
  assert.match(v.furnace, /^done/, JSON.stringify(v));
});
