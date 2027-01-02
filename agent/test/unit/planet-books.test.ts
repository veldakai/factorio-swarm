// Unit tests: books loaded by the planet the agent stands on (playbooks.ts, run.ts). The real playbooks and the automated-base-1 list.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { byPlanetOn, composeByPlanet, listPlaybooks, loadPlaybook, planetBooks, PLAYBOOKS_DIR as DIR } from '../../src/playbooks.ts';
import { loadCharter } from '../../src/goals.ts';
import { parseRunArgs } from '../../src/args.ts';
import { executeRun } from '../../src/run.ts';
import { ScriptedModel, say } from '../../src/model.ts';
import { fakeHands } from './helpers.ts';

const all = listPlaybooks();
const stage = loadCharter('automated-base-1').playbooks!.map((n) => loadPlaybook(n));
const names = (surface: string) => planetBooks(surface, stage, all, DIR).map((p) => p.name);

test('each planet carries its own books; other home books only on Nauvis; aboard the stage already holds space', () => {
  assert.deepEqual(names('nauvis'), []);
  const home = [...stage, loadPlaybook('automation')];
  assert.deepEqual(planetBooks('nauvis', home, all, DIR).map((p) => p.name), ['automation']);
  assert.deepEqual(planetBooks('gleba', home, all, DIR).map((p) => p.name), ['gleba-base', 'gleba-ground']);
  assert.deepEqual(names('gleba'), ['gleba-base', 'gleba-ground']);
  assert.deepEqual(names('vulcanus'), ['vulcanus-base']);
  assert.deepEqual(names('fulgora'), ['fulgora-base']);
  assert.deepEqual(names('aquilo'), ['aquilo-base']);
  assert.deepEqual(names('platform-2'), []);
  assert.deepEqual(planetBooks('platform-2', [], all, DIR).map((p) => p.name), ['road-to-the-edge', 'rocket-and-platform', 'ship-flight']);
});

test('the system prompt holds mall and robots but no planet or other home book, and the index names every book that is not in it', () => {
  const system = composeByPlanet('BASE', stage, all, DIR);
  for (const n of ['defence', 'mall', 'robots', 'road-to-the-edge', 'rocket-and-platform', 'ship-flight']) assert.ok(system.includes(`# Playbook: ${n} `), n);
  for (const n of ['automation', 'vulcanus-base', 'gleba-base', 'burner-city']) {
    assert.ok(!system.includes(`# Playbook: ${n} `), n);
    assert.match(system.split('\n').find((l) => l.startsWith('Other playbooks'))!, new RegExp(`[ :]${n} \\(${loadPlaybook(n).short}\\)[,;.]`), n);
  }
});

test('every book has a short line of at most 12 words, with nothing that would break the index', () => {
  for (const p of all) {
    assert.ok(p.short, p.name);
    assert.ok(p.short.split(/\s+/).length <= 12, p.name);
    assert.doesNotMatch(p.short, /[,;().]/, p.name);
  }
});

test('the switch: no file is on, by_planet false or a broken file is off', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'by-planet-'));
  try {
    assert.equal(byPlanetOn(dir), true);
    assert.equal(byPlanetOn(undefined), true);
    fs.mkdirSync(path.join(dir, 'playbooks'));
    for (const [text, on] of [['{"by_planet":true}', true], ['{"by_planet":false}', false], ['nope', false]] as const) {
      fs.writeFileSync(path.join(dir, 'playbooks', 'settings.json'), text);
      assert.equal(byPlanetOn(dir), on, text);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// A run on a surface: the system prompt and the first message of its one call.
async function run(surface: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'by-planet-run-'));
  try {
    const f = fakeHands(), self = f.hands.self.bind(f.hands);
    f.hands.self = async () => ({ ...await self(), body_surface: surface });
    const model = new ScriptedModel([say('ok')]);
    await executeRun({ ...parseRunArgs(['a1', '--goal', 'g']), playbooks: loadCharter('automated-base-1').playbooks }, {
      model, run: 'r1', tracesDir: path.join(dir, 'traces'), spendFile: path.join(dir, 's.json'), lockFile: path.join(dir, 'l.lock'),
      connect: async () => ({ hands: f.hands, close() {} }),
    });
    return { system: model.requests[0].system, first: model.requests[0].messages[0].content as string };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

test('in a run: the body\'s planet decides the first message; the system prompt is the same bytes', async () => {
  const home = await run('nauvis'), gleba = await run('gleba');
  assert.equal(gleba.system, home.system);
  for (const r of [home, gleba]) for (const n of ['mall', 'robots']) assert.ok(r.system.includes(`# Playbook: ${n} `), n);
  assert.doesNotMatch(home.first, /# Playbook: /);
  assert.doesNotMatch(home.first, /# Playbook: gleba-base /);
  assert.match(gleba.first, /# Playbook: gleba-base /);
  assert.doesNotMatch(gleba.first, /# Playbook: vulcanus-base /);
  assert.doesNotMatch(gleba.first, /open_playbook them first/);
});
