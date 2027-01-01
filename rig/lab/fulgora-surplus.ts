// The "destroyer" for Fulgora's surplus on a COPY of a real save, in a real client: two recyclers facing each other, fed by one inserter
// from a requester chest, the inserter enabled by a wire to a roboport (ITEM > cap). One pair for iron-gear-wheel, one for concrete.
//   ./swarm lab real-save --run rig/lab/fulgora-surplus.ts --only
// OPERATOR FIXTURE (RCON, on the lab's own server only): moves the lab player to Fulgora, gives the parts, adds a substation where the spot
// has no power, reads the truth back, sets game.speed for the long run. Placing, wiring and requesting is the agents' own code: mouse and keys.
import fs from 'node:fs';
import path from 'node:path';
import { sockPath } from '../src/client.ts';
import { placeInserter, type InserterHands } from '../src/build.ts';
import { Looks } from '../src/looks.ts';
import { Memory } from '../src/memory.ts';
import { serverDir } from '../src/paths.ts';
import { Player } from '../src/player.ts';
import { sleep } from '../src/proc.ts';
import { Rcon } from '../src/rcon.ts';
import { chestRequest } from '../src/routines/chest-request.ts';
import type { RequestHands } from '../src/routines/request-window.ts';
import { wireThings, type WireHands } from '../src/routines/wire.ts';
import { loadServer } from '../src/server.ts';
import { query } from '../src/senses.ts';
import type { Sample, SenseRead } from '../src/sense-smoke.ts';

const STEP_MS = 22_000;
/** 10 game minutes. */
const RUN_TICKS = 36_000;
const SPEED = 8;
const PARTS = { recycler: 4, 'fast-inserter': 2, 'requester-chest': 2 };
const ITEMS = ['iron-gear-wheel', 'concrete'];

const lua = async <T>(s: Sample, code: string): Promise<T> => {
  if (!/^rsv-[a-z0-9]+$/.test(s.player)) throw new Error(`${s.player} is no lab copy: nothing is changed`);
  const info = loadServer(s.player);
  const rcon = await Rcon.connect('127.0.0.1', info.rconPort, info.rconPassword);
  try {
    const out = await rcon.lua(code.replace(/--[^\n]*/g, '').replace(/\n/g, ' '));
    try { return JSON.parse(out) as T; } catch { throw new Error(`rcon answered no JSON: ${out.slice(0, 600)}`); }
  } finally { rcon.close(); }
};
const tick = (s: Sample) => query(s.b, 'return helpers.table_to_json{tick = game.tick}', { player: s.player });

type Pos = { x: number; y: number };
type Pair = { item: string; a: Pos; b: Pos; inserter: Pos; chest: Pos; carries: 'east' | 'west' };
type Spot = { roboport: Pos; ax: number; ay: number; substation?: Pos; stock: Record<string, number> };

/** The two pairs from the anchor (centre of the first recycler): chest and inserter on the outer side of each. */
const pairs = ({ ax, ay }: Spot): Pair[] => [
  { item: ITEMS[0]!, a: { x: ax, y: ay }, b: { x: ax, y: ay + 4 }, inserter: { x: ax - 1.5, y: ay - 0.5 }, chest: { x: ax - 2.5, y: ay - 0.5 }, carries: 'east' },
  { item: ITEMS[1]!, a: { x: ax + 6, y: ay }, b: { x: ax + 6, y: ay + 4 }, inserter: { x: ax + 7.5, y: ay - 0.5 }, chest: { x: ax + 8.5, y: ay - 0.5 }, carries: 'west' },
];

