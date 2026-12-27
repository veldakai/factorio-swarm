// Unit tests: the science gap (agent/src/science-gap.ts) from small made-up looks, its reader on a small made-up runtime, and the command.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { COUNTED, scienceLine, FLOW_NOW, NET_NOW, RUN_NOW, emptyGap, gapFacts, gapLines, LAB_NOW, MAX_LINES, takeAnswer, takeChest, takeFact, type Data, type GapRecords } from '../../src/science-gap.ts';
import { scienceGap } from '../../src/science-gap-read.ts';

const MIN = 60_000, HOUR = 60 * MIN, AT = Date.UTC(2099, 0, 2, 12);
/** min: minutes before AT. */
const t = (min: number) => AT - min * MIN;
const RED = 'automation-science-pack', GREEN = 'logistic-science-pack', PURPLE = 'production-science-pack';
const part = (name: string, amount: number) => ({ name, amount });
const DATA = { labs: { lab: { speed: 1, watts: 1, inputs: [] } }, recipes: {
  [PURPLE]: { name: PURPLE, categories: [], time: 21, ingredients: [part('rail', 30), part('electric-furnace', 1)], results: [part(PURPLE, 3)] },
  rail: { name: 'rail', categories: [], time: 1, ingredients: [part('stone', 1), part('iron-stick', 1)], results: [part('rail', 2)] },
} } as Data;
const on = (min: number, planet = 'nauvis', by = 'ada') => ({ t: t(min), by, planet });
const flow = (r: GapRecords, min: number, made: object, used: object, frame = '10m', planet = 'nauvis', more: object = {}) =>
  takeAnswer(r, on(min, planet), 'look_production', { frame }, { ok: true, frame, produced_per_minute: made, consumed_per_minute: used, ...more });
const tech = (name: string, seconds: number, ...packs: string[]) => ({ name, units: 1000, seconds, packs: Object.fromEntries(packs.map((p) => [p, 1])) });
const screen = (r: GapRecords, min: number, queue: string[]) => takeAnswer(r, on(min), 'look_technologies', {}, { ok: true, current: { name: queue[0], progress: 0.5 }, queue,
  available: [tech('mining-productivity-3', 60, RED, PURPLE), tech('braking-force-3', 30, RED), tech('research-speed-6', 30, RED, GREEN)] });
/** What look_by_hand leaves in the memory for each lab. */
const labs = (r: GapRecords, min: number, n: number, status: (i: number) => string) => { for (let i = 0; i < n; i++) takeFact(r, on(min), 'byhand', { name: 'lab', position: { x: 4 * i, y: 0 }, makes: [], missing: [], status: status(i) }); };
const waitRow = (n: number, standing: number, packs: string) => ({ ok: true, rows: [`${n} labs (0,0 4,0 and more) wait for ${packs}; the inserter 9,9 that feeds them stands: its chest is empty`, `${n} lab at 0,0 4,0 and more, ${standing} standing now (missing_science_packs). x: unknown`] });
const facts = (r: GapRecords, o = {}) => gapFacts(r, AT, DATA, o), text = (r: GapRecords, o = {}) => gapLines(facts(r, o)).join('\n');

test('no look at all: everything is unknown, no number is made up, and the looks that are missing are named', () => {
  const s = text(emptyGap());
  assert.match(s, /- stand: unknown\n- running: unknown; full use a minute, calculated, not seen: unknown\n- use a minute: unknown\n- last 6 hours: unknown\n- target 20 a minute, held for an hour: unknown\n- lost to what: unknown, no agent looked at a lab in 6 hours/);
  assert.match(s, /BRAKE\n- unknown/);
  assert.match(s, /QUEUE[^\n]*\n- unknown\nRESEARCHED, NOT USED\n- unknown/);
  assert.match(s, /- look_production 10m on the planet with the labs/);
  assert.match(s, /LOOKS MISSING[^\n]*\n- look_by_hand round the labs/, 'with the brake unknown the labs come first');
  assert.doesNotMatch(s.split('\n').slice(1).join('\n').replace(/last 6 hours|in 6 hours|last 10 min|target 20|10m|radius 40/g, ''), /\d/);
});

test('labs: how many stand, their speed with research and modules, full use for each technology, use, target and gap', () => {
  const r = emptyGap();
  labs(r, 40, 10, () => 'working');
  takeFact(r, on(50), 'lab', { name: 'lab', type: 'lab', position: { x: 0, y: 0 }, status: 'working', contents: [], modules: { slots: 2, empty: 0, items: [{ name: 'productivity-module', count: 2 }] } });
  screen(r, 5, ['mining-productivity-3', 'braking-force-3']);
  flow(r, 2, { [RED]: 9 }, { [RED]: 14, [PURPLE]: 13 });
  flow(r, 3, { [RED]: 9 }, { [RED]: 11, [PURPLE]: 10 }, '1h');
  const f = facts(r);
  assert.equal(f.labs!.n, 10);
  assert.ok(Math.abs(f.labs!.speed! - 2.8) < 1e-9, 'research-speed-5 gives 1.9, two productivity modules take 0.1');
  assert.deepEqual(f.full.map((x) => [x.tech, Math.round(x.perMinute)]), [['mining-productivity-3', 28], ['braking-force-3', 56]]);
  assert.deepEqual([f.target, f.use.map((u) => [u.frame, u.v])], [20, [['10m', 14], ['1h', 11]]]);
  assert.match(text(r), /missed by 9 over 1h; lab time lost if mining-productivity-3 ran all of it: 61 %, calculated, not seen/);
  assert.match(text(r, { target: 11 }), /target 11 a minute, held for an hour: reached over 1h/);
  assert.match(text(r), /- stand: 10 on nauvis \(last seen 40 min ago by ada\)/);
});

