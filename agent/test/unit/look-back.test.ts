// Unit tests: the look-back facts (agent/src/look-back.ts) from small made-up records, its reader on a small made-up runtime, and the command.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { MAX_LINES, agentLines, emptyRecords, facts, takeEvent, takeGone, takeNests, takeResult, takeSpan, teamLines, type Records } from '../../src/look-back.ts';
import { lookBack, parseAt, readRecords } from '../../src/look-back-read.ts';

const MIN = 60_000, HOUR = 60 * MIN, AT = Date.UTC(2099, 0, 2, 12);
/** min: minutes before AT. */
const t = (min: number) => AT - min * MIN;
const nano = (ms: number) => `${Math.round(ms)}000000`;
type Attrs = Record<string, string | number | boolean>;
const span = (name: string, end: number, seconds: number, attributes: Attrs = {}) => ({ name, startTimeUnixNano: nano(end - seconds * 1000), endTimeUnixNano: nano(end), attributes });
const tool = (name: string, end: number, args: object = {}, more: Attrs = {}, seconds = 30) => span(`tool ${name}`, end, seconds, { 'swarm.tool.arguments': JSON.stringify(args), 'swarm.tool.ok': true, ...more });
const failed = (reason: string): Attrs => ({ 'swarm.tool.ok': false, 'swarm.tool.reason': reason });
const answer = (r: Records, agent: string, at: number, x: number, y: number) => takeEvent(r, { kind: 'attack_answer', agent, x, y, at });
const order = (r: Records, id: string, text: string, at: number) => takeEvent(r, { kind: 'plan_posted', agent: 'human:lead', plan: id, text, at });
const production = (perMinute: object, frame = '10m', age = 0) => JSON.stringify({ ok: true, frame, produced_per_minute: perMinute, age_ticks: age });
const threats = (nests: string[], age = 0) => JSON.stringify({ ok: true, lines: [...nests, '2 more nest groups farther off, at 900, 0; -900, 40.'], age_ticks: age });
const EAST = 'Nest at 164, -35, north-east, 102 tiles from your machines: 6 spawners, 15 worms; pollution is on it.';
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 0.01, `${a} is not ${b}`);

test('an empty hour: everything is said to be unknown or none, no number is made up', () => {
  const f = facts(emptyRecords(), ['ada'], AT), text = agentLines(f).join('\n');
  assert.equal(f.hour[0]!.noRecord, 60);
  assert.deepEqual([f.repeats, f.misuse], [[], []]);
  assert.match(text, /- no order in this hour\n- its number: unknown/);
  assert.match(text, /REPEATS[^\n]*\n- none/);
  assert.match(text, /no records, so the counts are too low: ada 06:00 to 12:00/);
  assert.ok(teamLines(f).length <= MAX_LINES);
});

test('minutes: thinking belongs to the call it led to, 5 minutes at most, and each kind of work has its own sum', () => {
  const r = emptyRecords(), put = (s: ReturnType<typeof span>) => takeSpan(r, 'ada', s);
  put(tool('look_around', t(50)));
  put(tool('place', t(47), { item: 'pipe', x: 1, y: 1 }));
  put(tool('place', t(45), { item: 'car', x: 1, y: 1 })); // part of a drive
  put(tool('laser_strike', t(41), { x: 1, y: 1 }));
  put(tool('laser_strike', t(40), { x: 1, y: 1, dry_run: true }));
  put(tool('insert_into', t(38), { item: 'coal', name: 'boiler', x: 1, y: 1 }));
  put(span('coded_trip', t(35), 0, { 'swarm.trip': 'fuel', 'swarm.trip_target': 'boiler at 4, 5', 'swarm.trip_seconds': 60 }));
  put(tool('chat', t(34)));
  put(tool('look_at', t(4))); // 30 minutes after the last call: 5 count, 25 are no record
  put(tool('look_at', t(2), {}, { 'swarm.tool.ok': false, 'swarm.tool.interrupted': true }));
  put(span('death', t(1), 0, { 'swarm.death_x': 1, 'swarm.death_y': 2 }));
  const h = facts(r, ['ada'], AT).hour[0]!, m = h.minutes;
  for (const [k, want] of Object.entries({ build: 3, move: 2, nest: 4, look: 0.5 + 1 + 5 + 2, carry: 2, keep: 3, other: 1 })) near(m[k as 'build'], want);
  near(h.noRecord, 60 - 23.5);
  assert.deepEqual([h.cut, h.deaths], [1, 1]);
});

