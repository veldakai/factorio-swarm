// Shared setup for live tests: connects the Player to a running client's bridge and the
// operator's RCON (ground truth and fixtures only; player code never uses RCON).
// Env: FSWARM_SOCK, FSWARM_PLAYER, FSWARM_RCON (host:port), FSWARM_RCON_PASS, FSWARM_SERVER_LOG.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Player } from '../../src/player.ts';
import { Rcon } from '../../src/rcon.ts';
import type { Pos } from '../../src/senses.ts';

const root = fileURLToPath(new URL('../../../', import.meta.url));
export const env = {
  sock: process.env.FSWARM_SOCK ?? root + 'runtime/clients/a1/bridge.sock',
  player: process.env.FSWARM_PLAYER ?? 'a1',
  rcon: process.env.FSWARM_RCON ?? '127.0.0.1:27115',
  pass: process.env.FSWARM_RCON_PASS ?? 'devpass',
  serverLog: process.env.FSWARM_SERVER_LOG ?? root + 'runtime/servers/dev/server.out',
};

/** Live test files share the players and the world, so only one file may run at a time (node --test runs files in parallel). */
async function takeLock(): Promise<void> {
  const dir = root + 'runtime/live.lock';
  fs.mkdirSync(root + 'runtime', { recursive: true });
  for (;;) {
    try {
      fs.mkdirSync(dir);
      fs.writeFileSync(dir + '/pid', String(process.pid));
      process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));
      return;
    } catch {
      let owner = 0; // no pid file yet: the owner is between mkdir and write
      try { owner = Number(fs.readFileSync(dir + '/pid', 'utf8')); } catch {}
      if (owner) {
        try { process.kill(owner, 0); } catch { fs.rmSync(dir, { recursive: true, force: true }); } // owner died
      }
      await new Promise((r) => setTimeout(r, 300));
    }
  }
}

export async function connect(): Promise<{ p: Player; rcon: Rcon; truth: (lua: string) => Promise<any> }> {
  await takeLock();
  const p = await Player.connect(env.sock, env.player);
  const [host, port] = env.rcon.split(':');
  const rcon = await Rcon.connect(host, Number(port), env.pass);
  /** Server-side Lua; `P` is the test player. The snippet returns a value, sent back as JSON. */
  const truth = async (lua: string) => {
    const out = await rcon.lua(`local P = game.get_player('${env.player}') rcon.print(helpers.table_to_json({(function() ${lua} end)()}))`);
    try { return JSON.parse(out)[0]; } catch { throw new Error('rcon: ' + out); }
  };
  return { p, rcon, truth };
}

/** A second player (another running client, e.g. a2) for tests that need someone else in the game. */
export const connectOther = (name: string) => Player.connect(root + `runtime/clients/${name}/bridge.sock`, name);

/** Puts the test player in a known state: no GUI, empty hands, empty inventory and crafting queue, standing on a
 *  free spot near `near` with test leftovers (chests, rocks, other players' characters are left alone) cleared. */
export async function arena(truth: (lua: string) => Promise<any>, near: Pos = { x: 0, y: 24 }): Promise<Pos> {
  const pos: Pos = await truth(`
    local s = P.surface
    P.opened = nil
    P.clear_cursor()
    P.get_main_inventory().clear()
    while P.crafting_queue_size > 0 do P.cancel_crafting{index = 1, count = P.crafting_queue[1].count} end
    local at = s.find_non_colliding_position('character', {${near.x}, ${near.y}}, 40, 1) or {${near.x}, ${near.y}}
    for _, e in ipairs(s.find_entities_filtered{position = at, radius = 12, name = {'iron-chest', 'wooden-chest', 'big-rock'}}) do e.destroy() end
    P.teleport(at)
    return P.position`);
  await new Promise((r) => setTimeout(r, 300)); // let the client see it
  return pos;
}

export const close = (a: Pos, b: Pos, eps: number) => Math.hypot(a.x - b.x, a.y - b.y) <= eps;
