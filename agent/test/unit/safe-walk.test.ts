// A walk of an agent that cannot fight (walk-nests.ts waryOf, safe-route.ts, walk-retreat.ts), with the facts of kit on Gleba, 2027-01-02.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import '../../../rig/test/unit/skip-waits.ts';
import { Memory } from '../../../rig/src/memory.ts';
import { inputStop } from '../../../rig/src/cancel.ts';
import { callTool } from '../../src/loop.ts';
import { Player } from '../../../rig/src/player.ts';
import { noteMobs } from '../../../rig/src/refuge.ts';
import { WARY_TILES, SEEN_TILES, SPAWNER_TILES } from '../../../rig/src/safe-route.ts';
import { Board } from '../../src/board.ts';
import { DEATH_KIND } from '../../src/death.ts';
import { useNests } from '../../src/losses-nests.ts';
import { defaultTools, walkTo } from '../../src/tools.ts';
import { canFight, useWalkNests } from '../../src/walk-nests.ts';
import { retreat, BACK_TILES } from '../../src/walk-retreat.ts';
import type { Hands } from '../../src/tools.ts';

const pts = (s: string) => s.split(' ').map((p) => { const [x, y] = p.split(',').map(Number); return { x: x!, y: y! }; });
const NESTS = pts('158,-9 164,-7 156,-3 160,-2 157,3 6,88 1,93 6,95 206,126 206,131 211,131 196,132 221,133 209,136 200,139 99,168 110,172 102,182 101,187 -17,213 -28,214 -24,219 -17,221 -25,227');
const UNITS = pts('163,48 167,48 171,48 188,61');
const DEATHS = pts('213,91 116,48 89,70 166,65 100,44 159,65 -82,364 89,41 352,269 157,67 128,58 94,41 135,61 88,38 65,29 127,56 99,43 197,69 204,81 162,70 194,67');
const dist = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);

/** kit on Gleba: unarmed, its nests, seen units and death places; `walk` runs a tool from 0,0. Returns its answer and the way walked. */
async function kit(walk: (h: any, to: { x: number; y: number }) => Promise<any>) {
  const from = { x: 0, y: 0 }, to = { x: 200, y: 300 };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'safe-walk-')), memory = new Memory();
  const nests = NESTS.map((n) => ({ ...n, worm: false }));
  memory.remember('threats', 'me', { lines: [], radius: 320, nests }, { tick: 50, wall: 0 });
  memory.remember(DEATH_KIND, 'past', DEATHS.map((d) => ({ ...d, surface: 'nauvis', at: Date.now() - 60_000 })), { tick: 900, wall: 0 });
  useNests(memory, new Board(dir), 'kit');
  // the look at oneself shows a pistol and no armour; the map shows the nests as remembered
  const bridge = { raw: async (q: { code: string }) => ({ ok: true, result: /return tostring\(game\.tick\)$/.test(q.code) ? '1000' : JSON.stringify({ tick: 1000, nests, loadedSlot: 1 }) }) };
  const p = new Player(bridge as never, 'kit') as any;
  let pos = from;
  const way = [from];
  p.view = async () => ({ position: pos, render_mode: 'game' });
  p.self = async () => ({ position: pos, tick: 1000 });
  p.steer = async (next: { x: number; y: number }) => { way.push(next); pos = next; return { ok: true, position: next }; };
  p.looks = { p, memory };
  useWalkNests(bridge, memory);
  noteMobs(bridge, 1000, UNITS, () => false);
  const r = await walk(p, { ...to });
  fs.rmSync(dir, { recursive: true, force: true });
  assert.equal(r.ok, true, r.reason);
  assert.deepEqual(way.at(-1), to);
  return { r, way };
}
/** The least distance of the way to any of these. */
const least = (way: { x: number; y: number }[], of: { x: number; y: number }[]) => {
  let min = Infinity;
  for (let i = 1; i < way.length; i++) {
    const a = way[i - 1]!, b = way[i]!, n = Math.ceil(dist(a, b));
    for (let k = 0; k <= n; k++) for (const m of of) min = Math.min(min, dist({ x: a.x + ((b.x - a.x) * k) / n, y: a.y + ((b.y - a.y) * k) / n }, m));
  }
  return min;
};

