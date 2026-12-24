// Live: who goes to an attack, with two real runs (alarm-agent.ts: run.ts with a coded player in the place of the model, no model calls).
// A base of 6 loaded turrets at 0, 0 and an outpost of 2 turrets OUT tiles east of it; the attacks are medium biters sent by RCON.
// The rules are in docs/team.md (Who goes to an attack). Prints a time line and one line of numbers per case.
// Needs a server and two clients of its own (the ground is laid anew): swarm server create alg --seed 90210 --map-gen-settings
// eval/maps/eval-gen.json --map-settings eval/maps/eval-settings.json --no-auto-pause; swarm server start alg; swarm client start alg1 --server alg; alg2 too.
// FSWARM_LIVE=1 node --test agent/test/live/alarm-rules.test.ts (one case: --test-name-pattern=hold). FSWARM_ALARM_SERVER and
// FSWARM_ALARM_CLIENTS name others. Skips when they are not there.
import '../../../rig/src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { fork, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Rcon } from '../../../rig/src/rcon.ts';
import { RUNTIME } from '../../../rig/src/paths.ts';
import { sockPath } from '../../../rig/src/client.ts';

const SERVER = process.env.FSWARM_ALARM_SERVER ?? 'alg', AGENTS = (process.env.FSWARM_ALARM_CLIENTS ?? 'alg1,alg2').split(',');
const infoFile = path.join(RUNTIME, 'servers', SERVER, 'server.json');
const have = fs.existsSync(infoFile) && AGENTS.every((n) => fs.existsSync(sockPath(n)));
const skip = have ? false : `needs the server ${SERVER} and the clients ${AGENTS.join(', ')} (see the header of this file)`;
const OUT = 180, A = AGENTS[0]!, B = AGENTS[1]!;
type Pos = { x: number; y: number };
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
const HOME: Pos = { x: 0, y: 0 }, POST: Pos = { x: OUT, y: 0 };
// a client in the background profile sees 13 tiles to each side and 7 up and down: all that has to be known of a place stands in that
const HOME_TURRETS = [[6, -3], [9, -3], [6, 0], [9, 0], [6, 3], [9, 3]].map(([x, y]) => ({ x: x!, y: y! })), POST_TURRETS = [{ x: OUT, y: -3 }, { x: OUT, y: 3 }];
const WORKS = [...[-4.5, 0.5, 4.5].map((y) => ({ name: 'assembling-machine-1', x: -5.5, y })), ...[-4.5, 0.5, 4.5].map((y) => ({ name: 'electric-mining-drill', x: OUT - 5.5, y }))];

let rcon: Rcon;
/** Server-side Lua (fixtures and ground truth); S is the surface. */
async function truth(lua: string): Promise<any> {
  for (let i = 0; ; i++) {
    const out = await rcon.lua(`local S = game.surfaces[1] rcon.print(helpers.table_to_json({(function() ${lua} end)()}))`);
    try { return JSON.parse(out)[0]; } catch { if (i >= 2) throw new Error('rcon: ' + out); await sleep(500); }
  }
}
const list = <T>(v: unknown): T[] => (Array.isArray(v) ? v as T[] : Object.values((v ?? {}) as Record<string, T>)); // an empty Lua table arrives as {}
const names = `{${AGENTS.map((n) => `'${n}'`).join(', ')}}`;

const children = new Set<ChildProcess>();
const down = () => { for (const c of children) c.kill('SIGKILL'); };
process.on('exit', down);
for (const s of ['SIGINT', 'SIGTERM'] as const) process.once(s, () => { down(); process.exit(1); });

