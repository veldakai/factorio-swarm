// Live: armour. A respawned agent gets heavy armour from what lies in the chests, before a trip, through the real run wiring; gear_up makes
// modular armour and fills its grid with the mouse; the shield takes the damage; after a death the armour comes back from the corpse and is
// worn again with its grid. The fixtures (chests, items, damage, deaths) and the ground truth are the operator's (RCON).
import '../../../rig/src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { connect } from '../../../rig/test/live/fixture.ts';
import { Looks } from '../../../rig/src/looks.ts';
import { Memory } from '../../../rig/src/memory.ts';
import { readCombat } from '../../../rig/src/combat.ts';
import { executeRun } from '../../src/run.ts';
import { ScriptedModel, calls, say } from '../../src/model.ts';

const ctx = await connect();
const { p, truth } = ctx;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'armour-live-'));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
after(async () => { await p.releaseAll().catch(() => {}); await p.closeGui().catch(() => {}); await p.clearCursor().catch(() => {}); p.close(); ctx.rcon.close(); fs.rmSync(tmp, { recursive: true, force: true }); });
await truth('return 1').catch(() => {}); // the first command of a fresh server only warns

type Worn = { armor: string | null; pieces: Record<string, number>; shield: number; energy: number; health: number };
const worn = (): Promise<Worn> => truth(`local s = P.character.get_inventory(defines.inventory.character_armor)[1]
  local g, n = s.valid_for_read and s.grid, {}
  if g then for _, e in ipairs(g.equipment) do n[e.name] = (n[e.name] or 0) + 1 end end
  return {armor = s.valid_for_read and s.name or nil, pieces = n, shield = g and g.shield or 0, energy = g and g.available_in_batteries or 0, health = P.character.health}`);
const bag = (): Promise<Record<string, number>> => truth(`local c = {} for _, s in pairs(P.get_main_inventory().get_contents()) do c[s.name] = (c[s.name] or 0) + s.count end return c`);

let CHESTS: { name: string; x: number; y: number }[] = [];
const memory = new Memory();
/** One run with a scripted model, on the real tools with everything run.ts puts round them. */
let n = 0;
async function play(script: ConstructorParameters<typeof ScriptedModel>[0], more: { args?: Record<string, unknown>; deps?: Record<string, unknown> } = {}): Promise<Record<string, any>[]> {
  const dir = path.join(tmp, String(n++)), model = new ScriptedModel([...script, say('done')]);
  await executeRun({ agent: 'ga1', goal: 'armour', model: 'claude-sonnet-5-5', capUsdPerHour: 1, maxSteps: 10, ...more.args } as any, {
    model, run: 'r1', tracesDir: path.join(dir, 'traces'), spendFile: path.join(dir, 'spend.json'), lockFile: path.join(dir, 'run.lock'),
    connect: async () => { const looks = new Looks(p, memory); return { hands: Object.assign(p, { looks }) as any, close: () => {}, memory, tick: async () => (await p.self()).tick, combat: () => readCombat(p.bridge, p.name) }; },
    ...more.deps,
  } as any);
  // the last request holds every result of the run
  return model.requests.at(-1)!.messages.flatMap((m) => (Array.isArray(m.content) ? m.content : [])).flatMap((b) => { const r = b as { type: string; content?: unknown }; return r.type === 'tool_result' ? [JSON.parse(String(r.content))] : []; });
}
const die = async () => {
  await truth('P.character.die() return true');
  await sleep(500);
  for (const end = Date.now() + 40_000; !(await p.life()).alive;) { if (Date.now() > end) throw new Error('no respawn'); await sleep(300); }
  const up = await p.ready(30_000);
  assert.ok(up.ok, up.ok ? '' : up.reason);
};

test('respawned without armour: before a trip of more than 100 tiles the copper and steel come from two chests and heavy armour is worn', { timeout: 240_000 }, async () => {
  await truth(`for _, e in ipairs(P.surface.find_entities_filtered{name = 'character-corpse'}) do e.destroy() end
    P.force.research_all_technologies() P.surface.always_day = true
    P.character.get_inventory(defines.inventory.character_armor).clear() P.get_main_inventory().clear() return true`);
  await die();
  assert.equal((await worn()).armor ?? null, null);
  CHESTS = await truth(`local out = {}
    for i, it in ipairs({{name = 'copper-plate', count = 300}, {name = 'steel-plate', count = 80}}) do
      local at = P.surface.find_non_colliding_position('iron-chest', {P.position.x + 6 * i, P.position.y + 5}, 20, 1, true)
      local c = P.surface.create_entity{name = 'iron-chest', position = at, force = P.force}
      c.insert(it) out[i] = {name = c.name, x = c.position.x, y = c.position.y}
    end return out`);
  await sleep(800);
  const at = (await p.self()).position!;
  const r = await play([
    calls(CHESTS.map((c) => ['look_at', c])),
    calls([['walk_to', { x: Math.round(at.x) + 101, y: Math.round(at.y), tolerance: 20 }]]),
  ]);
  assert.ok(r[0]!.ok && r[1]!.ok, JSON.stringify(r).slice(0, 600));
  console.log('trip', JSON.stringify(r[2]).slice(0, 500));
  assert.match(String(r[2]!.armour), /crafted heavy-armor/);
  const w = await worn();
  assert.equal(w.armor, 'heavy-armor');
  const left = await truth(`local n = {} for _, c in ipairs(P.surface.find_entities_filtered{name = 'iron-chest', position = {${CHESTS[0]!.x}, ${CHESTS[0]!.y}}, radius = 30}) do for _, s in ipairs(c.get_inventory(defines.inventory.chest).get_contents()) do n[s.name] = s.count end end return n`);
  assert.deepEqual(left, { 'copper-plate': 200, 'steel-plate': 30 });
});

