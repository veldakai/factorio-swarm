// Unit: place, rotate and lay_belt check the standing belts around them (no game): each tool against a fake world in which the call
// also turns a belt it did not mean to.
import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultTools } from '../../src/tools.ts';
import { fakeHands } from './helpers.ts';

type B = { x: number; y: number; d: number; name: string; pair?: { x: number; y: number } };
const NORTH = 0, EAST = 4, SOUTH = 8, WEST = 12;

/** The belts as the reads see them; `turned` records what was turned back. */
function world(belts: B[], over: Record<string, (...a: any[]) => Promise<unknown>> = {}) {
  const turned: string[] = [];
  const f = fakeHands({ rotateEntity: async (e: any) => ({ ok: true, entity: e }), ...over });
  Object.assign(f.hands, {
    name: 'a1',
    bridge: { raw: async (r: { code: string }) => {
      const answer = r.code.includes('stood = true') ? { stood: true, belts: belts.map((b) => ({ ...b, to: [] })) }
        : r.code.includes('can_place_entity') ? JSON.parse(r.code.match(/\[==\[(.*)\]==\]/s)![1]).list.map(() => [true, false]) : {};
      return { ok: true, result: JSON.stringify(answer) };
    } },
  });
  const turnBack = async (e: { position: { x: number; y: number } }, d: string) => {
    turned.push(`${e.position.x},${e.position.y} ${d}`);
    const b = belts.find((x) => x.x === e.position.x && x.y === e.position.y)!;
    b.d = d === 'east' ? EAST : NORTH;
    return { ok: true, entity: e };
  };
  return { hands: f.hands, belts, turned, turnBack };
}
const beside = (): B => ({ x: 2.5, y: 1.5, d: EAST, name: 'transport-belt' });
const run = (name: string, hands: unknown, input: Record<string, unknown>) => defaultTools().get(name)!.run(hands as never, input) as Promise<any>;

test('place: a click for a belt that also turned the one beside it is put right and said', async () => {
  const next = beside();
  const w = world([next], { place: async () => { next.d = NORTH; return { ok: true, entity: { name: 'transport-belt' } }; }, rotateEntity: (e, d) => w.turnBack(e, d) });
  const r = await run('place', w.hands, { item: 'transport-belt', x: 1.5, y: 1.5, direction: 'north' });
  assert.deepEqual(w.turned, ['2.5,1.5 east']);
  assert.deepEqual([r.ok, r.belts_repaired?.length], [true, 1]);
});

test('rotate: the belt asked for stays turned, the one beside it is turned back', async () => {
  const asked: B = { x: 1.5, y: 1.5, d: EAST, name: 'transport-belt' }, next = beside();
  let first = true;
  const w = world([asked, next], { rotateEntity: async (e, d) => {
    if (!first) return w.turnBack(e, d);
    first = false; asked.d = SOUTH; next.d = NORTH;
    return { ok: true, entity: e };
  } });
  const r = await run('rotate', w.hands, { name: 'transport-belt', x: 1.5, y: 1.5, direction: 'south' });
  assert.deepEqual(w.turned, ['2.5,1.5 east']);
  assert.deepEqual([r.ok, asked.d], [true, SOUTH]);
});

test('rotate of an underground belt: the other end turns with it and is not turned back', async () => {
  const end = (x: number, other: number): B => ({ x, y: 1.5, d: EAST, name: 'underground-belt', pair: { x: other, y: 1.5 } });
  const a = end(1.5, 3.5), z = end(3.5, 1.5);
  let presses = 0;
  const w = world([a, z], { rotateEntity: async (e) => { presses++; a.d = z.d = WEST; return { ok: true, entity: e }; } });
  const r = await run('rotate', w.hands, { name: 'underground-belt', x: 1.5, y: 1.5, direction: 'west' });
  assert.deepEqual([r.ok, r.belts_repaired, r.belts_broken, presses, z.d], [true, undefined, undefined, 1, WEST]);
});

test('lay_belt: a standing belt turned during a run that then fails is turned back and said', async () => {
  const next: B = { x: 2.5, y: 2.5, d: EAST, name: 'transport-belt' };
  const w = world([next], {
    self: async () => ({ reach: { build: 10, reach: 10, resource: 2.7 }, position: { x: 0, y: 0 }, inventory: [{ name: 'transport-belt', count: 9 }], cursor: null }),
    walkTo: async () => { next.d = NORTH; return { ok: false, reason: 'no way there' }; },
    rotateEntity: (e, d) => w.turnBack(e, d),
  });
  const r = await run('lay_belt', w.hands, { from_x: 1, from_y: 1, to_x: 4, to_y: 1 });
  assert.deepEqual(w.turned, ['2.5,2.5 east']);
  assert.deepEqual([r.ok, r.belts_repaired?.length], [false, 1], JSON.stringify(r));
});
