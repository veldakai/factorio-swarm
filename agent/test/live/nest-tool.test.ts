// Live: the clear_nest tool as an agent calls it: dry run, then a small nest, through the agent's hands.
import '../../../rig/src/live-guard.ts';
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { connect } from '../../../rig/test/live/fixture.ts';
import { clean, setup } from '../../../rig/test/live/nest-fixture.ts';
import { Looks } from '../../../rig/src/looks.ts';
import { noBoardHands } from '../../src/hands-guard.ts';
import { nestTool } from '../../src/nest-tool.ts';
import { inSight, noteSight } from '../../../rig/src/routines/clear-nest.ts';
import { readThreats } from '../../../rig/src/threats.ts';

const { p, rcon, truth } = await connect();
const hands = noBoardHands(Object.assign(p, { looks: new Looks(p) }) as any);
after(async () => { await p.releaseAll().catch(() => {}); await clean(truth).catch(() => {}); p.close(); rcon.close(); });

test('clear_nest tool: dry run reads the map, then the nest is cleared', { timeout: 300_000, skip: !!process.env.NEST_CASES }, async () => {
  const at = await setup(truth, 2, 3);
  await new Promise((r) => setTimeout(r, 1500));
  const dry = await nestTool().run(hands, { ...at, max_seconds: 240, dry_run: true });
  console.log('dry', JSON.stringify(dry));
  assert.equal(dry.ok, true);
  assert.equal(dry.spawners, 2);
  assert.equal(dry.worms, 3);
  assert.deepEqual(dry.lacking, []);
  const r = await nestTool().run(hands, { ...at, max_seconds: 240, dry_run: false });
  console.log('run', JSON.stringify(r));
  assert.equal(r.cleared, true, String(r.reason));
});

test('clear_nest tool: a base linked over more than 40 tiles, aimed at its edge, is refused at the start', { timeout: 120_000, skip: !!process.env.NEST_CASES }, async () => {
  const at = await setup(truth, 0, 0);
  const made = await truth(`local s = P.surface local out = {}
    for _, dx in ipairs{0, 35, 70, 105, 140, 175} do
      local x, y = ${at.x} + dx, ${at.y}
      s.request_to_generate_chunks({x, y}, 2) s.force_generate_chunk_requests()
      for _, e in ipairs(s.find_entities_filtered{area = {{x - 8, y - 8}, {x + 8, y + 8}}, type = {'tree', 'simple-entity', 'cliff', 'turret', 'unit-spawner'}}) do e.destroy() end
      local tiles = {} for i = -5, 5 do for j = -5, 5 do tiles[#tiles+1] = {name = 'grass-1', position = {x + i, y + j}} end end
      s.set_tiles(tiles)
      local e = s.create_entity{name = 'biter-spawner', position = {x, y}, force = 'enemy'}
      out[#out+1] = e.position
      P.force.chart(s, {{x - 40, y - 40}, {x + 40, y + 40}})
    end
    return out`);
  await new Promise((r) => setTimeout(r, 1500));
  const where = () => truth(`return {x = P.position.x, y = P.position.y, hp = P.character.health, turrets = P.surface.count_entities_filtered{name = 'gun-turret', position = P.position, radius = 200}}`);
  const before = await where();
  const edge = { x: made[0].x, y: made[0].y };
  const dry = await nestTool().run(hands, { ...edge, max_seconds: 240, dry_run: true });
  const r = await nestTool().run(hands, { ...edge, max_seconds: 240, dry_run: false });
  const end = await where();
  console.log('run chain', JSON.stringify({ dry: dry.advice, reason: r.reason, moved: Math.hypot(end.x - before.x, end.y - before.y), health: end.hp, turrets: end.turrets }));
  assert.match(String(dry.advice), /too big: 6 spawners/);
  assert.match(String(r.reason), /too big: 6 spawners/);
  assert.ok(Math.hypot(end.x - before.x, end.y - before.y) < 0.5);
  assert.deepEqual([end.hp, end.turrets], [before.hp, 0]);
});

