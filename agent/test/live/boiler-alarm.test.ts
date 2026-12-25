// Live: three boilers on a belt with solid fuel, burner inserters, one of them at the end of an underground belt. They are destroyed and
// rebuilt: upkeep says nothing. Then the belt is cut and the fuel burnt: one line, which names the cut.
// Env as for every live test (rig/test/live/fixture.ts).
import '../../../rig/src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { connect, arena } from '../../../rig/test/live/fixture.ts';
import { Looks } from '../../../rig/src/looks.ts';
import { refuelRound, burnOf, type RefuelHands } from '../../../rig/src/routines/refuel.ts';
import { loadGameData } from '../../../rig/src/gamedata.ts';
import { isFuel } from '../../../rig/src/fed.ts';
import { tick as readTick } from '../../../rig/src/senses.ts';
import { Board } from '../../src/board.ts';
import { boardBoilerTeam, makeUpkeep, type UpkeepHands } from '../../src/upkeep.ts';

const ctx = await connect(), { p, truth } = ctx;
const dir = mkdtempSync(path.join(tmpdir(), 'boiler-alarm-'));
const home = await arena(truth);
const bx = Math.floor(home.x) + 0.5, by = Math.floor(home.y) + 12;
const AREA = `{{${bx - 6}, ${by - 8}}, {${bx + 22}, ${by + 12}}}`;
const XS = [bx, bx + 3, bx + 6], CUT = { x: bx + 10, y: by - 2.5 };
const clear = () => truth(`for _, e in ipairs(P.surface.find_entities(${AREA})) do if e.valid and e.type ~= 'character' then e.destroy() end end return true`);
after(async () => { await p.releaseAll().catch(() => {}); await p.closeGui().catch(() => {}); await clear().catch(() => {}); rmSync(dir, { recursive: true, force: true }); p.close(); ctx.rcon.close(); });
const MK = `local s, f, D = P.surface, P.force, defines.direction
  local function mk(name, x, y, dir, more) local a = {name = name, position = {x, y}, direction = dir, force = f} for k, v in pairs(more or {}) do a[k] = v end local e = s.create_entity(a) if not e then error('cannot create ' .. name .. ' at ' .. x .. ',' .. y) end return e end
  local function row() for _, x in ipairs({${XS.join(', ')}}) do mk('boiler', x, ${by}, D.south) mk('burner-inserter', x, ${by - 1.5}, D.north) end end `;