test('science in one line: labs that worked of those seen, what the others lack, and the pack used least', () => {
  const r = emptyGap();
  assert.equal(scienceLine(facts(r)), undefined);
  screen(r, 5, ['mining-productivity-3']);
  flow(r, 2, { [RED]: 9, [PURPLE]: 13 }, { [RED]: 14, [PURPLE]: 12.4 });
  assert.match(scienceLine(facts(r))!, /^Science: unknown how many labs.*nobody saw lately what they do\. Pack they use least: production, 12 a minute used, 13 made \(10m, 2 min ago\)\.$/);
  takeAnswer(r, on(8), 'look_by_hand', {}, waitRow(10, 6, PURPLE));
  assert.match(scienceLine(facts(r))!, /^Science: 10 labs on nauvis; 11:52 UTC ada saw 10 of them, 4 working, 6 missing science packs \(production\)\. Pack they use least: production, /);
  assert.ok(scienceLine(facts(r))!.length < 260);
});

test('labs: without the research screen their speed and full use are unknown, not the plain speed', () => {
  const r = emptyGap();
  labs(r, 40, 3, () => 'working');
  assert.equal(facts(r).labs!.speed, undefined);
  assert.match(text(r), /speed unknown\n- running: unknown; full use a minute, calculated, not seen: unknown/);
});

test('use over the hours: windows that overlap are not counted twice', () => {
  const r = emptyGap();
  labs(r, 40, 3, () => 'working');
  flow(r, 0, {}, { [RED]: 40 }, '10m');
  flow(r, 5, {}, { [RED]: 99 }, '10m'); // overlaps the first
  flow(r, 10, {}, { [RED]: 10 }, '1h');
  assert.deepEqual(facts(r).past, { v: (400 + 600) / 70, minutes: 70 });
});

test('a cut production list: an item left out is unknown, unless even the least one listed is under 1 a minute', () => {
  for (const [least, want] of [[5, undefined], [1, undefined], [0.4, 0]] as const) {
    const r = emptyGap();
    labs(r, 1, 1, () => 'working');
    screen(r, 1, ['mining-productivity-3']);
    flow(r, 1, { coal: 50, stone: least }, { [RED]: 50 }, '10m', 'nauvis', { items_omitted: 3 });
    assert.equal(facts(r).packs.find((p) => p.pack === PURPLE)!.planets[0]!.made?.v, want, `least ${least}`);
  }
});

test('packs: made and used on two planets, store in plain chests and with the robots, each with its age; minutes until it runs out', () => {
  const r = emptyGap();
  labs(r, 5, 1, () => 'working');
  screen(r, 5, ['mining-productivity-3']);
  flow(r, 4, { [RED]: 10 }, { [RED]: 20, [PURPLE]: 1 });
  flow(r, 8, { [PURPLE]: 7 }, {}, '10m', 'vulcanus');
  takeAnswer(r, on(10), 'look_at', { name: 'iron-chest', x: 1, y: 1 }, { ok: true, name: 'iron-chest', type: 'container', position: { x: 1, y: 1 }, status: 'normal', contents: [{ name: RED, count: 100 }] });
  takeAnswer(r, on(10), 'look_robots', {}, { ok: true, networks: [{ id: 1, items: { coal: 5 } }, { id: 2, items: { [RED]: 250 } }] });
  takeAnswer(r, on(20, 'vulcanus', 'bo'), 'open_entity', { name: 'buffer-chest', x: 7, y: 7 }, { ok: true, opened: { name: 'buffer-chest', type: 'logistic-container', position: { x: 7, y: 7 }, inventories: { contents: { items: [{ name: PURPLE, count: 200 }, { name: PURPLE, count: 171 }] } } } });
  assert.match(text(r), /- automation: nauvis made 10, used 20 \(10m, 4 min ago\), 100 in plain chests \(seen 10 min ago\), 250 with the robots \(seen 10 min ago\)/);
  assert.match(text(r), /- production: nauvis made 0, used 1 \(10m, 4 min ago\), 0 with the robots \(seen 10 min ago\); vulcanus made 7 \(10m, 8 min ago\), 371 with the robots \(seen 20 min ago\)/);
  assert.match(text(r), /RUNS OUT NEXT[^\n]*\n- automation-science-pack on nauvis: in 25 min \(350 seen 10 min ago, 10 a minute more used than made\)/, '100 of the 350 are gone since the look');
  assert.match(text(r), /LIES ELSEWHERE\n- 371 production on vulcanus \(seen 20 min ago\)/);
});

test('a chest somebody took from without seeing the rest is unknown again, until the next look', () => {
  const r = emptyGap(), chest = (min: number, count: number) => takeChest(r, on(min, 'vulcanus'), { name: 'buffer-chest', x: 7, y: 7, items: { [PURPLE]: count } });
  labs(r, 5, 1, () => 'working');
  screen(r, 5, ['mining-productivity-3']);
  chest(90, 1371);
  takeAnswer(r, on(20, 'vulcanus'), 'take_from', { name: 'buffer-chest', x: 7, y: 7 }, { ok: true, taken: { [PURPLE]: 1000 }, now_in_it: { status: 'normal' } });
  assert.doesNotMatch(text(r), /1,371|on vulcanus/);
  chest(10, 420);
  assert.match(text(r), /420 production on vulcanus \(seen 10 min ago\)/);
});