test('walk_to, with kit\'s nests, seen units and death places, goes west and keeps clear', async () => {
  const { way } = await kit((h, to) => walkTo.run(h as Hands, to));
  for (let i = 1; i < way.length; i++) {
    const a = way[i - 1]!, b = way[i]!, n = Math.ceil(dist(a, b));
    for (let k = 0; k <= n; k++) {
      const q = { x: a.x + ((b.x - a.x) * k) / n, y: a.y + ((b.y - a.y) * k) / n };
      for (const m of NESTS) assert.ok(dist(q, m) >= WARY_TILES - 1, `nest ${m.x},${m.y} at ${Math.round(q.x)},${Math.round(q.y)}`);
      for (const m of [...UNITS, ...DEATHS]) assert.ok(dist(q, m) >= SEEN_TILES - 1, `seen ${m.x},${m.y} at ${Math.round(q.x)},${Math.round(q.y)}`);
    }
  }
  assert.ok(Math.min(...way.map((q) => q.x)) < 0 || Math.max(...way.map((q) => q.x)) > 240, 'round, not through');
});

test('take_from, which walks there itself, takes the same way as walk_to', async () => {
  const walked = await kit((h, to) => walkTo.run(h as Hands, to));
  const take = defaultTools().get('take_from')!;
  const taken = await kit((h, to) => {
    let calls = 0;
    h.places = { own: async () => true, nearer: async () => undefined }; // a thing of ours: walked to from this far
    Object.assign(h.looks, { map: async () => ({ ok: false, reason: 'no map here' }), changed: () => {}, at: async () => ({ ok: false, reason: 'not looked' }) });
    h.takeFrom = async () => (calls++ ? { ok: true, taken: { yumako: 1 } } : { ok: false, reason: 'out of reach' });
    return take.run(h as Hands, { name: 'requester-chest', ...to, count: 0, exact: false });
  });
  assert.deepEqual(taken.way.slice(0, -1), walked.way.slice(0, -1));
  assert.ok(least(taken.way, NESTS) >= SPAWNER_TILES - 0.5, /* a straightened leg may cut half a tile */ `${least(taken.way, NESTS)}`);
});

test('who can fight: heavy armour and a loaded gun', () => {
  assert.equal(canFight({ armour: null, loadedSlot: 1 }), false); // kit: a pistol and no armour
  assert.equal(canFight({ armour: 'heavy-armor', loadedSlot: 1 }), true);
  assert.equal(canFight({ armour: 'heavy-armor', loadedSlot: null, magazines: 0, spare: 1 } as never), false); // spare magazines only
});

