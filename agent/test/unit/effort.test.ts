import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ByEffort, effortLine, readEffort } from '../../src/effort.ts';
import type { Model, ModelRequest } from '../../src/model.ts';
import type { Budget } from '../../src/budget.ts';
import { TwoModels } from '../../src/two-models.ts';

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
  const call = (...messages: object[]) => m.call({ messages } as ModelRequest, new AbortController().signal);
  const first = {}, second = {};
  await call(first);
  g.put('{"everyday":"high"}');
  await call(first, {}, {});
  await m.call({ tools: [{ name: 'chat' }], messages: [{}] } as unknown as ModelRequest, new AbortController().signal);
  await call(first, {}, {}, {}, {}); // the follow-up did not start a task
  await call(second);
  g.put('{"everyday":"nonsense"}');
  await call({});
  assert.deepEqual(used, ['medium', 'medium', 'medium', 'medium', 'high', 'medium']);
});

test('the everyday model taking over from the stronger one uses the new task\'s effort', async () => {
  const used: string[] = [];
  let effort = 'medium', down = false;
  const every = new ByEffort(() => { const e = effort; return { id: 'every', call: async () => { used.push(e); } } as unknown as Model; });
  const strong = { id: 'strong', call: async () => { if (down) throw new Error('down'); return { usage: {} }; } } as unknown as Model;
  const two = new TwoModels({ every, strong, budget: { check: () => ({ ok: true }), spend: () => {} } as unknown as Budget });
  const call = (...messages: object[]) => two.call({ messages } as ModelRequest, new AbortController().signal);
  await call({}); // an everyday task: the everyday model now holds medium
  effort = 'high';
  (two as unknown as { strongOn: boolean }).strongOn = true;
  const goal = {};
  await call(goal); // the next task starts on the stronger one
  down = true;
  await call(goal, {}, {}); // which fails: the everyday one sees this task first at a later step
  assert.deepEqual(used, ['medium', 'high']);
});