test('no forecast from a store or a flow seen too long ago: exactly the limit still counts, an older one is printed as last seen', () => {
  const none = /RUNS OUT NEXT[^\n]*\n- none seen/;
  for (const [chest, min, forecast] of [[true, COUNTED / MIN, 'in 60 min'], [true, COUNTED / MIN + 1, ''], [false, NET_NOW / MIN, 'in 105 min'], [false, NET_NOW / MIN + 1, '']] as const) {
    const r = emptyGap();
    labs(r, 5, 1, () => 'working');
    screen(r, 5, ['braking-force-3']);
    flow(r, 1, {}, { [RED]: 10 });
    if (chest) takeChest(r, on(min), { name: 'iron-chest', x: 1, y: 1, items: { [RED]: 1200 } });
    else takeAnswer(r, on(min), 'look_robots', {}, { ok: true, networks: [{ id: 1, items: { [RED]: 1200 } }] });
    assert.match(text(r), forecast ? new RegExp(`- ${RED} on nauvis: ${forecast} \\(1,200 seen`) : none);
    assert.match(text(r), new RegExp(`1,200 ${chest ? 'in plain chests' : 'with the robots'} \\(${forecast ? 'seen' : 'last seen'} `), 'but it is printed with its age');
    assert.equal(facts(r).packs.find((p) => p.pack === RED)!.can, forecast ? (chest ? 10 : 1050 / 60) : 0);
  }
  for (const [min, known] of [[FLOW_NOW / MIN, true], [FLOW_NOW / MIN + 1, false]] as const) {
    const r = emptyGap();
    labs(r, 5, 1, () => 'working');
    screen(r, 5, ['braking-force-3']);
    flow(r, min, {}, { [RED]: 10 });
    takeChest(r, on(2), { name: 'iron-chest', x: 1, y: 1, items: { [RED]: 1000 } });
    assert.equal(facts(r).ends.length, known ? 1 : 0);
    assert.equal(facts(r).packs.find((p) => p.pack === RED)!.can === undefined, !known);
    assert.match(text(r), new RegExp(`used 10 \\(10m, ${min} min ago\\)`));
  }
});

test('no forecast from a part of the store: from 300 packs on that were seen too long ago; the look at that chest is asked for', () => {
  for (const [old, lines] of [[7600, 0], [300, 0], [299, 1]] as const) {
    const r = emptyGap();
    labs(r, 5, 1, () => 'working');
    screen(r, 5, ['research-speed-6']);
    flow(r, 2, { [GREEN]: 4 }, { [GREEN]: 6 });
    takeChest(r, on(44), { name: 'iron-chest', x: 1, y: 1, items: { [GREEN]: 198 } });
    takeChest(r, on(62), { name: 'iron-chest', x: 9, y: 1, items: { [GREEN]: old } });
    assert.equal(facts(r).ends.length, lines, String(old));
    assert.equal(facts(r).missing.some((m) => m.startsWith('look_at the iron-chest at 9,1 on nauvis')), !lines);
  }
});

test('a cut list of the robots that leaves a pack out caps an older look at it: at most the least one listed, and no forecast', () => {
  const r = emptyGap();
  labs(r, 5, 1, () => 'working');
  screen(r, 5, ['braking-force-3']);
  flow(r, 1, { [RED]: 7.8 }, { [RED]: 9.8 });
  takeAnswer(r, on(14), 'look_robots', {}, { ok: true, networks: [{ id: 1, items: { coal: 900, [RED]: 378, more_kinds: 9 } }] });
  assert.equal(facts(r).ends.length, 1);
  takeAnswer(r, on(3), 'look_robots', {}, { ok: true, networks: [{ id: 1, items: { coal: 900, stone: 306, more_kinds: 9 } }, { id: 2, items: { coal: 1 } }] });
  const p = facts(r).packs.find((p) => p.pack === RED)!;
  assert.deepEqual([p.can, p.dark, facts(r).ends.length], [7.8, true, 0], 'not 7.8 + 378 / 60');
  assert.match(text(r), /at most 306 with the robots \(left out of the list seen 3 min ago\)/);
  assert.doesNotMatch(text(r), /378/);
});

test('a store nobody saw counts as nothing in the forecast of the queue and is printed as unknown', () => {
  const r = emptyGap();
  labs(r, 5, 1, () => 'working');
  screen(r, 5, ['braking-force-3', 'research-speed-6']);
  flow(r, 1, { [RED]: 3 }, { [RED]: 40 });
  assert.match(text(r), /- automation: nauvis made 3, used 40 \(10m, 1 min ago\), store unknown/);
  assert.match(text(r), /\n- braking-force-3 3 \(automation, store unknown\); research-speed-6 0 \(logistic, store unknown\)/);
  assert.match(text(r), /RUNS OUT NEXT[^\n]*\n- none seen/);
  assert.match(text(r), /- look_robots on nauvis: the store of automation, logistic, which nobody saw lately/);
});

