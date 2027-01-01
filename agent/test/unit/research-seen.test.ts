// Three agents, each with its own memory, one board: what one saw of the packs counts for all; a pack nobody saw is unknown.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Board } from '../../src/board.ts';
import { researchDuty, SAY_AGAIN_MS, SWITCH_MS } from '../../src/research-duty.ts';
import { heldPacks, screenFree, teamPacks } from '../../src/run.ts';
import { Looks } from '../../../rig/src/looks.ts';
import type { Player } from '../../../rig/src/player.ts';
import { Memory } from '../../../rig/src/memory.ts';
import type { Combat } from '../../../rig/src/combat.ts';
import type { ResearchView, Tech } from '../../../rig/src/research.ts';

const RED = 'automation-science-pack', GREEN = 'logistic-science-pack', MIL = 'military-science-pack';
const tech = (name: string, ...packs: string[]): Tech => ({ name, units: 100_000, seconds: 30, progress: 0, packs: Object.fromEntries(packs.map((p) => [p, 1])) });
const AGENTS = ['juno', 'mira', 'pax'], STEP = 10_000, HOUR = 3_600_000, START = 1_000_000;

type Seen = { type: 'container' | 'lab'; items?: Record<string, number>; hover?: true }[];

/** An hour (or `ms`) in which the current research never moves; pax alone has seen `seen`. */
async function hour(topics: Tech[], rates: (ms: number) => Record<string, number>, seen: Seen, ms = HOUR) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'seen-'));
  let t = START, queue = [topics[0]!.name], slowest = 0;
  const tick = () => Math.round(t * 0.06);
  const switches: number[] = [];
  const view = (): ResearchView => ({ current: { name: queue[0]!, progress: 0 }, queue: [...queue], researched: [], by_action: [], available: topics });
  try {
    const team = AGENTS.map((name) => {
      const memory = new Memory(), board = new Board(dir, { now: () => t });
      if (name === 'pax') seen.forEach((f, i) => memory.remember('at', `x@${i},0`, { name: f.type === 'lab' ? 'lab' : 'steel-chest', type: f.type, position: { x: i, y: 0 }, ...(f.items ? { contents: Object.entries(f.items).map(([n, count]) => ({ name: n, count })) } : {}), ...(f.hover ? { health: { now: 150, max: 150 } } : {}) }, { tick: tick(), wall: 0 }));
      let labsSeen = false;
      return researchDuty({
        now: () => t, glance: async () => view().current, view: async () => view(), goals: async () => [], labs: async () => 29,
        packs: async () => Object.keys(rates(t - START)), rates: async () => rates(t - START),
        stock: async () => { const s = await teamPacks({ agent: name, memory, tick: tick(), team: board }); labsSeen = s.labsSeen; return s.packs; },
        labsSeen: async () => labsSeen,
        claim: (ms) => board.claimResearch(name, ms), record: (f) => board.researchRecord(f),
        stuck: async (s) => { const due = await board.holdPack(name, s, SAY_AGAIN_MS); if (due) await board.message(name, 'all', s!.line); return due; },
      });
    });
    for (; t < START + ms; t += STEP) {
      for (const duty of team) {
        const from = performance.now();
        const text = await duty.job();
        slowest = Math.max(slowest, performance.now() - from);
        if (!text?.includes('first: true')) continue;
        switches.push(t - START);
        const names = [...text.matchAll(/^- (\S+)/gm)].map((m) => m[1]!);
        queue = [...names, ...queue.filter((n) => !names.includes(n))];
      }
    }
    const file = path.join(dir, 'board.json');
    const messages = fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, 'utf8')) as { messages?: { text: string }[] }).messages ?? [] : [];
    return { switches, lines: messages.map((m) => m.text).filter((x) => x.startsWith('research waits')), slowest };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

const flat = (r: Record<string, number>) => () => r;
const both = [tech('a', RED, GREEN), tech('b', RED, GREEN)];

test('6,400 packs one agent saw: no line says there are none', async (ctx) => {
  const g = await hour(both, flat({}), [{ type: 'container', items: { [RED]: 6400, [GREEN]: 6400 } }, { type: 'lab', items: { [RED]: 1 } }]);
  ctx.diagnostic(`lines ${g.lines.length}, slowest step ${g.slowest.toFixed(1)} ms`);
  assert.ok(g.slowest < 500, String(g.slowest)); // a few ms alone; very loose, as the machine is shared with the game and other suites
  assert.deepEqual([g.lines.length, g.switches.length], [0, 0]);
});

