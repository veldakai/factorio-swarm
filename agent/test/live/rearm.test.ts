// Live: arming after a death in a real run (guarded hands, team board, scripted model). The operator kills the agent twice: once a gun, armour and
// magazines lie in a chest, once only plates and magazines. The next model call finds it armed. Then the coded duties under an order: a trip that is
// refused because of an attack (a furnace that wants coal), and an ammunition round for three turrets. Takes about 6 minutes. RCON is for fixtures and comparing only.
import '../../../rig/src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { connect, env } from '../../../rig/test/live/fixture.ts';
import { Board } from '../../src/board.ts';
import type { Chest } from '../../src/chests.ts';
import { TeamNests } from '../../src/losses-nests.ts';
import { calls, ScriptedModel } from '../../src/model.ts';
import { connectPlayer, executeRun } from '../../src/run.ts';
import { stockOf } from '../../src/stocks.ts';
import { PIERCING } from '../../src/turret-ammo.ts';
import type { SpanRecord } from '../../src/trace.ts';

const { p, truth, rcon } = await connect();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rearm-live-'));
after(async () => { await sleep(3000); await p.releaseAll().catch(() => {}); p.close(); rcon.close(); fs.rmSync(dir, { recursive: true, force: true }); });

type Pos = { x: number; y: number };
/** Flat empty ground round the spawn point, no enemies, everything researched; the agent armed. */
const at: { chests: Pos[]; turrets: Pos[]; furnace: Pos } = await truth(`
  local s, c, o = P.surface, P.character, P.force.get_spawn_position(P.surface)
  local x, y = math.floor(o.x), math.floor(o.y)
  s.peaceful_mode = true
  s.always_day = true
  P.force.research_all_technologies()
  for _, e in ipairs(s.find_entities_filtered{force = 'enemy', position = o, radius = 300}) do e.destroy() end
  for _, e in ipairs(s.find_entities_filtered{area = {{x - 30, y - 40}, {x + 110, y + 40}}}) do if e.type ~= 'character' then e.destroy() end end
  local tiles = {} for dx = -30, 110 do for dy = -40, 40 do tiles[#tiles+1] = {name = 'grass-1', position = {x + dx, y + dy}} end end
  s.set_tiles(tiles)
  P.teleport{x, y}
  c.get_main_inventory().clear()
  for _, i in ipairs{defines.inventory.character_guns, defines.inventory.character_ammo, defines.inventory.character_armor} do c.get_inventory(i).clear() end
  c.get_inventory(defines.inventory.character_guns)[1].set_stack{name = 'submachine-gun', count = 1}
  c.get_inventory(defines.inventory.character_ammo)[1].set_stack{name = '${PIERCING}', count = 100}
  c.get_inventory(defines.inventory.character_armor)[1].set_stack{name = 'heavy-armor', count = 1}
  local out = {chests = {}, turrets = {}}
  for i, q in ipairs{{40.5, 10.5}, {42.5, 10.5}, {30.5, -20.5}} do out.chests[i] = s.create_entity{name = 'iron-chest', position = {x + q[1], y + q[2]}, force = P.force}.position end
  for i = 1, 3 do
    local e = s.create_entity{name = 'gun-turret', position = {x + 64 + 2 * i, y}, force = P.force}
    e.insert{name = '${PIERCING}', count = 10}
    out.turrets[i] = e.position
  end
  local f = s.create_entity{name = 'stone-furnace', position = {x + 57, y + 9}, force = P.force}
  f.insert{name = 'iron-ore', count = 50}
  out.furnace = f.position
  return out`);
await sleep(1500);