const body = (armour: string | null, foe = (at: number) => at + 8, distance = 8, turrets: { x: number; y: number; loaded: boolean }[] = [], health = 100) => {
  let pos = { x: 0, y: 0 };
  const walked: { x: number; y: number }[] = [];
  const h = {
    self: async () => ({ position: pos }),
    walkTo: async (p: { x: number; y: number }) => { walked.push(p); pos = p; return { ok: true, position: p }; },
    stopSignal: undefined,
    trail: [] as { x: number; y: number }[],
    looks: {
      combat: async () => ({ tick: 100, position: pos, health, maxHealth: 250, armour, loadedSlot: 1, magazines: 1, spare: 0, turrets,
        enemies: [{ name: 'medium-wriggler-pentapod', kind: 'unit', count: 2, distance, nearest: { x: foe(pos.x), y: pos.y } }] }),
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

test('attacker behind: straight away from it, never nearer', async () => {
  const b = body(null, () => 100);
  for (let x = 0; x <= 120; x += 5) b.move(x);
  const r = await retreat(b.h, cut) as { reason: string };
  assert.ok(b.walked.length > 0);
  let last = 20;
  for (const p of b.walked) { const d = Math.abs(p.x - 100); assert.ok(d >= last, `${p.x}`); last = d; }
  assert.match(r.reason, /went straight away from it/);
});

test('lost health with the nearest enemy 70 tiles off: no walk', async () => {
  const b = body(null, (at) => at + 70, 70);
  for (let x = 0; x <= 120; x += 5) b.move(x);
  assert.equal(await retreat(b.h, cut), cut);
  assert.deepEqual(b.walked, []);
});

for (const [what, stays, turret, health] of [
  ['a loaded turret covers body and enemy', true, { x: 124, y: 0, loaded: true }, 250],
  ['the turret is empty', false, { x: 124, y: 0, loaded: false }, 250],
  ['the turret covers the body only', false, { x: 105, y: 0, loaded: true }, 250],
  ['health was lost', false, { x: 124, y: 0, loaded: true }, 249],
] as const) {
  test(`an unarmed agent's cut call where ${what}: ${stays ? 'as it was' : 'walked back'}`, async () => {
    const b = body(null, undefined, 8, [turret], health);
    for (let x = 0; x <= 120; x += 5) b.move(x);
    const r = await retreat(b.h, cut);
    assert.equal(r === cut, stays);
    assert.equal(b.walked.length === 0, stays);
  });
}

test('through callTool: a cut take_from retreats, and called again it does not walk into reach', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'safe-walk-')), memory = new Memory();
  useNests(memory, new Board(dir), 'kit');
  const bridge = { raw: async (q: { code: string }) => ({ ok: true, result: /return tostring\(game\.tick\)$/.test(q.code) ? '1000' : JSON.stringify({ tick: 1000, nests: [], loadedSlot: 1 }) }) };
  const p = new Player(bridge as never, 'kit') as any;
  const foe = { x: 100, y: 0 }, chest = { x: 200, y: 0 };
  let pos = { x: 0, y: 0 };
  const way = [pos];
  p.view = async () => ({ position: pos, render_mode: 'game' });
  p.self = async () => ({ position: pos, tick: 1000 });
  p.releaseAll = async () => {};
  p.neutral = async () => ({ ok: true, open: [] });
  p.steer = async (to: { x: number; y: number }) => {
    while (dist(pos, to) > 0.5) {
      await new Promise((r) => setTimeout(r, 200));
      if (inputStop()) return { ok: false, reason: 'stopped', position: pos };
      const k = Math.min(1, 5 / dist(pos, to));
      way.push((pos = { x: pos.x + (to.x - pos.x) * k, y: pos.y + (to.y - pos.y) * k }));
      p.trail.push(pos);
    }
    return { ok: true, position: pos };
  };
  p.trail = [];
  const seen = () => dist(pos, foe) <= 30;
  p.places = { own: async () => true, nearer: async () => undefined };
  p.takeFrom = async () => ({ ok: false, reason: 'out of reach' });
  p.looks = { p, memory, map: async () => ({ ok: false, reason: 'no map here' }), changed: () => {}, at: async () => ({ ok: false, reason: 'not looked' }),
    combat: async () => {
      if (seen()) noteMobs(bridge, 1000, [foe], () => false);
      return { tick: 1000, position: pos, health: 250, maxHealth: 250, armour: null, loadedSlot: 1, turrets: [],
        enemies: seen() ? [{ name: 'medium-wriggler-pentapod', kind: 'unit', count: 2, distance: dist(pos, foe), nearest: foe }] : [] };
    } };
  useWalkNests(bridge, memory);
  const defence = { alarm: async () => { await p.looks.combat(); return seen(); }, defend: async () => {}, whileIdle: () => async () => {}, lines: () => undefined };
  const call = () => callTool(defaultTools().get('take_from')!, p as Hands, { name: 'steel-chest', ...chest, count: 0, exact: false }, { limitMs: 600_000, defence });
  const first = await call();
  assert.equal(first.retreated, true, JSON.stringify(first.result));
  assert.ok(dist(pos, foe) > 30, `${dist(pos, foe)}`);
  const from = way.length - 1;
  await call();
  assert.ok(way.length - 1 > from, 'walked on, round it');
  assert.ok(least(way.slice(from), [foe]) > 30, `${least(way.slice(from), [foe])}`);
  fs.rmSync(dir, { recursive: true, force: true });
});
