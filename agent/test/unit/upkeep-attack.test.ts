// Unit: boilers near an attack. While one still burns a walk to them waits a minute at most; when all power is out it waits for nothing: the
// boilers are filled as soon as without the rule of the coded trips, also from the seat of a car. The real upkeep, chain and trips; the body and the plant are a model.
import { memDir } from './mem-disk.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { Memory } from '../../../rig/src/memory.ts';
import type { Combat } from '../../../rig/src/combat.ts';
import type { Hovered, Pos } from '../../../rig/src/senses.ts';
import { burnOf, type RefuelResult } from '../../../rig/src/routines/refuel.ts';
import { loadGameData } from '../../../rig/src/gamedata.ts';
import { Board } from '../../src/board.ts';
import { DutyBook, dutyChain } from '../../src/duties.ts';
import { createTracer, type SpanRecord } from '../../src/trace.ts';
import { Trips } from '../../src/trips.ts';
import { boardBoilerTeam, HELD_MS, makeUpkeep, type UpkeepHands } from '../../src/upkeep.ts';

const burn = burnOf(loadGameData()), HOME = { x: 0, y: 120 }, BOILERS = [{ x: 0, y: 0 }, { x: 3, y: 0 }], ATTACK = { x: 20, y: -10 };
const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
type Case = { rule: boolean; /** the pole beside the agent shows this share of the demand; none: no pole near */ sat?: number; /** a lab without power is on the screen */ lab?: boolean; /** the boilers were seen empty: both, or one while the other burns */ seen?: 'both' | 'one'; /** turrets fire near the boilers for this long */ fires: number; /** the body sits in a car */ seated?: boolean };

/** Seconds until a boiler has coal again (they are dry from the start), the walks, and what the trips wrote. */
async function outage(c: Case): Promise<{ filled: number; walks: number; records: SpanRecord[] }> {
  const start = 1_800_000_000_000, st = { s: 0, pos: { ...HOME }, coal: [0, c.seen === 'one' ? 50 : 0], filled: Infinity, walks: 0 }, spans: SpanRecord[] = [], memory = new Memory();
  const now = () => start + st.s * 1000, tick = async () => 1_000_000 + st.s * 60;
  const see = async (h: Partial<Hovered>) => memory.remember('at', `${h.name}@${h.position!.x},${h.position!.y}`, h, { tick: await tick(), wall: 0 });
  const boiler = (i: number, coal: number) => see({ name: 'boiler', type: 'boiler', position: BOILERS[i]!, status: coal ? 'working' : 'no_fuel', ...(coal ? { fuel: [{ name: 'coal', count: coal }] } : {}) } as Hovered);
  for (const i of [0, 1]) await boiler(i, c.seen ? st.coal[i]! : 50);
  const board = new Board(memDir('attack-'), { now }), tracer = createTracer({ sink: (s) => spans.push(s) });
  const combat = async () => ({ tick: await tick(), position: st.pos, health: 250, maxHealth: 250, gun: 'submachine-gun', magazines: 10, spare: 200, enemies: [], turrets: [],
    alerts: st.s <= c.fires ? [{ type: 'turret_fire', name: 'gun-turret', ...ATTACK, tick: await tick() }] : [] }) as unknown as Combat;
  const trips = new Trips({ agent: 'a1', tracer, hands: {}, now, read: combat });
  const hands = {
    guiOpen: async () => false, cursor: async () => null, position: async () => st.pos, carried: async () => 200, takeFrom: async () => ({ ok: false, reason: 'no' }), changed: () => {}, calm: async () => true, beltCoal: async () => undefined,
    pole: async () => (c.sat !== undefined && dist(st.pos, HOME) < 12 ? { name: 'small-electric-pole', position: HOME, network: 1 } : undefined), powerIcon: async () => undefined,
    powerLook: async () => (st.filled < Infinity ? { satisfaction: 1, output: 1e6, max: 2e6, demand: 1e6 } : { satisfaction: c.sat!, output: c.sat! * 1e6, max: c.sat! * 1e6, demand: 1e6 }),
    walkTo: async (p: Pos) => { st.walks++; st.s += Math.round(dist(st.pos, p) / 9); st.pos = { ...p }; return { ok: true }; },
    round: async (r: { machines: { position: Pos }[]; lookOnly?: boolean; target: number }) => {
      const machines: object[] = [], unreachable: object[] = [];
      for (const m of r.machines) {
        const i = BOILERS.findIndex((b) => dist(b, m.position) < 0.5);
        if (dist(st.pos, m.position) > 6) { const w = await (hands.walkTo as (p: Pos) => Promise<{ ok: boolean; reason?: string }>)(m.position); if (!w.ok) { unreachable.push({ name: 'boiler', ...m.position, reason: `walk: ${w.reason}` }); continue; } }
        const had = st.coal[i]!;
        if (!r.lookOnly && !had) { st.coal[i] = r.target; st.filled = Math.min(st.filled, st.s); }
        await boiler(i, st.coal[i]!);
        machines.push({ name: 'boiler', ...m.position, had, added: st.coal[i]! - had, now: st.coal[i], status: 'working' });
      }
      return { ok: !unreachable.length, item: 'coal', target: r.target, reserve: 0, carried: 200, left: 150, machines, unreachable, seconds: 1, routine: 'refuel_round', version: 4 } as unknown as RefuelResult;
    },
  };
  trips.guard(hands);
  const fuel = makeUpkeep({ memory, tick, burn, now, hands: hands as unknown as UpkeepHands, boilerTeam: boardBoilerTeam(board, 'a1', tick), ...(c.rule ? { trips } : {}) });
  const chain = dutyChain({ book: new DutyBook({ agent: 'a1', tracer, now }), fuel, turns: [], ordered: async () => false, seated: async () => !!c.seated, ...(c.rule ? { trip: (k, w, s) => trips.run(k, w, s) } : {}) });
  for (let i = 0; i < 200 && st.s < 1500 && st.filled === Infinity; i++) {
    await board.standing('a1', { ...st.pos, alive: true });
    if (c.lab) await see({ name: 'lab', type: 'lab', position: { x: 0, y: 121 }, status: 'no_power' } as Hovered);
    await chain.step({ boundary: true });
    st.s += 10;
    st.pos = { ...HOME }; // back at its work
  }
  return { filled: st.filled, walks: st.walks, records: spans.filter((s) => s.name === 'coded_trip') };
}

