// Unit: a mouse position that is no number is refused before anything is sent, and the map is not dragged towards one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Player } from '../../src/player.ts';
import { Looks } from '../../src/looks.ts';
import type { Bridge, Step } from '../../src/bridge.ts';

/** The real Player on a bridge that answers everything and keeps the input it got. */
function player() {
  const sent: Step[] = [];
  const bridge = { raw: async (r: Step) => {
    if (r.op !== 'lua') { sent.push(r); return { ok: true }; }
    return { ok: true, result: JSON.stringify({ alive: true, position: { x: 0, y: 0 }, zoom: 1, density: 1, render_mode: 'chart' }) };
  }, close() {} } as unknown as Bridge;
  const p = new Player(bridge, 't');
  p.window = { w: 1280, h: 720, pxPerPt: 1 };
  return { p, sent };
}

test('call refuses a mouse op with NaN, infinity or a missing coordinate and names it', async () => {
  const { p, sent } = player();
  await assert.rejects(p.call({ op: 'mouse_move', x: NaN, y: 5 }), /mouse_move with x = NaN; nothing was sent/);
  await assert.rejects(p.call({ op: 'mouse_move', x: 5 }), /mouse_move with y = undefined/);
  await assert.rejects(p.call({ op: 'mouse_wheel', x: 0, y: -Infinity }), /mouse_wheel with y = -Infinity/);
  await assert.rejects(p.moveMouse({ x: 1, y: NaN }), /mouse_move with y = NaN/);
  assert.deepEqual(sent, []);
});

test('seq refuses the whole gesture, so no button goes down, and says which step', async () => {
  const { p, sent } = player();
  const drag = (x: number): Step[] => [{ op: 'mouse_move', x: 1, y: 1 }, { op: 'mouse_button', button: 1, down: true }, { op: 'mouse_move', x, y: 1 }, { op: 'mouse_button', button: 1, down: false }];
  await assert.rejects(p.seq(drag(NaN)), /bridge seq: step 2 of 4: mouse_move with x = NaN; nothing was sent/);
  await p.releaseAll();
  assert.deepEqual(sent, [], 'nothing was held, so nothing is released');
  await p.seq(drag(0));
  assert.equal(sent.length, 1);
});

test('a map look at an area without numbers fails with a reason and sends no input', async () => {
  const { p, sent } = player();
  const r = await (new Looks(p) as any).panTo({ x: NaN, y: NaN });
  assert.deepEqual(r, { ok: false, reason: 'no place to pan the map to: NaN,NaN' });
  assert.deepEqual(sent, []);
});
