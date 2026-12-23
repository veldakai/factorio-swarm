// Turrets that need nobody: a place where only loaded turrets are hit calls no agent, and calls one the moment they may not manage.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ALONE_AMMO, ALONE_HIT, ALONE_TURRETS, Board, HELD_ENDS_MS, HELD_FRESH_MS, HELD_PAUSE_MS, HELD_TURRETS, MAX_TURRET_NOTES, OVER_MS, RAID_AMMO, STILL_HIT_MS, UPTO_ONE, UPTO_TWO, ZONE_CHECK_MS, ZONE_SETTLE_MS, type AlertKind, type Standing } from '../../src/board.ts';
import { attackText } from '../../src/fight-tool.ts';

const HIT = 'entity_under_attack', FALLEN = 'entity_destroyed';
const juno = (x: number, o: Partial<Standing> = {}): Standing => ({ x, y: 0, alive: true, armed: true, foes: false, ...o });

/** n turrets of ammo magazines round 0, 0 and juno 100 tiles off, who sees the alarms. */
async function place(n: number, run: (w: { b: Board; clock: { t: number }; hit: (i?: number, kind?: AlertKind, me?: Standing) => ReturnType<Board['answerAttack']>; turret: (i: number) => { x: number; y: number }; pass: (ms: number) => void; saved: () => { attacks: { by: string }[]; turrets: unknown[] } }) => Promise<void>, ammo = 20) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'alone-')), clock = { t: 1_000_000 };
  try {
    const b = new Board(dir, { now: () => clock.t }), turret = (i: number) => ({ x: 2 * (i % 4), y: 2 * Math.floor(i / 4) });
    await b.turretLooks('kit', Array.from({ length: n }, (_, i) => ({ ...turret(i), ammo, tick: 1 })));
    // something works there: else the place is written off
    const stands = [{ name: 'electric-mining-drill', x: 10, y: 10 }];
    const hit = (i = 0, kind: AlertKind = HIT, me = juno(100)) => b.answerAttack('juno', { ...turret(i), name: 'gun-turret', tick: Math.round(clock.t * 0.06), stands }, kind, me);
    await run({ b, clock, hit, turret, pass: (ms) => { clock.t += ms; }, saved: () => JSON.parse(fs.readFileSync(path.join(dir, 'board.json'), 'utf8')) });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
const calls = (v: { by: string; call: boolean }) => [v.by, v.call];
const YES = ['juno', true], NO = ['', false];

test('only a loaded turret hit: nobody is called, however near; the line says so, and the refill is offered after', () => place(ALONE_TURRETS, async ({ b, hit, pass }) => {
  const v = await hit(0, HIT, juno(20));
  assert.deepEqual([...calls(v), v.nobody], [...NO, 'held']);
  assert.match(attackText({ type: HIT, name: 'gun-turret', x: 0, y: 0, tick: 0 }, { tick: 0, enemies: [] }, 'juno', v), /the turrets there hold it; nobody is called/);
  pass(OVER_MS);
  assert.deepEqual((await b.attackCalls('juno', juno(100))).map((c) => [c.verdict.over, c.verdict.tidy, c.verdict.call]), [[true, true, false]]);
}));

test('ALONE_TURRETS loaded turrets are needed round the one hit', async () => {
  await place(ALONE_TURRETS - 1, async ({ hit }) => assert.equal((await hit()).by, 'juno'));
  await place(ALONE_TURRETS, async ({ b, hit }) => {
    await b.turretLooks('kit', [{ x: 100, y: 0, ammo: 20, tick: 1 }]);
    assert.deepEqual(calls(await hit()), NO);
  });
});

for (const kind of ['turret', 'other building'] as const) test(`a fallen ${kind} calls at once`, () => place(8, async ({ b, clock, hit, pass }) => {
  assert.deepEqual(calls(await hit()), NO);
  pass(1000);
  const v = kind === 'turret' ? await hit(1, FALLEN) : await b.answerAttack('juno', { x: 5, y: 5, name: 'transport-belt', tick: Math.round(clock.t * 0.06) }, FALLEN, juno(100));
  assert.deepEqual(calls(v), YES);
}));

test('the call stands on the board: an agent that sees no new alert hears it too', () => place(8, async ({ b, hit, pass }) => {
  await hit();
  pass(1000);
  await b.answerAttack('mira', { x: 2, y: 0, name: 'gun-turret', tick: 70_000 }, FALLEN, { x: 300, y: 0, alive: true, armed: true });
  assert.deepEqual((await b.attackCalls('juno', juno(100))).map((c) => c.verdict.call), [true]);
}));

test('damage for HELD_ENDS_MS calls, not before; a pause under HELD_PAUSE_MS counts on', () => place(8, async ({ hit, pass }) => {
  for (let t = 0; t < HELD_ENDS_MS; t += 5000) { assert.deepEqual(calls(await hit()), NO, `${t} ms`); pass(5000); }
  assert.deepEqual(calls(await hit()), YES);
  pass(HELD_PAUSE_MS - 1000);
  assert.deepEqual(calls(await hit()), YES);
}));

test('turrets last seen (nearly) empty call: too few magazines, a look too old, or attacks since the look that used them up', async () => {
  await place(8, async ({ hit }) => assert.equal((await hit()).by, 'juno'), ALONE_AMMO - 1);
  await place(8, async ({ hit }) => assert.equal((await hit()).by, ''), ALONE_AMMO);
  await place(8, async ({ hit, pass }) => { pass(HELD_FRESH_MS); assert.equal((await hit()).by, ''); });
  await place(8, async ({ hit, pass }) => { pass(HELD_FRESH_MS + 1); assert.equal((await hit()).by, 'juno'); });
  // the one hit is empty, those round it are not
  await place(8, async ({ b, hit, turret }) => { await b.turretLooks('kit', [{ ...turret(0), ammo: 0, tick: 2 }]); assert.equal((await hit()).by, 'juno'); });
  for (const [ammo, by] of [[2 * RAID_AMMO + ALONE_AMMO, ''], [2 * RAID_AMMO + ALONE_AMMO - 1, 'juno']] as const) await place(8, async ({ hit, pass }) => {
    pass(1000);
    for (let i = 0; i < 2; i++) { assert.equal((await hit()).by, ''); pass(HELD_PAUSE_MS + 1000); }
    assert.equal((await hit()).by, by, `${ammo} magazines, the third attack since the look`);
  }, ammo);
});

test('more enemies than the turrets can take, or more than ALONE_HIT turrets hit, calls', async () => {
  for (const [n, foes, by] of [[ALONE_TURRETS, UPTO_ONE, ''], [ALONE_TURRETS, UPTO_ONE + 1, 'juno'], [HELD_TURRETS, UPTO_TWO, ''], [HELD_TURRETS, UPTO_TWO + 1, 'juno']] as const) {
    await place(n, async ({ hit }) => assert.equal((await hit(0, HIT, juno(30, { foes: true, enemies: foes }))).by, by, `${n} turrets, ${foes} enemies`));
  }
  await place(8, async ({ hit }) => {
    for (let i = 0; i < ALONE_HIT; i++) { await hit(i); assert.equal((await hit(i)).by, '', `${i + 1} hit`); }
    assert.equal((await hit(ALONE_HIT)).by, 'juno');
  });
});

test('an agent there sees worms and nothing that moves: they shoot from out of reach, and somebody is called', () => place(8, async ({ b, hit, pass }) => {
  assert.deepEqual(calls(await hit()), NO);
  pass(1000);
  await b.standing('juno', juno(30, { foes: true, enemies: 0 }));
  assert.deepEqual(calls(await hit(0, HIT, juno(30, { foes: true, enemies: 0 }))), YES);
}));

test('a machine or a player hit there is no hit on a turret: the rules for those', () => place(8, async ({ b }) => {
  assert.equal((await b.answerAttack('juno', { x: 0, y: 0, name: 'character', tick: 60_000 }, HIT, juno(30))).by, 'juno');
}));

test('who was called for this wave stays called; the next wave is judged anew', () => place(8, async ({ hit, pass }) => {
  assert.deepEqual(calls(await hit(0, HIT, juno(30, { foes: true, enemies: UPTO_TWO + 1 }))), YES);
  pass(3000);
  assert.equal((await hit()).by, 'juno');
  pass(HELD_PAUSE_MS + OVER_MS);
  assert.deepEqual(calls(await hit()), NO);
}, 40));

test('with zones: the agent of the zone is the one called when a turret falls, and a place that needs nobody does not hold it back from others', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'alone-')), clock = { t: 1_000_000 };
  try {
    const b = new Board(dir, { now: () => clock.t }), tick = () => Math.round(clock.t * 0.06);
    await b.switchZones(true);
    const AT = { juno: { x: 0, y: 30 }, kit: { x: 190, y: 30 }, mira: { x: 400, y: 30 } };
    const say = async () => { for (const [n, p] of Object.entries(AT)) await b.standing(n, { ...p, alive: true, armed: true, foes: false }); };
    await b.turretLooks('kit', [0, 200, 400].flatMap((x) => [0, 2, 4, 6].map((d) => ({ x: x + d, y: 0, ammo: 20, tick: 1 }))));
    for (let t = 0; t <= ZONE_SETTLE_MS + ZONE_CHECK_MS; t += 5000) { await say(); clock.t += 5000; }
    assert.deepEqual(b.zones().map((z) => z.agent), ['juno', 'kit', 'mira']);
    const look = async (x: number, type: AlertKind, d = 0) => {
      const called: string[] = [];
      for (const n of ['mira', 'kit', 'juno'] as const) if ((await b.attackLook(n, [{ x: x + d, y: 0, name: 'gun-turret', type, tick: tick(), stands: [{ name: 'electric-mining-drill', x: x + 10, y: 10 }] }], { ...AT[n], alive: true, armed: true, foes: false })).verdicts[0]!.call) called.push(n);
      return called;
    };
    assert.deepEqual(await look(400, HIT), []);
    clock.t += 1000;
    assert.deepEqual(await look(200, HIT), []);
    clock.t += 1000;
    assert.deepEqual(await look(400, FALLEN, 2), ['mira']);
    // mira dies: kit goes, although its own place was hit a moment ago
    await b.standing('mira', { ...AT.mira, alive: false });
    assert.equal((await b.attackLook('kit', [{ x: 402, y: 0, name: 'gun-turret', type: FALLEN, tick: tick() }], { ...AT.kit, alive: true, armed: true, foes: false })).verdicts[0]!.call, true);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a fallen turret the game lists for 28 s more is no new damage: the attack is over OVER_MS after it, and nobody is called to it', () => place(3, async ({ b, clock, pass }) => {
  const fallen = { x: 0, y: 0, name: 'gun-turret', tick: 60_000 };
  const ask = () => b.answerAttack('juno', fallen, FALLEN, juno(100));
  assert.deepEqual(calls(await ask()), YES);
  for (let t = 1000; t < OVER_MS; t += 1000) { pass(1000); assert.equal((await ask()).call, true, `${t} ms`); }
  pass(1000);
  assert.equal((await ask()).call, false);
  // another agent that sees the listed alert now
  assert.equal((await b.answerAttack('mira', fallen, FALLEN, { x: 50, y: 0, alive: true, armed: true })).call, false);
  assert.ok(clock.t);
}));

