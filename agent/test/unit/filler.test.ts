// Unit: wait_until and its filler (condition looks, filler order, caps, hands-busy rule, team ownership, result text, flow accounting), with a fake clock and body.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Memory } from '../../../rig/src/memory.ts';
import type { Hovered, Item, Pos } from '../../../rig/src/senses.ts';
import type { RefuelResult } from '../../../rig/src/routines/refuel.ts';
import { makeWaiter, parseCondition, MAX_WAIT_SECONDS, PLATFORM_WAIT_SECONDS, STOPPED_AGAIN_MS, type Condition, type Focus, type FillerHands, type WaiterOptions } from '../../src/filler.ts';
import type { PlatformSight } from '../../../rig/src/routines/passenger.ts';
import type { Check } from '../../src/goals.ts';
import { Cancelled } from '../../../rig/src/cancel.ts';
import { createTracer, type SpanRecord } from '../../src/trace.ts';
import { analyse, emitFlow, loadSpans } from '../../src/flow.ts';
import { defaultTools, validateInput, waitUntilTool } from '../../src/tools.ts';
import { fakeHands } from './helpers.ts';
import { placedByMe } from '../../src/team.ts';

/** What run.ts passes in a team game: only machines this agent placed. */
const placedBy = (m: Memory) => (x: { name: string; position: Pos }) => placedByMe(m)(x.name, x.position);

const FURNACE: Pos = { x: 40, y: 0 };
const furnace = (over: Partial<Hovered> = {}): Hovered => ({ name: 'stone-furnace', type: 'furnace', position: FURNACE, status: 'working', contents: [{ name: 'iron-plate', count: 3 }], ...over });

/** A body on a fake clock: every call costs the time its test says, sleeping moves the clock, and every call is written down. */
function rig(o: { gui?: boolean; cursor?: string; focus?: Partial<Focus> | null; hovered?: (t: number) => Hovered | { fail: string }; sight?: (t: number) => PlatformSight; inv?: Item[]; craftResult?: any; gatherGot?: number; roundThrows?: boolean; walkOk?: boolean; realChanged?: boolean } & Omit<Partial<WaiterOptions>, 'focus'> = {}) {
  const st = { t: 0, calls: [] as string[], pos: { x: 0, y: 0 } as Pos, inv: o.inv ?? [], upkeepLeft: 1, spans: [] as SpanRecord[] };
  const cost = (ms: number) => { st.t += ms; };
  const memory = o.memory ?? new Memory();
  const hands: FillerHands = {
    guiOpen: async () => o.gui ?? false,
    cursor: async () => o.cursor ?? null,
    position: async () => st.pos,
    carried: async () => 0,
    walkTo: async (p) => { st.calls.push('walk'); cost(4000); if (o.walkOk === false) return { ok: false, reason: 'no path' }; st.pos = p; return { ok: true }; },
    takeFrom: async () => ({ ok: true, taken: {} }),
    round: async (r) => {
      st.calls.push(`round ${r.lookOnly ? 'look' : 'fuel'} ${r.machines.map((m) => m.name).join(',')}`);
      cost(3000);
      if (o.roundThrows) throw new Error('boom');
      return { ok: true, item: 'coal', target: r.target, reserve: 0, carried: 0, left: 0, machines: r.machines.map((m) => ({ name: m.name, x: m.position.x, y: m.position.y, added: 0, took: { 'iron-plate': 60 } })), unreachable: [], seconds: 3, routine: 'refuel_round', version: 2 } as RefuelResult;
    },
    changed: (k) => { st.calls.push(`changed ${k}`); if (o.realChanged) memory.invalidate(k); },
    hover: async () => { st.calls.push('hover'); cost(500); const h = o.hovered?.(st.t) ?? furnace(); return 'fail' in h ? { ok: false, reason: h.fail } : { ok: true, hovered: h }; },
    inventory: async (fresh) => { st.calls.push(fresh ? 'inventory fresh' : 'inventory'); cost(300); return st.inv; },
    tech: async () => 'other',
    platform: async () => { st.calls.push('platform'); return o.sight!(st.t); },
    gather: async (resource, n) => { st.calls.push(`gather ${resource} ${n}`); cost(8000); const got = o.gatherGot ?? n; if (got) st.inv = [...st.inv, { name: resource, count: got }]; return { gathered: got, ...(got ? {} : { reason: 'nothing mined' }) }; },
    craft: async (recipe, n) => { st.calls.push(`craft ${recipe} ${n}`); cost(400); return o.craftResult ?? { ok: true, queued: n }; },
    crafting: async () => false,
  };
  const tracer = createTracer({ sink: (r) => st.spans.push(r) });
  const focus: Focus = { checks: [], upkeep: async () => { if (st.upkeepLeft-- > 0) { st.calls.push('upkeep'); cost(3000); return { line: 'Fuel upkeep (done for you, it walked): added 20 coal to 2 machines.', ran: true, ok: true }; } return undefined; }, ...o.focus };
  const waiter = makeWaiter({ memory, hands, ...(o.jobs ? { jobs: o.jobs } : {}), tick: async () => Math.round(st.t * 0.06), now: () => st.t, sleep: async (ms) => { st.t += ms; }, tracer,
    ...(o.focus === null ? {} : { focus: () => focus }), ...(o.owned ? { owned: o.owned } : {}), ...(o.caps ? { caps: o.caps } : {}), canCraft: (i) => i === 'stone-furnace' || i === 'iron-gear-wheel', ...(o.canCraft ? { canCraft: o.canCraft } : {}) });
  return { st, memory, waiter, focus };
}
const quiet = async () => undefined;
const items = (count: number, item = 'iron-plate'): Condition => ({ kind: 'items', item, count, at: { name: 'stone-furnace', position: FURNACE } });
const need = (item: string, count: number): Check => ({ kind: 'state', is: 'inventory_at_least', item, count });
const patch = (m: Memory, resource: string, at: Pos) => m.remember('map', 'a', { patches: [{ resource, centroid: at }] }, { tick: 0, wall: 0 });
const seeFurnace = (m: Memory, h: Hovered) => m.remember('at', `${h.name}@${h.position.x},${h.position.y}`, h, { tick: 0, wall: 0 });

