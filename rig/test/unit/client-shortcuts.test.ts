// Blueprint shortcuts are unlocked in player-data.json without losing anything else in it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BLUEPRINT_SHORTCUTS, preparePlayerData, unlockShortcuts } from '../../src/client.ts';

const enabled = (d: Record<string, unknown>) => (d['shortcut-bar'] as { name: string; enabled: boolean }[]).filter((e) => e.enabled).map((e) => e.name).sort();

test('merge: blueprint shortcuts are enabled, other entries and keys are kept', () => {
  const before = {
    'service-username': 'kit', tips: { a: 1 },
    'shortcut-bar': [
      { name: 'toggle-alt-mode', docked: true, enabled: true },
      { name: 'copy', docked: true, enabled: false },
      { name: 'give-red-wire', docked: false, enabled: false },
    ],
  };
  const after = unlockShortcuts(before);
  assert.deepEqual(after.tips, { a: 1 });
  assert.equal(after['service-username'], 'kit');
  assert.deepEqual((after['shortcut-bar'] as unknown[]).slice(0, 3), [
    { name: 'toggle-alt-mode', docked: true, enabled: true },
    { name: 'copy', docked: true, enabled: true },
    { name: 'give-red-wire', docked: false, enabled: false },
  ]);
  assert.deepEqual(enabled(after), ['toggle-alt-mode', ...BLUEPRINT_SHORTCUTS].sort()); // nothing else is unlocked
  assert.equal(before['shortcut-bar'][1].enabled, false); // the input is not changed
});

test('merge: a missing list gets exactly the blueprint shortcuts', () => {
  assert.deepEqual(enabled(unlockShortcuts({ x: 1 })), [...BLUEPRINT_SHORTCUTS].sort());
});

test('client folder: a missing file is created, an existing one merged, an unreadable one left alone', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pd-'));
  const file = path.join(dir, 'player-data.json');
  const read = () => JSON.parse(fs.readFileSync(file, 'utf8'));
  try {
    preparePlayerData(dir, 'a1');
    assert.equal(read()['service-username'], 'a1');
    assert.deepEqual(enabled(read()), [...BLUEPRINT_SHORTCUTS].sort());
    fs.writeFileSync(file, JSON.stringify({ 'service-username': 'other', keep: true }));
    preparePlayerData(dir, 'a1');
    assert.equal(read()['service-username'], 'other');
    assert.equal(read().keep, true);
    fs.writeFileSync(file, '{ broken');
    preparePlayerData(dir, 'a1');
    assert.equal(fs.readFileSync(file, 'utf8'), '{ broken');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
