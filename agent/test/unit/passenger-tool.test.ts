// board_platform and drop_to_planet as a model calls them: loose arguments reach the routine, everything seen before the journey is stale.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { boardTool, dropTool, journeyOf, names, tellsToTravel, type Journey } from '../../src/passenger-tool.ts';
import { ToolRegistry, validateInput } from '../../src/tools.ts';
import { Board } from '../../src/board.ts';
import { withBoard } from '../../src/board-tools.ts';

const fake = () => {
  const got: unknown[] = [], stale: string[] = [];
  const asked: Partial<Journey>[] = [];
  const act = (async (_h: unknown, { ordered, reserve, ...o }: any) => { got.push(o); asked.push({ ordered, reserve }); return { ok: true }; }) as never;
  return { got, asked, stale, act, hands: { looks: { changed: (k: string) => stale.push(k) } } as never };
};

test('board_platform: numbers and truth as text, all fields required, a chest without a number does nothing', async () => {
  const f = fake(), t = boardTool(undefined, f.act);
  assert.deepEqual(t.input_schema.required, ['platform', 'chest_x', 'chest_y', 'dry_run']);
  for (const input of [{ platform: ' mike ', chest_x: 1.5, chest_y: -2.5, dry_run: false }, { platform: 'mike', chest_x: '1.5', chest_y: '-2.5', dry_run: 'true' }]) {
    assert.equal(validateInput(t.input_schema, input), null);
    await t.run(f.hands, input);
  }
  assert.deepEqual(f.got, [false, true].map((dryRun) => ({ platform: 'mike', chest: { x: 1.5, y: -2.5 }, dryRun })));
  assert.ok(['at', 'around', 'inventory', 'map'].every((k) => f.stale.includes(k)));
  assert.match(String((await t.run(f.hands, { platform: 'mike', chest_x: 'there', chest_y: 1 })).reason), /must be numbers/);
  assert.equal(f.got.length, 2);
});

test('drop_to_planet: the planet reaches the routine, and a failed drop makes the looks stale too', async () => {
  const f = fake(), t = dropTool(undefined, f.act);
  assert.deepEqual(t.input_schema.required, ['planet', 'dry_run']);
  await t.run(f.hands, { planet: 'vulcanus', dry_run: 'false' });
  assert.deepEqual(f.got, [{ planet: 'vulcanus', dryRun: false }]);
  const g = fake();
  await assert.rejects(async () => dropTool(undefined, (async () => { throw new Error('x'); }) as never).run(g.hands, { planet: 'vulcanus', dry_run: false }));
  assert.ok(g.stale.includes('around'));
});

test('only dry_run false travels: "True", "yes", null, an empty text and nothing at all only look', async () => {
  const f = fake(), b = boardTool(undefined, f.act), d = dropTool(undefined, f.act);
  for (const [given, dryRun] of [[false, false], ['false', false], [true, true], ['true', true], ['True', true], ['False', true], ['yes', true], ['no', true], [null, true], ['', true], [0, true], [undefined, true]] as const) {
    f.got.length = 0;
    await b.run(f.hands, { platform: 'mike', chest_x: 1, chest_y: 2, dry_run: given });
    await d.run(f.hands, { planet: 'vulcanus', dry_run: given });
    assert.deepEqual(f.got.map((o) => (o as { dryRun: boolean }).dryRun), [dryRun, dryRun], String(given));
  }
});

test('an order names a place as a word of its own, in any case; the agent it is for is no place', () => {
  assert.equal(names('NOW juno: board Mike, then drop to Vulcanus.', ['vulcanus']), true);
  assert.equal(names('NOW juno: URGENT go up\nto platform "ship (2)"', ['ship (2)']), true);
  assert.equal(names('NOW juno: craft gears', ['juno', '']), false);
  assert.equal(names('NOW juno: lay out vulcanus-ship and mikes chest', ['vulcanus', 'mike']), false);
  assert.equal(names('NOW: all to mike', ['mike']), true);
});

