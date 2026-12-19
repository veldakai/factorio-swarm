// Unit: placeInserter against a fake player and fake bridge (no game).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { placeInserter, type InserterHands } from '../../src/build.ts';

const P = (x: number, y: number) => ({ x, y });
function world(o: { ends?: { pickup: any; drop: any }; placeFails?: string; fuelFails?: boolean; throws?: boolean } = {}) {
  const st = { placedDir: '' as string, pickedUp: 0, releases: 0, clears: 0, fuelCalls: 0 };
  const hands = {
    name: 'a1',
    bridge: { raw: async (r: any) => {
      if (r.code.includes('pickup_target')) {
        const e = o.ends ?? { pickup: P(3.5, 5.5), drop: P(5.3, 5.5) }; // an inserter at 4.5,5.5 carrying east
        return { ok: true, result: JSON.stringify({ ...e, direction: 12, position: P(4.5, 5.5), pickup_target: { name: 'transport-belt', position: P(3.5, 5.5) } }) };
      }
      throw new Error('unexpected');
    } },
    place: async (_n: string, pos: any, opts: any) => {
      if (o.throws) throw new Error('No manual crafter');
      st.placedDir = opts.direction;
      return o.placeFails ? { ok: false, reason: o.placeFails } : { ok: true, entity: { name: 'burner-inserter', position: pos, direction: 12 } };
    },
    closeGui: async () => ({ ok: true }),
    select: async () => ({ ok: true }),
    insertInto: async () => { st.fuelCalls++; return o.fuelFails ? { ok: false, reason: 'not in inventory' } : { ok: true, moved: 4, requested: 3 }; },
    pickUpEntity: async () => { st.pickedUp++; return { ok: true, gained: {} }; },
    releaseAll: async () => { st.releases++; },
    clearCursor: async () => { st.clears++; return { ok: true }; },
  };
  return { hands: hands as unknown as InserterHands, st };
}

test('carries east: the entity is built facing west, the side it picks up from; ends and what stands there are reported', async () => {
  const w = world();
  const r = await placeInserter(w.hands, { at: P(4, 5), carries: 'east', item: 'burner-inserter', fuel: { item: 'coal', count: 3 } });
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(w.st.placedDir, 'west');
  assert.deepEqual(r.ok && [r.pickupTile, r.dropTile], [P(3, 5), P(5, 5)]);
  assert.equal(r.ok && r.pickupFrom, 'transport-belt');
  assert.equal(r.ok && r.fuelled, 4);
});

test('an arm that points elsewhere: the inserter is picked up again and the reason has both tile pairs', async () => {
  const w = world({ ends: { pickup: P(4.5, 6.5), drop: P(4.5, 4.3) } });
  const r = await placeInserter(w.hands, { at: P(4, 5), carries: 'east' });
  assert.ok(!r.ok && /picks up at 4,6 and drops at 4,4, not 3,5 and 5,5; picked it up again/.test(r.reason), JSON.stringify(r));
  assert.equal(w.st.pickedUp, 1);
});

test('place failures and fuel failures come back as results; a throwing sense does not escape', async () => {
  const a = await placeInserter(world({ placeFails: 'not in inventory' }).hands, { at: P(4, 5), carries: 'east' });
  assert.ok(!a.ok && a.reason === 'not in inventory');
  const f = world({ fuelFails: true });
  const b = await placeInserter(f.hands, { at: P(4, 5), carries: 'east', item: 'burner-inserter', fuel: { item: 'coal', count: 3 } });
  assert.ok(!b.ok && /fuel: not in inventory/.test(b.reason));
  const t = world({ throws: true });
  const c = await placeInserter(t.hands, { at: P(4, 5), carries: 'east' });
  assert.ok(!c.ok && /No manual crafter/.test(c.reason));
  assert.ok(t.st.releases === 1 && t.st.clears === 1);
});

test('a boundary on the tile: coordinates inside one tile mean the same tile', async () => {
  const w = world();
  const r = await placeInserter(w.hands, { at: P(4.99, 5.01), carries: 'east' });
  assert.ok(r.ok, JSON.stringify(r));
});
