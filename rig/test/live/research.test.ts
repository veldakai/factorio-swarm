// Live: the research screen, starting and queueing technologies, and feeding a lab. Every result
// is compared with RCON ground truth (the force's research queue, the lab's inventory).
// Fixtures set up the research state and give the lab power with an energy interface.
import '../../src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { connect, arena } from './fixture.ts';
import { Looks } from '../../src/looks.ts';
import { Memory } from '../../src/memory.ts';
import { researchDuty } from '../../../agent/src/research-duty.ts';
import { lookResearchScreen, researchGlance, startResearchAll, startResearch, feedLab, modalOpen } from '../../src/research.ts';

const ctx = await connect();
const { p, truth } = ctx;
after(async () => { await p.closeGui().catch(() => {}); await p.clearCursor().catch(() => {}); p.close(); ctx.rcon.close(); });
const home = await arena(truth);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const cx = Math.floor(home.x), cy = Math.floor(home.y);

const DONE = ['electronics', 'steam-power', 'automation-science-pack'];
/** The team has made these packs just now, as the production window shows: without that start_research refuses. */
const packsMade = (...packs: string[]) => truth(`local s = P.force.get_item_production_statistics(P.surface) for _, n in ipairs({${packs.map((n) => `'${n}-science-pack'`).join(', ')}}) do s.on_flow(n, 1) end return true`);
await packsMade('automation', 'logistic', 'chemical');
/** The force knows only the three starting technologies, nothing is queued. */
const resetResearch = () => truth(`
  local f = P.force
  f.research_queue = {}
  for n, t in pairs(f.technologies) do t.researched = false end
  for _, n in ipairs({'${DONE.join("', '")}'}) do f.technologies[n].researched = true end
  return true`);
const truthResearch = (): Promise<{ current: string | null; queue: string[]; progress: number }> => truth(`
  local f = P.force local q = {} for _, t in ipairs(f.research_queue) do q[#q+1] = t.name end
  return {current = f.current_research and f.current_research.name or nil, queue = q, progress = f.research_progress}`).then((r) => ({ current: r.current ?? null, queue: Array.isArray(r.queue) ? r.queue : [], progress: r.progress }));

type Ent = { name: string; position: { x: number; y: number } };
const landmark = { name: 'wooden-chest', position: { x: cx + 1.5, y: cy + 1.5 } }; // something on screen to hover: the game selects nothing while a window covers the world
const clean = async () => { await cleanAll(); await build('wooden-chest', landmark.position.x, landmark.position.y); await sleep(300); };
const cleanAll = () => truth(`
  for _, e in ipairs(P.surface.find_entities_filtered{position = {${home.x}, ${home.y}}, radius = 30, name = {'lab', 'small-electric-pole', 'electric-energy-interface', 'wooden-chest'}}) do e.destroy() end return true`);
async function build(name: string, x: number, y: number): Promise<Ent> {
  await truth(`local e = P.surface.create_entity{name = '${name}', position = {${x}, ${y}}, force = P.force} if not e then error('cannot create ${name}') end return true`);
  return { name, position: { x, y } };
}
/** A lab with a pole and an energy interface: power without generators. */
async function poweredLab(): Promise<Ent> {
  const lab = await build('lab', cx + 4.5, cy + 4.5);
  await build('small-electric-pole', cx + 2.5, cy + 4.5);
  await truth(`local e = P.surface.create_entity{name = 'electric-energy-interface', position = {${cx + 2}, ${cy + 7}}, force = P.force}
    e.electric_buffer_size = 1e9 e.power_production = 10000 e.power_usage = 0 e.energy = 1e9 return true`);
  await sleep(500);
  return lab;
}
/** A plain click in the world opens the landmark chest only when no window covers the world: proof the research screen is closed. */
async function screenIsClosed(): Promise<void> {
  const r = await p.openEntity(landmark);
  assert.ok(r.ok, 'a window is still covering the game: ' + JSON.stringify(r));
  await p.closeGui();
  assert.equal(await modalOpen(p), 'closed');
}

await clean();
await resetResearch();
await sleep(500);