/** What a named case puts down: a nest charted small `distance` tiles east, then what really stands there, once the chart is under fog. */
const only = process.env.NEST_CASES?.split(',');
const when = (name: string) => ({ timeout: 600_000, skip: !!only && !only.includes(name) });
const note = process.env.NEST_TRACE ? (s: string) => console.log(s) : () => {};
async function kitUp(o: { armour?: string; piercing?: number; evolution?: number; research?: number }) {
  await truth(`P.force.technologies['gun-turret'].researched = true P.force.technologies['heavy-armor'].researched = true
    for i = 1, ${o.research ?? 0} do for _, n in ipairs{'physical-projectile-damage-', 'weapon-shooting-speed-'} do if not (i == 5 and n == 'weapon-shooting-speed-') then P.force.technologies[n .. i].researched = true end end end
    game.forces.enemy.set_evolution_factor(${o.evolution ?? 0.04}, P.surface)
    local a = P.character.get_inventory(defines.inventory.character_armor) a.clear()
    if '${o.armour ?? ''}' ~= '' then a[1].set_stack{name = '${o.armour ?? ''}', count = 1} end
    if ${o.piercing ?? 0} > 0 then P.insert{name = 'piercing-rounds-magazine', count = ${o.piercing ?? 0}} end
    P.character.health = P.character.max_health return true`);
}
/** Enemies at offsets from the nest's middle. */
const putThere = (at: { x: number; y: number }, list: [string, number, number][]) => truth(`local n = 0 for _, v in ipairs{${list.map(([k, x, y]) => `{'${k}', ${x}, ${y}}`).join(', ')}} do
    local q = P.surface.find_non_colliding_position(v[1], {${at.x} + v[2], ${at.y} + v[3]}, 12, 0.5)
    if q and P.surface.create_entity{name = v[1], position = q, force = 'enemy'} then n = n + 1 end end return n`);
/** Only the nest of the case stands: the map's own ones near the way are taken away. */
const alone = (at: { x: number; y: number }) => truth(`for _, e in ipairs(P.surface.find_entities_filtered{position = {${at.x} - 60, ${at.y}}, radius = 260, force = 'enemy'}) do
    if (e.position.x - ${at.x})^2 + (e.position.y - ${at.y})^2 > 400 then e.destroy() end end return true`);
const UNITS: [string, number, number][] = Array.from({ length: 30 }, (_, i) => [i % 5 === 0 ? 'big-biter' : i % 2 ? 'medium-biter' : 'small-biter', 6 + Math.cos(i * 2.4) * (4 + i % 10), Math.sin(i * 2.4) * (4 + i % 10)]);
/** The run through the tool, with the body followed by the server's truth. */
async function play(at: { x: number; y: number }, seconds = 300, during?: (me: { x: number; y: number; hp: number }) => Promise<void>) {
  const where = () => truth(`local c = P.character if not c then return {x = 0, y = 0, hp = 0, near = 999} end -- the character's place: the player's own is the map view's while the map is open
    local near, p = 999, c.position for _, e in ipairs(c.surface.find_entities_filtered{position = p, radius = 150, force = 'enemy', type = {'unit-spawner', 'turret'}}) do near = math.min(near, ((e.position.x - p.x)^2 + (e.position.y - p.y)^2)^0.5) end return {x = p.x, y = p.y, hp = c.health, near = near}`);
  const from = await where(), t0 = Date.now();
  let low = 999, closest = 999, running = true;
  const watch = (async () => {
    while (running) {
      const v = await where();
      low = Math.min(low, v.hp); closest = Math.min(closest, v.near);
      note(`${((Date.now() - t0) / 1000).toFixed(1)} ${JSON.stringify(v)}`);
      await during?.(v);
      await new Promise((r) => setTimeout(r, 400));
    }
  })();
  const r = await nestTool(undefined, (l) => note(`${((Date.now() - t0) / 1000).toFixed(1)} ${l.split(' nests=')[0]}`)).run(hands, { ...at, max_seconds: seconds, dry_run: false }) as any;
  const took = Math.round((Date.now() - t0) / 1000);
  running = false;
  await watch;
  const end = await where();
  const left = await truth(`local out = {} for _, e in ipairs(P.surface.find_entities_filtered{position = {${at.x}, ${at.y}}, radius = 60, force = 'enemy', type = {'unit-spawner', 'turret'}}) do out[#out+1] = e.name end return table.concat(out, ' ')`);
  const out = { cleared: r.cleared, seconds: took, low: Math.round(low), health: Math.round(end.hp), closest: Math.round(closest), fromStart: Math.round(Math.hypot(end.x - from.x, end.y - from.y)), lost: r.turrets_lost, back: r.turrets_back, standing: r.left_standing.length, left, reason: r.reason };
  console.log('case', JSON.stringify(out));
  return out;
}