/** A roboport of Fulgora whose network holds both items, with room beside it within a wire's reach of both inserters. */
const FIND = `local s = game.surfaces.fulgora
local ports = s.find_entities_filtered{name = 'roboport', force = 'player'}
local function n(p, i) local net = p.logistic_network return net and net.get_item_count(i) or 0 end
table.sort(ports, function(a, b) return math.min(n(a, 'iron-gear-wheel'), 5000) + math.min(n(a, 'concrete'), 5000) > math.min(n(b, 'iron-gear-wheel'), 5000) + math.min(n(b, 'concrete'), 5000) end)
local function free(name, x, y, dir)
  if not s.can_place_entity{name = name, position = {x, y}, direction = dir, force = 'player', build_check_type = defines.build_check_type.manual} then return false end
  local w, h = 0.4, 0.4
  if name == 'recycler' then w, h = 0.9, 1.9 elseif name == 'substation' then w, h = 0.9, 0.9 end
  return s.count_entities_filtered{area = {{x - w, y - h}, {x + w, y + h}}, type = {'entity-ghost', 'tile-ghost', 'item-entity'}} == 0
end
local north, south = defines.direction.north, defines.direction.south
for _, p in ipairs(ports) do
  if n(p, 'iron-gear-wheel') > 500 and n(p, 'concrete') > 500 then
    local rx, ry = p.position.x, p.position.y
    for ay = math.floor(ry) - 10, math.floor(ry) + 10 do for ax = math.floor(rx) - 10, math.floor(rx) + 6 do
      local function near(x, y) return (x - rx)^2 + (y - ry)^2 <= 72 end
      if near(ax - 1.5, ay - 0.5) and near(ax + 7.5, ay - 0.5)
        and free('recycler', ax, ay, south) and free('recycler', ax, ay + 4, north) and free('recycler', ax + 6, ay, south) and free('recycler', ax + 6, ay + 4, north)
        and free('requester-chest', ax - 2.5, ay - 0.5) and free('requester-chest', ax + 8.5, ay - 0.5) and free('fast-inserter', ax - 1.5, ay - 0.5) and free('fast-inserter', ax + 7.5, ay - 0.5)
        and free('substation', ax + 3, ay + 2) and s.count_entities_filtered{area = {{ax - 3, ay + 6}, {ax + 9, ay + 9}}, force = 'player'} == 0 and free('substation', ax + 3, ay + 7) then
        local sub = s.create_entity{name = 'substation', position = {ax + 3, ay + 2}, force = 'player'}
        if sub.electric_network_id == p.electric_network_id then
          rcon.print(helpers.table_to_json{roboport = p.position, ax = ax, ay = ay, substation = sub.position, stock = {['iron-gear-wheel'] = n(p, 'iron-gear-wheel'), concrete = n(p, 'concrete')}}) return
        end
        sub.destroy()
      end
    end end
  end
end
local why = {} for _, p in ipairs(ports) do why[#why + 1] = {x = p.position.x, y = p.position.y, gears = n(p, 'iron-gear-wheel'), concrete = n(p, 'concrete')} end
rcon.print(helpers.table_to_json{none = why})`;

/** The truth about both pairs: every recycler, chest and inserter, the network's count and the signal on the inserter, in one tick. */
const LOOK = (port: Pos, list: Pair[]) => `local s = game.surfaces.fulgora
local function at(name, x, y) return s.find_entities_filtered{name = name, position = {x, y}, radius = 0.3}[1] end
local function word(e) for k, v in pairs(defines.entity_status) do if v == e.status then return k end end end
local net = at('roboport', ${port.x}, ${port.y}).logistic_network
local o = {tick = game.tick, robots = {all = net.all_logistic_robots, free = net.available_logistic_robots}, pairs = {}}
for i, p in ipairs({${list.map((p) => `{'${p.item}', ${[p.a, p.b, p.inserter, p.chest].map((q) => `${q.x}, ${q.y}`).join(', ')}}`).join(', ')}}) do
  local r = {stock = net.get_item_count(p[1]), recyclers = {}}
  for k, j in ipairs({2, 4}) do
    local e = at('recycler', p[j], p[j + 1])
    if e then
      local held = {} for _, inv in ipairs({e.get_inventory(defines.inventory.crafter_input), e.get_output_inventory()}) do local t = {} for _, c in ipairs(inv.get_contents()) do t[#t + 1] = c.name .. ' ' .. c.count end held[#held + 1] = table.concat(t, '+') end
      local d = e.drop_target
      r.recyclers[k] = {status = word(e), done = e.products_finished, input = held[1], output = held[2], into = d and (d.position.x .. ',' .. d.position.y) or ''}
    end
  end
  local ins, chest = at('fast-inserter', p[6], p[7]), at('requester-chest', p[8], p[9])
  if ins then r.inserter = word(ins) local sig = ins.get_signal({type = 'item', name = p[1]}, defines.wire_connector_id.circuit_red) r.signal = sig r.held = ins.held_stack.valid_for_read and ins.held_stack.count or 0 end
  if chest then r.chest = chest.get_item_count(p[1]) end
  o.pairs[i] = r
end
rcon.print(helpers.table_to_json(o))`;

