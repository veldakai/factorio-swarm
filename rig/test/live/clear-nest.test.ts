// Live: clear_nest destroys a nest of spawners and small worms by turret creep, comes home, picks the turrets up.
import '../../src/live-guard.ts';
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { connect } from './fixture.ts';
import { clean, setup } from './nest-fixture.ts';
import { clearNest, readScreen, type Nest } from '../../src/routines/clear-nest.ts';
import { readThreats } from '../../src/threats.ts';

const { p, rcon, truth } = await connect();
after(async () => { await p.releaseAll().catch(() => {}); await clean(truth).catch(() => {}); p.close(); rcon.close(); });

const left = () => truth(`return {P.surface.count_entities_filtered{position = P.position, radius = 160, force = 'enemy', type = {'unit-spawner', 'turret'}}, P.character and P.character.health or 0}`);
async function charted(at: { x: number; y: number }): Promise<Nest[]> {
  await new Promise((r) => setTimeout(r, 1500));
  return (await readThreats(p.bridge, p.name, { left_top: { x: at.x - 40, y: at.y - 40 }, right_bottom: { x: at.x + 40, y: at.y + 40 } })).nests;
}
async function run(spawners: number, worms: number, opts: { turrets?: number; ammo?: number; signal?: AbortSignal } = {}) {
  const at = await setup(truth, spawners, worms, opts.turrets, opts.ammo);
  const t0 = Date.now();
  const sampler = setInterval(() => { if (process.env.NEST_TRACE) void truth(`local c = P.character if not c then return 'dead' end local near = {} for _, e in ipairs(P.surface.find_entities_filtered{position = P.position, radius = 30, force = 'enemy'}) do near[#near+1] = e.name .. ':' .. math.floor(((e.position.x - P.position.x)^2 + (e.position.y - P.position.y)^2)^0.5) end return {math.floor(P.position.x), math.floor(P.position.y), math.floor(c.health), table.concat(near, ' ')}`).then((v) => console.log(((Date.now() - t0) / 1000).toFixed(1), 'truth', JSON.stringify(v))).catch(() => {}); }, 700);
  const r = await clearNest(p, { target: at, charted: await charted(at), maxSeconds: 240, ...(process.env.NEST_TRACE ? { note: (l: string) => console.log(((Date.now() - t0) / 1000).toFixed(1), l) } : {}), ...(opts.signal ? { signal: opts.signal } : {}) });
  clearInterval(sampler);
  const [nestsLeft, health] = await left();
  console.log(`run ${spawners}sp ${worms}w`, JSON.stringify({ ...r, seconds: Math.round((Date.now() - t0) / 1000), truthLeft: nestsLeft, truthHealth: health }));
  assert.equal(await truth(`return P.shooting_state.state == defines.shooting.not_shooting`), true);
  assert.equal(await truth(`return not P.cursor_stack.valid_for_read`), true);
  return { r, nestsLeft, health };
}
const only = process.env.NEST_CASES?.split(',');
const when = (name: string) => ({ timeout: 300_000, skip: only && !only.includes(name) });

