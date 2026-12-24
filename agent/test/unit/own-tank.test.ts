// The agent's own tank: its place and load are known from afar and after a restart, and a tank that is gone is forgotten once the place
// is seen. The real ownership record and memory; the client is a fake that answers the reads.
import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Memory } from '../../../rig/src/memory.ts';
import type { AwayTank, TankNestResult } from '../../../rig/src/routines/tank-nest.ts';
import { VEHICLES } from '../../../rig/src/drive.ts';
import { kitNow, lookOwnTank, ownTank } from '../../src/own-tank.ts';
import { Ownership } from '../../src/ownership.ts';
import { tankNestTool } from '../../src/tank-nest-tool.ts';
import { takeFrom } from '../../src/tools.ts';

type Pos = { x: number; y: number };
const PARKED = { x: 100, y: 0 };
/** The map: where the agent stands and where a tank does, with what in it. */
type Map_ = { me: Pos; tank?: { at: Pos; shells: number; turrets: number }; seated?: boolean; broken?: boolean; /** Looks into the tank so far. */ into?: number };
function hands(dir: string, w: Map_, memory = new Memory()) {
  const own = new Ownership(dir, 'kit'), json = (v: unknown) => ({ ok: true, result: JSON.stringify(v) });
  const near = () => w.tank && Math.hypot(w.tank.at.x - w.me.x, w.tank.at.y - w.me.y) <= 55;
  const raw = async (r: { code: string }) => {
    if (r.code.includes('riding_state')) return json(w.seated ? { tick: 9, name: 'tank', position: w.tank!.at, orientation: 0, speed: 0, health: 2000, max: 2000, fuel: 5, gas: 0, wheel: 1 } : {});
    if (r.code.includes('get_passenger()') && r.code.includes('fuel = n')) return w.broken ? { ok: false, error: 'no character' } : json(near() && !w.seated ? [{ name: 'tank', position: w.tank!.at, dist: 5, fuel: 10 }] : []);
    if (r.code.includes('car_trunk')) w.into = (w.into ?? 0) + 1;
    if (r.code.includes('car_trunk')) return json(w.tank ? { tick: 9, name: 'tank', position: w.tank.at, seated: !!w.seated, speed: 0, health: 1200, maxHealth: 2000, slot: 1, guns: [{ slot: 1, gun: 'tank-cannon', ammo: 'cannon-shell', count: w.tank.shells, rounds: w.tank.shells }], fuel: [{ name: 'solid-fuel', count: 25 }], trunk: [{ name: 'gun-turret', count: w.tank.turrets }] } : {});
    if (r.code.includes('users')) return json({ tick: 9, users: [] });
    if (r.code.includes('polluted')) return json({ nests: [], own: {}, polluted: {}, turrets: {} });
    return json([]);
  };
  const p = { bridge: { raw }, name: 'kit', closeMap: async () => {} };
  const looks = { p, memory, map: async (box: unknown) => ({ ok: true, value: { rect: box } }), changed: () => {} };
  const self = async () => ({ position: w.me, inventory: [], health: 250, tick: 9 });
  const cars = { owns: (n: string, at: Pos) => own.ownsCar(n, at), moved: own.move.bind(own), underWay: () => {}, where: () => own.placesOf(VEHICLES), gone: (n: string, at: Pos) => own.carGone(n, at) };
  return { h: { ...p, looks, self, cars, takeFrom: async () => { w.tank!.shells -= 2; return { ok: true, taken: { 'cannon-shell': 2 } }; } } as never, memory, own };
}
const folder = (c: TestContext) => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'own-tank-')); c.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir; };

test('parked and walked away from: place and load are known 100 tiles off, also after a restart', async (c) => {
  const dir = folder(c), w: Map_ = { me: { x: 95, y: 0 }, tank: { at: PARKED, shells: 42, turrets: 29 } }, a = hands(dir, w);
  a.own.record('tank', PARKED, 5);
  assert.equal(await lookOwnTank(a.h), undefined);
  w.me = { x: 0, y: 0 };
  const memory = new Memory();
  memory.restore(JSON.parse(JSON.stringify(a.memory.snapshot()))); // what resume.ts saves
  const b = hands(dir, w, memory);
  await lookOwnTank(b.h); // too far to see anything: nothing is forgotten
  const t = ownTank(b.h, memory, w.me)!;
  assert.deepEqual([t.position, t.tiles, t.inSight, t.holds!.guns[0]!.count, t.holds!.trunk], [PARKED, 100, false, 42, [{ name: 'gun-turret', count: 29 }]]);
  let away: AwayTank | undefined;
  const r = await tankNestTool(undefined, undefined, async (_p, o) => { away = o.away; return { ok: true, dry_run: true, cleared: false, left: [], killed: [], tank: { where: 'away', x: 100, y: 0, tiles: 100 } } as TankNestResult; }).run(b.h, { x: 300, y: 0, dry_run: true });
  assert.deepEqual([away?.position, away?.holds?.guns[0]!.count], [PARKED, 42]);
  assert.match(String((r.tank as { seen: string }).seen), /ago$/);
  assert.deepEqual([(r.tank as { health?: number }).health, (r.tank as { max_health?: number }).max_health], [1200, 2000]);
});