test('a condition that holds ends the wait at once, with no filler work after it', async () => {
  const r = rig({ hovered: (t) => furnace({ contents: [{ name: 'iron-plate', count: t >= 6000 ? 10 : 3 }] }), focus: null });
  const out = await r.waiter.wait(items(10), 60);
  assert.equal(out.ended, 'held');
  assert.equal(out.held, true);
  assert.ok(out.waited >= 6 && out.waited < 12, String(out.waited));
  assert.match(out.lines[0], /^Waited [\d.]+ s for 10 iron-plate in the stone-furnace at 40, 0: it holds now \(10 iron-plate in the stone-furnace at 40, 0\)\.$/);
});

test('boundary: exactly the count holds, one under does not', async () => {
  for (const [n, held] of [[10, true], [9, false]] as const) {
    const r = rig({ hovered: () => furnace({ contents: [{ name: 'iron-plate', count: n }] }), focus: null });
    const out = await r.waiter.wait(items(10), 3);
    assert.equal(out.held, held, `${n} of 10`);
  }
});

test('the looks that fit: inventory for the bag, hover for a machine, status of a machine, research screen', async () => {
  const a = rig({ inv: [{ name: 'coal', count: 30 }], focus: null });
  assert.equal((await a.waiter.wait({ kind: 'items', item: 'coal', count: 30, at: 'inventory' }, 5)).held, true);
  assert.ok(a.st.calls.includes('inventory fresh') && !a.st.calls.includes('hover'));
  const b = rig({ hovered: () => furnace({ status: 'full_output' }), focus: null });
  assert.equal((await b.waiter.wait({ kind: 'status', status: 'full_output', at: { name: 'stone-furnace', position: FURNACE } }, 5)).held, true);
  const c = rig({ hovered: () => ({ fail: 'off screen' }), focus: null });
  const out = await c.waiter.wait(items(1), 3);
  assert.equal(out.held, false);
  assert.match(out.lines[0], /could not look at the stone-furnace at 40, 0 \(off screen\)/);
  const d = rig({ focus: null });
  assert.equal((await d.waiter.wait({ kind: 'research', tech: 'automation' }, 2)).held, false);
});

