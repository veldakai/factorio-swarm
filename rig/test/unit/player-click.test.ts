// Unit: the real Player.mine and Player.place on a small fake client: a building in reach but off the screen is stepped to before it is
// mined, and the second end of a pipe-to-ground pair is turned from the way the game left the first in the hand.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Player } from '../../src/player.ts';

type Pos = { x: number; y: number };
const PTS = 48;
type Ent = { name: string; type: string; position: Pos; direction: number };

function client(ents: Ent[], bag: Record<string, number> = {}) {
  const st = { at: { x: 0, y: 0 }, walks: 0, turned: 0, mining: false, cursor: null as string | null, dir: 0, ents };
  const bridge = { close() {}, raw: async (r: any) => {
    if (r.op !== 'lua') return { ok: true };
    const is = (v: unknown) => ({ ok: true, result: JSON.stringify(v) });
    if (r.code.includes('place_result local pipes') || /local pipes\n/.test(r.code)) return is({ name: 'pipe-to-ground', type: 'pipe-to-ground', rot: true });
    if (r.code.includes('swaps(e.prototype, new)')) return is(false);
    return { ok: false, error: 'not in this fake' };
  } };
  const p = new Player(bridge as any, 'a1') as any;
  p.window = { w: 1280, h: 720, pxPerPt: 2 };
  p.ptsPerTile = () => PTS;
  p.guiRects = async () => [];
  p.view = async () => ({ position: { ...st.at }, zoom: 1.5, render_mode: 'game', density: 2 });
  p.self = async () => ({ tick: 1, position: { ...st.at }, opened: 'none', render_mode: 'game', scale: 1, reach: { build: 10, reach: 10, resource: 2.7 }, mining: { mining: st.mining }, selected: null,
    cursor: st.cursor ? { name: st.cursor, count: 1 } : null, inventory: Object.entries(bag).map(([name, count]) => ({ name, count })) });
  p.nearby = async (r: number, o: any) => st.ents.filter((e) => (!o.names || o.names.includes(e.name)) && Math.hypot(e.position.x - o.center.x, e.position.y - o.center.y) <= r).map((e) => ({ ...e,
    box: { left_top: { x: e.position.x - 0.5, y: e.position.y - 0.5 }, right_bottom: { x: e.position.x + 0.5, y: e.position.y + 0.5 } }, reachable: Math.hypot(e.position.x - st.at.x, e.position.y - st.at.y) <= 10 }));
  p.walkTo = async (to: Pos) => { st.walks++; st.at = { x: to.x, y: to.y }; return { ok: true, position: { ...to } }; };
  const seen = (q: Pos) => Math.abs(q.x - st.at.x) * PTS < 640 && Math.abs(q.y - st.at.y) * PTS < 360;
  p.select = async (e: Ent) => (seen(e.position) ? { ok: true, screen: { x: 1, y: 1 }, at: e.position } : { ok: false, reason: 'off screen' });
  p.hover = async (q: Pos) => (seen(q) ? { ok: true, screen: { x: 1, y: 1 }, selected: null } : { ok: false, reason: 'off screen' });
  let over: Pos = { x: 0, y: 0 };
  p.aim = async (at: Pos) => { over = at; return { ok: true, screen: { x: 1, y: 1 } }; };
  p.moveMouse = async () => {};
  p.call = async (r: any) => { if (r.op === 'mouse_button' && r.down) { st.ents = []; bag['iron-chest'] = 1; } return {}; };
  p.letGo = async () => {};
  p.closeGui = async () => ({ ok: true });
  p.clearCursor = async () => { st.cursor = null; return { ok: true }; };
  p.held = async (i: string) => bag[i] ?? 0;
  p.pickItem = async (i: string) => { if (st.cursor !== i) { st.cursor = i; st.dir = 0; } return { ok: true, count: bag[i] }; };
  p.tap = async (k: string) => { if (k === 'rotate') { st.dir = (st.dir + 4) % 16; st.turned++; } };
  // as measured in the game: the pipe-to-ground left in the hand faces the other way after a click
  p.click = async () => { bag['pipe-to-ground']!--; st.ents.push({ name: 'pipe-to-ground', type: 'pipe-to-ground', position: over, direction: st.dir }); st.dir = (st.dir + 8) % 16; };
  return { p: p as Player, st };
}

test('mine: a building in reach but below the edge of the screen is stepped to first', async () => {
  const chest = { name: 'iron-chest', type: 'container', position: { x: 0.5, y: 8.5 }, direction: 0 }; // 8.5 tiles: in reach, the screen shows 7.5
  const { p, st } = client([chest]);
  const r = await p.mine(chest);
  assert.deepEqual([r.ok, st.walks, st.ents.length], [true, 1, 0], JSON.stringify(r));
});

test('place: the second end of a pair is not turned, the game has turned it in the hand', async () => {
  const { p, st } = client([], { 'pipe-to-ground': 4 });
  const a = await p.place('pipe-to-ground', { x: 2.5, y: 0.5 }, { direction: 'west', keepCursor: true }), turns = st.turned;
  assert.ok(a.ok, JSON.stringify(a));
  const b = await p.place('pipe-to-ground', { x: 5.5, y: 0.5 }, { direction: 'east', keepCursor: true });
  assert.ok(b.ok && b.direction === 'east', JSON.stringify(b));
  assert.equal(st.turned, turns);
});
