// Unit: invariants of the charter driver over random charters on a simulated clock (sim.ts). No recording: whatever the order of things, these hold.
import test from 'node:test';
import assert from 'node:assert/strict';
import { leavesOf, rngOf, randomCharter, simulate, type SimAgent, type SimResult } from './sim.ts';

/** DRIVER_SIM_RUNS=50 for a longer search. A run with a board costs about a second, one without a hundredth. */
const RUNS = Number(process.env.DRIVER_SIM_RUNS ?? 4), MINUTES = 60;
const text = (o: unknown) => JSON.stringify(o).slice(0, 1200);

const everDone = (r: SimResult, id: string): boolean => r.agents.some((a) => a.spans.some((s) => String(s.attributes[`swarm.goal.${id}`] ?? '').startsWith('done')));
/** Holds for every run: no loop without time passing, a result, and complete only when every goal held (a condition may have drained since: it is left to upkeep). */
function sound(r: SimResult, seed: string): void {
  assert.equal(r.spin, undefined, `${seed}: spins, ${r.spin}: ${text(r.charter.goals)}`);
  for (const a of r.agents) {
    assert.ok(a.out, `${seed} ${a.name}: no result`);
    assert.ok(!a.spans.some((s) => /nothing to do$/.test(String(s.attributes['swarm.park_reason'] ?? ''))), `${seed} ${a.name}: a unit is blocked for having nothing to do`);
    if (a.out.outcome === 'complete') for (const g of leavesOf(r.charter.goals)) if (!g.later) assert.ok(everDone(r, g.id), `${seed} ${a.name}: complete, but ${g.id} never held`);
  }
}
/** The longest a chat line waits once the agent's hands are free: a poll, or two around a change of stage of the wait. */
const CHAT_S = 10;

for (const [mode, names, team] of [['solo', ['a1'], false], ['one agent on the board', ['a1'], true], ['two agents', ['a1', 'a2'], true]] as const) {
  test(`stay, ${mode}: no spin, every goal is tried, chat is answered in the next turn, nobody waits beside open work, only a next stage ends the run`, async (t) => {
    let lines = 0;
    const stops = new Map<string, number>();
    for (let i = 0; i < (team ? RUNS : 10 * RUNS); i++) {
      const seed = `${mode} ${i}`, r = await simulate(t, { seed, names: [...names], minutes: MINUTES, team, stay: true });
      sound(r, seed);
      const tried = new Set(r.agents.flatMap((a) => a.turns.map((x) => x.goal)));
      for (const g of leavesOf(r.charter.goals)) if (!g.later) {
        assert.ok(tried.has(g.id) || everDone(r, g.id), `${seed}: ${g.id} was neither tried nor done`);
      }
      for (const a of r.agents) {
        for (const x of a.turns) if (x.stop) stops.set(x.stop, (stops.get(x.stop) ?? 0) + 1);
        assert.deepEqual(a.idleWithWork.slice(0, 5), [], `${seed} ${a.name} waits beside open work`);
        const slow = a.chatS.filter((s) => s > CHAT_S);
        assert.deepEqual(slow, [], `${seed} ${a.name}: seconds a chat line waited`);
        lines += a.chatS.length;
        assert.ok(a.out!.advance ? r.charter.next : a.out!.stopReason === 'interrupted' && a.endS >= MINUTES * 60, `${seed} ${a.name} ended ${a.out!.outcome} at ${a.endS} s: ${a.out!.detail}`);
      }
    }
    t.diagnostic(`stopped turns: ${JSON.stringify([...stops])}`);
    if (!team && RUNS >= 4) for (const s of ['refusal', 'budget', 'model_down']) assert.ok(stops.has(s), `no turn was stopped by ${s}`);
    assert.ok(lines >= RUNS / 2, `too few chat lines to say anything: ${lines}`);
  });
}

for (const [mode, names, team] of [['solo', ['a1'], false], ['two agents', ['a1', 'a2'], true]] as const) {
  test(`without stay, ${mode}: the run ends by itself, with an outcome that fits`, async (t) => {
    for (let i = 0; i < 2 * RUNS; i++) {
      const seed = `plain ${mode} ${i}`, r = await simulate(t, { seed, names: [...names], minutes: 10 * 60, team, stay: false });
      sound(r, seed);
      for (const a of r.agents) {
        assert.ok(['complete', 'partial', 'stuck', 'blocked', 'stopped'].includes(a.out!.outcome));
        assert.notEqual(a.out!.stopReason, 'interrupted', `${seed} ${a.name} was still running after 10 hours`);
        assert.equal(a.out!.advance, undefined);
      }
    }
  });
}

/** Model calls in the busiest hour that begins after the first tries (minute 30 on). */
const busiest = (a: SimAgent): number => { const at = a.turns.map((x) => x.atS).filter((s) => s >= 1800); return Math.max(0, ...at.map((s) => at.filter((x) => x >= s && x < s + 3600).length)); };
test('nothing can be done: at most 20 model calls an hour with up to two open goals; every further one adds its try per 10 minutes', async (t) => {
  const seen: string[] = [];
  for (let i = 0; i < 3 * RUNS; i++) for (const names of i < RUNS / 4 ? [['a1'], ['a1', 'a2']] : [['a1']]) {
    const seed = `hopeless ${i}`, { next: _, ...charter } = randomCharter(rngOf(seed)), goals = leavesOf(charter.goals).filter((g) => !g.later).length;
    const r = await simulate(t, { seed, names, minutes: 95, team: names.length > 1, stay: true, hopeless: true, charter });
    sound(r, seed);
    for (const a of r.agents) {
      seen.push(`${names.length} agents, ${goals} goals: ${busiest(a)}`);
      assert.ok(busiest(a) <= Math.max(20, 6 * goals + 8), `${seed} ${seen.at(-1)}`);
    }
  }
  t.diagnostic(seen.join('; '));
});

test('a later goal beside others in a unit: two agents neither spin nor block the unit for having nothing to do', async (t) => {
  for (const i of [4, 6]) {
    const { next: _, ...charter } = randomCharter(rngOf(`later ${i}`)), units = charter.goals[0]!.id === 'root' ? charter.goals[0]!.children! : charter.goals;
    for (const u of units) u.children!.forEach((g, n) => { if (n === u.children!.length - 1 && n > 0) g.later = 'not yet'; else delete g.later; });
    assert.ok(units.some((u) => u.children!.length > 1));
    sound(await simulate(t, { seed: `later ${i}`, names: ['a1', 'a2'], minutes: 45, team: true, stay: true, charter }), `later ${i}`);
  }
});