test('look at the research screen: queue, available technologies with cost, matches the server', async () => {
  const r = await lookResearchScreen(p);
  assert.ok(r.ok, JSON.stringify(r));
  const v = r.view;
  assert.equal(v.current, null);
  assert.deepEqual(v.queue, []);
  const automation = v.available.find((t) => t.name === 'automation')!;
  assert.deepEqual({ units: automation.units, seconds: automation.seconds, packs: automation.packs }, { units: 10, seconds: 10, packs: { 'automation-science-pack': 1 } });
  const truthNames: string[] = await truth(`local o = {} for n, t in pairs(P.force.technologies) do
    local ok = t.enabled and not t.researched for _, pr in pairs(t.prerequisites) do if not pr.researched then ok = false end end
    if ok and not t.prototype.research_trigger then o[#o+1] = n end end table.sort(o) return o`);
  assert.deepEqual(v.available.map((t) => t.name), truthNames);
  assert.ok(v.available.length >= 5);
  assert.deepEqual(Object.keys(v).sort(), ['available', 'by_action', 'current', 'queue', 'researched']); // only what the screen shows
  assert.deepEqual(Object.keys(automation).sort(), ['name', 'packs', 'progress', 'seconds', 'units', 'unlocks']);
  assert.deepEqual(v.by_action, []); // the three trigger technologies are done in this fixture
  assert.equal((await p.self()).opened, 'none');
  await screenIsClosed();
});

test('startResearch: automation becomes the force current research; a second one is queued behind it', async () => {
  const r = await startResearch(p, 'automation');
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.current?.name, 'automation');
  const t = await truthResearch();
  assert.equal(t.current, 'automation');
  assert.deepEqual(t.queue, ['automation']);
  await screenIsClosed();

  const q = await startResearch(p, 'lamp');
  assert.ok(q.ok, JSON.stringify(q));
  assert.deepEqual((await truthResearch()).queue, ['automation', 'lamp']);
  assert.equal((await truthResearch()).current, 'automation');
  const again = await startResearch(p, 'lamp'); // already queued: nothing to click
  assert.ok(again.ok && again.already === true, JSON.stringify(again));
  assert.deepEqual((await truthResearch()).queue, ['automation', 'lamp']);
  await screenIsClosed();

  const look = await lookResearchScreen(p);
  assert.ok(look.ok);
  assert.equal(look.view.current?.name, 'automation');
  assert.deepEqual(look.view.queue, ['automation', 'lamp']);
  await resetResearch();
});