test('plain seconds: no look at all, the full time, idle said so', async () => {
  const r = rig({ focus: null });
  const out = await r.waiter.wait({ kind: 'seconds' }, 12);
  assert.equal(out.held, null);
  assert.equal(out.waited, 12);
  assert.ok(!r.st.calls.includes('hover') && !r.st.calls.some((c) => c.startsWith('inventory fresh')));
  assert.match(out.lines[1], /idle 12 s \(nothing useful left to do/);
});

test('filler order: fuel, watch, collect, gather, craft, walk, then idle; each step is short', async () => {
  const m = new Memory();
  patch(m, 'coal', { x: 10, y: 0 });
  seeFurnace(m, furnace({ contents: [{ name: 'iron-plate', count: 80 }], position: { x: 5, y: 5 } }));
  const far = { name: 'burner-mining-drill', position: { x: 100, y: 100 } };
  const r = rig({ memory: m, focus: { checks: [need('coal', 10), need('stone-furnace', 2), { kind: 'state', is: 'working_count', entity: 'burner-mining-drill', count: 1 }], watch: { machines: [far] },
    upkeep: (() => { const done = new Set<string>(); return async (s: { watch: boolean }) => { const k = s.watch ? 'watch' : 'fuel'; r.st.calls.push(`upkeep ${k}`); if (done.has(k)) return undefined; done.add(k); r.st.t += 3000; return { line: s.watch ? 'Watch round: looked at 1 burner-mining-drill: 1 working.' : 'Fuel upkeep: added 20 coal.', ran: true, ok: true }; }; })() } });
  const out = await r.waiter.wait({ kind: 'seconds' }, 60);
  const kinds = out.steps.map((s) => s.kind);
  assert.deepEqual(kinds.slice(0, 3), ['fuel', 'watch', 'collect']);
  assert.deepEqual([...new Set(kinds)], ['fuel', 'watch', 'collect', 'gather', 'craft', 'walk'], kinds.join()); // each kind in its place, none out of order
  assert.ok(kinds.indexOf('gather') > kinds.indexOf('collect'));
  assert.ok(kinds.indexOf('craft') > kinds.lastIndexOf('gather'), kinds.join());
  assert.ok(kinds.indexOf('walk') > kinds.indexOf('craft'), kinds.join());
  assert.ok(out.steps.every((s) => s.seconds <= 10.5), JSON.stringify(out.steps));
  assert.ok(r.st.calls.includes('round look stone-furnace'));
  assert.ok(r.st.calls.includes('craft stone-furnace 2'));
});

test('walking goes only toward known work that is far from where the body stands, never from machine to machine', async () => {
  const m = new Memory();
  seeFurnace(m, furnace({ name: 'burner-mining-drill', type: 'mining-drill', contents: undefined, position: { x: 5, y: 0 } }));
  seeFurnace(m, furnace({ name: 'burner-mining-drill', type: 'mining-drill', contents: undefined, position: { x: 200, y: 0 } }));
  const r = rig({ memory: m, focus: { checks: [{ kind: 'state', is: 'working_count', entity: 'burner-mining-drill', count: 2 }], upkeep: quiet } });
  const out = await r.waiter.wait({ kind: 'seconds' }, 30);
  assert.equal(out.steps.length, 0, 'one machine is within 15 tiles: no walk');
  const far = new Memory();
  seeFurnace(far, furnace({ name: 'burner-mining-drill', type: 'mining-drill', contents: undefined, position: { x: 200, y: 0 } }));
  const r2 = rig({ memory: far, focus: { checks: [{ kind: 'state', is: 'working_count', entity: 'burner-mining-drill', count: 2 }], upkeep: quiet } });
  const o2 = await r2.waiter.wait({ kind: 'seconds' }, 30);
  assert.deepEqual([...new Set(o2.steps.map((s) => s.kind))], ['walk']);
  const r3 = rig({ memory: far, focus: { checks: [{ kind: 'state', is: 'working_count', entity: 'burner-mining-drill', count: 2 }], upkeep: quiet } });
  assert.equal((await r3.waiter.wait({ kind: 'seconds' }, 6)).steps.length, 0, 'a short wait is spent where the body stands');
});

test('a filler that had nothing to do is a probe: its time is not visible work', async () => {
  const r = rig({ focus: { checks: [], upkeep: quiet } });
  await r.waiter.wait({ kind: 'seconds' }, 8);
  const probes = r.st.spans.filter((s) => s.name === 'filler');
  assert.ok(probes.length > 0 && probes.every((s) => s.attributes['swarm.visible'] === false), JSON.stringify(probes.map((s) => s.attributes)));
});

test('the wait ends the moment the condition holds, even in the middle of filler work', async () => {
  const m = new Memory();
  patch(m, 'coal', { x: 10, y: 0 });
  const r = rig({ memory: m, hovered: (t) => furnace({ contents: [{ name: 'iron-plate', count: t > 9000 ? 20 : 1 }] }), focus: { checks: [need('coal', 30)] } });
  const out = await r.waiter.wait(items(20), 60);
  assert.equal(out.ended, 'held');
  assert.ok(out.waited < 20, String(out.waited));
  assert.ok(out.steps.length >= 1 && out.steps[0].kind === 'fuel');
});

test('stopped for a chat line: the wait ends at once, also plain seconds, after the step in progress', async () => {
  const m = new Memory();
  patch(m, 'coal', { x: 10, y: 0 });
  const ctl = new AbortController();
  const r = rig({ memory: m, focus: { checks: [need('coal', 30)] } });
  const step = r.focus.upkeep;
  r.focus.upkeep = async (s) => { const u = await step(s); ctl.abort(new Cancelled('chat')); return u; };
  const out = await r.waiter.wait({ kind: 'seconds' } as Condition, 60, ctl.signal);
  assert.equal(out.interrupted, 'chat');
  assert.ok(out.waited < 30, String(out.waited));
  assert.match(out.lines[0], /stopped because a chat line is waiting/);
  const q = rig({ focus: null });
  const o2 = await q.waiter.wait({ kind: 'seconds' } as Condition, 6, new AbortController().signal);
  assert.equal(o2.interrupted, undefined);
  assert.ok(o2.waited >= 6);
  const first = rig({ focus: null });
  const o3 = await first.waiter.wait({ kind: 'seconds' } as Condition, 60, AbortSignal.abort(new Cancelled('chat')));
  assert.equal(o3.interrupted, 'chat');
  assert.equal(o3.waited, 0);
});

test('caps: steps, gathered items and crafts for the whole run, and the wait maximum', async () => {
  const m = new Memory();
  patch(m, 'coal', { x: 10, y: 0 });
  const a = rig({ memory: m, focus: { checks: [need('coal', 500)] }, caps: { steps: 2 } });
  const o1 = await a.waiter.wait({ kind: 'seconds' }, 40);
  assert.equal(o1.steps.length, 2);
  assert.match(o1.lines[1], /the filler budget for this run is used up/);
  const o2 = await a.waiter.wait({ kind: 'seconds' }, 10);
  assert.equal(o2.steps.length, 0, 'the run-wide cap holds across waits');
  const b = rig({ memory: m, focus: { checks: [need('coal', 500)] }, caps: { gathered: 7 } });
  const o3 = await b.waiter.wait({ kind: 'seconds' }, 60);
  assert.equal(b.waiter.stats().gathered, 7);
  assert.equal(o3.steps.filter((s) => s.kind === 'gather').length, 2); // 5, then the 2 that were left
  const c = rig({ focus: { checks: [need('stone-furnace', 3)] }, caps: { crafts: 1 } });
  await c.waiter.wait({ kind: 'seconds' }, 20);
  assert.equal(c.waiter.stats().crafts, 1);
  const d = rig({ focus: null });
  assert.equal((await d.waiter.wait({ kind: 'seconds' }, 7)).waited, 7);
  assert.equal(parseCondition({ until: 'seconds', what: '', where: '', count: 0 }).ok, true);
  assert.equal(MAX_WAIT_SECONDS, 150);
});

test('a window open or an item in the hand: no look, no step, idle said so', async () => {
  for (const [o, why] of [[{ gui: true }, 'a window is open'], [{ cursor: 'iron-plate' }, 'the hand holds an item']] as const) {
    const m = new Memory();
    patch(m, 'coal', { x: 10, y: 0 });
    const r = rig({ memory: m, focus: { checks: [need('coal', 30)] }, ...o });
    const out = await r.waiter.wait(items(10), 10);
    assert.equal(out.steps.length, 0);
    assert.equal(out.waited, 10);
    assert.deepEqual(r.st.calls, []);
    assert.match(out.lines[1], new RegExp(`the hands stayed still: ${why}`));
  }
});

test('team ownership: a furnace this agent did not place is not emptied and not walked to', async () => {
  const m = new Memory();
  seeFurnace(m, furnace({ contents: [{ name: 'iron-plate', count: 80 }], position: { x: 5, y: 5 } }));
  seeFurnace(m, furnace({ name: 'burner-mining-drill', type: 'mining-drill', contents: undefined, position: { x: 90, y: 90 } }));
  const checks: Check[] = [{ kind: 'state', is: 'working_count', entity: 'burner-mining-drill', count: 1 }];
  const all = rig({ memory: m, focus: { checks } });
  await all.waiter.wait({ kind: 'seconds' }, 30);
  assert.ok(all.st.calls.some((c) => c.startsWith('round look')) && all.st.calls.includes('walk'));
  m.remember('placed', 'stone-furnace@5,5', { name: 'stone-furnace', position: { x: 5, y: 5 } }, { tick: 0, wall: 0 });
  const mine = rig({ memory: m, owned: placedBy(m), focus: { checks, upkeep: quiet } });
  const out = await mine.waiter.wait({ kind: 'seconds' }, 30);
  assert.ok(mine.st.calls.some((c) => c.startsWith('round look')), 'its own furnace is emptied');
  assert.ok(!mine.st.calls.includes('walk'), 'the foreign drill is not walked to');
  assert.equal(out.steps.filter((s) => s.kind === 'collect').length, 1);
  const none = rig({ memory: new Memory(), owned: placedBy(new Memory()), focus: { checks, upkeep: quiet } });
  seeFurnace(none.memory, furnace({ contents: [{ name: 'iron-plate', count: 80 }], position: { x: 5, y: 5 } }));
  assert.equal((await none.waiter.wait({ kind: 'seconds' }, 10)).steps.length, 0);
});

test('a collect round voids no machine look: a far machine and the one it re-read stay fresh', async () => {
  const m = new Memory();
  seeFurnace(m, furnace({ contents: [{ name: 'iron-plate', count: 80 }], position: { x: 5, y: 5 } }));
  seeFurnace(m, furnace({ position: { x: 300, y: 300 } }));
  const r = rig({ memory: m, realChanged: true, focus: { checks: [], upkeep: quiet } });
  const out = await r.waiter.wait({ kind: 'seconds' }, 20);
  assert.equal(out.steps.filter((s) => s.kind === 'collect').length, 1);
  assert.ok(r.st.calls.includes('changed inventory'));
  assert.ok(!r.st.calls.includes('changed at'));
  const now = { tick: 1, wall: 0 };
  assert.equal(m.recall('at', 'stone-furnace@300,300', now)!.stale, false);
  assert.equal(m.recall('at', 'stone-furnace@5,5', now)!.stale, false);
});

test('no error escapes: a round that throws is a failed step, the kind pauses, the wait still ends', async () => {
  const m = new Memory();
  seeFurnace(m, furnace({ contents: [{ name: 'iron-plate', count: 80 }], position: { x: 5, y: 5 } }));
  const r = rig({ memory: m, roundThrows: true, focus: { checks: [], upkeep: quiet } });
  const out = await r.waiter.wait({ kind: 'seconds' }, 20);
  assert.equal(out.steps[0].ok, false);
  assert.match(out.steps[0].line, /collect failed: boom/);
  assert.equal(out.steps.length, 1, 'a failed kind pauses');
  assert.equal(out.waited, 20);
  assert.ok(r.st.calls.includes('changed inventory'));
  const g = rig({ focus: { checks: [], upkeep: async () => { throw new Error('upkeep exploded'); } } });
  const o2 = await g.waiter.wait({ kind: 'seconds' }, 6);
  assert.equal(o2.steps[0].ok, false);
});

test('a note from upkeep (no coal anywhere) reaches the model without counting as a step', async () => {
  const r = rig({ focus: { checks: [], upkeep: async () => ({ line: 'Fuel upkeep: stone-furnace at 1, 1 runs low, but you carry no coal.', ran: false, ok: false }) } });
  const out = await r.waiter.wait({ kind: 'seconds' }, 5);
  assert.equal(out.steps.length, 0);
  assert.match(out.lines[1], /Note: Fuel upkeep: stone-furnace at 1, 1 runs low, but you carry no coal\./);
});

test('the tool result: two lines, and bad arguments say what to write', async () => {
  const hands = fakeHands().hands;
  const run = (i: Record<string, unknown>) => defaultTools().get('wait_until')!.run(hands, i);
  const ok = await run({ until: 'seconds', what: '', where: '', count: 0, max_seconds: 1 });
  assert.equal(ok.ok, true);
  assert.deepEqual(Object.keys(ok).sort(), ['held', 'idle_seconds', 'meanwhile', 'ok', 'result', 'waited_seconds']);
  const bad = await run({ until: 'items', what: 'iron-plate', where: 'the chest', count: 5, max_seconds: 5 });
  assert.equal(bad.ok, false);
  assert.match(String((bad as { reason: string }).reason), /name@x,y/);
  assert.equal((await run({ until: 'items', what: 'iron-plate', where: 'inventory', count: 0, max_seconds: 5 })).ok, false);
  assert.equal((await run({ until: 'status', what: 'working', where: 'inventory', count: 0, max_seconds: 5 })).ok, false);
});

test('flow: filler steps and looks inside wait_until are active time, the idle rest is a wait, and emitFlow writes the numbers', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'filler-flow-'));
  try {
    const file = path.join(dir, 'a1.jsonl');
    const spans: SpanRecord[] = [];
    const tracer = createTracer({ sink: (r) => { spans.push(r); }, now: (() => { let t = 0; return () => t; })() });
    const T0 = 1_700_000_000_000;
    const at = (name: string, parent: string | null, s: number, e: number, attributes: Record<string, any> = {}): SpanRecord => ({ traceId: 't', spanId: name + s, parentSpanId: parent, name, kind: 'INTERNAL', startTimeUnixNano: String(BigInt(T0 + s * 1000) * 1_000_000n), endTimeUnixNano: String(BigInt(T0 + e * 1000) * 1_000_000n), status: { code: 'OK' }, attributes, resource: {} });
    const all = [
      at('step 1', 'task', 0, 41, { 'swarm.step': 1 }),
      at('tool wait_until', 'step 10', 1, 41, { 'gen_ai.tool.name': 'wait_until', 'swarm.tool.ok': true }),
      at('filler', null, 1, 11, { 'swarm.filler': 'gather', 'swarm.visible': true }),   // 10 s of mining
      at('filler', null, 11, 12, { 'swarm.filler': 'check', 'swarm.visible': true }),   // a hover
      at('filler', null, 12, 17, { 'swarm.filler': 'idle', 'swarm.visible': false }),   // 5 s idle chunk
      at('filler', null, 17, 41, { 'swarm.filler': 'walk', 'swarm.visible': true }),
    ];
    for (const s of all) if (s.name === 'tool wait_until') s.parentSpanId = 'step 0';
    all[0].spanId = 'step 0'; all[0].parentSpanId = 'task 0';
    fs.writeFileSync(file, all.map((s) => JSON.stringify(s)).join('\n') + '\n');
    const r = analyse(file, loadSpans(file), new Map());
    assert.equal(Math.round(r.by.filler ?? 0), 35);
    assert.equal(Math.round(r.by.wait ?? 0), 5);
    assert.equal(Math.round(r.longestStall), 5);
    assert.equal(r.waits.n, 1);
    const out: SpanRecord[] = [];
    emitFlow(createTracer({ sink: (x) => out.push(x) }), file);
    assert.equal(out.length, 1);
    assert.equal(out[0].name, 'flow');
    assert.equal(out[0].attributes['swarm.longest_stall_seconds'], 5);
    assert.ok(Number(out[0].attributes['swarm.idle_share']) > 0.1 && Number(out[0].attributes['swarm.idle_share']) < 0.2, String(out[0].attributes['swarm.idle_share']));
    void tracer;
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a death during the wait ends it with the step in progress; the result says so', async () => {
  const m = new Memory();
  patch(m, 'coal', { x: 10, y: 0 });
  const r = rig({ memory: m, focus: { checks: [need('coal', 30)] } });
  const ctl = new AbortController();
  const step = r.focus.upkeep;
  r.focus.upkeep = async (s) => { const u = await step(s); ctl.abort(new Cancelled('died')); return u; };
  const out = await r.waiter.wait({ kind: 'seconds' } as Condition, 150, ctl.signal);
  assert.equal(out.interrupted, 'died');
  assert.ok(out.waited < 20, String(out.waited));
  assert.match(out.lines[0], /you died or your body was replaced/);
});

