// Live: cancel_craft on a long crafting queue whose front entries finish while it works: the third and the last entry go, nothing
// else, the opened list is closed afterwards, and the world can be clicked again (a walk, a placed chest).
import '../../src/live-guard.ts';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { connect, arena, close } from './fixture.ts';

let ctx: Awaited<ReturnType<typeof connect>>;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
before(async () => {
  ctx = await connect();
  for (let i = 0; i < 4; i++) { try { await ctx.truth('return 1'); break; } catch { await sleep(1000); } }
});
after(async () => { await arena(ctx.truth); ctx.p.close(); ctx.rcon.close(); });

test('34 entries: cancel the third and the last while the first ones finish; then walk and place a chest', { timeout: 120_000 }, async () => {
  const { p, truth } = ctx;
  await arena(truth);
  // entry 3 is the only iron chest, the last (34th) the only furnace: more than the HUD shows, also after some have gone; the first two take about a second each
  await truth(`P.force.recipes['copper-cable'].enabled = true P.insert{name = 'iron-plate', count = 1500} P.insert{name = 'copper-plate', count = 700} P.insert{name = 'stone', count = 50}
    local q = function(r, n) P.begin_crafting{recipe = r, count = n} end
    q('iron-gear-wheel', 3) q('copper-cable', 3) q('iron-chest', 2)
    for i = 1, 15 do q('iron-gear-wheel', 30) q('copper-cable', 30) end
    q('stone-furnace', 2) return 1`);
  await sleep(500);
  const names = "local o = {} for i, e in ipairs(P.crafting_queue or {}) do o[i] = e.recipe end return o";
  const start: string[] = await truth(names);
  assert.equal(start.length, 34, start.join());
  assert.equal(start[2], 'iron-chest');
  const hud = async () => (p as any).queueSlots() as Promise<{ at: unknown[]; button: { x: number } | null }>;
  const shut = await hud();
  assert.ok(shut.at.length < 34 && shut.button, 'the HUD shows only part of the queue');

  for (const recipe of ['iron-chest', 'stone-furnace']) {
    const r = await p.cancelCraft(recipe) as any;
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.cancelled, 2, JSON.stringify(r));
    assert.equal(r.also_cancelled, undefined, JSON.stringify(r));
    const now = await hud();
    const size: number = await truth('return P.crafting_queue_size');
    assert.ok(size > 28, `still more than the HUD shows: ${size}`);
    assert.ok(now.button && now.at.length === shut.at.length && close({ x: now.button.x, y: 0 }, { x: shut.button.x, y: 0 }, 2), `the list is closed: ${now.at.length} slots of ${size}`);
  }
  const left: string[] = await truth(names);
  assert.equal(left.filter((n) => n === 'iron-gear-wheel').length + left.filter((n) => n === 'copper-cable').length, left.length, left.join());
  assert.ok(left.length >= 29, `only the first two finished besides the cancelled: ${left.length}`);

  const from = (await p.self()).position;
  const w = await p.walkTo({ x: from.x + 6, y: from.y });
  assert.equal(w.ok, true, JSON.stringify(w));
  await truth("P.insert{name = 'iron-chest', count = 1} return 1");
  await sleep(500);
  const at = (await p.self()).position;
  const c = await p.place('iron-chest', { x: Math.floor(at.x) + 2.5, y: Math.floor(at.y) + 0.5 });
  assert.equal(c.ok, true, JSON.stringify(c));
  assert.ok((await truth('return P.crafting_queue_size')) >= 20, 'no click on the world cancelled a craft');
});