test('clear_nest: 2 spawners and 3 small worms', when('small'), async () => {
  const { r, nestsLeft, health } = await run(2, 3);
  assert.equal(r.cleared, true, r.reason);
  assert.equal(nestsLeft, 0);
  assert.ok(health > 0);
  assert.ok(r.turrets_back >= 4, `turrets back ${r.turrets_back}`);
});
test('clear_nest: 2 spawners and 2 small worms', when('two'), async () => {
  const { r, nestsLeft } = await run(2, 2);
  assert.equal(r.cleared, true, r.reason);
  assert.equal(nestsLeft, 0);
});
test('clear_nest: too few parts, nothing is done', when('few'), async () => {
  const { r, nestsLeft } = await run(2, 3, { turrets: 2, ammo: 20 });
  assert.equal(r.cleared, false);
  assert.match(r.reason, /gun-turret.*firearm-magazine/);
  assert.equal(nestsLeft, 5);
});
test('clear_nest: a nest that is too big is left alone', when('big'), async () => {
  for (const [spawners, worms] of [[6, 3], [7, 1]] as const) {
    const { r, nestsLeft, health } = await run(spawners, worms);
    assert.match(r.reason, /too big/);
    assert.deepEqual([nestsLeft, health], [spawners + worms, 250]);
  }
});
/** Ground for an enemy put outside the fixture's own patch, then the enemy. */
const putFar = (name: string, x: number, y: number) => truth(`local s = P.surface local x, y = ${x}, ${y}
  s.request_to_generate_chunks({x, y}, 2) s.force_generate_chunk_requests()
  for _, e in ipairs(s.find_entities_filtered{area = {{x - 8, y - 8}, {x + 8, y + 8}}, type = {'tree', 'simple-entity', 'cliff'}}) do e.destroy() end
  local tiles = {} for dx = -5, 5 do for dy = -5, 5 do tiles[#tiles+1] = {name = 'grass-1', position = {x + dx, y + dy}} end end
  s.set_tiles(tiles)
  P.force.chart(s, {{x - 40, y - 40}, {x + 40, y + 40}})
  local e = s.create_entity{name = '${name}', position = {x, y}, force = 'enemy'}
  return {x = e.position.x, y = e.position.y}`);
const me = () => truth(`return {x = P.position.x, y = P.position.y, hp = P.character and P.character.health or 0}`);
const apart = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);

test('clear_nest: a medium worm north of the approach is kept clear of and refused', when('medium'), async () => {
  const at = await setup(truth, 2, 1);
  const worm = await putFar('medium-worm-turret', at.x - 5, at.y - 30);
  const nests = await charted(at);
  assert.equal(nests.length, 4, 'the chart shows all four');
  const start = await me();
  let nearest = 999, nearestTurret = 999, minHealth = 999, view: { half: number; mode: string } | undefined, sampling = true;
  const sampling_ = (async () => {
    while (sampling) {
      const v = await truth(`local t = 999 for _, e in ipairs(P.surface.find_entities_filtered{name = 'gun-turret', position = P.position, radius = 200}) do t = math.min(t, ((e.position.x - ${worm.x})^2 + (e.position.y - ${worm.y})^2)^0.5) end
        return {P.position.x, P.position.y, P.character and P.character.health or 0, t, P.render_mode == defines.render_mode.game}`);
      nearest = Math.min(nearest, apart({ x: v[0], y: v[1] }, worm));
      minHealth = Math.min(minHealth, v[2]);
      nearestTurret = Math.min(nearestTurret, v[3]);
      await new Promise((z) => setTimeout(z, 150));
    }
  })();
  const r = await clearNest(p, { target: at, charted: nests, maxSeconds: 240, screen: async () => {
    const s = await readScreen(p.bridge, p.name);
    const half = (s.box.y2 - s.box.y1) / 2;
    if (!view || half > view.half) view = { half, mode: (await p.view()).render_mode };
    return s;
  } });
  sampling = false;
  await sampling_;
  const end = await me();
  console.log('run medium', JSON.stringify({ reason: r.reason, nearestToWorm: nearest, nearestTurret, minHealth, fromStart: apart(end, start), view }));
  assert.equal(r.cleared, false);
  assert.match(r.reason, /medium-worm-turret there and you lack/);
  assert.ok(nearest > 30, `came within ${nearest} of the medium worm`);
  assert.ok(nearestTurret > 30, `built ${nearestTurret} from the medium worm`);
  assert.ok(end.hp > 0 && apart(end, start) <= 12 && apart(end, at) >= 58, 'alive and back at 60 tiles from the nest (it starts at 55)');
  assert.ok(view && view.half >= 32.5 && view.mode === 'game', JSON.stringify(view));
});

