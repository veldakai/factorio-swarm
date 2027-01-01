// A cut line is the first loss of the team: how it ranks, what is said of it, who goes, what a machine behind it is told, and when anybody
// looks. The numbers are those of 2026-12-25: two underground pipes at -170.5 and -169.5, 150.5 and one pipe at -310.5, 299.5.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Memory } from '../../../rig/src/memory.ts';
import type { GapGhost } from '../../../rig/src/ghost-gaps.ts';
import type { CutRead, LineCut } from '../../../rig/src/line-cuts.ts';
import { Board, type LossBook } from '../../src/board.ts';
import { gapsTaken, ghostSweep, takeGap } from '../../src/ghost-sweep.ts';
import { cutLine, cutLines, LINE_CHARS } from '../../src/cut-line.ts';
import { AGAIN_MS, cutBehind, cutLook, LOOK_MS, namesCuts, NEW_LOSS_MS, noteCuts, pieces, stillSeen, type CutHands } from '../../src/line-cuts.ts';
import { claimGroup, JOB_TURNS, KEEP_MS, lossTracker, MAX_KEPT, noteLosses, noteRefusals, planOf, rebuildText, REST_MS, trimLosses, type Crew, type Cut, type Loss } from '../../src/losses.ts';
import { callFor, CALL_QUIET_MS, PRESS_MS } from '../../src/losses-line.ts';
import { judgePlaces, type Marked, type Nest } from '../../src/losses-nests.ts';
import { ToolRegistry, type Tool } from '../../src/tools.ts';

const T0 = 100_000_000, MIN = 60_000;
const KIND: Record<string, string> = { 'gun-turret': 'ammo-turret', 'stone-wall': 'wall', 'iron-chest': 'container', 'big-electric-pole': 'electric-pole' };
const lost = (name: string, x: number, y: number, more: Partial<Loss> = {}): Loss => ({ name, kind: KIND[name] ?? name, x, y, tick: 1, at: T0 - 70 * MIN, direction: 4, ...more });
const refineries = [0, 1, 2, 3].map((i) => ({ name: 'oil-refinery', x: -120.5 + 6 * i, y: 90.5 }));
const crude: LineCut = { line: 'pipe', what: 'crude-oil', first: true, makes: ['petroleum-gas'], still: refineries,
  pieces: [{ name: 'pipe-to-ground', kind: 'pipe-to-ground', x: -170.5, y: 150.5, direction: 4, ghost: true }, { name: 'pipe-to-ground', kind: 'pipe-to-ground', x: -169.5, y: 150.5, direction: 12, ghost: true }] };
