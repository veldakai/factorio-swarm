// Artillery is always protected: the check on the turrets round a gun, and what the tools do with it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { artilleryCover, guardArtillery, readAround, type Around } from '../../src/artillery-cover.ts';
import type { Tool } from '../../src/tools.ts';

const gun = { x: 77.5, y: -80.5 };
type Side = 'north' | 'east' | 'south' | 'west';
const row = (side: Side, n: number) => Array.from({ length: n }, (_, k) => {
  const out = 10, along = k - 5;
  return side === 'north' ? { x: gun.x + along, y: gun.y - out } : side === 'south' ? { x: gun.x + along, y: gun.y + out }
    : side === 'east' ? { x: gun.x + out + 2, y: gun.y + along } : { x: gun.x - out - 2, y: gun.y + along };
});
const nests = [{ x: gun.x, y: gun.y - 150 }, { x: gun.x - 160, y: gun.y }];
const real: Around = { turrets: [...row('east', 12), ...row('south', 4)], nests };
const full: Around = { turrets: [...row('north', 8), ...row('east', 4), ...row('south', 4), ...row('west', 8)], nests };

const fake = (name: string) => {
  const ran: unknown[] = [];
  const tool = { name, run: async (_h: unknown, i: unknown) => { ran.push(i); return { ok: true }; } } as unknown as Tool;
  return { tool, ran };
};
const shells = { name: 'artillery-turret', x: gun.x, y: gun.y, item: 'artillery-shell', count: 3, also: [] };
const call = async (name: string, input: Record<string, unknown>, around: Around | Error) => {
  const f = fake(name);
  const r = await guardArtillery(f.tool, async () => { if (around instanceof Error) throw around; return around; }).run({} as never, input);
  return { r: r as Record<string, unknown>, ran: f.ran.length };
};

test('the real case: nothing north and west where the nests are', async () => {
  const c = artilleryCover(gun, real.turrets, nests);
  assert.deepEqual(c, { protected: false, counts: { north: 0, east: 12, south: 4, west: 0 }, nestSides: ['north', 'west'], missing: { north: 8, west: 8 } });
  const { r, ran } = await call('insert_into', shells, real);
  assert.equal(ran, 0);
  assert.equal(r.reason, 'no shells put in: the artillery at 78, -80 is not protected: working turrets within 30 tiles north 0, east 12, south 4, west 0; nests north and west; needed 8 more north, 8 more west. ' +
    'Next: substation there first, then lasers, repair-pack in the robot network, then the same call again, by day');
});

test('protected: eight on the nest sides, four on the others; one short is not', async () => {
  assert.equal(artilleryCover(gun, full.turrets, nests).protected, true);
  assert.equal(artilleryCover(gun, full.turrets.slice(1), nests).protected, false);
  assert.equal(artilleryCover(gun, full.turrets, nests, true).protected, false);
  const { r, ran } = await call('insert_into', shells, full);
  assert.equal(ran, 1);
  assert.match(String(r.artillery), /by day/);
});

test('nests on one side only: that side eight, the other three four', () => {
  const c = artilleryCover(gun, [...row('west', 4)], [{ x: gun.x - 100, y: gun.y }]);
  assert.deepEqual(c.missing, { north: 4, east: 4, south: 4, west: 4 });
  assert.deepEqual(c.nestSides, ['west']);
});

test('the boundaries: a turret at 30 counts, a nest at 224 threatens, beyond neither', () => {
  const at = (x: number) => ({ x: gun.x + x, y: gun.y });
  assert.equal(artilleryCover(gun, [at(30), at(30.5)], []).counts.east, 1);
  assert.deepEqual(artilleryCover(gun, [], [at(224)]).nestSides, ['east']);
  assert.deepEqual(artilleryCover(gun, [], [at(225)]).nestSides, []);
});

test('failing reads warn and refuse nothing', async () => {
  const { r, ran } = await call('insert_into', shells, new Error('the map did not open'));
  assert.equal(ran, 1);
  assert.equal(r.ok, true);
  assert.match(String(r.artillery), /could not be read \(the map did not open\)/);
});

test('the real reader throws when the map does not show the gun, and closes it', async () => {
  let closed = 0;
  const h = { looks: { map: async () => ({ ok: false, reason: 'not charted' }) }, closeMap: async () => { closed++; } };
  await assert.rejects(readAround(h as never, gun), /not charted/);
  assert.equal(closed, 1);
});

test('a further gun in also is judged too', async () => {
  const f = fake('insert_into');
  const r = await guardArtillery(f.tool, async (_h, g) => (g.x === gun.x ? full : { turrets: [], nests: [] })).run({} as never, { ...shells, also: ['200,0'] });
  assert.equal(r.ok, false);
  assert.equal(f.ran.length, 0);
});

test('place, robot_build and chest_request only warn', async () => {
  const inputs: [string, Record<string, unknown>][] = [
    ['place', { item: 'artillery-turret', x: gun.x, y: gun.y }],
    ['robot_build', { entities: JSON.stringify([{ name: 'artillery-turret', x: gun.x, y: gun.y }]) }],
    ['chest_request', { item: 'artillery-shell', count: 5, x: gun.x, y: gun.y }],
  ];
  for (const [name, input] of inputs) {
    const { r, ran } = await call(name, input, real);
    assert.equal(ran, 1);
    assert.match(String(r.artillery), /north 0, east 12, south 4, west 0/);
  }
});

test('other calls read nothing', async () => {
  for (const [name, input] of [['insert_into', { name: 'gun-turret', item: 'firearm-magazine', x: 0, y: 0 }], ['chest_request', { item: 'artillery-shell', count: 0, x: 0, y: 0 }], ['place', { item: 'laser-turret', x: 0, y: 0 }]] as const) {
    const { r, ran } = await call(name, input, new Error('must not be read'));
    assert.equal(ran, 1);
    assert.equal(r.artillery, undefined);
  }
});