test('clear_nest tool: a nest charted as 1 spawner that has grown to 5 and 6 worms: home alive, and the truth', when('grown'), async () => {
  const at = await setup(truth, 1, 0, 20, 1100, { distance: 150, biters: 0 });
  await alone(at);
  await kitUp({ armour: process.env.NEST_ARMOUR ?? '', evolution: 0.5, piercing: Number(process.env.NEST_PIERCING ?? 0) });
  await new Promise((r) => setTimeout(r, 1500));
  const fresh = await nestTool().run(hands, { ...at, max_seconds: 240, dry_run: true }) as any;
  console.log('dry', JSON.stringify(fresh));
  assert.deepEqual([fresh.spawners, fresh.worms], [1, 0]);
  await until(async () => !(await inSight(p.bridge, p.name, [at]))[0], 120_000);
  await putThere(at, [['biter-spawner', 10, 0], ['biter-spawner', 10, 9], ['spitter-spawner', 0, 10], ['spitter-spawner', 0, -10], ['big-worm-turret', -6, 4], ['big-worm-turret', -6, -5], ['small-worm-turret', -3, 12], ['small-worm-turret', 14, 4], ['small-worm-turret', 6, -14], ['small-worm-turret', -3, -14], ...UNITS]);
  noteSight(p.bridge, (await readThreats(p.bridge, p.name, { left_top: { x: at.x - 60, y: at.y - 60 }, right_bottom: { x: at.x + 60, y: at.y + 60 } })).nests, Date.now() - 34 * 60_000);
  const old = await nestTool().run(hands, { ...at, max_seconds: 240, dry_run: true }) as any;
  console.log('dry old', JSON.stringify(old));
  assert.deepEqual([old.spawners, old.worms, old.bring.turrets], [1, 0, 20]);
  assert.match(old.sight, /last seen 34 minutes ago/);
  const r = await play(at);
  assert.equal(r.cleared, false);
  assert.match(r.reason, /the nest has grown: (at least [1-5] spawners and [1-6]|5 spawners and 6) worms.*the map showed 1 and 0/);
  assert.ok(r.health > 0 && r.closest >= 50 && r.fromStart <= 4, JSON.stringify(r));
});

/** The waves of the case 'way', each [big, medium, small]: the second comes while the turrets of the first are picked up. */
const WAVES: [number, number, number][] = JSON.parse(process.env.NEST_WAVES ?? '[[0,12,8],[0,12,8]]');
test('clear_nest tool: waves come at the body on the way in, the second one as it picks its turrets up', when('way'), async () => {
  const at = await setup(truth, 1, 0, 20, 900, { distance: 150, biters: 0 });
  await alone(at);
  await kitUp({ armour: process.env.NEST_ARMOUR ?? 'heavy-armor', evolution: 0.6, research: Number(process.env.NEST_RESEARCH ?? 4), piercing: Number(process.env.NEST_PIERCING ?? 0) });
  await new Promise((r) => setTimeout(r, 1500));
  let sent = 0, most = 0;
  const r = await play(at, 300, async (me) => {
    const [standing, foes] = await truth(`local p = P.character and P.character.position or P.position return {P.surface.count_entities_filtered{name = 'gun-turret', position = p, radius = 40}, P.surface.count_entities_filtered{type = 'unit', force = 'enemy', position = p, radius = 60}}`);
    most = Math.max(most, standing);
    note(`turrets ${standing} foes ${foes}`);
    if (sent >= WAVES.length || (sent ? foes > 0 || standing >= most : me.x < at.x - 95)) return;
    const [big, medium, small] = WAVES[sent++]!, n = await truth(`local sent = 0 for i = 1, ${big + medium + small} do
        local name = i <= ${big} and 'big-biter' or i <= ${big + medium} and 'medium-biter' or 'small-biter'
        local q = P.surface.find_non_colliding_position(name, {P.position.x + 42 + i % 4, P.position.y - 20 + i}, 10, 0.5)
        local e = q and P.surface.create_entity{name = name, position = q, force = 'enemy'}
        if e then e.commandable.set_command{type = defines.command.attack, target = P.character, distraction = defines.distraction.none} sent = sent + 1 end end return sent`);
    console.log('sent', n, JSON.stringify(me));
  });
  assert.equal(sent, WAVES.length);
  assert.ok(r.health > 0 && (r.cleared || r.fromStart <= 4), JSON.stringify(r));
});

test('clear_nest tool: 2 spawners and a small worm 100 tiles away, within 150 s', when('small'), async () => {
  const at = await setup(truth, 2, 1, 6, 120, { distance: 100 });
  await alone(at);
  await kitUp({ armour: 'light-armor' });
  await new Promise((r) => setTimeout(r, 1500));
  const r = await play(at, 240);
  assert.equal(r.cleared, true, r.reason);
  assert.ok(r.seconds <= 150 && r.fromStart <= 4, JSON.stringify(r));
});

/** Run only when named, one run a process: at NEST_EVOLUTION a nest of NEST_SIZE with spitter spawners and the biters its spawners make.
 *  NEST_SEEN=1: a big biter was on the screen before, so it must not set out. */
