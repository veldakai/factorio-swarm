// Unit: clearing a belt with the pick-up key held, against a fake player (no game).
import test from 'node:test';
import assert from 'node:assert/strict';
import { clearBelt, corners, type ClearHands } from '../../src/routines/clear-belt.ts';

const P = (x: number, y: number) => ({ x, y });
function world(o: { path?: unknown; walkFails?: boolean } = {}) {
  const st = { keys: [] as string[], walks: [] as unknown[], cleared: false };
  const hands = {
    name: 'a1',
    bridge: { raw: async () => ({ ok: true, result: JSON.stringify(o.path ?? { path: [P(0.5, 0.5), P(1.5, 0.5), P(2.5, 0.5), P(2.5, 1.5)], load: st.cleared ? [] : { coal: 20, 'iron-ore': 8 } }) }) },
    self: async () => ({ inventory: st.cleared ? [{ name: 'coal', count: 25 }, { name: 'iron-ore', count: 8 }] : [{ name: 'coal', count: 5 }] }),
    walkTo: async (p: unknown) => { st.walks.push(p); if (o.walkFails && st.walks.length > 1) return { ok: false, reason: 'stuck' }; if (st.walks.length > 1) st.cleared = true; return { ok: true, position: p }; },
    key: async (k: string, down: boolean) => { st.keys.push(k + (down ? ' down' : ' up')); },
    closeGui: async () => ({ ok: true }), clearCursor: async () => ({ ok: true }),
  };
  return { hands: hands as unknown as ClearHands, st };
}

test('corners: where a path turns, and its end', () => {
  assert.deepEqual(corners([P(0, 0), P(1, 0), P(2, 0), P(2, 1), P(2, 2)]), [P(2, 0), P(2, 2)]);
  assert.deepEqual(corners([P(0, 0), P(4, 0), P(5, 0)]), [P(5, 0)], 'an underground gap is no corner');
});

test('clearBelt: walks the belt with the key held and says what it took', async () => {
  const w = world();
  const r = await clearBelt(w.hands, P(0.5, 0.5), P(2.5, 1.5));
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual(r.ok && [r.before, r.after, r.gained, r.tiles], [{ coal: 20, 'iron-ore': 8 }, {}, { coal: 20, 'iron-ore': 8 }, 4]);
  assert.deepEqual(w.st.walks, [P(0.5, 0.5), P(2.5, 0.5), P(2.5, 1.5)]);
  assert.deepEqual(w.st.keys, ['pick-items down', 'pick-items up']);
});

test('clearBelt: the key goes up when the walk fails; a wrong order or a missing belt is refused before any step', async () => {
  const w = world({ walkFails: true });
  const r = await clearBelt(w.hands, P(0.5, 0.5), P(2.5, 1.5));
  assert.match(r.ok ? '' : r.reason, /stuck/);
  assert.equal(w.st.keys.at(-1), 'pick-items up');
  for (const [path, why] of [[{ apart: true }, /direction it runs/], [{ missing: 'last' }, /no belt on the last/]] as const) {
    const x = world({ path });
    const f = await clearBelt(x.hands, P(0, 0), P(1, 0));
    assert.match(f.ok ? '' : f.reason, why);
    assert.equal(x.st.walks.length, 0);
  }
});