const wells: LineCut = { line: 'pipe', what: 'crude-oil', still: [], full: [0, 1, 2, 3, 4].map((i) => ({ name: 'pumpjack', x: -340.5 + i, y: 310.5 })), pieces: [{ name: 'pipe', kind: 'pipe', x: -310.5, y: 299.5 }] };
const gears: LineCut = { line: 'belt', what: 'iron-plate', still: [{ name: 'assembling-machine-2', x: 20.5, y: 20.5 }], pieces: [{ name: 'transport-belt', kind: 'transport-belt', x: 10.5, y: 20.5, direction: 4, ghost: true }] };
const net: LineCut = { line: 'pole', first: true, still: [{ name: 'lab', x: 90.5, y: 0.5 }, { name: 'lab', x: 94.5, y: 0.5 }], pieces: [{ name: 'big-electric-pole', kind: 'electric-pole', x: 60, y: 0, ghost: true }] };
const read = (cuts: LineCut[], more: Partial<CutRead> = {}): CutRead => ({ tick: 500, surface: 'nauvis', cuts, standing: [], steps: 10, short: false, ...more });

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cuts-')), clock = { t: T0 };
  const board = new Board(dir, { now: () => clock.t });
  return {
    dir, board, clock,
    lose: (...l: Loss[]) => board.losses('lead', (b) => { b.list.push(...l); }),
    note: (r: CutRead, judged: { x: number; y: number }[] = []) => board.losses('lead', (b) => noteCuts(b, r, judged)),
    stand: (agent: string, x: number, y: number) => board.standing(agent, { x, y, alive: true }),
    call: (agent: string) => board.losses(agent, (b: LossBook & Crew) => callFor(b, agent)?.map((l) => `${l.name}@${l.x},${l.y}`)),
    open: () => board.losses('lead', (b) => b.list.filter((l) => !l.done)),
    end: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

test('order: the cut before the refineries is the first job, before turrets with neighbours, solar panels, chests, walls and a loose belt near by', async () => {
  const s = setup();
  await s.board.losses('lead', (b) => { b.turrets.push({ x: 3, y: 3, ammo: 10, tick: 1, at: T0 } as never); });
  await s.lose(lost('gun-turret', 5, 5), lost('solar-panel', 40, 0), lost('iron-chest', 0.5, 60.5), lost('stone-wall', 80.5, 0.5), lost('transport-belt', -40.5, 0.5, { near: true }), lost('transport-belt', 10.5, 20.5), lost('pipe-to-ground', -170.5, 150.5), lost('pipe-to-ground', -169.5, 150.5));
  const job = (more: string[] = []) => s.board.losses('kit', (b) => { const g = claimGroup(b, 'kit', { x: 0, y: 0 }, [], (l) => more.includes(l.name)); for (const l of b.list) { delete l.by; delete l.since; } return g?.map((l) => l.name); });
  assert.deepEqual(await job(), ['transport-belt'], 'without a look the lost pipes count for little: that was the night');
  await s.note(read([gears, crude]));
  assert.deepEqual(await job(), ['pipe-to-ground', 'pipe-to-ground']);
  assert.deepEqual(await s.board.losses('kit', (b) => claimGroup(b, 'kit', { x: 0, y: 0 }, [], (l) => l.name === 'pipe-to-ground')?.map((l) => l.x)), [10.5], 'then the cut belt, before the nearer loose one');
  s.end();
});

test('a pole that split the net is first of all too; the call for broken lines goes by the same order and sends one agent', async () => {
  const s = setup();
  await s.note(read([gears, net]));
  s.clock.t += CALL_QUIET_MS;
  await s.stand('kit', 0, 0); await s.stand('mira', 30, 0);
  assert.deepEqual(await s.call('mira'), ['big-electric-pole@60,0'], 'the nearest to the first cut');
  assert.deepEqual(await s.call('kit'), ['transport-belt@10.5,20.5'], 'the other goes to the next one');
  s.end();
});

test('the text: what is cut and where, what stands still for it, since when, at most 200 characters', async () => {
  const s = setup();
  await s.lose(lost('pipe-to-ground', -170.5, 150.5));
  const [f] = await s.note(read([crude]));
  assert.equal(cutLine(f!, T0), 'Pipe line cut at -170, 151 (2 pipe-to-ground gone): 4 oil-refinery at -120, 91 stand still without crude-oil for 70 min.');
  assert.deepEqual(await s.note(read([crude])), [], 'said once');
  const [w] = await s.note(read([wells])), [p] = await s.note(read([net]));
  assert.equal(cutLine(w!, T0 + 3 * MIN), 'Pipe line cut at -310, 300 (1 pipe gone): 5 pumpjack at -340, 311 cannot get rid of crude-oil, for 3 min.');
  assert.equal(cutLine(p!, T0), 'Power line cut at 60, 0 (1 big-electric-pole gone): 2 lab at 91, 1 without power since just now.');
  assert.match(cutLine({ ...f!, behind: { boiler: 1 } }, T0), /1 boiler at -120, 91 stands still without/);
  const long: Cut = { ...f!, behind: Object.fromEntries(['a', 'b', 'c'].map((n) => [n.repeat(60), 5])) };
  const line = cutLine(long, T0, 'nest');
  assert.equal(line.length, LINE_CHARS);
  assert.match(line, /Not mended now: a nest is near\.$/);
  // a cut before boilers or refineries is on the list also while nothing is seen to stand still, and nobody is told
  assert.deepEqual(await s.note(read([{ ...gears, still: [], first: true }])), []);
  assert.match(cutLines(await s.open(), T0).find((l) => l.startsWith('Belt cut'))!, /no machine behind it is seen standing still yet/);
  s.end();
});

test('built again, the text goes; one that cuts nothing any more loses its mark; a read cut short takes no mark off', async () => {
  const s = setup();
  await s.note(read([crude, wells]));
  assert.equal(cutLines(await s.open(), T0).length, 2);
  await s.note(read([], { standing: crude.pieces }), crude.pieces);
  assert.deepEqual(cutLines(await s.open(), T0).map((l) => l.slice(0, 26)), ['Pipe line cut at -310, 300']);
  await s.note(read([], { short: true }), wells.pieces);
  assert.equal(cutLines(await s.open(), T0).length, 1);
  await s.note(read([]), wells.pieces);
  assert.deepEqual(cutLines(await s.open(), T0), []);
  assert.equal((await s.open()).length, 1, 'the piece itself is still lost');
  s.end();
});

test('a gap without a ghost counts: it is put on the list so that it can be built, unless one of the team took it out just now', async () => {
  const s = setup();
  const one: LineCut = { ...crude, pieces: [{ name: 'pipe-to-ground', kind: 'pipe-to-ground', x: -169.5, y: 150.5, direction: 12 }] };
  await s.note(read([wells, one]));
  const { entries, unknown } = planOf(await s.open());
  assert.deepEqual(entries, [{ name: 'pipe', x: -310.5, y: 299.5 }, { name: 'pipe-to-ground', x: -169.5, y: 150.5, direction: 'west' }]);
  assert.equal(unknown.length, 0);
  const t = setup(), took = (at: number) => t.board.losses('lead', (b) => { b.removals.splice(0, 9, { by: 'kit', name: 'pipe', x: -310.5, y: 299.5, at }); return noteCuts(b, read([wells]), []).length; });
  assert.equal(await took(T0 - 9 * MIN), 0);
  assert.deepEqual(await t.open(), []);
  assert.equal(await took(T0 - 10 * MIN), 1);
  s.end(); t.end();
});

test('a machine that lacks something is answered with the known cut in its line, also one step behind it', async () => {
  const s = setup();
  await s.note(read([crude]));
  const list = await s.open(), need = (r: string) => ({ plastic: ['coal', 'petroleum-gas'], gear: ['iron-plate'] })[r] ?? [];
  const m = { name: 'oil-refinery', position: { x: -120.5, y: 90.5 }, status: 'fluid_ingredient_shortage' };
  assert.match(cutBehind(list, m, T0, need)!, /^Pipe line cut at -170, 151/);
  const plant = { name: 'chemical-plant', position: { x: 0, y: 0 }, status: 'fluid_ingredient_shortage', recipe: 'plastic', contents: [{ name: 'coal', count: 4 }] };
  assert.match(cutBehind(list, plant, T0, need)!, /^It lacks petroleum-gas, made by what stands behind a cut\. Pipe line cut/);
  assert.equal(cutBehind(list, { ...plant, contents: [{ name: 'petroleum-gas', count: 9 }] }, T0, need), undefined, 'it lacks coal, which no known cut holds up');
  assert.equal(cutBehind(list, { ...m, position: { x: 7, y: 7 }, recipe: 'gear', status: 'item_ingredient_shortage' }, T0, need), undefined);
  assert.equal(cutBehind(list, { ...m, status: 'working' }, T0, need), undefined);
  const look = (name: string, out: object): Tool => ({ name, description: '', input_schema: {}, run: async () => ({ ok: true, ...out }) }) as never;
  const reg = namesCuts(new ToolRegistry().add(look('look_at', m), look('open_entity', { opened: m }), look('craft', m)), { board: s.board, agent: 'kit' });
  const run = (n: string) => reg.get(n)!.run({} as never, {});
  assert.match(String((await run('look_at')).cut_line), /4 oil-refinery/);
  assert.match(String((await run('open_entity')).cut_line), /4 oil-refinery/);
  assert.equal((await run('craft')).cut_line, undefined);
  s.end();
});

test('near a nest the cut is named, and nobody is sent there', async () => {
  const s = setup(), nests: Nest[] = [{ x: -170, y: 170, worm: false }];
  await s.note(read([crude]));
  s.clock.t += 5 * MIN;
  await s.stand('kit', -150, 150);
  await s.board.losses('lead', (b) => judgePlaces(b, nests));
  assert.equal(await s.call('kit'), undefined);
  assert.equal(await s.board.losses('kit', (b) => claimGroup(b, 'kit', { x: -150, y: 150 }, nests)), undefined);
  assert.match(cutLines(await s.open(), s.clock.t)[0]!, /4 oil-refinery .* for 5 min\. Not mended now: a nest is near\.$/);
  s.end();
});

test('a known cut stays on the list after an hour and in a full list; its job says what stands still', async () => {
  const s = setup();
  await s.note(read([crude]));
  s.clock.t += KEEP_MS + MIN;
  const list = await s.board.losses('kit', (b) => { noteLosses(b, { tick: 900, position: { x: 0, y: 0 }, lost: [], hot: [], places: [] }, new Memory()); return b.list; });
  assert.equal(list.length, 2);
  const full = trimLosses([...list, ...Array.from({ length: MAX_KEPT }, (_, i) => lost('stone-wall', i, 0, { at: T0 + i }))]);
  assert.equal(full.filter((l) => l.cut).length, 2);
  assert.match(rebuildText(list, cutLine(list[0]!.cut!, s.clock.t)), /4 oil-refinery at -120, 91 stand still without crude-oil for 61 min/);
  s.end();
});

// ----- the look -----

function looker(s: ReturnType<typeof setup>, agent: string, cuts: () => LineCut[], more: { opened?: string; enemies?: unknown[]; alerts?: unknown[]; ghosts?: GapGhost[]; memory?: Memory } = {}) {
  const looks: { x: number; y: number; spots: { name: string }[]; starts: unknown[] }[] = [], memory = more.memory ?? new Memory();
  const hands: CutHands = {
    self: async () => ({ position: { x: 0, y: 0 }, tick: 40_000 + (s.clock.t - T0) * 60 / 1000, opened: more.opened ?? 'none', cursor: null }),
    combat: async () => ({ tick: 0, alerts: more.alerts ?? [], enemies: more.enemies ?? [], health: 1 }) as never,
    look: async (b, spots, starts, pick) => { looks.push({ x: (b.left_top.x + b.right_bottom.x) / 2, y: (b.left_top.y + b.right_bottom.y) / 2, spots: [...spots, ...pick(more.ghosts ?? [])], starts }); return read(cuts()); },
  };
  const errors: string[] = [];
  return { looks, memory, errors, ...cutLook({ agent, hands, memory, board: s.board, now: () => s.clock.t, trouble: () => false, failed: (e) => errors.push(e) }) };
}
const said = (s: ReturnType<typeof setup>) => s.board.events('message').map((m) => [m.to, m.text]);

test('nobody looks without a reason; a loss is one, and one agent of the team looks, once a minute while the line is cut', async () => {
  const s = setup(), kit = looker(s, 'kit', () => [crude]), mira = looker(s, 'mira', () => [crude]);
  await kit.step();
  assert.equal(kit.looks.length, 0);
  await s.lose(lost('gun-turret', 5, 5), lost('stone-wall', 7, 7));
  s.clock.t += MIN; await kit.step();
  assert.equal(kit.looks.length, 0, 'a turret or wall is no line');
  await s.lose(lost('pipe-to-ground', -170.5, 150.5));
  s.clock.t += MIN; await kit.step(); await mira.step();
  assert.deepEqual([kit.looks.length, mira.looks.length], [1, 0]);
  assert.deepEqual(kit.looks[0]!.spots.map((x) => x.name), ['pipe-to-ground']);
  assert.deepEqual(said(s), [['all', 'Pipe line cut at -170, 151 (2 pipe-to-ground gone): 4 oil-refinery at -120, 91 stand still without crude-oil for 72 min.']]);
  s.clock.t += LOOK_MS - 1; await kit.step(); await mira.step();
  assert.deepEqual([kit.looks.length, mira.looks.length], [1, 0]);
  s.clock.t += 10_000; await mira.step(); await kit.step();
  assert.deepEqual([kit.looks.length, mira.looks.length], [1, 1]);
  assert.equal(said(s).length, 1);
  assert.deepEqual([...kit.errors, ...mira.errors], []);
  s.end();
});

test('a lost piece nobody has looked at brings the next look forward', async () => {
  const s = setup(), kit = looker(s, 'kit', () => []);
  await s.lose(lost('pipe-to-ground', -170.5, 150.5));
  await kit.step();
  await s.lose(lost('pipe-to-ground', -168.5, 150.5));
  s.clock.t += NEW_LOSS_MS - 1; await kit.step();
  assert.equal(kit.looks.length, 1);
  s.clock.t += 10_000; await kit.step();
  assert.equal(kit.looks.length, 2);
  s.end();
});

test('a machine seen standing still is a reason, for ten minutes once; not with a window open or biters there', async () => {
  const s = setup(), memory = new Memory();
  const see = (x: number, status: string, tick = 40_000) => memory.remember('at', `r${x}`, { name: 'oil-refinery', type: 'assembling-machine', position: { x, y: 0.5 }, status }, { tick, wall: T0 });
  see(0.5, 'fluid_ingredient_shortage'); see(6.5, 'fluid_ingredient_shortage'); see(1000.5, 'working'); see(2000.5, 'fluid_ingredient_shortage', 1);
  assert.deepEqual(stillSeen(memory, 40_000).length, 1, 'one of a kind and place, no old look, none that works');
  for (const more of [{ opened: 'entity' }, { enemies: [{ name: 'small-biter', kind: 'unit', count: 1, distance: 5, nearest: { x: 1, y: 1 } }] }, { alerts: [{ type: 'entity_under_attack', name: 'gun-turret', x: 39, y: 0, tick: 0 }] }]) { const k = looker(s, 'kit', () => [], { memory, ...more }); await k.step(); assert.equal(k.looks.length, 0, JSON.stringify(more)); }
  const kit = looker(s, 'kit', () => [], { memory, alerts: [{ type: 'entity_under_attack', name: 'gun-turret', x: 41, y: 0, tick: 0 }] });
  await kit.step();
  assert.equal(kit.looks[0]?.starts.length, 1, 'a fight at another end of the base holds nothing up');
  s.clock.t += AGAIN_MS - 1000; see(0.5, 'fluid_ingredient_shortage', 75_000); await kit.step();
  assert.equal(kit.looks.length, 1);
  s.clock.t += 11_000; await kit.step();
  assert.equal(kit.looks.length, 2);
  assert.deepEqual(kit.errors, []);
  s.end();
});

const ghost = (name: string, x: number, y: number, direction = 0): GapGhost => ({ name, type: name, x, y, direction });

test('nobody saw it fall: one agent of the team looks each minute at the next piece of the base, and the ghosts of small gaps there are looked at', async () => {
  const s = setup(), base = () => { const m = new Memory(); m.remember('around', 'a', { entities: [[-120.5, 90.5], [-114.5, 90.5], [-108.5, 90.5], [300.5, 90.5], [306.5, 90.5], [312.5, 90.5], [900.5, 90.5]].map(([x, y]) => ({ name: 'oil-refinery', type: 'assembling-machine', position: { x, y }, status: 'working' })) }, { tick: 40_000, wall: T0 }); return m; };
  const drawing = Array.from({ length: 20 }, (_, i) => ghost('pipe', -100.5 + i, 200.5));
  const ghosts = [ghost('pipe-to-ground', -170.5, 150.5, 4), ghost('pipe-to-ground', -169.5, 150.5, 12), ...drawing];
  const kit = looker(s, 'kit', () => [crude], { memory: base(), ghosts }), mira = looker(s, 'mira', () => [], { memory: base() });
  assert.deepEqual(pieces([{ x: 1, y: 1 }, { x: 2, y: 2 }]), [], 'two things are no base');
  await kit.step(); await mira.step();
  assert.deepEqual([kit.errors, mira.errors], [[], []]);
  assert.deepEqual([kit.looks.length, mira.looks.length], [1, 0]);
  assert.deepEqual(kit.looks[0], { x: -160, y: 160, starts: [], spots: kit.looks[0]!.spots });
  assert.deepEqual(kit.looks[0]!.spots.map((x) => x.name), ['pipe-to-ground', 'pipe-to-ground'], 'a drawing is no gap');
  assert.equal((await s.open()).filter((l) => l.cut).length, 2);
  assert.match(String(said(s)[0]![1]), /^Pipe line cut at -170, 151/);
  s.clock.t += NEW_LOSS_MS - 10_000; await mira.step();
  assert.equal(mira.looks.length, 0, 'one square a minute for the team');
  s.clock.t += 10_000; await mira.step();
  assert.equal(mira.looks.at(-1)?.x, 160, 'then the next piece of the base');
  s.clock.t += CALL_QUIET_MS; await s.stand('kit', -40, 100); // within the trip leash: farther off it waits PRESS_MS (next test)
  assert.equal((await s.call('kit'))?.length, 2, 'and it is mended by the call for broken lines');
  s.end();
});

test('a cut that nobody saw fall, past the trip leash: called for once it has stood PRESS_MS and stops machines', async () => {
  const s = setup();
  await s.note(read([crude]));
  s.clock.t += PRESS_MS - 1; await s.stand('kit', 0, 0);
  assert.equal(await s.call('kit'), undefined);
  s.clock.t += 1; await s.stand('kit', 0, 0);
  assert.equal((await s.call('kit'))?.length, 2);
  s.end();
});

test('the night of 2026-12-24: the board wrote the place off as bare, 17 tiles from the pipes; the cut line is on the list and called for all the same', async () => {
  const s = setup(), file = path.join(s.dir, 'board.json');
  await s.stand('kit', -100, 100);
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), writtenOff: [{ x: -183.9, y: 140.4, bare: true }] }));
  await s.lose(lost('pipe-to-ground', -170.5, 150.5, { ends: [{ name: 'pipe-to-ground', x: -180.5, y: 150.5 }] }), lost('pipe-to-ground', -169.5, 150.5), lost('stone-wall', -180.5, 140.5));
  assert.equal(await s.call('kit'), undefined, 'written off with the place: nobody was ever called');
  assert.ok((await s.open()).every((l) => l.lone));
  const kit = looker(s, 'kit', () => [crude]);
  await kit.step();
  assert.deepEqual(kit.looks[0]!.spots.map((x) => x.name), ['pipe-to-ground', 'pipe-to-ground']);
  assert.deepEqual((await s.open()).filter((l) => l.lone).map((l) => l.name), ['stone-wall'], 'walls there stay written off');
  await s.stand('kit', -100, 100);
  assert.equal((await s.call('kit'))?.length, 2);
  s.end();
});