const team = new Board(path.join(dir, 'board'));
/** Fills the chests and tells the team, as a teammate who has just looked into them. */
async function fill(items: Record<string, number>[]): Promise<void> {
  await truth(`for i, q in ipairs{${at.chests.map((c, i) => `{${c.x}, ${c.y}, {${Object.entries(items[i] ?? {}).map(([k, n]) => `['${k}'] = ${n}`).join(', ')}}}`).join(', ')}} do
    local v = P.surface.find_entity('iron-chest', {q[1], q[2]}).get_inventory(defines.inventory.chest) v.clear() for k, n in pairs(q[3]) do v.insert{name = k, count = n} end end return true`);
  await sleep(500);
  const tick = (await p.self()).tick;
  await team.chests('other', (list) => [...list.filter((c) => !at.chests.some((q) => q.x === c.x && q.y === c.y)), ...at.chests.map((c, i): Chest => ({ name: 'iron-chest', x: c.x, y: c.y, items: items[i] ?? {}, tick }))]);
  await team.stocks('other', (b) => { b.list.push(...at.chests.flatMap((c, i) => (items[i]?.[PIERCING] ? [stockOf('iron-chest', c, [{ name: PIERCING, count: items[i]![PIERCING]! }], tick)] : []))); });
}
/** bag: magazines of the kind in the gun. */
type State = { alive: boolean; gun?: string; rounds?: number; kind?: string; bag?: number; armour?: string; guns?: number; tick: number };
const PLAIN = 'firearm-magazine';
const state = (): Promise<State> => truth(`local c = P.character if not c then return {alive = false, tick = game.tick} end
  local g, a, m = c.get_inventory(defines.inventory.character_guns), c.get_inventory(defines.inventory.character_ammo), c.get_inventory(defines.inventory.character_armor)[1]
  local i = c.selected_gun_index
  return {alive = true, tick = game.tick, gun = g[i].valid_for_read and g[i].name or nil, rounds = a[i].valid_for_read and a[i].count or 0, kind = a[i].valid_for_read and a[i].name or nil,
    bag = a[i].valid_for_read and c.get_main_inventory().get_item_count(a[i].name) or 0, guns = c.get_main_inventory().get_item_count('submachine-gun'), armour = m.valid_for_read and m.name or nil}`);
const seen: { what: string; kind: string; from: number; end_s?: number; respawn_s?: number; armed_s?: number; armed_rounds?: number; full_s?: number; end?: State; line?: string }[] = [];
let killedAt = 0;
/** Kills the agent and notes, beside the run, when it stands again and when it is armed. */
async function kill(what: string, kind: string): Promise<void> {
  const from = (await state()).tick, s: (typeof seen)[number] = { what, kind, from };
  seen.push(s);
  await truth('P.character.die() return true');
  killedAt = Date.now();
  void (async () => {
    for (const end = Date.now() + 180_000; Date.now() < end && !s.end; await sleep(200)) {
      const n = await state().catch(() => undefined);
      if (!n?.alive) continue;
      const secs = Math.round((n.tick - from) / 6) / 10;
      s.respawn_s ??= secs;
      if (n.gun === 'submachine-gun' && n.armour && s.armed_s === undefined) { s.armed_s = secs; s.armed_rounds = n.rounds; }
      if (n.gun === 'submachine-gun' && n.armour && n.rounds === 100) s.full_s ??= secs;
    }
  })();
}
const list = `ipairs{${at.turrets.map((t) => `{${t.x}, ${t.y}}`).join(', ')}}`;
const changed = (): Promise<number> => truth(`local n = 0 for _, q in ${list} do if P.surface.find_entity('gun-turret', q).get_inventory(defines.inventory.turret_ammo).get_item_count('${PIERCING}') >= 10 then n = n + 1 end end return n`);

