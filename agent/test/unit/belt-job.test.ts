import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beltJob, beltOffer, AGAIN_MS, LOOK_MS, MS_PER_TILE, OFFER_MS, SAY_MS } from '../../src/belt-duty.ts';
import { Board } from '../../src/board.ts';
import type { End } from '../../../rig/src/belt-junk.ts';
import { Budget } from '../../src/budget.ts';
import { runCharter } from '../../src/driver.ts';
import type { Charter } from '../../src/goals.ts';
import { runTask } from '../../src/loop.ts';
import { ScriptedModel, calls, say } from '../../src/model.ts';
import { defaultTools } from '../../src/tools.ts';
import { createTracer } from '../../src/trace.ts';
import { Memory } from '../../../rig/src/memory.ts';
import { executeRun } from '../../src/run.ts';
import { fakeHands } from './helpers.ts';

const end = (y: number, source = true): End => ({
  tail: [{ x: 9.5, y, items: ['automation-science-pack'], lanes: [['automation-science-pack'], []] }, { x: 8.5, y, items: ['iron-gear-wheel'], lanes: [['iron-gear-wheel'], []] }],
  takers: [{ name: 'assembling-machine-1', x: 9.5, y: y + 2, takes: ['iron-gear-wheel'], waiting: true }],
  sources: source ? [{ name: 'inserter', x: 3.5, y, from: 'assembling-machine-1', items: ['automation-science-pack'] }] : [],
});