test('the way to an attack and the work of a rebuild job are keeping alive; a fight under a strike order removes a cause', () => {
  const r = emptyRecords();
  answer(r, 'ada', t(50), 100, 100);
  takeSpan(r, 'ada', tool('walk_to', t(45), { x: 110, y: 100 }, {}, 60)); // exactly 5 minutes after it
  takeSpan(r, 'ada', tool('walk_to', t(44), { x: 110, y: 100 }, {}, 60)); // later: only a walk
  takeSpan(r, 'ada', tool('fight', t(30), { x: 1, y: 1 }, {}, 60));
  takeSpan(r, 'ada', tool('place', t(20), { item: 'pipe', x: 1, y: 1 }, {}, 60));
  takeSpan(r, 'ada', span('task', t(29), 15 * 60, { 'swarm.goal': 'Combat role: clear the nest.' }));
  takeSpan(r, 'ada', span('task', t(19), 9 * 60, { 'swarm.goal': 'Rebuild first: 3 things round 1, 1.' }));
  const m = facts(r, ['ada'], AT).hour[0]!.minutes;
  assert.deepEqual([m.keep, m.move, m.nest, m.build].map((x) => Math.round(x)), [1 + 5, 1, 5, 0]);
});

test('the fuel line on top of a turn hides nothing: a Combat goal is still one', () => {
  const r = emptyRecords();
  takeSpan(r, 'ada', tool('fight', t(30), { x: 1, y: 1 }, {}, 60));
  takeSpan(r, 'ada', span('task', t(29), 15 * 60, { 'swarm.goal': 'The nuclear reactors on nauvis will go out or are out: fuel cells made 0 and used 2 a minute. This goes before the order in hand.\nCombat role: hold the line.' }));
  assert.ok(facts(r, ['ada'], AT).hour[0]!.minutes.nest > 0);
});

test('repeats: two agents at one place are one repeat of the team, with its cost, its hours, and its deaths', () => {
  const r = emptyRecords();
  for (const [agent, min] of [['ada', 300], ['ada', 290], ['ada', 279], ['bo', 279], ['bo', 10]] as const) takeSpan(r, agent, tool('rebuild_losses', t(min), { x: 105, y: -55 }, {}, 120));
  takeSpan(r, 'bo', tool('rebuild_losses', t(5), { x: 125, y: -50 }, {}, 120)); // the neighbouring cell
  takeSpan(r, 'bo', span('death', t(4), 0, { 'swarm.death_x': 110, 'swarm.death_y': -50 }));
  const g = facts(r, ['ada'], AT).repeats[0]!;
  assert.deepEqual([g.kind, g.at, g.what, g.deaths, g.attacks, g.nests], ['keep', { x: 105, y: -55 }, 'rebuild_losses', 1, 0, undefined]);
  // ada 300 and 290 are one time (10 minutes apart), 279 is the next; bo 279, then 10 and 5 together
  assert.deepEqual([g.n, g.byAgent, g.perHour], [4, [['ada', 2], ['bo', 2]], [0, 3, 0, 0, 0, 1]]);
  near(g.minutes, 2 + 5 + 5 + 2 + 5 + 5);
});

test('repeats are sorted by minutes, then deaths, and carry no alarm; the sheet shows the six largest', () => {
  const r = emptyRecords();
  for (let i = 0; i < 8; i++) for (const min of [200, 100]) takeSpan(r, `a${i}`, tool('place', t(min), { item: 'pipe', x: i * 200, y: 0 }, {}, 60 + 60 * (i % 7)));
  takeSpan(r, 'a7', span('death', t(50), 0, { 'swarm.death_x': 1400, 'swarm.death_y': 0 }));
  const f = facts(r, ['a0'], AT);
  assert.deepEqual(f.repeats.map((g) => g.at!.x), [1200, 1000, 800, 600, 400, 200, 1400, 0]);
  const text = agentLines(f).join('\n');
  assert.ok(text.includes('6. building new at 200,0') && !text.includes('7. '));
  assert.doesNotMatch(text, /flag|alarm:|warning/i);
});

test('a wrong argument is one counted line; the same failure of the game is a repeat with its cost', () => {
  const r = emptyRecords();
  for (const min of [200, 100, 50]) {
    takeSpan(r, 'ada', tool('look_by_hand', t(min), {}, failed('bad arguments: unknown argument "layout"')));
    takeSpan(r, 'ada', tool('drive_to', t(min - 2), {}, failed(`no car: it stands at ${min}, 7`)));
  }
  takeSpan(r, 'bo', tool('platform_go', t(30), {}, failed('name one platform: One, Two')));
  const f = facts(r, ['ada'], AT);
  assert.deepEqual(f.misuse, [['ada', 3], ['bo', 1]]);
  assert.deepEqual(f.repeats.map((g) => [g.kind, g.n, g.what, Math.round(g.minutes)]), [[undefined, 3, 'drive_to: no car: it stands at 50, 7', 6]]);
  assert.match(agentLines(f).join('\n'), /refused for a wrong argument, not counted above: 4 by the team, 3 by ada/);
});