test('clear_nest: biters that follow home are shot', when('follow'), async () => {
  const at = await setup(truth, 2, 3);
  const start = await me();
  let spawned = 0, watching = true;
  const watcher = (async () => {
    while (watching && !spawned) {
      // Every nest dead and the body on its last stretch west: biters appear behind it and attack.
      spawned = await truth(`if P.surface.count_entities_filtered{position = P.position, radius = 160, force = 'enemy', type = {'unit-spawner', 'turret'}} > 0 then return 0 end
        if P.position.x > ${at.x - 40} or not P.walking_state.walking or P.walking_state.direction ~= defines.direction.west and P.walking_state.direction ~= defines.direction.northwest and P.walking_state.direction ~= defines.direction.southwest then return 0 end
        local n = 0 for i = -3, 4 do local e = P.surface.create_entity{name = 'small-biter', position = {P.position.x + 16, P.position.y + i}, force = 'enemy'}
          if e then e.commandable.set_command{type = defines.command.attack, target = P.character} n = n + 1 end end
        return n`);
      await new Promise((z) => setTimeout(z, 100));
    }
  })();
  const r = await clearNest(p, { target: at, charted: await charted(at), maxSeconds: 240 });
  watching = false;
  await watcher;
  const end = await me();
  const alive = await truth(`return P.surface.count_entities_filtered{position = P.position, radius = 80, force = 'enemy', type = 'unit'}`);
  console.log('run follow', JSON.stringify({ reason: r.reason, spawned, alive, health: end.hp, fromStart: apart(end, start) }));
  assert.ok(spawned >= 4, `only ${spawned} followed`);
  assert.equal(r.cleared, true, r.reason);
  assert.equal(alive, 0, 'biters left alive');
  assert.ok(end.hp > 0 && apart(end, start) <= 6, 'alive and home');
  assert.equal(await truth(`return P.shooting_state.state == defines.shooting.not_shooting`), true);
});

test('clear_nest: a stop in the middle leaves no key held', when('stop'), async () => {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(new Error('chat')), 15_000);
  const { r } = await run(2, 3, { signal: stop.signal });
  clearTimeout(timer);
  assert.equal(r.cleared, false);
  assert.match(r.reason, /stopped/);
});

/** Measurements, run only when named: a large nest with a crowd round it (90 spread towards home, a base group behind the body), and the old one with 45. */
for (const [name, opts] of [['crowd', { distance: 80, spread: 40, biters: 90, medium: 6, base: 8 }], ['forty-five', { distance: 55, biters: 45, medium: 3 }]] as const) {
  test(`clear_nest measured: ${name}`, { timeout: 600_000, skip: !only?.includes(name) }, async () => {
    const at = await setup(truth, 5, 3, 14, 500, { ...opts, research: true, evolution: 0.15 });
    await new Promise((r) => setTimeout(r, 1500));
    const seen = await readThreats(p.bridge, p.name, { left_top: { x: at.x - 120, y: at.y - 120 }, right_bottom: { x: at.x + 120, y: at.y + 120 } });
    const t0 = Date.now();
    let low = 250, sampling = true;
    const sampler = (async () => {
      while (sampling) {
        const v = await truth(`local c = P.character if not c then return {0} end local n, near = 0, 999 for _, e in ipairs(P.surface.find_entities_filtered{position = P.position, radius = 30, force = 'enemy', type = 'unit'}) do n = n + 1 near = math.min(near, ((e.position.x - P.position.x)^2 + (e.position.y - P.position.y)^2)^0.5) end return {c.health, math.floor(P.position.x), math.floor(P.position.y), n, math.floor(near)}`);
        low = Math.min(low, v[0]);
        if (process.env.NEST_TRACE) console.log(((Date.now() - t0) / 1000).toFixed(1), 'truth', JSON.stringify(v));
        await new Promise((r) => setTimeout(r, 500));
      }
    })();
    const r = await clearNest(p, { target: at, charted: seen.nests, own: seen.turrets, maxSeconds: 420, ...(process.env.NEST_TRACE ? { note: (l: string) => console.log(((Date.now() - t0) / 1000).toFixed(1), l.slice(0, 90)) } : {}) });
    const seconds = Math.round((Date.now() - t0) / 1000);
    sampling = false;
    await sampler;
    const [nestsLeft, health] = await left();
    console.log(`measured ${name}`, JSON.stringify({ cleared: r.cleared, seconds, turretsLost: r.turrets_lost, turretsBack: r.turrets_back, standing: r.left_standing.length, magazinesUsed: 500 - r.magazines_left, low: Math.round(low), health, nestsLeft, reason: r.reason }));
    assert.equal(r.cleared, true, r.reason);
  });
}

