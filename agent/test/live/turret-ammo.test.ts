// Live: the ammunition duty of the turrets with a real character: 12 turrets with plain rounds and a chest with 200 piercing ones, with
// an enemy near and without. How long a turret stood empty is sampled on the server. RCON is for fixtures and comparing only.
import '../../../rig/src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { connect, arena, env } from '../../../rig/test/live/fixture.ts';
import { Looks } from '../../../rig/src/looks.ts';
import { readCombat } from '../../../rig/src/combat.ts';
import { loadGameData } from '../../../rig/src/gamedata.ts';
import { armHandsOf } from '../../../rig/src/routines/arm.ts';
import { mediumSeen } from '../../../rig/src/routines/clear-nest.ts';
import { ammoHandsOf } from '../../../rig/src/routines/turret-ammo.ts';
import { Board } from '../../src/board.ts';
import { TeamNests } from '../../src/losses-nests.ts';
import { ScriptedModel, say } from '../../src/model.ts';
import { connectPlayer, executeRun } from '../../src/run.ts';
import { armer, stockOf, Stocks } from '../../src/stocks.ts';
import { PIERCING, turretAmmoDuty, type Round } from '../../src/turret-ammo.ts';

const { p, truth, rcon } = await connect();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const NAMES = "{'gun-turret', 'iron-chest', 'assembling-machine-2'}";
const clean = () => truth(`for _, e in ipairs(P.surface.find_entities_filtered{name = ${NAMES}, position = P.position, radius = 200}) do e.destroy() end
  for _, e in ipairs(P.surface.find_entities_filtered{force = 'enemy', position = P.position, radius = 200}) do e.destroy() end return true`);
after(async () => { await p.releaseAll().catch(() => {}); await clean().catch(() => {}); p.close(); rcon.close(); });
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'turret-ammo-live-'));

type Pos = { x: number; y: number };
await arena(truth);
await clean();
/** Flat ground, 12 turrets with 10 plain rounds in two rows, a chest with 200 piercing ones, a submachine gun with 10 plain ones. */
const at: { turrets: Pos[]; quiet: Pos; chest: Pos; machine: Pos } = await truth(`
  local s, c = P.surface, P.character
  local x, y = math.floor(P.position.x), math.floor(P.position.y)
  s.request_to_generate_chunks({x, y}, 4) s.force_generate_chunk_requests()
  for _, e in ipairs(s.find_entities_filtered{area = {{x - 40, y - 24}, {x + 110, y + 24}}, type = {'tree', 'simple-entity', 'cliff', 'resource'}}) do e.destroy() end
  local tiles = {} for dx = -40, 110 do for dy = -24, 24 do tiles[#tiles+1] = {name = 'grass-1', position = {x + dx, y + dy}} end end
  s.set_tiles(tiles)
  P.force.chart(s, {{x - 64, y - 64}, {x + 128, y + 64}})
  for _, i in ipairs{defines.inventory.character_guns, defines.inventory.character_ammo} do c.get_inventory(i).clear() end
  c.get_inventory(defines.inventory.character_guns)[1].set_stack{name = 'submachine-gun', count = 1}
  c.get_inventory(defines.inventory.character_ammo)[1].set_stack{name = 'firearm-magazine', count = 10}
  P.insert{name = 'firearm-magazine', count = 20}
  P.insert{name = '${PIERCING}', count = 20} -- 200 in the chest alone would leave 100 to give, enough for 10 turrets
  local out = {turrets = {}}
  for k = 0, 11 do
    local e = s.create_entity{name = 'gun-turret', position = {x + 16 + (k % 6) * 3, y - 4 + math.floor(k / 6) * 8}, force = P.force}
    e.insert{name = 'firearm-magazine', count = 10}
    out.turrets[k + 1] = e.position
  end
  out.quiet = s.create_entity{name = 'gun-turret', position = {x + 90, y}, force = P.force}.position
  local b = s.create_entity{name = 'iron-chest', position = {x - 10.5, y + 5.5}, force = P.force}
  b.insert{name = '${PIERCING}', count = 200}
  out.chest = b.position
  P.force.recipes['${PIERCING}'].enabled = true
  local m = s.create_entity{name = 'assembling-machine-2', position = {x - 14.5, y - 5.5}, force = P.force, recipe = '${PIERCING}'}
  out.machine = m.position
  return out`);
await sleep(1000);