function rig() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'belt-job-'));
  let at = 1_000_000;
  const board = new Board(dir, { now: () => at });
  const world = { ends: [end(180.5)], attack: false };
  const look = (name: string, x: number) => ({
    agent: name, board, now: () => at, trouble: () => world.attack, tick: async () => 1,
    hands: {
      ends: async () => world.ends,
      self: async () => ({ position: { x, y: 180.5 }, opened: 'none', cursor: null }),
      combat: async () => ({ tick: 0, health: 250, enemies: [], alerts: [] }) as never,
    },
  });
  const agent = (name: string, x = 9.5) => beltJob(look(name, x));
  const offer = (name: string, x = 9.5) => beltOffer(look(name, x));
  const texts = () => board.events('message').map((m) => String(m.text));
  return { board, world, agent, offer, texts, pass: (ms: number) => { at += ms; }, end: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('a reported jam is one job with all it needs; the source comes first, without one clear_belt does', async () => {
  const r = rig();
  const job = await r.agent('a1')();
  assert.match(job!.text, /automation-science-pack stands on the belt from 9.5, 180.5 to 9.5, 180.5, and assembling-machine-1 at 9.5, 182.5 waits/);
  assert.match(job!.text, /Fix the source first: the inserter at 3.5, 180.5 \(from assembling-machine-1\).*Then call clear_belt with from_x 9.5, from_y 180.5, to_x 9.5, to_y 180.5/s);
  assert.match(job!.text, /chest that already holds the same item.*else keep it in your bag/);
  assert.match(r.texts()[0]!, /^Belt blocked at 9.5, 180.5:/);
  r.world.ends = [end(180.5, false)];
  r.pass(LOOK_MS);
  assert.equal(await r.agent('a2')(), undefined, 'a1 holds the one job');
  r.end();
});

test('two jams: one job in the team at a time, the nearer first', async () => {
  const r = rig();
  r.world.ends = [end(150.5, false), end(180.5)];
  const a1 = r.agent('a1'), a2 = r.agent('a2');
  const first = await a1();
  assert.match(first!.text, /to 9.5, 180.5/);
  assert.equal(await a2(), undefined);
  r.world.ends = [end(150.5, false)];
  await first!.done();
  r.pass(3 * LOOK_MS); // the report claim has lapsed
  assert.equal(await a2(), undefined, 'reports the second one');
  r.pass(LOOK_MS);
  assert.match((await a2())!.text, /source was not seen\. First call clear_belt .*to_y 150.5/);
  r.end();
});

test('the nearer agent may take it first', async () => {
  const r = rig();
  const far = r.agent('a1', 9.5 + 600), near = r.agent('a2');
  assert.equal(await far(), undefined);
  assert.ok(await near());
  r.end();
  const s = rig(), alone = s.agent('a1', 9.5 + 600);
  assert.equal(await alone(), undefined);
  s.pass(600 * MS_PER_TILE);
  assert.ok(await alone());
  s.end();
});

test('a jam that comes back says the source first, and is left after two tries in 20 minutes', async () => {
  const r = rig();
  const job = r.agent('a1');
  const jam = r.world.ends;
  const first = await job();
  r.world.ends = [];
  await first!.done();
  r.world.ends = jam;
  r.pass(LOOK_MS);
  const second = await job();
  assert.match(second!.text, /It jammed here before\.\nFix the source first/);
  r.world.ends = [];
  await second!.done();
  r.world.ends = jam;
  r.pass(LOOK_MS);
  assert.equal(await job(), undefined);
  r.end();
});

test('a teammate or anyone cleared it: no job', async () => {
  const r = rig();
  const far = r.agent('a1', 9.5 + 600);
  await far();
  r.world.ends = [];
  r.pass(600 * MS_PER_TILE);
  assert.equal(await far(), undefined);
  assert.equal(r.texts().length, 1);
  r.end();
});

test('not above an attack or an order of the owner', async () => {
  const r = rig();
  r.world.attack = true;
  assert.equal(await r.agent('a1')(), undefined);
  r.world.attack = false;
  await r.board.addPlan('human:pat', 'NOW: defend the north');
  assert.equal(await r.agent('a1')(), undefined);
  assert.equal(r.texts().length, 0);
  r.end();
});

test('a jam nobody can clear: two job turns in a simulated hour, also across restarts', async () => {
  const r = rig();
  const at: number[] = [];
  for (let minute = 0; minute < 60; minute++) {
    for (const name of ['a1', 'a2']) {
      const job = await r.agent(name)(); // a fresh closure each time, as after a restart
      if (job) { at.push(minute); await job.done(); }
    }
    r.pass(60_000);
  }
  assert.deepEqual(at, [0, 20]);
  assert.match(r.texts().filter((t) => t.startsWith('Belt jam')).at(-1)!, /still blocked after 2 tries; it is left\./);
  r.end();
});

test('a stay run takes the jam job as a model turn and looks again after it', async () => {
  const prompts: string[] = [], ctl = new AbortController();
  const model = new ScriptedModel([calls([['finish_task', { status: 'done', reason: 'cleared' }]]), say('ok')]);
  const charter = { name: 'c', version: 1, text: 'Wood.', profile: {}, goals: [{ id: 'wood', title: 'Carry wood', kind: 'task', check: { kind: 'state', is: 'inventory_at_least', item: 'wood', count: 2 } }] } as unknown as Charter;
  let tick = 100, done = 0;
  await runCharter({
    agent: 'mira', charter, memory: new Memory(), events: [], tracer: createTracer({ sink: () => {} }), clock: { tick: async () => (tick += 10) }, signal: ctl.signal,
    stay: { chatWaiting: async () => false, helpEveryMs: 1e12, waitMs: 0 }, sleep: async () => {},
    jam: async () => ({ text: 'Clear a belt jam: THE JOB', done: async () => { done++; ctl.abort(); } }),
    runOne: async (goal, t) => { prompts.push(goal); if (prompts.length > 3) ctl.abort(); return runTask({ agent: 'mira', goal, system: 'S', model, tools: defaultTools(), hands: fakeHands().hands, budget: new Budget({ capUsdPerHour: 100 }), tracer: t, maxSteps: 2, timeoutMs: 5000 }); },
  });
  assert.match(prompts[0]!, /^Clear a belt jam: THE JOB/);
  assert.equal(done, 1);
});

/** One agent looking once a minute, doing each job it gets; `each` sets the world before the minute. Returns the minutes of the turns. */
async function minutes(r: ReturnType<typeof rig>, n: number, each: (minute: number) => void): Promise<number[]> {
  const turns: number[] = [], a1 = r.agent('a1');
  for (let minute = 0; minute < n; minute++) {
    each(minute);
    const job = await a1();
    if (job) { turns.push(minute); await job.done(); }
    r.pass(60_000);
  }
  return turns;
}

test('a jam others cleared after two failed tries starts afresh when it comes back later', async () => {
  const r = rig(), jam = r.world.ends;
  const turns = await minutes(r, 120, (m) => { r.world.ends = m >= 30 && m < 90 ? [] : jam; });
  assert.deepEqual(turns, [0, 20, 90, 110]);
  assert.ok(r.texts().includes('Belt jam at 9.5, 180.5: gone.'));
  r.end();
});

test('a far look does not say a tried jam is gone', async () => {
  const r = rig();
  await (await r.agent('a1')())!.done();
  r.world.ends = [];
  r.pass(LOOK_MS);
  await r.agent('a2', 9.5 + 600)();
  assert.equal(r.texts().some((t) => t.endsWith(' gone.')), false);
  await r.agent('a2')();
  assert.ok(r.texts().at(-1)!.endsWith(' gone.'));
  r.end();
});

test('3 hours of a jam that returns every 10 minutes, or at once: two turns', async () => {
  for (const every of [10, 1]) {
    const r = rig(), jam = r.world.ends;
    const turns: number[] = [], a1 = r.agent('a1');
    for (let minute = 0; minute < 180; minute++) {
      if (minute % every === 0) r.world.ends = jam;
      const job = await a1();
      if (job) { turns.push(minute); r.world.ends = []; await job.done(); }
      r.pass(60_000);
    }
    assert.deepEqual(turns, every === 10 ? [0, 10] : [0, 1]);
    r.end();
  }
});

test('nobody free for 5 minutes: one line to an agent whose order is no fight, no job, not to one that fights', async () => {
  const r = rig();
  await r.board.addPlan('human:pat', 'NOW a1: defend the north');
  await r.board.addPlan('human:pat', 'NOW a2: build the wall');
  const fighter = r.offer('a1'), busy = r.offer('a2');
  assert.equal(await busy(), undefined, 'reports first');
  r.pass(OFFER_MS - 1);
  assert.equal(await busy(), undefined);
  r.pass(LOOK_MS);
  assert.equal(await fighter(), undefined);
  assert.equal(await r.agent('a2')(), undefined, 'the order keeps the turn');
  assert.match((await busy())!, /^Belt blocked at 9.5, 180.5 and nobody is free: automation-science-pack stands there\. Your order stays first; .*call clear_belt with from_x 9.5, from_y 180.5, to_x 9.5, to_y 180.5\.$/);
  r.pass(LOOK_MS);
  assert.equal(await busy(), undefined, 'once');
  assert.ok(SAY_MS > LOOK_MS);
  assert.equal(await r.offer('a3')(), undefined, 'a free agent takes jobs, not offers');
  assert.equal(r.texts().some((t) => t.includes('clears it')), false);
  r.end();
});

test('a stay run under an order gets the line before a model step', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'belt-run-'));
  try {
    const boardDir = path.join(dir, 'board'), past = new Board(boardDir, { now: () => Date.now() - OFFER_MS - 60_000 });
    await past.message('a2', 'all', 'Belt blocked at 9.5, 180.5: x', 1, true);
    await past.addPlan('human:pat', 'NOW: build the wall');
    fs.writeFileSync(path.join(dir, 'c.json'), JSON.stringify({ name: 'c', version: 1, text: 'x', profile: {}, goals: [{ id: 'wood', title: 'Carry wood', kind: 'task', check: { kind: 'state', is: 'inventory_at_least', item: 'wood', count: 2 } }] }));
    const ctl = new AbortController();
    const e = end(180.5);
    const bridge = { raw: async () => ({ ok: true, result: JSON.stringify({ ends: [{ ...e, whole: true }], tick: 1, health: 250, enemies: [], alerts: [] }) }) };
    const seen: string[] = [];
    const scripted = new ScriptedModel([say('ok')]);
    const model = { id: scripted.id, call: async (...a: Parameters<typeof scripted.call>) => { seen.push(JSON.stringify(a[0])); ctl.abort(); return scripted.call(...a); } } as never;
    let tick = 100;
    await executeRun({ agent: 'a1', charter: 'c', stay: true, team: true, model: 'claude-sonnet-5-5', capUsdPerHour: 1, maxSteps: 2 }, {
      model, run: 'r1', tracesDir: path.join(dir, 'traces'), spendFile: path.join(dir, 'spend.json'), lockFile: path.join(dir, 'run.lock'), chartersDir: dir, signal: ctl.signal,
      board: new Board(boardDir), connect: async () => ({ hands: { ...fakeHands().hands, bridge, name: 'a1' } as never, close: () => {}, memory: new Memory(), tick: async () => (tick += 10) }),
    });
    assert.match(seen.join(''), /Belt blocked at 9.5, 180.5 and nobody is free/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a dead end of a line longer than is read: report, job and offer, each with the pipes further up', async () => {
  const at = (x: number) => ({ x, y: 142.5, item: 'pipe' });
  const long: End = {
    whole: false, dead: true, sources: [], more: [at(0.5), at(40.5), at(41.5), at(90.5)],
    tail: [{ x: 0.5, y: 142.5, items: ['pipe'], lanes: [['pipe'], []] }, { x: 1.5, y: 142.5, items: ['iron-plate'], lanes: [['iron-plate'], []] }],
    takers: [{ name: 'chemical-plant', x: 0.5, y: 145.5, takes: ['iron-plate', 'sulfur'], lacks: ['iron-plate'], here: ['pipe'], waiting: true, on: 0 }, { name: 'passive-provider-chest', x: 60.5, y: 140.5, takes: 'any', waiting: false }],
  };
  const r = rig();
  r.world.ends = [long];
  const agent = r.agent('a1');
  assert.equal(await agent(), undefined, '39 tiles off: a nearer one goes first');
  r.pass(LOOK_MS);
  const job = await agent();
  assert.equal(r.texts()[0], 'Belt blocked at 0.5, 142.5: pipe stands there, chemical-plant waits; likely from somewhere not seen. More of it further up on the line: 41.5, 142.5 to 40.5, 142.5 and 90.5, 142.5.');
  assert.match(job!.text, /call clear_belt with from_x 0.5, from_y 142.5, to_x 0.5, to_y 142.5.*\nMore of it lies further up on this line: 41.5, 142.5 to 40.5, 142.5 and 90.5, 142.5\. Clear those tiles with clear_belt too, before the end/s);
  r.end();
  const s = rig();
  s.world.ends = [long];
  await s.board.addPlan('human:pat', 'NOW: build the silo');
  const offer = s.offer('a1');
  assert.equal(await offer(), undefined);
  s.pass(OFFER_MS + LOOK_MS);
  assert.match((await offer())!, /nobody is free: pipe stands there.*call clear_belt .*to_y 142.5\. More of it lies further up/);
  s.end();
});