test('the gap job leaves a cut to the call for broken lines; whoever it sent there already goes alone', async () => {
  const s = setup(), parts = ['pipe-to-ground@-170.5,150.5', 'pipe-to-ground@-169.5,150.5'];
  const gap = { rank: 2, dark: 0, x: -169.5, y: 150.5, need: { 'pipe-to-ground': 2 }, area: { left_top: { x: -171, y: 150 }, right_bottom: { x: -169, y: 151 } }, parts, sig: 'a', found: 0 };
  fs.writeFileSync(path.join(s.dir, 'ghost-sweep.json'), JSON.stringify({ lookedAt: T0 + 60_000, tick: 1, gaps: [gap], taken: [] }));
  await s.lose(lost('pipe-to-ground', -170.5, 150.5));
  const sweep = () => ghostSweep({ agent: 'mira', board: s.board, memory: new Memory(), now: () => s.clock.t, trouble: () => false, hands: { self: async () => ({ position: { x: 0, y: 0 }, opened: 'none', cursor: null }), combat: async () => ({ tick: 100, alerts: [], enemies: [] }) as never, bag: async () => ({ 'pipe-to-ground': 9 }), look: async () => [] } }).job();
  await looker(s, 'kit', () => [crude]).step();
  assert.equal(await sweep(), undefined);
  const t = setup(), juno = looker(t, 'juno', () => [crude]);
  await takeGap(t.dir, parts, 'mira', T0);
  await t.lose(lost('pipe-to-ground', -170.5, 150.5));
  await juno.step();
  t.clock.t += 4 * MIN; await t.stand('juno', 0, 0);
  assert.equal(await t.call('juno'), undefined);
  t.clock.t += MIN; await t.stand('juno', 0, 0);
  assert.equal((await t.call('juno'))?.length, 2);
  s.end(); t.end();
});

