import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AIM_READ, artilleryAim, judgeAim, MAX_SHOTS, REMOTE, TARGET_READ, type AimHands, type Gun } from '../../src/routines/artillery-aim.ts';
import { MOUSE } from '../../src/keys.ts';

const gun = (over: Partial<Gun> = {}): Gun => ({ x: 0, y: 0, d: 360, min: 32, max: 560, auto: 224, shells: 15, ...over });
const refusal = (r: ReturnType<typeof judgeAim>) => ('refuse' in r ? r.refuse : '');
const shots = (r: ReturnType<typeof judgeAim>) => ('shots' in r ? r.shots : 0);

test('refuses an uncharted target, no gun in range and no shells', () => {
  assert.match(refusal(judgeAim({ charted: false, guns: [gun()] })), /not charted/);
  assert.match(refusal(judgeAim({ charted: true, guns: [] })), /no artillery has the target in range/);
  assert.match(refusal(judgeAim({ charted: true, guns: [gun({ d: 561 })] })), /in range.*560/);
  assert.match(refusal(judgeAim({ charted: true, guns: [gun({ d: 31 })] })), /in range/);
  assert.match(refusal(judgeAim({ charted: true, guns: [gun({ shells: 0 })] })), /holds no shells/);
  assert.match(refusal(judgeAim({ charted: true, guns: [gun({ shells: undefined })] })), /can be seen/);
});

test('shots: 3 unless given, at most MAX_SHOTS and the shells seen; the range limits are in', () => {
  const r = (n?: number, g = gun()) => judgeAim({ charted: true, guns: [g] }, n);
  assert.equal(shots(r()), 3);
  assert.equal(shots(r(MAX_SHOTS, gun({ d: 560 }))), 10);
  assert.equal(shots(r(99)), MAX_SHOTS);
  assert.equal(shots(r(5, gun({ shells: 2, d: 32 }))), 2);
  assert.match(refusal(r(1.5)), /whole number/);
  assert.match(refusal(r(-1)), /whole number/);
});

/** The map was last left on another planet. reads: the guns each read of them shows; the last one stays. */
function fake(reads: Gun[][]) {
  const s = { viewed: 'vulcanus', open: false, shots: 0, read: 0 };
  const surface = () => (s.open ? s.viewed : 'nauvis'); // what the screen shows; view() names the body's surface
  const rows = ['nauvis', 'vulcanus'];
  const reply = (code: string) => {
    if (code.includes('artillery_range_modifier')) return { charted: true, guns: reads[Math.min(s.read++, reads.length - 1)] };
    if (code.includes('unit-spawner')) return { visible: true, spawners: 0, worms: 0 };
    if (code.includes('show_entity_info')) return { on: false };
    if (code.includes('cursor_ghost')) return { surface: surface(), mode: 1, zoom: 0.5, opened: 0, tick: 1 };
    return { health: 250, now: 1, alerts: [] };
  };
  const ok = async () => ({ ok: true });
  const openMap = async () => { s.open = true; return { ok: true }; };
  const h = {
    name: 'a', window: { w: 1280, h: 720, pxPerPt: 1 },
    bridge: { raw: async (q: { op: string }) => (q.op === 'gui'
      ? { ok: true, widgets: rows.map((_, i) => ['SurfaceList::SurfaceButton', 10, 100 + 40 * i, 100, 30, 0, i, -1]) }
      : { ok: true, result: JSON.stringify(reply((q as unknown as { code: string }).code)) }) },
    view: async () => ({ position: { x: 0, y: 0 }, zoom: 0.5, density: 1, render_mode: s.open ? 'chart' : 'game', surface: 'nauvis' }),
    openMap, closeMap: async () => { s.open = false; return { ok: true }; },
    closeGui: ok, clearCursor: ok, releaseAll: ok, tap: ok, seq: ok, moveMouse: ok, zoom: ok,
    self: async () => ({ cursor: { name: REMOTE } }),
    toScreen: () => ({ x: 640, y: 360 }),
    click: async (at: { x: number; y: number }, button?: number) => {
      if (button === MOUSE.useItem) s.shots++;
      else s.viewed = rows[Math.floor((at.y - 100) / 40)]!;
    },
    looks: { map: async () => { await openMap(); return { ok: true }; } },
  };
  return { h: h as unknown as AimHands, s };
}
const near = gun({ d: 60, auto: 0 }), target = { x: 60, y: 0 };

test('the map left on another planet is put on the own one before the cover is read', async () => {
  const f = fake([[near]]), judged: string[] = [];
  const r = await artilleryAim(f.h, target, async () => { judged.push(f.s.viewed); return 'bare'; });
  assert.deepEqual(judged, ['nauvis']);
  assert.equal(r.reason, 'bare');
  assert.equal(f.s.shots, 0);
});

test('a gun that appears after the cover was judged: nothing is fired', async () => {
  const f = fake([[near], [near, gun({ x: 5, d: 55 })]]);
  const r = await artilleryAim(f.h, target, async () => undefined);
  assert.match(r.reason!, /artillery at 5, 0 .*not judged/);
  assert.equal(f.s.shots, 0);
});

test('a gun not in sight after firing: no shell is counted as spent', async () => {
  const f = fake([[near], [near], [{ ...near, shells: undefined }]]);
  const r = await artilleryAim(f.h, { ...target, shots: 1 }, async () => undefined);
  assert.equal(r.ok, true, r.reason);
  assert.deepEqual([r.clicked, r.before, r.after, r.spent], [1, undefined, undefined, undefined]);
  assert.match(r.note!, /cannot be told/);
});

test('the answer names the auto targeting box of each gun in range, also when nothing is fired', async () => {
  const f = fake([[{ ...near, auto_targeting: true }]]);
  const r = await artilleryAim(f.h, target, async () => 'bare');
  assert.deepEqual(r.guns, [{ x: 0, y: 0, auto_targeting: true }]);
  assert.match(AIM_READ, /artillery_auto_targeting/);
});

test('both reads name the quality range and the sight of each chunk', () => {
  assert.match(AIM_READ, /quality\.range_multiplier/);
  assert.match(TARGET_READ, /is_chunk_visible\(S, \{math\.floor\(e\.position/);
});
