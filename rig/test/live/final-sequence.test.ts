// Live: the charter driver's final sequence on a real base. The base is built by operator command (drills and furnaces with a
// little coal); the agent looks at each machine, the goals latch, the looks age, and the coded sequence (refuel round, evaluate)
// brings every machine to 20 coal and completes the run without a model call. Compared with RCON ground truth.
import '../../src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { connect, arena } from './fixture.ts';
import { Looks } from '../../src/looks.ts';
import { tick } from '../../src/senses.ts';
import { refuelRound, type RefuelHands } from '../../src/routines/refuel.ts';
import { runCharter } from '../../../agent/src/driver.ts';
import type { Charter } from '../../../agent/src/goals.ts';
import { createTracer, type SpanRecord } from '../../../agent/src/trace.ts';

const ctx = await connect();
const { p, truth } = ctx;
after(async () => { await p.releaseAll().catch(() => {}); await p.closeGui().catch(() => {}); await p.clearCursor().catch(() => {}); p.close(); ctx.rcon.close(); });
const home = await arena(truth);
const looks = new Looks(p);
const hands = Object.assign(p, { looks });
type Ent = { name: string; position: { x: number; y: number } };

async function build(name: string, dx: number, dy: number, coal: number): Promise<Ent> {
  const x = Math.floor(home.x) + dx + 1, y = Math.floor(home.y) + dy + 1;
  await truth(`for _, e in ipairs(P.surface.find_entities_filtered{position = {${x}, ${y}}, radius = 2, name = {'stone-furnace', 'burner-mining-drill'}}) do e.destroy() end
    local e = P.surface.create_entity{name = '${name}', position = {${x}, ${y}}, force = P.force}
    if not e then error('cannot create ${name}') end
    e.get_fuel_inventory().insert{name = 'coal', count = ${coal}} return true`);
  return { name, position: { x, y } };
}
const fuelOf = (e: Ent): Promise<number> => truth(`local e = P.surface.find_entities_filtered{position = {${e.position.x}, ${e.position.y}}, radius = 0.3, name = '${e.name}'}[1] return e.get_fuel_inventory().get_item_count('coal')`);

test('final sequence: stale fuel looks are refreshed by the refuel round, the run completes with no model task', async () => {
  const drills = [await build('burner-mining-drill', -6, -3, 3), await build('burner-mining-drill', 7, 3, 2)];
  const furnace = await build('stone-furnace', -6, 4, 4);
  await truth(`P.get_main_inventory().clear() P.insert{name = 'coal', count = 200} return true`);
  await new Promise((r) => setTimeout(r, 500));
  for (const e of [...drills, furnace]) { assert.ok((await p.walkTo(e.position, 4)).ok); assert.ok((await looks.at(e)).ok, e.name); }
  const charter: Charter = { name: 'fin', version: 1, text: 'Fuel.', profile: {}, goals: [
    { id: 'drills', title: 'Two drills hold fuel', kind: 'task', check: { kind: 'state', is: 'has_fuel', entity: 'burner-mining-drill', count: 2 } },
    { id: 'furnace', title: 'A furnace holds fuel', kind: 'task', check: { kind: 'state', is: 'has_fuel', entity: 'stone-furnace', count: 1 } },
  ] };
  const spans: SpanRecord[] = [];
  let offset = 8000, n = 0, refuel: unknown;
  const out = await runCharter({
    agent: 'c1', charter, memory: looks.memory, events: [], tracer: createTracer({ sink: (r) => spans.push(r) }),
    // the first evaluation is now; later ones are two minutes on until the round has looked again, as if the run had gone on that long
    clock: { tick: async () => (await tick(p.bridge)) + (n++ === 0 ? 0 : offset) },
    where: async () => (await p.self()).position,
    refuelRound: async () => { refuel = await refuelRound(hands as unknown as RefuelHands, { maxSeconds: 120 }); offset = 0; return refuel; },
    runOne: async () => { throw new Error('the model must not be asked'); },
  });
  assert.equal(out.outcome, 'complete', JSON.stringify(out.goals));
  assert.equal(out.tasks, 0);
  for (const e of [...drills, furnace]) assert.equal(await fuelOf(e), 20, e.name);
  const seq = spans.find((s) => s.name === 'final_sequence')!;
  assert.ok(seq, 'a final_sequence span');
  assert.match(String(seq.attributes['swarm.refuel']), /"ok":true/);
  assert.equal(seq.attributes['swarm.finals_open_after'], 0);
  const evals = spans.filter((s) => s.name === 'evaluate');
  assert.equal(evals[evals.length - 1].attributes['swarm.finals_open'], 0); // the evaluate span of the sequence saw every final check hold
});
