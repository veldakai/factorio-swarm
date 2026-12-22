// clear_nest against fake hands: refusals, the too-big rule, and that a failing sense leaves no key held.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ACID_CLEAR, clearNest, lacking, tooBig, MIN_AMMO, MIN_TURRETS, WORM_SAFE, type Nest, type NestHands, type Screen } from '../../src/routines/clear-nest.ts';
import type { Combat } from '../../src/combat.ts';
import { Player } from '../../src/player.ts';

const combat = (o: Partial<Combat> = {}): Combat => ({
  tick: 1, position: { x: 0, y: 0 }, health: 250, maxHealth: 250, gun: 'submachine-gun', ammo: 'firearm-magazine', magazines: 100, loadedSlot: 1, selectedSlot: 1,
  spare: 0, armour: null, enemies: [], turrets: [], alerts: [], ...o,
});
const screen: Screen = { box: { x1: -40, y1: -30, x2: 40, y2: 30 }, nests: [], turrets: [], acid: [] };
const nest = (n: number, worm = false, name?: string): Nest[] => Array.from({ length: n }, (_, i) => ({ x: 100 + i, y: 0, worm, ...(name ? { name } : {}) }));

function hands(turrets = 6, log: string[] = []): NestHands {
  const ok = async () => ({ ok: true });
  return {
    bridge: undefined as never, name: 'a', key: async (k, down) => { log.push(`${k} ${down ? 'down' : 'up'}`); }, tap: async () => {}, walkTo: ok, closeMap: ok, closeGui: ok,
    releaseAll: async () => {}, self: async () => ({ inventory: [{ name: 'gun-turret', count: turrets }] }), place: ok, insertInto: ok, pickUpEntity: ok,
    clearCursor: ok, view: async () => ({ position: { x: 0, y: 0 }, zoom: 1, render_mode: 'game', density: 1 }), toScreen: (p) => p,
    moveMouse: async (p) => { log.push(`mouse ${p.x},${p.y}`); }, wheel: async (n) => { log.push(`wheel ${n}`); },
  };
}

test('too big: more than 2 spawners, more than 3 worms, or a worm bigger than small', () => {
  assert.equal(tooBig([...nest(2), ...nest(3, true)]), undefined);
  assert.match(tooBig([...nest(3), ...nest(3, true)])!, /3 spawners/);
  assert.match(tooBig([...nest(2), ...nest(4, true)])!, /4 worms/);
  assert.match(tooBig(nest(1, true, 'medium-worm-turret'))!, /medium-worm/);
  assert.equal(tooBig(nest(3, true, 'small-worm-turret')), undefined);
});

test('lacking names the gun, the turrets and the magazines, and nothing at exactly enough', () => {
  assert.deepEqual(lacking(combat({ magazines: MIN_AMMO }), MIN_TURRETS), []);
  const l = lacking(combat({ magazines: MIN_AMMO - 1 }), MIN_TURRETS - 1);
  assert.equal(l.length, 2);
  assert.match(l.join(' '), /1 more gun-turret.*1 more firearm-magazine/);
  assert.match(lacking(combat({ gun: null, loadedSlot: null }), 6)[0], /no gun/);
});

test('without the parts nothing is touched', async () => {
  const log: string[] = [];
  const r = await clearNest(hands(1, log), { target: { x: 100, y: 0 }, maxSeconds: 60, charted: nest(2), read: async () => combat(), screen: async () => screen });
  assert.equal(r.cleared, false);
  assert.match(r.reason, /you lack: 3 more gun-turret/);
  assert.equal(r.spawners_left, 2);
  assert.deepEqual(log, []);
});

