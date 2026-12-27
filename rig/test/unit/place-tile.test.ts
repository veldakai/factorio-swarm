// Unit: the real Player.place with a tile item on a small fake client: one tile is laid with the brush made small, checked by the
// tile name and the bag; a tile that does not take it, or an item that lays nothing, is told plainly.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Cancelled } from '../../src/cancel.ts';
import { notePlace } from '../../src/place.ts';
import { Player } from '../../src/player.ts';

function client(o: { tile?: string; accepts?: boolean; perClick?: number; result?: string | false }) {
  const st = { tile: o.tile ?? 'water-shallow', bag: 20, cursor: null as string | null, smaller: 0, clicks: 0 };
  const bridge = { close() {}, raw: async (r: any) => {
    if (r.op !== 'lua') return { ok: true };
    const is = (v: unknown) => ({ ok: true, result: JSON.stringify(v) });
    if (r.code.includes('place_as_tile_result')) return is({ name: false, rot: false, tile: o.result ?? 'landfill' });
    if (r.code.includes('tile_here')) return is({ tile_here: st.tile });
    return { ok: false, error: 'not in this fake' };
  } };
  const p = new Player(bridge as any, 'a1') as any;
  p.self = async () => ({ position: { x: 0, y: 0 }, reach: { build: 10 }, cursor: st.cursor ? { name: st.cursor, count: st.bag } : null });
  p.standForClick = async () => ({ ok: true, moved: false });
  p.pickItem = async (i: string) => { st.cursor = i; return { ok: true, count: st.bag }; };
  p.closeGui = async () => ({ ok: true });
  p.tap = async (k: string) => { if (k === 'brush-smaller') st.smaller++; };
  p.held = async () => st.bag;
  p.hover = async () => ({ ok: true, screen: { x: 1, y: 1 } });
  p.aim = async () => ({ ok: true, screen: { x: 1, y: 1 } });
  p.click = async () => { st.clicks++; if (o.accepts !== false) { st.bag -= o.perClick ?? 1; st.tile = 'landfill'; } };
  p.clearCursor = async () => { st.cursor = null; return { ok: true }; };
  return { p: p as Player, st };
}

test('place: a tile item lays one tile with a small brush and empties the hand', async () => {
  const { p, st } = client({});
  const r = await p.place('landfill', { x: 3.2, y: -0.4 });
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual(r.tile, { name: 'landfill', was: 'water-shallow', laid: 1, x: 3.5, y: -0.5 });
  assert.deepEqual([st.clicks, st.smaller, st.cursor], [1, 8, null]);
});

test('place: a tile that does not take the item is named', async () => {
  const { p, st } = client({ tile: 'deepwater', accepts: false });
  const r = await p.place('landfill', { x: 3, y: 0 });
  assert.ok(!r.ok && /no tile laid: landfill was not accepted on deepwater/.test(r.reason), JSON.stringify(r));
  assert.equal(st.cursor, null);
});

test('place: the same tile already there costs no click', async () => {
  const { p, st } = client({ tile: 'landfill' });
  const r = await p.place('landfill', { x: 3, y: 0 });
  assert.ok(!r.ok && /already laid/.test(r.reason), JSON.stringify(r));
  assert.equal(st.clicks, 0);
});

test('place: more than one item taken is counted', async () => {
  const r = await client({ perClick: 4 }).p.place('landfill', { x: 3, y: 0 });
  assert.ok(r.ok && r.tile?.laid === 4, JSON.stringify(r));
});

test('place: an item that is neither a building nor a tile cannot be placed', async () => {
  const r = await client({ result: false }).p.place('iron-plate', { x: 3, y: 0 });
  assert.ok(!r.ok && r.reason === 'item cannot be placed', JSON.stringify(r));
});

test('place: a tile in a demolisher area is refused with the reason a building gets, before anything is picked', async () => {
  const { p, st } = client({}) as any;
  const bridge = (p as any).bridge, raw = bridge.raw;
  bridge.raw = async (r: any) => r.op === 'lua' && r.code.includes('get_territories')
    ? { ok: true, result: JSON.stringify({ surface: 'vulcanus', areas: [[[0, 0], [0, -1]]], dark: {} }) }
    : r.op === 'lua' && r.code.includes('entity') && r.code.includes('supports_direction') && !r.code.includes('place_as_tile_result') ? { ok: true, result: '{}' }
    : raw(r);
  notePlace(bridge, { surface: 'vulcanus' });
  const r = await p.place('landfill', { x: 3, y: 0 });
  assert.ok(!r.ok && /^not built: 3\.5, 0\.5 lies in /.test(r.reason), JSON.stringify(r));
  assert.deepEqual([st.clicks, st.cursor], [0, null]);
});

test('place: a stop while the floor item is in the hand empties it and is thrown on', async () => {
  const { p, st } = client({}) as any;
  (p as any).hover = async () => { throw new Cancelled('chat'); };
  await assert.rejects(p.place('landfill', { x: 3, y: 0 }), Cancelled);
  assert.equal(st.cursor, null);
});

test('place: a hand that cannot be emptied is reported, also with a laid tile', async () => {
  for (const accepts of [true, false]) {
    const { p } = client({ accepts }) as any;
    (p as any).clearCursor = async () => ({ ok: false, reason: 'cursor not cleared' });
    const r = await p.place('landfill', { x: 3, y: 0 });
    assert.equal(r.ok, accepts);
    assert.match(accepts ? (r as any).note : (r as any).reason, /cursor not cleared/);
  }
});
