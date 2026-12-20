// Unit: where to stand for a click (clickBox, clickable, standPoint, inGuiBand) at the measured window 1280 x 720, zoom 1.5.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Pos } from '../../src/senses.ts';
import { fallbackGui, clickBox, clickable, standPoint, inGuiBand, inClickReach, standCandidates, standOff, STAND_MAX_WALKS, type StandHands } from '../../src/player.ts';

const WIN = { w: 1280, h: 720 };
const K = 48; // points per tile at zoom 1.5, density 2, 2 pixels per point
// The rectangles the game's widget tree gave on the live client (RightContainer, QuickBarGui, ShortcutBarGui, ToolEquipGui).
const GUI = [{ x: 1120, y: 0, w: 160, h: 245 }, { x: 479, y: 660, w: 293, h: 60 }, { x: 772, y: 660, w: 40, h: 60 }, { x: 0, y: 660, w: 118, h: 60 }];
const box = clickBox(WIN, K, GUI);
const REACH = 10;
const sc = (o: Pos) => ({ x: 640 + o.x * K, y: 360 + o.y * K });

test('the click box leaves a tile at every edge; the GUI rectangles keep half a tile clear', () => {
  assert.ok(Math.abs(box.minY - -6.5) < 1e-9 && Math.abs(box.maxY - 6.5) < 1e-9, String(box.minY));
  assert.ok(Math.abs(box.minX - -12.333333) < 1e-5 && Math.abs(box.maxX - 12.333333) < 1e-5);
  assert.equal(clickable({ x: 0, y: 5.7 }, box, REACH), true); // screen y 633.6, hotbar top 660 less half a tile
  assert.equal(clickable({ x: 0, y: 5.75 }, box, REACH), false); // exactly half a tile clear counts as touching
  assert.equal(clickable({ x: 0, y: 6.5 }, box, REACH), false, 'under the hotbar');
  assert.equal(clickable({ x: 5, y: 6.5 }, box, REACH), true, '6.5 below but right of the hotbar (screen x 880)');
  assert.equal(clickable({ x: -5, y: 6.5 }, box, REACH), true, 'and left of it, right of the tool slots');
  assert.equal(clickable({ x: 9.5, y: -6 }, box, 14), false, 'under the minimap column');
  assert.equal(clickable({ x: 9.5, y: 0 }, box, 14), true, 'below the minimap column, the world is free');
});

test('clickable at exactly the edges of the box and of the reach', () => {
  assert.equal(clickable({ x: 0, y: box.minY }, box, REACH), true);
  assert.equal(clickable({ x: 0, y: box.minY - 0.001 }, box, REACH), false);
  assert.equal(clickable({ x: box.minX, y: 0 }, box, 14), true);
  assert.equal(clickable({ x: box.minX - 0.001, y: 0 }, box, 14), false);
  assert.equal(clickable({ x: 8.5, y: 0 }, box, REACH), true, 'exactly reach minus the margin');
  assert.equal(clickable({ x: 8.501, y: 0 }, box, REACH), false);
});

test('a target in reach and in the box needs no step', () => {
  assert.equal(standPoint({ x: 0.5, y: 24.5 }, { x: 0.5, y: 28.5 }, box, REACH), null);
  assert.equal(standPoint({ x: 0.5, y: 24.5 }, { x: 8.5, y: 24.5 }, box, REACH), null);
});

test('straight up and down 8 tiles: in reach, off the screen, a few steps fix it', () => {
  for (const dy of [8, -8, 7.4]) {
    const t = { x: 0.5, y: 24.5 + dy };
    const s = standPoint({ x: 0.5, y: 24.5 }, t, box, REACH);
    assert.ok(s, 'needs a step for ' + dy);
    assert.ok(clickable({ x: t.x - s.x, y: t.y - s.y }, box, REACH), 'clickable from the spot for ' + dy);
    assert.ok(Math.hypot(s.x - 0.5, s.y - 24.5) < 3, 'a few steps, not a re-plan: ' + dy);
  }
});