test('a pack used far faster than made with a known store is in the list, also when no technology is known; used up by now asks for a look', () => {
  const r = emptyGap(), rows = (min: number) => { flow(r, min, {}, { [RED]: 92, 'military-science-pack': 93 }, '1m'); };
  labs(r, 5, 1, () => 'working');
  rows(2);
  takeAnswer(r, on(3), 'look_robots', {}, { ok: true, networks: [{ id: 10, items: { 'military-science-pack': 1408, coal: 400, more_kinds: 3 } }] });
  assert.match(text(r), /- military-science-pack on nauvis: in 12 min \(1,408 seen 3 min ago, 93 a minute more used than made\)/);
  const e = emptyGap();
  labs(e, 5, 1, () => 'working');
  flow(e, 2, {}, { [RED]: 50 }, '1m');
  takeAnswer(e, on(10), 'look_robots', {}, { ok: true, networks: [{ id: 10, items: { [RED]: 500 } }] });
  assert.match(text(e), /calculated, not seen\n- automation-science-pack on nauvis: what was seen should be used up by now, a look is needed \(500 seen 10 min ago/);
  assert.match(text(e), /- look_robots on nauvis: whether automation is used up/);
  const c = emptyGap();
  labs(c, 5, 1, () => 'working');
  flow(c, 2, {}, { [RED]: 50 }, '1m');
  takeChest(c, on(30), { name: 'iron-chest', x: 7, y: 8, items: { [RED]: 500 } });
  assert.match(text(c), /- look_at the iron-chest at 7,8 on nauvis: whether automation is used up/);
});

test('packs of a technology that ended before the last look at the research run out no more', () => {
  const r = emptyGap();
  labs(r, 5, 1, () => 'working');
  flow(r, 4, {}, { [RED]: 50, [PURPLE]: 50 }, '1m');
  takeChest(r, on(5), { name: 'iron-chest', x: 7, y: 8, items: { [RED]: 5000, [PURPLE]: 5000 } });
  screen(r, 2, ['braking-force-3']);
  assert.deepEqual(facts(r).ends.map((e) => e.item), [RED]);
});

test('running technology: exactly 5 minutes old still counts; an older one is only last seen', () => {
  for (const [min, known] of [[RUN_NOW / MIN, true], [RUN_NOW / MIN + 1, false]] as const) {
    const r = emptyGap();
    screen(r, min, ['braking-force-3']);
    assert.equal(facts(r).current?.name, known ? 'braking-force-3' : undefined);
    assert.match(text(r), known ? /- running: braking-force-3 \(seen 5 min ago\)/ : /- running: unknown: braking-force-3 was last seen 6 min ago, too long ago/);
    assert.equal(facts(r).missing.some((m) => m.startsWith('look_technologies')), !known);
  }
});

test('running technology: unknown when the packs used since are not its packs, and the lab look before that names no brake', () => {
  const r = emptyGap();
  takeAnswer(r, on(4.5), 'look_by_hand', {}, waitRow(10, 8, PURPLE));
  screen(r, 4, ['mining-productivity-3', 'braking-force-3', 'research-speed-6', 'unseen-tech']);
  assert.equal(facts(r).brake!.pack, PURPLE);
  flow(r, 1, {}, { [RED]: 60 }, '1m');
  const f = facts(r);
  assert.deepEqual([f.current, f.brake], [undefined, undefined]);
  assert.match(text(r), /- running: unknown: mining-productivity-3 was seen 4 min ago, but 1 min ago the labs used the packs of another technology/);
  assert.match(text(r), /BRAKE\n- unknown: since the last look at the labs the use of packs or the technology changed, and what runs now is unknown/);
  assert.match(text(r), /- look_by_hand round the labs/);
});

test('running technology: the packs used tell it when they leave only one of the queue', () => {
  const r = emptyGap();
  screen(r, 4, ['mining-productivity-3', 'braking-force-3', 'research-speed-6']);
  labs(r, 5, 1, () => 'working');
  flow(r, 1, {}, { [RED]: 60, [GREEN]: 58 }, '1m');
  assert.match(text(r), /- running: research-speed-6 \(calculated from the packs used 1 min ago, not seen\)/);
  screen(r, 4, ['mining-productivity-3', 'braking-force-3', 'research-speed-6', 'nobody-saw-its-packs']);
  assert.equal(facts(r).current, undefined);
});

test('running technology: a mean over two technologies and one that must be finished are unknown; standing labs contradict nothing', () => {
  const at = (used: object, frame: string, progress?: number) => {
    const r = emptyGap();
    labs(r, 5, 10, () => 'working');
    takeAnswer(r, on(4), 'look_technologies', {}, { ok: true, current: { name: 'mining-productivity-3', progress: progress ?? 0.1 }, queue: ['mining-productivity-3'], available: [{ ...tech('mining-productivity-3', 60, RED, PURPLE), units: 100 }] });
    flow(r, 1, {}, used, frame);
    return facts(r).current?.name;
  };
  assert.equal(at({ [RED]: 50, [PURPLE]: 15 }, '10m'), undefined);
  assert.equal(at({ [RED]: 20, [PURPLE]: 19 }, '1m'), 'mining-productivity-3');
  assert.equal(at({ [RED]: 20, [PURPLE]: 19 }, '1m', 0.3), undefined, '70 units at 20 a minute take 3.5 minutes');
  assert.equal(at({}, '1m'), 'mining-productivity-3');
  for (const [before, name] of [[0.4, undefined], [0.78, 'nuclear-power']] as const) { // its own progress tells how fast it goes, without the labs or its units
    const r = emptyGap();
    for (const [min, progress] of [[5, before], [4, 0.8]] as const) takeAnswer(r, on(min), 'look_research', {}, { ok: true, research: { name: 'nuclear-power', progress } });
    assert.equal(facts(r).current?.name, name, `from ${before} to 0.8 in a minute`);
  }
});

test('brake: labs seen to wait, with the feed that stands; one minute past the limit it is unknown', () => {
  for (const [min, known] of [[LAB_NOW / MIN, true], [LAB_NOW / MIN + 1, false]] as const) {
    const r = emptyGap();
    takeAnswer(r, on(min), 'look_by_hand', {}, waitRow(10, 8, RED));
    screen(r, 5, ['mining-productivity-3']);
    flow(r, 1, {}, {});
    takeChest(r, on(30), { name: 'iron-chest', x: 1, y: 1, items: { [RED]: 9000 } });
    const f = facts(r);
    assert.equal(f.brake?.pack, known ? RED : undefined);
    if (known) assert.match(f.brake!.why, /^10 labs looked at 10 min ago by ada waited for automation; the inserter 9,9 that feeds them stands: its chest is empty$/);
    assert.equal(f.missing.some((m) => m.startsWith('look_by_hand round the labs')), !known);
  }
});

test('brake: labs that run again since the look, or research something else, have none', () => {
  const r = (more: (r: GapRecords) => void) => { const g = emptyGap(); screen(g, 9, ['mining-productivity-3']); takeAnswer(g, on(8), 'look_by_hand', {}, waitRow(10, 8, PURPLE)); more(g); return facts(g).brake?.pack; };
  assert.equal(r(() => {}), PURPLE);
  assert.equal(r((g) => flow(g, 1, {}, { [RED]: 9, [PURPLE]: 9 }, '1m')), undefined);
  assert.equal(r((g) => flow(g, 7.5, {}, { [RED]: 9, [PURPLE]: 9 }, '1m')), PURPLE, 'that minute began before the look');
  assert.equal(r((g) => screen(g, 1, ['braking-force-3'])), undefined);
  assert.equal(r((g) => labs(g, 1, 10, () => 'working')), undefined);
});

test('brake: labs that wait for several packs name them all and none as the one', () => {
  const r = emptyGap();
  takeAnswer(r, on(3), 'look_by_hand', {}, waitRow(10, 8, `${RED}, ${PURPLE}`));
  assert.equal(facts(r).brake, undefined);
  assert.match(text(r), /BRAKE\n- unknown which pack is the first: 10 labs looked at 3 min ago by ada waited for automation, production/);
});

test('brake: one lab that waits says nothing of ten', () => {
  const r = emptyGap();
  labs(r, 60, 10, () => 'working');
  takeFact(r, on(2), 'lab', { name: 'lab', type: 'lab', position: { x: 0, y: 0 }, status: 'missing_science_packs', held_up: `waits for ${RED}; the inserter stands` });
  assert.equal(facts(r).brake, undefined);
});

test('two of ten labs without a pack are not the brake of all', () => {
  const r = emptyGap();
  takeAnswer(r, on(3), 'look_by_hand', {}, waitRow(10, 2, RED));
  assert.equal(facts(r).brake, undefined);
});

test('a look by hand that says only who waits names the brake; exactly half of the labs is most of them, one less is not', () => {
  const only = (n: number, packs: string) => ({ ok: true, rows: [`${n} labs (22.5,110.5 22.5,114.5 and more) wait for ${packs}; the long-handed-inserter 22.5,107.5 that feeds them stands: nothing stands where it takes from`, '8 steel-furnaces (-44,122 -42,122 and more) wait for copper-ore; 2 plastic-bar lie on -22.5,119.5', '17 more groups: look with a smaller radius'] });
  const UTILITY = 'utility-science-pack', r = emptyGap();
  takeAnswer(r, on(6), 'look_by_hand', {}, only(29, UTILITY));
  assert.deepEqual([facts(r).labs!.n, facts(r).brake!.pack], [29, UTILITY]);
  assert.match(text(r), /- lost to what: 11:54 ada saw 29 missing science packs \(utility\)/);
  assert.match(text(r), /BRAKE\n- utility-science-pack: 29 labs looked at 6 min ago by ada waited for utility; the long-handed-inserter/);
  for (const [n, brake] of [[10, UTILITY], [9, undefined]] as const) {
    const h = emptyGap();
    labs(h, 40, 20, () => 'working');
    takeAnswer(h, on(6), 'look_by_hand', {}, only(n, UTILITY));
    assert.equal(facts(h).brake?.pack, brake, String(n));
  }
  const two = emptyGap(); // the same labs behind two feeds that stand
  takeAnswer(two, on(6), 'look_by_hand', {}, { ok: true, rows: [...only(29, UTILITY).rows, ...only(29, UTILITY).rows] });
  assert.equal(facts(two).labs!.n, 29);
});

test('a look by hand with the labs in several groups counts them all; groups cut from the list count as those that wait', () => {
  const state = (...rows: string[]) => { const r = emptyGap(); takeAnswer(r, on(3), 'look_by_hand', {}, { ok: true, rows }); return r.labs.map((l) => [l.n, l.states]); };
  assert.deepEqual(state('20 lab at 1,1 5,1 9,1 and more, 20 standing now (missing_science_packs). a: b', '7 lab at 3,1 7,1 8,1 and more, 6 standing now (missing_science_packs). a: c', '1 lab at 9,9. a: d'), [[28, { missing_science_packs: 26, 'working or on low power': 2 }]]);
  assert.deepEqual(state(`11 labs (1,1 5,1 and more) wait for ${RED}; the inserter`, '7 lab at 1,1 5,1 9,1 and more, 2 standing now (missing_science_packs). a: b', '17 more groups: look with a smaller radius'), [[11, { missing_science_packs: 11 }]]);
  assert.deepEqual(state('8 lab at 1,1 5,1 9,1 and more. a: b'), [], 'nothing is said of what they do');
});

test('behind the brake: the machines that make the pack on both planets, followed back', () => {
  const r = emptyGap();
  takeAnswer(r, on(2), 'look_by_hand', {}, waitRow(2, 2, PURPLE));
  screen(r, 5, ['mining-productivity-3', 'braking-force-3']);
  flow(r, 1, { rail: 2 }, {});
  flow(r, 8, { [PURPLE]: 7 }, {}, '10m', 'vulcanus');
  takeChest(r, on(30), { name: 'iron-chest', x: 1, y: 1, items: { [RED]: 9000 } });
  const machine = (min: number, planet: string, x: number, recipe: string, status: string, contents: [string, number][]) => takeFact(r, on(min, planet), 'at', { name: 'assembling-machine-2', type: 'assembling-machine', position: { x, y: 9 }, recipe, status, contents: contents.map(([name, count]) => ({ name, count })) });
  machine(20, 'nauvis', 1, PURPLE, 'item_ingredient_shortage', [['rail', 1], ['electric-furnace', 18]]);
  machine(25, 'nauvis', 5, 'rail', 'item_ingredient_shortage', [['iron-stick', 4]]);
  machine(6, 'vulcanus', 1, PURPLE, 'working', [['rail', 58]]);
  const f = facts(r), s = text(r);
  assert.equal(f.brake!.pack, PURPLE);
  assert.match(s, /- production-science-pack on nauvis: made 0 \(10m, 1 min ago\); 1 machine seen 20 min ago: 1 item ingredient shortage; lack rail\n-   rail on nauvis: made 2 \(10m, 1 min ago\); 1 machine seen 25 min ago: 1 item ingredient shortage; lack stone\n-     stone on nauvis: made 0 /);
  assert.match(s, /- production-science-pack on vulcanus: made 7 \(10m, 8 min ago\); 1 machine seen 6 min ago: 1 working; none waits, so more needs more or faster machines/);
  assert.match(s, /- mining-productivity-3 0 \(production, store unknown\); braking-force-3 12 \(all the labs can\)/);
});

test('brake: never reckoned from what is made and in store, however short one pack is', () => {
  const r = emptyGap();
  labs(r, 50, 20, () => 'working');
  screen(r, 5, ['mining-productivity-3']);
  takeChest(r, on(30), { name: 'iron-chest', x: 1, y: 1, items: { [RED]: 9000, [PURPLE]: 10 } });
  flow(r, 1, {}, { [RED]: 2, [PURPLE]: 2 });
  assert.equal(facts(r).brake, undefined);
  assert.match(text(r), /BRAKE\n- unknown: no agent saw in the last 10 min what most of the labs wait for/);
});

test('full labs have no brake', () => {
  const r = emptyGap();
  labs(r, 5, 10, () => 'working');
  screen(r, 5, ['mining-productivity-3']);
  flow(r, 1, {}, { [RED]: 29, [PURPLE]: 29 });
  assert.match(text(r), /BRAKE\n- none: the labs are full/);
});

test('lab time lost: the states of the last looks at labs, newest first', () => {
  const r = emptyGap();
  labs(r, 90, 5, (i) => (i < 3 ? 'low_power' : 'missing_science_packs'));
  takeAnswer(r, on(20, 'nauvis', 'bo'), 'look_by_hand', {}, waitRow(5, 4, `${RED}, ${PURPLE}`));
  assert.match(text(r), /- lost to what: 11:40 bo saw 4 missing science packs, 1 working or on low power \(automation, production\); 10:30 ada saw 3 low power, 2 missing science packs/);
});

test('lab time lost: what a later look saw labs wait for is not put to an earlier look', () => {
  for (const [later, waits] of [[19.95, true], [19, false]] as const) {
    const r = emptyGap();
    labs(r, 20, 5, () => 'missing_science_packs');
    takeAnswer(r, on(later), 'look_by_hand', {}, waitRow(2, 2, RED));
    assert.match(text(r), waits ? /11:40 ada saw 5 missing science packs \(automation\)/ : /11:40 ada saw 5 missing science packs\n/);
  }
});

test('ships: what the hub held, what was sent up after it, and where the ship was', () => {
  const r = emptyGap();
  takeAnswer(r, on(30), 'orbital_drop', {}, { ok: true, platform: 'Ship', planet: 'vulcanus', hub: { calcite: 422, [PURPLE]: 148 } });
  takeAnswer(r, on(10), 'launch_rocket', {}, { ok: true, launched: true, platform: { name: 'Ship', location: 'vulcanus' }, on_board: { [PURPLE]: 1000 } });
  assert.match(text(r), /- Ship over vulcanus, 10 min ago: sent up 1,000 production-science-pack; where they are now is unknown\n- Ship over vulcanus, 30 min ago: 148 production-science-pack, 422 calcite/);
  takeAnswer(r, on(5), 'ship_request', {}, { ok: true, platform: 'Ship', hub: { calcite: 422 } });
  assert.match(text(r), /- Ship, 5 min ago: 422 calcite; no packs/);
  assert.doesNotMatch(text(r), /sent up/);
});

test('ships: an orbital_drop that was not done still says what the hub holds', () => {
  const r = emptyGap();
  takeAnswer(r, on(5), 'orbital_drop', {}, { ok: false, reason: 'not done', platform: 'Ship', planet: 'vulcanus', hub: { calcite: 422 } });
  takeAnswer(r, on(5), 'ship_request', {}, { ok: false, platform: 'Other', hub: { coal: 5 } });
  assert.match(text(r), /- Ship over vulcanus, 5 min ago: 422 calcite/);
  assert.doesNotMatch(text(r), /Other/);
});

test('a remembered answer is as old as it says; a look after the time is not used; a failed one says nothing', () => {
  const r = emptyGap();
  labs(r, 5, 1, () => 'working');
  flow(r, 1, {}, { [RED]: 5 }, '10m', 'nauvis', { age_ticks: 3600 * 30 });
  flow(r, -1, {}, { [RED]: 99 });
  takeAnswer(r, on(1), 'look_production', {}, { ok: false, frame: '10m', consumed_per_minute: { [RED]: 77 } });
  assert.deepEqual(facts(r).use.map((u) => [u.v, (AT - u.t) / MIN]), [[5, 31]]);
});

test('the sheet never has more than 40 lines, and keeps the missing looks', () => {
  const r = emptyGap(), packs = ['automation', 'logistic', 'military', 'chemical', 'production', 'utility', 'space', 'metallurgic'].map((p) => `${p}-science-pack`);
  labs(r, 300, 3, () => 'working');
  takeAnswer(r, on(200), 'look_technologies', {}, { ok: true, current: { name: 'a' }, queue: ['a', 'b'], available: [tech('a', 60, ...packs), tech('b', 30, RED)] });
  for (const [i, p] of ['nauvis', 'vulcanus', 'gleba', 'fulgora'].entries()) {
    flow(r, 30, Object.fromEntries(packs.slice(1).map((x) => [x, 5])), Object.fromEntries(packs.map((x) => [x, 9])), '10m', p);
    takeFact(r, on(100 + i, p), 'at', { name: 'assembling-machine-2', type: 'assembling-machine', position: { x: 1, y: 1 }, recipe: RED, status: 'item_ingredient_shortage' });
    takeChest(r, on(200, p), { name: 'iron-chest', x: 3, y: 3, items: Object.fromEntries(packs.slice(1).map((x) => [x, 5000])) });
  }
  for (const n of ['A', 'B', 'C']) takeAnswer(r, on(300), 'ship_request', {}, { ok: true, platform: n, hub: { coal: 5 } });
  const l = gapLines(facts(r)), i = l.findIndex((x) => x.startsWith('LOOKS MISSING'));
  assert.ok(l.length <= MAX_LINES, String(l.length));
  assert.ok(i > 0 && l.length - i > 3);
  assert.equal(facts(r).missing.length <= 5, true);
});

// ----- the reader and the command -----

const nano = (ms: number) => `${Math.round(ms)}000000`;
function runtime(ctx: { after(f: () => void): void }): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'science-gap-'));
  ctx.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const put = (f: string, text: string) => { const p = path.join(dir, f); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); fs.utimesSync(p, AT / 1000, AT / 1000); };
  const lines = (l: object[]) => l.map((x) => JSON.stringify(x)).join('\n') + '\n';
  const span = (tool: string, id: string, end: number, args = {}) => ({ name: `tool ${tool}`, startTimeUnixNano: nano(end - 1000), endTimeUnixNano: nano(end), attributes: { 'gen_ai.tool.name': tool, 'gen_ai.tool.call.id': id, 'swarm.tool.arguments': JSON.stringify(args) } });
  const model = (at: number, ...results: [string, object][]) => ({ traceId: 'x', at: new Date(at).toISOString(), request: { messages: [{ role: 'user', content: results.map(([id, v]) => ({ type: 'tool_result', tool_use_id: id, content: JSON.stringify(v) })) }] } });
  const use = (n: number) => ({ ok: true, frame: '10m', produced_per_minute: {}, consumed_per_minute: { [RED]: n } });
  put('games/g/events.jsonl', lines([{ kind: 'touch', agent: 'ada', x: 1, y: 1, at: t(400) }, { kind: 'touch', agent: 'bo', x: 1, y: 1, surface: 'vulcanus', at: t(399) }, { kind: 'touch', agent: 'bo', x: 1, y: 1, surface: 'vulcanus', at: t(1) }, { kind: 'touch', agent: 'ada', x: 1, y: 1, at: t(1) }]));
  put('games/g/board.json', JSON.stringify({ chests: [{ name: 'iron-chest', x: 1, y: 1, items: { [RED]: 700 }, tick: 100_000 - 3600 * 30 }], techs: { uses: [{ tech: 'steel', item: 'steel-furnace', left: 37, why: 'no stone' }] }, surfaces: { vulcanus: { chests: [{ name: 'buffer-chest', x: 1, y: 1, items: { [RED]: 55 }, tick: 100_000 }] } } }));
  put('traces/20990102-080000/ada.jsonl', lines([span('look_production', 'old', t(100)), span('look_production', 'u1', t(12))]) + 'broken');
  // the old answer is told again in a later request: its time is that of its call
  put('traces/20990102-080000/ada.model.jsonl', lines([model(t(11), ['old', use(3)], ['u1', use(8)])]));
  put('traces/20990102-080000/bo.jsonl', lines([span('look_production', 'u2', t(9))]));
  put('traces/20990102-080000/bo.model.jsonl', lines([model(t(8), ['u2', { ok: true, frame: '10m', produced_per_minute: { [RED]: 4 }, consumed_per_minute: {} }])]));
  const fact = (value: object, min: number) => ({ value, wall: t(min), tick: 100_000 - (min - 10) * 3600, invalid: false });
  put('agents/ada/memory.json', JSON.stringify({ identity: 'host|map|g', facts: { technologies: { me: fact({ current: { name: 'a' }, queue: ['a'], available: [tech('a', 60, RED)] }, 10) }, byhand: { 'lab@0,0': fact({ name: 'lab', position: { x: 0, y: 0 }, status: 'working', missing: [], makes: [] }, 20) } } }));
  put('agents/bo/memory.json', JSON.stringify({ identity: 'host|map|other', facts: { research: { me: fact({ name: 'zzz' }, 1) } } }));
  return dir;
}