type Rec = { status: string; done: number; input: string; output: string; into: string };
type PairNow = { stock: number; signal?: number; inserter?: string; held?: number; chest?: number; recyclers: Rec[] };
type Now = { tick: number; robots: { all: number; free: number }; pairs: PairNow[] };

const job: { done: boolean; error?: string; player?: Player } = { done: false };
const say = (l: string) => console.log(l);
const brief = (p: PairNow) => `stock ${p.stock} signal ${p.signal} inserter ${p.inserter} chest ${p.chest} | ${p.recyclers.map((r) => `${r?.status} done ${r?.done} in[${r?.input}] out[${r?.output}]`).join(' | ')}`;

async function run(s: Sample, spot: Spot): Promise<void> {
  const player = job.player = await Player.connect(sockPath(s.player), s.player);
  const looks = new Looks(player, new Memory());
  const hands = Object.assign(player, { looks });
  const list = pairs(spot);
  const must = <T extends { ok: boolean; reason?: string }>(what: string, r: T): T => {
    say(`${what}: ${JSON.stringify(r).slice(0, 700)}`);
    if (!r.ok) throw new Error(`${what}: ${r.reason}`);
    return r;
  };
  const look = () => lua<Now>(s, LOOK(spot.roboport, list));
  /** Waits in game ticks, so that the game's speed does not change what is measured. */
  const pass = async (ticks: number) => { const end = (await look()).tick + ticks; while ((await look()).tick < end) await sleep(500); };
  const port = { name: 'roboport', position: spot.roboport };
  const wire = (p: Pair, count: number, label: string) => wireThings(hands as unknown as WireHands, looks, { from: { name: 'fast-inserter', position: p.inserter }, to: port, color: 'red', condition: { item: p.item, comparator: '>', count } }).then((r) => must(label, r));

  for (const p of list) {
    for (const [pos, direction] of [[p.a, 'south'], [p.b, 'north']] as const) must(`place recycler ${direction} at ${pos.x}, ${pos.y}`, await player.place('recycler', pos, { direction }));
    must('place requester-chest', await player.place('requester-chest', p.chest));
    // Wired before it is fed: an inserter with no condition would destroy without a cap.
    must(`place_inserter ${p.carries}`, await placeInserter(hands as unknown as InserterHands, { at: p.inserter, carries: p.carries, item: 'fast-inserter' }));
    const stock = (await look()).pairs[list.indexOf(p)]!.stock;
    await wire(p, stock + 5000, `wire ${p.item} > ${stock + 5000} (above the stock)`);
    must(`chest_request ${p.item}`, await chestRequest(hands as unknown as RequestHands, { name: 'requester-chest', at: p.chest, item: p.item, count: 100 }));
  }
  await player.closeGui();

  // Point 1: signal against the stock, and the cap.
  await lua(s, `game.speed = 4 rcon.print('{}')`);
  await pass(1800);
  let now = await look();
  say(`ports: a pours into ${now.pairs.map((p) => p.recyclers.map((r) => r.into).join(' / ')).join(' ; ')}; robots ${JSON.stringify(now.robots)}`);
  now.pairs.forEach((p, i) => say(`BELOW cap ${list[i]!.item}: ${brief(p)}`));
  const first = list[0]!;
  await wire(first, 100, 'wire gears > 100');
  await pass(900);
  say(`ABOVE cap: ${brief((await look()).pairs[0]!)}`);
  await wire(first, now.pairs[0]!.stock + 5000, 'wire gears > stock + 5000 again');
  await pass(900);
  const idle = (await look()).pairs[0]!;
  say(`BELOW again: ${brief(idle)}`);
  await pass(900);
  const still = (await look()).pairs[0]!;
  say(`BELOW, 15 s later: ${brief(still)}; taken from the chest meanwhile ${(idle.chest ?? 0) - (still.chest ?? 0)}`);
  // A true crossing: the cap just under the stock, so the destroyer itself takes the stock below it.
  const cap = (await look()).pairs[0]!.stock - 150;
  await wire(first, cap, `wire gears > ${cap} (150 under the stock)`);
  for (let i = 0; i < 24; i++) {
    await pass(900);
    const p = (await look()).pairs[0]!;
    say(`crossing, cap ${cap}: ${brief(p)}`);
    if (p.inserter === 'disabled_by_control_behavior') break;
  }

  // Point 3: both pairs for 10 game minutes.
  for (const p of list) await wire(p, 100, `wire ${p.item} > 100`);
  await player.closeGui();
  await lua(s, `game.speed = ${SPEED} rcon.print('{}')`);
  const start = await look();
  let last = start;
  const stuck = start.pairs.map(() => 0), idleSamples = start.pairs.map(() => 0);
  while (last.tick - start.tick < RUN_TICKS) {
    await pass(1200);
    now = await look();
    now.pairs.forEach((p, i) => {
      const moved = p.recyclers.reduce((n, r) => n + r.done, 0) - last.pairs[i]!.recyclers.reduce((n, r) => n + r.done, 0);
      if (!moved && (p.chest ?? 0) > 0) stuck[i]!++;
      if (!moved) idleSamples[i]!++;
      say(`min ${((now.tick - start.tick) / 3600).toFixed(1)} ${list[i]!.item}: +${moved} crafts; ${brief(p)}`);
    });
    last = now;
  }
  await lua(s, `game.speed = 1 rcon.print('{}')`);
  last.pairs.forEach((p, i) => say(`RESULT ${list[i]!.item}: ${((last.tick - start.tick) / 3600).toFixed(1)} game min, crafts ${p.recyclers.reduce((n, r) => n + r.done, 0) - start.pairs[i]!.recyclers.reduce((n, r) => n + r.done, 0)}, stock ${start.pairs[i]!.stock} -> ${p.stock}, samples with no craft ${idleSamples[i]}, of them with items waiting in the chest ${stuck[i]}; robots ${JSON.stringify(last.robots)}`));
}