test('attacks: the nearest nests an agent saw, with distance, direction and age; unknown when none is known', () => {
  const r = emptyRecords();
  for (const min of [40, 10]) answer(r, 'ada', t(min), 104, -55);
  const nests = () => facts(r, ['ada'], AT).repeats[0]!.nests;
  assert.deepEqual(nests(), []);
  assert.match(agentLines(facts(r, ['ada'], AT)).join('\n'), /attacks answered 2 times; nearest nests the agents know: unknown/);
  takeResult(r, 'bo', t(20), threats([EAST, 'Nest at 104, -60, north, 5 tiles from your machines: 0 spawners, 9 worms; pollution is on it.'], 3600)); // looked at a minute before
  assert.deepEqual(nests(), [{ x: 164, y: -35, spawners: 6, worms: 15, tiles: 63, direction: 'east', ageMin: 21, by: 'bo' }]); // worms alone send nobody
  takeResult(r, 'ada', t(15), threats(['Nest at 104, 200, south, 90 tiles from your machines: 1 spawner, 2 worms; no pollution near it.'])); // does not list the other: that says nothing about it
  assert.deepEqual(nests()!.map((n) => [n.x, n.tiles, n.direction]), [[164, 63, 'east'], [104, 255, 'south']]);
  takeGone(r, 'nauvis', Array.from({ length: 10 }, (_, i) => ({ x: 160 + i, y: -35, t: t(12) })));
  assert.equal(nests()!.length, 2, 'under half of its 21 buildings seen gone');
  takeGone(r, 'nauvis', [{ x: 150, y: -35, t: t(12) }]);
  assert.deepEqual(nests()!.map((n) => n.x), [104]);
  assert.equal(facts(r, ['ada'], t(13)).repeats.length, 0); // before that look only one attack
});

test('a nest of another surface is not named, and the memory of the team replaces the looks', () => {
  const r = emptyRecords();
  for (const min of [40, 10]) answer(r, 'ada', t(min), 0, 0);
  takeEvent(r, { kind: 'touch', agent: 'bo', surface: 'vulcanus', at: t(60) });
  takeResult(r, 'bo', t(20), threats([EAST]));
  assert.deepEqual(facts(r, ['ada'], AT).repeats[0]!.nests, []);
  takeNests(r, 'nauvis', AT, [{ x: 0, y: -90, spawners: 1, worms: 0, seen: t(180) }, { x: -100, y: 0, spawners: 2, worms: 1, seen: -Infinity }]);
  const text = agentLines(facts(r, ['ada'], AT)).join('\n');
  assert.match(text, /0,-90, 90 tiles north, 1 spawner, 0 worms, seen 3 hours ago; -100,0, 100 tiles west, 2 spawners, 1 worm, seen at an unknown time/);
});

test('the number of an order: an item with a rate, from the agent\'s own looks in the same window', () => {
  const r = emptyRecords();
  order(r, 'p1', 'NOW ada: ada, make 40 chemical science a minute.', t(100));
  order(r, 'p2', 'bo: not yours', t(90));
  const number = () => facts(r, ['ada'], AT).hour[0]!.number;
  takeResult(r, 'bo', t(30), production({ 'chemical-science-pack': 99 }));
  assert.equal(number(), undefined, 'what a teammate saw is not its own look');
  takeResult(r, 'ada', t(70), production({ 'chemical-science-pack': 12 }));
  takeResult(r, 'ada', t(65), production({ 'chemical-science-pack': 50 }, '1m'));
  assert.deepEqual(number(), { order: 'p1', what: 'chemical-science-pack made per minute on nauvis (window 1m)', then: '50 (10:55)' });
  takeResult(r, 'ada', t(5), production({ 'chemical-science-pack': 31.5 }));
  takeResult(r, 'ada', t(4), production({ coal: 1 })); // cut from the list: not zero
  assert.deepEqual(number(), { order: 'p1', what: 'chemical-science-pack made per minute on nauvis (window 10m)', then: '12 (10:50)', now: '31.5 (11:55)' });
  const text = agentLines(facts(r, ['ada'], AT)).join('\n');
  assert.match(text, /order p1, given 02\. 10:20, still stands, 0 min of finished work in this hour: make 40 chemical science/);
  assert.doesNotMatch(text, /p2/);
});