test('a wait on a machine that has no power ends at once with the reason (not after the full wait)', async () => {
  const r = rig({ hovered: () => furnace({ name: 'inserter', type: 'inserter', status: 'no_power', electric: { connected: false } }), focus: null });
  const out = await r.waiter.wait({ kind: 'status', status: 'working', at: { name: 'inserter', position: FURNACE } }, 150);
  assert.equal(out.ended, 'blocked');
  assert.equal(out.held, false);
  assert.ok(out.waited < 2, String(out.waited));
  assert.equal(out.blocked?.electric, 'unconnected');
  assert.match(out.lines[0], /ended early because it cannot happen now: the inserter at 40, 0 has no power: it is not connected to an electric network/);
});

test('a wait on a machine with no fuel ends at once; an item wait on it too', async () => {
  const r = rig({ hovered: () => furnace({ status: 'no_fuel' }), focus: null });
  const a = await r.waiter.wait({ kind: 'status', status: 'working', at: { name: 'stone-furnace', position: FURNACE } }, 150);
  assert.deepEqual([a.ended, a.waited < 2], ['blocked', true]);
  assert.match(a.lines[0], /has no fuel: put coal in it/);
  const b = await rig({ hovered: () => furnace({ status: 'no_fuel' }), focus: null }).waiter.wait(items(10), 150);
  assert.equal(b.ended, 'blocked');
});

