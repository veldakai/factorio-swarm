// Unit: no Lua in rig/src and agent/src makes a call that is known to write to the client's copy of the game, or to desync it otherwise
// (docs/bridge.md, "The one rule for lua"). Such a call throws the agent out of the game, and no fake shows it.
// Not seen: a call whose name is put together at run time, and an assignment to a game object's attribute.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '../../..');
/** Look like reads and desync all the same: any mention outside a comment counts. Every one is explained in docs/bridge.md. */
const MEASURED = ['can_insert', 'get_item_production_statistics', 'get_pollution', 'get_supply_counts'];
/** The same kind of thing: made on first use, like the item statistics. */
const ALIKE = ['get_fluid_production_statistics', 'get_kill_count_statistics', 'get_entity_build_count_statistics'];
/** Plain writes, by names TypeScript has no use for. */
const WRITES = ['insert', 'insert_at', 'spill_item_stack', 'create_entity', 'create_surface', 'create_force', 'create_inventory', 'teleport', 'set_stack', 'import_stack', 'swap_stack', 'transfer_stack', 'raise_event', 'on_event', 'on_nth_tick',
  'force_crc', 'request_to_generate_chunks', 'force_generate_chunk_requests', 'chart_all', 'clear_chart', 'add_chart_tag', 'set_recipe', 'set_filter', 'set_request_slot', 'order_deconstruction', 'order_upgrade',
  'begin_crafting', 'cancel_crafting', 'clear_cursor', 'research_recursive', 'mine_entity', 'mine_tile', 'set_tiles', 'sort_and_merge', 'remove_item', 'enable_flashlight', 'disable_flashlight'];
/** Plain writes whose names TypeScript uses too: looked for in the Lua literals only. */
const WRITES_IN_LUA = ['destroy', 'die', 'clear', 'remove', 'print', 'mine', 'chart'];

/** "file call" of a sense where the call is proven safe: how often it may stand there, and why. */
const SAFE: Record<string, [number, string]> = {
  'rig/src/routines/gather.ts can_insert': [1, 'only what hands gather (ore, coal, stone, calcite, wood, what rocks give): no durability, ammunition or health; ore is measured in docs/bridge.md'],
  'rig/src/production.ts get_item_production_statistics': [1, 'only after a row was seen in the production window, so they exist (rig/test/live/fresh-map.test.ts)'],
  'rig/src/production.ts get_fluid_production_statistics': [1, 'only while an own pumpjack holds what it pumped, so they exist (rig/test/live/fresh-map.test.ts, and a full check on a copy of the real save)'],
  'rig/src/threats.ts get_pollution': [1, 'only for chunks get_chunks gave, so they exist (rig/test/live/fresh-map.test.ts)'],
};
/** The operator's Lua: sent to the server over RCON, never to a client. */
const OPERATOR = ['rig/src/eval/', 'rig/src/play-map.ts', 'rig/src/play-run.ts', 'rig/src/real-save.ts'];

const bare = (src: string) => src.replace(/(^|[\s({,;:=|&<])\/\*[\s\S]*?\*\//g, '$1').replace(/(^|\s)\/\/[^\n]*/g, '$1');
/** The contents of the string and template literals that hold Lua. */
const luaOf = (src: string) => [...src.matchAll(/`((?:\\[\s\S]|[^`\\])*)`|'((?:\\.|[^'\\\n])*)'|"((?:\\.|[^"\\\n])*)"/g)].map((m) => m[1] ?? m[2] ?? m[3] ?? '')
  .filter((s) => /\bgame\.|\blocal \w+|\bthen\b[\s\S]*\bend\b|\bP\./.test(s));
const calls = (names: string[]) => new RegExp(`(?<!\\btable)[.:](${names.join('|')})\\s*(?:[({]|\\[\\[|["'])`, 'g');
function found(source: string): string[] {
  const src = bare(source), all = (re: RegExp, text: string) => [...text.matchAll(re)].map((m) => m[1]!);
  return [...all(new RegExp(`\\b(${[...MEASURED, ...ALIKE].join('|')})\\b`, 'g'), src), ...all(calls(WRITES), src), ...luaOf(src).flatMap((l) => all(calls(WRITES_IN_LUA), l))];
}

test('the scanner finds such calls in Lua text, and only there', () => {
  assert.deepEqual(found("const a = `local inv = P.get_main_inventory() if inv.can_insert{name = A.item} then return 1 end`;"), ['can_insert']);
  assert.deepEqual(found("const a = `x ${b ? `return e.can_insert(A.item)` : ''} y`; const c = 'P.insert{name = \\'coal\\'}';"), ['can_insert', 'insert']);
  assert.deepEqual(found("const a = 'local e = P.selected e.destroy() ' + 'return P.surface.create_entity{}';"), ['create_entity', 'destroy']);
  assert.deepEqual(found("const a = `b.get_transport_line(1).insert_at(0.5, {name = 'coal'}) P.surface.spill_item_stack{position = P.position, stack = 'coal'}`;"), ['insert_at', 'spill_item_stack']);
  assert.deepEqual(found("// never can_insert\n/** nor get_pollution */\nseen.clear(); sock.destroy(); const a = `local l = {} table.insert(l, 1) table.remove(l)`; const u = 'https://x.y/z'; h.setRecipe(e);"), []);
  assert.deepEqual(found("const u = 'https://x.y/z', a = 'return e.can_insert(1)';"), ['can_insert'], 'an address hides nothing behind it');
});

test('docs/bridge.md and this list name the same calls', () => {
  const rule = readFileSync(join(ROOT, 'docs/bridge.md'), 'utf8').split('### The one rule for `lua`')[1]!.split('\n## ')[0]!;
  for (const name of MEASURED) assert.ok(rule.includes(name), `${name} is not explained in docs/bridge.md`);
  const never = [...rule.matchAll(/\b(?:can|get)_\w+/g)].map((m) => m[0]).filter((n) => n !== 'get_chunks' && n !== 'get_item_count'); // the safe ways it names
  assert.deepEqual([...new Set(never)].filter((n) => !MEASURED.includes(n)), [], 'named in docs/bridge.md, not looked for here');
});

test('no Lua of a sense or routine writes or desyncs', () => {
  const seen = new Map<string, number>(), operator = new Set<string>();
  for (const dir of ['rig/src', 'agent/src']) {
    for (const f of readdirSync(join(ROOT, dir), { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts'))) {
      const file = `${dir}/${f}`, hits = found(readFileSync(join(ROOT, file), 'utf8')), own = OPERATOR.find((o) => file.startsWith(o));
      if (own) { if (hits.length) operator.add(own); continue; }
      for (const h of hits) seen.set(`${file} ${h}`, (seen.get(`${file} ${h}`) ?? 0) + 1);
    }
  }
  const wrong = [...seen].filter(([k, n]) => n > (SAFE[k]?.[0] ?? 0)).map(([k, n]) => `${k} (${n}${SAFE[k] ? `, ${SAFE[k][0]} known to be safe` : ''})`);
  assert.deepEqual(wrong, [], 'read it another way (docs/bridge.md); a use proven safe on a live client goes into SAFE with its reason');
  assert.deepEqual(Object.keys(SAFE).filter((k) => !seen.has(k)), [], 'no longer there: take it off the list');
  assert.deepEqual(OPERATOR.filter((o) => !operator.has(o)), [], 'the scanner lost the Lua, or there is none left');
});