const DARK: [string, Omit<Case, 'rule' | 'fires'>][] = [['a pole shows no power at all', { sat: 0 }], ['a machine without power, no pole near', { lab: true }], ['both boilers seen empty, nothing else known', { seen: 'both' }], ['seen empty and the pole shows it', { seen: 'both', sat: 0 }]];
for (const [name, how] of DARK) {
  test(`a total power outage while turrets fire beside the boilers, ${name}: filled as soon as without the rule`, async () => {
    const free = await outage({ ...how, rule: false, fires: 1500 }), now = await outage({ ...how, rule: true, fires: 1500 }), car = await outage({ ...how, rule: true, fires: 1500, seated: true });
    assert.equal(car.filled, now.filled, 'in a car at the base as on foot');
    assert.ok(Number.isFinite(free.filled), String(free.filled));
    assert.ok(now.filled <= free.filled, `${now.filled} s, without the rule ${free.filled} s`);
    assert.ok(now.records.length && now.records.every((r) => r.attributes['swarm.trip_reason'] === 'all power is out' && r.attributes['swarm.trip_ended'] === 'done'), JSON.stringify(now.records.map((r) => r.attributes)));
  });
}

test('with power left the walk to a dry boiler waits a minute for an attack of ten or fifteen, then goes', async () => {
  for (const how of [{ sat: 0.6 }, { sat: 0.6, seen: 'one' }, { seen: 'one' }] as const) {
    for (const fires of [600, 900]) {
      const r = await outage({ ...how, rule: true, fires });
      // two walks where the look at the boilers comes first, and steps are 10 s apart
      assert.ok(r.filled >= HELD_MS / 1000 && r.filled <= HELD_MS / 1000 + 40, `${JSON.stringify(how)}: filled at ${r.filled} s`);
      assert.match(String(r.records[0]!.attributes['swarm.trip_ended']), /^not walked to 0, 0: an attack 22 tiles from it/);
      assert.ok(r.records.some((x) => x.attributes['swarm.trip_reason'] === 'a boiler has waited a minute for an attack' && x.attributes['swarm.trip_ended'] === 'done'), JSON.stringify(how));
    }
  }
});