test('gone when the place is seen empty: record and load are forgotten, for the team too; from afar nothing is', async (c) => {
  const dir = folder(c), w: Map_ = { me: { x: 95, y: 0 }, tank: { at: PARKED, shells: 42, turrets: 29 } }, a = hands(dir, w);
  a.own.record('tank', PARKED, 5);
  await lookOwnTank(a.h);
  delete w.tank; w.me = { x: 40, y: 0 };
  await lookOwnTank(a.h);
  assert.ok(ownTank(a.h, a.memory, w.me), '60 tiles off its place is not in sight');
  w.me = { x: 60, y: 0 };
  await lookOwnTank(a.h);
  assert.deepEqual([ownTank(a.h, a.memory, w.me), a.memory.keys('own_tank'), new Ownership(dir, 'kit').placesOf(['tank'])], [undefined, [], []]);
});

test('a tank last seen rolling is written off once the agent stands at the place', async (c) => {
  const w: Map_ = { me: { x: 70, y: 0 } }, a = hands(folder(c), w);
  a.own.record('tank', { x: 90, y: 0 }, 5);
  a.own.move('tank', { x: 90, y: 0 }, PARKED, true, { speed: 20, tick: 9 });
  await lookOwnTank(a.h);
  assert.equal(ownTank(a.h, a.memory, w.me)?.inSight, false);
  w.me = { x: 97, y: 0 };
  await lookOwnTank(a.h);
  assert.equal(ownTank(a.h, a.memory, w.me), undefined);
});

test('what is taken out of the tank by hand is known at once; a look that fails says so and forgets nothing', async (c) => {
  const w: Map_ = { me: { x: 95, y: 0 }, tank: { at: PARKED, shells: 42, turrets: 29 } }, a = hands(folder(c), w);
  a.own.record('tank', PARKED, 5);
  assert.ok((await takeFrom.run(a.h, { name: 'tank', x: 100, y: 0, item: 'cannon-shell', count: 2 })).ok);
  assert.equal(ownTank(a.h, a.memory, w.me)!.holds!.guns[0]!.count, 40);
  w.broken = true;
  assert.match((await lookOwnTank(a.h))!, /^your own tank could not be looked at: /);
  assert.equal(ownTank(a.h, a.memory, w.me)!.holds!.guns[0]!.count, 40);
});

test('the tank it sits in is noted where it is', async (c) => {
  const w: Map_ = { me: { x: 300, y: 0 }, tank: { at: { x: 300, y: 0 }, shells: 7, turrets: 0 }, seated: true }, a = hands(folder(c), w);
  a.own.record('tank', PARKED, 5);
  a.own.move('tank', PARKED, w.tank!.at, true);
  await lookOwnTank(a.h);
  const t = ownTank(a.h, a.memory, w.me)!;
  assert.deepEqual([t.position, t.holds!.guns[0]!.count], [w.tank!.at, 7]);
});

test('the kit asked for every minute beside the parked tank, or in it, looks into it never; a tank that is gone is still forgotten', async (c) => {
  const w: Map_ = { me: { x: 95, y: 0 }, tank: { at: PARKED, shells: 42, turrets: 29 } }, a = hands(folder(c), w);
  a.own.record('tank', PARKED, 5);
  await lookOwnTank(a.h);
  const looks = w.into, first = await kitNow(a.h, a.memory);
  w.tank!.shells = 7; // somebody else took some: only a look into it would show that
  assert.equal(await kitNow(a.h, a.memory), first);
  assert.match(first, /"cannon-shell",42/);
  w.seated = true;
  await kitNow(a.h, a.memory);
  assert.deepEqual([looks, w.into], [1, 1]);
  w.seated = false; delete w.tank;
  assert.doesNotMatch(await kitNow(a.h, a.memory), /cannon-shell/);
  assert.deepEqual([ownTank(a.h, a.memory, w.me), a.own.placesOf(['tank'])], [undefined, []]);
});