/** The lab layout with a medium worm, as offsets from the body: the nest lies south, 40 units stand round it. */
const LAB: [string, number, number][] = [
  ['small-worm-turret', 15, 77], ['small-worm-turret', 26, 87], ['small-worm-turret', 15, 90], ['medium-worm-turret', 13, 86],
  ['spitter-spawner', 26, 77], ['spitter-spawner', 8, 86], ['spitter-spawner', 28, 91], ['spitter-spawner', 16, 94], ['biter-spawner', 22, 90],
];
test('clear_nest measured: medium', { timeout: 600_000, skip: !only?.includes('medium-lab') }, async () => {
  const [turrets, piercing, firearm] = (process.env.NEST_BAG ?? '20,400,500').split(',').map(Number) as [number, number, number];
  const at = await setup(truth, 0, 0, turrets, firearm, { biters: 0, evolution: 0.39 });
  await clean(truth);
  const from = await me();
  const start = { x: Math.round(from.x), y: Math.round(from.y) };
  await truth(`for _, n in ipairs{'gun-turret', 'military', 'military-2', 'heavy-armor', 'physical-projectile-damage-1', 'physical-projectile-damage-2', 'weapon-shooting-speed-1', 'weapon-shooting-speed-2'} do P.force.technologies[n].researched = true end
    local s, x, y = P.surface, ${start.x}, ${start.y}
    s.request_to_generate_chunks({x + 16, y + 60}, 5) s.force_generate_chunk_requests()
    for _, e in ipairs(s.find_entities_filtered{area = {{x - 50, y - 20}, {x + 80, y + 140}}, type = {'tree', 'simple-entity', 'cliff', 'unit', 'turret', 'unit-spawner', 'ammo-turret', 'corpse'}}) do e.destroy() end
    local tiles = {} for dx = -30, 60 do for dy = -10, 120 do tiles[#tiles+1] = {name = 'grass-1', position = {x + dx, y + dy}} end end
    s.set_tiles(tiles)
    P.force.chart(s, {{x - 100, y - 64}, {x + 120, y + 160}})
    local c = P.character
    c.get_inventory(defines.inventory.character_armor)[1].set_stack{name = 'heavy-armor', count = 1}
    c.health = c.max_health
    if ${piercing} > 0 then P.insert{name = 'piercing-rounds-magazine', count = ${piercing}} end
    for _, v in ipairs{${LAB.map(([n, dx, dy]) => `{'${n}', ${dx}, ${dy}}`).join(', ')}} do s.create_entity{name = v[1], position = {x + v[2], y + v[3]}, force = 'enemy'} end
    for i = 1, 40 do
      local a, r = i * 2.4, 4 + (i % 10)
      local name = i % 4 == 0 and 'medium-biter' or i % 4 == 1 and 'small-spitter' or 'small-biter'
      local q = s.find_non_colliding_position(name, {x + 19 + math.cos(a) * r, y + 85 + math.sin(a) * r}, 12, 0.5)
      if q then s.create_entity{name = name, position = q, force = 'enemy'} end
    end return true`);
  const target = { x: start.x + 19, y: start.y + 85 };
  await new Promise((r) => setTimeout(r, 2000));
  const nests = (await readThreats(p.bridge, p.name, { left_top: { x: target.x - 70, y: target.y - 70 }, right_bottom: { x: target.x + 70, y: target.y + 70 } })).nests;
  const t0 = Date.now();
  let low = 999, sampling = true;
  const sampler = (async () => {
    while (sampling) {
      low = Math.min(low, await truth(`return P.character and P.character.health or 0`));
      await new Promise((r) => setTimeout(r, 400));
    }
  })();
  const r = await clearNest(p, { target, charted: nests, maxSeconds: 420, ...(process.env.NEST_TRACE ? { note: (l: string) => console.log(((Date.now() - t0) / 1000).toFixed(1), l.slice(0, 120)) } : {}) });
  sampling = false;
  await sampler;
  const left_ = await truth(`local out = {} for _, e in ipairs(P.surface.find_entities_filtered{position = {${target.x}, ${target.y}}, radius = 60, force = 'enemy', type = {'unit-spawner', 'turret'}}) do out[#out+1] = e.name end return {table.concat(out, ' '), P.character and P.character.health or 0}`);
  console.log('measured medium', JSON.stringify({ cleared: r.cleared, seconds: Math.round((Date.now() - t0) / 1000), lost: r.turrets_lost, back: r.turrets_back, standing: r.left_standing.length, magazines: r.magazines_left, low: Math.round(low), health: left_[1], left: left_[0], reason: r.reason }));
  assert.equal(r.cleared, true, r.reason);
});