test('a lane packed for good: report, job and offer say a drain with a filter and the inserter that lets it in, not clear_belt', async () => {
  const x = (k: number) => 25.5 - k, fuel = 'solid-fuel';
  const packed: End = {
    whole: true, dead: true,
    tail: Array.from({ length: 30 }, (_, k) => ({ x: x(k), y: 180.5, items: ['electronic-circuit', fuel], lanes: [['electronic-circuit'], [fuel]] })),
    takers: [{ name: 'assembling-machine-2', x: 25.5, y: 183.5, takes: ['copper-cable', 'electronic-circuit', 'plastic-bar'], lacks: ['plastic-bar'], here: ['electronic-circuit', fuel], only: false, brings: ['copper-cable'], waiting: true, on: 0 }],
    sources: [{ name: 'inserter', x: -19.5, y: 154.5, from: 'iron-chest', items: [fuel], filtered: false, fed: [{ name: 'inserter', x: -19.5, y: 152.5, from: 'transport-belt', at: { x: -19.5, y: 151.5 }, items: [fuel, 'plastic-bar'], filtered: false }] }],
  };
  const r = rig();
  r.world.ends = [packed];
  const agent = r.agent('a1');
  await agent();
  r.pass(LOOK_MS);
  const text = (await agent())?.text ?? '';
  const short = 'Clearing does not last, it is 30 tiles or more: put an inserter with a filter for solid-fuel and a chest at the end of the belt, and a filter on what lets it in: the inserter at -19.5, 154.5 (from iron-chest, no filter; the chest is filled by the inserter at -19.5, 152.5 (from the transport-belt at -19.5, 151.5, no filter)).';
  assert.equal(r.texts()[0], `Belt blocked at 25.5, 180.5: solid-fuel stands there, assembling-machine-2 waits. ${short}`);
  assert.match(text, /solid-fuel fills the belt over 30 tiles or more, up to 25.5, 180.5, and assembling-machine-2 at 25.5, 183.5 waits for plastic-bar/);
  assert.match(text, /Do not use clear_belt here/);
  assert.match(text, /set_filter \(whitelist\) for solid-fuel only/);
  assert.match(text, /let the inserter at -19.5, 152.5 and the inserter at -19.5, 154.5 pass only what this line needs \(plastic-bar is missing\)/);
  assert.doesNotMatch(text, /call clear_belt/);
  r.end();
  const s = rig();
  s.world.ends = [packed];
  await s.board.addPlan('human:pat', 'NOW: build the silo');
  const offer = s.offer('a1');
  assert.equal(await offer(), undefined);
  s.pass(OFFER_MS + LOOK_MS);
  const line = (await offer())!;
  assert.ok(line.endsWith(`when it allows, cure it. ${short}`), line);
  s.end();
});