// ----- the abandoned coal line at y -29.5, beside a nest: nobody may be called there -----

const TEAM = ['kit', 'mira', 'juno', 'otto'];
const coal = (from: number, n: number, still: LineCut['still'] = []): LineCut => ({ line: 'belt', what: 'coal', still, pieces: Array.from({ length: n }, (_, i) => ({ name: 'transport-belt', kind: 'transport-belt', x: from + i, y: -29.5, direction: 4, ghost: true })) });
/** Who of four agents beside the place is called. */
const calls = async (s: ReturnType<typeof setup>, x: number) => {
  for (const [i, a] of TEAM.entries()) await s.stand(a, x + 5 * i, -10);
  const out: string[] = [];
  for (const a of TEAM) if (await s.call(a)) out.push(a);
  return out;
};
const writeOff = (s: ReturnType<typeof setup>, x: number) => { const file = path.join(s.dir, 'board.json'); fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), writtenOff: [{ x, y: -29.5, bare: true }] })); };

test('a cut belt that nothing works behind is no cut: nobody is called or told, no gap is reserved, and its place stays written off', async () => {
  const s = setup(), kit = looker(s, 'kit', () => [coal(-492.5, 3)]);
  await s.stand('kit', -480, -10); writeOff(s, -491.5);
  await s.lose(...[-492.5, -491.5, -490.5].map((x) => lost('transport-belt', x, -29.5, { near: true })));
  await kit.step();
  assert.deepEqual([kit.looks.length, kit.errors], [1, []]);
  s.clock.t += 20_000;
  assert.deepEqual(await calls(s, -480), []);
  const list = await s.open();
  assert.deepEqual(cutLines(list, s.clock.t), []);
  assert.deepEqual(list.map((l) => [l.cut, l.lone]), [[undefined, true], [undefined, true], [undefined, true]]);
  assert.deepEqual(said(s), []);
  assert.deepEqual(gapsTaken(s.dir), []);
  s.end();
});