const fuels = (): Promise<number[]> => truth(`local out = {} for _, x in ipairs({${XS.join(', ')}}) do local b = P.surface.find_entities_filtered{name = 'boiler', position = {x, ${by}}, radius = 0.6}[1] out[#out + 1] = b and b.get_fuel_inventory().get_item_count('solid-fuel') or -1 end return out`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test('destroyed and rebuilt on a solid-fuel belt: no alarm; the belt cut: one line with the place', { timeout: 520_000 }, async () => {
  await clear();
  await truth(`${MK}
    local tiles = {} for x = ${Math.floor(bx) - 6}, ${Math.floor(bx) + 22} do for y = ${by - 8}, ${by + 12} do tiles[#tiles + 1] = {name = 'grass-1', position = {x, y}} end end s.set_tiles(tiles)
    row()
    mk('infinity-pipe', ${bx - 2}, ${by - 0.5}, D.north).set_infinity_pipe_filter{name = 'water', percentage = 1, mode = 'at-least'}
    for _, x in ipairs({${XS.join(', ')}}) do mk('steam-engine', x, ${by + 3.5}, D.north) end
    mk('substation', ${bx + 0.5}, ${by + 8}, D.north)
    local load = mk('electric-energy-interface', ${bx + 4.5}, ${by + 8}, D.north) load.power_production = 0 load.electric_buffer_size = 1000000 load.power_usage = 2000000 / 60 -- the boilers work: one with its steam full counts as fuelled
    for x = 0, 5 do mk('transport-belt', ${bx} + x, ${by - 2.5}, D.west) end
    mk('underground-belt', ${bx + 6}, ${by - 2.5}, D.west, {type = 'output'}) mk('underground-belt', ${CUT.x}, ${CUT.y}, D.west, {type = 'input'})
    for x = 11, 14 do mk('transport-belt', ${bx} + x, ${by - 2.5}, D.west) end
    mk('burner-inserter', ${bx + 15}, ${by - 2.5}, D.east).insert{name = 'solid-fuel', count = 5}
    mk('steel-chest', ${bx + 16}, ${by - 2.5}, D.north).insert{name = 'solid-fuel', count = 1000}
    P.teleport({${bx + 4}, ${by - 6}}) return true`);
  const looks = new Looks(p), hands = Object.assign(p, { looks }), burn = burnOf(loadGameData());
  const puts: string[] = [];
  const body: UpkeepHands = {
    guiOpen: async () => (await p.self()).opened !== 'none', position: async () => (await p.self()).position, carried: async () => 0, cursor: async () => (await p.self()).cursor?.name ?? null,
    walkTo: (pos, reach, ms) => p.walkTo(pos, reach, ms), takeFrom: async () => { puts.push('take'); return { ok: false, reason: 'none' }; },
    round: (r) => { if (!r.lookOnly) puts.push('fuel'); return refuelRound(hands as unknown as RefuelHands, { reserve: 0, burn, ...r }); },
    look: async (e) => { await looks.at({ name: e.name, position: e.position }, { refresh: true }); }, screen: () => looks.around({ refresh: true }),
    beltCoal: async (b) => { const r = await looks.at({ name: b.name, position: b.position }, { refresh: true }); return r.ok ? !!r.value.contents?.some((i) => isFuel(i.name)) : undefined; },
    changed: (k) => looks.changed(k),
  };
  const board = new Board(dir), tick = () => readTick(p.bridge);
  const up = makeUpkeep({ memory: looks.memory, tick, hands: body, burn, boilerTeam: boardBoilerTeam(board, 'one', tick) });
  const all: string[] = [];
  const play = async (seconds: number) => {
    const lines: string[] = [], end = Date.now() + seconds * 1000;
    while (Date.now() < end) { const r = await up.vital!({ boundary: true }); if (r) { all.push(r.line); if (!r.quiet) lines.push(r.line); } await sleep(1000); }
    return lines;
  };
  const hover = async () => { for (const x of XS) { const r = await looks.at({ name: 'boiler', position: { x, y: by } }, { refresh: true }); assert.ok(r.ok, JSON.stringify(r)); } };
  try {
    for (const end = Date.now() + 120_000; Date.now() < end && !(await fuels()).every((n) => n >= 3);) await sleep(2000); // the first fuel comes down the belt
    const seen = await looks.around({ refresh: true });
    assert.ok(seen.ok);
    await hover();
    assert.ok((await looks.at({ name: 'steel-chest', position: { x: bx + 16, y: by - 2.5 } }, { refresh: true })).ok);
    console.log('fuel at the start', await fuels());
    assert.deepEqual(await play(15), []);

    await truth(`for _, e in ipairs(P.surface.find_entities_filtered{area = {{${bx - 1.6}, ${by - 1.9}}, {${bx + 7.6}, ${by + 0.9}}}, name = {'boiler', 'burner-inserter'}}) do e.die('enemy') end return true`);
    await sleep(3000);
    await looks.around({ refresh: true });
    await truth(`for _, e in ipairs(P.surface.find_entities_filtered{area = ${AREA}, type = {'entity-ghost', 'corpse'}}) do e.destroy() end ${MK} row() return true`);
    await sleep(500);
    await hover(); // the first look: just rebuilt
    console.log('fuel after the rebuild', await fuels());
    assert.deepEqual(await play(110), []);
    console.log('fuel 110 s later', await fuels());
    assert.ok((await fuels()).every((n) => n >= 3));
    assert.deepEqual((await board.list('lead')).messages.map((m) => m.text), []);

    const burnt = () => truth(`local s = P.surface
      for _, e in ipairs(s.find_entities_filtered{area = ${AREA}, type = {'entity-ghost', 'corpse'}}) do e.destroy() end
      for _, b in ipairs(s.find_entities_filtered{area = {{${bx - 1}, ${by - 3}}, {${bx + 7}, ${by - 2}}}, type = {'transport-belt', 'underground-belt'}}) do for i = 1, b.get_max_transport_line_index() do b.get_transport_line(i).clear() end end
      for _, i in ipairs(s.find_entities_filtered{name = 'burner-inserter', area = {{${bx - 1}, ${by - 2}}, {${bx + 7}, ${by - 1}}}}) do i.held_stack.clear() end
      for _, b in ipairs(s.find_entities_filtered{name = 'boiler', area = ${AREA}}) do b.get_fuel_inventory().clear() b.burner.remaining_burning_fuel = 0 end
      for _, e in ipairs(s.find_entities_filtered{name = {'boiler', 'steam-engine'}, area = ${AREA}}) do e.clear_fluid_inside() end return true`);
    await truth(`P.surface.find_entities_filtered{name = 'underground-belt', position = {${CUT.x}, ${CUT.y}}, radius = 0.4}[1].die('enemy') return true`);
    for (let i = 0; i < 3; i++) { await burnt(); await sleep(1000); } // what the inserters still held too
    await hover();
    const lines = await play(110);
    console.log('after the cut', JSON.stringify(lines));
    assert.equal(lines.length, 1);
    assert.match(lines[0]!, new RegExp(`^the boiler at .* \\(and .*\\) is dry(: power is (down|short))?; the underground-belt at ${CUT.x}, ${CUT.y} on the way of its fuel is gone: build it again \\(rebuild_losses\\); `.replaceAll('.5', '\\.5')));
    assert.match(lines[0]!, /take about \d+ solid-fuel from the steel-chest at/);
    const dry = (await board.list('lead')).messages.map((m) => m.text).filter((t) => t.startsWith('boiler-dry'));
    assert.equal(dry.length, 1, JSON.stringify(dry));
    assert.deepEqual(puts, []);

    // the belt stands again: 5 solid fuel are no proof, the inserter that moves fuel from the belt is
    await truth(`${MK} mk('underground-belt', ${CUT.x}, ${CUT.y}, D.west, {type = 'input'}) return true`);
    for (const end = Date.now() + 90_000; Date.now() < end && !(await fuels()).every((n) => n >= 3);) await sleep(1000);
    await sleep(3000);
    await hover();
    await play(5);
    const after = (await board.list('lead')).messages.map((m) => m.text).filter((t) => /^boiler-(dry|fed)/.test(t));
    console.log('after the repair', JSON.stringify(after));
    assert.equal(after.length, 1);
    assert.match(after[0]!, /^boiler-fed .*: a look shows fuel, and its feed works: bring nothing$/);
  } finally { console.log('every report\n' + all.join('\n')); }
});
