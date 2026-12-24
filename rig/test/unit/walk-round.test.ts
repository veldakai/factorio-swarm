// Unit: the long way of the real Player.walkTo over a fake bridge and map: no second search of an unreachable
// target, the distance of an interrupted walk, the time cap of the whole call.
import './skip-waits.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detourNote, Player } from '../../src/player.ts';
import { readThreats, seedNests } from '../../src/threats.ts';
import { Cancelled } from '../../src/cancel.ts';

type Pos = { x: number; y: number };
/** A player standing at 0,0 whose near planner finds nothing, over a map with the given solid tiles. */
function fake(solid: (x: number, y: number) => boolean = () => false, nests: { x: number; y: number; worm: boolean }[] = []) {
  const reads = { blocks: 0 };
  const bridge = {
    raw: async (r: { op: string; code: string }) => {
      const a = JSON.parse(/\[==\[(.*)\]==\]/.exec(r.code)![1]);
      if (!r.code.includes('find_tiles_filtered')) return { ok: true, result: JSON.stringify({ nests, own: {}, polluted: {}, turrets: {} }) };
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

test('a target in a lake is searched once: not for the wider circles, not on a repeat within 60 seconds', async () => {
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
  Date.now = () => real() + 60_000;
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

test('an interrupted long walk says how near to a nest its way passed, and that nests could not be read', async () => {
  // Walls leave only a gap 30 tiles from the nest: the way keeps 25.
  const { p } = fake((x, y) => x === 60 && Math.abs(y) > 3, [{ x: 60.5, y: 30.5, worm: false }]);
  p.walkTo = async (w: Pos) => ({ ok: false, reason: 'stopped: something more important came up', interrupted: 'takeover', position: { x: 10, y: 0.5 }, distance: Math.abs(w.x - 10) });
  const near = await p.walkRound({ x: 120.5, y: 0.5 }, 0.5, 60000, Date.now(), failed);
  assert.deepEqual(near, { ok: false, interrupted: 'takeover', position: { x: 10, y: 0.5 }, distance: 110.5,
    reason: 'stopped: something more important came up; there was no other way: it passes within 45 tiles of a nest or worm, keeping 25' });
  p.foes = async () => { throw new Error('gone'); };
  const unread = await p.walkRound({ x: 120.5, y: 0.5 }, 0.5, 60000, Date.now(), failed);
  assert.equal(unread.reason, 'stopped: something more important came up; nests could not be read (gone): the way may pass them');
});

test('the 110 s cap counts the walking done before the long way', async () => {
  const { p } = fake();
  let given = 0;
  p.walkTo = async (_w: Pos, _t: number, ms: number) => { given = ms; return { ok: false, reason: 'stopped', interrupted: 'chat', position: { x: 0.5, y: 0.5 } }; };
  await p.walkRound({ x: 440.5, y: 0.5 }, 0.5, 60000, Date.now() - 8000, failed);
  assert.ok(given <= 102000 && given > 99000, String(given));
});

const lake = (x: number, y: number) => Math.hypot(x - 60, y) < 20;
/** Walks twice to the middle of the lake; says whether the second walk searched the map again. */
async function searchesAgain(nests: { x: number; y: number; worm: boolean }[] = [], between: (p: any) => void = () => {}) {
  const { p, reads } = fake(lake, nests);
  await p.walkTo({ x: 60.5, y: 0.5 });
  const once = reads.blocks;
  between(p);
  await p.walkTo({ x: 60.5, y: 0.5 });
  return reads.blocks > once;
}

test('the memory of an unreachable target holds only within 4 tiles of where it failed', async () => {
  const at = (x: number) => (p: any) => { p.view = async () => ({ position: { x, y: 0.5 }, render_mode: 'game' }); };
  assert.equal(await searchesAgain([], at(4.5)), false);
  assert.equal(await searchesAgain([], at(-4)), true);
});

test('a failure with a nest in the way is remembered too', async () => {
  assert.equal(await searchesAgain([{ x: 30.5, y: 90.5, worm: false }]), false);
});

test('a stage towards a far target that found no way is not searched again from the same spot', async () => {
  const { p, reads } = fake((x, y) => Math.hypot(x - 448, y) < 40);
  assert.equal((await p.walkTo({ x: 900.5, y: 0.5 })).ok, false);
  const once = reads.blocks;
  assert.equal((await p.walkTo({ x: 900.5, y: 0.5 }, 20)).ok, false);
  assert.equal(reads.blocks, once);
});

test('a walk stopped while the map was searched returns interrupted and walks no leg', async () => {
  const { p } = fake();
  let stop = false, legs = 0;
  p.stopped = () => (stop ? new Cancelled('chat') : undefined);
  const raw = p.bridge.raw;
  p.bridge.raw = async (r: { op: string; code: string }) => { if (r.code.includes('find_tiles_filtered')) stop = true; return raw(r); };
  p.walkTo = async () => { legs++; return { ok: true, position: { x: 0, y: 0 } }; };
  await assert.rejects(p.walkRound({ x: 100.5, y: 0.5 }, 0.5, 60000, Date.now(), failed), Cancelled);
  assert.equal(legs, 0);
});

test('10,000 blocked tiles and a walled-in target: the search never holds the process for 300 ms; a repeat reads nothing', async () => {
  const cage = (x: number, y: number) => Math.max(Math.abs(x - 300), Math.abs(y)) === 3 || (x * 7 + y * 13) % 41 === 0 && Math.abs(x - 150) < 160 && Math.abs(y) < 130;
  const { p, reads } = fake(cage);
  let last = performance.now(), worst = 0, on = true;
  const beat = () => { const now = performance.now(); worst = Math.max(worst, now - last); last = now; if (on) setImmediate(beat); };
  setImmediate(beat);
  assert.equal((await p.walkTo({ x: 300.5, y: 0.5 })).ok, false);
  on = false;
  assert.ok(worst < 300, `held for ${Math.round(worst)} ms`);
  const once = reads.blocks;
  assert.ok(once > 0);
  assert.equal((await p.walkTo({ x: 300.5, y: 0.5 })).ok, false);
  assert.equal(reads.blocks, once);
});

test('a walk to an attack is never refused from memory', async () => {
  assert.equal(await searchesAgain([{ x: 60.5, y: 0.5, worm: false }]), true);
});

test('nests under fog are only those seen before: the sense is told what the agent remembers', async () => {
  const sent: { code: string; known: unknown[] }[] = [];
  const nest = { x: 10, y: 10, worm: false };
  let listed: unknown[] = [nest];
  const bridge = {
    raw: async (r: { code: string }) => {
      sent.push({ code: r.code, known: JSON.parse(/\[==\[(.*)\]==\]/.exec(r.code)![1]).known });
      return { ok: true, result: JSON.stringify({ nests: listed, own: {}, polluted: {}, turrets: {} }) };
    },
  };
  const box = { left_top: { x: 0, y: 0 }, right_bottom: { x: 100, y: 100 } };
  const read = () => readThreats(bridge as never, 't', box);
  await read();
  await read();
  listed = []; // seen again, and gone
  await read();
  await read();
  assert.deepEqual(sent.map((s) => s.known), [[], [nest], [nest], []]);
  assert.match(sent[0].code, /is_chunk_visible\(surf, chunk\(p\.x, p\.y\)\) then nests/);
});

test('after a restart the nests the agent remembers are told to the sense; a later seed does not bring back a gone one', async () => {
  const known: unknown[] = [];
  const bridge = { raw: async (r: { code: string }) => { known.push(JSON.parse(/\[==\[(.*)\]==\]/.exec(r.code)![1]).known); return { ok: true, result: JSON.stringify({ nests: [], own: {}, polluted: {}, turrets: {} }) }; } };
  const nest = { x: 10, y: 10, worm: false }, box = { left_top: { x: 0, y: 0 }, right_bottom: { x: 100, y: 100 } };
  seedNests(bridge as never, [nest]);
  await readThreats(bridge as never, 't', box);
  seedNests(bridge as never, [nest]);
  await readThreats(bridge as never, 't', box);
  assert.deepEqual(known, [[nest], []]);
});

test('a detour is named above twice the straight way and from 40 tiles longer', () => {
  const a = { x: 0, y: 0 }, at = (x: number) => ({ x, y: 0 });
  assert.equal(detourNote(58, a, at(18), []), 'long detour, 58 tiles for 18 straight: water or buildings in the way');
  assert.equal(detourNote(57, a, at(18), []), undefined);
  assert.equal(detourNote(120, a, at(60), []), undefined);
  assert.equal(detourNote(129, a, at(18), [{ x: 9, y: 200 }, { x: 9.2, y: 30 }]), 'long detour, 129 tiles for 18 straight: nest or enemies at 9,30');
});

test('the long way round says how far it went', async () => {
  const { p } = fake((x, y) => x === 9 && Math.abs(y) < 60);
  p.walkTo = async (w: Pos) => ({ ok: true, position: w });
  const r = await p.walkRound({ x: 18.5, y: 0.5 }, 0.5, 60000, Date.now(), { ...failed, distance: 18 });
  assert.equal(r.ok, true);
  assert.match(r.note, /^long detour, 1\d\d tiles for 18 straight: water or buildings in the way$/);
});
