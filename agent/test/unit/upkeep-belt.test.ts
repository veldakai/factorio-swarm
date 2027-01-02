// Unit: belt-fed boilers cost almost no walking once proven (one visit sees the row), and a cut coal belt is still noticed.
import { memDir } from './mem-disk.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Memory } from '../../../rig/src/memory.ts';
import type { Hovered, Pos } from '../../../rig/src/senses.ts';
import { burnOf, type RefuelResult } from '../../../rig/src/routines/refuel.ts';
import { loadGameData } from '../../../rig/src/gamedata.ts';
import { makeUpkeep, boardBoilerTeam, powerShort, SIGN_WAIT_TICKS, type UpkeepHands } from '../../src/upkeep.ts';
import { Board } from '../../src/board.ts';

const burn = burnOf(loadGameData());
const boilers: Pos[] = Array.from({ length: 9 }, (_, i) => ({ x: -12 + 3 * i, y: -58 }));
const boiler = (p: Pos, coal: number): Hovered => ({ name: 'boiler', type: 'boiler', position: p, status: coal ? 'working' : 'no_fuel', ...(coal ? { fuel: [{ name: 'coal', count: coal }] } : {}) } as Hovered);
const see = (m: Memory, h: Hovered, tick: number) => m.remember('at', `${h.name}@${h.position.x},${h.position.y}`, h, { tick, wall: 0 });
const HOMES: Record<string, Pos> = { ada: { x: -10, y: 142 }, mira: { x: 0, y: 160 }, pax: { x: 40, y: 170 } };
// Within the leash (150 tiles): a boiler found empty is fuelled by hand only from here.
const IN_REACH: Record<string, Pos> = { ada: { x: -10, y: 80 }, mira: { x: 0, y: 82 }, pax: { x: 30, y: 80 } };

function setup(homes = HOMES, at = boilers) {
  const board = new Board(memDir('belt-board-')), tick = { v: 0 }, world = { fight: false, coal: 5, sat: 1, pole: true, icon: false, broken: 0, throwCalm: false, throwPole: false, raided: false };
  const team = Object.entries(homes).map(([name, home]) => {
    const memory = new Memory();
    for (const p of at) {
      see(memory, { name: 'inserter', type: 'inserter', position: { x: p.x, y: p.y + 1.5 } } as Hovered, 0);
      see(memory, { name: 'transport-belt', type: 'transport-belt', position: { x: p.x, y: p.y + 2.5 } } as Hovered, 0);
      see(memory, boiler(p, 5), 0);
    }
    const st = { rows: 0, walks: 0, looked: 0, fills: 0, glances: 0 };
    const hands: UpkeepHands = {
      guiOpen: async () => false, cursor: async () => null, position: async () => home, carried: async () => 200,
      walkTo: async () => ({ ok: true }), takeFrom: async () => ({ ok: false, reason: 'no' }), changed: () => {},
      calm: async (at) => { if (world.throwCalm) throw new Error('no combat read'); return !world.fight && !(at && world.raided); }, pole: async () => world.throwPole ? Promise.reject(new Error('no pole read')) : (world.pole ? { name: 'small-electric-pole', position: home, network: 1 } : undefined), powerIcon: async () => (world.icon && !world.coal ? { network: 1, dead: true } : undefined), beltCoal: async () => world.coal > 0,
      powerLook: async () => { st.glances++; return world.coal ? { satisfaction: world.sat, output: 5e6, max: 9e6, demand: 5e6 } : { satisfaction: 0, output: 0, max: 0, demand: 5e6 }; },
      round: async (r) => {
        st.walks++;
        if (world.broken > 0) { world.broken--; st.rows++; return { ok: false, item: 'coal', target: r.target, reserve: 0, carried: 200, left: 200, machines: [], unreachable: [], seconds: 1, routine: 'refuel_round', version: 4 } as unknown as RefuelResult; }
        if (r.lookOnly) st.rows++;
        if (r.lookOnly) st.looked += r.machines.length; else st.fills++;
        for (const m of r.machines) see(memory, boiler(m.position, r.lookOnly ? world.coal : r.target), tick.v);
        return { ok: true, item: 'coal', target: r.target, reserve: 0, carried: 200, left: 200, machines: r.machines.map((m) => ({ name: m.name, x: m.position.x, y: m.position.y, had: 0, added: r.lookOnly ? 0 : r.target, now: r.target, status: 'working' })), unreachable: [], seconds: 1, routine: 'refuel_round', version: 4 } as RefuelResult;
      },
    };
    const up = makeUpkeep({ memory, tick: async () => tick.v, hands, burn, now: () => 0, boilerTeam: boardBoilerTeam(board, name, async () => tick.v) });
    return { name, home, memory, st, up };
  });
  const sum = (k: 'rows' | 'walks' | 'looked' | 'fills') => team.reduce((n, a) => n + a.st[k], 0);
  /** Steps every 10 s of game time up to `seconds`; stops early when `until` holds. */
  const run = async (seconds: number, until?: () => boolean) => {
    while (tick.v < seconds * 60) {
      tick.v += 600;
      for (const a of team) await board.standing(a.name, { ...a.home, alive: true });
      for (const a of team) await a.up.step();
      if (until?.()) return true;
    }
    return false;
  };
  const cut = (x = boilers[0]!.x, y = boilers[0]!.y + 2.5, name = 'transport-belt') => board.losses('ada', (book) => { book.list.push({ name, kind: name.replace(/^.*mining-drill$/, 'mining-drill'), x, y, tick: tick.v, at: Date.now() }); });
  return { board, tick, world, team, sum, run, cut };
}

