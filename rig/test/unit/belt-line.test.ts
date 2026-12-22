// Unit: the belt line query takes only what the map shows, walks the whole line, and lineText says who loads it further along.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { beltLine, lineText } from '../../src/belt-line.ts';

test('the first belt and every machine are taken only when shown; loaders further along and from the side are reported apart', async () => {
  const sent: string[] = [];
  const reply = JSON.stringify({ belts: 9, loaded_by: [{ name: 'burner-mining-drill on iron-ore', count: 2 }], also_loaded_downstream: [{ name: 'burner-mining-drill on coal', count: 1 }], feeds: {}, ends: {} });
  const line = (await beltLine({ raw: async (r: { code: string }) => { sent.push(r.code); return { ok: true, result: reply }; } } as any, 'a1', { x: 1, y: 1 }))!;
  const lua = sent[0]!;
  assert.match(lua, /local function shown\(e\)/);
  for (const re of [/not shown\(first\)/, /and shown\(n\)/, /shown\(i\) and on\(td/, /shown\(d\) and d\.unit_number/, /shown\(i\) and on\(ta/, /shown\(d\) and not d\.type/, /if shown\(d\) and on\(ta/, /follow\('inputs', down, 3000\)/]) assert.match(lua, re);
  assert.match(lineText(line), /loaded by 2 burner-mining-drill on iron-ore; further along, past this tile, 1 burner-mining-drill on coal also load it; it feeds nothing$/);
  assert.doesNotMatch(lineText({ ...line, also_loaded_downstream: [] }), /further along/);
});