test('no_fuel: the wait refuels with its own fuel step and goes on; with no coal anywhere it ends blocked after one round', async () => {
  const r: ReturnType<typeof rig> = rig({ hovered: () => furnace(r.st.calls.includes('upkeep') ? { status: 'working', contents: [{ name: 'iron-plate', count: 60 }] } : { status: 'no_fuel' }) });
  const ok = await r.waiter.wait(items(50), 150);
  assert.equal(ok.ended, 'held', ok.lines[0]);
  assert.equal(ok.steps[0].kind, 'fuel');
  const none = rig({ hovered: () => furnace({ status: 'no_fuel' }), focus: { upkeep: async () => undefined } });
  const out = await none.waiter.wait(items(50), 150);
  assert.equal(out.ended, 'blocked');
  assert.ok(out.waited < 10, String(out.waited)); // far from the 150 s maximum
  assert.ok(out.steps.length <= 1 && out.steps.every((s) => s.kind !== 'fuel'), JSON.stringify(out.steps)); // at most one unrelated step (a walk) ran
  assert.match(out.lines[0], /has no fuel: put coal in it/);
  // a step ran (it failed, so nothing changed): the next look ends the wait
  const failed = rig({ hovered: () => furnace({ status: 'no_fuel' }), focus: { upkeep: async () => ({ line: 'Fuel upkeep: no coal anywhere.', ran: true, ok: false }) } });
  const f = await failed.waiter.wait(items(50), 150);
  assert.equal(f.ended, 'blocked');
  assert.ok(f.steps.length >= 1 && f.steps.length <= 2, String(f.steps.length));
});

