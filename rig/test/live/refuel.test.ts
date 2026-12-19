// Live: the refuel round on real burner machines, compared with RCON ground truth (the fuel slot of every machine and the
// coal in the bag), and the tools that keep Memory true (insert_into reads the machine again, place remembers the machine).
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

test('refuel_round keeps the reserve: 25 coal, reserve 10, two empty drills get 15 and 0', async () => {
  await clean();
  const ents = [await build('burner-mining-drill', -4, -3), await build('burner-mining-drill', 5, 3)];
  looks.memory.forget('at');
  await give('coal', 25);
  for (const e of ents) assert.ok((await looks.at(e)).ok);
  const r = await refuelRound(hands as unknown as RefuelHands, { maxSeconds: 120 });
  assert.equal(r.ok, true, JSON.stringify(r));
  const got = (await Promise.all(ents.map(fuelOf))).sort((a, b) => a - b);
  assert.deepEqual(got, [0, 15]);
  assert.equal(await bag(), 10);
});

test('insert_into leaves the fact fresh with the fuel it now holds; place remembers the machine before it is hovered', async () => {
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
  assert.match(known, /stone-furnace at .*you placed it/);
});
