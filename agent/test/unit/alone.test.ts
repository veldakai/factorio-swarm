// Turrets that need nobody: a place where only loaded turrets are hit calls no agent, and calls one the moment they may not manage.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ALONE_AMMO, ALONE_HIT, Board, CALL_TILES, FAR_TILES, FIT_BACK_MS, FIT_HEALTH, FIT_MAGAZINES, GROUP_FOES, GUARD_TURRETS, WAY_TILES, HELD_ENDS_MS, HELD_FRESH_MS, HELD_PAUSE_MS, MAX_TURRET_NOTES, OVER_MS, RAID_AMMO, STILL_HIT_MS, ZONE_CHECK_MS, ZONE_SETTLE_MS, type AlertKind, type Standing } from '../../src/board.ts';
import { attackText, attackWatch } from '../../src/fight-tool.ts';
import { Memory } from '../../../rig/src/memory.ts';
import type { Combat } from '../../../rig/src/combat.ts';
import { TURRET_WORTH } from '../../../rig/src/refuge.ts';
import { TURRET_TILES } from '../../../rig/src/safe-route.ts';

const HIT = 'entity_under_attack', FALLEN = 'entity_destroyed';
/** These are the rules for places with fewer turrets than hold one while things fall (held-by-turrets.test.ts). */
const FEW = GUARD_TURRETS - 1;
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

test('only a loaded turret hit: nobody is called, however near; the line says so, and nobody is sent there after', () => place(1, async ({ b, hit, pass }) => {
  const v = await hit(0, HIT, juno(20));
  assert.deepEqual([...calls(v), v.nobody], [...NO, 'held']);
  assert.match(attackText({ type: HIT, name: 'gun-turret', x: 0, y: 0, tick: 0 }, { tick: 0, enemies: [] }, 'juno', v), /the turrets there hold it; nobody is called/);
  pass(OVER_MS);
  assert.deepEqual(await b.attackCalls('juno', juno(100)), []);
}));

test('a loaded turret within its range of everything hit is needed', async () => {
  await place(0, async ({ b, hit }) => { await b.turretLooks('kit', [{ x: TURRET_TILES, y: 0, ammo: 20, tick: 1 }]); assert.deepEqual(calls(await hit()), NO); });
  await place(0, async ({ b, hit }) => { await b.turretLooks('kit', [{ x: TURRET_TILES + 1, y: 0, ammo: 20, tick: 1 }]); assert.deepEqual(calls(await hit()), YES); });
});

test('a turret seen under half health or empty by one who stands there calls', () => place(8, async ({ b, hit, pass }) => {
  assert.deepEqual(calls(await hit()), NO);
  pass(1000);
  await b.standing('mira', { x: 300, y: 0, alive: true, armed: true, weak: [{ x: 300, y: 4 }] }); // one elsewhere says nothing of this place
  assert.deepEqual(calls(await hit()), NO);
  await b.standing('mira', { x: 25, y: 0, alive: true, armed: false, weak: [{ x: 2, y: 0 }] });
  assert.deepEqual(calls(await hit()), YES);
}));

test('the nearest is asked once for a look at a held place on the map; what it shows decides', async () => {
  const seen = { enemies: 3, worth: 3, loaded: [{ x: 0, y: 0 }], weak: [] };
  await place(FEW, async ({ b, hit }) => {
    assert.equal((await hit()).look, true);
    assert.deepEqual([await b.lookingAt('juno', { x: 0, y: 0 }), await b.lookingAt('kit', { x: 0, y: 0 })], [true, false]);
    assert.equal((await hit()).look, undefined);
    assert.equal(await b.placeSeen('juno', { x: 0, y: 0 }, seen), 'held');
    assert.deepEqual(calls(await hit()), NO);
  });
  for (const o of [{ weak: [{ x: 2, y: 0 }] }, { worth: FEW * TURRET_WORTH + 1 }]) await place(FEW, async ({ b, hit }) => {
    await hit();
    assert.equal(await b.placeSeen('juno', { x: 0, y: 0 }, { ...seen, ...o }), undefined);
    assert.deepEqual(calls(await hit()), YES);
  });
});

