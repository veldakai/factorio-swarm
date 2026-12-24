// A group too strong for the agent alone that comes into view ahead on a walk: the walk ends at once and the fight falls back (self-defence.ts).
import test from 'node:test';
import assert from 'node:assert/strict';
import { groupAhead, selfDefence } from '../../src/self-defence.ts';
import { noteSeen } from '../../../rig/src/refuge.ts';
import type { Combat, Enemy } from '../../../rig/src/combat.ts';
import type { FightResult } from '../../../rig/src/routines/fight.ts';

type P = { x: number; y: number };
const foe = (name: string, count: number, at: P, from: P): Enemy => ({ name, kind: 'unit', count, nearest: at, distance: Math.hypot(at.x - from.x, at.y - from.y) });
/** The group mira met on 2026-12-23 at 23:16, 13 to 15 tiles ahead of the walk. */
const group = (from: P, k = 1): Enemy[] => [foe('medium-spitter', 8 * k, { x: from.x - 10, y: from.y - 9 }, from), foe('small-spitter', 2, { x: from.x - 11, y: from.y - 9 }, from), foe('big-spitter', 1, { x: from.x - 11, y: from.y - 10 }, from)];
const combat = (position: P, o: Partial<Combat> = {}): Combat => ({ tick: 1000, position, health: 250, maxHealth: 250, gun: 'submachine-gun', ammo: 'piercing-rounds-magazine', magazines: 50, loadedSlot: 1, selectedSlot: 1, spare: 100, armour: 'heavy-armor', enemies: [], turrets: [], alerts: [], ...o });
const A = { x: -330, y: 54 }, B = { x: -334, y: 50 };

function body(turrets: () => Promise<P[]>, seated?: () => Promise<boolean>) {
  const owner = {}, st = { c: combat(A), t: 0, fights: [] as P[], knew: [] as string[] };
  const d = selfDefence({
    read: async () => st.c, hands: {}, now: () => st.t, owner: () => owner, turrets, stepAway: async () => ({ ok: true }), ...(seated ? { seated } : {}),
    fight: async (target) => { st.fights.push(target); st.knew = [...noteSeen(owner, combat(B)).turrets.keys()]; return { ok: true, reason: '' } as FightResult; },
  });
  return { st, d };
}

test('a group stronger than the agent ahead on the walk ends it before a bite, and the fight that falls back knows the turrets of the team', async () => {
  const { st, d } = body(async () => [{ x: -306, y: 90 }]);
  assert.equal(await d.alarm(), false);
  st.t += 700; st.c = combat(B, { enemies: group(B) });
  assert.equal(await d.alarm(), true);
  st.t += 700; // the walk has ended: the body stands
  await d.defend();
  assert.deepEqual(st.fights, [{ x: B.x - 10, y: B.y - 9 }]);
  assert.deepEqual(st.knew, ['-306,90']);
  st.t += 700; // it stands there now, and they are 13 tiles off: no second alarm
  assert.equal(await d.alarm(), false);
});

test('out of the car a moment after an attack on it: a strong group ahead of the walk is turned back from at once', async () => {
  let seated = true;
  const { st, d } = body(async () => [], async () => seated);
  st.c = combat(A, { enemies: [foe('small-biter', 1, { x: A.x + 5, y: A.y }, A)] });
  assert.equal(await d.alarm(), false, 'in the car');
  seated = false;
  assert.equal(await d.alarm(), true, 'on foot with a biter at 5 tiles, before the next look');
  st.t += 700; st.c = combat(A);
  assert.equal(await d.alarm(), false);
  st.t += 700; st.c = combat(B, { enemies: group(B) });
  assert.equal(await d.alarm(), true, '1.4 s after the look in the car');
  await d.defend();
  assert.equal(st.fights.length, 1);
});

test('a walk that met a group more than 3 s ago is no alarm any more', async () => {
  const { st, d } = body(async () => []);
  await d.alarm();
  st.t += 700; st.c = combat(B, { enemies: group(B) });
  assert.equal(await d.alarm(), true);
  st.t += 3000;
  assert.equal(await d.alarm(), true);
  st.t += 700;
  assert.equal(await d.alarm(), false);
});

test('a board that does not answer or fails holds nothing up', async () => {
  for (const turrets of [() => new Promise<P[]>(() => {}), async () => { throw new Error('board busy'); }]) {
    const { st, d } = body(turrets);
    await d.alarm();
    st.t += 700; st.c = combat(B, { enemies: group(B) });
    const t = Date.now();
    await d.defend();
    assert.equal(st.fights.length, 1);
    assert.ok(Date.now() - t < 2000);
  }
});

test('biters that loaded turrets ahead already shoot do not stop a walk to help there', () => {
  const at = { x: 26, y: 0 }, before = combat({ x: -4, y: 0 }), here = { x: 0, y: 0 };
  const block = (loaded: boolean, off = 0) => Array.from({ length: 8 }, (_, i) => ({ x: at.x + off + (i % 4) * 2, y: Math.floor(i / 4) * 2, loaded }));
  const five = [foe('medium-biter', 5, { x: 25, y: 3 }, here)];
  assert.equal(groupAhead(before, combat(here, { enemies: five, turrets: block(true) })), undefined);
  assert.equal(groupAhead(before, combat(here, { enemies: five }))?.name, 'medium-biter', 'without the turrets');
  assert.equal(groupAhead(before, combat(here, { enemies: five, turrets: block(false) }))?.name, 'medium-biter', 'empty turrets');
  const lone = (x: number) => combat(here, { enemies: [foe('medium-biter', 5, { x: 30, y: 0 }, here)], turrets: [{ x, y: 0, loaded: true }] });
  assert.equal(groupAhead(before, lone(48)), undefined, '18 tiles from the turret');
  assert.equal(groupAhead(before, lone(48.1))?.name, 'medium-biter');
  // one kind in two places: those by the turrets are left out, the others still count
  const two = (n: number): Enemy => ({ ...foe('medium-biter', 5 + n, { x: 25, y: 3 }, here), groups: [{ x: 25, y: 3, count: 5 }, { x: 20, y: -25, count: n }] });
  assert.equal(groupAhead(before, combat(here, { enemies: [two(1)], turrets: block(true) })), undefined);
  assert.deepEqual(groupAhead(before, combat(here, { enemies: [two(5)], turrets: block(true) }))?.nearest, { x: 20, y: -25 });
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