test('the number of an order: a nest, then and gone; an order without a number stays unknown', () => {
  const r = emptyRecords();
  order(r, 'p1', 'ada: clear the nest at 160,-40 with lasers', t(100));
  takeResult(r, 'ada', t(80), threats([EAST]));
  assert.deepEqual(facts(r, ['ada'], AT).hour[0]!.number, { order: 'p1', what: 'nest near 160,-40 on nauvis', then: '6 spawners, 15 worms (10:40)' });
  takeGone(r, 'nauvis', Array.from({ length: 20 }, () => ({ x: 164, y: -35, t: t(10) })));
  assert.equal(facts(r, ['ada'], AT).hour[0]!.number!.now, '20 of its 21 buildings gone (11:50)');
  takeGone(r, 'nauvis', [{ x: 164, y: -35, t: t(10) }]);
  assert.equal(facts(r, ['ada'], AT).hour[0]!.number!.now, 'gone (11:50)');
  const s = emptyRecords();
  order(s, 'p1', 'ada: put the lamps in a row', t(100));
  takeResult(s, 'ada', t(10), production({ coal: 5 }));
  assert.equal(facts(s, ['ada'], AT).hour[0]!.number, undefined);
});

/** Real orders of the board log, word for word (a human's name left out). */
const REAL = {
  p7881: 'mira, new facts, new goal: PRODUCTION SCIENCE FROM VULCANUS. 360 finished production-science-pack lie in the buffer-chest 77.5,113.5 beside your silo, and logistics-3 waits for them. 1) the ship: ship_request processing-unit from nauvis 200 with smallest_load 100 (its rocket is ready), when they are aboard, or after 2 minutes without them, platform_go to vulcanus, min_magazines 400 (it has 659). 2) load production-science-pack 360, stone 500, calcite 1000 and 400 magazines there, two rockets are ready, and home. 3) meanwhile the pack line at 63..80,60 stands only for want of advanced-circuit: machine 34.5,55.5 lacks copper-cable, 6400 electronic-circuits lie in store. Goal: 60 red circuits a minute, then the line runs by itself. You decide the steps, I will not interrupt you.',
  p5923: 'NOW mira: TheDonAbriano leaves for your planet in a minute and is there about 3 minutes later. Stand at the silo 70.5,110.5 with your 1000 plastic-bar, put them into the finished rocket and launch to it the moment it is in orbit, before anything else, it stays only a few minutes. Then the acid and the rocket-fuel: the next load needs it. Then the big drills: 92.5,40.5 is full of electric-engine-unit, a requester-chest at the foundry 47.5,127.5 or your bag brings 10 there. Done = 1000 plastic aboard.',
  p8361: 'mira, you were right, no production line stands on Vulcanus; the owner wants those packs made on Nauvis, where two pack machines wait at -94.5,148.5 and 6.5,111.5. Your goal: THE FINISHED PACKS HOME, THEN YOU TOO. I counted in the chests on Vulcanus: 988 production-science-pack, 763 military-science-pack. All 29 labs on Nauvis stand still without them. Production packs fly first, then the military ones. Limits: the ship leaves with at least 250 magazines (over 1000 now) and waits for its cargo, not for a time. Then ride home yourself with the ship: on Nauvis your next goal is 10 production packs a minute without a hand. Before you leave, see that everything on Vulcanus runs on without you. How you do it is yours.',
  p6715: 'NOW otto, no crafting of drills, 26 finished ones lie in your old body at -328,-6. And 32 laser-turret are ready: 1) bag_request laser-turret 32 (chests -95.5,183.5 and -88.5,171.5; take_from works too) and steel-plate 50; 100 copper from the provider chest 36.5,144.5 or -13.5,141.5 for heavy-armor: put it on. submachine-gun, 100 piercing rounds. 2) along the coal belt: at -328,-6 take the 26 electric-mining-drill, at -389,-46 the 8 small poles, at -597.5,-110.5 the 4 substation. 3) all into the storage-chest -670.5,-248.5; stand inside the ring at -671,-256. 4) robot_build the guard first: 8 lasers with one tile between them round the roboport -721,-212, one substation at -718,-212 before them. 5) when they are charged: laser_strike creep on -763,-190. Look only by look_map and look_robots. Done = nest -763,-179 gone.',
};
/** The number of one order for an agent that is on a planet and saw these rates 70 and 5 minutes ago. */
function numberFor(text: string, seen: object, on = 'nauvis', posted = on) {
  const r = emptyRecords(), touch = (surface: string, min: number) => takeEvent(r, { kind: 'touch', agent: 'ada', surface, at: t(min) });
  touch(posted, 110); touch(posted, 95); touch(on, 80); touch(on, 1);
  order(r, 'p1', `NOW ada: ${text}`, t(100));
  for (const min of [70, 5]) takeResult(r, 'ada', t(min), production(seen));
  return facts(r, ['ada'], AT).hour[0]!.number;
}