test('two hours, 9 belt-fed boilers 200 tiles away, three agents: at most 3 walks, each seeing the whole row', async () => {
  const s = setup();
  await s.run(7200);
  if (process.env.BELT_PRINT) console.log('walks', s.sum('walks'), 'boilers looked at', s.sum('looked'));
  assert.equal(s.sum('fills'), 0);
  assert.ok(s.sum('walks') >= 1 && s.sum('walks') <= 3, String(s.sum('walks'))); // 3 walks of 45 s: 0.6 % of three agents' two hours
  assert.equal(s.sum('looked'), 9 * s.sum('walks'));
  assert.equal((await s.board.boilerLooks(s.tick.v)).length, 9);
});

test('the coal runs out without a sign: a click on a pole notices it within 90 s, and one agent goes', async () => {
  const s = setup(IN_REACH);
  await s.board.addPlan('human:lead', 'NOW ada: build the line');
  await s.run(1800);
  const before = s.sum('rows');
  s.world.coal = 0;
  const t0 = s.tick.v;
  assert.ok(await s.run(1800 + 240, () => s.sum('rows') > before), 'somebody went');
  assert.ok(s.tick.v - t0 <= 90 * 60, String((s.tick.v - t0) / 60));
  await s.run(2000 + 240);
  assert.equal(s.sum('rows'), before + 1, 'one agent looked at the row, once');
  const said = (await s.board.list('pax')).messages.filter((m) => m.text.startsWith('power is short'));
  assert.equal(said.length, 1);
  assert.match(said[0]!.text, /dry at .*no fuel on the belt/);
});

const eleven: Pos[] = Array.from({ length: 11 }, (_, i) => ({ x: -15 + 3 * i, y: -58 }));
const shortSaid = async (s: ReturnType<typeof setup>) => (await s.board.list('pax')).messages.filter((m) => m.text.startsWith('power is short')).length;

test('two hours, 11 boilers 200 tiles away, three agents, no outage: at most 3 walks', async () => {
  const s = setup(HOMES, eleven);
  await s.run(7200);
  assert.ok(s.sum('walks') <= 3, String(s.sum('walks')));
  assert.equal(await shortSaid(s), 0);
});

test('power at its limit with every boiler fed: one walk and one message, again only when clearly worse', async () => {
  const s = setup(IN_REACH, eleven);
  s.world.sat = 0.95;
  await s.run(7200);
  assert.ok(s.sum('walks') <= 3, String(s.sum('walks')));
  assert.equal(await shortSaid(s), 1);
  const before = s.sum('rows');
  s.world.sat = 0.86; // 9 points lower: still the same
  await s.run(7500);
  assert.equal(s.sum('rows'), before);
  s.world.sat = 0.7;
  await s.run(7800);
  assert.equal(s.sum('rows'), before + 1);
  assert.equal(await shortSaid(s), 1);
});

test('a healthy look at one network leaves the alarm of another', async () => {
  const s = setup();
  await s.board.powerSeen(1, true, boilers, 0, 0.5);
  await s.board.powerSeen(2, false, boilers, 60, 1);
  assert.equal((await s.board.powerAlarm())?.net, 1);
  assert.equal(await s.board.powerDue(1, 100), true);
  assert.equal(await s.board.powerDue(2, 100), true);
  assert.equal(await s.board.powerDue(1, 101), false);
});

test('no pole near and an order open: a power icon on the screen is enough', async () => {
  const s = setup();
  for (const n of Object.keys(HOMES)) await s.board.addPlan('human:lead', `NOW ${n}: build the line`);
  Object.assign(s.world, { pole: false, icon: true });
  await s.run(1800);
  s.world.coal = 0;
  const before = s.sum('rows');
  assert.ok(await s.run(1800 + 90, () => s.sum('rows') > before), 'somebody went');
});

