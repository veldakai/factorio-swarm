// An agent that died answering an attack is not called to walk into the next one (board.ts, beaten). Play of 2026-12-29/30: the Nauvis
// agent died three times in two hours after "Go and fight".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Board, DOWN_MS, type Standing } from '../../src/board.ts';
import { attackText } from '../../src/fight-tool.ts';

type Spot = { x: number; y: number };
const BASE = { x: 137, y: 146 }, NEXT = { x: -228, y: 302 }, HOME = { x: 150, y: 150 };
const stand = (p: Spot, o: Partial<Standing> = {}): Standing => ({ ...p, alive: true, armed: true, armour: true, wears: 'modular-armor', gun: 'submachine-gun', health: 1, ...o });
async function withBoard(f: (b: Board, clock: { t: number }) => Promise<void>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'down-')), clock = { t: 1_000_000 };
  try { await f(new Board(dir, { now: () => clock.t }), clock); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
async function look(b: Board, at: Spot, who: Standing, tick = 100) {
  await b.standing('otto', who);
  const alert = { type: 'entity_destroyed' as const, name: 'laser-turret', tick, ...at };
  const v = (await b.attackLook('otto', [alert], who)).verdicts[0]!;
  return { v, text: attackText(alert, { tick, enemies: [] }, 'otto', v, true) };
}
/** Called to an attack at BASE, dies there, and is back at home. */
async function die(b: Board, clock: { t: number }) {
  assert.equal((await look(b, BASE, stand(BASE))).v.call, true);
  clock.t += 3000;
  await b.standing('otto', stand(HOME, { alive: false, armour: false, wears: null }));
  await b.standing('otto', stand(HOME, { armour: false, wears: null }));
  clock.t += 2 * 60_000; // past FIT_BACK_MS
}
const later = (clock: { t: number }, ms = 30 * 60_000) => { clock.t += ms; };

test('no death: the fit agent is called to go and fight', () => withBoard(async (b) => {
  const { v, text } = await look(b, NEXT, stand(HOME));
  assert.equal(v.call, true);
  assert.match(text, /Go and fight/);
}));

test('died 30 minutes ago at an attack, same kit or less: not a call, no "Go and fight"', () => withBoard(async (b, clock) => {
  await die(b, clock);
  later(clock);
  for (const who of [stand(HOME), stand(HOME, { armour: false, wears: null, gun: 'pistol' })]) {
    const { v, text } = await look(b, NEXT, who);
    assert.equal(v.call, false);
    assert.doesNotMatch(text, /go and fight/i);
    assert.match(text, /For you: you were beaten at an attack \d+ minutes ago with this kit\./);
    clock.t += 5 * 60_000;
  }
}));

test('the same death, better armour or a better gun since: called as before', () => withBoard(async (b, clock) => {
  await die(b, clock);
  later(clock);
  assert.equal((await look(b, NEXT, stand(HOME, { wears: 'power-armor' }))).v.call, true);
}));

test('died armed, died again naked, the first kit back: not a call', () => withBoard(async (b, clock) => {
  await die(b, clock);
  later(clock);
  const naked = { armour: false, wears: null, gun: 'pistol' };
  await b.standing('otto', stand(HOME, naked));
  await b.standing('otto', stand(HOME, { ...naked, alive: false }));
  await b.standing('otto', stand(HOME, naked));
  clock.t += 2 * 60_000;
  assert.equal((await look(b, NEXT, stand(HOME))).v.call, false);
}));

test('two hours after the death it is called again', () => withBoard(async (b, clock) => {
  await die(b, clock);
  later(clock, DOWN_MS);
  assert.equal((await look(b, NEXT, stand(HOME))).v.call, true);
}));

test('nobody is fit and turrets and a roboport cover the place: the line leaves it to them', () => withBoard(async (b, clock) => {
  await die(b, clock);
  later(clock);
  await b.laserLooks('otto', Array.from({ length: 32 }, (_, i) => ({ x: NEXT.x - 10 + 3 * (i % 8), y: NEXT.y - 4 - 3 * Math.floor(i / 8), tick: 1, power: true })));
  await b.standing('otto', stand(HOME));
  const alert = { type: 'entity_destroyed' as const, name: 'laser-turret', tick: 100, ...NEXT, stands: [{ name: 'roboport', x: NEXT.x + 30, y: NEXT.y + 30 }] };
  const v = (await b.attackLook('otto', [alert], stand(HOME))).verdicts[0]!;
  assert.equal(attackText(alert, { tick: 100, enemies: [] }, 'otto', v, true),
    'Attack at -228, 302: turrets and robots hold it, do not walk there. Check from the map that robots have laser-turret and repair-pack; go on with your task.');
}));