test('called for want of a known turret: loaded ones on the map let the agent go, not once something fell; no enemy there ends the call', async () => {
  const seen = { enemies: 3, worth: 3, loaded: [{ x: 0, y: 0 }, { x: 4, y: 0 }], weak: [] };
  await place(0, async ({ b, hit }) => {
    assert.deepEqual(calls(await hit()), YES);
    assert.equal(await b.placeSeen('juno', { x: 0, y: 0 }, seen), 'held');
    assert.deepEqual(calls(await hit()), NO);
  });
  await place(0, async ({ b, hit }) => {
    assert.deepEqual(calls(await hit(0, FALLEN)), YES);
    assert.equal(await b.placeSeen('juno', { x: 0, y: 0 }, seen), undefined);
    assert.deepEqual(calls(await hit(0, FALLEN)), YES);
  });
  await place(0, async ({ b, hit, pass }) => {
    assert.deepEqual(calls(await hit(0, FALLEN)), YES);
    const none = { enemies: 0, worth: 0, loaded: [], weak: [] };
    pass(STILL_HIT_MS - 1);
    assert.equal(await b.placeSeen('juno', { x: 0, y: 0 }, none), undefined, 'hit a moment ago');
    pass(1);
    assert.equal(await b.placeSeen('juno', { x: 0, y: 0 }, none), 'quiet');
    const after = (await b.attackCalls('juno', juno(100)))[0]!.verdict;
    assert.deepEqual([after.call, after.over], [false, true], 'its walk ends');
  });
});

