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
import { useNests } from '../../src/losses-nests.ts';
import { robotsOut, robotsTool } from '../../src/robots-tool.ts';
import { DRAWN_WAIT_MS, drawnForRobots, lacksLine, leftToRobots, FORGET_MS, robotsHave, robotsLine, ROBOT_WAIT_MS } from '../../src/robots-wait.ts';
import type { Tool } from '../../src/tools.ts';
import { Memory } from '../../../rig/src/memory.ts';
import { chestToFill, spotKey, type Chest, type RobotView } from '../../../rig/src/robots.ts';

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
  const r = await robotsTool(async () => { seen.push('read'); return VIEW; }).run(h as never, {}) as unknown as { roboports: Record<string, unknown>[]; chests: Record<string, unknown>[] };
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
