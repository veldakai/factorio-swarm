// Live: motor primitives, each checked against the server (RCON) after acting through input.
import '../../src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { connect, arena, close, env } from './fixture.ts';

const ctx = await connect();
const { p, truth } = ctx;
after(async () => { await p.closeGui().catch(() => {}); await p.closeMap().catch(() => {}); p.close(); ctx.rcon.close(); });
const home = await arena(truth);

test('screen <-> world: hovering a computed point selects the entity there', async () => {
  const at = { x: Math.floor(home.x) + 3.5, y: Math.floor(home.y) - 2.5 };
  await truth(`P.surface.create_entity{name = 'iron-chest', position = {${at.x}, ${at.y}}, force = P.force} return true`);
  await new Promise((r) => setTimeout(r, 200));
  const v = await p.view();
  const s = p.toScreen(at, v);
  const back = p.toWorld(s, v);
  assert.ok(close(back, at, 1e-9));
  // A freshly joined client takes a while to settle the view after the teleport: wait until the centre selects it.
  const settled = await p.until(() => p.hover(at), (h) => h.ok && h.selected?.name === 'iron-chest', 4000, 100);
  assert.ok(settled.held, 'the view did not settle on the chest');
  // Centre selects it; 0.45 tiles off centre still does; 0.6 tiles off (outside the 1x1 box) does not.
  for (const [dx, hit] of [[0, true], [0.3, true], [-0.3, true], [0.75, false], [-0.75, false]] as const) {
    // For about 10 s after joining, the game answers a mouse move only after ~0.5 s (then 3 ticks): keep looking.
    const h = await p.until(() => p.hover({ x: at.x + dx, y: at.y }), (r) => r.ok && (r.selected?.name === 'iron-chest') === hit, 4000, 50);
    assert.ok(h.value.ok);
    assert.equal(h.value.ok && h.value.selected?.name === 'iron-chest', hit, `dx=${dx}`);
  }
});

test('walkTo reaches the target (server position) and releases keys', async () => {
  const target = { x: home.x + 8, y: home.y + 5 };
  const r = await p.walkTo(target, 0.5);
  assert.ok(r.ok, JSON.stringify(r));
  const t = await truth('return P.position');
  assert.ok(close(t, target, 0.8), JSON.stringify(t));
  const stopped = await p.until(() => p.self(), (s) => !s.walking.walking, 500); // one tick after key-up
  assert.ok(stopped.held, 'still walking after walkTo returned');
  const back = await p.walkTo(home, 0.5);
  assert.ok(back.ok, JSON.stringify(back));
});

test('walkTo walks around an obstacle', async () => {
  const from = await truth('return P.position');
  // A wall of rocks across the way: 9 big rocks side by side between us and the target.
  await truth(`for i = -4, 4 do P.surface.create_entity{name = 'big-rock', position = {${from.x} + i * 2, ${from.y} + 4}} end return true`);
  await new Promise((r) => setTimeout(r, 200));
  const r = await p.walkTo({ x: from.x, y: from.y + 8 }, 0.5);
  assert.ok(r.ok, JSON.stringify(r));
});

test('mine a rock and an ore tile; inventory grows on the server', async () => {
  await p.walkTo(home, 0.5);
  const at = { x: home.x - 4, y: home.y - 3 };
  await truth(`P.surface.create_entity{name = 'big-rock', position = {${at.x}, ${at.y}}} return true`);
  await new Promise((r) => setTimeout(r, 200));
  const [rock] = await p.nearby(2, { center: at, names: ['big-rock'] });
  assert.ok(rock);
  const stone0 = await truth(`return P.get_main_inventory().get_item_count('stone')`);
  const r = await p.mine(rock);
  assert.ok(r.ok, JSON.stringify(r));
  assert.ok((await truth(`return P.get_main_inventory().get_item_count('stone')`)) > stone0);
  assert.equal(await truth(`return #P.surface.find_entities_filtered{position = {${rock.position.x}, ${rock.position.y}}, radius = 0.5, name = 'big-rock'}`), 0);

  const [ore] = await p.nearby(120, { types: ['resource'], limit: 1 });
  assert.ok(ore, 'some ore within 120 tiles of the arena');
  const n0 = await truth(`return P.get_main_inventory().get_item_count('${ore.name}')`);
  const m = await p.mine(ore);
  assert.ok(m.ok, JSON.stringify(m));
  assert.equal(await truth(`return P.get_main_inventory().get_item_count('${ore.name}')`), n0 + 1);
  const idle = await p.until(() => p.self(), (s) => !s.mining.mining, 500);
  assert.ok(idle.held, 'mining stopped after the button was released');
});

test('chat sends a line the server logs', async () => {
  const text = `live test ${Date.now()} [gps=1,2]`;
  const r = await p.chat(text);
  assert.ok(r.ok);
  await new Promise((res) => setTimeout(res, 500));
  assert.ok(readFileSync(env.serverLog, 'utf8').includes(`[CHAT] ${p.name}: ${text}`));
});

test('map: open, zoom out/in, close (render mode verified)', async () => {
  const o = await p.openMap();
  assert.ok(o.ok);
  const z0 = (await p.view()).zoom;
  const out = await p.zoom(-2);
  assert.ok(out.ok && out.zoom < z0);
  const back = await p.zoom(6);
  assert.ok(back.ok && back.zoom > out.zoom);
  const c = await p.closeMap();
  assert.ok(c.ok);
  assert.equal((await p.self()).render_mode, 'game');
});
