// Live: the coded duties in a real run (guarded hands, scripted model): under an order and inside one long task a damaged turret and a broken wall are
// mended and three plain turrets get piercing rounds; all of it begins with the task.
// After ten minutes the line of the turns is written and no duty threw. Takes 13 minutes. RCON is for fixtures and comparing only.
import '../../../rig/src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { connect, arena, env } from '../../../rig/test/live/fixture.ts';
import { Board } from '../../src/board.ts';
import { TeamNests } from '../../src/losses-nests.ts';
import { calls, ScriptedModel } from '../../src/model.ts';
import { connectPlayer, executeRun } from '../../src/run.ts';
import { stockOf } from '../../src/stocks.ts';
import { PIERCING } from '../../src/turret-ammo.ts';
import type { SpanRecord } from '../../src/trace.ts';

const { p, truth, rcon } = await connect();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const clean = () => truth(`for _, e in ipairs(P.surface.find_entities_filtered{name = {'gun-turret', 'iron-chest', 'stone-wall'}, position = P.position, radius = 100}) do e.destroy() end
  for _, e in ipairs(P.surface.find_entities_filtered{force = 'enemy', position = P.position, radius = 200}) do e.destroy() end return true`);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'duty-live-'));
after(async () => { await p.releaseAll().catch(() => {}); await clean().catch(() => {}); p.close(); rcon.close(); fs.rmSync(dir, { recursive: true, force: true }); });

type Pos = { x: number; y: number };
await arena(truth);
await clean();
const at: { turrets: Pos[]; chest: Pos; wall: Pos } = await truth(`
  local s, c = P.surface, P.character
  local x, y = math.floor(P.position.x), math.floor(P.position.y)
  for _, e in ipairs(s.find_entities_filtered{area = {{x - 30, y - 24}, {x + 40, y + 24}}, type = {'tree', 'simple-entity', 'cliff', 'resource'}}) do e.destroy() end
  local tiles = {} for dx = -30, 40 do for dy = -24, 24 do tiles[#tiles+1] = {name = 'grass-1', position = {x + dx, y + dy}} end end
  s.set_tiles(tiles)
  s.peaceful_mode = true
  for _, i in ipairs{defines.inventory.character_guns, defines.inventory.character_ammo, defines.inventory.character_armor} do c.get_inventory(i).clear() end
  c.get_inventory(defines.inventory.character_guns)[1].set_stack{name = 'submachine-gun', count = 1}
  c.get_inventory(defines.inventory.character_ammo)[1].set_stack{name = '${PIERCING}', count = 100}
  c.get_inventory(defines.inventory.character_armor)[1].set_stack{name = 'heavy-armor', count = 1}
  P.insert{name = 'repair-pack', count = 10}
  local out = {turrets = {}}
  for k = 0, 2 do
    local e = s.create_entity{name = 'gun-turret', position = {x + k * 2, y - 2}, force = P.force}
    e.insert{name = '${PIERCING}', count = 10}
    out.turrets[k + 1] = e.position
  end
  local b = s.create_entity{name = 'iron-chest', position = {x + 17.5, y + 1.5}, force = P.force}
  b.insert{name = '${PIERCING}', count = 400}
  out.chest = b.position
  out.wall = s.create_entity{name = 'stone-wall', position = {x - 1.5, y + 3.5}, force = P.force}.position
  return out`);
await sleep(1000);
const list = `ipairs{${at.turrets.map((t) => `{${t.x}, ${t.y}}`).join(', ')}}`;
const state = (): Promise<{ piercing: number; health: number; wall: number }> => truth(`local n = 0 for _, q in ${list} do local v = P.surface.find_entity('gun-turret', q).get_inventory(defines.inventory.turret_ammo) if v.get_item_count('${PIERCING}') >= 10 then n = n + 1 end end
  return {piercing = n, health = P.surface.find_entity('gun-turret', {${at.turrets[0]!.x}, ${at.turrets[0]!.y}}).health, wall = P.surface.find_entity('stone-wall', {${at.wall.x}, ${at.wall.y}}).health}`);

