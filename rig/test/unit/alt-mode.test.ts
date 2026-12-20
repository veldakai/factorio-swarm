// Unit: ready() turns alt mode on with at most two presses of the toggle key, and never presses when it is already on.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Player } from '../../src/player.ts';

type Req = Record<string, any>;
/** A fake client: alt mode starts as given; each Left Alt tap flips it when the press "works". */
function fake(start: boolean, works = true, readThrows = false) {
  let on = start, presses = 0;
  const sent: Req[] = [];
  const bridge = { raw: async (r: Req) => {
    sent.push(r);
    if (r.op === 'lua') { if (readThrows) throw new Error('socket closed'); return { ok: true, result: JSON.stringify({ on }) }; }
    if (r.op === 'seq') for (const s of r.steps) if (s.op === 'key' && s.key === 'Left Option' && s.down === true) { presses++; if (works) on = !on; }
    return { ok: true };
  }, close() {} };
  return { p: new Player(bridge as any, 't'), sent, presses: () => presses, on: () => on };
}

test('alt mode off: one press, then it reads on', async () => {
  const f = fake(false);
  assert.equal(await f.p.ensureAltMode(), true);
  assert.equal(f.presses(), 1);
});
test('alt mode already on: no press, and a second call does not turn it off', async () => {
  const f = fake(true);
  assert.equal(await f.p.ensureAltMode(), true);
  assert.equal(await f.p.ensureAltMode(), true);
  assert.equal(f.presses(), 0);
  assert.equal(f.on(), true);
});
test('a press that does nothing: two attempts at most, no throw', async () => {
  const f = fake(false, false);
  assert.equal(await f.p.ensureAltMode(), false);
  assert.equal(f.presses(), 2);
});
test('a failing read never fails the run and presses nothing', async () => {
  const f = fake(false, true, true);
  assert.equal(await f.p.ensureAltMode(), false);
  assert.equal(f.presses(), 0);
});
test('the read is read-only Lua', async () => {
  const f = fake(true);
  await f.p.ensureAltMode();
  const code = f.sent.find((r) => r.op === 'lua')!.code as string;
  assert.ok(/show_entity_info/.test(code) && !/show_entity_info\s*=[^=]/.test(code));
});