const looks = new Looks(p), board = new Board(dir), log: Round[] = [];
const tick = async () => (await p.self()).tick;
const combat = () => readCombat(p.bridge, p.name);
const stocks = new Stocks({ agent: p.name, memory: looks.memory, tick, board });
const arm = armer({ stocks, hands: armHandsOf(p), combat, tick, agent: p.name, memory: looks.memory, board, look: (c) => looks.at(c, { refresh: true }) });
const duty = () => turretAmmoDuty({
  agent: p.name, hands: ammoHandsOf(p), memory: looks.memory, tick, stocks, fetch: arm.fetch, board, nests: () => [], medium: () => mediumSeen(p.bridge, board.surface),
  ingredients: () => loadGameData().recipes[PIERCING]!.ingredients, log: (r) => log.push(r), waits: (why) => console.log(`no round: ${why}`), trouble: () => false,
})(); // a new one each time: no gap
type Held = { tick: number; t: { p: number; f: number }[] };
const held = (list = at.turrets): Promise<Held> => truth(`local out = {tick = game.tick, t = {}}
  for i, q in ipairs{${list.map((t) => `{${t.x}, ${t.y}}`).join(', ')}} do
    local v = P.surface.find_entity('gun-turret', q).get_inventory(defines.inventory.turret_ammo)
    out.t[i] = {p = v.get_item_count('${PIERCING}'), f = v.get_item_count('firearm-magazine')}
  end return out`);
const inChest = () => truth(`return P.surface.find_entity('iron-chest', {${at.chest.x}, ${at.chest.y}}).get_item_count('${PIERCING}')`);
/** Runs the duty and samples the turrets on the server meanwhile: the longest time (s) one of them was seen empty, and the widest gap between two samples. */
async function watched() {
  let on = true, worst = 0, gap = 0, samples = 0, before = 0;
  const since = new Map<number, number>();
  const watch = (async () => {
    while (on) {
      const h = await held();
      samples++;
      if (before) gap = Math.max(gap, h.tick - before);
      h.t.forEach((v, i) => { if (v.p + v.f) since.delete(i); else { since.set(i, since.get(i) ?? before); worst = Math.max(worst, h.tick - since.get(i)!); } });
      before = h.tick;
    }
  })();
  const from = Date.now(), r = await duty();
  const seconds = (Date.now() - from) / 1000;
  on = false;
  await watch;
  return { r, seconds, empty: worst / 60, gap: gap / 60, samples };
}

test('a medium biter on the screen is remembered', async () => {
  assert.equal(mediumSeen(p.bridge, board.surface), false);
  await truth(`local e = P.surface.create_entity{name = 'medium-biter', position = {P.position.x - 12, P.position.y}, force = 'enemy'} e.disabled_by_script = true return true`);
  await sleep(500);
  await combat();
  assert.equal(mediumSeen(p.bridge, board.surface), true);
  await truth("for _, e in ipairs(P.surface.find_entities_filtered{force = 'enemy', position = P.position, radius = 60}) do e.destroy() end return true");
  await sleep(500);
  assert.ok((await looks.at({ name: 'iron-chest', position: at.chest }, { refresh: true })).ok);
  // looked at once, by an agent that did not note the kind
  await board.turretLooks(p.name, at.turrets.map((t) => ({ ...t, ammo: 10, tick: 1 })));
});

test('with an enemy near no turret is touched', async () => {
  // within 40 tiles of every turret, and too far from the character to count as an attack on it
  await truth(`for _, t in ipairs{{${at.turrets[0]!.x + 7}, ${at.turrets[0]!.y - 25}}} do local e = P.surface.create_entity{name = 'medium-biter', position = t, force = 'enemy'} e.disabled_by_script = true end return true`);
  await sleep(700);
  const was = await held();
  const { r, seconds } = await watched();
  console.log(`enemy near: ${r?.line} (${seconds.toFixed(1)} s)`);
  assert.deepEqual((await held()).t, was.t);
  assert.equal(log.at(-1)!.left_alone, 12);
  await truth("for _, e in ipairs(P.surface.find_entities_filtered{force = 'enemy', position = P.position, radius = 90}) do e.destroy() end return true");
  await sleep(700);
});

test('12 turrets changed, none empty for more than 2 s, 100 rounds stay', async () => {
  const w = await watched();
  console.log(`exchange: ${w.r?.line} (${w.seconds.toFixed(1)} s; longest empty ${w.empty.toFixed(2)} s, ${w.samples} samples at most ${w.gap.toFixed(2)} s apart)`);
  const h = await held();
  assert.deepEqual(h.t, at.turrets.map(() => ({ p: 10, f: 0 })));
  assert.ok(w.empty <= 2, `empty for ${w.empty} s`);
  const bag = await truth(`return {p = P.get_item_count('${PIERCING}'), f = P.get_item_count('firearm-magazine')}`);
  console.log(`chest ${await inChest()}, bag ${JSON.stringify(bag)}; ${JSON.stringify(log.at(-1))}`);
  assert.equal((await inChest()) + bag.p, 100);
  assert.equal(log.at(-1)!.changed, 12);
});