test('reader: looks from the traces at the time of their call, the memory and the board; the planet where the agent was; nothing written', async (ctx) => {
  const dir = runtime(ctx), tree = () => fs.readdirSync(dir, { recursive: true }).map(String).sort().map((f) => [f, fs.statSync(path.join(dir, f)).mtimeMs]), before = tree();
  const { lines, facts, unread } = await scienceGap({ runtime: dir, now: AT }), s = lines.join('\n');
  assert.deepEqual([facts.at, unread], [AT, ['memory of bo: of another game']]);
  assert.match(s, /^SCIENCE GAP, 02\. 12:00 UTC[^\n]*could not be read: memory of bo: of another game\n/);
  assert.match(s, /- use a minute: 8 over 10m \(ada, 12 min ago\)/);
  assert.match(s, /- last 6 hours: 5\.5 a minute in the 20 minutes the looks cover/, 'the old one counts 100 minutes ago');
  assert.match(s, /- automation: nauvis made 0, used 8 \(10m, 12 min ago\), 700 in plain chests \(seen 40 min ago\); vulcanus made 4 \(10m, 9 min ago\), 55 with the robots \(seen 10 min ago\)/);
  assert.match(s, /RESEARCHED, NOT USED\n- steel-furnace on nauvis, 37 old ones left: no stone/);
  assert.doesNotMatch(s, /zzz/);
  assert.deepEqual(tree(), before);
});

