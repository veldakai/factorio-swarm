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

test('anything else is refused with an example', async () => {
  for (const bad of ['12', '12,-3,x', '1,2,3,4']) assert.match(String((await run([bad])).r.reason), /write each turret as x,y/);
});
