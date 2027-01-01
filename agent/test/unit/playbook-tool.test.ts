// Unit tests: open_playbook, alone, through the loop and through a run.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Budget } from '../../src/budget.ts';
import { runTask } from '../../src/loop.ts';
import { ScriptedModel, calls, say } from '../../src/model.ts';
import { openPlaybookTool, planetBookLine } from '../../src/playbook-tool.ts';
import { listPlaybooks } from '../../src/playbooks.ts';
import { parseRunArgs } from '../../src/args.ts';
import { executeRun } from '../../src/run.ts';
import { defaultTools } from '../../src/tools.ts';
import { createTracer } from '../../src/trace.ts';
import { fakeHands } from './helpers.ts';
import { playbookPath } from '../../src/playbooks.ts';

const LONG = `START ${'x'.repeat(12_900)} END`;
function books() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'open-book-'));
  for (const [n, body] of [['gleba-base', LONG], ['own', 'Mine first.']]) fs.writeFileSync(path.join(dir, `${n}.md`), `---\nname: ${n}\nversion: 3\ndescription: About ${n}.\n---\n${body}\n`);
  return dir;
}
const src = (dir: string, loaded: string[] = []) => ({ books: () => listPlaybooks(dir), loaded: () => loaded });
const open = (t: ReturnType<typeof openPlaybookTool>, name: string): Promise<any> => t.run(fakeHands().hands, { name });

test('open_playbook: the text once, loaded ones not again, unknown names and paths refused', async () => {
  const dir = books();
  try {
    const t = openPlaybookTool(src(dir, ['own']));
    assert.deepEqual(await open(t, 'gleba-base'), { ok: true, name: 'gleba-base', version: 3, text: LONG });
    assert.match((await open(t, 'gleba-base')).note, /already opened/);
    assert.equal((await open(t, 'own')).note, 'already in your instructions');
    for (const bad of ['nope', '../own', path.join(dir, 'gleba-base')]) {
      const r = await open(t, bad);
      assert.equal(r.ok, false);
      assert.deepEqual(r.names, ['gleba-base', 'own']);
    }
    assert.equal((await open(openPlaybookTool(src(dir)), 'gleba-base')).text, LONG, 'a new task opens it again');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the planet line: only off nauvis, for a base playbook that is not loaded', () => {
  const dir = books();
  try {
    assert.equal(planetBookLine('gleba', src(dir)), 'Playbook gleba-base is there: open_playbook first');
    assert.equal(planetBookLine('gleba', src(dir, ['gleba-base'])), undefined);
    assert.equal(planetBookLine('fulgora', src(dir)), undefined);
    assert.equal(planetBookLine('nauvis', src(dir)), undefined);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the planet line names base and ground together, or the one not loaded', () => {
  const real = { books: () => listPlaybooks(), loaded: () => [] as string[] };
  assert.equal(planetBookLine('gleba', real), 'Playbooks gleba-base and gleba-ground are there: open_playbook them first');
  assert.equal(planetBookLine('gleba', { ...real, loaded: () => ['gleba-base'] }), 'Playbook gleba-ground is there: open_playbook first');
  assert.ok(fs.readFileSync(playbookPath('gleba-ground'), 'utf8').length < 2500);
  assert.equal(planetBookLine('aquilo', real), 'Playbook aquilo-base is there: open_playbook first');
});

test('it is the last default tool, and the loop does not cut a long playbook', async () => {
  assert.equal(defaultTools().specs().at(-1)!.name, 'open_playbook');
  const dir = books();
  try {
    const model = new ScriptedModel([calls([['open_playbook', { name: 'gleba-base' }]]), say('read')]);
    await runTask({ agent: 'a1', goal: 'g', system: 'S', model, tools: defaultTools().replace(openPlaybookTool(src(dir))), hands: fakeHands().hands, budget: new Budget({ capUsdPerHour: 100 }), tracer: createTracer({ sink: () => {} }), maxSteps: 3, timeoutMs: 5000 });
    const result = (model.requests[1].messages[2].content as any[])[0];
    assert.equal(JSON.parse(result.content).text, LONG);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('in a run: it opens from the run\'s playbook directory, not one already loaded', async () => {
  const dir = books();
  try {
    const model = new ScriptedModel([calls([['open_playbook', { name: 'own' }], ['open_playbook', { name: 'gleba-base' }]]), say('done')]);
    await executeRun({ ...parseRunArgs(['a1', '--goal', 'g']), playbooks: ['own'] }, {
      model, run: 'r1', tracesDir: path.join(dir, 'traces'), spendFile: path.join(dir, 's.json'), lockFile: path.join(dir, 'l.lock'), playbooksDir: dir,
      connect: async () => ({ hands: fakeHands().hands, close() {} }),
    });
    const [own, gleba] = (model.requests[1].messages[2].content as any[]).map((r) => JSON.parse(r.content));
    assert.equal(own.note, 'already in your instructions');
    assert.equal(gleba.text, LONG);
    assert.match(model.requests[0].system, /open_playbook opens one/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
