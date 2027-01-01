// look_robots and what the robots do change in the hands: a place they build is left to them for a while, then done by hand.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { latchMatches } from '../../src/driver.ts';
import { charterSig } from '../../src/beliefs.ts';
import { Board } from '../../src/board.ts';
import { buildGhostsTool } from '../../src/ghosts-tool.ts';
import { sweepHandsOf, type SweepPlayer } from '../../src/ghost-sweep.ts';
import { nestTeam, useNests } from '../../src/losses-nests.ts';
import { lossTracker } from '../../src/losses.ts';
import { rebuildTool } from '../../src/rebuild.ts';
import { chestTool } from '../../src/chest-tool.ts';
import { robotsOut, robotsSummary, robotsTool } from '../../src/robots-tool.ts';
import { DRAWN_WAIT_MS, drawnForRobots, lacksLine, leftToRobots, FORGET_MS, robotsHave, robotsLine, ROBOT_WAIT_MS } from '../../src/robots-wait.ts';
import type { Tool } from '../../src/tools.ts';
import { lastStore } from '../../src/store.ts';
import { Memory } from '../../../rig/src/memory.ts';
import { chestToFill, spotKey, type Chest, type RobotView } from '../../../rig/src/robots.ts';
import { GROUND_DEADLINE_SECONDS } from '../../../rig/src/routines/ground-view.ts';

const VIEW: RobotView = {
  ports: [{ name: 'roboport', position: { x: 0, y: 0 }, construction: 55, logistic: 25, network: 1, on: true, robots: { construction: 4, logistic: 0 }, charging: 1, waiting: 0, repair_packs: 3 }],
  chests: [{ name: 'requester-chest', position: { x: 3, y: 3 }, mode: 'requester', network: 1, items: [{ name: 'inserter', count: 2 }], requests: [{ name: 'inserter', count: 5 }], from_buffers: false }],
  networks: [{ id: 1, construction: { free: 4, all: 4 }, logistic: { free: 0, all: 0 }, items: [{ name: 'inserter', count: 2 }] }],
  omitted: { ports: 0, chests: 0 },
};
const EYES = { p: { bridge: {}, name: 'a' } };
const SPOTS = [{ name: 'inserter', x: 2, y: 2 }, { name: 'pipe', x: 4, y: 4 }];

test('look_robots reads with the map open and closes it, also when the read fails', async () => {
  const seen: string[] = [];
  const h = { looks: EYES, openMap: async () => { seen.push('open'); return { ok: true }; }, closeMap: async () => { seen.push('close'); } };
  const r = await robotsTool(async () => { seen.push('read'); return VIEW; }).run(h as never, { full: true }) as unknown as { roboports: Record<string, unknown>[]; chests: Record<string, unknown>[] };
  assert.deepEqual(seen, ['open', 'read', 'close']);
  assert.equal(r.roboports[0]!.construction_square, 110);
  assert.deepEqual(r.chests[0]!.requests, { inserter: 5 });
  seen.length = 0;
  await assert.rejects(robotsTool(async () => { throw new Error('lost'); }).run(h as never, {}));
  assert.deepEqual(seen, ['open', 'close']);
});

test('a covered place is left for ROBOT_WAIT_MS, then built by hand; stock gone meanwhile changes nothing', async () => {
  const h = { looks: { ...EYES } };
  let view = VIEW;
  const read = async () => view;
  const first = await leftToRobots(h, SPOTS, 1000, read);
  assert.deepEqual([[...first.left], first.seconds], [[spotKey(SPOTS[0]!)], ROBOT_WAIT_MS / 1000]);
  view = { ...VIEW, networks: [{ ...VIEW.networks[0]!, items: [], construction: { free: 0, all: 4 } }] }; // a robot carries it
  assert.equal((await leftToRobots(h, SPOTS, 1000 + ROBOT_WAIT_MS - 1, read)).left.size, 1);
  assert.equal((await leftToRobots(h, SPOTS, 1000 + ROBOT_WAIT_MS, read)).left.size, 0);
});