const BLUE = 'chemical-science-pack';
const gaps = (s: number[]) => s.slice(1).map((x, i) => x - s[i]!);

test('three hours on a topic whose pack is unknown: a known one goes first at once, no line', async () => {
  const g = await hour([tech('u', RED, BLUE), tech('a', RED, GREEN)], flat({ [RED]: 20, [GREEN]: 20 }), [], 3 * HOUR);
  assert.equal(g.lines.length, 0);
  assert.equal(g.switches.length, 1);
  assert.ok(g.switches[0]! < SWITCH_MS, String(g.switches));
});

test('packs nobody has seen and no topic is known to be fed: no line and no switch', async () => {
  const g = await hour([tech('a', RED, GREEN), tech('m', MIL)], flat({}), [], 3 * HOUR);
  assert.deepEqual([g.lines.length, g.switches.length], [0, 0]);
});

test('a sighting that grows older than 30 minutes: the topic then counts as slow', async () => {
  // Military is made only from the fifth minute on, when the one who saw the chest has shared it.
  const g = await hour([tech('a', RED, GREEN), tech('m', MIL)], (ms): Record<string, number> => (ms < 5 * 60_000 ? {} : { [MIL]: 9 }), [{ type: 'container', items: { [RED]: 6400, [GREEN]: 6400 } }]);
  assert.equal(g.lines.length, 0);
  assert.equal(g.switches.length, 1, String(g.switches));
  assert.ok(g.switches[0]! > 30 * 60_000, String(g.switches));
});

test('a pack that comes and goes, no lab seen: switches back, at most one in 10 minutes', async () => {
  for (const minutes of [2, 15]) {
    const swing = (ms: number): Record<string, number> => (Math.floor(ms / (minutes * 60_000)) % 2 ? { [RED]: 20, [BLUE]: 20 } : { [RED]: 20, [GREEN]: 20 });
    const g = await hour([tech('u', RED, BLUE), tech('a', RED, GREEN)], swing, [], 3 * HOUR);
    assert.ok(g.switches.length >= 2, String(g.switches));
    assert.ok(gaps(g.switches).every((x) => x >= SWITCH_MS), String(g.switches));
    assert.equal(g.lines.length, 0);
  }
});

test('a lab seen empty is a sighting of 0; a hover of a lab is none', async () => {
  const topics = [tech('a', RED, GREEN), tech('m', MIL)];
  const run = async (lab: Seen) => {
    const g = await hour(topics, flat({}), lab);
    return g.lines.length;
  };
  assert.ok((await run([{ type: 'lab' }])) >= 1);
  assert.equal(await run([{ type: 'lab', hover: true }]), 0);
  const memory = new Memory(), lab = { name: 'lab', type: 'lab', position: { x: 0, y: 0 } };
  memory.remember('at', 'lab@0,0', { ...lab, contents: [{ name: RED, count: 50 }] }, { tick: 100, wall: 0 });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'seen-'));
  try {
    const team = new Board(dir);
    assert.deepEqual((await teamPacks({ agent: 'pax', memory, tick: 100, team })).packs, { [RED]: 50 });
    memory.remember('at', 'chest@9,0', { name: 'steel-chest', type: 'container', position: { x: 9, y: 0 }, contents: [{ name: MIL, count: 5 }] }, { tick: 100, wall: 0 });
    assert.deepEqual((await teamPacks({ agent: 'pax', memory, tick: 100, team, labsOnly: true })).packs, { [RED]: 50 });
    memory.invalidate('at', 'chest@9,0');
    memory.remember('at', 'lab@0,0', lab, { tick: 200, wall: 0 });
    assert.deepEqual(await teamPacks({ agent: 'pax', memory, tick: 200, team }), { packs: {}, labsSeen: true });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('on Vulcanus, packs in Nauvis chests are had (50 and more); one nobody has is not', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'held-'));
  try {
    const team = new Board(dir), nauvis = new Memory(), mira = new Memory(), tick = 1_000_000;
    const chest = (x: number, name: string, count: number) => nauvis.remember('at', `chest@${x},0`, { name: 'steel-chest', type: 'container', position: { x, y: 0 }, contents: [{ name, count }] }, { tick: 100, wall: 0 });
    chest(1, RED, 49); chest(2, RED, 1); chest(3, GREEN, 49);
    await heldPacks({ agent: 'juno', memory: nauvis, tick, team }); // juno, on Nauvis, puts its chests on the board; the look is hours old
    const looks = new Looks({} as Player), METAL = 'metallurgic-science-pack';
    Object.assign(looks, { clock: async () => ({ tick, wall: 0 }), production: async () => ({ ok: true, value: { rows: [{ item: METAL, produced: 9, consumed: 0 }] } }) });
    looks.labPacks = () => heldPacks({ agent: 'mira', memory: mira, tick, team });
    const r = await looks.availablePacks();
    assert.ok(r.ok);
    assert.deepEqual([...r.packs].sort(), [RED, METAL]); // red: exactly 50; green: 49; military: nowhere
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a lab seen inside without the pack, and none in a chest: known to be 0', async () => {
  const g = await hour([tech('a', RED, GREEN), tech('m', MIL)], flat({ [MIL]: 9 }), [{ type: 'lab', items: { [RED]: 3 } }]);
  assert.ok(g.switches.length >= 1);
});

