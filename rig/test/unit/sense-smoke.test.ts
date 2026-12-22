// Every function of rig/src that calls query is in the smoke registry or excepted with a reason; the runner only reads.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { EXCEPTIONS, READS, smoke, type SenseRead } from '../../src/sense-smoke.ts';
import type { Reply, Step } from '../../src/bridge.ts';

const SRC = path.join(import.meta.dirname, '../../src');
const SKIP = new Set(['sense-smoke.ts', 'senses.ts:query']);
const KEYWORDS = new Set(['if', 'for', 'while', 'switch', 'catch']);

/** "file:name" of each top-level declaration or class method whose text calls query. */
function callers(): string[] {
  const out = new Set<string>();
  const files = fs.readdirSync(SRC, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts') && !SKIP.has(f));
  for (const file of files) {
    let name = '', cls = '';
    for (const l of fs.readFileSync(path.join(SRC, file), 'utf8').split('\n')) {
      const top = l.match(/^(?:export )?(?:default )?(?:abstract )?(?:async )?(function\*?|const|let|class) ([A-Za-z0-9_]+)/);
      const method = cls && l.match(/^  (?:(?:private|protected|public|static|async|get) )*([A-Za-z_]\w*)(?:<[^(]*>)?\(/);
      if (top) { name = top[2]; cls = top[1] === 'class' ? name : ''; }
      else if (method && !KEYWORDS.has(method[1])) name = `${cls}.${method[1]}`;
      if (/\bquery(<[^>]*>)?\(/.test(l) && !SKIP.has(`${file}:${name}`)) out.add(`${file}:${name}`);
    }
  }
  return [...out].sort();
}

test('every function that calls query is smoked or excepted', () => {
  const known = new Set([...READS.map((r) => `${r.file}:${r.name}`), ...Object.keys(EXCEPTIONS)]);
  const found = callers();
  assert.ok(found.length > 40, `the scan found only ${found.length}`);
  assert.deepEqual(found.filter((k) => !known.has(k)), [], 'add to READS or EXCEPTIONS in rig/src/sense-smoke.ts');
  assert.deepEqual(Object.keys(EXCEPTIONS).filter((k) => !found.includes(k)), [], 'stale exception');
});

test('each registry entry names a declaration of its file', () => {
  for (const r of READS) {
    const name = r.name.replace('Player.', '');
    assert.match(fs.readFileSync(path.join(SRC, r.file), 'utf8'), new RegExp(`(function|const) ${name}\\b|^  ${name}\\(`, 'm'), `${r.file}:${r.name}`);
  }
});

const ME = { position: { x: 0, y: 0 }, inventory: [] };
function fake(answer: (req: Step) => Reply) {
  const sent: string[] = [];
  return { sent, raw: async (req: Step) => { sent.push(req.op); return answer(req); } };
}
const okReply = (): Reply => ({ ok: true, result: JSON.stringify(ME) });
const entry = (run: SenseRead['run']): SenseRead[] => [{ name: 'x', file: 'x.ts', run }];

test('the runner sends no input op', async () => {
  const b = fake(okReply);
  const [o] = await smoke(b, 'p', [], entry((s) => s.b.seq([{ op: 'key' }])));
  assert.equal(o.ok, false);
  assert.match(o.error!, /refused op seq/);
  const [o2] = await smoke(b, 'p', [], entry(async (s) => { await s.b.raw({ op: 'mouse_button' }).catch(() => {}); }));
  assert.match(o2.error!, /refused op mouse_button/);
  assert.deepEqual([...new Set(b.sent)], ['lua']);
});

test('a Lua error is reported also when the read swallows it', async () => {
  let n = 0;
  const b = fake((req) => (String(req.code).includes('BOOM') ? { ok: false, error: 'LuaEntity has no key neighbours' } : (n++, okReply())));
  const [o] = await smoke(b, 'p', [], entry((s) => s.b.raw({ op: 'lua', code: 'BOOM' })));
  assert.equal(o.ok, false);
  assert.match(o.error!, /no key neighbours/);
});

test('beltsStood shows its failure text, not null', async () => {
  const b = fake((req) => (String(req.code).includes('stood = true') ? { ok: false, error: 'no key neighbours' } : okReply()));
  const [o] = await smoke(b, 'p', ['beltsStood']);
  assert.match(o.error!, /no key neighbours/);
});

test('an unknown name is refused', async () => {
  await assert.rejects(smoke(fake(okReply), 'p', ['nope']), /unknown sense nope/);
});