test('without eyes or when the read fails everything is built by hand, and the failure is said', async () => {
  assert.equal((await leftToRobots({ looks: {} }, SPOTS, 0, async () => VIEW)).left.size, 0);
  const r = await leftToRobots({ looks: { ...EYES } }, SPOTS, 0, async () => { throw new Error('no answer'); });
  assert.deepEqual([r.left.size, /could not be read \(no answer\)/.test(r.note ?? '')], [0, true]);
});

/** A team of agents on one board, over a game with these ghosts and the VIEW network. */
function team(t: TestContext, ghosts: { name: string; x: number; y: number }[]) {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'robots-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bridge = { raw: async ({ code }: { code: string }) => ({ ok: true, result: JSON.stringify(code.includes("type = 'roboport'") ? VIEW : ghosts.map((g) => ({ ...g, type: g.name, direction: 0 }))) }) };
  return (agent: string) => {
    const memory = new Memory();
    useNests(memory, new Board(dir), agent);
    const map = async () => ({ ok: true, value: { rect: { left_top: { x: -50, y: -50 }, right_bottom: { x: 50, y: 50 } } } });
    return { memory, bridge, name: agent, looks: { p: { bridge, name: agent }, memory, map } };
  };
}

test('the gap sweep leaves what robots build, and the second agent\'s sweep finds what they never built', async (t) => {
  const agent = team(t, [{ name: 'inserter', x: 2, y: 2 }, { name: 'pipe', x: 4, y: 4 }]);
  const seen: string[][] = [];
  for (const name of ['ada', 'bo', 'cy']) {
    const h = { ...agent(name), self: async () => ({}), closeMap: async () => {} };
    seen.push((await sweepHandsOf(h as unknown as SweepPlayer).look({ left_top: { x: -50, y: -50 }, right_bottom: { x: 50, y: 50 } }))!.map((g) => g.name));
    t.mock.timers.tick(5 * 60_000);
  }
  assert.deepEqual(seen, [['pipe'], ['inserter', 'pipe'], ['inserter', 'pipe']]);
});

test('a place nobody asked about for FORGET_MS waits afresh, not one asked about just within it', async (t) => {
  const agent = team(t, []);
  const read = async () => VIEW;
  const ask = async (name: string, at: number) => (await leftToRobots(agent(name), SPOTS, at, read)).left.size;
  assert.equal(await ask('ada', 0), 1);
  assert.equal(await ask('bo', FORGET_MS), 0);
  assert.equal(await ask('cy', 2 * FORGET_MS + 1), 1);
});

test('build_ghosts with a network: a covered ghost is left, then built by hand by a teammate', async (t) => {
  const ghosts = [{ name: 'inserter', x: 2, y: 2 }];
  const agent = team(t, ghosts);
  const built: unknown[] = [];
  const tool = buildGhostsTool({ name: 'build_plan', description: '', input_schema: {}, run: async (_h: unknown, i: { entities: unknown[] }) => { built.push(...i.entities); return { ok: true }; } } as unknown as Tool);
  const run = async (name: string) => {
    const a = agent(name);
    const h = {
      nearby: async () => ghosts.map((g) => ({ name: 'entity-ghost', type: 'entity-ghost', ghost: g.name, position: { x: g.x, y: g.y }, direction: 0 })),
      self: async () => ({ position: { x: 0, y: 0 }, tick: 100 }), openMap: async () => ({ ok: true }), closeMap: async () => {},
      looks: { ...a.looks, combat: async () => ({ tick: 100, position: { x: 0, y: 0 }, enemies: [], turrets: [], alerts: [] }), inventory: async () => ({ value: [{ name: 'inserter', count: 1 }] }) },
    };
    return await tool.run(h as never, { x: 0, y: 0, dry_run: false }) as { ok: boolean; reason?: string };
  };
  const first = await run('ada');
  assert.deepEqual([first.ok, /left to your construction robots/.test(first.reason!), built.length], [false, true, 0]);
  t.mock.timers.tick(ROBOT_WAIT_MS);
  await run('bo');
  assert.equal(built.length, 1);
});