test('a place written off counts again once the cut there is none any more: nobody is called for what is left', async () => {
  const s = setup(), spots = [{ x: -170.5, y: 150.5 }, { x: -169.5, y: 150.5 }], file = path.join(s.dir, 'board.json');
  await s.stand('kit', -100, 100);
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), writtenOff: [{ x: -183.9, y: 140.4, bare: true }] }));
  await s.lose(...spots.map((p) => lost('pipe-to-ground', p.x, p.y)));
  await s.note(read([crude]));
  await s.stand('kit', -100, 100);
  assert.equal((await s.call('kit'))?.length, 2, 'called while it is a cut');
  await s.note(read([], { standing: [] }), spots);
  s.clock.t += 5 * MIN;
  await s.stand('kit', -100, 100);
  assert.deepEqual((await s.open()).map((l) => [l.cut, l.lone]), [[undefined, true], [undefined, true]]);
  assert.equal(await s.call('kit'), undefined);
  s.end();
});

test('61 ghosts of a belt that nothing works behind: none comes onto the list, also with no nest known', async () => {
  const s = setup();
  await s.note(read([coal(-487.5, 61)]));
  s.clock.t += 20_000;
  assert.deepEqual(await calls(s, -470), []);
  const list = await s.open();
  assert.deepEqual([cutLines(list, s.clock.t), list], [[], []]);
  s.end();
});

