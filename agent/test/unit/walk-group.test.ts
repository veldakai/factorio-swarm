// A group too strong for the agent alone that comes into view ahead on a walk: the walk turns back at once (self-defence.ts).
import test from 'node:test';
import assert from 'node:assert/strict';
import { groupAhead, selfDefence } from '../../src/self-defence.ts';
import type { Combat, Enemy } from '../../../rig/src/combat.ts';
import type { FightResult } from '../../../rig/src/routines/fight.ts';

type P = { x: number; y: number };
const foe = (name: string, count: number, at: P, from: P): Enemy => ({ name, kind: 'unit', count, nearest: at, distance: Math.hypot(at.x - from.x, at.y - from.y) });
/** The group mira met on 2026-12-23 at 23:16, 13 to 15 tiles ahead of the walk. */
const group = (from: P, k = 1): Enemy[] => [foe('medium-spitter', 8 * k, { x: from.x - 10, y: from.y - 9 }, from), foe('small-spitter', 2, { x: from.x - 11, y: from.y - 9 }, from), foe('big-spitter', 1, { x: from.x - 11, y: from.y - 10 }, from)];
const combat = (position: P, o: Partial<Combat> = {}): Combat => ({ tick: 1000, position, health: 250, maxHealth: 250, gun: 'submachine-gun', ammo: 'piercing-rounds-magazine', magazines: 50, loadedSlot: 1, selectedSlot: 1, spare: 100, armour: 'heavy-armor', enemies: [], turrets: [], alerts: [], ...o });
const A = { x: -330, y: 54 }, B = { x: -334, y: 50 };

function body(turrets: P[] | (() => Promise<P[]>)) {
  const st = { c: combat(A), t: 0, steps: [] as P[], fights: 0 };
  const d = selfDefence({
    read: async () => st.c, hands: {}, now: () => st.t, fight: async () => { st.fights++; return { ok: true, reason: '' } as FightResult; },
    stepAway: async (to) => { st.steps.push(to); return { ok: true }; }, turrets: typeof turrets === 'function' ? turrets : async () => turrets,
  });
  return { st, d };
}

test('a group stronger than the agent ahead on the walk ends it before a bite, and the body goes behind turrets only the team knows', async () => {
  const { st, d } = body([{ x: -290, y: 85 }, { x: -288, y: 85 }]);
  assert.equal(await d.alarm(), false);
  st.t += 700; st.c = combat(B, { enemies: group(B) });
  assert.equal(await d.alarm(), true);
  await d.defend();
  assert.equal(st.fights, 0);
  assert.equal(st.steps.length, 1);
  assert.ok(Math.hypot(st.steps[0]!.x + 289, st.steps[0]!.y - 85) < 10, JSON.stringify(st.steps));
  assert.match(d.lines()!, /^A group of 11 enemies came into view at -344, 41, too many to meet alone in the open: your walk was stopped and you turned back towards your loaded turrets at -290, 85 \(done for you\)/);
  st.t += 700; // it stands there now: no second turn
  assert.equal(await d.alarm(), false);
});

test('no turret known, or the board does not answer: away from the group', async () => {
  for (const turrets of [async () => [], () => new Promise<P[]>(() => {}), async () => { throw new Error('board busy'); }]) {
    const { st, d } = body(turrets);
    await d.alarm();
    st.t += 700; st.c = combat(B, { enemies: group(B) });
    await d.defend();
    assert.ok(st.steps[0]!.x > B.x && st.steps[0]!.y > B.y, JSON.stringify(st.steps));
    assert.match(d.lines()!, /away from them \(no loaded turret of yours within reach\)/);
  }
});

test('not a group ahead: few enemies, a body that stands or walks away, one under a loaded turret', () => {
  const c = combat(B, { enemies: group(B) }), before = combat(A);
  assert.equal(groupAhead(before, c)?.name, 'medium-spitter');
  assert.equal(groupAhead(undefined, c), undefined);
  assert.equal(groupAhead(combat({ x: B.x + 1, y: B.y + 1 }), c), undefined, 'stands');
  assert.equal(groupAhead(combat({ x: B.x - 4, y: B.y - 4 }), c), undefined, 'walks away');
  assert.equal(groupAhead(before, combat(B, { enemies: [foe('small-biter', 3, { x: -344, y: 41 }, B)] })), undefined, 'few');
  assert.equal(groupAhead(before, combat(B, { enemies: group(B), turrets: [{ x: B.x + 18, y: B.y, loaded: true }] })), undefined, 'under a turret');
  assert.ok(groupAhead(before, combat(B, { enemies: group(B), turrets: [{ x: B.x + 18.1, y: B.y, loaded: true }] })));
  assert.equal(groupAhead(before, combat(B, { health: null, enemies: group(B) })), undefined, 'dead');
});
