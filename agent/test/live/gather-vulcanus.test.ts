// Live: gather on Vulcanus from the middle of the starting area, through the guarded hands and the tool, as an agent plays: calcite, rocks, ash trees, and
// wood, which does not grow there. Needs an own server and client; the fixture makes the planet, charts it and sets the character down on it.
import '../../../rig/src/live-guard.ts';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { connect, env } from '../../../rig/test/live/fixture.ts';
import { Looks } from '../../../rig/src/looks.ts';
import { Memory } from '../../../rig/src/memory.ts';
import { Board } from '../../src/board.ts';
import { guardTools } from '../../src/board-tools.ts';
import { guardHands } from '../../src/hands-guard.ts';
import { Ownership } from '../../src/ownership.ts';
import { defaultTools } from '../../src/tools.ts';
import { callTool } from '../../src/loop.ts';

const ctx = await connect();
const { p, truth } = ctx;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gather-vulcanus-'));
const board = new Board(dir);
const hands = guardHands(Object.assign(p, { looks: new Looks(p, new Memory()) }), { board, agent: p.name, own: new Ownership(dir, p.name), mode: 'norm' });
const tool = guardTools(defaultTools({ interrupted: async () => false }), board, p.name).get('gather')!;
const measured: string[] = [];
const bag = () => truth('local o = {} for _, i in ipairs(P.get_main_inventory().get_contents()) do o[i.name] = i.count end return o') as Promise<Record<string, number>>;

/** Puts the character with an empty bag on free ground near a place of Vulcanus and waits until the client shows it. */
async function stand(x: number, y: number) {
  const at = await truth(`local s = game.planets.vulcanus.surface P.get_main_inventory().clear()
    P.teleport(s.find_non_colliding_position('character', {${x}, ${y}}, 60, 1), s) return P.position`);
  const seen = await p.until(() => p.self(), (s) => Math.hypot(s.position.x - at.x, s.position.y - at.y) < 1, 10_000);
  assert.ok(seen.held, 'the client shows the new place');
  await new Promise((r) => setTimeout(r, 1500));
}
async function gather(resource: string, count: number) {
  const t = Date.now();
  let health = Infinity, running = true;
  const watch = (async () => { while (running) { health = Math.min(health, await truth('return P.character and P.character.health or 0').catch(() => Infinity)); await new Promise((r) => setTimeout(r, 500)); } })();
  const r = (await callTool(tool, hands, { resource, count }, { limitMs: 215_000 })).result as any;
  const seconds = (Date.now() - t) / 1000;
  running = false; await watch;
  measured.push(`${resource}: ${r.gathered} of ${count} in ${seconds.toFixed(0)} s ${JSON.stringify(r.gained ?? {})}${r.ok ? '' : ' ' + r.reason}${r.next ? ' ' + r.next : ''}`);
  return { r, seconds, health };
}

before(async () => {
  await truth(`local s = game.planets.vulcanus.surface or game.planets.vulcanus.create_surface()
    s.request_to_generate_chunks({0, 0}, 8) s.force_generate_chunk_requests()
    P.force.chart(s, {{-230, -230}, {230, 230}})
    for _, e in ipairs(s.find_entities_filtered{type = 'fire'}) do e.destroy() end return true`);
});
after(async () => {
  console.log('measured: ' + measured.join(' | '));
  await p.releaseAll().catch(() => {}); p.close(); ctx.rcon.close(); fs.rmSync(dir, { recursive: true, force: true });
});

test('wood: refused at once, ash-tree is named', async () => {
  await stand(0, 0);
  const { r, seconds } = await gather('wood', 20);
  assert.equal(r.ok, false);
  assert.match(r.reason, /^no wood on vulcanus: .*gather ash-tree/);
  assert.ok(seconds < 3, String(seconds));
});

test('rock: 20 rocks from the landing place, what they gave is what the bag holds', async () => {
  await stand(0, 0);
  const { r } = await gather('rock', 20);
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.gathered, 20, JSON.stringify(r));
  assert.deepEqual(r.gained, await bag());
  assert.ok(r.gained['tungsten-ore'] > 0 && r.gained['iron-ore'] > 0);
});

test('ash-tree: 25 trees, 2 carbon each', async () => {
  await stand(0, 0);
  const { r, health } = await gather('ash-tree', 25);
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual([r.gathered, r.gained], [25, { carbon: 50 }], JSON.stringify(r));
  assert.deepEqual(await bag(), { carbon: 50 });
  assert.equal(health, 250, 'a flaming ash tree leaves a fire when mined: none was taken');
});

test('calcite: 60 from the nearest patch', async () => {
  const c = await truth(`local best, d = nil, nil for _, e in ipairs(game.planets.vulcanus.surface.find_entities_filtered{name = 'calcite'}) do
    local n = e.position.x ^ 2 + e.position.y ^ 2 if not d or n < d then best, d = e.position, n end end return best`);
  assert.ok(c, 'there is calcite near the start');
  await stand(c.x * 0.7, c.y * 0.7); // on the way there from the middle
  const { r } = await gather('calcite', 60);
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.gathered, 60, JSON.stringify(r));
  assert.deepEqual(await bag(), { calcite: 60 });
});

test('the server log has no desync line', () => assert.ok(!/desync/i.test(fs.readFileSync(env.serverLog, 'utf8'))));