test('packs one agent saw keep the 10 minutes between two switches', async (ctx) => {
  // Red is never made: only pax knows of it. Military and green take turns being scarce.
  const swing = (ms: number) => (Math.floor(ms / (4 * 60_000)) % 2 ? { [MIL]: 4, [GREEN]: 40 } : { [MIL]: 40, [GREEN]: 4 });
  const g = await hour([tech('m', RED, MIL), tech('g', RED, GREEN)], swing, [{ type: 'container', items: { [RED]: 6400 } }]);
  ctx.diagnostic(`switches at ${g.switches.map((x) => x / 1000)} s`);
  assert.ok(g.switches.length >= 1);
  assert.ok(g.switches.slice(1).every((x, i) => x - g.switches[i]! >= SWITCH_MS), String(g.switches));
});

test('an alert, a fight or an urgent order during a wanted look: the screen stays closed until it is over', async () => {
  const self = async () => ({ opened: 'none', cursor: undefined, cursor_ghost: undefined }) as never;
  let alert = true, urgent = false, opened = 0, t = START;
  const combat = async () => ({ tick: 100, health: 250, position: { x: 0, y: 0 }, enemies: [], alerts: alert ? [{ type: 'entity_under_attack', tick: 100, x: 50, y: 50 }] : [] }) as unknown as Combat;
  const free = () => screenFree({ self, trouble: () => false, combat, urgent: async () => urgent });
  const duty = researchDuty({ now: () => t, glance: async () => null, goals: async () => [], packs: async () => [RED],
    view: async () => { if (!(await free())) return undefined; opened++; return { current: null, queue: [], researched: [], by_action: [], available: [tech('a', RED)] }; } });
  assert.equal(await duty.job(), undefined);
  alert = false; urgent = true; t += 2 * 60_000;
  assert.equal(await duty.job(), undefined);
  assert.equal(opened, 0);
  urgent = false; t += 2 * 60_000;
  assert.match((await duty.job()) ?? '', /JOB \(research\)/);
  assert.equal(opened, 1);
});

test('an attack alert farther than 100 tiles from the body does not shut the screen', async () => {
  const self = async () => ({ opened: 'none', cursor: undefined, cursor_ghost: undefined }) as never;
  for (const [x, free] of [[100, false], [101, true]] as const) {
    const combat = async () => ({ tick: 100, health: 250, position: { x: 0, y: 0 }, enemies: [], alerts: [{ type: 'entity_destroyed', tick: 100, x, y: 0 }] }) as unknown as Combat;
    assert.equal(await screenFree({ self, trouble: () => false, combat }), free, String(x));
  }
});

test('mapShut: a look that closes the map is not taken while the agent has the map view open', async () => {
  for (const [render_mode, free] of [['game', true], ['chart', false], ['chart_zoomed_in', false]] as const) {
    const self = async () => ({ opened: 'none', cursor: undefined, cursor_ghost: undefined, render_mode }) as never;
    const why: string[] = [];
    assert.equal(await screenFree({ self, trouble: () => false, mapShut: true, why: (w) => why.push(w) }), free, render_mode);
    assert.deepEqual(why, free ? [] : ['map view open']);
    assert.equal(await screenFree({ self, trouble: () => false }), true, 'other looks as before');
  }
});
