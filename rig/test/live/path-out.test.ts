// Live: two boilers, a pipe, two steam engines and a pole in the gap. The way the hands walk in is walked out again.
import '../../src/live-guard.ts';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { arena, close, connect } from './fixture.ts';

let open: Awaited<ReturnType<typeof connect>> | undefined;
after(() => { open?.p.close(); open?.rcon.close(); }); // open connections keep the process, and its client lock, alive

test('walk in past the pole to beside the boiler, and walk out again', { timeout: 300000 }, async () => {
  const { p, truth } = (open = await connect());
  const at = await arena(truth, { x: 0, y: 24 });
  const ox = 2 * Math.round(at.x / 2), oy = 2 * Math.round(at.y / 2) + 70; // the arrangement's origin, clear of the arena
  const pos = (x: number, y: number) => ({ x: ox + x, y: oy + y });
  const stands: [string, number, number][] = [['boiler', 0.5, -58], ['boiler', 4.5, -58], ['pipe', 2.5, -57.5],
    ['steam-engine', 0.5, -61.5], ['steam-engine', 4.5, -61.5], ['small-electric-pole', 2.5, -63.5]];
  const area = `{{${ox - 16}, ${oy - 88}}, {${ox + 36}, ${oy - 32}}}`;
  const clear = () => truth(`for _, e in ipairs(P.surface.find_entities_filtered{area = ${area}}) do if e.type ~= 'character' then e.destroy() end end return true`);
  await clear();
  try {
    await truth(`local s = P.surface
      s.request_to_generate_chunks({${ox}, ${oy - 60}}, 3) s.force_generate_chunk_requests()
      local tiles = {}
      for x = ${ox - 16}, ${ox + 35} do for y = ${oy - 88}, ${oy - 33} do tiles[#tiles + 1] = {name = 'grass-1', position = {x, y}} end end
      s.set_tiles(tiles)
      for _, e in ipairs(s.find_entities_filtered{area = ${area}}) do if e.type ~= 'character' then e.destroy() end end
      ${stands.map(([n, x, y]) => `assert(s.create_entity{name = '${n}', position = {${ox + x}, ${oy + y}}, force = P.force}, '${n}')`).join(' ')}
      P.teleport({${ox + 6}, ${oy - 72}})
      return true`);
    await new Promise((r) => setTimeout(r, 1000));
    const inside = pos(1.99, -57.99);
    const go = async (to: { x: number; y: number }, what: string) => {
      const r = await p.walkTo(to, 0.5, 60000, 4, false); // the near planner alone: the long way over the map would hide a miss
      const where: { x: number; y: number } = await truth('return P.position');
      console.log(what, JSON.stringify(r), 'server', where.x - ox, where.y - oy);
      assert.ok(r.ok, what + ': ' + JSON.stringify(r));
      assert.ok(close(where, to, 0.7), what);
    };
    await go(inside, 'in');
    // The targets lie south: straight steering pushes into the pipe and the boiler, so only a planned way north gets out.
    for (const [x, y] of [[2.5, -48], [14, -50], [-12, -52]]) {
      await truth(`P.teleport({${inside.x}, ${inside.y}}) return true`);
      await new Promise((r) => setTimeout(r, 500));
      await go(pos(x, y), `out to ${x},${y}`);
      await go(inside, `back in from ${x},${y}`);
    }
  } finally {
    await clear();
    await p.releaseAll();
  }
});
