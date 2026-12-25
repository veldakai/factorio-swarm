// Live: labs that lack one kind of pack. A run with a scripted model (it only looks) and no word about research from it: the duty puts
// first what has its packs, brings the ordered technology back when its packs suffice, and says on the board when nothing can run.
// Env as rig/test/live/fixture.ts; game speed 1, the 3 minutes between changes are skipped on this process's clock.
import '../../../rig/src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { connect, arena } from '../../../rig/test/live/fixture.ts';
import { modalOpen } from '../../../rig/src/research.ts';
import { Board, HUMAN_PREFIX } from '../../src/board.ts';
import { calls, say, ScriptedModel } from '../../src/model.ts';
import { CHANGE_MS } from '../../src/research-order.ts';
import { LOOK_MS } from '../../src/research-duty.ts';
import { connectPlayer, executeRun } from '../../src/run.ts';

const ctx = await connect();
const { p, truth } = ctx, realNow = Date.now;
let skew = 0;
Date.now = () => realNow() + skew;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'research-live-'));
after(async () => {
  await truth("local f = P.force f.research_queue = {} for _, x in pairs(f.technologies) do x.researched = false end f.reset_technology_effects() return true").catch(() => {}); // the labs' speed as before
  if (process.env.KEEP) fs.cpSync(path.join(dir, 'traces'), process.env.KEEP, { recursive: true }); await p.releaseAll().catch(() => {}); await p.closeGui().catch(() => {}); p.close(); ctx.rcon.close(); fs.rmSync(dir, { recursive: true, force: true }); });
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const LASER = 'laser-weapons-damage-3', ROBOTS = 'worker-robots-speed-4', INSERTER = 'inserter-capacity-bonus-4', LABS = 4;

type Truth = { queue: string[]; progress: number; saved: number; working: number };
const state = (): Promise<Truth> => truth(`local f, q, w = P.force, {}, 0 for _, t in ipairs(f.research_queue) do q[#q + 1] = t.name end
  for _, l in ipairs(P.surface.find_entities_filtered{name = 'lab'}) do if l.status == defines.entity_status.working then w = w + 1 end end
  return {queue = q, progress = f.research_progress, saved = f.technologies['${LASER}'].saved_progress, working = w}`);