/** A pocket like the one at a power plant: boilers north and south, inserters on the side of the nest, open behind. */
const pocket = () => truth(`local s, x, y = P.surface, math.floor(P.position.x), math.floor(P.position.y)
  for _, e in ipairs(s.find_entities_filtered{area = {{x - 8, y - 6}, {x + 8, y + 6}}}) do if e.type ~= 'character' then e.destroy() end end
  for dx = -6, 3, 3 do for _, dy in ipairs{-3, 3} do s.create_entity{name = 'boiler', position = {x + dx + 1.5, y + dy}, direction = defines.direction.north, force = P.force} end end
  for dy = -3, 3 do s.create_entity{name = 'inserter', position = {x + 4.5, y + dy + 0.5}, force = P.force} s.create_entity{name = 'transport-belt', position = {x + 3.5, y + dy + 0.5}, force = P.force} end
  return true`);

test('clear_nest: walled in by boilers and inserters, a lake between, the nest 150 tiles away', when('far'), async () => {
  const at = await setup(truth, 2, 0, 6, 120, { distance: 150, biters: 0 });
  await pocket();
  await truth(`for _, e in ipairs(P.surface.find_entities_filtered{position = {${at.x}, ${at.y}}, radius = 250, force = 'enemy'}) do
      if (e.position.x - ${at.x})^2 + (e.position.y - ${at.y})^2 > 400 then e.destroy() end end return true`);
  await truth(`local x, y = math.floor(P.position.x), math.floor(P.position.y)
    local tiles = {} for dx = 70, 82 do for dy = -20, 20 do tiles[#tiles+1] = {name = 'water', position = {x + dx, y + dy}} end end
    P.surface.set_tiles(tiles) return true`);
  const t0 = Date.now(), from = await me(), notes: string[] = [];
  const r = await clearNest(p, { target: at, charted: await charted(at), maxSeconds: 240, note: (l) => notes.push(`${((Date.now() - t0) / 1000).toFixed(1)} ${l}`) });
  const [nestsLeft, health] = await left();
  console.log(notes.slice(0, 6).join('\n'));
  console.log('far', JSON.stringify({ ...r, seconds: Math.round((Date.now() - t0) / 1000), truthLeft: nestsLeft, truthHealth: health, walked: Math.round(apart(from, await me())) }));
  await truth(`for _, e in ipairs(P.surface.find_entities_filtered{position = P.position, radius = 220, name = {'boiler', 'inserter', 'transport-belt'}}) do e.destroy() end return true`);
  assert.equal(r.cleared, true, r.reason);
});

