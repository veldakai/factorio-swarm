// Tile placing on a COPY of a real save, in a real client: TILE_HERE runs, one landfill goes on water and one concrete on land, then a
// transport-belt (the building path). Exactly one item leaves the bag each time and one tile changes, so the floor brush is 1 x 1.
//   ./swarm lab real-save --run rig/lab/place-tile.ts --only
// OPERATOR FIXTURE (RCON, on the lab's own server only): gives the items, empties the hand, teleports the player beside the spot
// and reads the truth back. The placing itself is Player.place: mouse and keys.
import fs from 'node:fs';
import path from 'node:path';
import { serverDir, readJson, serversRoot } from '../src/paths.ts';
import { Player } from '../src/player.ts';
import { sleep } from '../src/proc.ts';
import { Rcon } from '../src/rcon.ts';
import { loadServer } from '../src/server.ts';
import { READS, type SenseRead } from '../src/sense-smoke.ts';

/** The server this lab run made: its marker names this process. */
function labServer() {
  const name = fs.readdirSync(serversRoot()).find((n) => n.startsWith('rsv-') && readJson<{ owner?: number }>(path.join(serverDir(n), 'real-save.json'))?.owner === process.pid);
  if (!name) throw new Error('no lab server of this run: start it with swarm lab real-save');
  return loadServer(name);
}

/** A spot on charted ground near the player with an empty 7 x 7 around it, and where to stand (3 tiles off, on land). water: the spot is water with land within 3 tiles. */
const SPOT = (who: string, water: boolean) => `local P = game.get_player('${who}') local s, f = P.surface, P.force
local WATER = {'water','deepwater','water-green','deepwater-green','water-shallow','water-mud'}
local function wet(x, y) return s.get_tile(x, y).collides_with('water_tile') end
local function free(x, y, r) return s.count_entities_filtered{area = {{x - r, y - r}, {x + r + 1, y + r + 1}}, type = {'character', 'resource', 'corpse'}, invert = true, limit = 1} == 0 end
local spots = s.find_tiles_filtered{position = P.position, radius = 400, ${water ? "name = {'water','deepwater'}" : "name = {'grass-1','grass-2','grass-3','grass-4','dirt-1','dirt-2','dirt-3','dirt-4','dirt-5','dirt-6','dirt-7','dry-dirt','sand-1','sand-2','sand-3','red-desert-0','red-desert-1','red-desert-2','red-desert-3'}"}, limit = 40000}
for _, t in ipairs(spots) do
  local x, y = t.position.x, t.position.y
  if f.is_chunk_charted(s, {math.floor(x / 32), math.floor(y / 32)}) and free(x, y, 1) then
    for _, d in ipairs({{-3, 0}, {3, 0}, {0, -3}, {0, 3}}) do
      local sx, sy = x + d[1], y + d[2]
      if not wet(sx, sy) and free(sx, sy, 0) and (not ${water} or not wet(x + d[1] * 2 / 3, y + d[2] * 2 / 3) or not wet(x + d[1] / 3, y + d[2] / 3)) then
        rcon.print(helpers.table_to_json{x = x + 0.5, y = y + 0.5, sx = sx + 0.5, sy = sy + 0.5}) return
      end
    end
  end
end
rcon.print('{}')`;

const AROUND = (x: number, y: number) => `local s, l = game.surfaces[1], {} for dy = -3, 3 do for dx = -3, 3 do l[#l + 1] = s.get_tile(${Math.floor(x)} + dx, ${Math.floor(y)} + dy).name end end rcon.print(helpers.table_to_json(l))`;

const place: SenseRead = {
  name: 'place-tile', file: 'player.ts',
  async run(s) {
    const info = labServer();
    const rcon = await Rcon.connect('127.0.0.1', info.rconPort, info.rconPassword);
    const p = new Player(s.b, s.player), who = s.player;
    const run = async (lua: string) => (await rcon.lua(lua.replace(/\n/g, ' '))).trim();
    const json = async (lua: string) => { const t = await run(lua); try { return JSON.parse(t); } catch { throw new Error(`rcon: ${t.slice(0, 300)}`); } };
    const count = async (item: string) => Number(await run(`rcon.print(game.get_player('${who}').get_item_count('${item}'))`));
    try {
      const up = await p.ready();
      if (!up.ok) throw new Error(up.reason);
      console.log('tile items of the game:', await run(`local l = {} for n, i in pairs(prototypes.item) do if i.place_as_tile_result then l[#l + 1] = n end end rcon.print(table.concat(l, ' '))`));
      for (const [item, water] of [['landfill', true], ['concrete', false], ['transport-belt', false]] as const) {
        const at = await json(SPOT(who, water));
        if (at.x === undefined) throw new Error(`no free spot for ${item}`);
        const given = await run(`local P = game.get_player('${who}') P.clear_cursor() local n = P.insert{name = '${item}', count = 5} P.teleport({${at.sx}, ${at.sy}}) rcon.print(n)`);
        if (given !== '5') throw new Error(`fixture: ${given} ${item} fit in the bag`);
        for (const end = Date.now() + 10_000; ; await sleep(200)) {
          const me = await p.self();
          if (Math.hypot(me.position.x - at.sx, me.position.y - at.sy) < 1) break;
          if (Date.now() > end) throw new Error('the client does not see the new place');
        }
        await sleep(500);
        const n0 = await count(item), before: string[] = await json(AROUND(at.x, at.y));
        const r = await p.place(item, { x: at.x, y: at.y });
        await sleep(500);
        const n1 = await count(item), after: string[] = await json(AROUND(at.x, at.y));
        const changed = after.filter((t, i) => t !== before[i]).length, hand = (await p.self()).cursor;
        const there = item === 'transport-belt' ? await run(`rcon.print(game.surfaces[1].count_entities_filtered{name = 'transport-belt', position = {${at.x}, ${at.y}}})`) : '';
        console.log(`PLACE ${item} at ${at.x}, ${at.y}: ok=${r.ok}${r.ok ? '' : ` (${r.reason})`}, tile ${before[24]} -> ${after[24]}, tiles changed in 7x7: ${changed}, bag ${n0} -> ${n1}, hand ${hand ? hand.name : 'empty'}${there ? `, belts there: ${there}` : ''}`);
        const good = r.ok && n0 - n1 === 1 && !hand && (item === 'transport-belt' ? there === '1' : changed === 1 && before[24] !== after[24]);
        if (!good) throw new Error(`${item}: not as expected`);
      }
      return { placed: 3 };
    } finally { rcon.close(); }
  },
};

export default [READS.find((r) => r.name === 'TILE_HERE')!, place] satisfies SenseRead[];
