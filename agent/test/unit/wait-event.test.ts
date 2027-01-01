// Unit: wait_until for a request and a rocket, the cap on plain seconds, and the refusal of a call that keeps failing (tools.ts).
import test from 'node:test';
import assert from 'node:assert/strict';
import { EVENT_POLL_S, notAgain, REPEAT_MS, SECONDS_WAIT_S, waitUntilTool, type EventLooks, type Tool } from '../../src/tools.ts';
import type { Waiter } from '../../src/filler.ts';
import { fakeHands } from './helpers.ts';

const input = (until: string, what: string, where: string, max_seconds = 100) => ({ until, what, where, count: 0, max_seconds });

/** The tool on a simulated clock; each look takes the next answer, the last one stays. */
function waiting(answers: boolean[]) {
  let t = 0;
  const looks: string[] = [];
  const eye = async (kind: string) => { looks.push(kind); return { met: answers.length > 1 ? answers.shift()! : answers[0]!, seen: kind }; };
  const events: EventLooks = { silo: () => eye('silo'), chest: () => eye('chest'), hub: () => eye('hub') };
  const tool = waitUntilTool(undefined, undefined, undefined, events, async (ms) => { t += ms; }, () => t);
  return { looks, run: (i: Record<string, unknown>) => tool.run(fakeHands().hands, i) as Promise<any> };
}

test('wait_until request: looks at the chest or hub window until the request is met, or the time runs out', async () => {
  const chest = waiting([false, false, true]);
  const r = await chest.run(input('request', 'iron-plate', 'requester-chest@1.5,2'));
  assert.deepEqual([r.held, r.waited_seconds, chest.looks], [true, 2 * EVENT_POLL_S, ['chest', 'chest', 'chest']]);
  const hub = waiting([false]);
  const out = await hub.run(input('request', 'Rex', '', 20));
  assert.deepEqual([out.held, out.waited_seconds, hub.looks], [false, 20, ['hub', 'hub', 'hub']]);
});

test('wait_until rocket: ends when the silo is idle again, and needs the silo', async () => {
  const w = waiting([false, true]);
  assert.equal((await w.run(input('rocket', '', 'rocket-silo@0,0'))).held, true);
  assert.deepEqual(w.looks, ['silo', 'silo']);
  assert.match((await w.run(input('rocket', '', ''))).reason, /name@x,y/);
});

test(`wait_until seconds: never more than ${SECONDS_WAIT_S}`, async () => {
  let asked = 0;
  const waiter = { wait: async (_c: unknown, max: number) => { asked = max; return { held: null, waited: max, idle: max, lines: ['a', 'b'] }; } } as unknown as Waiter;
  await waitUntilTool(waiter).run(fakeHands().hands, input('seconds', '', '', 150));
  assert.equal(asked, SECONDS_WAIT_S);
  assert.equal(SECONDS_WAIT_S, 30);
});

test('a call that failed twice in 10 minutes with the same reason is answered unchanged, without running', async () => {
  let t = 0, ran = 0;
  const failing: Tool = { name: 'place', description: '', input_schema: { type: 'object', properties: {}, required: [], additionalProperties: false }, run: async () => { ran++; return { ok: false, reason: 'blocked by a rock' }; } };
  const tool = notAgain(failing, () => t), { hands } = fakeHands();
  const call = (x: number, reason = 'why') => tool.run(hands, { x, reason });
  await call(1);
  await call(1, 'another why');
  assert.deepEqual(await call(1), { ok: false, reason: 'unchanged: blocked by a rock; change the place, the item or the tool' });
  assert.equal(ran, 2);
  await call(2);
  assert.equal(ran, 3, 'other arguments run');
  await call(2);
  t = REPEAT_MS;
  await call(2);
  assert.equal(ran, 5, 'after ten minutes it runs again');
});

const failingTool = (name: string, run: Tool['run']): Tool => ({ name, description: '', input_schema: { type: 'object', properties: {}, required: [], additionalProperties: false }, run });

test('a refusal is given once: the next identical call runs, and works when the cause is gone', async () => {
  let gone = false, ran = 0;
  const tool = notAgain(failingTool('place', async () => { ran++; return gone ? { ok: true } : { ok: false, reason: 'you have no furnace' }; }), () => 0), { hands } = fakeHands();
  const call = () => tool.run(hands, { x: 1 }) as Promise<any>;
  await call();
  await call();
  gone = true;
  assert.match((await call()).reason, /^unchanged/);
  assert.equal((await call()).ok, true);
  assert.equal(ran, 3);
});

test('calls meant to be repeated are never refused', async () => {
  for (const name of ['walk_to', 'fight', 'close_gui', 'look_at', 'clear_nest']) {
    let ran = 0;
    const tool = notAgain(failingTool(name, async () => { ran++; return { ok: false, reason: 'no' }; })), { hands } = fakeHands();
    for (let n = 0; n < 3; n++) await tool.run(hands, {});
    assert.equal(ran, 3, name);
  }
});

test('a failure of a stopped call is not counted', async () => {
  let ran = 0;
  const tool = notAgain(failingTool('place', async () => { ran++; return { ok: false, reason: 'stopped' }; })), { hands } = fakeHands();
  const stop = new AbortController();
  stop.abort('chat');
  for (let n = 0; n < 3; n++) await tool.run(hands, {}, { signal: stop.signal } as any);
  assert.equal(ran, 3);
});

test('wait_until request: stopped while waiting, it ends interrupted without another look', async () => {
  const stop = new AbortController();
  let looked = 0;
  const eye = async () => (++looked > 1 ? { reason: 'the window was not read' } : { met: false, seen: 'none yet' });
  const tool = waitUntilTool(undefined, undefined, undefined, { silo: eye, chest: eye, hub: eye }, async () => { stop.abort('chat'); }, () => 0);
  const r = await tool.run(fakeHands().hands, input('request', 'Rex', ''), { signal: stop.signal } as any) as any;
  assert.deepEqual([r.ok, r.held, r.interrupted, looked], [true, false, 'chat', 1]);
});