test('the number of a real order: the item of its goal on its planet, never another item or another planet', () => {
  const seen = { 'copper-cable': 504, 'advanced-circuit': 15, 'plastic-bar': 67.8, 'production-science-pack': 11.7 };
  assert.deepEqual(numberFor(REAL.p7881, seen, 'vulcanus'), { order: 'p1', what: 'advanced-circuit made per minute on vulcanus (window 10m)', then: '15 (10:50)', now: '15 (11:55)' });
  assert.equal(numberFor(REAL.p7881, { 'copper-cable': 504 }, 'vulcanus'), undefined, 'no look at the item');
  assert.equal(numberFor(REAL.p5923, seen, 'vulcanus'), undefined, '"leaves in a minute" is no rate');
  assert.equal(numberFor(REAL.p8361, seen, 'nauvis', 'vulcanus'), undefined, 'its rate is the next goal at home; its own is to fly the packs there');
  const home = 'Your goal: 10 production-science-pack a minute made on Nauvis.';
  assert.equal(numberFor(home, seen, 'vulcanus'), undefined, 'a goal on Nauvis, seen on Vulcanus');
  assert.equal(numberFor(home, seen, 'nauvis', 'vulcanus')!.what, 'production-science-pack made per minute on nauvis (window 10m)');
});

test('the goal of an order in its usual words; unclear, partial or several: unknown', () => {
  const seen = { coal: 900, 'plastic-bar': 90, 'military-science-pack': 12, 'processing-unit': 5, stone: 170, 'solid-fuel': 30, 'electronic-circuit': 150, 'utility-science-pack': 9, 'chemical-science-pack': 3 };
  const item = (text: string) => numberFor(text, seen)?.what.split(' ')[0];
  for (const [text, want] of [
    ['Your goal until it is reached: COAL IN THE BASE ON NAUVIS FROM 900 TO 1500 A MINUTE, so that a night never puts the lights out again.', 'coal'],
    ['Your goal until it is reached: MILITARY PACKS MADE ON NAUVIS, 20 A MINUTE, all the way into the labs without a hand.', 'military-science-pack'],
    ['chemical science from 0 to 64 a minute, goal reached, thank you! Then next goal, you decide the steps: PROCESSORS FROM 8 TO 20 A MINUTE (machines -111.5,146.5 and -107.5,146.5)', 'processing-unit'],
    ['After the coal trunk your second goal is CHEMICAL SCIENCE from 30 to 60 packs a minute in the main base on Nauvis: its brakes are advanced-circuit and engine-unit.', 'chemical-science-pack'],
    ['two small builds bring 200. Done = look_production shows 150 plastic a minute.', 'plastic-bar'],
    ['Done = labs work, military packs 15 per minute.', 'military-science-pack'],
    // from here on nothing is certain
    ['Your goal until it is reached: STONE FOR NAUVIS, 400 A MINUTE from the field at -243,-452 (1.5 million) on a belt into the base.', undefined],
    ['Goal: 150 solid-fuel a minute from the light oil of that block (10 light oil make one)', undefined],
    ['Done = coal over 600 a minute, all three refineries working, plastic over 100 a minute over 10 minutes.', undefined],
    ['Done = 20 military packs a minute reach the labs.', undefined],
    ['Done = 300 more electronic-circuit a minute.', undefined],
    ['Your goal: THE REFINERY BLOCK, 284 plastic a minute.', undefined],
    ['Your goal stays the same: 1500 a minute, held for 10 minutes. Coal is short.', undefined],
    ['well done, 90 plastic a minute, superb.', undefined],
    ['the block will take 142 coal a minute more, and coal is short already (656 a minute).', undefined],
    ['the ship is over Vulcanus. Done = 150 electronic-circuit a minute.', undefined], // which planet?
  ] as const) assert.equal(item(text), want, text);
});