test('a roboport out of sight is unknown: nothing is left to it, and it is not said to be off', async () => {
  const { on, robots, ...port } = VIEW.ports[0]!;
  const far = { ...VIEW, ports: [port] };
  assert.equal((await leftToRobots({ looks: { ...EYES } }, SPOTS, 0, async () => far)).left.size, 0);
  assert.equal((robotsOut(far) as unknown as { roboports: { off?: string }[] }).roboports[0]!.off, undefined);
});

test('the robots playbook does not drop the saved goals of a running game: the charter is still version 16', () => {
  const c = JSON.parse(fs.readFileSync(new URL('../../../charters/starter-base-60.json', import.meta.url), 'utf8'));
  assert.ok(latchMatches({ charter: c.name, version: 16, sig: charterSig(c), goals: {} }, c));
  assert.ok(c.playbooks.includes('robots'));
});

test('ghosts drawn for the robots are left to them by the whole team for DRAWN_WAIT_MS, also without the item; not once no roboport reaches them', async (t) => {
  const agent = team(t, []), pipe = SPOTS[1]!;
  let view = VIEW;
  const left = async (name: string, at: number) => leftToRobots(agent(name), [pipe], at, async () => view);
  assert.equal((await left('ada', 0)).left.size, 0);
  await drawnForRobots(agent('ada').looks, [pipe], 0);
  const l = await left('bo', DRAWN_WAIT_MS - 1);
  assert.deepEqual([l.left.size, l.seconds], [1, 1]);
  assert.match(robotsLine(1, ROBOT_WAIT_MS / 1000 + 1), /drawn for your construction robots/);
  assert.match(robotsLine(1, ROBOT_WAIT_MS / 1000), /built by hand/);
  assert.equal((await left('cy', DRAWN_WAIT_MS)).left.size, 0);
  await drawnForRobots(agent('ada').looks, [pipe], 0);
  view = { ...VIEW, ports: [{ ...VIEW.ports[0]!, on: false }] };
  assert.equal((await left('dan', ROBOT_WAIT_MS)).left.size, 0);
});

/** What a drawn pipe is to the team: lost at the given ms by the loss list, asked about with this view. */
function drawnPipe(t: TestContext) {
  const agent = team(t, []), pipe = SPOTS[1]!, ada = agent('ada'), start = Date.now(), at = (ms: number) => t.mock.timers.setTime(start + ms);
  const { board } = nestTeam(ada.memory)!;
  return {
    board: board as Board, ada, pipe, at,
    draw: () => drawnForRobots(ada.looks, [pipe]),
    lose: (tick: number) => lossTracker({ board: board as Board, agent: 'ada', memory: ada.memory, now: () => Date.now(),
      read: async () => ({ tick, position: { x: 0, y: 0 }, lost: [{ ...pipe, kind: 'pipe', tick }], hot: [], places: [] }) }).scan(),
    left: async (view: RobotView, name = 'bo') => leftToRobots(agent(name), [pipe], Date.now(), async () => view),
  };
}
const net = (more: Partial<RobotView['networks'][number]>): RobotView => ({ ...VIEW, networks: [{ ...VIEW.networks[0]!, ...more }] });
const PIPES = net({ items: [{ name: 'pipe', count: 5 }] });