test('a pipe to boilers or refineries is called for before anything has run dry; the bare belt of the same look is not', async () => {
  const s = setup();
  await s.note(read([coal(-492.5, 3), { ...crude, still: [] }]));
  s.clock.t += CALL_QUIET_MS;
  await s.stand('kit', -480, -10); await s.stand('mira', -150, 150);
  assert.deepEqual(await s.call('mira'), ['pipe-to-ground@-170.5,150.5', 'pipe-to-ground@-169.5,150.5']);
  assert.equal(await s.call('kit'), undefined);
  s.end();
});

test('a cut with a machine once seen standing still behind it stays one until it is built, and keeps saying which', async () => {
  const s = setup();
  await s.note(read([gears]));
  for (let i = 0; i < 2; i++) await s.note(read([{ ...gears, still: [] }]), gears.pieces);
  s.clock.t += CALL_QUIET_MS;
  assert.match(cutLines(await s.open(), s.clock.t)[0]!, /1 assembling-machine-2 at 21, 21 stands still without iron-plate/);
  await s.stand('kit', 0, 0);
  assert.equal((await s.call('kit'))?.length, 1);
  await s.note(read([], { standing: gears.pieces }), gears.pieces);
  assert.deepEqual(await s.open(), []);
  s.end();
});

test('two lone belts near a nest with a machine standing still behind them: named with the reason, and nobody is called straight after the look', async () => {
  const s = setup(), kit = looker(s, 'kit', () => [coal(-440.5, 2, [{ name: 'boiler', x: -380.5, y: -29.5 }])]);
  await s.stand('kit', -430, -10); writeOff(s, -440.5);
  fs.writeFileSync(path.join(s.dir, 'nests.json'), JSON.stringify({ tick: 1, nests: [{ x: -440.5, y: -66.5, worm: false }], gone: [] }));
  await s.lose(lost('transport-belt', -440.5, -29.5, { near: true }), lost('transport-belt', -439.5, -29.5, { near: true }));
  assert.ok((await s.open()).every((l) => l.lone));
  await kit.step();
  assert.deepEqual(await calls(s, -430), []);
  assert.deepEqual(kit.errors, []);
  assert.deepEqual((await s.open()).map((l) => (l as Marked).leave?.why), ['nest', 'nest']);
  assert.match(String(said(s)[0]![1]), /^Belt cut at .* 1 boiler .* Not mended now: a nest is near\.$/);
  s.end();
});