test('reader: an older time uses only what was seen until then, and does not know the book of new technology', async (ctx) => {
  const s = (await scienceGap({ runtime: runtime(ctx), at: '11:45', now: AT, target: '2' })).lines.join('\n');
  assert.match(s, /- use a minute: unknown|- use a minute: 3 over 10m/);
  assert.doesNotMatch(s, /used 8|55 with/);
  assert.match(s, /RESEARCHED, NOT USED\n- unknown/);
  assert.match(s, /- target 2 a minute/);
});

test('command: wrong arguments are refused with the usage', () => {
  const cli = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../../rig/src/cli.ts');
  const run = (...a: string[]) => spawnSync(process.execPath, [cli, 'science-gap', ...a], { encoding: 'utf8', timeout: 20_000 });
  assert.match(run('ada').stderr, /usage: swarm science-gap \[--at TIME\] \[--target N\] \[--name GAME\] \[--json\]/);
  assert.notEqual(run('--target', 'many').status, 0);
});

test('mall_cell tells the machines of a recipe: those that stand, also in a refusal; drawn and planned ones are none yet', () => {
  const r = emptyGap(), row = (x: number, state: string) => `assembling-machine-2 at ${x}, -4.5: up to 0.5 a minute, ${state}`;
  labs(r, 3, 10, () => 'missing_science_packs');
  screen(r, 2, ['mining-productivity-3']);
  takeAnswer(r, on(3), 'look_by_hand', {}, waitRow(10, 10, PURPLE));
  takeAnswer(r, on(20), 'mall_cell', { item: PURPLE }, { ok: false, reason: 'already has 3 cells', cells: [row(0.5, 'at work'), row(5.5, 'has no material: the network holds no rail; its requester chest does not take from buffer chests'), row(10.5, 'waits for robots to bring rail')] });
  takeAnswer(r, on(10), 'mall_cell', { item: 'x' }, { ok: true, cell: { recipe: PURPLE }, cells: [row(0.5, 'at work; its requester chest asks for only 3 rail (30 keep it at work)'), row(15.5, 'drawn and not built yet'), 'no row of a cell'] });
  const m = facts(r).behind.find((b) => b.item === PURPLE)!;
  assert.deepEqual([m.n, m.states, m.lacks], [3, { working: 1, item_ingredient_shortage: 1, waiting_for_robots: 1 }, ['rail']]);
  const before = r.sights.size;
  takeAnswer(r, on(5), 'mall_cell', {}, { ok: false, reason: 'name the item: nothing was placed' });
  assert.equal(r.sights.size, before);
});