test('who saw no enemy there and left counts once the damage has stopped, not while it arrives', () => place(3, async ({ b, hit, pass, saved }) => {
  const quiet = () => !!(saved().attacks[0] as { quiet?: boolean }).quiet;
  await b.standing('mira', { x: 200, y: 0, alive: true, armed: true });
  await hit();
  pass(1000);
  await b.standing('juno', juno(5));
  assert.equal(quiet(), false);
  await b.standing('juno', juno(100));
  pass(STILL_HIT_MS - 1000);
  await b.attackCalls('mira', { x: 200, y: 0, alive: true, armed: true });
  assert.equal(quiet(), true);
}));

test('the notes of a wide base are kept: a place looked at before 400 other turrets still needs nobody', () => place(8, async ({ b, hit, saved }) => {
  assert.ok(MAX_TURRET_NOTES >= 408);
  await b.turretLooks('kit', Array.from({ length: 400 }, (_, i) => ({ x: 1000 + 2 * i, y: 0, ammo: 10, tick: 1 })));
  assert.equal(saved().turrets.length, 408);
  assert.deepEqual(calls(await hit()), NO);
}));

test('a place is not seen quiet while damage arrives: the call of everybody stands through the next hit', () => place(3, async ({ b, clock, hit, pass, saved }) => {
  await b.standing('mira', { x: 60, y: 0, alive: true, armed: true, foes: false });
  await hit(0, FALLEN); await hit(1, FALLEN);
  const large = () => (saved().attacks[0] as { large?: boolean }).large;
  assert.equal(large(), true);
  pass(1000);
  const here = { ...juno(5), foes: false };
  await b.standing('juno', here); // the alert is still listed, no enemy on this screen
  pass(1000);
  await hit(2, HIT, here);
  assert.equal(large(), true, 'the same attack, no new wave');
  pass(STILL_HIT_MS);
  await b.standing('juno', here);
  assert.equal((await b.attackCalls('mira', { x: 60, y: 0, alive: true, armed: true })).some((c) => c.verdict.call), false, 'no new damage: quiet');
  assert.ok(clock.t);
}));
