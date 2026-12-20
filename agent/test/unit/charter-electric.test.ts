// Unit tests: the charters burner-city-3 and electric-start-1 load, and their power goal stays done after the lab goes idle and the research ends.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Memory } from '../../../rig/src/memory.ts';
import type { Hovered } from '../../../rig/src/senses.ts';
import { runCharter, type TaskHooks } from '../../src/driver.ts';
import { goalLatch, loadCharter, type Charter, type Goal } from '../../src/goals.ts';
import type { Outcome } from '../../src/loop.ts';
import { createTracer } from '../../src/trace.ts';

const done = (): Outcome => ({ kind: 'done', text: 'ok', problem: false, steps: 1, costUsd: 0, messages: [] });
const find = (gs: Goal[], id: string): Goal | undefined => { for (const g of gs) { const f = g.id === id ? g : find(g.children ?? [], id); if (f) return f; } return undefined; };
const part = (name: string, x: number, over: Partial<Hovered> = {}): Hovered => ({ name, type: 'x', position: { x, y: 0 }, status: 'working', ...over } as Hovered);

for (const name of ['burner-city-3', 'electric-start-1']) {
  test(`${name}: lab-working is sustained for 12 s and the power goal stays done when the lab idles and the research ends`, async () => {
    const charter = loadCharter(name);
    const lab = find(charter.goals, 'lab-working')!;
    assert.equal(lab.sustainMinutes, 0.2);
    assert.equal(goalLatch(lab), 'latched');
    const power = find(charter.goals, 'power')!;
    const mini: Charter = { ...charter, goals: [power] };
    const memory = new Memory();
    const st = { tick: 100 };
    const see = (h: Hovered) => memory.remember('at', `${h.name}@${h.position.x},${h.position.y}`, h, { tick: st.tick, wall: 0 });
    const still = () => { for (const [i, n] of ['offshore-pump', 'steam-engine', 'small-electric-pole'].entries()) see(part(n, i + 1)); see(part('boiler', 0, { fuel: [{ name: 'coal', count: 5 }] })); };
    const out = await runCharter({ agent: 'a1', charter: mini, memory, events: [], tracer: createTracer({ sink: () => {} }), clock: { tick: async () => st.tick }, limits: { maxAttempts: 1, maxFinalAttempts: 1 },
      runOne: async (_g: string, _t: unknown, hooks: TaskHooks) => {
        for (const t of [100, 900]) { st.tick = t; still(); see(part('lab', 9, { status: 'working' })); await hooks.afterTool('look_at'); } // 800 ticks: over 12 s
        st.tick = 1000; still(); see(part('lab', 9, { status: 'no_research_in_progress' })); // research ended: the lab idles
        memory.remember('technologies', 'me', { current: null, queue: [], researched: ['automation'] }, { tick: st.tick, wall: 0 });
        await hooks.afterTool('look_at');
        return done();
      } });
    const g = (id: string) => out.goals.find((x) => x.id === id)!;
    assert.equal(g('lab-working').status, 'done', JSON.stringify(out.goals));
    assert.equal(g('power').status, 'done', JSON.stringify(out.goals));
    assert.equal(out.outcome, 'complete');
  });
}

test('electric-start-1: no goal asks for a production rate (hand-crafting counts in the window)', () => {
  const check = (gs: Goal[]): string[] => gs.flatMap((g) => [...(g.check?.kind === 'rate' ? [g.id] : []), ...check(g.children ?? [])]);
  assert.deepEqual(check(loadCharter('electric-start-1').goals), []);
});
