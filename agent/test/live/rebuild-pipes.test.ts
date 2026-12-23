// Live: a pipe with two underground pairs (one end placed by the place tool, one turned by rotate, the rest by build_plan)
// is destroyed as by biters and rebuild_losses brings it back with every opening as it was, so the water runs through again.
// Env as rig/test/live/fixture.ts.
import '../../../rig/src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { connect, arena } from '../../../rig/test/live/fixture.ts';
import { buildPlan, type PlanEntry } from '../../../rig/src/routines/build-plan.ts';
import { Looks } from '../../../rig/src/looks.ts';
import { readLosses } from '../../../rig/src/losses.ts';
import { Board } from '../../src/board.ts';
import { lossTracker, QUIET_MS } from '../../src/losses.ts';
import { rebuildTool } from '../../src/rebuild.ts';
import { place, rememberingPlace, rotate } from '../../src/tools.ts';

const ctx = await connect();
const { p, truth } = ctx;
const looks = new Looks(p);
const hands = Object.assign(p, { looks });
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pipes-live-'));
after(async () => { await p.releaseAll().catch(() => {}); await p.closeGui().catch(() => {}); p.close(); ctx.rcon.close(); fs.rmSync(dir, { recursive: true, force: true }); });
const settle = (ms = 1000) => new Promise((r) => setTimeout(r, ms));

const PLAN: PlanEntry[] = [
  { name: 'pipe', x: 0.5, y: 2.5 }, { name: 'pipe-to-ground', x: 5.5, y: 2.5, direction: 'east' },
  { name: 'pipe', x: 6.5, y: 2.5 }, { name: 'pipe', x: 6.5, y: 3.5 }, { name: 'pipe-to-ground', x: 6.5, y: 4.5, direction: 'north' }, { name: 'pipe', x: 6.5, y: 9.5 },
];

test('destroyed and rebuilt pipes open the same ways and the water flows', async (t) => {
  const home = await arena(truth, { x: 0, y: 24 });
  const o = { x: Math.floor(home.x), y: Math.floor(home.y) };
  const area = `{{${o.x - 20}, ${o.y - 20}}, {${o.x + 20}, ${o.y + 20}}}`;
  await truth(`local s = P.surface
    P.force.chart(s, ${area})
    for _, e in ipairs(s.find_entities_filtered{area = ${area}}) do if e.type ~= 'character' then e.destroy() end end
    local tiles = {} for x = ${o.x - 20}, ${o.x + 20} do for y = ${o.y - 20}, ${o.y + 20} do tiles[#tiles + 1] = {name = 'grass-1', position = {x, y}} end end s.set_tiles(tiles)
    P.insert{name = 'pipe', count = 8} P.insert{name = 'pipe-to-ground', count = 8}
    return true`);
  await settle(1500);
  const state = (): Promise<string[]> => truth(`local r = {} for _, e in ipairs(P.surface.find_entities_filtered{area = ${area}, force = P.force}) do
    if e.type ~= 'character' then r[#r + 1] = e.name .. '@' .. e.position.x .. ',' .. e.position.y .. (e.type == 'pipe-to-ground' and ',' .. e.direction or '') end end
    return #r > 0 and r or {'nothing'}`).then((l: string[]) => l.sort());

  const built = await buildPlan(hands, { entities: PLAN, anchor: o });
  assert.ok(built.ok, JSON.stringify(built));
  const west = { x: o.x + 1.5, y: o.y + 2.5 }, south = { x: o.x + 6.5, y: o.y + 8.5 };
  const placer = rememberingPlace(place);
  for (const [at, direction] of [[west, 'north'], [south, 'south']] as const) {
    const r = await placer.run(hands, { item: 'pipe-to-ground', ...at, direction, reason: '' });
    assert.ok(r.ok, JSON.stringify(r));
  }
  const turned = await rotate.run(hands, { name: 'pipe-to-ground', ...west, direction: 'west', reason: '' });
  assert.ok(turned.ok, JSON.stringify(turned));
  await settle();
  const wanted = await state();
  assert.deepEqual(wanted.filter((w) => w.startsWith('pipe-to-ground')).map((w) => Number(w.split(',')[2])).sort((a, b) => a - b), [0, 4, 8, 12], wanted.join(' '));

  let ahead = 0;
  const board = new Board(dir, { now: () => Date.now() + ahead });
  const tracker = lossTracker({ board, agent: p.name, memory: looks.memory, read: (l) => readLosses(p.bridge, p.name, l), now: () => Date.now() + ahead });
  await tracker.scan();
  await truth(`for _, e in ipairs(P.surface.find_entities_filtered{area = ${area}, force = P.force}) do if e.type ~= 'character' then e.die('enemy') end end return true`);
  await settle(1500);
  assert.deepEqual(await state(), ['nothing']);
  await looks.around({ refresh: true }); // a look at the wrecks
  ahead += 15_000;
  await tracker.scan();
  const open = await board.losses(p.name, (b) => b.list.filter((l) => !l.done));
  assert.equal(open.length, wanted.length, JSON.stringify(open));

  ahead += QUIET_MS;
  const r = await rebuildTool(board, p.name).run(hands, { x: o.x + 4, y: o.y + 6, radius: 12 });
  t.diagnostic(JSON.stringify(r));
  assert.ok(r.ok, JSON.stringify(r));
  await settle();
  assert.deepEqual(await state(), wanted);
  await truth(`P.surface.find_entities_filtered{name = 'pipe', position = {${o.x + 0.5}, ${o.y + 2.5}}}[1].insert_fluid{name = 'water', amount = 50} return true`);
  await settle();
  assert.ok(await truth(`return P.surface.find_entities_filtered{name = 'pipe', position = {${o.x + 6.5}, ${o.y + 9.5}}}[1].get_fluid_count('water')`) > 0, 'water reached the far end');
});
