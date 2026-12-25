// Live, a lab: a ship of rig/data/platforms on a server of its own (no client), from empty tanks and the hub stock of the file,
// round trips Nauvis to Vulcanus with nobody on board. About 20 minutes, so it runs only when asked for, by layout
// (1 is vulcanus-ship):
//   FSWARM_LIVE=1 FSWARM_SHIP=cargo-ship node --test rig/test/live/ship-vulcanus.test.ts
// With FSWARM_BUILD_OVER=vulcanus it is only built, over that planet, and what the asteroids take is counted.
import '../../src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createServer, loadServer, serverRunning, startServer, stopServer } from '../../src/server.ts';
import { serverDir } from '../../src/paths.ts';
import { readLayout, type Layout } from '../../src/routines/platform-layout.ts';
import * as S from './ship-fixture.ts';

/** cargo: goods that lie in the hub on every trip. */
const SHIPS: Record<string, { server: string; depart: number; cargo: Record<string, number>; trips: number }> = {
  'vulcanus-ship': { server: 'sf-ship', depart: S.DEPART, cargo: {}, trips: 5 },
  'cargo-ship': { server: 'sf-cargo', depart: 800, cargo: { coal: 1000 }, trips: 3 },
};
/** FSWARM_BUILD_OVER: only build it over that planet, a rocket every so many game minutes, and count what is lost. */
const OVER = process.env.FSWARM_BUILD_OVER ?? '', MINUTES = 8;
const asked = process.env.FSWARM_SHIP === '1' ? 'vulcanus-ship' : process.env.FSWARM_SHIP ?? '', { server: NAME, depart, cargo, trips: TRIPS } = SHIPS[asked] ?? SHIPS['vulcanus-ship'];
const SPEED = 200, HOURS = 1.5; // the game runs as fast as the machine lets it
const skip = OVER ? 'FSWARM_BUILD_OVER asks for the other test' : SHIPS[asked] ? false : 'a long lab run: set FSWARM_SHIP to ' + Object.keys(SHIPS).join(' or ');
let running = '';
const stop = async () => { const name = running; if (name) { running = ''; await stopServer(name); } };
after(stop);
for (const s of ['SIGINT', 'SIGTERM'] as const) process.once(s, () => { void stop().finally(() => process.exit(1)); });

test('the ship flies its round trips by its schedule, supplies itself and loses nothing', { skip, timeout: HOURS * 3_600_000 }, async () => {
  if (!fs.existsSync(path.join(serverDir(NAME), 'server.json'))) await createServer(NAME, { seed: 4242, autoPause: false });
  assert.ok(!serverRunning(loadServer(NAME)), NAME + ' runs already: someone else uses it');
  running = NAME;
  await startServer(NAME, false);
  const lab = await S.lab(NAME);
  try {
    const ship = S.readShip(new URL('../../data/platforms/' + asked + '.json', import.meta.url));
    await lab.lua(S.research(S.TECHS));
    await lab.lua(S.FRESH);
    for (const g of ship.groups) {
      const built = await S.build(lab, g.rows);
      console.log(g.name + ': ' + built.seconds + ' s, not as written: ' + built.bad.length);
      assert.deepEqual(built.bad, [], g.name);
    }
    assert.equal((await lab.lua<{ tiles: number }>("return {tiles = q.surface.count_tiles_filtered{name = 'space-platform-foundation'}}")).tiles, ship.tiles);
    await lab.lua(S.WATCH);
    await lab.lua(S.fill({ ...ship.hub, ...ship.spares, ...cargo }));
    await lab.lua(S.fly(SPEED, 10, depart));
    let marks: S.Mark[] = [];
    const trips = () => marks.filter((m, i) => i > 0 && m.at === 'nauvis' && !marks[i - 1].at).length;
    while (trips() < TRIPS) {
      await new Promise((r) => setTimeout(r, 5000));
      const s = await lab.lua<{ lost: Record<string, number>; belts: Record<string, Record<string, number>> }>(S.STATUS);
      assert.deepEqual(Object.keys(s.belts.ammo ?? {}).filter((n) => n !== 'firearm-magazine'), [], 'something else on the magazine belt');
      assert.ok(Object.values(s.belts.chunks ?? {}).reduce((a, b) => a + b, 0) < 60, 'the chunk belt fills up: ' + JSON.stringify(s.belts.chunks));
      assert.deepEqual(s.lost, {}, 'lost on the way');
      marks = await lab.lua<S.Mark[]>('return storage.ship.marks');
      if (!Array.isArray(marks)) marks = [];
    }
    const legs = S.legs(marks);
    console.table(legs);
    assert.ok(legs.every((l) => l.lost === 0));
    assert.ok(legs.filter((l) => l.what.startsWith('to ')).every((l) => l.hubLeft > 0 && l.lowestTurret > 0), 'no reserve left');
    assert.ok(marks.every((m) => m.tiles === marks[0].tiles));
  } finally { lab.close(); await stop(); }
});

test('built over a planet with asteroids, a rocket every ' + MINUTES + ' minutes', { skip: OVER && SHIPS[asked] ? false : 'set FSWARM_SHIP and FSWARM_BUILD_OVER', timeout: 1_200_000 }, async () => {
  const name = NAME + '-' + OVER;
  if (!fs.existsSync(path.join(serverDir(name), 'server.json'))) await createServer(name, { seed: 4242, autoPause: false });
  assert.ok(!serverRunning(loadServer(name)), name + ' runs already: someone else uses it');
  running = name;
  await startServer(name, false);
  const lab = await S.lab(name);
  try {
    await lab.lua(S.research(S.TECHS));
    await lab.lua(S.FRESH.replace("planet = 'nauvis'", "planet = '" + OVER + "'"));
    const steps = await S.underway(lab, readLayout(asked) as Layout, OVER, MINUTES, 60);
    console.table(steps.map(({ load, lost, turrets, ...s }) => ({ ...s, lost: Object.values(lost).reduce((a, b) => a + b, 0), turrets: turrets.length })));
  } finally { lab.close(); await stop(); }
});