test('the hotbar: a target 6 tiles straight below is under it; a fraction of a tile fixes it', () => {
  const t = { x: 0.5, y: 30.5 };
  const s = standPoint({ x: 0.5, y: 24.5 }, t, box, REACH);
  assert.ok(s && s.y > 24.5 && s.y < 25.5, JSON.stringify(s));
  assert.ok(clickable({ x: t.x - s.x, y: t.y - s.y }, box, REACH));
});

test('diagonal 5, 5 and 6, 6 are fine (right of the hotbar); 3, 6 is under it; 8, 6 is outside the circle', () => {
  assert.equal(standPoint({ x: 0, y: 0 }, { x: 5, y: 5 }, box, REACH), null);
  assert.equal(standPoint({ x: 0, y: 0 }, { x: 6, y: 6 }, box, REACH), null);
  const d = standPoint({ x: 0, y: 0 }, { x: 3, y: 6 }, box, REACH);
  assert.ok(d && d.y > 0 && d.y < 1.5);
  const s = standPoint({ x: 0, y: 0 }, { x: 8, y: 6 }, box, REACH);
  assert.ok(s);
  assert.ok(clickable({ x: 8 - s.x, y: 6 - s.y }, box, REACH));
});

test('a target under the minimap column moves the character right, not elsewhere', () => {
  const s = standPoint({ x: 0, y: 0 }, { x: 10, y: -6 }, box, 14);
  assert.ok(s && s.x > 0 && Math.abs(s.y) < 1e-9, JSON.stringify(s));
  assert.ok(clickable({ x: 10 - s.x, y: -6 - s.y }, box, 14));
});

test('every candidate spot has the target clickable, also with two rectangles in the way', () => {
  const t = { x: 6, y: 6 };
  const two = clickBox(WIN, K, [...GUI, { x: 800, y: 560, w: 200, h: 100 }]);
  const c = standCandidates({ x: 0, y: 0 }, t, two, REACH);
  assert.ok(c.length > 0);
  for (const s of c) assert.ok(clickable({ x: t.x - s.x, y: t.y - s.y }, two, REACH), JSON.stringify(s));
});

test('inGuiBand: a point on a rectangle or within the margin of it', () => {
  assert.equal(inGuiBand(sc({ x: 0, y: 6.5 }), GUI), true);
  assert.equal(inGuiBand({ x: 640, y: 659.9 }, GUI), false);
  assert.equal(inGuiBand({ x: 640, y: 660 }, GUI), true);
  assert.equal(inGuiBand({ x: 640, y: 636 }, GUI, 24), true);
  assert.equal(inGuiBand({ x: 1120.5, y: 100 }, GUI), true);
  assert.equal(inGuiBand({ x: 1120.5, y: 300 }, GUI), false);
});

test('fallbackGui: the measured bands, thinner with a smaller GUI scale', () => {
  const g = fallbackGui(WIN, 1.25);
  assert.equal(inGuiBand({ x: 640, y: 657.9 }, g), false);
  assert.equal(inGuiBand({ x: 640, y: 658 }, g), true);
  assert.equal(inGuiBand({ x: 640, y: 640 }, fallbackGui(WIN, 1)), false);
});

test('inClickReach: exactly reach minus the margin counts, a hair more does not', () => {
  assert.equal(inClickReach({ x: 8.5, y: 0 }, REACH), true);
  assert.equal(inClickReach({ x: 6, y: 6.0208 }, REACH), false); // hypot just over 8.5
  assert.equal(inClickReach({ x: 0, y: -8.5 }, REACH), true);
  assert.equal(inClickReach({ x: 0, y: -8.501 }, REACH), false);
});

test('standCandidates: none when already clickable; else nearest first, all clickable, spread to other sides', () => {
  assert.deepEqual(standCandidates({ x: 0, y: 0 }, { x: 3, y: 0 }, box, REACH), []);
  const t = { x: 0, y: 8 };
  const c = standCandidates({ x: 0, y: 0 }, t, box, REACH);
  assert.ok(c.length >= 3, 'several sides: ' + c.length);
  assert.deepEqual(c[0], standPoint({ x: 0, y: 0 }, t, box, REACH));
  for (const s of c) assert.ok(clickable({ x: t.x - s.x, y: t.y - s.y }, box, REACH));
  assert.ok(c.some((s) => s.y > t.y), 'a spot on the far side of the target');
});

