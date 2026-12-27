// The chests the owner keeps (agent/src/turret-ammo.ts), which arming reads.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { KEPT_FILE, keptChests } from '../../src/turret-ammo.ts';

test('the list of kept chests: none without a file, the places of one, an error for a broken one', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kept-')), file = path.join(dir, KEPT_FILE);
  assert.deepEqual(keptChests(dir), []);
  fs.writeFileSync(file, '["34.5,101.5"]');
  assert.deepEqual(keptChests(dir), [{ x: 34.5, y: 101.5 }]);
  fs.writeFileSync(file, '["by the lab"]');
  assert.throws(() => keptChests(dir), /is not "x,y"/);
  fs.rmSync(dir, { recursive: true, force: true });
});