test('the plain rounds serve a quiet empty turret; a second round finds nothing to change', async () => {
  await board.turretLooks(p.name, [{ ...at.quiet, ammo: 0, tick: (await tick()) - 1 }]);
  const r = await duty();
  console.log(`quiet: ${r?.line}`);
  assert.deepEqual((await held([at.quiet])).t, [{ p: 0, f: 10 }]);
  assert.equal(await duty(), undefined);
});

test('under 100 left and an idle machine: one line', async () => {
  await p.walkTo({ x: at.machine.x + 3, y: at.machine.y + 3 }, 3);
  const l = await looks.at({ name: 'assembling-machine-2', position: at.machine }, { refresh: true });
  assert.ok(l.ok, JSON.stringify(l));
  await truth(`P.surface.find_entity('iron-chest', {${at.chest.x}, ${at.chest.y}}).remove_item{name = '${PIERCING}', count = 20} return true`);
  await sleep(500);
  await p.walkTo({ x: at.chest.x + 3, y: at.chest.y }, 1);
  const c = await looks.at({ name: 'iron-chest', position: at.chest }, { refresh: true });
  assert.ok(c.ok && c.value.contents?.[0]?.count === 80, JSON.stringify(c));
  const r = await duty();
  console.log(`short: ${r?.line}`);
  assert.match(r!.line, /^Only \d+ piercing-rounds-magazine are left, and the assembling-machine-2 at .* that makes them stands still \(.*\): it lacks .*steel-plate/);
});

test('an agent run does the round by itself (guarded hands, scripted model) and writes the line in the trace', { timeout: 120_000 }, async () => {
  const two = at.turrets.slice(0, 2);
  await truth(`for _, q in ipairs{${two.map((t) => `{${t.x}, ${t.y}}`).join(', ')}} do local v = P.surface.find_entity('gun-turret', q).get_inventory(defines.inventory.turret_ammo) v.clear() v.insert{name = 'firearm-magazine', count = 10} end
    P.surface.find_entity('iron-chest', {${at.chest.x}, ${at.chest.y}}).insert{name = '${PIERCING}', count = 300}
    P.character.get_inventory(defines.inventory.character_armor)[1].set_stack{name = 'heavy-armor', count = 1}
    return true`);
  await sleep(500);
  const run = fs.mkdtempSync(path.join(os.tmpdir(), 'turret-ammo-run-')), team = new Board(path.join(run, 'board')), now = await tick();
  await team.turretLooks('other', two.map((t) => ({ ...t, ammo: 10, tick: now - 10, kind: 'firearm-magazine' })));
  await team.stocks('other', (b) => { b.list.push(stockOf('iron-chest', at.chest, [{ name: PIERCING, count: 380 }], now - 10)); });
  new TeamNests(team.dir).addKinds({ 'big-biter': 1 }, now); // a teammate saw it
  fs.writeFileSync(path.join(run, 'c.json'), JSON.stringify({ name: 'c', version: 1, text: 'x', profile: {}, goals: [{ id: 'g', title: 'Carry 1 wood', kind: 'task', check: { kind: 'state', is: 'inventory_at_least', item: 'wood', count: 1 } }] }));
  const ctl = new AbortController(), scripted = new ScriptedModel([say('ok')]);
  const done = async () => (await held(two)).t.every((t) => t.p === 10);
  const model = { id: scripted.id, call: async (...a: Parameters<typeof scripted.call>) => { if (await done()) ctl.abort(); await sleep(500); return scripted.call(...a); } } as never;
  const stop = setTimeout(() => ctl.abort(), 80_000);
  await executeRun({ agent: env.player, charter: 'c', stay: true, team: true, model: 'claude-sonnet-5-5', capUsdPerHour: 1, maxSteps: 2, owners: [] } as never,
    { model, run: 'live', tracesDir: path.join(run, 'traces'), spendFile: path.join(run, 'spend.json'), lockFile: path.join(run, 'run.lock'), chartersDir: run, signal: ctl.signal, board: team, connect: () => connectPlayer(env.player, env.sock) } as never);
  clearTimeout(stop);
  const line = fs.readdirSync(path.join(run, 'traces'), { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith(`${env.player}.jsonl`)).flatMap((f) => fs.readFileSync(path.join(run, 'traces', f), 'utf8').split('\n')).find((l) => l.includes('"turret_ammo"'));
  console.log(`run: ${line?.slice(0, 600)}`);
  assert.deepEqual((await held(two)).t, [{ p: 10, f: 0 }, { p: 10, f: 0 }]);
  assert.match(line ?? '', /"swarm\.ammo_changed":2/);
  fs.rmSync(run, { recursive: true, force: true });
});

test('the client is still in the game', async () => {
  assert.equal((await p.self()).position !== undefined, true);
  if (fs.existsSync(env.serverLog)) assert.doesNotMatch(fs.readFileSync(env.serverLog, 'utf8'), /desync/i);
});
