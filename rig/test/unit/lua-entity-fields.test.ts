// Unit: every field the Lua in rig/src and agent/src reads from an entity exists on LuaEntity in the game's API description.
// Why: a wrong name raises only in a real game, and fakes cannot see it. Entities are the variables named e, ent or entity.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const ROOT = join(import.meta.dirname, '../../..');
const DOC = 'runtime/factorio.app/Contents/doc-html/runtime-api.json';
/** Fields read after a check that the variable is something else than an entity, as "file field". */
const EXCEPTIONS = new Set<string>([
  'rig/src/player.ts recipe', // e is a technology effect there
]);

/** The runtime is in the main checkout; a worktree lies below it. */
function findDoc(dir: string): string | null {
  if (existsSync(join(dir, DOC))) return join(dir, DOC);
  return dirname(dir) === dir ? null : findDoc(dirname(dir));
}

/** The contents of the string and template literals of a TypeScript source, comments skipped. */
function literals(src: string): string[] {
  const token = /\/\/[^\n]*|\/\*[\s\S]*?\*\/|`((?:\\[\s\S]|[^`\\])*)`|'((?:\\.|[^'\\\n])*)'|"((?:\\.|[^"\\\n])*)"/g;
  return [...src.matchAll(token)].flatMap((m) => m[1] ?? m[2] ?? m[3] ?? []);
}
const isLua = (s: string) => /\bgame\.|\blocal \w+|\bthen\b[\s\S]*\bend\b/.test(s);
const reads = (lua: string) => [...lua.matchAll(/(?<![\w.])(?:e|ent|entity)\.([A-Za-z_]\w*)/g)].map((m) => m[1]!);

test('the Lua scanner finds entity reads and skips TypeScript and comments', () => {
  const src = "// e.no \`\nconst a = `local x = e.neighbours.position`; e.message; const b = 'for _, ent in pairs(l) do local n = ent.name end';";
  assert.deepEqual(literals(src).filter(isLua).flatMap(reads), ['neighbours', 'name']);
});

const doc = findDoc(ROOT);
test('Lua in rig/src and agent/src reads only fields that LuaEntity has', { skip: doc ? false : `no ${DOC} here or above: field names not checked` }, () => {
  const classes = new Map<string, { name: string; parent?: string; attributes: { name: string }[]; methods: { name: string }[] }>(
    JSON.parse(readFileSync(doc!, 'utf8')).classes.map((c: { name: string }) => [c.name, c]));
  const known = new Set<string>();
  for (let c = classes.get('LuaEntity'); c; c = classes.get(c.parent ?? '')) for (const f of [...c.attributes, ...c.methods]) known.add(f.name);
  assert.ok(known.has('belt_neighbours'), 'the API description was read');

  const wrong: string[] = [];
  let seen = 0;
  for (const dir of ['rig/src', 'agent/src']) {
    for (const f of readdirSync(join(ROOT, dir), { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts'))) {
      for (const lua of literals(readFileSync(join(ROOT, dir, f), 'utf8')).filter(isLua)) {
        for (const field of reads(lua)) {
          seen++;
          if (!known.has(field) && !EXCEPTIONS.has(`${dir}/${f} ${field}`)) wrong.push(`${dir}/${f} ${field}`);
        }
      }
    }
  }
  assert.ok(seen > 100, `only ${seen} reads found: the scanner lost the Lua`);
  assert.deepEqual([...new Set(wrong)], []);
});
