// Three agents, ten minutes, 100 enemies at three core places at once and in turn: every core place has somebody on the way, nobody
// is dragged to and fro, and a call stops an agent's short tool once. Agents follow their latest call and finish their fights.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Alert, Combat } from '../../../rig/src/combat.ts';
import { Memory } from '../../../rig/src/memory.ts';
import { Board, ANSWER_MS, ATTACK_TILES, HUMAN_PREFIX } from '../../src/board.ts';
import { attackWatch } from '../../src/fight-tool.ts';

const NAMES = ['juno', 'kit', 'mira'];
const PLACES = [{ x: 0, y: 0 }, { x: 240, y: 0 }, { x: 0, y: 240 }];
const HOME = [{ x: 60, y: 60 }, { x: 80, y: 60 }, { x: 60, y: 80 }];
const STEP = 2, TOTAL = 600, FIGHT_S = 50, LULL_S = 20, TILES_PER_S = 8, RESPAWN_NEVER = -1;
const far = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);

/** at once: all three places, each again a lull after it is beaten; then in turn, one at a time. dead: who dies at 100 s. */
async function simulate(urgent: boolean, dead: number = RESPAWN_NEVER, held = false) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'core-'));
  const clock = { t: 1_000_000 };
  try {
    const b = new Board(dir, { now: () => clock.t });
    // held: the places after the first are loaded turret blocks, and only the first one's gap counts
    if (held) await b.turretLooks('kit', PLACES.slice(1).flatMap((p) => Array.from({ length: 12 }, (_, i) => ({ x: p.x + 2 * (i % 4), y: p.y + 3 + 2 * Math.floor(i / 4), ammo: 20, tick: 1 }))));
    if (urgent) for (const n of NAMES) assert.ok((await b.postHuman(HUMAN_PREFIX + 'lead', n, ['URGENT work'])).ok);
    let tick = 0, second = 0;
    const on = PLACES.map(() => false), fought = PLACES.map(() => 0), again = PLACES.map(() => 0);
    const me = NAMES.map((_, i) => ({ ...HOME[i]!, target: -1, latest: -1, fighting: false, calls: 0, stops: 0, alive: true }));
    const alerts = (): Alert[] => PLACES.flatMap((p, i) => (on[i] ? [{ type: 'entity_under_attack' as const, name: 'boiler', x: p.x, y: p.y, tick }] : []));
    const screen = (a: (typeof me)[number]): Combat => {
      const here = PLACES.some((p, i) => on[i] && far(a, p) <= ATTACK_TILES);
      return { tick, position: { x: a.x, y: a.y }, health: a.alive ? 1 : null, loadedSlot: 1, alerts: alerts(),
        enemies: here ? [{ name: 'medium-biter', kind: 'unit', count: 100, nearest: { x: a.x, y: a.y } }] : [] } as unknown as Combat;
    };
    const watches = NAMES.map((n, i) => attackWatch(async () => screen(me[i]!), new Memory(), () => clock.t, { board: b, agent: n }));
    const gap = PLACES.map(() => 0);
    let worst = 0, turn = 0;
    for (second = 0; second < TOTAL; second += STEP) {
      clock.t += STEP * 1000; tick += STEP * 60;
      if (second < 300) PLACES.forEach((_, i) => { if (!on[i] && second >= again[i]!) on[i] = true; });
      else if (!on.some(Boolean) && second >= Math.max(...again)) on[turn++ % 3] = true;
      if (dead >= 0 && second === 100) me[dead]!.alive = false;
      for (const [i, a] of me.entries()) {
        if (!a.alive) { await b.standing(NAMES[i]!, { x: a.x, y: a.y, alive: false }); continue; }
        const w = watches[i]!;
        if (await w.wake()) a.stops++;
        const line = await w.line(), place = w.place?.();
        if (line?.startsWith('ATTACK') && place) {
          a.calls++;
          a.latest = PLACES.findIndex((p) => far(p, place) <= ATTACK_TILES);
        }
        if (!a.fighting && a.latest >= 0) { if (on[a.latest]) a.target = a.latest; a.latest = -1; }
        if (a.target >= 0 && !on[a.target]) a.target = -1;
        const to = a.target >= 0 ? PLACES[a.target]! : HOME[i]!, d = far(a, to), step = Math.min(d, TILES_PER_S * STEP);
        if (d) { a.x += ((to.x - a.x) / d) * step; a.y += ((to.y - a.y) / d) * step; }
        a.fighting = a.target >= 0 && far(a, PLACES[a.target]!) <= ATTACK_TILES;
        await b.standing(NAMES[i]!, { x: a.x, y: a.y, alive: true, armed: true, fighting: a.fighting, foes: a.fighting, enemies: a.fighting ? 100 : 0 });
      }
      PLACES.forEach((p, i) => {
        if (!on[i]) { gap[i] = 0; return; }
        if (me.some((a) => a.alive && a.fighting && far(a, p) <= ATTACK_TILES)) fought[i]! += STEP;
        if (fought[i]! >= FIGHT_S) { on[i] = false; fought[i] = 0; again[i] = second + LULL_S; }
      });
      // unmanned: nobody there or on the way, though there are enough living agents for every attacked place
      const alive = me.filter((a) => a.alive).length, attacked = on.filter(Boolean).length;
      const manned = PLACES.filter((_, i) => on[i] && me.some((a) => a.alive && a.target === i)).length;
      PLACES.forEach((_, i) => {
        const nobody = on[i] && !me.some((a) => a.alive && a.target === i) && (attacked <= alive || manned < alive);
        gap[i] = nobody ? gap[i]! + STEP : 0;
        if (!held || i === 0) worst = Math.max(worst, gap[i]!);
        if (gap[i]! === 40 && dead >= 0) process.stderr.write(`DBG ${second} ${urgent} place ${i} on ${on} me ${me.map((a) => `${a.alive}:${a.target}:${a.fighting}:${Math.round(a.x)},${Math.round(a.y)}`)} ${fs.readFileSync(path.join(dir, 'board.json'), 'utf8').match(/"attacks":\[.*?\],"works"/)?.[0].replace(/"(hurt|hit|stands)":(\{.*?\}|\[.*?\]),/g, '')}\n`);
      });
    }
    return { worst, calls: me.map((a) => a.calls), stops: me.map((a) => a.stops) };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

for (const urgent of [true, false]) {
  test(`waves at two held blocks and one core place: it has its defender${urgent ? ', all under URGENT orders' : ''}`, async (t) => {
    const r = await simulate(urgent, RESPAWN_NEVER, true);
    t.diagnostic(JSON.stringify(r));
    assert.ok(r.worst <= 12, `unmanned ${r.worst} s`);
  });
}

test('a newer alert of an attack that already stopped the tool stops nothing again', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'core-'));
  try {
    let t = 1_000_000, tick = 0;
    const b = new Board(dir, { now: () => t });
    const w = attackWatch(async () => ({ tick, position: { x: 100, y: 0 }, health: 1, loadedSlot: 1, enemies: [],
      alerts: [{ type: 'entity_destroyed', name: 'boiler', x: 0, y: 0, tick }] }) as unknown as Combat, new Memory(), () => t, { board: b, agent: 'kit' });
    const woke: boolean[] = [];
    for (let i = 0; i < 5; i++) { t += 4000; tick += 240; woke.push(await w.wake()); await w.line(); }
    assert.deepEqual(woke, [true, false, false, false, false]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a defender that asks for help or dies is replaced at once by the next nearest, under URGENT orders too', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'core-'));
  try {
    const b = new Board(dir, { now: () => 1_000_000 });
    for (const n of NAMES) assert.ok((await b.postHuman(HUMAN_PREFIX + 'lead', n, ['URGENT work'])).ok);
    const at = (x: number, alive = true) => ({ x, y: 0, alive });
    const ask = async () => (await b.answerAttack('mira', { x: 0, y: 0, name: 'boiler', tick: 1 }, 'entity_under_attack', at(900))).by;
    await b.standing('juno', at(100));
    await b.standing('kit', at(200));
    assert.equal(await ask(), 'juno');
    await b.message('juno', 'all', 'help');
    assert.equal(await ask(), 'kit');
    await b.standing('kit', at(200, false));
    assert.equal(await ask(), 'mira'); // farther than juno, but juno asked for help
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a posted agent told of a place nobody is assigned to hears that nobody goes, not an empty name', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'core-'));
  try {
    const b = new Board(dir, { now: () => 1_000_000 });
    await b.turretLooks('kit', Array.from({ length: 8 }, (_, i) => ({ x: 500 + i, y: 0, ammo: 20, tick: 1 })));
    await b.standing('juno', { x: 100, y: 0, alive: true });
    assert.equal((await b.answerAttack('juno', { x: 0, y: 0, name: 'boiler', tick: 1 }, 'entity_under_attack', { x: 100, y: 0, alive: true })).by, 'juno');
    const v = await b.answerAttack('juno', { x: 500, y: 3, name: 'lab', tick: 1 }, 'entity_under_attack', { x: 100, y: 0, alive: true });
    assert.deepEqual([v.by, v.nobody], ['', 'held']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

for (const urgent of [true, false]) for (const dead of [RESPAWN_NEVER, 2]) {
  test(`core places keep a defender: ${urgent ? 'all under URGENT orders' : 'no orders'}${dead < 0 ? '' : ', one agent dead'}`, async (t) => {
    const r = await simulate(urgent, dead);
    t.diagnostic(JSON.stringify(r));
    assert.ok(r.worst <= ANSWER_MS / 1000, `unmanned ${r.worst} s`);
    assert.ok(r.calls.every((c) => c <= 30), `calls ${r.calls}`);
    assert.ok(r.stops.every((c) => c <= 30), `stops ${r.stops}`);
  });
}