test('packs of another research before waiting labs: clear_belt, the drain as the lasting cure, no word to stop the source', async () => {
  const r = rig();
  r.world.ends = [{
    tail: [{ x: 9.5, y: 180.5, items: ['space-science-pack'], lanes: [['space-science-pack'], []] }, { x: 8.5, y: 180.5, items: ['military-science-pack'], lanes: [['military-science-pack'], []] }],
    takers: [{ name: 'lab', x: 9.5, y: 182.5, takes: ['military-science-pack'], lacks: ['military-science-pack'], waiting: true }],
    sources: [{ name: 'inserter', x: 3.5, y: 180.5, from: 'assembling-machine-3', items: ['space-science-pack'] }],
  }];
  const job = await r.agent('a1')();
  assert.match(job!.text, /First call clear_belt .*The lasting cure is a drain: put an inserter with a filter for space-science-pack and a chest at the end of the belt; another research needs these packs again, so do not stop what brings them\./);
  assert.doesNotMatch(job!.text, /Fix the source|Stop that/);
  assert.match(r.texts()[0]!, /lab waits\. The lasting cure is a drain/);
  r.end();
});

/** Engine units further up take gears and pipes; only the machine at the end waits for steel, which is held behind them. */
const shared = (extra: string[] = []): End => {
  const items = ['iron-gear-wheel', 'pipe', ...extra];
  const unit = (x: number) => ({ name: 'assembling-machine-2', x, y: 144.5, takes: ['iron-gear-wheel', 'pipe', 'steel-plate'], waiting: false });
  const from = (x: number, item: string) => ({ name: 'inserter', x, y: 154.5, from: 'assembling-machine-1', items: [item] });
  return {
    dead: true,
    tail: [0, 1, 2].map((k) => ({ x: 59.5 - k, y: 141.5, items: k < 2 ? items : ['steel-plate'], lanes: [k < 2 ? items : ['steel-plate'], []] as [string[], string[]] })),
    takers: [{ name: 'assembling-machine-2', x: 59.5, y: 139.5, takes: ['steel-plate'], lacks: ['steel-plate'], waiting: true, on: 1 }, unit(20.5), unit(30.5), unit(40.5)],
    sources: [from(13.5, 'iron-gear-wheel'), from(23.5, 'pipe'), ...extra.map((i) => from(33.5, i))],
  };
};

