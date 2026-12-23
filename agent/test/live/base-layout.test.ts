// Live: base_layout on Vulcanus: finds a geyser from the charted map, builds the first group there, and the same call again has nothing to do.
// First what it refuses: on Nauvis, and where a claim of another agent covers half the group. Through the guarded hands, as an agent plays.
// Needs an own server and client; the fixture makes the planet, charts it and sets the character down on it.
import '../../../rig/src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { connect } from '../../../rig/test/live/fixture.ts';
import { Looks } from '../../../rig/src/looks.ts';
import { DIR_NUM } from '../../../rig/src/build.ts';
import { Memory } from '../../../rig/src/memory.ts';
import { readBase, type Base } from '../../../rig/src/routines/base-plan.ts';
import { Board } from '../../src/board.ts';
import { guardTools } from '../../src/board-tools.ts';
import { guardHands } from '../../src/hands-guard.ts';
import { Ownership } from '../../src/ownership.ts';
import { defaultTools } from '../../src/tools.ts';
import { callTool } from '../../src/loop.ts';

const ctx = await connect();
const { p, truth } = ctx;
await truth('return 1').catch(() => {}); // the first command on a fresh server only gets the achievements warning
const looks = new Looks(p, new Memory());
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'base-layout-'));
const board = new Board(dir);
const hands = guardHands(Object.assign(p, { looks }), { board, agent: p.name, own: new Ownership(dir, p.name), mode: 'norm' });
const tool = guardTools(defaultTools({ interrupted: async () => false }), board, p.name).get('base_layout')!;
const call = async (x: number, y: number, more: object) => (await callTool(tool, hands, { layout: '', stage: 'A', group: 'power', x, y, find: false, dry_run: false, reason: '', ...more }, { limitMs: 235_000 })).result as any;
const built = () => truth("return P.surface.count_entities_filtered{name = {'pumpjack', 'chemical-plant', 'steam-turbine', 'pipe', 'steel-chest', 'solar-panel'}, force = P.force}");
after(async () => { await p.releaseAll().catch(() => {}); p.close(); ctx.rcon.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('on Nauvis: a search, a check and a build are refused, nothing is placed or remembered', async () => {
  const o = await truth(`P.teleport(game.surfaces.nauvis.find_non_colliding_position('character', {0, 24}, 40, 1), 'nauvis')
    P.get_main_inventory().clear() P.insert{name = 'steam-turbine', count = 3} P.insert{name = 'pumpjack', count = 1} return P.position`);
  await new Promise((r) => setTimeout(r, 3000));
  const before = await built();
  for (const more of [{ find: true }, { dry_run: true }, {}]) {
    const r = await call(o.x + 6, o.y, more);
    assert.equal(r.ok, false);
    assert.match(r.reason, /vulcanus-first is a base for vulcanus and you are on nauvis/);
  }
  assert.equal((await call(0, 0, { group: '' })).ok, true);
  assert.deepEqual([await built(), looks.memory.keys('base')], [before, []]);
});

test('find, build and the same call again: the power group on a geyser of Vulcanus', async () => {
  const rows = (readBase('vulcanus-first') as Base).stages[0]!.groups.find((g) => g.name === 'power')!.rows;
  const parts = Object.entries(rows.reduce<Record<string, number>>((o, r) => ({ ...o, [r.name]: (o[r.name] ?? 0) + 1 }), {}));
  const geysers: { x: number; y: number }[] = await truth(`local s = game.planets.vulcanus.surface or game.planets.vulcanus.create_surface()
    s.request_to_generate_chunks({0, 0}, 8) s.force_generate_chunk_requests()
    for _, t in ipairs({'calcite-processing', 'sulfur-processing', 'oil-processing', 'fluid-handling'}) do P.force.technologies[t].researched = true end
    local g = s.find_entities_filtered{name = 'sulfuric-acid-geyser'} table.sort(g, function(a, b) return a.position.x ^ 2 + a.position.y ^ 2 < b.position.x ^ 2 + b.position.y ^ 2 end)
    for _, e in ipairs(s.find_entities_filtered{force = P.force, position = g[1].position, radius = 150}) do if e.type ~= 'character' then e.destroy() end end
    P.teleport(s.find_non_colliding_position('character', g[1].position, 30, 1), s)
    P.force.chart(s, {{g[1].position.x - 180, g[1].position.y - 180}, {g[1].position.x + 180, g[1].position.y + 180}})
    P.get_main_inventory().clear()
    ${parts.map(([n, c]) => `P.insert{name = '${n}', count = ${c}}`).join(' ')}
    local o = {} for _, e in ipairs(g) do if math.abs(e.position.x - g[1].position.x) < 100 and math.abs(e.position.y - g[1].position.y) < 100 then o[#o + 1] = {x = e.position.x, y = e.position.y} end end
    return o`);
  await new Promise((r) => setTimeout(r, 5000));
  // A place where the engines fit too: the last part of this test builds one there. On some maps the nearest geyser has a cliff in their way.
  let near = geysers[0]!, at: any, found: any;
  for (near of geysers) {
    found = await call(near.x, near.y, { find: true });
    assert.equal(found.ok, true, JSON.stringify(found));
    at = found.places.find((q: any) => !/ not [^;]*power-engines/.test(q.why));
    if (at) break;
  }
  assert.ok(at, JSON.stringify(found));
  // The upper pipes lie in a teammate's claim, the pumpjack does not.
  const claim = await board.claimArea('ruda', { x1: at.x - 6, y1: at.y - 14, x2: at.x + 12, y2: at.y - 6.5 }, 'copper line');
  assert.ok(claim.ok);
  const others = await call(near.x, near.y, { find: true }); // the search goes round the claim
  assert.ok(!others.places?.some((q: any) => q.x === at.x && q.y === at.y), JSON.stringify(others));
  for (const dry_run of [true, false]) {
    const held = await call(at.x, at.y, { dry_run });
    assert.deepEqual([held.ok, held.owner, held.placed], [false, 'ruda', undefined], JSON.stringify(held));
    assert.match(held.next, /^ask ruda on the board/);
  }
  assert.deepEqual([await built(), looks.memory.keys('base')], [0, []]);
  await board.release('ruda', claim.claim.id);
  let r = await call(at.x, at.y, {});
  assert.notEqual(r.stands, '0 of 19', JSON.stringify(r));
  for (let n = 0; n < 2 && !r.finished; n++) r = await call(0, 0, {}); // a part that was not reached is what the next call is for
  assert.equal(r.finished, true, JSON.stringify(r));
  const wrong = await truth(`local bad = {} for _, r in ipairs({${rows.map((x) => `{'${x.name}', ${at.x + x.x}, ${at.y + x.y}, ${x.direction ? DIR_NUM[x.direction] : -1}, '${x.recipe ?? ''}'}`).join(', ')}}) do
    local e = P.surface.find_entity(r[1], {r[2], r[3]})
    if not e or (r[1] == 'chemical-plant' and (e.direction ~= r[4] or not e.get_recipe() or e.get_recipe().name ~= r[5])) then bad[#bad + 1] = r[1] .. ' ' .. r[2] .. ',' .. r[3] end end
    return table.concat(bad, '; ')`);
  assert.equal(wrong, '');
  const again = await call(0, 0, {});
  assert.deepEqual([again.finished, again.placed], [true, undefined], JSON.stringify(again));
  // Engines stand, in part: turbines, which are for the same place, are refused also when they are researched.
  await truth("P.force.technologies['nuclear-power'].researched = false P.insert{name = 'steam-engine', count = 1} return 1");
  await new Promise((r) => setTimeout(r, 1500));
  const early = await call(0, 0, { group: 'power-turbines' });
  assert.match(early.reason, /only one is built: power-engines, because steam-turbine is not researched/);
  const engine = await call(0, 0, { group: 'power-engines' });
  assert.equal(engine.stands, '1 of 13', JSON.stringify(engine));
  await truth("P.force.technologies['nuclear-power'].researched = true return 1");
  await new Promise((r) => setTimeout(r, 1500));
  const late = await call(0, 0, { group: 'power-turbines' });
  assert.deepEqual([late.ok, late.placed], [false, undefined], JSON.stringify(late));
  assert.match(late.reason, /^power-engines stands there \(1 of 1[0-9] parts\)/);
});
