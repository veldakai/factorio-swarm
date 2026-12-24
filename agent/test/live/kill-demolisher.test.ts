// Live: the kill_demolisher tool through the tool guard and the guarded hands over the real Player, on Vulcanus as the game makes it: a dry run
// builds nothing, then 100 gun turrets kill the small demolisher nearest to the start, nobody dies and nothing is left standing.
// The demolisher comes when it finds a bait, so this takes 4 to 15 minutes. Several areas: run it again on the same server.
import '../../../rig/src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { connect } from '../../../rig/test/live/fixture.ts';
import { Looks } from '../../../rig/src/looks.ts';
import { readPlace } from '../../../rig/src/place.ts';
import { Board } from '../../src/board.ts';
import { guardTools } from '../../src/board-tools.ts';
import { guardHands } from '../../src/hands-guard.ts';
import { Ownership } from '../../src/ownership.ts';
import { defaultTools } from '../../src/tools.ts';

const { p, truth, rcon } = await connect();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'killlive-'));
after(async () => { await p.releaseAll().catch(() => {}); await p.closeGui().catch(() => {}); p.close(); rcon.close(); fs.rmSync(dir, { recursive: true, force: true }); });
const settle = (ms: number) => new Promise((r) => setTimeout(r, ms));

test('100 gun turrets and 900 piercing magazines free the area of a small demolisher', { timeout: 40 * 60_000 }, async () => {
  const at: { x: number; y: number; sx: number; sy: number } = await truth(`local s, f = game.planets.vulcanus.surface or game.planets.vulcanus.create_surface(), P.force
    s.request_to_generate_chunks({0, 0}, 11) s.force_generate_chunk_requests() s.always_day = true
    for i = 1, 5 do f.technologies['physical-projectile-damage-' .. i].researched = true end
    for i = 1, 4 do f.technologies['weapon-shooting-speed-' .. i].researched = true end
    local best
    for _, t in ipairs(s.get_territories()) do local u = t.get_segmented_units()[1]
      if u and u.prototype.name == 'small-demolisher' then for _, c in ipairs(t.get_chunks()) do local x, y = c.x * 32 + 16, c.y * 32 + 16 local d = x * x + y * y
        if math.abs(x) < 280 and math.abs(y) < 280 and (not best or d < best.d) then best = {d = d, x = x, y = y} end end end
    end
    local k = 1 - 60 / math.sqrt(best.d) local q = s.find_non_colliding_position('character', {best.x * k, best.y * k}, 40, 0.5)
    P.teleport(q, s) f.chart(s, {{-340, -340}, {340, 340}})
    P.opened = nil P.clear_cursor() P.get_main_inventory().clear()
    P.insert{name = 'gun-turret', count = 100} P.insert{name = 'piercing-rounds-magazine', count = 900} P.insert{name = 'pipe', count = 10}
    return {x = best.x, y = best.y, sx = q.x, sy = q.y}`);
  await settle(3000);
  await readPlace(p.bridge, p.name);
  const board = new Board(dir), hands = guardHands(Object.assign(p, { looks: new Looks(p) }), { board, agent: 'a1', own: new Ownership(dir, 'a1'), mode: 'norm' });
  const tool = guardTools(defaultTools(), board, 'a1').get('kill_demolisher')!;
  const call = (dry_run: boolean) => tool.run(hands, { x: at.x, y: at.y, dry_run }) as Promise<any>;
  const standing = () => truth("return #P.surface.find_entities_filtered{name = 'gun-turret'}");

  const dry = await call(true);
  assert.equal(dry.ok, true, JSON.stringify(dry));
  assert.equal(dry.needs.turrets, 100);
  assert.equal(dry.missing, undefined);
  assert.equal(await standing(), 0);

  // as an agent does: the same call again as long as it says so, it goes on where the last one ended
  const t0 = Date.now();
  let r = await call(false), calls = 1;
  for (; calls < 6 && !r.killed && /call again/i.test(`${r.reason} ${r.next}`); calls++) { console.log(r.reason); r = await call(false); }
  console.log(`${calls} calls, ${Math.round((Date.now() - t0) / 1000)} s, load ${os.loadavg().map((x) => x.toFixed(0)).join(' ')}: ${JSON.stringify(r)}`);
  assert.equal(r.killed, true, JSON.stringify(r));
  assert.ok(r.turrets_lost < 60, JSON.stringify(r));
  assert.equal(await standing(), 0);
  // some may never have found a place and stayed in the bag: what is not lost is in it, and what came back was put down
  assert.equal(await truth("return P.get_main_inventory().get_item_count('gun-turret')"), 100 - r.turrets_lost);
  assert.equal(r.turrets_back, r.turrets_placed - r.turrets_lost, JSON.stringify(r));
  assert.ok(r.lowest_health > 50, JSON.stringify(r));
});