test('killed twice, armed from a chest and from plates before the next model call; then a trip refused at an attack and an ammunition round', { timeout: 12 * 60_000 }, async () => {
  await fill([{ 'submachine-gun': 1, 'heavy-armor': 1, [PLAIN]: 300 }, {}, {}]);
  fs.writeFileSync(path.join(dir, 'c.json'), JSON.stringify({ name: 'c', version: 1, text: 'x', profile: {}, goals: [{ id: 'g', title: 'Carry 1 wood', kind: 'task', check: { kind: 'state', is: 'inventory_at_least', item: 'wood', count: 1 } }] }));
  const ctl = new AbortController(), scripted = new ScriptedModel(Array.from({ length: 200 }, () => calls([['glance', {}]])));
  let phase = 0, hits = 0, looked = 0, since = 0, roundAt = 0;
  const model = { id: scripted.id, call: async (...a: Parameters<typeof scripted.call>) => {
    const last = seen.at(-1);
    if (last && !last.end) {
      const now = await state();
      if (!now.alive) { await sleep(500); return scripted.call(...a); }
      last.end = now;
      last.end_s = Math.round((now.tick - last.from) / 6) / 10;
      last.line = /Arming: [^"\\]*/.exec(JSON.stringify(a[0]))?.[0];
      console.log(JSON.stringify(last), 'model call', Math.round((Date.now() - killedAt) / 1000), 's after the death');
    }
    if (phase === 0) { phase = 1; await kill('gun, armour and plain magazines in one chest', PLAIN); }
    else if (phase === 1) { phase = 2; await fill([{ [PIERCING]: 300 }, { 'copper-plate': 105, 'iron-plate': 30 }, { 'steel-plate': 50 }]); await kill('plates in two chests, magazines in a third', PIERCING); }
    else if (phase === 2) { // under an order: three plain turrets, an attack on one of them for 40 s, and a furnace with little coal on that side
      phase = 3; since = Date.now();
      await fill([{ [PIERCING]: 400 }, {}, {}]);
      await team.addPlan('human:pat', `NOW ${env.player}: look round until told otherwise`);
      await truth(`for _, q in ${list} do local e = P.surface.find_entity('gun-turret', q) local v = e.get_inventory(defines.inventory.turret_ammo) v.clear() v.insert{name = 'firearm-magazine', count = 10} end
        P.teleport{${at.furnace.x - 12}, ${at.furnace.y}} P.insert{name = 'coal', count = 40} P.surface.find_entity('stone-furnace', {${at.furnace.x}, ${at.furnace.y}}).insert{name = 'coal', count = 1}
        P.surface.find_entity('gun-turret', {${at.turrets[0]!.x}, ${at.turrets[0]!.y}}).damage(5, 'enemy', 'physical') return true`);
      const tick = (await p.self()).tick;
      await team.turretLooks('other', at.turrets.map((t) => ({ ...t, ammo: 10, tick, kind: 'firearm-magazine' })));
      new TeamNests(team.dir).addKinds({ 'big-biter': 1 }, tick);
    }
    if (phase === 3) {
      if (Date.now() - since < 40_000) { hits++; await truth(`P.surface.find_entity('gun-turret', {${at.turrets[0]!.x}, ${at.turrets[0]!.y}}).damage(5, 'enemy', 'physical') return true`); }
      if (!roundAt && await changed() === 3) roundAt = Date.now();
      if (roundAt ? Date.now() - roundAt > 5000 : Date.now() - since > 240_000) ctl.abort();
      // at the second call: the new order ends the first task
      if (looked < 2 && Date.now() - since > 1000) { looked++; return new ScriptedModel([calls([['look_at', { name: 'stone-furnace', ...at.furnace }]])]).call(...a); }
      await sleep(4000);
    }
    return scripted.call(...a);
  } } as never;
  await executeRun({ agent: env.player, charter: 'c', stay: true, team: true, model: 'claude-sonnet-5-5', capUsdPerHour: 100, maxSteps: 100, owners: [] } as never,
    { model, run: 'live', tracesDir: path.join(dir, 'traces'), spendFile: path.join(dir, 'spend.json'), lockFile: path.join(dir, 'run.lock'), chartersDir: dir, signal: ctl.signal, board: team, connect: () => connectPlayer(env.player, env.sock) } as never);
  if (process.env.FSWARM_KEEP_TRACE) fs.cpSync(path.join(dir, 'traces'), process.env.FSWARM_KEEP_TRACE, { recursive: true });
  const spans = fs.readFileSync(path.join(dir, 'traces', 'live', `${env.player}.jsonl`), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as SpanRecord), of = (n: string) => spans.filter((s) => s.name === n).map((s) => s.attributes);
  for (const n of ['coded_trip_start', 'coded_trip', 'turret_ammo', 'duty_error']) for (const a of of(n)) console.log(n, JSON.stringify(a));
  console.log(JSON.stringify({ hits, turrets_changed: await changed(), round_s: roundAt && Math.round((roundAt - since) / 1000), left: await truth(`local o = {} for _, q in ipairs{${at.chests.map((c) => `{${c.x}, ${c.y}}`).join(', ')}} do for _, s in ipairs(P.surface.find_entity('iron-chest', q).get_inventory(defines.inventory.chest).get_contents()) do o[#o+1] = s.count .. ' ' .. s.name end end return o`) }));
  assert.equal(seen.length, 2);
  for (const s of seen) {
    assert.deepEqual([s.end!.gun, s.end!.rounds, s.end!.kind, s.end!.armour], ['submachine-gun', 100, s.kind, 'heavy-armor'], s.what);
    assert.match(s.line ?? '', /^Arming: after your death done for you: /);
  }
  assert.match(seen[1]!.line!, /crafted submachine-gun.*crafted heavy-armor/);
  assert.equal(of('coded_trip').filter((a) => a['swarm.trip'] === 'arming after a respawn' && a['swarm.trip_ended'] === 'done').length, 2);
  assert.ok(of('coded_trip').some((a) => /^not walked to .*an attack/.test(String(a['swarm.trip_ended']))), 'a trip was refused because of the attack');
  assert.ok(of('coded_trip').some((a) => a['swarm.trip'] === 'turret ammunition' && a['swarm.trip_ended'] === 'done'), 'the ammunition round left its record');
  assert.equal(await changed(), 3);
});

test('the client is still in the game', async () => {
  assert.notEqual((await p.self()).position, undefined);
  if (fs.existsSync(env.serverLog)) assert.doesNotMatch(fs.readFileSync(env.serverLog, 'utf8'), /desync/i);
});