test('a drawn one that stood and was lost again: without the item it is work for the hands at once, and rebuild_losses builds it', async (t) => {
  const d = drawnPipe(t);
  await d.draw();
  d.at(299_000);
  assert.equal((await d.left(VIEW)).left.size, 1);
  d.at(300_000);
  await d.lose(18_000);
  d.at(360_000);
  assert.equal((await d.left(VIEW, 'cy')).left.size, 0);
  let built = 0;
  const h = { self: async () => ({ crafting: [] }), craft: async () => ({ ok: true }), nearby: async () => [{ ghost: 'pipe', position: { x: 4, y: 4 } }],
    looks: { ...d.ada.looks, combat: async () => ({ tick: 21_600, position: { x: 0, y: 0 }, enemies: [], turrets: [], alerts: [] }), inventory: async () => ({ ok: true, value: [{ name: 'pipe', count: 5 }] }), changed: () => {} } };
  const r = await rebuildTool(d.board, 'ada', (async () => { built++; return { ok: true, placed: [{ index: 0 }], already: [], rotated: [], missing: {}, failed: [] }; }) as never).run(h as never, { x: 4, y: 4, radius: 10 });
  assert.deepEqual([r.ok, built], [true, 1], JSON.stringify(r));
});

test('a drawn one that stood and was lost again waits ROBOT_WAIT_MS when the item is there; drawn once more it is the robots\' again', async (t) => {
  const d = drawnPipe(t);
  await d.draw();
  d.at(300_000);
  await d.lose(18_000);
  const l = await d.left(PIPES);
  assert.deepEqual([l.left.size, l.seconds], [1, ROBOT_WAIT_MS / 1000]);
  d.at(300_000 + ROBOT_WAIT_MS - 1);
  assert.equal((await d.left(PIPES)).left.size, 1);
  d.at(300_000 + ROBOT_WAIT_MS);
  assert.equal((await d.left(PIPES)).left.size, 0);
  await d.draw();
  d.at(300_000 + 2 * ROBOT_WAIT_MS);
  assert.equal((await d.left(VIEW)).left.size, 1);
});

test('a loss noted before the drawing, or in the same moment, ends no wait', async (t) => {
  const d = drawnPipe(t);
  await d.lose(18_000);
  await d.draw();
  d.at(ROBOT_WAIT_MS);
  assert.equal((await d.left(VIEW)).left.size, 1);
});

test('a loss open before the drawing: rebuilt unseen and lost again, the place is work for the hands', async (t) => {
  const d = drawnPipe(t);
  await d.lose(18_000);
  d.at(1000);
  await d.draw();
  d.at(300_000);
  await d.lose(18_000); // the same alert read once more
  assert.equal((await d.left(VIEW)).left.size, 1);
  await d.lose(36_000);
  d.at(301_000);
  assert.equal((await d.left(VIEW, 'cy')).left.size, 0);
});

test('a drawn one is left only while its network has construction robots, busy ones count', async (t) => {
  const d = drawnPipe(t);
  await d.draw();
  d.at(1000);
  assert.equal((await d.left(net({ construction: { free: 0, all: 4 } }))).left.size, 1);
  assert.equal((await d.left(net({ construction: { free: 0, all: 0 } }))).left.size, 0);
});

test('what the network lacks is said with the chest to put it into: never one that requests, is filtered for something else, or is of another network', () => {
  assert.equal(lacksLine(VIEW, [SPOTS[0]!]), undefined);
  assert.match(lacksLine(VIEW, SPOTS)!, /you can put 1 pipe$/); // only a requester chest in sight
  const chest = (x: number, more: Partial<Chest>): Chest => ({ name: 'storage-chest', mode: 'storage', position: { x, y: 0 }, network: 1, items: [], ...more });
  const chests = [...VIEW.chests, chest(5, { filter: 'coal' }), chest(6, { network: 2 }), chest(9, {})];
  assert.match(lacksLine({ ...VIEW, chests }, SPOTS)!, /1 pipe into the storage-chest at 9, 0/);
  assert.equal(chestToFill(chests, [2], 'pipe', { x: 0, y: 0 })!.position.x, 6);
  assert.equal(lacksLine({ ...VIEW, networks: [{ ...VIEW.networks[0]!, construction: { free: 0, all: 4 } }] }, SPOTS), undefined); // no robot free: nothing to bring
});