test('no_power and no_recipe still end at once, before any filler step', async () => {
  const r = rig({ hovered: () => furnace({ name: 'assembling-machine-1', type: 'assembling-machine', status: 'no_recipe' }) });
  const out = await r.waiter.wait({ kind: 'status', status: 'working', at: { name: 'assembling-machine-1', position: FURNACE } }, 150);
  assert.equal(out.ended, 'blocked');
  assert.equal(out.steps.length, 0);
});

test('a wait that runs out says the status the machine had at the end', async () => {
  const r = rig({ hovered: () => furnace({ status: 'working' }), focus: null });
  const out = await r.waiter.wait(items(10), 3);
  assert.equal(out.ended, 'max');
  assert.match(out.lines[0], /not yet \(3 iron-plate in the stone-furnace at 40, 0, which is working\)/);
});

const TO: Condition = { kind: 'platform', name: 'mike', planet: 'vulcanus' };
const there: PlatformSight = { there: true, flying: false, line: 'mike stands over vulcanus' }, flies: PlatformSight = { there: false, flying: true, line: 'mike flies to vulcanus, 900 km left' };
const paused: PlatformSight = { there: false, flying: false, stopped: 'paused over nauvis', line: 'mike is paused over nauvis. platform_go starts it' };

test('platform: while it flies the wait goes on past its seconds and ends on arrival; a flight without end is ended by the longest wait', async () => {
  const r = rig({ sight: (t) => (t < 400_000 ? flies : there), focus: null }), out = await r.waiter.wait(TO, 20);
  assert.deepEqual([out.ended, out.held], ['held', true]);
  assert.ok(out.waited >= 400 && out.waited <= 406, String(out.waited));
  assert.match(out.lines[0], /^Waited [\d.]+ s for the platform mike to stand over vulcanus: it holds now \(mike stands over vulcanus\)\.$/);
  const ever = await rig({ sight: () => flies, focus: null }).waiter.wait(TO, 20);
  assert.deepEqual([ever.ended, ever.waited], ['max', PLATFORM_WAIT_SECONDS]);
  assert.match(ever.lines[0], /not yet \(mike flies to vulcanus, 900 km left\), the 1500 s maximum is used up/);
});