test('a look on the way between two planets, or long after the last record, belongs to no planet', () => {
  const r = emptyRecords(), touch = (surface: string, min: number) => takeEvent(r, { kind: 'touch', agent: 'ada', surface, at: t(min) });
  order(r, 'p1', 'ada: goal: 60 coal a minute on Nauvis', t(100));
  touch('nauvis', 110); touch('nauvis', 50); touch('vulcanus', 30);
  takeResult(r, 'ada', t(40), production({ coal: 5 })); // on the ship, or already there
  assert.equal(facts(r, ['ada'], AT).hour[0]!.number, undefined);
  touch('nauvis', 21);
  takeResult(r, 'ada', t(11), production({ coal: 7 })); // exactly 10 minutes after the last record
  assert.equal(facts(r, ['ada'], AT).hour[0]!.number!.last, '7 (11:49)');
  takeResult(r, 'ada', t(10.9), production({ coal: 8 }));
  assert.equal(facts(r, ['ada'], AT).hour[0]!.number!.last, '7 (11:49)');
});

test('a nest seen more than 10 minutes ago is "last seen" with its time; a nest that is only mentioned is no goal', () => {
  const at = (min: number) => { // the look is so many minutes old
    const r = emptyRecords();
    order(r, 'p1', `NOW ada: ${REAL.p6715}`, t(43));
    takeResult(r, 'ada', t(100), threats(['Nest at -763, -179, west, 90 tiles from your machines: 10 spawners, 9 worms; no pollution near it.']));
    takeResult(r, 'ada', t(min), threats(['Nest at -763, -181, west, 90 tiles from your machines: 10 spawners, 8 worms; no pollution near it.']));
    return agentLines(facts(r, ['ada'], AT)).join('\n');
  };
  assert.match(at(37), /nest near -763,-179 on nauvis \(order p1\): then 10 spawners, 9 worms \(10:20\), last seen 10 spawners, 8 worms \(11:23\)/);
  assert.match(at(11), /last seen/);
  assert.match(at(10), /, now 10 spawners, 8 worms \(11:50\)/);
  for (const text of ['Report crude per minute. Go by car, a nest lies south at 164,-35: stay north of y 315.', 'the nest at 164,-35 is gone, all 7 spawners.', 'supply the lasers against the nest 164,-35.',
    'Next nest on the way: about 164,-35. Then clear the nest at 300,-35.']) {
    const r = emptyRecords();
    order(r, 'p1', `ada: ${text}`, t(100));
    takeResult(r, 'ada', t(5), threats([EAST]));
    assert.equal(facts(r, ['ada'], AT).hour[0]!.number, undefined, text);
  }
});

test('a death counts once, for the kind of work with the most minutes at its place', () => {
  const r = emptyRecords();
  for (const min of [200, 100]) {
    takeSpan(r, 'ada', tool('rebuild_losses', t(min), { x: 5, y: 5 }, {}, 240));
    takeSpan(r, 'ada', tool('place', t(min - 10), { item: 'pipe', x: 5, y: 5 }, {}, 30));
  }
  takeSpan(r, 'ada', span('death', t(50), 0, { 'swarm.death_x': 6, 'swarm.death_y': 6 }));
  const repeats = facts(r, ['ada'], AT).repeats, most = repeats.reduce((a, b) => (b.minutes > a.minutes ? b : a));
  assert.deepEqual([repeats.length, repeats.reduce((s, g) => s + g.deaths, 0), most.deaths], [2, 1, 1]);
});

test('orders: the time worked on them, and how they ended; one that was over before the hour is left out', () => {
  const r = emptyRecords();
  order(r, 'p1', 'ada: old', t(200)); order(r, 'p2', 'ada: done now', t(50)); order(r, 'p3', 'ada: withdrawn', t(40));
  takeEvent(r, { kind: 'order_reported', agent: 'ada', plan: 'p1', status: 'done', at: t(150) });
  takeEvent(r, { kind: 'order_reported', agent: 'ada', plan: 'p2', status: 'done', at: t(20) });
  takeEvent(r, { kind: 'plan_removed', agent: 'human:lead', plan: 'p3', at: t(30) });
  for (const [id, end, min] of [['p2', 20, 25], ['p3', 28, 5]] as const) takeSpan(r, 'ada', span('task', t(end), min * 60, { 'swarm.goal': `Order from the owner's side: "${id}: x"` }));
  const h = facts(r, ['ada'], AT).hour[0]!;
  assert.deepEqual(h.orders.map((o) => [o.id, Math.round(o.minutes), o.end?.how]), [['p2', 25, 'reported done'], ['p3', 5, 'withdrawn or closed']]);
  assert.equal(h.given, 2);
});

