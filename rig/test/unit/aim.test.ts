// Unit: a click for a tile or an entity is made from where the screen is centred now, or not at all.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Player } from '../../src/player.ts';

type Req = Record<string, any>;
type State = { x: number; selected?: { name: string; type: string; position: { x: number; y: number } }; moving?: boolean };

/** A bridge whose lua reads answer from `states` in turn (the last one stays). */
function fake(states: State[]) {
  const moves: { x: number; y: number }[] = [];
  let i = 0, tick = 0;
  const bridge = { raw: async (r: Req) => {
    if (r.op === 'mouse_move') moves.push({ x: r.x, y: r.y });
    if (r.op !== 'lua' || !String(r.code).includes('walking_state')) return { ok: true, result: JSON.stringify({ alive: true }) };
    const s = states[Math.min(i++, states.length - 1)];
    return { ok: true, result: JSON.stringify({ position: { x: s.x, y: 0 }, zoom: 1, density: 2, tick: tick += 10, moving: s.moving, selected: s.selected }) };
  }, close() {} };
  const p = new Player(bridge as any, 't');
  return { p, moves };
}
const view = (x: number) => ({ position: { x, y: 0 }, zoom: 1, density: 2, render_mode: 'game' });
const AT = { x: 2.5, y: 0.5 };
const belt = (x: number) => ({ name: 'transport-belt', type: 'transport-belt', position: { x, y: 0.5 } });

test('aim: a body that did not move clicks where the mouse is', async () => {
  const { p, moves } = fake([{ x: 0 }]);
  const screen = p.toScreen(AT, view(0));
  assert.deepEqual(await p.aim(AT, screen, { tile: AT, belt: true }), { ok: true, screen });
  assert.equal(moves.length, 0);
});

test('aim: after the body moved a tile the point is worked out again and the mouse moved once', async () => {
  const { p, moves } = fake([{ x: 1 }]);
  const r = await p.aim(AT, p.toScreen(AT, view(0)), { tile: AT, belt: true });
  assert.deepEqual(r, { ok: true, screen: p.toScreen(AT, view(1)) });
  assert.deepEqual(moves, [p.toScreen(AT, view(1))]);
});

test('aim: another tile\'s belt under the mouse that stays there: nothing is clicked', async () => {
  const { p } = fake([{ x: 0, selected: belt(3.5) }]);
  const r = await p.aim(AT, p.toScreen(AT, view(0)), { tile: AT, belt: true });
  assert.ok(!r.ok && /nothing clicked/.test(r.reason), JSON.stringify(r));
});

test('aim: the belt on the tile itself is allowed, and a hand without a belt does not care about neighbours', async () => {
  for (const [selected, isBelt] of [[belt(2.5), true], [belt(3.5), false]] as const) {
    const { p } = fake([{ x: 0, selected }]);
    assert.ok((await p.aim(AT, p.toScreen(AT, view(0)), { tile: AT, belt: isBelt })).ok);
  }
});

test('aim: an entity is clicked only when the game selected exactly it', async () => {
  const chest = { name: 'wooden-chest', position: AT };
  const near = fake([{ x: 0, selected: belt(2.5) }, { x: 0, selected: { ...chest, type: 'container' } }]);
  assert.ok((await near.p.aim(AT, near.p.toScreen(AT, view(0)), { entity: chest })).ok, 'selected at the second look');
  const none = fake([{ x: 0 }]);
  const r = await none.p.aim(AT, none.p.toScreen(AT, view(0)), { entity: chest });
  assert.ok(!r.ok);
});

test('aim: a character still walking is waited for, one that keeps walking gets no click', async () => {
  const stops = fake([{ x: 0, moving: true }, { x: 1 }]);
  const r = await stops.p.aim(AT, stops.p.toScreen(AT, view(0)), { tile: AT, belt: false });
  assert.deepEqual(r, { ok: true, screen: stops.p.toScreen(AT, view(1)) });
  const walks = fake([{ x: 0, moving: true }]);
  assert.ok(!(await walks.p.aim(AT, walks.p.toScreen(AT, view(0)), { tile: AT, belt: false })).ok);
});

test('place: a belt is not clicked onto a standing belt facing another way unless a direction is given', async () => {
  const run = async (opts: { direction?: 'north' }) => {
    let clicks = 0;
    const bridge = { raw: async () => ({ ok: true, result: JSON.stringify({ name: 'transport-belt', type: 'transport-belt', rot: true }) }), close() {} };
    const p = new Player(bridge as any, 't');
    const ok = async () => ({ ok: true }) as any;
    Object.assign(p, {
      self: async () => ({ position: { x: 0, y: 0 }, reach: { build: 10, reach: 10, resource: 2.7 }, cursor: null }),
      standForClick: ok, pickItem: ok, closeGui: ok, clearCursor: ok, tap: ok, held: async () => 1,
      click: async () => { clicks++; }, hover: async () => ({ ok: true, screen: { x: 0, y: 0 } }), aim: async () => ({ ok: true, screen: { x: 0, y: 0 } }),
      nearby: async () => [{ ...belt(2.5), direction: 4 }], until: async () => ({ held: false, value: 1 }),
    });
    return { r: await p.place('transport-belt', AT, opts), clicks };
  };
  const bare = await run({});
  assert.ok(!bare.r.ok && /give a direction/.test(bare.r.reason), JSON.stringify(bare.r));
  assert.equal(bare.clicks, 0);
  assert.equal((await run({ direction: 'north' })).clicks, 1);
});