test('a sense that throws mid-run releases the shoot key and zooms back', async () => {
  const log: string[] = [];
  let reads = 0, t = 0;
  const r = await clearNest(hands(6, log), {
    target: { x: 100, y: 0 }, maxSeconds: 60, charted: nest(1), screen: async () => ({ ...screen, box: { x1: -20, y1: -10, x2: 20, y2: 10 } }),
    read: async () => { if (log.includes('Space down')) throw new Error('bridge gone'); if (++reads > 200) throw new Error('loop'); return combat(); },
    now: () => (t += 500), sleep: async () => {},
  });
  assert.equal(r.cleared, false);
  assert.match(r.reason, /bridge gone/);
  assert.deepEqual(log.filter((l) => l.startsWith('Space')), ['Space down', 'Space up']);
  assert.equal(log[log.indexOf('Space down') - 1], 'mouse 1,0', 'the mouse is beside the body before the first shot: near a far worm the gun would not fire');
  const notches = log.filter((l) => l.startsWith('wheel')).map((l) => Number(l.slice(6)));
  assert.equal(notches.reduce((a, b) => a + b, 0), 0);
});

test('turrets are put down without a step, from outside worm range and clear of acid, also when walks overshoot', async () => {
  const worms: Nest[] = [{ x: 100, y: 0, worm: true, name: 'small-worm-turret' }, { x: 100, y: 7, worm: true, name: 'small-worm-turret' }];
  const acid = [{ x: 74, y: 0 }, { x: 74, y: 1 }]; // where the body would stand first
  const me = { x: 50, y: 0 }, turrets: { x: number; y: number }[] = [], creep: { item: string; at: { x: number; y: number }; me: { x: number; y: number }; walk?: boolean }[] = [];
  let t = 0, bag = 6;
  const h: NestHands = {
    ...hands(),
    walkTo: async (to) => { const d = Math.hypot(to.x - me.x, to.y - me.y) || 1; const k = (d + 1.5) / d; me.x += (to.x - me.x) * k; me.y += (to.y - me.y) * k; return { ok: true }; },
    tap: async (key: string, ms?: number) => { const s = (ms ?? 40) * 8.9 / 1000; if (key === 'move-left') me.x -= s; if (key === 'move-right') me.x += s; if (key === 'move-up') me.y -= s; if (key === 'move-down') me.y += s; },
    self: async () => ({ inventory: [{ name: 'gun-turret', count: bag }] }),
    place: async (item, at, o) => { creep.push({ item, at, me: { ...me }, walk: o?.walk }); bag--; turrets.push(at); return { ok: true }; },
  };
  const box = () => ({ x1: me.x - 40, y1: me.y - 40, x2: me.x + 40, y2: me.y + 40 });
  await clearNest(h, {
    target: { x: 100, y: 0 }, maxSeconds: 60, charted: worms, read: async () => combat({ position: { ...me }, magazines: 120 }),
    screen: async () => ({ box: box(), nests: worms.filter((w) => Math.abs(w.x - me.x) < 40), turrets, acid }), now: () => (t += 100), sleep: async () => {},
  });
  const near = creep.filter((c) => c.walk === false);
  assert.ok(near.length > 0, 'it put creep turrets down');
  for (const c of near) {
    for (const w of worms) assert.ok(Math.hypot(w.x - c.me.x, w.y - c.me.y) >= WORM_SAFE, JSON.stringify(c));
    for (const a of acid) assert.ok(Math.hypot(a.x - c.me.x, a.y - c.me.y) >= ACID_CLEAR - 1, JSON.stringify(c));
    assert.ok(Math.hypot(c.at.x - c.me.x, c.at.y - c.me.y) <= 8.5);
  }
});

test('place with walk false takes no step: a spot too far is out of reach', async () => {
  const p = new Player({ raw: async () => ({ ok: true, result: JSON.stringify({ name: 'gun-turret', rot: false }) }) } as never, 'a');
  let walked = 0;
  Object.assign(p, {
    self: async () => ({ position: { x: 0, y: 0 }, reach: { build: 10, reach: 10, resource: 2.7 }, cursor: null, scale: 1 }),
    view: async () => ({ position: { x: 0, y: 0 }, zoom: 1, render_mode: 'game', density: 1 }), guiRects: async () => [],
    walkTo: async () => { walked++; return { ok: true }; }, window: { w: 1280, h: 720, pxPerPt: 1 },
  });
  const r = await p.place('gun-turret', { x: 8.6, y: 0 }, { walk: false });
  assert.deepEqual([r.ok, (r as { reason?: string }).reason, walked], [false, 'out of reach', 0]);
});