test('respawned under a charter: the first upkeep, before any model call, fetches and wears heavy armour', { timeout: 240_000 }, async () => {
  await truth(`P.character.get_inventory(defines.inventory.character_armor).clear() P.get_main_inventory().clear()
    for _, c in ipairs(P.surface.find_entities_filtered{name = 'iron-chest', position = {${CHESTS[0]!.x}, ${CHESTS[0]!.y}}, radius = 30}) do if c.get_item_count('steel-plate') > 0 then c.insert{name = 'steel-plate', count = 50} end end return true`);
  await die();
  assert.equal((await worn()).armor ?? null, null);
  const charters = path.join(tmp, 'charters');
  fs.mkdirSync(charters);
  fs.writeFileSync(path.join(charters, 'c.json'), JSON.stringify({ name: 'c', version: 1, text: 'x', profile: {}, goals: [{ id: 'g', title: 'a drill holds fuel', kind: 'task', check: { kind: 'state', is: 'has_fuel', entity: 'burner-mining-drill', count: 1 } }] }));
  await play([calls(CHESTS.map((c) => ['look_at', { ...c, refresh: true }]))]);
  const ctl = new AbortController();
  let seen: Worn | undefined;
  await play([async () => { seen = await worn(); ctl.abort(new Error('SIGTERM')); return say('x'); }], { args: { goal: undefined, charter: 'c' }, deps: { signal: ctl.signal, chartersDir: charters } });
  assert.equal(seen?.armor, 'heavy-armor');
  await truth(`for _, c in ipairs(P.surface.find_entities_filtered{name = 'iron-chest', position = {${CHESTS[0]!.x}, ${CHESTS[0]!.y}}, radius = 30}) do c.destroy() end return true`);
});

test('gear_up: modular armour and 2 shields are made, panels and a battery from the bag go into the grid; what is missing is named', { timeout: 240_000 }, async () => {
  await truth(`local i = P.get_main_inventory() i.clear() i.insert{name = 'advanced-circuit', count = 40} i.insert{name = 'steel-plate', count = 70}
    i.insert{name = 'solar-panel-equipment', count = 5} i.insert{name = 'battery-equipment', count = 1} return true`);
  await sleep(800);
  const [r] = await play([calls([['gear_up', { armour: 'modular-armor' }]])]);
  console.log('gear_up', JSON.stringify(r));
  assert.equal(r!.ok, true, r!.reason);
  assert.deepEqual((await worn()).pieces, { 'energy-shield-equipment': 2, 'solar-panel-equipment': 5, 'battery-equipment': 1 });
  assert.deepEqual(r!.grid, { size: '5x5', holds: { 'energy-shield-equipment': 2, 'solar-panel-equipment': 5, 'battery-equipment': 1 }, shield: 100 });
  assert.deepEqual(r!.missing['2 solar-panel-equipment'], { 'solar-panel': 2, 'advanced-circuit': 4, 'steel-plate': 10 });
  assert.equal((await bag())['heavy-armor'], 1, 'the old armour is in the bag');
  const me = await p.self();
  assert.deepEqual([me.opened, me.cursor], ['none', null]);
});

test('the shield takes the damage before the body does', { timeout: 120_000 }, async () => {
  for (const end = Date.now() + 60_000; (await worn()).shield < 90;) { if (Date.now() > end) assert.fail('the shields did not load: ' + JSON.stringify(await worn())); await sleep(1000); }
  const before = await worn();
  await truth(`P.character.damage(40, 'enemy', 'physical') return true`);
  const hit = await worn();
  console.log('damage', JSON.stringify({ before, hit }));
  assert.equal(hit.health, before.health);
  assert.ok(hit.shield < before.shield, 'the shield went down');
});

test('death: at the corpse the modular armour is worn again with its grid, in place of the heavy one', { timeout: 240_000 }, async () => {
  await truth(`P.get_main_inventory().clear() local at = P.surface.find_non_colliding_position('character', {P.force.get_spawn_position(P.surface).x + 25, P.force.get_spawn_position(P.surface).y}, 40, 1) P.teleport(at) return true`);
  await sleep(500);
  await die();
  assert.equal((await worn()).armor ?? null, null);
  // what the duty made after the respawn: the game wears the corpse's armour by itself only when the slot is empty
  await truth(`P.character.get_inventory(defines.inventory.character_armor).insert{name = 'heavy-armor', count = 1} return true`);
  const c = (await p.life(true)).corpses[0]!.position;
  const [r] = await play([calls([['mine', { name: 'character-corpse', x: c.x, y: c.y, reason: 'recover my own items' }]])]);
  console.log('corpse', JSON.stringify(r));
  assert.equal(r!.ok, true, r!.reason);
  assert.match(String(r!.armour), /put on modular-armor/);
  const w = await worn();
  assert.equal(w.armor, 'modular-armor');
  assert.equal((await bag())['heavy-armor'], 1);
  assert.deepEqual(w.pieces, { 'energy-shield-equipment': 2, 'solar-panel-equipment': 5, 'battery-equipment': 1 });
});
