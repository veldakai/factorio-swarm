// clear_nest against fake hands: refusals, the too-big rule, and that a failing sense leaves no key held.
import test from 'node:test';
import assert from 'node:assert/strict';
import { clearNest, lacking, tooBig, MIN_AMMO, MIN_TURRETS, type Nest, type NestHands, type Screen } from '../../src/routines/clear-nest.ts';
import type { Combat } from '../../src/combat.ts';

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

test('too big: more than 5 spawners, or a worm bigger than small', () => {
  assert.equal(tooBig(nest(5)), undefined);
  assert.match(tooBig(nest(6))!, /6 spawners/);
  assert.match(tooBig(nest(1, true, 'medium-worm-turret'))!, /medium-worm/);
  assert.equal(tooBig(nest(4, true, 'small-worm-turret')), undefined);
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
  const notches = log.filter((l) => l.startsWith('wheel')).map((l) => Number(l.slice(6)));
  assert.equal(notches.reduce((a, b) => a + b, 0), 0);
});