test('a boiler look that was broken off is tried again at once, three times at most', async () => {
  const s = setup(IN_REACH);
  await s.run(1800);
  const before = s.sum('rows');
  Object.assign(s.world, { coal: 0, broken: 99 });
  await s.run(1800 + 300);
  assert.equal(s.sum('rows'), before + 3);
});

test('a boiler taken down and built again in place inherits no proof', async () => {
  const s = setup();
  await s.run(1800);
  await s.board.noted('ada', 'touch', { act: 'mine', entity: 'boiler', x: boilers[0]!.x, y: boilers[0]!.y });
  assert.equal((await s.board.boilerLooks(s.tick.v)).length, 8);
  const before = s.sum('walks');
  assert.ok(await s.run(1800 + 60, () => s.sum('walks') > before), 'looked at again');
});

test('production at its maximum with demand above it is a shortage; a stray piece of line is not', () => {
  assert.ok(powerShort({ satisfaction: 0.979, output: 5e6, max: 9e6, demand: 5.1e6 }));
  assert.ok(!powerShort({ satisfaction: 0.98, output: 5e6, max: 9e6, demand: 5e6 }));
  assert.ok(powerShort({ satisfaction: 0.99, output: 9e6, max: 9e6, demand: 9.2e6 }));
  assert.ok(!powerShort({ satisfaction: 0, output: 0, max: 0, demand: 1e4 }));
});

test('a cut coal belt is looked at after about 4 minutes, before the boilers are empty; then the empty boiler is filled', async () => {
  const s = setup(IN_REACH);
  await s.run(1800); // proven
  const before = s.sum('walks');
  await s.run(2000);
  assert.equal(s.sum('walks'), before, 'proven: nobody walks without a sign');
  await s.cut(); // the coal on the belt and in the boilers lasts: the power stays good
  const t0 = s.tick.v;
  assert.ok(await s.run(2000 + 300, () => s.sum('walks') > before), 'somebody went');
  assert.ok(s.tick.v - t0 >= SIGN_WAIT_TICKS, 'the power was good: waited for the repair');
  assert.ok(s.tick.v - t0 <= 270 * 60);
  s.world.coal = 0;
  assert.ok(await s.run(2000 + 500, () => s.sum('fills') > 0), 'found empty: filled by hand');
});

test('an open order holds the look for a sign back while the power is good; a failing power does not; a rebuilt belt ends the sign', async () => {
  const s = setup({ mira: HOMES.mira! });
  await s.board.addPlan('human:lead', 'NOW mira: build the line');
  await s.run(7200);
  assert.equal(s.sum('walks'), 0);
  await s.cut();
  await s.run(7200 + 400);
  assert.equal(s.sum('walks'), 0);
  await s.board.shortage((box) => { (box.power as Record<string, { out?: boolean }>)['2'] = { out: true }; }); // a network is known short, with no alarm of its own
  await s.run(7200 + 500);
  assert.equal(s.sum('walks'), 1);
  await s.board.losses('mira', (book) => { for (const l of book.list) l.done = true; });
  await s.run(7200 + 1800);
  assert.equal(s.sum('walks'), 1);
});

test('an agent passing within 30 tiles looks, one 40 tiles off does not', async () => {
  for (const [dy, walks] of [[20, 1], [40, 0]] as const) {
    const s = setup({ ada: { x: -12, y: -58 + dy } });
    await s.run(1300); // the proof: the look at 20 minutes, or earlier from near
    s.team[0]!.st.walks = 0;
    await s.run(3600);
    assert.equal(s.sum('walks') > 0 ? 1 : 0, walks, `${dy}`);
  }
});

test('"does the belt feed it" 115 tiles off: not walked to while the boiler is under attack, walked to when it is not', async () => {
  for (const raided of [true, false]) {
    const s = setup({ ada: { x: -12, y: -58 + 115 } });
    s.world.raided = raided;
    await s.run(1800);
    assert.equal(s.sum('walks') > 0, !raided, `raided ${raided}`);
  }
});

test('boundary: two fed looks prove the belt at exactly 10 minutes apart, one tick less does not; a poor look starts over', async () => {
  const b = new Board(memDir('belt-board-')), p = boilers[0]!;
  const since = async () => (await b.boilerLooks(1e9))[0]!.fedSince;
  await b.boilerLook(p, 5, 100);
  await b.boilerLook(p, 4, 36_100);
  assert.equal(await since(), 100);
  await b.boilerLook(p, 2, 40_000);
  assert.equal(await since(), undefined);
  await b.boilerLook(p, 5, 41_000);
  assert.equal(await since(), 41_000);
  await b.boilerLook(p, 0, 40_900); // older: dropped
  assert.equal(await since(), 41_000);
});

