// Unit: input tracking of Player with a fake bridge (releaseAll, ctrlClick release on failure).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Player } from '../../src/player.ts';

type Req = Record<string, any>;
function fake(failWhen?: (r: Req) => boolean) {
  const sent: Req[] = [];
  const bridge = { raw: async (r: Req) => { sent.push(r); return failWhen?.(r) ? { ok: false, error: 'boom' } : { ok: true }; }, close() {} };
  const p = new Player(bridge as any, 't');
  p.timeoutMs = 200;
  return { p, sent };
}
const steps = (sent: Req[]) => sent.flatMap((r) => (r.op === 'seq' ? r.steps : [r]));
const downs = (r: Req) => steps([r]).filter((s) => s.down === true);

test('releaseAll with nothing held sends nothing', async () => {
  const { p, sent } = fake();
  await p.releaseAll();
  assert.equal(sent.length, 0);
});

test('releaseAll releases exactly the keys and buttons still down', async () => {
  const { p, sent } = fake();
  await p.key('move-right', true);
  await p.key('move-up', true);
  await p.key('move-up', false);
  await p.seq([{ op: 'mouse_button', button: 3, down: true }]);
  await p.tap('E'); // down and up: not held
  sent.length = 0;
  await p.releaseAll();
  assert.deepEqual(steps(sent), [{ op: 'key', key: 'D', down: false }, { op: 'mouse_button', button: 3, down: false }]);
  sent.length = 0;
  await p.releaseAll(); // cleared
  assert.equal(sent.length, 0);
});

test('ctrlClick that fails after Ctrl went down releases Ctrl and the button', async () => {
  const { p, sent } = fake((r) => r.op === 'seq' && downs(r).some((s) => s.key === 'Left Ctrl'));
  await assert.rejects(p.ctrlClick({ x: 5, y: 5 }), /boom/);
  const after = steps(sent.slice(1));
  assert.ok(after.some((s) => s.op === 'key' && s.key === 'Left Ctrl' && s.down === false), 'Ctrl release sent');
  assert.ok(after.some((s) => s.op === 'mouse_button' && s.down === false), 'button release sent');
});

test('ctrlClick that succeeds sends one request and nothing extra', async () => {
  const { p, sent } = fake();
  await p.ctrlClick({ x: 5, y: 5 });
  const input = () => sent.filter((r) => r.op !== 'lua'); // the alive check before an input call is a read (lua), not input
  assert.equal(input().length, 1);
  await p.releaseAll();
  assert.equal(input().length, 1); // nothing left held
});

test('a failed release throws instead of being swallowed', async () => {
  let fail = false;
  const { p } = fake(() => fail);
  await p.key('A', true);
  fail = true;
  await assert.rejects(p.releaseAll(), /boom/);
});
