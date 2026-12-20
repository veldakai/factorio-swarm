import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ACTION_ID, PLUGIN_ID, PROFILE_KEYS, buildPlugin, iconPng, profileFiles } from '../../src/stream/sdplugin.ts';
import { ROLES } from '../../../stream/streamdeck/com.factorio-swarm.stream.sdPlugin/src/keys.ts';
import { ROOT } from '../../src/paths.ts';

test('the profile puts every role on the Stream Deck XL grid once, inside 8 x 4', () => {
  assert.deepEqual([...Object.values(PROFILE_KEYS)].sort(), [...ROLES].sort());
  for (const k of Object.keys(PROFILE_KEYS)) { const [c, r] = k.split(',').map(Number); assert.ok(c >= 0 && c < 8 && r >= 0 && r < 4, k); }
  const p = profileFiles();
  const page = JSON.parse(p.files[Object.keys(p.files).find((f) => f.startsWith('Profiles/'))!]);
  assert.equal(page.Controllers[0].Type, 'Keypad');
  assert.ok(Object.values(page.Controllers[0].Actions as Record<string, any>).every((a) => a.UUID === ACTION_ID && a.Plugin.UUID === PLUGIN_ID));
  assert.equal(JSON.parse(p.files['manifest.json']).Device.Model, '20GAT9902');
});

test('the manifest follows the plugin conventions and the action is the one the profile uses', () => {
  const m = JSON.parse(fs.readFileSync(path.join(ROOT, 'stream/streamdeck', PLUGIN_ID + '.sdPlugin/manifest.json'), 'utf8'));
  assert.equal(m.UUID, PLUGIN_ID);
  assert.equal(m.SDKVersion, 2);
  assert.equal(m.Nodejs.Version, '20', 'the Stream Deck app ships Node 20');
  assert.equal(m.Actions[0].UUID, ACTION_ID);
  assert.deepEqual(m.Actions[0].Controllers, ['Keypad']);
  for (const f of [m.CodePath, m.Actions[0].PropertyInspectorPath, m.Icon + '.png', m.Actions[0].Icon + '.png', m.Actions[0].States[0].Image + '.png']) assert.ok(f);
});

test('build: a package with the plugin folder at its top, plain JS the plugin runtime can run, and the profile file', () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'sdbuild-'));
  try {
    buildPlugin(out);
    const list = execFileSync('unzip', ['-Z1', path.join(out, PLUGIN_ID + '.streamDeckPlugin')], { encoding: 'utf8' }).split('\n').filter(Boolean);
    for (const f of ['manifest.json', 'bin/plugin.js', 'bin/keys.js', 'bin/wslite.js', 'bin/package.json', 'ui/role.html', 'imgs/plugin.png', 'imgs/key@2x.png']) assert.ok(list.includes(`${PLUGIN_ID}.sdPlugin/${f}`), f);
    assert.ok(list.every((f) => f.startsWith(PLUGIN_ID + '.sdPlugin/') && !f.includes('/src/')));
    const js = fs.readFileSync(path.join(ROOT, 'stream/streamdeck', PLUGIN_ID + '.sdPlugin/bin/plugin.js'), 'utf8');
    assert.doesNotMatch(js, /\.ts'/);
    assert.doesNotMatch(js, /: (State|Role)\b|as Role/, 'types are stripped');
    execFileSync(process.execPath, ['--check', path.join(ROOT, 'stream/streamdeck', PLUGIN_ID + '.sdPlugin/bin/plugin.js')]);
    const prof = execFileSync('unzip', ['-Z1', path.join(out, 'Factorio-Swarm.streamDeckProfile')], { encoding: 'utf8' });
    assert.match(prof, /\.sdProfile\/manifest\.json/);
    assert.match(prof, /\.sdProfile\/Profiles\/[0-9A-F-]+\/manifest\.json/);
  } finally { fs.rmSync(out, { recursive: true, force: true }); }
});

test('icons are valid PNGs of the asked size', () => {
  const b = iconPng(20, [0, 0, 0, 0], [255, 255, 255, 255]);
  assert.equal(b.readUInt32BE(16), 20); assert.equal(b.readUInt32BE(20), 20);
});