test('dead with every boiler fed, then recovery, then the coal runs out: somebody goes again', async () => {
  const s = setup(IN_REACH);
  s.world.sat = 0.05;
  await s.run(1800);
  assert.equal(await shortSaid(s), 1);
  s.world.sat = 1;
  await s.run(3000);
  s.world.coal = 0;
  const before = s.sum('rows');
  assert.ok(await s.run(3000 + 240, () => s.sum('rows') > before), 'somebody went');
});

test('one outage, found fed and later dry: at most one message per agent', async () => {
  const s = setup({ ada: IN_REACH.ada! });
  s.world.sat = 0.5;
  await s.run(1800);
  s.world.coal = 0;
  await s.run(5400);
  assert.equal(await shortSaid(s), 1);
});

for (const broken of ['throwCalm', 'throwPole'] as const) {
  test(`a power read that throws (${broken}) does not stop hand fuelling`, async () => {
    const s = setup(IN_REACH);
    await s.run(1800);
    Object.assign(s.world, { [broken]: true, coal: 0 });
    await s.cut();
    assert.ok(await s.run(1800 + 240, () => s.sum('fills') > 0), 'filled by hand');
  });
}

/** Proven boilers 200 tiles off, then a test on them. */
async function proven(homes = HOMES) {
  const s = setup(homes);
  await s.run(1800);
  const before = s.sum('rows');
  return { s, walked: () => s.sum('rows') - before }; // rows: looks at the boilers (a drill's own refill is no walk for a sign)
}

test('14 belts destroyed far from the coal supply in ten minutes: no walk', async () => {
  const { s, walked } = await proven();
  for (let i = 0; i < 14; i++) { await s.cut(100 + 16 * i, 60); await s.run(1800 + (i + 1) * 43); }
  assert.equal(walked(), 0);
});

test('a remembered coal path counts from anywhere: a belt far up the line, not one that carries ore', async () => {
  const { s, walked } = await proven();
  const b = boilers[0]!, far = { x: b.x, y: b.y + 80.5 };
  for (const a of s.team) {
    const entities = Array.from({ length: 79 }, (_, i) => ({ name: 'transport-belt', position: { x: b.x, y: b.y + 2.5 + i }, direction: 0 }));
    a.memory.remember('around', 'line', { entities: [{ name: 'inserter', position: { x: b.x, y: b.y + 1.5 }, direction: 8 }, ...entities, { name: 'transport-belt', position: { x: 90, y: 10 }, contents: [{ name: 'iron-ore' }] }] }, { tick: s.tick.v, wall: 0 });
  }
  await s.cut(90, 10);
  await s.run(2100);
  assert.equal(walked(), 0);
  await s.cut(far.x, far.y);
  await s.run(2500);
  assert.equal(walked(), 1);
});

test('the power known good: a repair within 4 minutes means no walk', async () => {
  const { s, walked } = await proven();
  await s.cut();
  await s.run(1800 + 220);
  await s.board.losses('ada', (book) => { for (const l of book.list) l.done = true; });
  await s.run(2400);
  assert.equal(walked(), 0);
});

test('one look that saw the row with coal clears the sign for all; a new sign within 10 minutes of the walk waits', async () => {
  const { s, walked } = await proven();
  await s.cut();
  await s.run(1800 + 360);
  assert.equal(walked(), 1);
  await s.run(2400);
  assert.equal(walked(), 2, 'the second look, then cleared: the belt still lies torn');
  await s.cut(boilers[1]!.x);
  await s.run(1800 + 800);
  assert.equal(walked(), 2, 'one walk per 10 minutes');
});

test('a belt look that saw no boiler is not made again at once', async () => {
  const { s, walked } = await proven();
  s.world.broken = 99;
  await s.cut();
  await s.run(1800 + 500);
  assert.equal(walked(), 3, 'each of three agents once');
});

test('a coal drill that runs out of ore is still noticed', async () => {
  const { s, walked } = await proven();
  const drill = { x: 200, y: 0 };
  const show = (status: string) => { for (const a of s.team) see(a.memory, { name: 'burner-mining-drill', type: 'mining-drill', position: drill, status, ...(status === 'working' ? { mining_target: { name: 'coal' } } : {}) } as Hovered, s.tick.v); };
  show('working'); await s.run(1810);
  show('no_minable_resources');
  await s.run(1800 + 360);
  assert.equal(walked(), 1);
});

