// Unit: where to stand for a click (clickBox, clickable, standPoint, inGuiBand) at the measured window 1280 x 720, zoom 1.5.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clickBox, clickable, standPoint, inGuiBand } from '../../src/player.ts';

const WIN = { w: 1280, h: 720 };
const K = 48; // points per tile at zoom 1.5, density 2, 2 pixels per point
const box = clickBox(WIN, K, 1.25);
const REACH = 10;

test('the click box leaves a tile at the top and left, the hotbar band at the bottom, the side panel at the right', () => {
  assert.ok(Math.abs(box.minY - -6.5) < 1e-9, String(box.minY)); // 7.5 visible, one tile margin
  assert.ok(Math.abs(box.minX - -12.333333) < 1e-5);
  assert.ok(Math.abs(box.maxY - (360 - 62 - 24) / 48) < 1e-9); // 5.708
  assert.ok(Math.abs(box.maxX - (640 - 160 - 24) / 48) < 1e-9); // 9.5
});

test('clickable at exactly the edges of the box and of the reach', () => {
  assert.equal(clickable({ x: 0, y: box.maxY }, box, REACH), true);
  assert.equal(clickable({ x: 0, y: box.maxY + 0.001 }, box, REACH), false);
  assert.equal(clickable({ x: 0, y: box.minY }, box, REACH), true);
  assert.equal(clickable({ x: 0, y: box.minY - 0.001 }, box, REACH), false);
  assert.equal(clickable({ x: box.maxX, y: 0 }, box, 12), true); // a longer reach, so the box is the limit
  assert.equal(clickable({ x: box.maxX + 0.001, y: 0 }, box, 12), false);
  assert.equal(clickable({ x: 8.5, y: 0 }, box, REACH), true, 'exactly reach minus the margin');
  assert.equal(clickable({ x: 8.501, y: 0 }, box, REACH), false);
});

test('a target in reach and in the box needs no step', () => {
  assert.equal(standPoint({ x: 0.5, y: 24.5 }, { x: 0.5, y: 28.5 }, box, REACH), null);
  assert.equal(standPoint({ x: 0.5, y: 24.5 }, { x: 8.5, y: 24.5 }, box, REACH), null);
});

test('straight up and down 8 tiles: in reach, off the safe screen, a few steps fix it', () => {
  for (const dy of [8, -8, 7.4]) {
    const t = { x: 0.5, y: 24.5 + dy };
    const s = standPoint({ x: 0.5, y: 24.5 }, t, box, REACH);
    assert.ok(s, 'needs a step for ' + dy);
    assert.ok(clickable({ x: t.x - s.x, y: t.y - s.y }, box, REACH), 'clickable from the spot for ' + dy);
    assert.ok(Math.hypot(s.x - 0.5, s.y - 24.5) < 3, 'a few steps, not a re-plan: ' + dy);
  }
});

test('the hotbar band: a target 6 tiles below is in reach and on screen but under the hotbar', () => {
  const t = { x: 0.5, y: 30.5 };
  const s = standPoint({ x: 0.5, y: 24.5 }, t, box, REACH);
  assert.ok(s && s.y > 24.5 && s.y < 25.5, JSON.stringify(s)); // moves toward it a fraction of a tile
  assert.ok(clickable({ x: t.x - s.x, y: t.y - s.y }, box, REACH));
});

test('diagonal 5, 5 is fine; 6, 6 is under the hotbar band by a third of a tile; 8, 6 is outside the circle', () => {
  assert.equal(standPoint({ x: 0, y: 0 }, { x: 5, y: 5 }, box, REACH), null);
  const d = standPoint({ x: 0, y: 0 }, { x: 6, y: 6 }, box, REACH);
  assert.ok(d && d.y > 0 && d.y < 1);
  const s = standPoint({ x: 0, y: 0 }, { x: 8, y: 6 }, box, REACH);
  assert.ok(s);
  assert.ok(clickable({ x: 8 - s.x, y: 6 - s.y }, box, REACH));
});

test('a target right of the box moves the character right, not elsewhere', () => {
  const s = standPoint({ x: 0, y: 0 }, { x: 10, y: 0 }, box, REACH);
  assert.ok(s && s.x > 0 && Math.abs(s.y) < 1e-9);
  assert.ok(clickable({ x: 10 - s.x, y: -s.y }, box, REACH));
});

test('inGuiBand: hotbar rows and the right column, scaled with the GUI scale', () => {
  assert.equal(inGuiBand({ x: 640, y: 658 }, WIN, 1.25), false);
  assert.equal(inGuiBand({ x: 640, y: 658.5 }, WIN, 1.25), true);
  assert.equal(inGuiBand({ x: 1120, y: 100 }, WIN, 1.25), false);
  assert.equal(inGuiBand({ x: 1120.5, y: 100 }, WIN, 1.25), true);
  assert.equal(inGuiBand({ x: 640, y: 640 }, WIN, 1), false, 'a smaller GUI scale has a thinner band');
});
