// What a place under attack is worth: who is called, what is rebuilt, what a far call may stop, and arming on the way.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Combat } from '../../../rig/src/combat.ts';
import { Memory } from '../../../rig/src/memory.ts';
import { Board, ATTACK_TTL_MS, CALL_TILES, ANSWER_MS, HUMAN_PREFIX, type AttackVerdict } from '../../src/board.ts';
import { attackWatch, attackText } from '../../src/fight-tool.ts';
import { callTool } from '../../src/loop.ts';
import type { Tool } from '../../src/tools.ts';
import { towardAttack, stockOf, Stocks } from '../../src/stocks.ts';
import { TeamNests } from '../../src/losses-nests.ts';

const HIT = 'entity_under_attack' as const, DEAD = 'entity_destroyed' as const;
const AGENTS = { juno: { x: -40, y: 135 }, mira: { x: 10, y: 135 }, pax: { x: 320, y: 135 } };
const PLACE = { x: 139, y: 136 };
const BARE = [{ name: 'gun-turret', x: 134, y: 131 }, { name: 'gun-turret', x: 144, y: 142 }, ...Array.from({ length: 30 }, (_, i) => ({ name: 'transport-belt', x: 133 + (i % 13), y: 133 + Math.floor(i / 13) }))];

async function withBoard(f: (b: Board, clock: { t: number }) => Promise<void>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'worth-'));
  const clock = { t: 1_000_000 };
  try { await f(new Board(dir, { now: () => clock.t }), clock); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
const stand = async (b: Board) => { for (const [n, p] of Object.entries(AGENTS)) await b.standing(n, { ...p, alive: true, armed: true }); };
/** One wave: every agent gets the alerts of two turrets lost. Returns who was called. */
async function wave(b: Board, tick: number, stands?: { name: string; x: number; y: number }[], name = 'gun-turret'): Promise<Map<string, AttackVerdict>> {
  const out = new Map<string, AttackVerdict>();
  await stand(b);
  for (const [agent, p] of Object.entries(AGENTS)) for (const [x, y] of [[134, 131], [144, 142]]) {
    const v = await b.answerAttack(agent, { x: x!, y: y!, name, tick, ...(stands ? { stands } : {}) }, DEAD, { ...p, alive: true, armed: true });
    if (v.call || !out.has(agent)) out.set(agent, v);
  }
  return out;
}
const called = (w: Map<string, AttackVerdict>) => [...w].filter(([, v]) => v.call).map(([n]) => n);

test('replay: five waves at two turrets and belts; with what stands there unknown one agent is called each time, else nobody', async () => {
  const run = async (stands?: typeof BARE) => {
    let calls = 0, stopped = 0;
    await withBoard(async (b, clock) => {
      for (let i = 1; i <= 5; i++) {
        const w = await wave(b, i * 10_000, stands);
        calls += called(w).length;
        // a call stops the short tool in hand unless the place is far and the tool is given its seconds
        stopped += called(w).length;
        clock.t += ATTACK_TTL_MS;
      }
    });
    return { calls, stopped };
  };
  assert.deepEqual(await run(), { calls: 5, stopped: 5 });
  assert.deepEqual(await run(BARE), { calls: 0, stopped: 0 });
});

test('nothing productive there: written off with one line, its turrets are not offered or listed; a human order overrules', () => withBoard(async (b, clock) => {
  const loss = { name: 'gun-turret', kind: 'ammo-turret', x: 134, y: 131, at: 1 };
  await b.losses('juno', (book) => { book.list.push({ ...loss } as never); });
  const first = await wave(b, 100, BARE);
  assert.deepEqual(called(first), []);
  assert.equal(first.get('juno')!.nobody, 'bare');
  assert.match(attackText({ type: DEAD, name: 'gun-turret', ...PLACE, tick: 100 }, { tick: 100, enemies: [] }, 'juno', first.get('juno')), /nothing of ours works/);
  assert.equal((await b.losses('juno', (book) => book.list.filter((l) => !l.done && !l.lone))).length, 0);
  clock.t += ATTACK_TTL_MS;
  await wave(b, 200, BARE);
  const said = JSON.parse(fs.readFileSync(path.join(b.dir, 'board.json'), 'utf8')).messages as { text: string }[];
  assert.equal(said.filter((m) => /Nothing of ours works/.test(m.text)).length, 1);
  clock.t += ATTACK_TTL_MS;
  await b.postHuman(HUMAN_PREFIX + 'alex', 'juno', ['hold the place at 139, 136']);
  assert.ok(called(await wave(b, 300, BARE)).length >= 1);
  assert.equal((await b.losses('juno', (book) => book.list.filter((l) => !l.done && !l.lone))).length, 1);
}));

test('a drill there keeps it: an outpost calls the nearest and at most one helper, however long; so does a core place at first', () => withBoard(async (b, clock) => {
  const outpost = [...BARE, { name: 'burner-mining-drill', x: 138, y: 138 }];
  const all = new Set<string>();
  for (let i = 0; i < 3; i++) { called(await wave(b, 100 + i, outpost)).forEach((n) => all.add(n)); await stand(b); clock.t += ANSWER_MS * 3; for (const n of Object.keys(AGENTS)) (await b.attackCalls(n, { ...AGENTS[n as keyof typeof AGENTS], alive: true, armed: true })).filter((c) => c.verdict.call).forEach(() => all.add(n)); }
  assert.ok(all.size >= 1 && all.size <= 2, [...all].join());
  clock.t += ATTACK_TTL_MS;
  assert.equal(called(await wave(b, 900, [...outpost, { name: 'lab', x: 140, y: 133 }])).length, 1);
}));

test('an outpost where a character is hit is in danger: the nearest is called from any distance', async () => {
  const outpost = [...BARE, { name: 'burner-mining-drill', x: 138, y: 138 }];
  for (const [name, by] of [['burner-mining-drill', ''], ['character', 'juno']] as const) await withBoard(async (b) => {
    assert.equal((await b.answerAttack('juno', { ...PLACE, name, tick: 1, stands: outpost }, HIT, { x: PLACE.x + CALL_TILES + 1, y: PLACE.y, alive: true, armed: true })).by, by, name);
  });
});

test('the watch sends what the agent remembers there, and says when the place it wakes for is far', () => withBoard(async (b) => {
  const memory = new Memory();
  memory.remember('around', 'me', { entities: BARE.map((e) => ({ name: e.name, position: { x: e.x, y: e.y } })) }, { tick: 0, wall: Date.now() });
  const screen = (x: number) => async () => ({ tick: 100, position: { x, y: 136 }, health: 250, loadedSlot: 1, enemies: [], alerts: [{ type: DEAD, name: 'gun-turret', x: 134, y: 131, tick: 90 }] }) as unknown as Combat;
  const watch = attackWatch(screen(-100), memory, Date.now, { board: b, agent: 'mira' });
  assert.equal(await watch.wake(), false);
  const near = attackWatch(screen(100), new Memory(), Date.now, { board: new Board(fs.mkdtempSync(path.join(os.tmpdir(), 'worth-'))), agent: 'mira' });
  assert.equal(await near.wake(), true);
  assert.equal(near.far!(), false);
  const far = attackWatch(screen(-100), new Memory(), Date.now);
  assert.equal(await far.wake(), true);
  assert.equal(far.far!(), true);
}));

test('a far call lets a short tool end, at most the wait; a near one and a long tool stop at once', async () => {
  const run = async (name: string, rung: boolean | 'far', ms: number, farWaitMs = 10_000) => {
    const tool: Tool = { name, description: '', input_schema: { type: 'object', additionalProperties: false, properties: {}, required: [] },
      run: async (_h, _i, ctx) => { await new Promise<void>((res) => { const t = setTimeout(res, ms); ctx?.signal.addEventListener('abort', () => { clearTimeout(t); res(); }); }); return { ok: !ctx?.signal.aborted, reason: 'cut' }; } };
    const hands = { releaseAll: async () => {}, neutral: async () => ({ ok: true, open: [] }) };
    return (await callTool(tool, hands as never, {}, { limitMs: 30_000, farWaitMs, defence: { alarm: async () => rung } as never })).why;
  };
  assert.equal(await run('take_from', 'far', 700), undefined);
  assert.equal(await run('take_from', true, 3000), 'alarm');
  assert.equal(await run('gather', 'far', 3000), 'alarm');
  assert.equal(await run('take_from', 'far', 5000, 600), 'alarm');
});

test('on the way to a fight a chest nearer than it, or adding at most 60 tiles, is taken; not one at the fight', () => {
  const s = new Stocks({ agent: 'a', memory: new Memory(), tick: async () => 0 });
  const chest = (x: number, y = 0) => stockOf('iron-chest', { x, y }, [{ name: 'firearm-magazine', count: 100 }], 1);
  const pick = (x: number, y = 0) => !!s.nearest([chest(x, y)], ['firearm-magazine'], { x: 0, y: 0 }, { to: { x: 200, y: 0 }, attacks: [{ x: 200, y: 0 }] });
  assert.equal(towardAttack({ x: 200, y: 0 }, { x: 0, y: 0 }, { x: 120, y: 0 }), true);
  // short of the fight, beside the way, behind within the detour
  assert.deepEqual([pick(120), pick(-30), pick(100, 60)], [true, true, true]);
  assert.deepEqual([pick(190), pick(-250), pick(260), pick(0, 120)], [false, false, false, false]);
});

// The front (seen live 2026-12-25): a creep's bait block under a nest, the store's roboport behind it.
const NEST = { x: -697, y: -303 }, BAIT = { x: -677, y: -264 }, STORE = { name: 'roboport', x: -658, y: -200 };
const hitAt = async (b: Board, at: { x: number; y: number }, name: string, stands: { name: string; x: number; y: number }[], type: typeof HIT | typeof DEAD = HIT): Promise<AttackVerdict[]> => {
  new TeamNests(b.dir).saw([{ ...NEST, worm: true }], 100);
  const out: AttackVerdict[] = [];
  for (const n of ['kit', 'juno']) out.push(await b.answerAttack(n, { ...at, name, tick: 200, stands }, type, { x: -660, y: -195, alive: true, armed: true }));
  return out;
};

test('front: lasers, poles and walls under a nest with the roboport behind call nobody', async () => {
  for (const [name, stands, type] of [['laser-turret', [STORE, { name: 'substation', x: -676, y: -260 }], HIT], ['medium-electric-pole', [STORE], DEAD], ['stone-wall', [STORE], HIT]] as const) await withBoard(async (b) => {
    const v = await hitAt(b, BAIT, name, [...stands], type);
    assert.deepEqual(v.map((x) => [x.call, x.by, x.nobody]), [[false, '', 'front'], [false, '', 'front']], name);
    assert.match(attackText({ type, name, ...BAIT, tick: 200 }, { tick: 200, enemies: [] }, 'kit', v[0]), /at the front/);
  });
});

test('front: a base wall 60 tiles from the nest is answered, at 50 it is the front, at 51 it is not', async () => {
  for (const [tiles, called] of [[60, true], [51, true], [50, false]] as const) await withBoard(async (b, clock) => {
    // the roboport comes to the board's knowledge by another look
    await hitAt(b, { x: -640, y: -170 }, 'assembling-machine-1', [STORE]);
    clock.t += ATTACK_TTL_MS;
    const v = await hitAt(b, { x: NEST.x - tiles, y: NEST.y }, 'stone-wall', []);
    assert.equal(v.some((x) => x.call), called, `${tiles} ${JSON.stringify(v)}`);
  });
});

test('front: an outpost with drills under the nest is answered, and so is a place with no roboport known behind it', async () => {
  for (const stands of [[STORE, { name: 'electric-mining-drill', x: -674, y: -262 }], []]) await withBoard(async (b) => {
    assert.ok((await hitAt(b, BAIT, 'laser-turret', stands, DEAD)).some((x) => x.call), JSON.stringify(stands));
  });
});

test('front: a place a human names is answered, and the one called is told to stand at the roboport behind', () => withBoard(async (b) => {
  await b.postHuman(HUMAN_PREFIX + 'alex', 'kit', [`hold the place at ${BAIT.x}, ${BAIT.y}`]);
  const v = (await hitAt(b, BAIT, 'laser-turret', [STORE])).find((x) => x.call)!;
  assert.deepEqual(v.stand, { x: STORE.x, y: STORE.y });
  assert.match(attackText({ type: HIT, name: 'laser-turret', ...BAIT, tick: 200 }, { tick: 200, enemies: [] }, v.by, v), /Stand at the roboport at -658, -200, never past it/);
}));

test('front: a character hit there and a defender asking for help are not silenced', async () => {
  await withBoard(async (b) => {
    await hitAt(b, BAIT, 'laser-turret', [STORE]);
    const v = await b.answerAttack('kit', { ...BAIT, name: 'character', tick: 201, stands: [STORE] }, HIT, { x: -660, y: -195, alive: true, armed: true });
    assert.ok(v.by && !v.nobody, JSON.stringify(v));
  });
  await withBoard(async (b, clock) => {
    const at = { x: -677, y: -240 }, me = { x: -660, y: -195, alive: true, armed: true };
    const first = await b.answerAttack('kit', { ...at, name: 'laser-turret', tick: 200, stands: [STORE] }, HIT, me);
    assert.ok(first.call, 'no nest known yet');
    clock.t += 1000;
    await b.message('kit', 'all', 'need help');
    new TeamNests(b.dir).saw([{ ...NEST, worm: true }], 200);
    clock.t += 1000;
    const after = await b.answerAttack('kit', { ...at, name: 'laser-turret', tick: 260, stands: [STORE] }, HIT, me);
    assert.notEqual(after.nobody, 'front');
    assert.ok(after.call, JSON.stringify(after));
  });
});

test('front: with the only roboport inside a worm\'s reach the one called gets no stand and no walk', () => withBoard(async (b) => {
  await b.postHuman(HUMAN_PREFIX + 'alex', 'kit', ['hold the place at -697, -280']);
  const port = { name: 'roboport', x: -697, y: -270 }; // 33 tiles from a big worm
  new TeamNests(b.dir).saw([{ x: -697, y: -303, worm: true, name: 'big-worm-turret' }], 100);
  const v = (await hitAt(b, { x: -697, y: -280 }, 'laser-turret', [port])).find((x) => x.call)!;
  assert.deepEqual([v.stand, v.noStand], [undefined, true], JSON.stringify(v));
  assert.match(attackText({ type: HIT, name: 'laser-turret', ...BAIT, tick: 200 }, { tick: 200, enemies: [] }, v.by, v), /do not walk/);
}));

const fall = async (b: Board, n: number, at: { x: number; y: number }, stands: { name: string; x: number; y: number }[]) => {
  const out: AttackVerdict[] = [];
  for (let i = 0; i < n; i++) out.push(...await hitAt(b, { x: at.x + i, y: at.y }, i % 2 ? 'stone-wall' : 'laser-turret', stands, DEAD));
  return out;
};
test('front: ten lasers and walls destroyed beside a base building within 40 tiles are answered; nine, or no base, are not', async () => {
  const drill = { name: 'electric-mining-drill', x: BAIT.x, y: BAIT.y + 32 };
  for (const [n, stands, called] of [[9, [STORE, drill], false], [10, [STORE, drill], true], [10, [STORE], false]] as const) await withBoard(async (b) => {
    const v = await fall(b, n, BAIT, [...stands]);
    assert.equal(v.some((x) => x.call), called, `${n} ${stands.length}`);
  });
});

test('front: a front that loses a whole block says so once on the board', () => withBoard(async (b) => {
  await fall(b, 12, BAIT, [STORE]);
  const said = (await b.list('juno')).messages.filter((m) => m.from === 'board' && /laser front/.test(m.text));
  assert.equal(said.length, 1, JSON.stringify(said));
}));

test('front: a guard laser of the forward store is answered, at its roboport', () => withBoard(async (b) => {
  const port = { name: 'roboport', x: -677, y: -255 };
  const v = await hitAt(b, { x: port.x, y: port.y - 5 }, 'laser-turret', [port]);
  const called = v.find((x) => x.call);
  assert.ok(called, JSON.stringify(v));
  assert.deepEqual(called.stand, { x: port.x, y: port.y });
}));

test('front: a nest the newest map look still charts is remembered as seen then', () => withBoard(async (b) => {
  const memory = new Memory(), nests = new TeamNests(b.dir);
  memory.remember('threats', 'me', { nests: [{ ...NEST, worm: true }] }, { tick: 400_000, wall: Date.now() });
  nests.add(memory, 400_100);
  assert.deepEqual([nests.current(400_100).length, nests.current(400_000 + 216_000 + 3600).length, nests.list().length], [1, 0, 1]);
}));

test('front: a nest a look did not reach is not seen anew by it', () => withBoard(async (b) => {
  const memory = new Memory(), nests = new TeamNests(b.dir);
  memory.remember('threats', 'me', { nests: [{ ...NEST, worm: true, last: 100 }] }, { tick: 400_000, wall: Date.now() });
  nests.add(memory, 400_100);
  assert.deepEqual([nests.current(400_100).length, nests.list().length], [0, 1]);
}));

test('front: help called from within 60 tiles of a silent front is answered, from farther it is not', async () => {
  for (const [tiles, lifted] of [[60, true], [61, false]] as const) await withBoard(async (b, clock) => {
    assert.ok((await hitAt(b, BAIT, 'laser-turret', [STORE])).every((v) => v.nobody === 'front'));
    await b.standing('pax', { x: BAIT.x, y: BAIT.y + tiles, alive: true, armed: true });
    clock.t += 1000;
    await b.message('pax', 'all', 'need help here');
    clock.t += 1000;
    const after = await hitAt(b, BAIT, 'laser-turret', [STORE]);
    assert.equal(after.some((v) => v.nobody !== 'front'), lifted, `${tiles} ${JSON.stringify(after)}`);
    if (lifted) assert.ok(after.some((v) => v.call), JSON.stringify(after));
  });
});

test('front: a remembered nest silences only when a look showed it within the hour', async () => {
  for (const [tick, front] of [[200 + 216_000 - 3600, true], [200 + 216_000 + 3600, false]] as const) await withBoard(async (b) => {
    new TeamNests(b.dir).saw([{ ...NEST, worm: true }], 100);
    const v = await b.answerAttack('kit', { ...BAIT, name: 'laser-turret', tick, stands: [STORE] }, HIT, { x: -660, y: -195, alive: true, armed: true });
    assert.equal(v.nobody === 'front', front, JSON.stringify(v));
  });
});