for (const kind of ['turret', 'other building'] as const) test(`a fallen ${kind} calls at once`, () => place(FEW, async ({ b, clock, hit, pass }) => {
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

test('damage for HELD_ENDS_MS calls, not before; after a pause under HELD_PAUSE_MS it is the same attack and does not call again', () => place(FEW, async ({ hit, pass }) => {
  for (let t = 0; t < HELD_ENDS_MS; t += 5000) { assert.deepEqual(calls(await hit()), NO, `${t} ms`); pass(5000); }
  assert.deepEqual(calls(await hit()), YES);
  pass(HELD_PAUSE_MS - 1000);
  assert.deepEqual(calls(await hit()), NO);
  pass(HELD_PAUSE_MS);
  assert.deepEqual(calls(await hit()), NO);
}, 40));

test('turrets last seen (nearly) empty call: too few magazines, or attacks since the look that used them up', async () => {
  await place(8, async ({ hit }) => assert.equal((await hit()).by, 'juno'), ALONE_AMMO - 1);
  await place(8, async ({ hit }) => assert.equal((await hit()).by, ''), ALONE_AMMO);
  await place(8, async ({ hit, pass }) => { pass(10 * HELD_FRESH_MS); assert.equal((await hit()).by, '', 'however old the look'); });
  // the one hit is empty, those round it are not
  await place(8, async ({ b, hit, turret }) => { await b.turretLooks('kit', [{ ...turret(0), ammo: 0, tick: 2 }]); assert.equal((await hit()).by, 'juno'); });
  for (const [ammo, by] of [[2 * RAID_AMMO + ALONE_AMMO, ''], [2 * RAID_AMMO + ALONE_AMMO - 1, 'juno']] as const) await place(8, async ({ hit, pass }) => {
    pass(1000);
    for (let i = 0; i < 2; i++) { assert.equal((await hit()).by, ''); pass(HELD_PAUSE_MS + 1000); }
    assert.equal((await hit()).by, by, `${ammo} magazines, the third attack since the look`);
  }, ammo);
});

test('more than the turrets can beat calls: TURRET_WORTH small biters for each; so does a hit on more than ALONE_HIT turrets and than half of those that reach the place', async () => {
  for (const n of [1, 4]) for (const [foes, worth, by] of [[n * TURRET_WORTH, 0, ''], [n * TURRET_WORTH + 1, 0, 'juno'], [2, n * TURRET_WORTH, ''], [2, n * TURRET_WORTH + 1, 'juno']] as const) {
    await place(n, async ({ hit }) => assert.equal((await hit(0, HIT, juno(30, { foes: true, enemies: foes, worth }))).by, by, `${n} turrets, ${foes} enemies worth ${worth}`));
  }
  // live: 8 medium biters hit 2 to 4 of 6 turrets with piercing rounds, which kill them with no loss
  for (const n of [2, 3, 6, FEW]) await place(n, async ({ hit }) => {
    const most = Math.max(ALONE_HIT, Math.floor(n / 2));
    for (let i = 0; i < most; i++) { await hit(i); assert.equal((await hit(i)).by, '', `${i + 1} of ${n} hit`); }
    assert.equal((await hit(most)).by, 'juno', `${most + 1} of ${n} hit`);
  });
});

test('a wide block: hits alone call nobody, however many turrets are hit', async () => {
  for (const n of [9, 15, 33]) await place(n, async ({ hit }) => {
    for (let i = 0; i < 9; i++) { await hit(i); assert.equal((await hit(i)).by, '', `${i + 1} of ${n} hit`); }
  });
});

test('an agent there sees worms and nothing that moves: they shoot from out of reach, and somebody is called', () => place(FEW, async ({ b, hit, pass }) => {
  assert.deepEqual(calls(await hit()), NO);
  pass(1000);
  await b.standing('juno', juno(30, { foes: true, enemies: 0 }));
  assert.deepEqual(calls(await hit(0, HIT, juno(30, { foes: true, enemies: 0 }))), YES);
}));

test('a machine or a player hit there is no hit on a turret: the rules for those', () => place(FEW, async ({ b }) => {
  assert.equal((await b.answerAttack('juno', { x: 0, y: 0, name: 'character', tick: 60_000 }, HIT, juno(30))).by, 'juno');
}));

test('who was called for this wave stays called; the next wave is judged anew', () => place(8, async ({ hit, pass }) => {
  assert.deepEqual(calls(await hit(0, HIT, juno(30, { foes: true, enemies: 8 * TURRET_WORTH + 1 }))), YES);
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
  await hit(0, FALLEN);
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

test('a place is not seen quiet while damage arrives: the large attack stands through the next hit', () => place(3, async ({ b, clock, hit, pass, saved }) => {
  await b.standing('mira', { x: 160, y: 0, alive: true, armed: true, foes: false });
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
  assert.equal((await b.attackCalls('mira', { x: 160, y: 0, alive: true, armed: true })).some((c) => c.verdict.call), false, 'no new damage: quiet');
  assert.ok(clock.t);
}));

/** juno's watch, x tiles off, with a view of the map that answers seen. */
function watched(b: Board, clock: { t: number }, x: number, kind: AlertKind, seen: Awaited<ReturnType<NonNullable<Parameters<typeof attackWatch>[3]>['see'] & {}>>) {
  const looks: { x: number; y: number }[] = [];
  const screen = { tick: 1000, position: { x, y: 0 }, health: 250, maxHealth: 250, loadedSlot: 1, enemies: [], turrets: [], alerts: [{ type: kind, name: 'gun-turret', x: 0, y: 0, tick: 999 }] } as unknown as Combat;
  const w = attackWatch(async () => screen, new Memory(), () => (clock.t += 1), { board: b, agent: 'juno', see: async (p) => { looks.push(p); return seen; } });
  return { w, looks };
}
const EMPTY = { enemies: 0, worth: 0, loaded: [], weak: [] };

test('no look on the map before the walk while damage arrives: it could not spare it', async () => {
  const spare = (b: Board) => b.lookMaySpare('juno', { x: 0, y: 0 });
  await place(0, async ({ b, hit, pass }) => {
    await hit(0, FALLEN);
    assert.equal(await spare(b), false);
    pass(STILL_HIT_MS - 1);
    assert.equal(await spare(b), false);
    pass(1);
    assert.equal(await spare(b), true, 'it may be quiet by now');
  });
});

test('attacks in pulses, 8 s of hits every 40 s for 30 minutes, are one attack: one call, and another when something falls', async () => {
  const told: number[] = [];
  await place(4, async ({ b, clock }) => {
    const screen = { tick: 0, position: { x: 100, y: 0 }, health: 250, maxHealth: 250, magazines: 40, spare: 0, loadedSlot: 1, enemies: [], turrets: [], alerts: [] as object[] };
    const w = attackWatch(async () => structuredClone(screen) as unknown as Combat, new Memory(), () => clock.t, { board: b, agent: 'juno', see: async () => undefined });
    for (let s = 0; s < 1800; s++, clock.t += 1000) {
      screen.tick = Math.round(clock.t * 0.06);
      if (s === 1200) screen.alerts = [{ type: FALLEN, name: 'gun-turret', x: 0, y: 0, tick: screen.tick }];
      else if (s % 40 < 8 && Math.floor(s / 40) !== 30) screen.alerts = [{ type: HIT, name: 'gun-turret', x: 0, y: 0, tick: screen.tick }];
      else if (s % 40 > 12) screen.alerts = [];
      if (/go and fight/i.test((await w.line()) ?? '')) told.push(s);
    }
  }, 10);
  assert.equal(told.length, 2, String(told));
  assert.ok(told[0]! <= HELD_ENDS_MS / 1000 + 40 && told[0]! % 40 < 12 && told[1]! >= 1200 && told[1]! < 1206, String(told));
});

test('each attack takes RAID_AMMO off the noted magazines; waves with a pause under HELD_PAUSE_MS are one attack', async () => {
  for (const [ammo, pause, by] of [[2 * RAID_AMMO + ALONE_AMMO, HELD_PAUSE_MS, ''], [2 * RAID_AMMO + ALONE_AMMO - 1, HELD_PAUSE_MS, 'juno'], [ALONE_AMMO, OVER_MS, '']] as const) await place(8, async ({ hit, pass }) => {
    pass(1000);
    for (let i = 0; i < 2; i++) { assert.equal((await hit()).by, ''); pass(pause); }
    assert.equal((await hit()).by, by, `${ammo} magazines, the third wave after ${pause} ms`);
  }, ammo);
});

test('nobody unfit is sent: under half health, under 20 magazines, or back from death for under 60 s', async () => {
  const cases: [Partial<Standing>, boolean][] = [[{ health: FIT_HEALTH }, true], [{ health: FIT_HEALTH - 0.01 }, false], [{ magazines: FIT_MAGAZINES }, true], [{ magazines: FIT_MAGAZINES - 1 }, false]];
  for (const [o, call] of cases) await place(0, async ({ hit }) => {
    const v = await hit(0, FALLEN, juno(100, o));
    assert.deepEqual([v.call, v.nobody], call ? [true, undefined] : [false, 'far'], JSON.stringify(o));
  });
  for (const [ms, call] of [[FIT_BACK_MS - 1, false], [FIT_BACK_MS, true]] as const) await place(0, async ({ b, hit, pass }) => {
    await b.standing('juno', juno(100, { alive: false }));
    pass(3000);
    await b.standing('juno', juno(100));
    pass(ms);
    assert.equal((await hit(0, FALLEN)).call, call, `${ms} ms`);
  });
});

test('a pistol is not sent to a far attack, only to one near by; a submachine gun is sent far too', async () => {
  for (const [gun, x, call] of [['pistol', FAR_TILES, true], ['pistol', FAR_TILES + 1, false], ['submachine-gun', FAR_TILES + 1, true]] as const) await place(0, async ({ hit }) => {
    assert.equal((await hit(0, FALLEN, juno(x, { gun, magazines: 110 }))).call, call, `${gun} at ${x}`);
  });
});

test('a far way past enemies seen lately is not walked, unless loaded turrets cover it there', async () => {
  const cases: [string, number, { x: number; y: number; ago?: number; n?: number }, boolean, boolean][] = [
    ['on the way', FAR_TILES + 50, { x: 100, y: WAY_TILES - 1 }, false, false],
    ['off the way', FAR_TILES + 50, { x: 100, y: WAY_TILES + 1 }, false, true],
    ['turrets along it', FAR_TILES + 50, { x: 100, y: 30 }, true, true],
    ['a short way', FAR_TILES, { x: 100, y: 30 }, false, true],
    ['too few', FAR_TILES + 50, { x: 100, y: 30, n: GROUP_FOES - 1 }, false, true],
    ['long ago', FAR_TILES + 50, { x: 100, y: 30, ago: HELD_PAUSE_MS }, false, true],
  ];
  for (const [what, far, at, covered, call] of cases) await place(0, async ({ b, hit, pass }) => {
    if (covered) await b.turretLooks('kit', Array.from({ length: 20 }, (_, i) => ({ x: 10 * i, y: 0, ammo: 20, tick: 1 })));
    await b.standing('mira', { x: at.x, y: at.y, alive: true, armed: false, foes: true, enemies: at.n ?? GROUP_FOES });
    pass(at.ago ?? 1000);
    assert.equal((await hit(0, FALLEN, juno(far))).call, call, what);
  });
});

test('a lost belt, pole, wall or pipe calls only from within CALL_TILES; a turret or a machine from anywhere', async () => {
  for (const [name, far, call] of [['transport-belt', 0, true], ['transport-belt', 1, false], ['stone-wall', 1, false], ['pipe', 1, false], ['medium-electric-pole', 1, false], ['gun-turret', 1, true], ['assembling-machine-1', 1, true]] as const) await place(FEW, async ({ b, clock }) => {
    assert.equal((await b.answerAttack('juno', { x: 5, y: 5, name, tick: Math.round(clock.t * 0.06), stands: [{ name: 'electric-mining-drill', x: 10, y: 10 }] }, FALLEN, juno(5 + Math.sqrt(CALL_TILES ** 2 - 25) + far - 0.001))).call, call, `${name} ${far}`);
  });
});

test('turrets hold it: the nearest looks once between two steps, and is called when one of them is weak', async () => {
  for (const weak of [[], [{ x: 0, y: 0 }]]) await place(4, async ({ b, clock }) => {
    const { w, looks } = watched(b, clock, 100, HIT, { ...EMPTY, enemies: 3, worth: 3, loaded: [{ x: 2, y: 0 }], weak });
    await b.standing('kit', { x: 300, y: 0, alive: true, armed: true });
    assert.equal(await w.wake(), false);
    assert.match((await w.line())!, weak.length ? /go and fight/ : /the turrets there hold it/);
    await w.line();
    assert.equal(looks.length, 1);
  });
});