// ----- until it is built -----

test('all calls and job turns used up: a cut rests and is offered again, every time; other losses are given up', async () => {
  const s = setup();
  await s.lose(lost('pipe-to-ground', -170.5, 150.5), lost('pipe-to-ground', -169.5, 150.5), lost('stone-furnace', 300, 0, { kind: 'furnace', at: T0 - 5 * MIN }));
  await s.note(read([crude]));
  await s.board.losses('lead', (b) => { for (const l of b.list) l.calls = 6; });
  await s.stand('kit', -150, 150);
  assert.equal(await s.call('kit'), undefined, 'no call is left');
  const jobs = lossTracker({ board: s.board, agent: 'kit', memory: new Memory(), now: () => s.clock.t, read: async () => ({ tick: 900, position: { x: -150, y: 150 }, lost: [], hot: [], places: [] }) as never });
  const pipes: number[] = [], furnace: number[] = [];
  for (let round = 0; round < 4; round++) {
    const texts: (string | undefined)[] = [];
    for (let i = 0; i < 2 * JOB_TURNS + 2; i++) { s.clock.t += 6000; texts.push(await jobs.job()); }
    pipes.push(texts.filter((t) => t?.includes('pipe-to-ground')).length); furnace.push(texts.filter((t) => t?.includes('stone-furnace')).length);
    s.clock.t += REST_MS;
  }
  assert.deepEqual(pipes, [JOB_TURNS, JOB_TURNS, JOB_TURNS, JOB_TURNS]);
  assert.deepEqual(furnace, [JOB_TURNS, JOB_TURNS, 0, 0]);
  assert.ok((await s.open()).filter((l) => l.cut).every((l) => !l.left));
  s.end();
});

test('a cut refused for good by three agents rests REST_MS and is offered again; one a saved board gave up is offered too', async () => {
  const s = setup(), from = { x: -150, y: 150 };
  const claim = () => s.board.losses('kit', (b) => { const g = claimGroup(b, 'kit', from); for (const l of b.list) { delete l.by; delete l.since; } return g?.length; });
  await s.note(read([crude]));
  await s.board.losses('lead', (b) => { for (const l of b.list) { l.at = T0 - 70 * MIN; l.tried = ['mira', 'juno']; } noteRefusals(b, 'otto', b.list.map((loss) => ({ loss, reason: 'the game does not allow it there' }))); });
  assert.equal(await claim(), undefined);
  s.clock.t += REST_MS - 1;
  assert.equal(await claim(), undefined);
  s.clock.t += 1;
  assert.equal(await claim(), 2);
  const t = setup();
  await t.lose(...crude.pieces.map((p) => lost(p.name, p.x, p.y, { left: true, gaveUp: 2, near: true })));
  await t.stand('mira', -150, 150);
  assert.equal(await t.call('mira'), undefined);
  await t.note(read([crude]));
  assert.equal((await t.call('mira'))?.length, 2);
  s.end(); t.end();
});