test('clear_nest tool measured: a nest at a late evolution', { timeout: 700_000, skip: !only?.includes('strong') }, async () => {
  const size = process.env.NEST_SIZE ?? 'small', evolution = Number(process.env.NEST_EVOLUTION ?? 0.6), before = process.env.NEST_SEEN === '1';
  const at = await setup(truth, 0, 0, 20, 700, { distance: size === 'grown' ? 150 : 100, biters: 0 });
  await alone(at);
  await kitUp({ armour: 'heavy-armor', evolution, research: Number(process.env.NEST_RESEARCH ?? 2), piercing: 400 });
  const small: [string, number, number][] = [['spitter-spawner', 4, -4], ['biter-spawner', 4, 5], ['small-worm-turret', -3, 0]];
  const grown: [string, number, number][] = [['spitter-spawner', 10, 0], ['spitter-spawner', 0, 10], ['biter-spawner', 10, 9], ['medium-worm-turret', -6, 4], ['small-worm-turret', -3, 12], ['small-worm-turret', -3, -10]];
  await putThere(at, size === 'big' ? [...small, ['big-worm-turret', -5, -8], ['big-worm-turret', -5, 9]] : small);
  const units = () => truth(`local out = {} for _, e in ipairs(P.surface.find_entities_filtered{position = {${at.x}, ${at.y}}, radius = 60, force = 'enemy', type = 'unit'}) do out[e.name] = (out[e.name] or 0) + 1 end return out`);
  await until(async () => Object.values(await units() as Record<string, number>).reduce((a, b) => a + b, 0) >= 8, 180_000);
  await truth(`P.force.chart(P.surface, {{${at.x} - 40, ${at.y} - 40}, {${at.x} + 40, ${at.y} + 40}}) return true`);
  await new Promise((r) => setTimeout(r, 1500));
  if (size === 'grown') {
    assert.equal((await nestTool().run(hands, { ...at, max_seconds: 420, dry_run: true }) as any).ok, true); // an earlier look at the map
    await until(async () => !(await inSight(p.bridge, p.name, [at]))[0], 120_000);
    await putThere(at, grown);
    await new Promise((r) => setTimeout(r, 30_000));
  }
  if (before) await truth(`local e = P.surface.create_entity{name = 'big-biter', position = {P.position.x - 25, P.position.y}, force = 'enemy'}
    e.commandable.set_command{type = defines.command.stop, distraction = defines.distraction.none} return true`);
  await new Promise((r) => setTimeout(r, 1500));
  const first = await nestTool().run(hands, { ...at, max_seconds: 420, dry_run: true }) as any;
  if (before) await truth(`for _, e in ipairs(P.surface.find_entities_filtered{name = 'big-biter', position = P.position, radius = 40}) do e.destroy() end return true`);
  console.log('strong', JSON.stringify({ size, evolution, before, units: await units(), advice: String(first.advice ?? first.reason).slice(0, 90), lacking: first.lacking }));
  const r = await play(at, 420);
  assert.ok(r.health > 0, JSON.stringify(r));
  if (before) { assert.match(String(first.advice), /^do not: too strong: big-biter/); assert.match(r.reason, /^not started: too strong/); assert.equal(r.fromStart, 0); }
  if (evolution <= 0.3) assert.ok(r.cleared && r.seconds <= 160, JSON.stringify(r));
});

/** Measured, run only when named: 5 spawners, 2 medium and 4 small worms, 40 units. */
test('clear_nest tool measured: two medium worms', { timeout: 700_000, skip: !only?.includes('medium') }, async () => {
  const at = await setup(truth, 0, 0, 20, 500, { distance: 100, biters: 0 });
  await alone(at);
  await kitUp({ armour: 'heavy-armor', evolution: 0.39, research: Number(process.env.NEST_RESEARCH ?? 2), piercing: 400 });
  await putThere(at, [['spitter-spawner', 6, -9], ['spitter-spawner', 9, 1], ['spitter-spawner', 14, 6], ['spitter-spawner', 6, 9], ['biter-spawner', 13, -3], ['medium-worm-turret', -3, 0], ['medium-worm-turret', 3, 12], ['small-worm-turret', -4, -8], ['small-worm-turret', 0, 6], ['small-worm-turret', 10, -13], ['small-worm-turret', 17, 0],
    ...UNITS.concat(UNITS.slice(0, 10)).map(([, x, y], i) => [i % 4 === 0 ? 'medium-biter' : i % 4 === 1 ? 'small-spitter' : 'small-biter', x, y] as [string, number, number])]);
  await new Promise((r) => setTimeout(r, 1500));
  const r = await play(at, 420);
  assert.ok(r.health > 0, JSON.stringify(r));
});

async function until(ok: () => Promise<boolean>, ms: number) {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 500))) if (await ok()) return;
  throw new Error('did not come');
}