test('platform: one that does not start ends the wait at once and says who can start it; told so, the agent may wait for the start', async () => {
  const r = rig({ sight: (t) => (t < 60_000 ? paused : t < 200_000 ? flies : there), focus: null });
  const first = await r.waiter.wait(TO, 100);
  assert.deepEqual([first.ended, first.waited, first.halted], ['blocked', 0, paused.line]);
  assert.match(first.lines[0], /ended early: mike is paused over nauvis\. platform_go starts it/);
  const again = await r.waiter.wait(TO, 100); // the start comes within the 100 s, the arrival after them
  assert.deepEqual([again.ended, again.halted], ['held', undefined]);
  assert.ok(again.waited >= 200, String(again.waited));
  const still = rig({ sight: () => paused, focus: null });
  await still.waiter.wait(TO, 100);
  const max = await still.waiter.wait(TO, 100);
  assert.deepEqual([max.ended, max.waited], ['max', 100]);
  assert.match(max.lines[0], /platform_go starts it/);
  still.st.t = STOPPED_AGAIN_MS - 6000;
  assert.equal((await still.waiter.wait(TO, 5)).ended, 'max');
  still.st.t = STOPPED_AGAIN_MS;
  assert.equal((await still.waiter.wait(TO, 5)).ended, 'blocked');
});