test('what machines further up the line use is not foreign: the lane is shared and the inserters stay', async () => {
  const r = rig();
  r.world.ends = [shared()];
  await r.agent('a1', 59.5)();
  r.pass(LOOK_MS);
  const job = await r.agent('a2', 59.5)();
  assert.equal(r.texts()[0], 'Belt blocked at 59.5, 141.5: iron-gear-wheel, pipe stands there, assembling-machine-2 waits. The lane is shared: 3 machines on this line take iron-gear-wheel, pipe. The machine at the end waits for steel-plate: give steel-plate a lane or a belt of its own, or put a filter splitter at the end. The inserter at 13.5, 154.5 (from assembling-machine-1) and the inserter at 23.5, 154.5 (from assembling-machine-1) feed 3 machines and stay: do not pick up, turn or filter them.');
  assert.match(job!.text, /The lane is shared: 3 machines/);
  assert.doesNotMatch(job!.text, /likely from|Fix the source|Stop that|call clear_belt/);
  r.end();
});

test('an item no machine on the line takes is foreign as before, and only its source is the cause', async () => {
  const r = rig();
  r.world.ends = [shared(['copper-ore'])];
  await r.agent('a1', 59.5)();
  r.pass(LOOK_MS);
  const job = await r.agent('a2', 59.5)();
  assert.equal(r.texts()[0], 'Belt blocked at 59.5, 141.5: copper-ore stands there, assembling-machine-2 waits; likely from the inserter at 33.5, 154.5 (from assembling-machine-1).');
  assert.match(job!.text, /Fix the source first: the inserter at 33.5, 154.5/);
  assert.doesNotMatch(job!.text, /shared|13.5, 154.5/);
  r.end();
});

test('a jam of foreign and shared items at once, also repeated, names only the foreign ones as something to stop', async () => {
  const r = rig();
  // a line not known whole is judged as a dead end: the copper and what the engine units take stand there together
  const jam = [{ ...shared(['copper-ore']), whole: false }];
  r.world.ends = jam;
  await r.agent('a1', 59.5)(); // the report
  r.pass(LOOK_MS);
  const job = r.agent('a2', 59.5);
  const first = await job();
  r.world.ends = [];
  await first!.done();
  r.world.ends = jam;
  r.pass(LOOK_MS);
  const second = await job();
  for (const t of [first!.text, second!.text]) {
    assert.match(t, /can still put copper-ore on this belt\. Stop that/);
    assert.match(t, /The lane is shared: 3 machines on this line take iron-gear-wheel, pipe\./);
  }
  r.end();
});