/** Each agent remembers the belt that runs 80 tiles up from the first boiler's inserter: the coal path. */
function line(s: ReturnType<typeof setup>) {
  const b = boilers[0]!;
  for (const a of s.team) {
    const belt = Array.from({ length: 79 }, (_, i) => ({ name: 'transport-belt', position: { x: b.x, y: b.y + 2.5 + i }, direction: 0 }));
    a.memory.remember('around', 'line', { entities: [{ name: 'inserter', position: { x: b.x, y: b.y + 1.5 }, direction: 8 }, ...belt] }, { tick: s.tick.v, wall: 0 });
  }
  return { x: b.x, y: b.y + 40.5 };
}

test('a sign older than 10 minutes that nobody walked for stays open', async () => {
  const { s, walked } = await proven();
  await s.cut();
  await s.run(1800 + 360);
  assert.equal(walked(), 1);
  await s.cut(boilers[1]!.x); // just after the walk
  s.tick.v += 660 * 60; // nobody stepped until the sign was older than 10 minutes
  await s.run(s.tick.v / 60 + 120);
  assert.equal(walked(), 2);
});

test('coal lying on a cut belt does not settle the sign: a second look 4 minutes later', async () => {
  const { s, walked } = await proven();
  const far = line(s);
  await s.cut(far.x, far.y);
  await s.run(1800 + 270);
  assert.equal(walked(), 1);
  await s.run(1800 + 450);
  assert.equal(walked(), 1);
  await s.run(1800 + 540);
  assert.equal(walked(), 2);
  await s.run(1800 + 1800);
  assert.equal(walked(), 2, 'no third look for the same loss');
});

test('with no coal path remembered, a belt far off sends one agent while the power is unknown, unless its row carries something else', async () => {
  for (const [ore, walks] of [[false, 2], [true, 0]] as const) {
    const s = setup();
    await s.run(1800);
    s.world.pole = false;
    s.tick.v += 180 * 60; // the last click on the pole is old
    const before = s.sum('rows');
    if (ore) for (const a of s.team) a.memory.remember('around', 'ore', { entities: [{ name: 'transport-belt', position: { x: 110, y: 60 }, contents: [{ name: 'iron-ore' }] }] }, { tick: s.tick.v, wall: 0 });
    await s.cut(100, 60);
    await s.run(s.tick.v / 60 + 60);
    await s.cut(130, 60);
    await s.run(s.tick.v / 60 + 300);
    assert.equal(s.sum('rows') - before, walks, `ore ${ore}`);
  }
});

test('the sign marks are a field on the board, not messages', async () => {
  const { s, walked } = await proven();
  await s.cut();
  await s.run(1800 + 360);
  assert.equal(walked(), 1);
  assert.deepEqual((await s.board.list('pax')).messages.filter((m) => m.text.startsWith('boiler-signs')), []);
  const marks = await boardBoilerTeam(s.board, 'new', async () => s.tick.v).signs!(s.tick.v);
  assert.ok(marks.walked! > 0 && marks.again! > 0);
  await s.run(2400);
  assert.ok((await boardBoilerTeam(s.board, 'new', async () => s.tick.v).signs!(s.tick.v)).cleared! > 0);
});

test('a belt lost while no coal path is remembered: coal lying on the belt does not settle it, the second look finds the boilers empty', async () => {
  const { s, walked } = await proven(IN_REACH);
  await s.cut();
  await s.run(1800 + 270);
  assert.equal(walked(), 1);
  s.world.coal = 0; // the lingering coal is gone
  s.world.pole = false; // and no click on a pole tells: only the second look
  assert.ok(await s.run(1800 + 600, () => s.sum('fills') > 0), 'found empty and filled');
});

test('no belt look is started in a fight', async () => {
  const { s, walked } = await proven();
  s.world.fight = true;
  await s.cut();
  await s.run(1800 + 400);
  assert.equal(walked(), 0);
  s.world.fight = false;
  await s.run(1800 + 500);
  assert.equal(walked(), 1);
});

test('all agents under an order, power unknown: a sign older than 4 minutes sends exactly one', async () => {
  const { s, walked } = await proven();
  for (const n of Object.keys(HOMES)) await s.board.addPlan('human:lead', `NOW ${n}: build the line`);
  s.world.pole = false;
  s.tick.v += 180 * 60;
  await s.cut();
  await s.run(s.tick.v / 60 + 230);
  assert.equal(walked(), 0);
  await s.run(s.tick.v / 60 + 150);
  assert.equal(walked(), 1);
});
