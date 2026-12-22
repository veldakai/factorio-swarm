// Live: the build_plan tool through the tool guard and the guarded hands over the real Player: it builds, the pieces are recorded as this
// agent's own and remembered, a human's furnace is left alone, and a chat line stops it between two entities.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { connect, arena } from '../../../rig/test/live/fixture.ts';
import { Looks } from '../../../rig/src/looks.ts';
import { Board } from '../../src/board.ts';
import { guardTools } from '../../src/board-tools.ts';
import { guardHands } from '../../src/hands-guard.ts';
import { Ownership } from '../../src/ownership.ts';
import { defaultTools } from '../../src/tools.ts';

const { p, truth, rcon } = await connect();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'planlive-'));
after(async () => { await p.releaseAll().catch(() => {}); await p.closeGui().catch(() => {}); p.close(); rcon.close(); fs.rmSync(dir, { recursive: true, force: true }); });
const looks = new Looks(p);
const own = new Ownership(dir, 'a1');
const hands = guardHands(Object.assign(p, { looks }), { board: new Board(dir), agent: 'a1', own, mode: 'norm' });
let chat = false;
const tool = guardTools(defaultTools({ interrupted: async () => chat }), new Board(dir), 'a1').get('build_plan')!;
const run = (entities: unknown[], at: { x: number; y: number }, more: object = {}) =>
  tool.run(hands, { entities, anchor_x: at.x, anchor_y: at.y, dry_run: false, partial: false, reason: '', ...more }) as Promise<any>;
const count = () => truth("return P.surface.count_entities_filtered{name = {'stone-furnace', 'inserter', 'small-electric-pole'}, position = P.position, radius = 30}");

const home = await arena(truth);
const o = { x: Math.floor(home.x), y: Math.floor(home.y) };
await truth(`for _, e in ipairs(P.surface.find_entities_filtered{position = P.position, radius = 30}) do if e.type ~= 'character' then e.destroy() end end
  P.insert{name = 'stone-furnace', count = 10} P.insert{name = 'inserter', count = 10} P.insert{name = 'small-electric-pole', count = 5} return true`);
await new Promise((r) => setTimeout(r, 1000));
const row = [0, 1, 2].flatMap((k) => [{ name: 'stone-furnace', x: 2 + 3 * k, y: -4 }, { name: 'inserter', x: 1.5 + 3 * k, y: -2.5, direction: 'north' }]);

test('through both guards: built, owned, remembered; a waiting chat line stops it and the next call finishes', async () => {
  chat = true;
  const cut = await run(row, o);
  assert.deepEqual([cut.ok, cut.interrupted, cut.placed], [true, 'chat', {}], JSON.stringify(cut));
  assert.equal(await count(), 0);
  chat = false;
  const r = await run(row, o);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual([r.placed, r.already_there], [{ 'stone-furnace': 3, inserter: 3 }, 0]);
  assert.equal(await count(), 6);
  assert.ok(own.owns('stone-furnace', { x: o.x + 2, y: o.y - 4 }));
  assert.equal(looks.memory.keys('placed').length, 6);
});

test('a furnace someone else built in the way stays, and the answer says so', async () => {
  await truth(`P.surface.create_entity{name = 'stone-furnace', position = {${o.x + 3}, ${o.y + 5}}, force = P.force} return true`);
  await new Promise((r) => setTimeout(r, 600));
  const r = await run([{ name: 'stone-furnace', x: 2, y: 5 }, { name: 'small-electric-pole', x: 6.5, y: 5.5 }], o);
  assert.equal(r.ok, false);
  assert.match(r.failed[0].reason, /stone-furnace at .* in the way/);
  assert.equal(await count(), 7);
});
