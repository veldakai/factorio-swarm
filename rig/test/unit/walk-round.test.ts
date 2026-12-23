// Unit: the long way of the real Player.walkTo over a fake bridge and map: no second search of an unreachable
// target, the distance of an interrupted walk, the time cap of the whole call.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Player } from '../../src/player.ts';

type Pos = { x: number; y: number };
/** A player standing at 0,0 whose near planner finds nothing, over a map with the given solid tiles. */
function fake(solid: (x: number, y: number) => boolean = () => false) {
  const reads = { blocks: 0 };
  const bridge = {
    raw: async (r: { op: string; code: string }) => {
      const a = JSON.parse(/\[==\[(.*)\]==\]/.exec(r.code)![1]);
      if (!r.code.includes('find_tiles_filtered')) return { ok: true, result: JSON.stringify({ nests: {}, own: {}, polluted: {}, turrets: {} }) };
      reads.blocks++;
      let cells = '';
      for (let y = a.y; y < a.y + a.size; y++) for (let x = a.x; x < a.x + a.size; x++) cells += solid(x, y) ? '1' : '0';
      return { ok: true, result: JSON.stringify({ cells }) };
    },
  };
  const p = new Player(bridge as never, 't') as any;
  p.view = async () => ({ position: { x: 0.5, y: 0.5 }, render_mode: 'game' });
  p.seq = async () => {};
  p.plan = async () => { p.lastObstacles = { boxes: [], water: [] }; return null; };
  return { p, reads };
}
const failed = { ok: false, reason: 'no path', position: { x: 0.5, y: 0.5 }, distance: 400 };

test('a target in a lake is searched once: not for the wider circles, not on a repeat within 5 minutes', async () => {
  const { p, reads } = fake((x, y) => Math.hypot(x - 60, y) < 20);
  const first = await p.walkTo({ x: 60.5, y: 0.5 });
  assert.equal(first.ok, false);
  const once = reads.blocks;
  assert.ok(once > 0);
  for (const near of [2, 4, 6, 0.5]) {
    const r = await p.walkTo({ x: 60.5, y: 0.5 }, near);
    assert.equal(r.ok, false);
    assert.match(r.reason, /^(no path|cannot be reached).*the map showed no way there/);
  }
  assert.equal(reads.blocks, once);
  const real = Date.now;
  Date.now = () => real() + 5 * 60_000;
  try { await p.walkTo({ x: 60.5, y: 0.5 }); } finally { Date.now = real; }
  assert.equal(reads.blocks, 2 * once);
});

test('an interrupted long walk reports the distance to the target, not to the way point', async () => {
  const { p } = fake();
  p.walkTo = async (w: Pos) => ({ ok: false, reason: 'stopped', interrupted: 'chat', position: { x: 10, y: 0.5 }, distance: Math.abs(w.x - 10) });
  const r = await p.walkRound({ x: 400.5, y: 0.5 }, 0.5, 60000, Date.now(), failed);
  assert.equal(r.interrupted, 'chat');
  assert.equal(r.distance, 390.5);
});

test('the 110 s cap counts the walking done before the long way', async () => {
  const { p } = fake();
  let given = 0;
  p.walkTo = async (_w: Pos, _t: number, ms: number) => { given = ms; return { ok: false, reason: 'stopped', interrupted: 'chat', position: { x: 0.5, y: 0.5 } }; };
  await p.walkRound({ x: 440.5, y: 0.5 }, 0.5, 60000, Date.now() - 8000, failed);
  assert.ok(given <= 102000 && given > 99000, String(given));
});