const step = (name: string, go: (s: Sample) => Promise<unknown>): SenseRead => ({ file: 'fulgora-surplus.ts', name, run: go });

const reads: SenseRead[] = [
  step('to Fulgora with the parts, and the spot', async (s) => {
    const found = await lua<Spot & { none?: unknown }>(s, FIND);
    say(`spot: ${JSON.stringify(found)}`);
    if (found.none) throw new Error('no free powered place within wire reach of a roboport holding both items');
    const given = await lua(s, `local P = game.get_player('${s.player}') local s = game.surfaces.fulgora
P.teleport(s.find_non_colliding_position('character', {${found.ax + 3}, ${found.ay + 8}}, 40, 0.5), s) P.character.destructible = false
local o = {circuit = P.force.technologies['circuit-network'].researched}
${Object.entries(PARTS).map(([n, c]) => `o['${n}'] = P.insert{name = '${n}', count = ${c}}`).join(' ')}
rcon.print(helpers.table_to_json(o))`);
    say(`fixture: ${JSON.stringify(given)}`);
    await sleep(3000);
    await tick(s);
    void run(s, found).catch((e: Error) => { job.error = e.stack ?? e.message; }).finally(() => { job.done = true; job.player?.close(); });
  }),
  ...Array.from({ length: 40 }, (_, i) => step(`running ${i + 1}`, async (s) => {
    for (const end = Date.now() + STEP_MS; !job.done && Date.now() < end;) await sleep(1000);
    await tick(s);
  })),
  step('the end', async (s) => {
    await tick(s); // the runner fails a read that sent no query
    const log = fs.readFileSync(path.join(serverDir(s.player), 'server.out'), 'utf8');
    say(`desync lines in the server log: ${log.split('\n').filter((l) => /playerDesynced/.test(l)).length}`);
    if (!job.done) throw new Error('the run is still going');
    if (job.error) { say(job.error); throw new Error('the run failed, see above'); }
  }),
];
export default reads;
