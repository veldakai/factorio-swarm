// Unit: what walking reads off the map, over the real Player and a fake bridge: one threat read per walk_to,
// and a flight step searches nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Player } from '../../../rig/src/player.ts';
import { noBoardHands } from '../../src/hands-guard.ts';
import { flightStep } from '../../src/self-defence.ts';
import { walkTo } from '../../src/tools.ts';

/** A player at 0,0 whose near planner finds nothing, with a lake round 60,0. Counts the reads of the map. */
function fake() {
  const reads = { blocks: 0, threats: [] as number[] };
  const bridge = { raw: async (r: { code: string }) => {
    const a = JSON.parse(/\[==\[(.*)\]==\]/.exec(r.code)![1]);
    if (!r.code.includes('find_tiles_filtered')) {
      reads.threats.push(a.box.right_bottom.x - a.box.left_top.x);
      return { ok: true, result: JSON.stringify({ nests: [], own: {}, polluted: {}, turrets: {} }) };
    }
    reads.blocks++;
    let cells = '';
    for (let y = a.y; y < a.y + a.size; y++) for (let x = a.x; x < a.x + a.size; x++) cells += Math.hypot(x - 60, y) < 20 ? '1' : '0';
    return { ok: true, result: JSON.stringify({ cells }) };
  } };
  const p = new Player(bridge as never, 't') as any;
  p.view = async () => ({ position: { x: 0.5, y: 0.5 }, render_mode: 'game' });
  p.seq = p.letGo = async () => {};
  p.standing = async (at: unknown) => at;
  p.plan = async () => { p.lastObstacles = { boxes: [], water: [] }; return null; };
  return { h: noBoardHands(p), reads };
}

test('walk_to to a target in a lake reads the threats once per call, a repeat only near the target', async () => {
  const { h, reads } = fake(), real = Date.now;
  let skew = 0;
  Date.now = () => real() + skew;
  try {
    for (let call = 1; call <= 3; call++) {
      assert.equal((await walkTo.run(h, { x: 60.5, y: 0.5 }) as { ok: boolean }).ok, false);
      assert.equal(reads.threats.length, call, String(reads.threats));
      skew += 15_000;
    }
  } finally { Date.now = real; }
  assert.deepEqual(reads.threats.slice(1), [90, 90]);
});

test('a flight step never searches the map', async () => {
  const { h, reads } = fake();
  const real = Date.now;
  let t = real();
  Date.now = () => (t += 500); // each look finds no progress for long
  try { assert.equal((await flightStep(h)({ x: 15.5, y: 0.5 }) as { ok: boolean }).ok, false); } finally { Date.now = real; }
  assert.deepEqual([reads.blocks, reads.threats.length], [0, 0]);
});