test('labs without military packs: robots speed runs meanwhile, the ordered laser damage comes back, and nothing to run is one line', { timeout: 540_000 }, async (t) => {
  const home = await arena(truth, { x: 0, y: 24 }), o = { x: Math.floor(home.x), y: Math.floor(home.y) }, area = `{{${o.x - 20}, ${o.y - 20}}, {${o.x + 20}, ${o.y + 20}}}`;
  const lab = { name: 'lab', x: o.x + 3.5, y: o.y - 3.5 }, chest = { name: 'iron-chest', x: o.x + 0.5, y: o.y + 3.5 }, maker = { name: 'assembling-machine-2', x: o.x - 3.5, y: o.y + 2.5 };
  await truth(`local s, f = P.surface, P.force game.speed = 1 f.chart(s, ${area})
    for _, e in ipairs(s.find_entities_filtered{area = ${area}}) do if e.type ~= 'character' then e.destroy() end end
    local tiles = {} for x = ${o.x - 20}, ${o.x + 20} do for y = ${o.y - 20}, ${o.y + 20} do tiles[#tiles + 1] = {name = 'grass-1', position = {x, y}} end end s.set_tiles(tiles)
    f.research_queue = {} for _, x in pairs(f.technologies) do x.researched = true end
    for _, n in ipairs({'${LASER}', '${ROBOTS}', '${INSERTER}'}) do f.technologies[n].researched = false f.technologies[n].saved_progress = 0 end
    for _ = 1, 12 do for _, x in pairs(f.technologies) do for _, q in pairs(x.prerequisites) do if not q.researched then x.researched = false end end end end -- the screen lists one level of an upgrade: not a later one
    f.laboratory_speed_modifier = 0
    local function put(n, x, y) return s.create_entity{name = n, position = {x, y}, force = f} end
    for i = 0, ${LABS - 1} do local l = put('lab', ${lab.x} + 4 * (i % 2), ${lab.y} - 4 * math.floor(i / 2)) for _, k in ipairs({'automation', 'logistic', 'chemical', 'utility'}) do l.insert{name = k .. '-science-pack', count = 10} end end
    put('substation', ${o.x + 5.5 + 5}, ${o.y - 5.5}) local e = put('electric-energy-interface', ${o.x + 11}, ${o.y - 9}) e.electric_buffer_size = 1e9 e.power_production = 1e6 e.power_usage = 0 e.energy = 1e9
    put('iron-chest', ${chest.x}, ${chest.y}).insert{name = 'utility-science-pack', count = 100}
    put('assembling-machine-2', ${maker.x}, ${maker.y}).set_recipe('logistic-science-pack')
    local st = f.get_item_production_statistics(s) st.clear() for _, k in ipairs({'automation', 'logistic', 'chemical', 'utility', 'production', 'military'}) do st.on_flow(k .. '-science-pack', 1) end
    f.add_research('${LASER}') return true`);
  await wait(1500);
  const board = new Board(path.join(dir, 'run'));
  assert.ok((await board.addPlan(HUMAN_PREFIX + 'owner', `NOW otto: research ${LASER} first`)).ok);
  const shut = async () => { assert.equal(await modalOpen(p), 'closed'); assert.equal((await p.self()).opened, 'none'); };

  const notes: string[] = [], seen: Record<string, Truth> = {}, took: Record<string, number> = {};
  const look = () => calls([['open_entity', lab], ['close_gui', {}], ['look_at', { ...chest, refresh: true }], ['look_at', { ...maker, refresh: true }]]);
  let stage = 0, from = 0, steps = 0;
  const next = () => { stage++; from = realNow(); };
  /** What the agent does: it looks once, then only glances. The fixtures change the packs between two steps. */
  const turn = async (q: { messages: unknown[] }) => {
    if (process.env.SHOW) console.log(stage, steps, JSON.stringify(q.messages.at(-1)).slice(0, 700));
    await wait(2000);
    const now = await state(), late = realNow() - from > 110_000;
    if (stage === 0) { next(); return look(); }
    if (stage === 1) { next(); return calls([['start_research', { names: [INSERTER], first: true }]]); } // no order of this agent's
    if (stage === 2) { notes.push(JSON.stringify(q.messages.slice(-3))); seen.asked = now; next(); }
    if (stage === 3 && (now.queue[0] === ROBOTS || late)) { await wait(4000); took.away = realNow() - from; seen.away = await state(); await shut(); next(); }
    if (stage === 4) { // military packs come: enough for the four labs
      await truth(`for _, l in ipairs(P.surface.find_entities_filtered{name = 'lab'}) do l.insert{name = 'military-science-pack', count = 40} end return true`);
      await wait(1000); skew += CHANGE_MS; next(); return look();
    }
    if (stage === 5 && (now.queue[0] === LASER || late)) { await wait(4000); took.back = realNow() - from; seen.back = await state(); await shut(); next(); }
    if (stage === 6) { // nothing but red is left
      await truth(`for _, l in ipairs(P.surface.find_entities_filtered{name = 'lab'}) do l.get_inventory(defines.inventory.lab_input).clear() l.insert{name = 'automation-science-pack', count = 10} end
        P.surface.find_entities_filtered{name = 'iron-chest', position = {${chest.x}, ${chest.y}}, radius = 1}[1].clear_items_inside() return true`);
      await wait(1000); skew += LOOK_MS; next(); return look();
    }
    const lines = await said();
    if (stage === 7 && (lines.length || late)) { seen.none = now; await shut(); return say('done'); }
    return ++steps > 170 ? say('done') : calls([['glance', {}]]);
  };
  const said = async () => (JSON.parse(fs.readFileSync(path.join(dir, 'run', 'board.json'), 'utf8')) as { messages?: { text: string }[] }).messages?.map((m) => m.text).filter((x) => x.startsWith('research waits')) ?? [];
  const model = new ScriptedModel(Array.from({ length: 200 }, () => turn as never));
  const out = await executeRun({ agent: p.name, goal: 'Look at the labs.', model: 'claude-sonnet-5-5', capUsdPerHour: 1, maxSteps: 199, stay: true, team: true } as never, {
    model, run: 'research', tracesDir: path.join(dir, 'traces'), spendFile: path.join(dir, 's.json'), lockFile: path.join(dir, 'l.lock'), board, connect: () => connectPlayer(p.name, process.env.FSWARM_SOCK) });
  t.diagnostic(out.join(' | ').slice(0, 300));
  t.diagnostic(JSON.stringify({ took, seen }));
  t.diagnostic(notes[0]!.slice(0, 900));
  assert.deepEqual(seen.asked?.queue, [LASER, INSERTER], 'the order of a human is not pushed back');
  assert.match(notes[0]!, /laser-weapons-damage-3 stays ahead: a human ordered it\. inserter-capacity-bonus-4 lacks science packs now: production \([^)]*\); when the labs stand still, worker-robots-speed-4 is put first/);
  assert.deepEqual(seen.away?.queue, [ROBOTS, LASER, INSERTER]);
  assert.ok(seen.away!.working >= 3, 'the labs work');
  assert.deepEqual(seen.back?.queue, [LASER, ROBOTS, INSERTER]);
  assert.ok(seen.back!.working >= 3, 'the labs work');
  const lines = await said();
  t.diagnostic(lines[0] ?? 'no line');
  assert.equal(lines.length, 1);
  assert.match(lines[0]!, /^research waits: .* too few green science packs are made, make more; assembling-machine-2 at -?\d+, -?\d+ makes it/);
  assert.equal(seen.none?.queue[0], LASER, 'nothing was changed for nothing');
});