test('on the board: only an open order for this agent counts, and it is read at each call; without a board there is none', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'journey-'));
  try {
    const f = fake(), board = new Board(dir), reg = () => new ToolRegistry().add(boardTool(undefined, f.act), dropTool(undefined, f.act));
    const { tools } = withBoard(reg(), board, 'juno');
    const may = async (): Promise<(boolean | undefined)[]> => {
      f.asked.length = 0;
      await tools.get('board_platform')!.run(f.hands, { platform: 'mike', chest_x: 1, chest_y: 2, dry_run: false });
      await tools.get('drop_to_planet')!.run(f.hands, { planet: 'vulcanus', dry_run: false });
      return Promise.all(f.asked.map((a) => a.ordered?.(['mike', 'vulcanus'])));
    };
    assert.deepEqual(await may(), [false, false]);
    await board.addPlan('human:owner', 'NOW mira: board "mike"');
    await board.addPlan('juno', 'NOW juno: board "mike"'); // no agent orders itself away
    assert.deepEqual(await may(), [false, false]);
    const id = ((await board.addPlan('human:owner', 'NOW juno: travel to Vulcanus')) as unknown as { plan: { id: string } }).plan.id;
    assert.deepEqual(await may(), [true, true]);
    await board.report(id, 'juno', 'done', 'there');
    assert.deepEqual(await may(), [false, false]);
    f.asked.length = 0;
    await reg().get('board_platform')!.run(f.hands, { platform: 'mike', chest_x: 1, chest_y: 2, dry_run: false });
    assert.equal(await f.asked[0].ordered!(['mike']), false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a silo is kept for one passenger at a time, also from another agent, and is free again after', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'journey-'));
  try {
    const board = { dir, orders: async () => [] }, silo = { planet: 'nauvis', x: 0.5, y: 0.5 };
    const free = journeyOf(board, 'juno').reserve(silo)!;
    assert.equal(typeof free, 'function');
    assert.equal(journeyOf(board, 'mira').reserve(silo), null);
    journeyOf(board, 'mira').reserve({ ...silo, planet: 'vulcanus' })!();
    free();
    journeyOf(board, 'mira').reserve(silo)!();
    fs.writeFileSync(path.join(dir, 'silo-nauvis-0.5-0.5.lock'), '999999'); // its process is gone
    journeyOf(board, 'mira').reserve(silo)!();
    assert.deepEqual(fs.readdirSync(dir), []);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the drop says in a sentence of its own that Vulcanus has no way back', () => {
  assert.match(dropTool(undefined).description, /\. No way back from Vulcanus without a silo there\.$/);
});

const REPORTS = ['Board at 19:00', 'Board every 15 minutes: ore a minute. ... NAUVIS', 'Board after each step.'];
const ABOARD_ORDERS = ['board Rex2432 and travel to nauvis', 'Board the platform when it arrives'];

test('"board" is a journey only before a ship or its name; every other one is the team\'s board', async () => {
  for (const t of [...REPORTS, 'Board each step', 'write on the board', 'say on the board how many', 'Board: ore a minute', 'board mike'])
    assert.equal(tellsToTravel(`NOW juno: ${t}`), false, t);
  for (const t of [...ABOARD_ORDERS, 'Board the ship when it arrives', 'board "mike"', 'board your rocket']) assert.equal(tellsToTravel(`NOW juno: ${t}`), true, t);
  const ordered = (text: string) => journeyOf({ dir: '', orders: async () => [{ text: `NOW juno: ${text}` }] }, 'juno').ordered(['nauvis', 'vulcanus', 'Rex2432']);
  for (const t of REPORTS) assert.equal(await ordered(`${t} Rex2432 is at vulcanus.`), false, t);
  assert.equal(await ordered(ABOARD_ORDERS[0]!), true);
  assert.equal(await ordered(`${ABOARD_ORDERS[1]} at nauvis`), true);
});

test('an order to build or load the ship is no order to travel', () => {
  for (const t of ['build the ship to Vulcanus on platform mike', 'load mike so it can travel to Vulcanus',
    'put 900 magazines on board mike for Vulcanus', 'do not travel to Vulcanus, only load mike', 'the platform mike will travel to Vulcanus',
    'The ship stands complete ... Every 10 minutes platform_go for Test Ship to vulcanus, dry_run true ... NEVER dry_run false'])
    assert.equal(tellsToTravel(`NOW juno: ${t}`), false, t);
  for (const t of ['travel to Vulcanus', 'load mike, then fly with it to Vulcanus', 'board Mike', 'URGENT go up to platform mike', 'Please go aboard mike and drop to Vulcanus'])
    assert.equal(tellsToTravel(`NOW juno: ${t}`), true, t);
  assert.equal(tellsToTravel('NOW mira: URGENT: Fly to Vulcanus with the ship Test Ship'), true);
});