if (have) {
  const info = JSON.parse(fs.readFileSync(infoFile, 'utf8'));
  rcon = await Rcon.connect('127.0.0.1', info.rconPort, info.rconPassword);
  await truth('return true').catch(() => undefined); // a new game answers its first command with the warning about achievements
  // flat ground for both places and the way between, no nests anywhere near
  await truth(`S.request_to_generate_chunks({${OUT / 2}, 0}, 9) S.force_generate_chunk_requests() S.peaceful_mode = false S.no_enemies_mode = false
    game.map_settings.enemy_expansion.enabled = false game.map_settings.pollution.enabled = false S.always_day = true return true`);
  for (let x = -128; x < OUT + 128; x += 64) await truth(`local t = {} for x = ${x}, ${x + 63} do for y = -96, 95 do t[#t+1] = {name = 'grass-1', position = {x, y}} end end S.set_tiles(t)
    for _, e in ipairs(S.find_entities_filtered{area = {{${x}, -96}, {${x + 64}, 96}}, type = {'character', 'player-port'}, invert = true}) do e.destroy() end return true`);
  await truth(`for _, e in ipairs(S.find_entities_filtered{force = 'enemy'}) do e.destroy() end game.forces.player.chart(S, {{-128, -96}, {${OUT + 128}, 96}}) return true`);
}
after(async () => { down(); if (have) { await clean().catch(() => {}); rcon.close(); } });

const clean = () => truth(`for _, e in ipairs(S.find_entities_filtered{area = {{-128, -96}, {${OUT + 128}, 96}}, type = {'character'}, invert = true}) do e.destroy() end return true`);

type Note = { kind: string; at: number; agent: string; [k: string]: any };
type Body = Pos & { name: string; health: number; map: boolean; magazines: number };
type Sample = { t: number; bodies: Body[]; foes: number; foesHome: number; turrets: (Pos & { health: number; ammo: number })[]; works: number };
type World = {
  notes: Note[]; samples: Sample[]; events: Note[];
  /** Seconds since the biters came. */ since(at?: number): number;
  send(n: number, name: string, at: Pos, goal: Pos): Promise<void>; removeFoes(): Promise<void>;
  /** Waits until this holds, looked at every second; false: not within that many seconds. */ until(what: () => boolean, seconds: number): Promise<boolean>;
  last(): Sample; body(n: string): Body; calls(): { agent: string; s: number; kind: string }[]; say(line: string): void;
};

