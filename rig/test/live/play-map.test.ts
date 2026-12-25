// Live test of the map report: a throwaway server named pm (no client): the scan answers within seconds, agrees with the server's
// own truth, a seed gives the same report twice, and discarding removes the process and the save. Needs no client.
import '../../src/live-guard.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { TURN_MS } from '../../src/lab-turns.ts';
import { createServer, loadServer, rconCommand, serverRunning, startServer } from '../../src/server.ts';
import { serverDir, writeJson } from '../../src/paths.ts';
import { discardServer, mapLine, mapVerdict, scanServer, MAP_RADIUS } from '../../src/play-map.ts';

const NAME = 'pm';
const SEED = 1411052488;

test('map report on a throwaway server', { timeout: TURN_MS + 240_000 }, async () => {
  if (fs.existsSync(path.join(serverDir(NAME), 'server.json'))) await discardServer(NAME, 'play-map.json');
  await createServer(NAME, { seed: SEED, autoPause: false });
  writeJson(path.join(serverDir(NAME), 'play-map.json'), { by: 'live test' });
  try {
    await startServer(NAME, false);
    let a = await scanServer(NAME);
    assert.ok(a.seconds < 20, `the scan took ${a.seconds} s`);
    const r = a.report;
    assert.equal(r.radius, MAP_RADIUS);
    for (const k of ['water', 'coal', 'iron', 'copper', 'stone'] as const) assert.ok(r[k], k + ' found on this seed');
    assert.equal(mapVerdict(r).hard, false);
    assert.match(mapLine(r), /^water \d+ tiles [NESW]+, coal \d+ [NESW]+, iron/);
    // ground truth by RCON: iron ore exists within the reported distance and none closer than it (one tile of rounding)
    const iron = r.iron!.dist;
    const count = async (rad: number) => Number((await rconCommand(NAME, `/sc local sp=game.forces.player.get_spawn_position(game.surfaces[1]) rcon.print(game.surfaces[1].count_entities_filtered{name='iron-ore',position=sp,radius=${rad}})`)).trim());
    assert.ok(await count(iron + 1.5) > 0, 'ore within the reported distance');
    assert.equal(await count(iron - 1.5), 0, 'no ore closer');
    const b = await scanServer(NAME);
    assert.deepEqual(b.report, r, 'the same server gives the same report');
  } finally {
    await discardServer(NAME, 'play-map.json');
  }
  assert.equal(fs.existsSync(serverDir(NAME)), false, 'the server directory is gone');
});