test('a hole in the records is named, one of exactly 10 minutes is not', () => {
  const r = emptyRecords();
  for (let min = 360; min >= 0; min -= 10) if (min > 200 || min <= 100) takeSpan(r, 'ada', tool('look_at', t(min), {}, {}, 0));
  const f = facts(r, ['ada'], AT);
  assert.deepEqual(f.holes, [{ agent: 'ada', from: t(210), to: t(100) }]);
  assert.match(agentLines(f).join('\n'), /counts are too low: ada 08:30 to 10:20/);
});

test('nothing later than the asked time is used', () => {
  const r = emptyRecords();
  for (const min of [30, 10]) { answer(r, 'ada', t(min), 104, -55); takeSpan(r, 'ada', tool('fight', t(min), { x: 104, y: -55 })); }
  const before = facts(r, ['ada'], AT);
  answer(r, 'ada', t(-1), 104, -55);
  takeSpan(r, 'ada', tool('fight', t(-1), { x: 104, y: -55 }));
  takeSpan(r, 'ada', span('death', t(-1), 0, { 'swarm.death_x': 104, 'swarm.death_y': -55 }));
  takeSpan(r, 'ada', span('task', t(-1), 3000, { 'swarm.goal': 'Combat role: nest' }));
  takeResult(r, 'ada', t(-1), threats([EAST]));
  order(r, 'p9', 'ada: later', t(-1));
  assert.deepEqual(facts(r, ['ada'], AT), before);
});

test('the sheets stay within their lines when everything is full', () => {
  const r = emptyRecords(), agents = ['a', 'b', 'c', 'd', 'e', 'f'];
  takeResult(r, 'a', t(300), threats([EAST, EAST.replace('164', '300')]));
  for (const a of agents) for (let i = 0; i < 14; i++) for (const min of [200, 100, 20]) { answer(r, a, t(min), i * 200, 0); order(r, `p${a}${i}`, `${a}: ${'long '.repeat(99)}`, t(min)); takeSpan(r, a, tool('fight', t(min), { x: i * 200, y: 0 })); }
  const f = facts(r, agents, AT);
  assert.ok(agentLines(f).length <= MAX_LINES);
  assert.ok(teamLines(f).length <= MAX_LINES);
  assert.match(teamLines(f).at(-1)!, /no records|wrong argument/, 'the end of the sheet is not cut off');
});

test('--at: a time of the day is the last one before now; no zone, no such time and the future are refused', () => {
  assert.equal(parseAt(undefined, AT), AT);
  assert.equal(parseAt('11:30', AT), t(30));
  assert.equal(parseAt('12:00', AT), AT);
  assert.equal(parseAt('12:01', AT), AT + MIN - 24 * HOUR);
  assert.equal(parseAt('2099-01-02T05:00Z', AT), t(7 * 60));
  for (const bad of ['25:00', 'noon', '2099-01-02T05:00', '2099-01-02T12:01Z']) assert.throws(() => parseAt(bad, AT), /--at/);
});

/** A runtime with one game and three runs: an old one, a long one with the wanted time at its end, and one of an agent of another game. */
function runtime(ctx: { after(f: () => void): void }): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'look-back-'));
  ctx.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const put = (f: string, lines: (object | string)[], at = AT) => { const p = path.join(dir, f); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, lines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n') + '\n'); fs.utimesSync(p, at / 1000, at / 1000); };
  const model = (at: number, id: string, content: string) => ({ traceId: 'x', at: new Date(at).toISOString(), request: { messages: [{ role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content }] }] }, response: {} });
  put('games/g/events.jsonl', [
    { kind: 'plan_posted', agent: 'human:lead', plan: 'p1', text: 'ada: raise coal to 100 a minute', at: t(120) },
    { kind: 'touch', agent: 'bo', x: 1, y: 1, at: t(110) }, { kind: 'task_posted', agent: 'team', at: t(105) },
    ...[50, 20].map((min) => ({ kind: 'attack_answer', agent: 'ada', x: 104, y: -55, at: t(min) })),
    { kind: 'message', agent: 'bo', to: 'all', text: 'hello', tick: 100_000, at: t(10) }, '{"kind":"attack_ans']);
  put('games/g/nests.json', [{ tick: 100_000, nests: [...[160, 168].map((x) => ({ x, y: -35, last: 100_000 - 3600 })), { x: 164, y: -30, worm: true, last: 96_400 }], gone: [], goneAt: { '40,-55': 90_000 } }]);
  put('games/old/events.jsonl', [{ kind: 'message', agent: 'zed', at: t(9000) }], t(9000));
  const pad = 'x'.repeat(2000);
  put('traces/20990101-200000/ada.jsonl', Array.from({ length: 900 }, (_, i) => tool('look_at', t(900 - i) - 1, { x: 104, y: -55, pad }, {}, 10)));
  put('traces/20990102-110000/bo.jsonl', ['not json', tool('fight', t(15), { x: 100, y: -50 }), '{"name":"tool fight","endTime']);
  put('traces/20990102-110000/zed.jsonl', [tool('fight', t(15), { x: 100, y: -50 })]);
  put('traces/20990102-110000/ada.model.jsonl', [model(t(90), 'u1', production({ coal: 60 })), model(t(5), 'u2', production({ coal: 80 })), model(t(4), 'u2', production({ coal: 1 }))]);
  put('traces/20990102-110000/bo.model.jsonl', [model(t(200), 'u3', threats([EAST]))]);
  return dir;
}
const tree = (dir: string) => fs.readdirSync(dir, { recursive: true }).map(String).sort().map((f) => [f, fs.statSync(path.join(dir, f)).mtimeMs]);