/** Both agents run at their posts and know the base, as they would having built it. */
async function world(title: string, o: { posts: [Pos, Pos]; magazines?: number; /** What is in the turrets. */ rounds?: 'firearm-magazine' | 'piercing-rounds-magazine' }, run: (w: World) => Promise<void>): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'alarm-')), bodies = AGENTS.map((n, i) => ({ n, post: o.posts[i]! }));
  await clean();
  await truth(`
    for _, t in ipairs({${[...HOME_TURRETS, ...POST_TURRETS].map((p) => `{${p.x}, ${p.y}}`).join(', ')}}) do S.create_entity{name = 'gun-turret', position = t, force = 'player'}.insert{name = '${o.rounds ?? 'firearm-magazine'}', count = 20} end
    for x = ${OUT - 8}, ${OUT - 4} do for y = -7, 6 do S.create_entity{name = 'iron-ore', position = {x + 0.5, y + 0.5}, amount = 5000} end end
    ${WORKS.map((w) => `S.create_entity{name = '${w.name}', position = {${w.x}, ${w.y}}, force = 'player'}`).join(' ')}
    return true`);
  for (const { n, post } of bodies) await truth(`local P = game.get_player('${n}')
    if not P.character then P.ticks_to_respawn = nil if not P.character then P.create_character() end end
    P.opened = nil P.clear_cursor() while P.crafting_queue_size > 0 do P.cancel_crafting{index = 1, count = P.crafting_queue[1].count} end
    local c = P.character
    for _, i in ipairs{defines.inventory.character_guns, defines.inventory.character_ammo, defines.inventory.character_armor} do c.get_inventory(i).clear() end P.get_main_inventory().clear()
    c.get_inventory(defines.inventory.character_guns)[1].set_stack{name = 'submachine-gun', count = 1}
    c.get_inventory(defines.inventory.character_ammo)[1].set_stack{name = 'firearm-magazine', count = 10}
    c.get_inventory(defines.inventory.character_armor)[1].set_stack{name = 'heavy-armor', count = 1}
    for name, count in pairs{['firearm-magazine'] = ${Math.max(1, (o.magazines ?? 200) - 10)}, ['repair-pack'] = 20, ['gun-turret'] = 4, ['electric-mining-drill'] = 4, ['assembling-machine-1'] = 4} do P.insert{name = name, count = count} end
    c.health = c.max_health P.teleport({${post.x}, ${post.y}}) return true`);
  const notes: Note[] = [], samples: Sample[] = [], kids = new Map<string, ChildProcess>();
  let t0 = Date.now(), on = true;
  const boardFile = path.join(dir, 'board', 'events.jsonl');
  const events = (): Note[] => (fs.existsSync(boardFile) ? fs.readFileSync(boardFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []).filter((e: Note) => /^attack/.test(e.kind));
  const say = (line: string) => console.log(`  ${((Date.now() - t0) / 1000).toFixed(0).padStart(4)} s  ${line}`);
  try {
    for (const { n, post } of bodies) {
      const c = fork(fileURLToPath(new URL('./alarm-agent.ts', import.meta.url)), [n, dir], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'], env: { ...process.env, FSWARM_ALARM_CLIENTS: AGENTS.join(',') } });
      children.add(c); kids.set(n, c);
      c.once('exit', () => children.delete(c));
      c.on('message', (m: Note) => {
        notes.push(m);
        if (m.kind === 'heard' && /attack|fight/i.test(m.text)) say(`${m.agent} hears: ${m.text.split('\n').filter((l: string) => /attack|fight/i.test(l)).join(' | ').slice(0, 330)}`);
        else if (m.kind === 'does' && !/^look_/.test(m.tool)) say(`${m.agent} does ${m.tool} ${JSON.stringify(m.input)}`);
        else if (m.kind === 'result' && !/^(look_|wait_)/.test(m.tool)) say(`${m.agent} ${m.tool}: ${JSON.stringify(m.result).slice(0, 420)}`);
        else if (/ended|failed/.test(m.kind)) say(`${m.agent} ${m.kind} ${JSON.stringify(m.lines ?? m.error).slice(0, 600)}`);
      });
      c.send({ post, turrets: [...HOME_TURRETS, ...POST_TURRETS] });
    }
    const done = (n: string, tool: string, k = 1) => notes.filter((m) => m.kind === 'result' && m.agent === n && m.tool === tool).length >= k;
    const wait = async (what: () => boolean, seconds: number) => { for (const end = Date.now() + seconds * 1000; !what();) { if (Date.now() > end) return false; await sleep(200); } return true; };
    // the first one looks at every turret and at what stands round it, at both places
    for (const [i, [at, turrets]] of ([[HOME, HOME_TURRETS], [POST, POST_TURRETS]] as const).entries()) {
      await truth(`game.get_player('${A}').teleport({${at.x + 2}, 0}) return true`);
      await sleep(500);
      kids.get(A)!.send({ do: [['look_around', { limit: 50, refresh: true }], ...turrets.map((t) => ['look_at', { name: 'gun-turret', x: t.x, y: t.y, refresh: true }])] });
      assert.ok(await wait(() => done(A, 'look_around', i + 1) && done(A, 'look_at', i ? 8 : 6), 60), `${title}: the looks before the attack were not made`);
    }
    await truth(`game.get_player('${A}').teleport({${o.posts[0].x}, ${o.posts[0].y}}) return true`);
    kids.get(B)!.send({ do: [['look_around', { limit: 50, refresh: true }]] });
    assert.ok(await wait(() => done(B, 'look_around'), 60), `${title}: ${B} does not run`);
    await sleep(3000); // both have said where they are
    const look = async () => {
      const s = await truth(`local out = {bodies = {}, turrets = {}}
        for _, n in ipairs(${names}) do local P = game.get_player(n) local c = P.character
          out.bodies[#out.bodies+1] = {name = n, x = P.physical_position.x, y = P.physical_position.y, health = c and c.health or 0, map = P.render_mode ~= defines.render_mode.game, magazines = c and P.get_item_count('firearm-magazine') or 0} end
        for _, e in ipairs(S.find_entities_filtered{name = 'gun-turret', force = 'player'}) do out.turrets[#out.turrets+1] = {x = e.position.x, y = e.position.y, health = e.get_health_ratio(), ammo = e.get_item_count('firearm-magazine') + e.get_item_count('piercing-rounds-magazine')} end
        out.foes = S.count_entities_filtered{force = 'enemy', type = 'unit'} out.foesHome = S.count_entities_filtered{force = 'enemy', type = 'unit', position = {0, 0}, radius = 60}
        out.works = S.count_entities_filtered{name = {'assembling-machine-1', 'electric-mining-drill'}}
        return out`);
      samples.push({ ...s, t: (Date.now() - t0) / 1000, bodies: list(s.bodies), turrets: list(s.turrets) });
    };
    await look();
    const watch = (async () => { while (on) { await look().catch(() => undefined); await sleep(700); } })();
    const w: World = {
      notes, samples, get events() { return events(); }, since: (at = Date.now()) => Math.round((at - t0) / 100) / 10, last: () => samples.at(-1)!, body: (n) => samples.at(-1)!.bodies.find((b) => b.name === n)!, say,
      until: (what, seconds) => wait(what, seconds),
      calls: () => events().filter((e) => e.agent && /answer|second|next/.test(e.kind)).map((e) => ({ agent: e.agent, s: Math.round((e.at - t0) / 100) / 10, kind: e.kind })),
      send: async (n, name, at, goal) => {
        t0 = Date.now(); notes.length = 0; samples.length = 0;
        await truth(`local g = S.create_unit_group{position = {${at.x}, ${at.y}}, force = 'enemy'}
          for i = 0, ${n - 1} do g.add_member(S.create_entity{name = '${name}', position = {${at.x} + (i % 5) * 1.5, ${at.y} + math.floor(i / 5) * 1.5}, force = 'enemy'}) end
          g.set_command{type = defines.command.attack_area, destination = {${goal.x}, ${goal.y}}, radius = 14, distraction = defines.distraction.by_anything} return true`);
        await look();
        say(`${title}: ${n} ${name} at ${at.x}, ${at.y}`);
      },
      removeFoes: async () => { await truth(`for _, e in ipairs(S.find_entities_filtered{force = 'enemy'}) do e.destroy() end return true`); say(`the enemies are taken away: ${samples.at(-1)!.bodies.map((b) => `${b.name} is ${Math.round(b.x)}, ${Math.round(b.y)}`).join('; ')}`); },
    };
    try { await run(w); } finally {
      on = false; await watch;
      const s = samples.at(-1)!;
      say(`${title} ends: calls ${JSON.stringify(w.calls())}, ${s.foes} enemies, turrets ${s.turrets.map((t) => `${t.x},${t.y}: ${Math.round(t.health * 100)} % ${t.ammo}`).join('; ')}, machines ${s.works}; ${s.bodies.map((b) => `${b.name} ${Math.round(b.x)},${Math.round(b.y)} health ${Math.round(b.health)}`).join('; ')}; board ${JSON.stringify(events().map((e) => [e.kind.replace('attack_', ''), e.agent, Math.round((e.at - t0) / 1000)]))}`);
      if (process.env.FSWARM_ALARM_KEEP) fs.writeFileSync(path.join(process.env.FSWARM_ALARM_KEEP, `${title.replace(/\W+/g, '-')}-${Date.now()}.json`), JSON.stringify({ notes, samples, events: events() }));
    }
  } finally {
    on = false;
    for (const c of kids.values()) c.send({ stop: true }, () => undefined);
    for (const end = Date.now() + 12_000; [...kids.values()].some((c) => children.has(c)) && Date.now() < end;) await sleep(200);
    for (const c of kids.values()) c.kill('SIGKILL');
    await truth(`for _, e in ipairs(S.find_entities_filtered{force = 'enemy'}) do e.destroy() end return true`).catch(() => undefined);
    fs.rmSync(dir, { recursive: true, force: true });
    await sleep(Number(process.env.FSWARM_ALARM_REST_MS ?? 32_000)); // the game lists what fell for 30 s: the next case would hear of it
  }
}

/** Did this agent have the map open while it was away from its post? */
const looked = (w: World, n: string, from: Pos) => w.samples.some((s) => s.bodies.some((b) => b.name === n && b.map && dist(b, from) > 5));
const went = (w: World, n: string, from: Pos) => Math.max(...w.samples.map((s) => dist(s.bodies.find((b) => b.name === n)!, from)));

const NEAR: [Pos, Pos] = [{ x: -70, y: 0 }, { x: -70, y: 40 }], BASE: [Pos, Pos] = [{ x: 0, y: 0 }, { x: -20, y: 0 }];

// With plain magazines 8 medium biters fell 2 and 3 of these 6 turrets (two runs): that is no place that holds.
test('a: 8 medium biters at the 6 turrets that hold: nobody goes', { skip, timeout: 240_000 }, () => world('hold', { posts: NEAR, rounds: 'piercing-rounds-magazine' }, async (w) => {
  await w.send(8, 'medium-biter', { x: 45, y: 0 }, HOME);
  assert.ok(await w.until(() => w.last().foes === 0, 90), 'the turrets did not kill them');
  await sleep(15_000);
  w.say(`away from their posts: ${A} ${Math.round(went(w, A, NEAR[0]))}, ${B} ${Math.round(went(w, B, NEAR[1]))} tiles`);
  assert.deepEqual(w.calls(), []);
  assert.equal(w.last().turrets.length, 8);
}));

test('b: 25 medium biters at the outpost: one goes, the second when it falls back, and one round afterwards', { skip, timeout: 420_000 }, () => world('outpost', { posts: BASE }, async (w) => {
  await w.send(25, 'medium-biter', { x: OUT + 40, y: 0 }, POST);
  assert.ok(await w.until(() => w.calls().length > 0, 40), 'nobody was called');
  const first = w.calls()[0]!.agent, other = AGENTS.find((n) => n !== first)!;
  const back = () => w.notes.find((m) => m.kind === 'result' && m.agent === first && m.tool === 'fight');
  assert.ok(await w.until(() => !!back(), 120), 'the first fight did not end');
  const second = await w.until(() => w.calls().some((c) => c.agent === other), 45);
  w.say(`first ${JSON.stringify(w.calls()[0])}, back after ${w.since(back()!.at)} s, second ${JSON.stringify(w.calls().find((c) => c.agent === other))}`);
  await w.until(() => dist(w.body(other), POST) < 60, 45);
  await sleep(10_000);
  await w.removeFoes(); // as if they had died: what the two do about 25 is not asked here
  const whole = () => w.last().turrets.filter((t) => dist(t, POST) < 20 && t.health > 0.99).length === 2 && w.last().works === 6;
  const mended = await w.until(whole, 120);
  w.say(`whole again: ${mended} after ${w.since()} s; map open on the way: ${looked(w, first, BASE[AGENTS.indexOf(first)]!)}`);
  assert.ok(second, 'no second agent though the first fell back');
  assert.ok(mended, 'the outpost was not made whole');
}));

for (const [tiles, does, limit] of [[37, 'it turns back', 9.5], [108, 'it walks on to the place, then goes home', 12]] as const) test(`c: the enemies go when the agent is ${tiles} tiles on its way and nothing has fallen: ${does}`, { skip, timeout: 300_000 }, () => world(`gone ${tiles}`, { posts: BASE }, async (w) => {
  // the turrets are kept alive by the fixture: what falls is worth the round there, and nobody turns back
  let hold = true;
  const holding = (async () => { while (hold) { await truth(`for _, e in ipairs(S.find_entities_filtered{name = 'gun-turret', position = {${OUT}, 0}, radius = 20}) do e.health = e.max_health * 0.8 end return true`).catch(() => undefined); await sleep(300); } })();
  try {
    await w.send(6, 'medium-biter', { x: OUT + 30, y: 0 }, POST);
    const walker = () => w.last().bodies.find((b) => dist(b, BASE[AGENTS.indexOf(b.name)]!) >= tiles);
    assert.ok(await w.until(() => !!walker(), 60), 'nobody went');
    const n = walker()!.name, from = BASE[AGENTS.indexOf(n)]!, goneAt = Date.now();
    await w.removeFoes(); hold = false;
    await w.until(() => w.notes.some((m) => m.kind === 'result' && m.agent === n && m.tool === 'fight'), 60);
    const turned = dist(w.body(n), from), s = Math.round((Date.now() - goneAt) / 100) / 10;
    w.say(`${n} turned ${Math.round(turned)} tiles from home, ${s} s after they went`);
    assert.ok(await w.until(() => dist(w.body(n), from) < 6, 60), 'it did not come home');
    // 37: 5 s without a hit say that they are dead, and it turns back on the way.
    // 108: it is there before that is told: the last 72 tiles at 9 tiles a second 8 s, 3 s there with no enemy on the screen (QUIET_MS of the fight), 1 s to spare.
    assert.ok(s <= limit, `it walked on for ${s} s`);
    if (tiles < 100) assert.ok(turned < OUT - 60, `it walked on for ${Math.round(turned - tiles)} tiles`);
  } finally { hold = false; await holding; }
}));

test('d: the first agent dies on the way: the second goes', { skip, timeout: 300_000 }, () => world('dies', { posts: BASE }, async (w) => {
  await w.send(10, 'medium-biter', { x: OUT + 30, y: 0 }, POST);
  const walker = () => w.last().bodies.find((b) => dist(b, BASE[AGENTS.indexOf(b.name)]!) >= 50);
  assert.ok(await w.until(() => !!walker(), 60), 'nobody went');
  const n = walker()!.name, other = AGENTS.find((m) => m !== n)!, from = BASE[AGENTS.indexOf(other)]!, diedAt = Date.now();
  await truth(`game.get_player('${n}').character.die() return true`);
  w.say(`${n} dies`);
  const s = () => Math.round((Date.now() - diedAt) / 100) / 10;
  const goes = await w.until(() => w.notes.some((m) => m.kind === 'does' && m.agent === other && m.tool === 'fight'), 90), told = s();
  await w.until(() => dist(w.body(other), from) > 20, 30);
  w.say(`${other} is called ${told} s after the death and 20 tiles on its way ${s()} s after it`);
  assert.ok(goes, 'no second agent');
  assert.ok(told <= 15, `called only after ${told} s`);
}));

test('e: both have 10 magazines and the turrets fall: somebody comes in the end', { skip, timeout: 400_000 }, () => world('unfit', { posts: BASE, magazines: 10 }, async (w) => {
  await w.send(8, 'medium-biter', { x: OUT + 30, y: 0 }, POST);
  assert.ok(await w.until(() => !w.last().turrets.some((t) => dist(t, POST) < 20), 90), 'the turrets did not fall');
  w.say('both turrets have fallen');
  await sleep(20_000);
  await w.removeFoes(); // biters that broke all there walk on
  const goneAt = Date.now(), there = () => w.last().bodies.find((b) => dist(b, POST) < 40);
  const came = await w.until(() => !!there(), 120);
  w.say(`${there()?.name ?? 'nobody'} is there ${Math.round((Date.now() - goneAt) / 1000)} s after they went`);
  assert.ok(came, 'nobody came');
  const whole = await w.until(() => w.last().turrets.filter((t) => dist(t, POST) < 20).length === 2 && w.last().works === 6, 120);
  w.say(`built again: ${whole}, ${Math.round((Date.now() - goneAt) / 1000)} s after they went`);
  assert.ok(whole, 'not built again');
}));