// A fake character on a flat world: standing on water is refused by the filter or the walk, as set per test.
function hands(start: Pos, o: { water?: (p: Pos) => boolean; endShort?: (p: Pos) => Pos | null; filter?: boolean } = {}): StandHands & { walks: Pos[]; pos: Pos } {
  const h = {
    walks: [] as Pos[], pos: start, box,
    async position() { return h.pos; },
    async walk(to: Pos) {
      h.walks.push(to);
      if (o.water?.(to)) return { ok: false as const, reason: 'stuck' };
      const short = o.endShort?.(to);
      if (short) { h.pos = short; return { ok: false as const, reason: 'timeout' }; }
      h.pos = to;
      return { ok: true as const };
    },
    standable(p: Pos) { return o.filter === false || !o.water?.(p); },
  };
  return h;
}
const T = { x: 0, y: 8 };

test('standOff: the first candidate in water is skipped, the second is used (no walk wasted on it)', async () => {
  const first = standCandidates({ x: 0, y: 0 }, T, box, REACH)[0];
  const h = hands({ x: 0, y: 0 }, { water: (p) => Math.hypot(p.x - first.x, p.y - first.y) < 0.4 });
  const r = await standOff(h, T, REACH);
  assert.ok(r.ok && r.moved, JSON.stringify(r));
  assert.equal(h.walks.length, 1);
  assert.ok(Math.hypot(h.walks[0].x - first.x, h.walks[0].y - first.y) >= 0.4);
});

test('standOff: water the filter cannot tell is walked into, fails, and the next side is tried', async () => {
  const first = standCandidates({ x: 0, y: 0 }, T, box, REACH)[0];
  const h = hands({ x: 0, y: 0 }, { filter: false, water: (p) => Math.hypot(p.x - first.x, p.y - first.y) < 0.4 });
  const r = await standOff(h, T, REACH);
  assert.ok(r.ok && r.moved, JSON.stringify(r));
  assert.equal(h.walks.length, 2);
});

test('standOff: a walk that ends short but leaves the target clickable is ok', async () => {
  // Target 8 below: nearest spot is about y 2.3; the walk stops at y 2.4 ('timeout') but 5.6 below is clickable.
  const h = hands({ x: 0, y: 0 }, { endShort: () => ({ x: 0, y: 2.4 }) });
  const r = await standOff(h, T, REACH);
  assert.ok(r.ok && r.moved, JSON.stringify(r));
  assert.equal(h.walks.length, 1);
});

test('standOff: no candidate makes the target clickable: the named failure, not the walk reason, within the walk cap', async () => {
  const h = hands({ x: 0, y: 0 }, { filter: false, water: () => true });
  const r = await standOff(h, T, REACH);
  assert.equal(r.ok, false);
  assert.ok(!r.ok && /^cannot stand anywhere to click 0\.0, 8\.0/.test(r.reason), JSON.stringify(r));
  assert.ok(h.walks.length === STAND_MAX_WALKS);
  const all = hands({ x: 0, y: 0 }, { water: () => true });
  const r2 = await standOff(all, T, REACH);
  assert.ok(!r2.ok && /water or obstacles on \d+ of \d+ sides/.test(r2.reason) && all.walks.length === 0, JSON.stringify(r2));
});

test('standOff: the time cap stops further walks', async () => {
  let clock = 0;
  const h = hands({ x: 0, y: 0 }, { filter: false, water: () => true });
  const walk = h.walk;
  h.walk = async (to, ms) => { const r = await walk(to, ms); clock += 15000; return r; };
  const r = await standOff(h, T, REACH, () => clock);
  assert.equal(r.ok, false);
  assert.equal(h.walks.length, 1);
});

test('standOff: already clickable means no walk', async () => {
  const h = hands({ x: 0, y: 0 });
  const r = await standOff(h, { x: 2, y: 2 }, REACH);
  assert.ok(r.ok && !r.moved && h.walks.length === 0);
});
