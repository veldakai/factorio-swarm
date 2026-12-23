// A position belongs to a surface: what was seen on Nauvis is not known on Vulcanus, and is there again on the way back.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readCombat } from '../../src/combat.ts';
import { readLosses } from '../../src/losses.ts';
import { Memory } from '../../src/memory.ts';
import { HOME, notePlace, onPlace, placeKey, placeNow, readPlace, surfaceFile, type Place } from '../../src/place.ts';
import { noteSeen, noteWorms } from '../../src/refuge.ts';
import type { Bridge } from '../../src/bridge.ts';

const now = { tick: 100, wall: 0 };
/** A bridge that answers every read with this. */
const bridge = (answer: () => unknown) => ({ raw: async () => ({ ok: true, result: JSON.stringify(answer()) }) }) as unknown as Bridge;

test('memory: facts of one surface are not recalled on another and come back; what has no place goes along', () => {
  const m = new Memory();
  m.remember('at', '10,20', { name: 'gun-turret' }, now);
  m.remember('inventory', 'me', [{ name: 'coal', count: 5 }], now);
  const v = m.version;
  m.moveTo('vulcanus');
  assert.ok(m.version > v);
  assert.equal(m.recall('at', '10,20', now), undefined);
  assert.deepEqual(m.keys('at'), []);
  assert.equal(m.recall<{ count: number }[]>('inventory', 'me', now)!.value[0]!.count, 5);
  m.remember('at', '10,20', { name: 'foundry' }, now);
  m.moveTo(HOME);
  assert.equal(m.recall<{ name: string }>('at', '10,20', now)!.value.name, 'gun-turret');
});

test('memory: the saved facts of Nauvis look as before, an old file is Nauvis, and a run that starts away keeps both apart', () => {
  const m = new Memory();
  m.remember('at', '1,2', { name: 'lab' }, now);
  const old = m.snapshot();
  assert.deepEqual(Object.keys(old), ['at']);
  m.moveTo('vulcanus');
  m.remember('at', '1,2', { name: 'foundry' }, now);
  m.remember('inventory', 'me', [], now);
  const both = m.snapshot();
  assert.deepEqual(Object.keys(both).sort(), ['@vulcanus at', 'at', 'inventory']);
  assert.deepEqual(both.at, old.at);

  const back = new Memory();
  back.moveTo('vulcanus');
  assert.equal(back.restore(both), 3);
  assert.equal(back.recall<{ name: string }>('at', '1,2', now)!.value.name, 'foundry');
  assert.ok(back.recall('inventory', 'me', now));
  back.moveTo(HOME);
  assert.equal(back.recall<{ name: string }>('at', '1,2', now)!.value.name, 'lab');
  const fresh = new Memory();
  fresh.restore(old);
  assert.equal(fresh.recall<{ name: string }>('at', '1,2', now)!.value.name, 'lab');
});

test('the place is told once per change, before anything else uses the read; turrets and worms seen are kept per surface', async () => {
  let place: Place = { surface: HOME };
  const b = bridge(() => ({ tick: 1, position: { x: 0, y: 0 }, place, health: 250, magazines: 0, spare: 0, selectedSlot: 1, enemies: {}, turrets: place.surface === HOME ? [{ x: 5, y: 5, loaded: true }] : {}, alerts: {}, friends: {} }));
  const heard: string[] = [];
  onPlace(b, (p) => { assert.equal(placeNow(b).surface, p.surface); heard.push(`${p.surface}${p.over ? ' over ' + p.over : ''}`); });
  await readCombat(b, 'juno');
  noteWorms(b, [{ x: 1, y: 1 }]);
  assert.equal(placeKey(b), b, 'at home the caches are those of before');
  place = { surface: 'platform-1', platform: 'Lab', over: 'nauvis' };
  await readCombat(b, 'juno'); await readCombat(b, 'juno');
  place = { surface: 'platform-1', platform: 'Lab' };
  await readCombat(b, 'juno');
  place = { surface: 'vulcanus' };
  await readCombat(b, 'juno');
  assert.deepEqual(heard, ['platform-1 over nauvis', 'platform-1', 'vulcanus']);
  assert.equal(noteSeen(b, { tick: 2, turrets: [], friends: [] }).turrets.size, 0);
  assert.equal(noteWorms(b, []).length, 0);
  notePlace(b, { surface: HOME });
  assert.equal(noteSeen(b, { tick: 2, turrets: [], friends: [] }).turrets.size, 1);
  assert.equal(noteWorms(b, []).length, 1);
});

test('readPlace: the platform only when aboard; an answer without a surface is an error', async () => {
  assert.deepEqual(await readPlace(bridge(() => ({ surface: 'vulcanus' })), 'juno'), { surface: 'vulcanus' });
  assert.deepEqual(await readPlace(bridge(() => ({ surface: 'platform-1', platform: 'Lab', over: 'vulcanus' })), 'juno'), { surface: 'platform-1', platform: 'Lab', over: 'vulcanus' });
  await assert.rejects(readPlace(bridge(() => ({})), 'juno'), /which surface/);
});

test('a file of positions keeps its old name on Nauvis', () => {
  assert.equal(surfaceFile('layout.json'), 'layout.json');
  assert.equal(surfaceFile('owned-juno.json', 'platform-1'), 'owned-juno@platform-1.json');
});

test('the losses read says of which surface it is, by the body and not by the view', async () => {
  let code = '';
  const b = { raw: async (m: { code: string }) => { code = m.code; return { ok: true, result: JSON.stringify({ tick: 5, surface: 'platform-1', position: { x: 0, y: 0 }, lost: {}, hot: {}, places: {} }) }; } } as unknown as Bridge;
  assert.deepEqual(await readLosses(b, 'juno', []), { tick: 5, surface: 'platform-1', position: { x: 0, y: 0 }, lost: [], hot: [], places: [] });
  assert.match(code, /surf, here = P\.physical_surface[\s\S]*surface = surf\.name/);
});
