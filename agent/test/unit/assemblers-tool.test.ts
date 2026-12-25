// Unit: the build_assemblers tool around the routine: its arguments, the deadline, and that its result counts as a change of the world. The
// routine is tested in rig/test.
import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultTools, rowFlowOut, validateInput } from '../../src/tools.ts';
import { madeAChange } from '../../src/team.ts';
import { ASSEMBLERS_SECONDS } from '../../../rig/src/routines/assembler-row.ts';
import { fakeHands } from './helpers.ts';

const input = (more: object = {}) => ({
  recipe: 'automation-science-pack', machines: 10, machine: 'assembling-machine-1', start_x: 1, start_y: 1, grows: 'east', side: 'right', input_a: '1.5, -9.5, south', input_b: 'chest', input_c: 'none',
  output: 'labs', labs: 10, power_from: 'nearest', dry_run: false, reason: '', ...more,
});
const tool = defaultTools().get('build_assemblers')!;

test('arguments: 1 and 12 machines, 0 and 10 labs pass, one more or less does not; the deadline covers the routine', () => {
  for (const o of [{ machines: 1 }, { machines: 12 }, { labs: 0 }, { labs: 10 }]) assert.equal(validateInput(tool.input_schema, input(o)), null);
  for (const o of [{ machines: 0 }, { machines: 13 }, { labs: 11 }, { machine: 'assembling-machine-3' }, { side: 'north' }]) assert.ok(validateInput(tool.input_schema, input(o)), JSON.stringify(o));
  assert.ok(tool.deadlineSeconds!(input()) > ASSEMBLERS_SECONDS);
});

test('inputs that cannot be read are refused by name before the hands move', async () => {
  const f = fakeHands();
  for (const [o, re] of [[{ input_a: '1.5, -9.5' }, /input_a must be/], [{ input_b: 'belt' }, /input_b must be/], [{ input_a: 'none' }, /in order/], [{ power_from: 'boiler' }, /power_from/]] as const) {
    const r = await tool.run(f.hands, input(o)) as any;
    assert.ok(!r.ok && re.test(r.reason), JSON.stringify(r));
  }
  assert.deepEqual(f.calls.filter((c) => ['place', 'walkTo', 'closeGui', 'mine'].includes(String(c[0]))), []);
});

test('the builders count as a change of the world, a refused call does not', () => {
  const turn = (name: string, ok: boolean) => [{ role: 'assistant', content: [{ type: 'tool_use', id: 't', name, input: {} }] }, { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: JSON.stringify({ ok }) }] }] as any;
  for (const name of ['build_plan', 'build_ghosts', 'route_belt', 'long_belt', 'build_smelter', 'build_assemblers', 'build_coal_feed']) { assert.equal(madeAChange(turn(name, true)), true, name); assert.equal(madeAChange(turn(name, false)), false, name); }
});

test('running is not enough: output_seen says whether a product was seen, and next where to look when not', () => {
  const flow = { running: true, output: false, seconds: 1 }, end = { position: { x: 0.5, y: 6.5 }, direction: 'west' as const };
  const row = { start: { x: 0, y: 0 }, first: { x: 2, y: 3 }, last: { x: 6, y: 3 }, chests: [], labs: [], end, packs: null, trees: 0 };
  const belt = rowFlowOut(flow, row) as any;
  assert.ok(belt.running && belt.output_seen === false && /output_end \(0.5, 6.5\)/.test(belt.next), JSON.stringify(belt));
  assert.match((rowFlowOut(flow, { ...row, end: null, chests: [{ x: 2.5, y: 6.5 }] }) as any).next, /chest at 2.5, 6.5/);
  assert.match((rowFlowOut(flow, { ...row, labs: [{ x: 2, y: 9 }] }) as any).next, /lab/);
  assert.match((rowFlowOut({ ...flow, running: false, broken: 'no ingredients: x' }, row) as any).next, /"broken"/);
  assert.deepEqual(rowFlowOut({ ...flow, output: true }, row), { running: true, output_seen: true });
});