/** Small biters 40 tiles north of the body, sent at it. */
const send = (n: number) => truth(`local sent = 0 for i = 1, ${n} do
    local at = P.surface.find_non_colliding_position('small-biter', {P.position.x + 2 * i, P.position.y - 40}, 20, 1)
    local e = at and P.surface.create_entity{name = 'small-biter', position = at, force = 'enemy'}
    if e then e.commandable.set_command{type = defines.command.attack, target = P.character} sent = sent + 1 end end return sent`);

test('clear_nest: a nest 200 tiles away behind a lake, biters sent on the way out and on the way home', when('lake'), async () => {
  const at = await setup(truth, 2, 1, 8, 200, { distance: 200, biters: 0 });
  await truth(`local s, x, y = P.surface, math.floor(P.position.x), math.floor(P.position.y)
    s.request_to_generate_chunks({x + 100, y}, 6) s.force_generate_chunk_requests()
    for _, e in ipairs(s.find_entities_filtered{area = {{x - 100, y - 200}, {x + 300, y + 200}}, force = 'enemy'}) do
      if (e.position.x - ${at.x})^2 + (e.position.y - ${at.y})^2 > 400 then e.destroy() end end
    local tiles = {} for dx = 70, 90 do for dy = -60, 60 do tiles[#tiles+1] = {name = 'water', position = {x + dx, y + dy}} end end
    s.set_tiles(tiles)
    P.force.chart(s, {{x - 60, y - 130}, {x + 260, y + 130}}) return true`);
  const nests = await charted(at), from = await me(), t0 = Date.now(), notes: string[] = [];
  const sent = { out: 0, home: 0 }, near: (number | undefined)[] = [], stood: (number | undefined)[] = [];
  let watching = true, low = 999;
  const watcher = (async () => {
    while (watching) {
      const [x, y, hp, walking, close, alive] = await truth(`local n = 999 for _, e in ipairs(P.surface.find_entities_filtered{position = P.position, radius = 45, force = 'enemy', type = 'unit'}) do n = math.min(n, ((e.position.x - P.position.x)^2 + (e.position.y - P.position.y)^2)^0.5) end
        return {P.position.x, P.position.y, P.character and P.character.health or 0, P.walking_state.walking, n, P.surface.count_entities_filtered{position = {${at.x}, ${at.y}}, radius = 40, force = 'enemy', type = {'unit-spawner', 'turret'}}}`);
      const t = Date.now(), k = sent.home ? 1 : 0;
      low = Math.min(low, hp);
      if (!sent.out && apart({ x, y }, from) > 40) sent.out = await send(5);
      if (!sent.home && sent.out && !alive && apart({ x, y }, from) < 150) sent.home = await send(5);
      if ((k ? sent.home : sent.out) && close <= 20) near[k] ??= t;
      if (near[k] && !walking) stood[k] ??= t;
      if (process.env.NEST_TRACE) console.log(((t - t0) / 1000).toFixed(1), 'truth', Math.round(x - from.x), Math.round(y - from.y), Math.round(hp), walking, Math.round(close), alive);
      await new Promise((z) => setTimeout(z, 150));
    }
  })();
  const r = await clearNest(p, { target: at, charted: nests, maxSeconds: 300, note: (l) => { notes.push(`${((Date.now() - t0) / 1000).toFixed(1)} ${l}`); if (process.env.NEST_TRACE) console.log(notes.at(-1)); } });
  const seconds = Math.round((Date.now() - t0) / 1000);
  watching = false;
  await watcher;
  const end = await me(), answered = near.map((n, i) => (stood[i] ?? Infinity) - n!);
  console.log('run lake', JSON.stringify({ ...r, seconds, sent, answered, low: Math.round(low), fromStart: apart(end, from) }));
  assert.equal(r.cleared, true, r.reason);
  assert.ok(sent.out >= 3 && sent.home >= 3, JSON.stringify(sent));
  assert.ok(answered.length === 2 && answered.every((ms) => ms <= 2000), `stood after ${answered} ms`);
  assert.ok(end.hp > 0 && apart(end, from) <= 6, 'alive and home');
});
