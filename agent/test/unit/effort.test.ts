import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ByEffort, effortLine, readEffort } from '../../src/effort.ts';
import type { Model, ModelRequest } from '../../src/model.ts';

const game = (t: { after(f: () => void): void }) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'effort-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'effort'));
  return { dir, put: (text: string) => fs.writeFileSync(path.join(dir, 'effort', 'settings.json'), text) };
};

test('effort setting: good values are read, anything else is as built in', (t) => {
  const g = game(t);
  assert.deepEqual(readEffort(g.dir), {});
  assert.deepEqual(readEffort(undefined), {});
  g.put('{"everyday":"high","strong":"max"}');
  assert.deepEqual(readEffort(g.dir), { everyday: 'high', strong: 'max' });
  g.put('{"everyday":"huge","strong":"xhigh"}');
  assert.deepEqual(readEffort(g.dir), { strong: 'xhigh' });
  assert.equal(effortLine(readEffort(g.dir)), 'everyday as built in, strong xhigh (effort/settings.json)');
  for (const bad of ['', 'null', '[]', '{"everyday":2}']) { g.put(bad); assert.deepEqual(readEffort(g.dir), {}, bad); }
  assert.equal(effortLine({}), 'as built in');
});

test('a changed setting takes effect at the next task, not within one', async (t) => {
  const g = game(t), used: string[] = [];
  const m = new ByEffort(() => {
    const effort = readEffort(g.dir).everyday ?? 'medium';
    return { id: 'x', call: async () => { used.push(effort); } } as unknown as Model;
  });
  const call = (messages: number) => m.call({ messages: Array(messages) } as ModelRequest, new AbortController().signal);
  await call(1);
  g.put('{"everyday":"high"}');
  await call(3);
  await call(1);
  g.put('{"everyday":"nonsense"}');
  await call(1);
  assert.deepEqual(used, ['medium', 'medium', 'high', 'medium']);
});
