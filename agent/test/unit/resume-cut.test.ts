// Unit: a tool cut off by the call to an attack is never made again by code. After the fight the model is told once which call was cut, how far it
// came when the tool said so, and that the same call goes on.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rest } from '../../../rig/src/cancel.ts';
import { Budget } from '../../src/budget.ts';
import { runTask, type RunTaskOptions } from '../../src/loop.ts';
import { calls, ScriptedModel, say } from '../../src/model.ts';
import { ToolRegistry, type Tool } from '../../src/tools.ts';
import { createTracer } from '../../src/trace.ts';
import { fakeHands } from './helpers.ts';

type World = { alarms: number; ran: string[]; fight: object; stopped: object; defended: number };
/** The alarm goes while alarms are left and a tool other than fight has run for a moment. */
async function run(w: World, script: Parameters<typeof calls>[0][]) {
  const tool = (name: string, body: Tool['run']): Tool => ({ name, description: '', input_schema: { type: 'object', properties: { x: { type: 'number' }, n: { type: 'number' } }, required: [], additionalProperties: false }, run: body }) as unknown as Tool;
  const slow = (name: string) => tool(name, async (_h, i, ctx) => { w.ran.push(`${name} ${JSON.stringify(i)}`); if (w.alarms > 0) await rest(20_000, ctx!.signal); return (ctx!.signal.aborted ? w.stopped : { ok: true, did: name }) as never; });
  const model = new ScriptedModel([...script.map((c) => calls(c)), say('done')]);
  const defence = { alarm: async () => { if (w.alarms <= 0 || !w.ran.length || w.ran.at(-1) === 'fight') return false; w.alarms--; return true; }, defend: async () => { w.defended++; }, lines: () => undefined, whileIdle: () => async () => {} };
  const o: RunTaskOptions = { agent: 'a1', goal: 'g', system: 'S', model, tools: new ToolRegistry().add(slow('walk_to'), slow('build_plan'), slow('mall_cell'), slow('repair_area'), slow('gather'), slow('area_status'), tool('fight', async () => { w.ran.push('fight'); return { reason: '', ...w.fight } as never; }), tool('chat', async () => { w.ran.push('chat'); return { ok: true }; })), hands: fakeHands().hands,
    budget: new Budget({ capUsdPerHour: 100 }), tracer: createTracer({ sink: () => {} }), maxSteps: 10, timeoutMs: 30_000, defence: defence as never };
  const out = await runTask(o);
  assert.equal(out.kind, 'done', JSON.stringify(out));
  /** What the model was given after its n-th turn. */
  const read = (n: number) => (model.requests[n]!.messages.at(-1)!.content as { type: string; content?: string; text?: string }[]).map((b) => b.content ?? b.text ?? '');
  return { read, w };
}
const world = (o: Partial<World> = {}): World => ({ alarms: 1, ran: [], fight: { ok: true }, stopped: { ok: false, reason: 'stopped' }, defended: 0, ...o });
const WALK = 'walk_to {"x":5}';

test('a cut call is not made again by code, neither at once nor after a fight that ended well; the model is told in one line', async () => {
  const { read, w } = await run(world({ stopped: { ok: false, reason: 'walked 40 of 100 tiles' } }), [[['walk_to', { x: 5 }]], [['fight', {}]]]);
  assert.deepEqual(w.ran, [WALK, 'fight']);
  assert.equal(w.defended, 1, 'the body was looked after');
  assert.match(read(1)[0]!, /something needs you at once.*Once no enemy or hit is near that place, the same call goes on with it","interrupted"/);
  assert.equal(read(2).at(-1), '(The attack cut off walk_to({"x":5}), which said: "walked 40 of 100 tiles". Once no enemy or hit is near that place, the same call goes on with it.)');
});

test('a call that goes to a place is called again once that place is calm, any other that goes on without a condition: in the answer and in the line after the fight', async () => {
  for (const [name, at, line] of [...['build_plan', 'mall_cell', 'walk_to'].map((n) => [n, 'Once no enemy or hit is near that place, the same call goes on with it', 'Once no enemy or hit is near that place, the same call goes on with it']),
    ['repair_area', 'The same call goes on with it afterwards', 'The same call goes on with it']] as [string, string, string][]) {
    const { read } = await run(world(), [[[name, { n: 1 }]], [['fight', {}]]]);
    const answer = JSON.parse(read(1)[0]!) as { reason: string };
    assert.ok(answer.reason.endsWith(`. ${at}`), answer.reason);
    assert.equal(read(2).at(-1), `(The attack cut off ${name}({"n":1}), which said: "stopped". ${line}.)`);
  }
});

test('a warning that the same call would confirm is read by the model and never confirmed by code', async () => {
  const warning = 'not done yet: a nest is near the place. The same call again builds all the same';
  const { read, w } = await run(world({ stopped: { ok: false, reason: warning } }), [[['build_plan', { n: 1 }]], [['fight', {}]]]);
  assert.deepEqual(w.ran, ['build_plan {"n":1}', 'fight']);
  assert.ok(read(1)[0]!.includes(warning) && read(2).at(-1)!.includes(warning));
});

test('a call that ended ok when the alarm came is neither made again nor named', async () => {
  const { read, w } = await run(world({ stopped: { ok: true, did: 'all' } }), [[['walk_to', { x: 5 }]], [['fight', {}]]]);
  assert.deepEqual(w.ran, [WALK, 'fight']);
  assert.equal(read(2).length, 1);
});

test('also after a fight that fell back, and with a chat line behind it; for a tool that does its work twice: look first', async () => {
  const back = await run(world({ fight: { ok: false, fell_back: { x: 0, y: 0 } } }), [[['walk_to', { x: 5 }]], [['fight', {}], ['chat', {}]]]);
  assert.deepEqual(back.w.ran, [WALK, 'fight', 'chat']);
  assert.match(back.read(2).at(-1)!, /The attack cut off walk_to\(\{"x":5\}\).*Once no enemy or hit is near that place, the same call goes on with it\./);
  const g = await run(world(), [[['gather', { n: 5 }]], [['fight', {}]]]);
  assert.match(g.read(2).at(-1)!, /The attack cut off gather\(\{"n":5\}\).*Part of it may be done/);
});

test('the model goes on to something else, or makes the call again itself: no line', async () => {
  const other = await run(world(), [[['walk_to', { x: 5 }]], [['gather', { n: 1 }]], [['fight', {}]]]);
  assert.deepEqual(other.w.ran, [WALK, 'gather {"n":1}', 'fight']);
  assert.equal(other.read(3).length, 1);
  const both = await run(world(), [[['walk_to', { x: 5 }]], [['fight', {}], ['walk_to', { x: 5 }]]]);
  assert.deepEqual(both.w.ran, [WALK, 'fight', WALK]);
  assert.equal(both.read(2).length, 2);
});

test('a cut area_status goes on with the same call, and a look with it does not drop the reminder of another cut call', async () => {
  const cut = await run(world(), [[['area_status', { n: 1 }]], [['fight', {}]]]);
  assert.equal(cut.read(2).at(-1), '(The attack cut off area_status({"n":1}), which said: "stopped". The same call goes on with it.)');
  const kept = await run(world(), [[['walk_to', { x: 5 }]], [['area_status', {}]], [['fight', {}]]]);
  assert.deepEqual(kept.w.ran, [WALK, 'area_status {}', 'fight']);
  assert.match(kept.read(3).at(-1)!, /The attack cut off walk_to/);
});