test('robotsHave answers from the last read and begins one when there is none; a failing read is asked again', async () => {
  const looks = { ...EYES }, now = Date.now();
  let reads = 0;
  const ask = (read: () => Promise<RobotView>) => robotsHave(looks, SPOTS, now, async () => { reads++; return read(); });
  assert.equal(ask(async () => { throw new Error('lost'); }), undefined);
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(ask(async () => VIEW), undefined);
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual([[...ask(async () => VIEW)!], reads], [[SPOTS[0]], 2]);
  assert.equal(robotsHave({}, SPOTS), undefined);
});

test('look_robots says when construction robots are few, and what the cell that makes them lacks', async () => {
  const net = (all: number, free: number, items = [{ name: 'flying-robot-frame', count: 43 }]) => ({ ...VIEW, networks: [{ id: 7, construction: { free, all }, logistic: { free: 9, all: 9 }, items }] });
  const maker = { name: 'assembling-machine-2', x: -119.5, y: 174.5, status: 'item_ingredient_shortage', lacks: ['flying-robot-frame'], asks: [{ k: 'buffers' as const, item: 'flying-robot-frame', want: 2, have: 0, held: 43 }, { k: 'nowhere' as const, item: 'coal', want: 2, have: 0 }] };
  let looks = 0;
  const say = async (v: RobotView, ghosts: number, makers = [maker]) => (await robotsTool(async () => v, async () => { looks++; return { makers, ghosts }; }).run({ looks: EYES, openMap: async () => ({ ok: true }), closeMap: async () => {} } as never, {}) as unknown as { few_robots?: string; no_tick?: string });
  const r = await say(net(3, 0), 100);
  assert.equal(r.few_robots, 'network 7 has only 3 construction robots, 0 free; 100 ghosts wait. the cell of construction-robot at -119.5, 174.5 lacks flying-robot-frame: its chest asks for 2 flying-robot-frame (has 0): 43 lie in buffer chests, but this chest does not take from them: chest_request sets the tick');
  assert.match(r.no_tick!, /^1 requester chests do not take from buffer chests, .*first at 3, 3\): chest_request with radius/);
  assert.match((await say(net(9, 9), 0)).few_robots!, /only 9/);
  assert.deepEqual([(await say(net(10, 1), 100)).few_robots, looks], [undefined, 2], 'enough: what makes them is not looked at');
  assert.equal((await say(net(10, 0), 0)).few_robots, undefined, 'all busy, and no ghost waits');
  assert.match((await say(net(10, 0), 5, [])).few_robots!, /^network 7 has 10 construction robots, 0 free; 5 ghosts wait\. no machine in sight makes construction-robot: mall_cell$/);
  assert.match((await say(net(3, 0, [{ name: 'construction-robot', count: 30 }]), 0, [{ ...maker, lacks: [], asks: [], status: 'disabled_by_control_behavior' }])).few_robots!, /30 construction-robot lie in the chests: put them into a roboport\. .* stands \(disabled by control behavior\)/);
  const chests = (l: Partial<Chest>[]) => ({ ...net(3, 0), chests: l.map((c, i) => ({ name: 'requester-chest', mode: 'requester', position: { x: i, y: 1 }, network: 7, items: [], requests: [{ name: 'coal', count: 2 }], from_buffers: false, ...c })) });
  assert.match((await say(chests([{ circle: 'coal' }, {}, {}]), 1)).no_tick!, /^2 requester chests do not take .*first at 1, 1\): chest_request with radius .*; 1 stay without that tick on purpose, robots would carry an item round \(first at 0, 1: coal\)$/);
  assert.match((await say(chests([{ circle: 'coal' }]), 1)).no_tick!, /^1 stay without that tick on purpose/);
  assert.equal((await say(chests([{ from_buffers: true }]), 1)).no_tick, undefined);
});

