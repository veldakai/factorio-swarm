// A walk of an agent that cannot fight (walk-nests.ts waryOf, safe-route.ts, walk-retreat.ts), with the facts of kit on Gleba, 2027-01-02.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planRoute, withKeep, WARY_TILES, SEEN_TILES, type Danger } from '../../../rig/src/safe-route.ts';
import { canFight } from '../../src/walk-nests.ts';
import { retreat, BACK_TILES } from '../../src/walk-retreat.ts';
import type { Hands } from '../../src/tools.ts';

const pts = (s: string) => s.split(' ').map((p) => { const [x, y] = p.split(',').map(Number); return { x: x!, y: y! }; });
const NESTS = pts('158,-9 164,-7 156,-3 160,-2 157,3 6,88 1,93 6,95 206,126 206,131 211,131 196,132 221,133 209,136 200,139 99,168 110,172 102,182 101,187 -17,213 -28,214 -24,219 -17,221 -25,227');
const UNITS = pts('163,48 167,48 171,48 188,61');
const DEATHS = pts('213,91 116,48 89,70 166,65 100,44 159,65 -82,364 89,41 352,269 157,67 128,58 94,41 135,61 88,38 65,29 127,56 99,43 197,69 204,81 162,70 194,67');
const dist = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);

test('with kit\'s nests, seen units and death places the way goes west and keeps clear', () => {
  const nests: Danger[] = NESTS.map((n) => ({ ...n, worm: false }));
  const seen: Danger[] = [...UNITS, ...DEATHS].map((p) => ({ ...p, tiles: SEEN_TILES, died: 'x' }));
  const list = withKeep([...nests, ...seen]).map((n) => ({ ...n, tiles: n.died ? n.keep : Math.min(n.keep, WARY_TILES) }));
  const from = { x: 0, y: 0 }, to = { x: 200, y: 300 };
  const route = planRoute(from, to, list, 0);
  assert.equal(route.kind, 'round');
  if (route.kind !== 'round') return;
  const way = [from, ...route.points];
  for (let i = 1; i < way.length; i++) {
    const a = way[i - 1]!, b = way[i]!, n = Math.ceil(dist(a, b));
    for (let k = 0; k <= n; k++) {
      const p = { x: a.x + ((b.x - a.x) * k) / n, y: a.y + ((b.y - a.y) * k) / n };
      for (const q of NESTS) assert.ok(dist(p, q) >= WARY_TILES - 1, `nest ${q.x},${q.y} at ${Math.round(p.x)},${Math.round(p.y)}`);
      for (const q of [...UNITS, ...DEATHS]) assert.ok(dist(p, q) >= SEEN_TILES - 1, `seen ${q.x},${q.y} at ${Math.round(p.x)},${Math.round(p.y)}`);
    }
  }
  assert.ok(Math.min(...way.map((p) => p.x)) < 0, 'west');
});

test('who can fight: heavy armour and ammunition', () => {
  assert.equal(canFight({ armour: null, loadedSlot: 1, magazines: 1, spare: 0 }), false); // kit: a pistol and no armour
  assert.equal(canFight({ armour: 'heavy-armor', loadedSlot: 1, magazines: 1, spare: 0 }), true);
  assert.equal(canFight({ armour: 'heavy-armor', loadedSlot: null, magazines: 0, spare: 0 }), false);
});

const body = (armour: string | null) => {
  let pos = { x: 0, y: 0 };
  const walked: { x: number; y: number }[] = [];
  const h = {
    self: async () => ({ position: pos }),
    walkTo: async (p: { x: number; y: number }) => { walked.push(p); pos = p; return { ok: true, position: p }; },
    stopSignal: undefined,
    trail: [] as { x: number; y: number }[],
    looks: {
      combat: async () => ({ tick: 100, position: pos, health: 100, maxHealth: 250, armour, loadedSlot: 1, magazines: 1, spare: 0,
        enemies: [{ name: 'medium-wriggler-pentapod', kind: 'unit', count: 2, distance: 8, nearest: { x: pos.x + 8, y: pos.y } }] }),
    },
  };
  return { h: h as unknown as Hands, walked, move: (x: number) => { pos = { x, y: 0 }; h.trail.push(pos); } };
};
const cut = { ok: false as const, reason: 'stopped: something needs you at once', interrupted: 'alarm' };

test('a cut walk by an agent that cannot fight ends walked back, before the answer', async () => {
  const b = body(null);
  for (let x = 0; x <= 120; x += 5) b.move(x);
  const r = await retreat(b.h, cut) as { ok: boolean; reason: string; position: { x: number } };
  assert.ok(b.walked.length > 0);
  assert.ok(r.position.x < 120 - 30 && r.position.x >= 120 - BACK_TILES - 5, `at ${r.position.x}`);
  assert.match(r.reason, /medium-wriggler-pentapod at 128, 0/);
  assert.match(r.reason, /walked back .*you stand at .*look_threats.*walk_to/);
});

test('an armed agent\'s cut walk is as it was', async () => {
  const b = body('heavy-armor');
  for (let x = 0; x <= 120; x += 5) b.move(x);
  assert.equal(await retreat(b.h, cut), cut);
  assert.deepEqual(b.walked, []);
});
