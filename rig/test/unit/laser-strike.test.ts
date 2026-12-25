// laser_strike against a small fake map: what it says when there is no nest, no roboport or the nest is too strong, that a read that fails or
// a body in danger ends it with the map closed, and that a dry run sends no key or click that builds.
import './skip-waits.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { laserStrike, STRIKE_SITE, type StrikeHands } from '../../src/routines/laser-strike.ts';

type Site = Record<string, unknown>;
const worm = (x: number, y: number) => ({ name: 'medium-worm-turret', x, y, worm: true, range: 30 });
const SITE = { platform: false, seen: true, units: 0, speed: 3.6, strength: 1, rate: 1, ports: [], nets: [], poles: [], foes: [worm(0, 0), worm(5, 5)], ghosts: [], lasers: [], bare: [] };
function fake(site: Site, o: { fails?: string; health?: number | null } = {}) {
  const state = { mode: 1, sent: [] as string[] };
  const reply = (code: string): unknown => {
    if (o.fails && code.includes(o.fails)) throw new Error('lost');
    if (code.includes('physical_position')) return { health: 'health' in o ? o.health : 300, now: 0, alerts: [] };
    if (code.includes('cursor_ghost')) return { surface: 'nauvis', mode: state.mode, zoom: 1, opened: 0, ghost: null, tick: 1 };
    if (code.includes('A.parts')) return { ...SITE, ...site };
    if (code.includes('collision_box') && code.includes('fluidbox_prototypes')) return Object.fromEntries([['medium-electric-pole', 3.5, 9], ['substation', 9, 18], ['roboport']].map(([n, supply, wire]) => [n, { item: n, supports_direction: false, box: { left_top: { x: -0.4, y: -0.4 }, right_bottom: { x: 0.4, y: 0.4 } }, tile_width: 1, tile_height: 1, fluidboxes: [], supply_area: supply, wire }]));
    if (code.includes('can_place_entity')) return Array.from({ length: 400 }, () => [true, false]);
    return [];
  };
  const h = {
    name: 'a', window: { w: 1280, h: 720, pxPerPt: 2 },
    bridge: { raw: async (r: { op: string; code?: string }) => (r.op === 'gui' ? { ok: false, error: 'no' } : { ok: true, result: JSON.stringify(reply(r.code ?? '')) }) },
    openMap: async () => { state.mode = 3; return { ok: true }; }, closeMap: async () => { state.mode = 1; return { ok: true }; }, releaseAll: async () => {},
    looks: { map: async () => { state.mode = 3; return { ok: true }; } },
    view: async () => ({ position: { x: 0, y: 0 }, zoom: 1, render_mode: state.mode === 1 ? 'game' : 'chart_zoomed_in', density: 2 }),
    toScreen: (p: { x: number; y: number }) => ({ x: 640 + p.x * 4, y: 340 + p.y * 4 }),
    moveMouse: async () => {}, seq: async () => { state.sent.push('seq'); }, type: async () => {}, tap: async (k: string) => { state.sent.push(k); }, click: async () => { state.sent.push('click'); },
  };
  return { h: h as unknown as StrikeHands, state };
}
const strike = async (site: Site, o: Parameters<typeof fake>[1] = {}) => {
  const f = fake(site, o), r = await laserStrike(f.h, { x: 0, y: 0, action: 'strike' });
  assert.deepEqual([f.state.mode, f.state.sent], [1, []], 'the map is closed and nothing was sent');
  assert.equal(r.ok, false);
  return r;
};

test('no nest there, no roboport, a nest too strong: each says so and the next step', async () => {
  assert.match((await strike({ foes: [worm(40.1, 0)] })).reason!, /no worm or spawner is known within 40 tiles of 0, 0\. Next: look_threats/);
  const r = await strike({ poles: [{ name: 'medium-electric-pole', x: -90, y: 0, wire: 9, grid: 1 }] });
  assert.match(r.reason!, /no working roboport reaches .* build a roboport at -36, 0, outside every worm's reach/);
  assert.deepEqual(r.roboport_at, { x: -36, y: 0 });
  assert.match((await strike({ foes: Array.from({ length: 18 }, (_, i) => worm(i, 0)) })).reason!, /too strong for one block: 32 lasers for 18 medium-worm-turret, .* research laser damage .* make 1\.2 times/);
});

test('a read that fails and a body in danger end the call, the map is closed', async () => {
  assert.match((await strike({}, { fails: 'A.parts' })).reason!, /broke off: lost/);
  assert.ok(STRIKE_SITE.includes('A.parts'));
  assert.match((await strike({}, { health: null })).reason!, /character is dead/);
});

test('the read of the networks never asks get_supply_counts, which drops the client out of the game', () => {
  assert.doesNotMatch(STRIKE_SITE, /get_supply_counts/);
});