test('chest_request with radius sets only the tick, under the claims of the team; without it one chest as before', async () => {
  const seen: unknown[] = [], one = (async (_h: unknown, o: unknown) => { seen.push(o); return { ok: true }; }) as never;
  const many = (async (_h: unknown, o: { at: unknown; radius: number; claimed?: (b: unknown) => Promise<string | undefined> }) => { seen.push({ at: o.at, radius: o.radius, why: await o.claimed?.({ left_top: { x: 1, y: 2 }, right_bottom: { x: 3, y: 4 } }) }); return { ok: true }; }) as never;
  const h = { closeMap: async () => ({ ok: true }), looks: { changed: () => {} }, claimOn: async (r: unknown) => ({ reason: `claimed ${JSON.stringify(r)}` }) } as never, tool = chestTool(one, many), at = { name: 'requester-chest', x: 5, y: 6 };
  await tool.run(h, { ...at, item: 'coal', count: 4 });
  await tool.run(h, { ...at, item: '', count: 0, radius: 20 });
  assert.deepEqual(seen, [{ name: 'requester-chest', at: { x: 5, y: 6 }, item: 'coal', count: 4 }, { at: { x: 5, y: 6 }, radius: 20, why: 'claimed [{"x1":1,"y1":2,"x2":3,"y2":4}]' }]);
  for (const radius of [33, -1, 1.5]) assert.match((await tool.run(h, { ...at, item: '', count: 0, radius }) as { reason: string }).reason, /at most 32; nothing was changed/);
  assert.deepEqual([seen.length, tool.deadlineSeconds!({ radius: 5 }), tool.deadlineSeconds!({})], [2, 260, GROUND_DEADLINE_SECONDS]);
});

test('99 roboports: look_robots shows 60 and still records the read of the store', async () => {
  const ports = Array.from({ length: 99 }, (_, i) => ({ ...VIEW.ports[0]!, position: { x: i * 50, y: 0 } }));
  const bridge = { raw: async ({ code }: { code: string }) => {
    const max = Number(/"max_ports":(\d+)/.exec(code)![1]);
    return { ok: true, result: JSON.stringify({ ...VIEW, ports: ports.slice(0, max), chests: [], omitted: { ports: Math.max(0, ports.length - max), chests: 0 } }) };
  } };
  const memory = new Memory();
  const h = { looks: { p: { bridge, name: 'a' }, memory }, openMap: async () => ({ ok: true }), closeMap: async () => {}, self: async () => ({ tick: 100 }) };
  const r = await robotsTool().run(h as never, { full: true }) as unknown as { roboports: unknown[]; omitted: { ports: number } };
  assert.equal(r.roboports.length, 60);
  assert.equal(r.omitted.ports, 39);
  assert.equal(lastStore(memory, 100)?.v.ports.length, 99);
});

test('look_robots answers a summary: places and counts, no chest contents until full is asked', async () => {
  const h = { looks: EYES, openMap: async () => ({ ok: true }), closeMap: async () => {} };
  const r = await robotsTool(async () => VIEW).run(h as never, {}) as unknown as Record<string, unknown>;
  assert.ok(r.networks && r.roboports_by_network && r.chests_by_network);
  assert.deepEqual([r.roboports, r.chests], [undefined, undefined]);
  assert.match(String(r.more), /full true/);
});

test('the summary marks a roboport out of sight', async () => {
  const far = { name: 'roboport', position: { x: 200, y: 0 }, construction: 55, logistic: 25, network: 1 };
  const r = robotsSummary({ ...VIEW, ports: [...VIEW.ports, far] }) as unknown as { roboports_by_network: Record<string, string> };
  assert.equal(r.roboports_by_network['1'], '2: 0, 0 square 110; 200, 0 square 110 (not in sight)');
});

test('the summary says when its chest counts are partial, and only then', () => {
  assert.equal((robotsSummary(VIEW) as unknown as Record<string, unknown>).chests_partial, undefined);
  const r = robotsSummary({ ...VIEW, omitted: { ports: 0, chests: 7 } }) as unknown as { chests_partial: string };
  assert.equal(r.chests_partial, 'chests_by_network counts only the 1 chests read; 7 more are not counted');
});
