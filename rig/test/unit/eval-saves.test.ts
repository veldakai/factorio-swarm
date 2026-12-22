// Milestone save staleness: a save is refused when it was never built, the game or the builder changed, or the seed is missing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { staleReason, scriptHash, type Entry } from '../../src/eval/saves.ts';

const entry = (over: Partial<Entry> = {}): Entry => ({ name: 'burner-start', version: 1, parent: 'fresh', game: '2.1.25', map: 'default', mods: 'base', script: scriptHash('burner-start'), seeds: { '5': 'sha256:x' }, kit: {}, ...over });

test('stale reasons say what changed', () => {
  assert.match(staleReason('nope', 5, [], '2.1.25')!, /no builder/);
  assert.match(staleReason('burner-start', 5, [], '2.1.25')!, /never built/);
  assert.match(staleReason('burner-start', 5, [entry()], '2.2.0')!, /built on game 2.1.25, this is 2.2.0/);
  assert.match(staleReason('burner-start', 5, [entry({ script: 'sha256:old' })], '2.1.25')!, /builder of burner-start changed/);
  assert.match(staleReason('burner-start', 6, [entry()], '2.1.25')!, /not built for seed 6/);
  assert.match(staleReason('burner-start', 5, [entry()], '2.1.25')!, /zip .* missing|does not match/);
});

test('a save built on the old peaceful map is stale', () => {
  assert.match(staleReason('burner-start', 5, [entry({ map: undefined })], '2.1.25')!, /peaceful map/);
});

// A patch of the game makes the saves stale for evaluations (staleReason refuses them until they are rebuilt), but does not stop other work from landing.
test('the manifest in git is fresh for the builder on disk and of the same game series (zips may be absent on a clean checkout)', async () => {
  const { readManifest, gameVersion } = await import('../../src/eval/saves.ts');
  for (const e of readManifest()) {
    assert.equal(e.script, scriptHash(e.name), `${e.name}: builder changed, run swarm eval saves build ${e.name}`);
    assert.equal(e.game.split('.').slice(0, 2).join('.'), gameVersion().split('.').slice(0, 2).join('.'));
    if (e.game !== gameVersion()) assert.match(staleReason(e.name, Number(Object.keys(e.seeds)[0]))!, /was built on game/);
  }
});