test('reader: only the wanted hours of the files, the agents of the game, broken lines passed over, nothing written', async (ctx) => {
  const dir = runtime(ctx), before = tree(dir);
  const o = { gameDir: path.join(dir, 'games/g'), tracesDir: path.join(dir, 'traces'), at: AT, now: AT, agents: ['ada'] };
  const { records, stats } = await readRecords(o);
  assert.deepEqual([...records.calls.keys()].sort(), ['ada', 'bo']);
  assert.equal(records.calls.get('ada')!.length, 369, 'six hours and the ten minutes before them');
  assert.ok(stats.bytes < 1_600_000, `${stats.bytes} bytes read of the 2 MB`);
  const lines = await lookBack({ agent: 'ada', runtime: dir, now: AT }), text = lines.join('\n');
  assert.match(text, /its number: coal made per minute on nauvis \(window 10m\) \(order p1\): then 60 \(10:30\), now 80 \(11:55\)/);
  assert.match(text, /1\. keeping alive at 104,-55 .*3 times \(ada 2, bo 1\)/);
  assert.match(text, /nests the agents know: 164,-33, 64 tiles east, 2 spawners, 1 worm, seen 11 min ago$/m);
  assert.deepEqual(tree(dir), before);
});

test('reader: an older hour takes the nests from the looks recorded until then, not from the memory of now', async (ctx) => {
  const text = (await lookBack({ team: true, at: '11:45', runtime: runtime(ctx), now: AT })).join('\n');
  assert.match(text, /nests the agents know: 164,-35, 63 tiles east, 6 spawners, 15 worms, seen 3 hours ago by bo/);
});

test('reader: the sheet of the team now has the numbers from the looks of all agents', async (ctx) => {
  const text = (await lookBack({ team: true, runtime: runtime(ctx), now: AT })).join('\n');
  assert.match(text, /- ada: order p1: raise coal to 100 a minute; its number: coal made per minute on nauvis \(window 10m\) \(order p1\): then 60 \(10:30\), now 80 \(11:55\)/);
});

test('reader: an agent that is not in the log of the game is an error that names the known ones', async (ctx) => {
  await assert.rejects(lookBack({ agent: 'zed', runtime: runtime(ctx), now: AT }), /no agent zed in the log of game g .*known: ada, bo$/);
});

test('reader: a file that cannot be read is named', async (ctx) => {
  const dir = runtime(ctx);
  fs.writeFileSync(path.join(dir, 'games/g/nests.json'), '{"nests":[');
  assert.equal((await lookBack({ agent: 'ada', runtime: dir, now: AT })).at(-1), '- could not be read: nests.json');
});

test('reader: a game that is not there is an error, also an empty runtime', async (ctx) => {
  const dir = runtime(ctx);
  await assert.rejects(lookBack({ agent: 'ada', name: 'none', runtime: dir, now: AT }), /no board log of a game none/);
  fs.rmSync(path.join(dir, 'games'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'games'));
  await assert.rejects(lookBack({ agent: 'ada', runtime: dir, now: AT }), /no game with a board log/);
});

test('swarm look-back: its usage, and its line in the help', () => {
  const swarm = (...args: string[]) => spawnSync('node', [path.join(path.dirname(fileURLToPath(import.meta.url)), '../../../rig/src/cli.ts'), ...args], { encoding: 'utf8', timeout: 20_000 });
  for (const args of [[], ['ada', 'bo'], ['ada', '--team'], ['ada', '--from', '1']]) {
    const r = swarm('look-back', ...args);
    assert.deepEqual([r.status, /usage: swarm look-back AGENT/.test(r.stderr)], [1, true], args.join(' '));
  }
  assert.match(swarm('help').stdout, /swarm look-back AGENT \[--at TIME\]/);
});