test('platform: a wait that is no use ends at once every time; the words of the tool', async () => {
  const r = rig({ sight: () => ({ there: false, flying: false, never: true, line: 'you have no platform called mike' }), focus: null });
  for (let i = 0; i < 2; i++) assert.deepEqual([(await r.waiter.wait(TO, 60)).halted, r.st.t], ['you have no platform called mike', 0]);
  assert.deepEqual(parseCondition({ until: 'platform', what: ' Marco Polo ', where: 'Vulcanus', count: 0 }), { ok: true, cond: { kind: 'platform', name: 'Marco Polo', planet: 'vulcanus' } });
  for (const [what, where, why] of [['', 'vulcanus', /"what" must be the name of the platform/], ['mike', '', /"where" must be the planet/]] as const) {
    const p = parseCondition({ until: 'platform', what, where, count: 0 });
    assert.match(p.ok ? '' : p.reason, why);
  }
  const tool = waitUntilTool(r.waiter), i = { until: 'platform', what: 'mike', where: 'vulcanus', count: 0, max_seconds: 60 };
  assert.equal(validateInput(tool.input_schema, i), null);
  assert.ok(tool.deadlineSeconds!(i) > PLATFORM_WAIT_SECONDS);
  const out = await tool.run(fakeHands().hands, i) as Record<string, unknown>;
  assert.deepEqual([out.ok, out.held, out.blocked, out.ended_early], [true, false, 'you have no platform called mike', true]);
});

test('platform: with other work open one answer for each flight or stop, then the wait waits; with none it always waits', async () => {
  let now: PlatformSight = { ...flies, leg: 'flight to vulcanus' }, other = true;
  const r = rig({ sight: () => now, jobs: (forFlight) => (forFlight && other ? [{ key: 'order:p2', job: 'your order p2', step: 'go on' }] : []) });
  r.memory.remember('ship', TO.name, { km: 3000, speed: 20 }, { tick: 0, wall: r.st.t });
  const first = await r.waiter.wait(TO, 150);
  assert.equal(first.waited, 0);
  assert.match(first.lines[0], /^Not waiting: mike flies to vulcanus.*3000 km left at 20 km\/s, arrives about \d\d:\d\d.*look again with ship_status after \d\d:\d\d\. Job: your order p2/);
  assert.ok((await r.waiter.wait(TO, 150)).waited >= 150, 'asked again: it waits');
  now = { there: false, flying: false, leg: 'stop at nauvis', line: 'mike stands over nauvis' };
  assert.equal((await r.waiter.wait(TO, 60)).waited, 0, 'a stop gets its own answer');
  assert.ok((await r.waiter.wait(TO, 60)).waited >= 60);
  now = { ...flies, leg: 'flight to vulcanus' }; other = false;
  assert.ok((await r.waiter.wait(TO, 60)).waited >= 60, 'no other work');
});