test('two technologies in one visit; then the duty on an empty queue offers what can be started, and the state line says LABS IDLE', async () => {
  await resetResearch(); await sleep(500);
  const t0 = Date.now();
  const r = await startResearchAll(p, ['automation', 'lamp', 'no-such-thing']);
  console.log(`three names, ${Date.now() - t0} ms: ${JSON.stringify(r)}`);
  assert.ok(!r.ok && /no-such-thing: unknown technology/.test(r.reason), JSON.stringify(r));
  assert.deepEqual((await truthResearch()).queue, ['automation', 'lamp']);
  await screenIsClosed();

  await resetResearch(); await sleep(500);
  const looks = new Looks(p, new Memory());
  const duty = researchDuty({
    glance: async () => (await researchGlance(p)).current, goals: async () => ['launch a rocket'],
    view: async () => { const v = await looks.technologies({ refresh: true }); return v.ok ? v.value : undefined; },
    packs: async () => ['automation-science-pack'],
  });
  assert.match((await duty.line())!, /LABS IDLE/);
  const job = await duty.job();
  console.log(job);
  assert.match(job!, /labs stand idle[\s\S]*- automation \(unlocks/);
  await screenIsClosed();
});

test('startResearch fails with a reason and changes nothing', async () => {
  await resetResearch();
  await sleep(300);
  const cases: [string, RegExp][] = [
    ['no-such-tech', /^unknown technology/],
    ['electronics', /^already researched/],
  ];
  for (const [name, re] of cases) {
    const r = await startResearch(p, name);
    assert.equal(r.ok, false, name);
    assert.match(!r.ok ? r.reason : '', re, name);
  }
  await truth("P.force.technologies['electronics'].researched = false return true");
  await sleep(500); // the client sees the fixture a moment later
  const t = await startResearch(p, 'electronics');
  assert.equal(t.ok, false);
  assert.match(!t.ok ? t.reason : '', /^researched by an action, not by labs: craft-item/);
  assert.deepEqual(await truthResearch(), { current: null, queue: [], progress: 0 });
  await resetResearch();
});

test('feed a lab with packs: it works, and research progress rises', async () => {
  await resetResearch();
  await clean();
  const lab = await poweredLab();
  await truth("P.get_main_inventory().clear() P.insert{name = 'automation-science-pack', count = 30} return true");
  await sleep(300);
  const s = await startResearch(p, 'automation');
  assert.ok(s.ok, JSON.stringify(s));
  const r = await feedLab(p, lab, 'automation-science-pack', 12);
  assert.ok(r.ok, JSON.stringify(r));
  assert.ok(r.moved >= 12);
  const seen = r.lab.packs['automation-science-pack'];
  assert.ok(seen <= r.moved && seen >= r.moved - 2, `the window shows ${seen}, moved ${r.moved}`); // a working lab has already used one
  const inLab: number = await truth(`local l = P.surface.find_entities_filtered{name = 'lab', position = {${lab.position.x}, ${lab.position.y}}, radius = 0.5}[1]
    return l.get_inventory(defines.inventory.lab_input).get_item_count('automation-science-pack')`);
  assert.ok(inLab <= r.moved && inLab >= r.moved - 3, `lab holds ${inLab}, moved ${r.moved}`);
  assert.equal(await truth('return P.get_main_inventory().get_item_count("automation-science-pack") + 0'), 30 - r.moved); // what left the inventory is what moved
  const up = await p.until(async () => (await truthResearch()).progress, (x) => x > 0, 20000, 500);
  assert.ok(up.held, 'research progress stayed at zero');
  assert.equal(r.lab.status === 'working' || r.lab.status === 'normal', true, r.lab.status);
  await screenIsClosed();
  await resetResearch();
  await clean();
});

test('startResearch picks the right technology when another startable one has the name inside its own', async () => {
  await resetResearch();
  // "engine" is a part of "electric engine": both startable, one of them is the first search result.
  await truth(`
    local f = P.force
    local function done(t) for _, pr in pairs(t.prerequisites) do done(pr) end t.researched = true end
    for _, n in ipairs({'engine', 'electric-engine'}) do for _, pr in pairs(f.technologies[n].prerequisites) do done(pr) end end
    for n, t in pairs(f.technologies) do if n == 'engine' or n == 'electric-engine' then t.researched = false end end
    return true`);
  await sleep(600);
  const view = await lookResearchScreen(p);
  assert.ok(view.ok && ['engine', 'electric-engine'].every((n) => view.view.available.some((t) => t.name === n)), 'both are startable');
  for (const name of ['engine', 'electric-engine', 'engine']) {
    await truth('P.force.research_queue = {} return true');
    await sleep(500);
    const r = await startResearch(p, name);
    assert.ok(r.ok, name + ' ' + JSON.stringify(r));
    assert.deepEqual((await truthResearch()).queue, [name], name); // the other one was not left in the queue
    await screenIsClosed();
  }
  // Typing only "engine" lists the engine first; asking for the electric engine must take the wrong one out again.
  await truth('P.force.research_queue = {} return true');
  await sleep(500);
  const wrongFirst = await startResearch(p, 'electric-engine', { search: 'engine' });
  assert.ok(wrongFirst.ok && wrongFirst.attempts === 2, JSON.stringify(wrongFirst));
  assert.deepEqual((await truthResearch()).queue, ['electric-engine']);
  await screenIsClosed();
  await resetResearch();
});

const QUEUE = ['automation', 'electric-mining-drill', 'fast-inserter', 'gun-turret', 'lamp', 'logistics', 'logistic-science-pack'];
const setQueue = (names: string[]) => truth(`local f = P.force f.research_queue = {} for _, n in ipairs({${names.map((n) => `'${n}'`).join(', ')}}) do f.add_research(n) end return true`);

test('startResearch with the screen already open, a chat box open, or the game menu open', async () => {
  await resetResearch(); await sleep(500);
  await p.tap('open-technology-gui'); await sleep(900); // T would now close it
  let r = await startResearch(p, 'automation');
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual((await truthResearch()).queue, ['automation']);
  await screenIsClosed();

  await p.tap('toggle-console'); await sleep(600); // T now goes to the chat line
  r = await startResearch(p, 'lamp');
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual((await truthResearch()).queue, ['automation', 'lamp']);
  await screenIsClosed();

  await p.tap('toggle-menu'); await sleep(600); // the game menu
  assert.equal(await modalOpen(p), 'open');
  r = await startResearch(p, 'logistics');
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual((await truthResearch()).queue, ['automation', 'lamp', 'logistics']);
  await screenIsClosed();
  await resetResearch();
});

test('failures leave no window open: unknown, researched, not startable, full queue', async () => {
  await resetResearch(); await sleep(500);
  for (const [name, re] of [['no-such-tech', /^unknown/], ['electronics', /^already researched/]] as [string, RegExp][]) {
    const r = await startResearch(p, name);
    assert.equal(r.ok, false);
    assert.match(!r.ok ? r.reason : '', re);
    assert.equal(await modalOpen(p), 'closed', name);
  }
  await setQueue(QUEUE); await sleep(500);
  assert.equal((await truthResearch()).queue.length, 7);
  const full = await startResearch(p, 'radar');
  assert.equal(full.ok, false);
  assert.match(!full.ok ? full.reason : '', /queue is full \(7\)/);
  assert.equal(await modalOpen(p), 'closed');
  await screenIsClosed();
  await resetResearch();
});

test('a wrong technology queued by mistake is removed by name from any queue cell: first, second, seventh', async () => {
  await resetResearch();
  await truth(`
    local f = P.force
    local function done(t) for _, pr in pairs(t.prerequisites) do done(pr) end t.researched = true end
    for _, n in ipairs({'engine', 'electric-engine'}) do for _, pr in pairs(f.technologies[n].prerequisites) do done(pr) end end
    for _, n in ipairs({'engine', 'electric-engine'}) do f.technologies[n].researched = false end
    return true`);
  await sleep(600);
  const FILLER = ['gun-turret', 'stone-wall', 'radar', 'lamp', 'military', 'electric-mining-drill']; // not on the way to the engine
  for (const n of [0, 1, 6]) {
    const pre = FILLER.slice(0, n);
    await setQueue(pre); await sleep(500);
    assert.deepEqual((await truthResearch()).queue, pre);
    const r = await startResearch(p, 'electric-engine', { search: 'engine' }); // the engine is the first result
    assert.ok(r.ok && r.attempts === 2, n + ' ' + JSON.stringify(r));
    assert.deepEqual((await truthResearch()).queue, [...pre, 'electric-engine'], 'queue of ' + n); // the engine is gone, the rest untouched
    await screenIsClosed();
  }
  await resetResearch();
});

test('technologies the screen names differently are found by that name', async () => {
  await clean();
  await resetResearch();
  const names = ['solar-panel-equipment', 'research-speed-2', 'worker-robots-speed-1'];
  await truth(`
    local function need(t) for _, pr in pairs(t.prerequisites) do need(pr) pr.researched = true end end
    for _, n in ipairs({'${names.join("', '")}'}) do need(P.force.technologies[n]) end
    return true`);
  await sleep(500);
  const r = await startResearchAll(p, names);
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual((await truthResearch()).queue, names);
  await screenIsClosed();
});

/** Everything on the way to the named technologies is researched, they themselves are not. */
const allBut = (names: string[]) => truth(`
  local f = P.force
  local function done(t) for _, pr in pairs(t.prerequisites) do done(pr) end t.researched = true end
  local names = {${names.map((n) => `'${n}'`).join(', ')}}
  for _, n in ipairs(names) do for _, pr in pairs(f.technologies[n].prerequisites) do done(pr) end end
  for _, n in ipairs(names) do f.technologies[n].researched = false end
  return true`);

const ROBOTS = ['electric-engine', 'robotics', 'logistic-robotics', 'construction-robotics'];

test('a chain of four in one call; a far name alone brings the way to it', async () => {
  await clean(); await resetResearch();
  await allBut(ROBOTS); await sleep(800);
  const r = await startResearchAll(p, ROBOTS);
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual((await truthResearch()).queue, ROBOTS);
  await screenIsClosed();
  await truth('P.force.research_queue = {} return true'); await sleep(500);
  const one = await startResearchAll(p, ['logistic-robotics']);
  assert.ok(one.ok, JSON.stringify(one));
  assert.deepEqual((await truthResearch()).queue, ['electric-engine', 'robotics', 'logistic-robotics']);
  await screenIsClosed();
});

test('first: moved ahead of the others, progress kept; a full queue loses its last entry; the goal tree is read', async () => {
  await clean(); await resetResearch();
  await allBut(['electric-engine', 'robotics']); await sleep(500);
  await setQueue(['gun-turret', 'lamp']); await sleep(300);
  await truth('P.force.research_progress = 0.5 return true'); await sleep(500);
  const r = await startResearchAll(p, ['robotics'], { first: true });
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual((await truthResearch()).queue, ['electric-engine', 'robotics', 'gun-turret', 'lamp']);
  assert.equal(await truth("return {P.force.technologies['gun-turret'].saved_progress}").then((v) => v[0]), 0.5);
  await screenIsClosed();

  await resetResearch(); await sleep(500);
  await setQueue(QUEUE); await sleep(500);
  const full = await startResearchAll(p, ['radar'], { first: true });
  assert.ok(full.ok, JSON.stringify(full));
  assert.deepEqual(full.removed, QUEUE.slice(-1));
  assert.deepEqual((await truthResearch()).queue, ['radar', ...QUEUE.slice(0, -1)]);
  await screenIsClosed();

  const v = await lookResearchScreen(p, 'rocket-silo');
  assert.ok(v.ok, JSON.stringify(v));
  assert.equal(v.view.goal!.chain.at(-1)!.name, 'rocket-silo');
  assert.ok(v.view.goal!.chain.length > 7);
  await screenIsClosed();
  await resetResearch();
});
