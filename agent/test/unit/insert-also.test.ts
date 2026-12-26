// insert_into with several turrets: how the others may be written.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { insertInto } from '../../src/tools.ts';

const run = async (also: string[]) => {
  let got: unknown;
  const h = { insertInto: async (_e: unknown, _item: string, _count: number, o?: { also: unknown }) => { got = o?.also; return { ok: true, moved: 10 }; }, looks: { changed() {} } };
  const r = await insertInto.run(h as never, { name: 'gun-turret', x: 0, y: 0, item: 'firearm-magazine', count: 10, also });
  return { r, got };
};

test('a further turret is x,y; a count behind it is let through', async () => {
  assert.deepEqual((await run(['-244,102', ' 12.5, -3 ', '-244,104,10'])).got, [{ x: -244, y: 102 }, { x: 12.5, y: -3 }, { x: -244, y: 104 }]);
});

test('exactly the count from 20 up for what is never about, and for a turret when exact is asked', async () => {
  const about = async (name: string, item: string, count: number, exact = false) => {
    let got: { about?: boolean } | undefined;
    const h = { insertInto: async (_e: unknown, _i: string, _n: number, o?: { about?: boolean }) => { got = o; return { ok: true, moved: count }; }, looks: { changed() {} } };
    await insertInto.run(h as never, { name, x: 0, y: 0, item, count, exact, also: [] });
    return got?.about;
  };
  assert.equal(await about('assembling-machine-3', 'speed-module', 25), false);
  assert.equal(await about('assembling-machine-3', 'speed-module', 20), false);
  assert.equal(await about('assembling-machine-3', 'speed-module', 19), undefined);
  assert.equal(await about('assembling-machine-3', 'iron-plate', 25), true);
  assert.equal(await about('rocket-silo', 'low-density-structure', 30), false);
  assert.equal(await about('gun-turret', 'firearm-magazine', 20), undefined);
  assert.equal(await about('gun-turret', 'firearm-magazine', 20, true), false);
});

test('artillery shells go to an artillery turret as a turret count: no level, no rounding', async () => {
  let got: { name: string; item: string; count: number; opts: unknown } | undefined;
  const h = { insertInto: async (e: { name: string }, item: string, count: number, opts?: unknown) => { got = { name: e.name, item, count, opts }; return { ok: true, moved: 3, requested: 3 }; }, looks: { changed() {} } };
  const r = await insertInto.run(h as never, { name: 'artillery-turret', x: 0, y: 0, item: 'artillery-shell', count: 3, exact: false, also: [] });
  assert.equal(r.ok, true);
  assert.deepEqual(got, { name: 'artillery-turret', item: 'artillery-shell', count: 3, opts: undefined });
});

test('a turret filled by half a stack: the answer says it was a round number', async () => {
  const h = { insertInto: async () => ({ ok: true, moved: 25, requested: 20 }), looks: { changed() {} } };
  const r = await insertInto.run(h as never, { name: 'gun-turret', x: 0, y: 0, item: 'firearm-magazine', count: 20, exact: false, also: [] });
  assert.match(String(r.note), /moved 25 of 20 asked: a round number near it/);
});

test('anything else is refused with an example', async () => {
  for (const bad of ['12', '12,-3,x', '1,2,3,4']) assert.match(String((await run([bad])).r.reason), /write each turret as x,y/);
});