test('inside one long task under an order turret and wall are mended, all turrets are changed; the turns are told, no duty threw', { timeout: 14 * 60_000 }, async () => {
  const team = new Board(path.join(dir, 'board')), now = (await p.self()).tick;
  await team.addPlan('human:pat', `NOW ${env.player}: look round until told otherwise`);
  await team.stocks('other', (b) => { b.list.push(stockOf('iron-chest', at.chest, [{ name: PIERCING, count: 400 }], now - 10)); });
  new TeamNests(team.dir).addKinds({ 'big-biter': 1 }, now);
  fs.writeFileSync(path.join(dir, 'c.json'), JSON.stringify({ name: 'c', version: 1, text: 'x', profile: {}, goals: [{ id: 'g', title: 'Carry 1 wood', kind: 'task', check: { kind: 'state', is: 'inventory_at_least', item: 'wood', count: 1 } }] }));
  const ctl = new AbortController(), from = Date.now(), scripted = new ScriptedModel(Array.from({ length: 100 }, () => calls([['glance', {}]])));
  let step = 0, changedAt = 0, mendedAt = 0, walledAt = 0, answered = 0, longest = 0, told = 0;
  const model = { id: scripted.id, call: async (...a: Parameters<typeof scripted.call>) => {
    if (answered) longest = Math.max(longest, Date.now() - answered);
    if (/You stand at -?\d+, -?\d+ now, \d+ tiles/.test(JSON.stringify(a[0]).slice(-3000))) told++;
    if (++step === 2) { // the task has begun: only now is there something to do
      await truth(`for _, q in ${list} do local v = P.surface.find_entity('gun-turret', q).get_inventory(defines.inventory.turret_ammo) v.clear() v.insert{name = 'firearm-magazine', count = 10} end
        P.surface.find_entity('gun-turret', {${at.turrets[0]!.x}, ${at.turrets[0]!.y}}).health = 100 P.surface.find_entity('stone-wall', {${at.wall.x}, ${at.wall.y}}).health = 60 return true`);
      const seen = (await p.self()).tick; // newer than what the agent saw at its first step
      await team.turretLooks('other', at.turrets.map((t) => ({ ...t, ammo: 10, tick: seen, kind: 'firearm-magazine' })));
    }
    await sleep(8000);
    if (step > 2) { const s = await state(); if (s.piercing === 3) changedAt ||= Date.now(); if (s.health >= 400) mendedAt ||= Date.now(); if (s.wall >= 350) walledAt ||= Date.now(); }
    if (Date.now() - from > 12 * 60_000) ctl.abort();
    answered = Date.now();
    return scripted.call(...a);
  } } as never;
  await executeRun({ agent: env.player, charter: 'c', stay: true, team: true, model: 'claude-sonnet-5-5', capUsdPerHour: 100, maxSteps: 100, owners: [] } as never,
    { model, run: 'live', tracesDir: path.join(dir, 'traces'), spendFile: path.join(dir, 'spend.json'), lockFile: path.join(dir, 'run.lock'), chartersDir: dir, signal: ctl.signal, board: team, connect: () => connectPlayer(env.player, env.sock) } as never);
  const spans = fs.readFileSync(path.join(dir, 'traces', 'live', `${env.player}.jsonl`), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as SpanRecord);
  const of = (n: string) => spans.filter((s) => s.name === n).map((s) => s.attributes);
  console.log(JSON.stringify({ steps: step, tasks: of('task').length, changed_after_s: Math.round((changedAt - from) / 1000), mended_after_s: Math.round((mendedAt - from) / 1000), wall_after_s: Math.round((walledAt - from) / 1000), longest_wait_s: Math.round(longest / 1000), steps_told_where: told, state: await state() }));
  for (const n of ['duty_turns', 'duty_error', 'turret_ammo', 'turret_ammo_wait', 'upkeep']) for (const a of of(n)) console.log(n, JSON.stringify(a).slice(0, 700));
  assert.equal(of('task').length, 1, 'one task all the time');
  assert.ok(changedAt && mendedAt && walledAt);
  assert.ok(told > 0);
  assert.match(String(of('duty_turns')[0]?.['swarm.duty_line']), /no turn: none$/);
  assert.deepEqual(of('duty_error'), []);
});

test('the client is still in the game', async () => {
  assert.equal((await p.self()).position !== undefined, true);
  if (fs.existsSync(env.serverLog)) assert.doesNotMatch(fs.readFileSync(env.serverLog, 'utf8'), /desync/i);
});
