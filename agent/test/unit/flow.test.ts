// Unit tests: the flow analysis (idle share by cause, stalls, decision kinds) and the flow case builder, on a synthetic trace.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { analyse, classifyDecisions, flowCommand, loadModelByspan, loadSpans, formatFlow } from '../../src/flow.ts';
import { buildCases, digest, FAILURE_LABEL, runCases, SPECS, writeCases } from '../../src/flow-cases.ts';
import { loadReflex } from '../../src/reflex.ts';
import { loadCases } from '../../src/reflex-eval.ts';
import type { SpanRecord } from '../../src/trace.ts';

const BASE = 1_000_000_000_000; // ms
let n = 0;
const span = (name: string, from: number, to: number, attributes: Record<string, any> = {}, parent: string | null = null, id = 's' + ++n): SpanRecord => ({
  traceId: 't', spanId: id, parentSpanId: parent, name, kind: 'INTERNAL',
  startTimeUnixNano: String(BigInt(BASE + from * 1000) * 1_000_000n), endTimeUnixNano: String(BigInt(BASE + to * 1000) * 1_000_000n),
  status: { code: 'UNSET' }, attributes, resource: {},
});

type Step = { at: number; model: number; tools: { name: string; secs: number; input?: any; ok?: boolean; reason?: string; result?: string }[]; text?: string };
/** One task of steps back to back; returns the spans and the model sidecar. */
function build(steps: Step[], opts: { gaps?: number[]; upkeepBefore?: number[] } = {}): { spans: SpanRecord[]; model: Map<string, any> } {
  const spans: SpanRecord[] = [];
  const model = new Map<string, any>();
  const task = span('task', 0, 0, {}, null, 'task1');
  spans.push(task);
  let t = 0;
  let prev: any = null;
  steps.forEach((st, i) => {
    t += opts.gaps?.[i] ?? 0;
    if (opts.upkeepBefore?.includes(i)) spans.push(span('upkeep', t, t, { 'swarm.upkeep_ran': true }, null));
    const stepId = 'step' + (i + 1), chatId = 'chat' + (i + 1);
    const s0 = t;
    const uses = st.tools.map((x, k) => ({ type: 'tool_use', id: stepId + 'u' + k, name: x.name, input: x.input ?? {} }));
    spans.push(span('chat claude-haiku-5-5', t, t + st.model, { 'swarm.rung': 'operator', 'swarm.text': st.text ?? '', 'swarm.tool_calls': st.tools.map((x) => x.name + '(' + JSON.stringify(x.input ?? {}) + ')'), 'gen_ai.usage.output_tokens': 50 }, stepId, chatId));
    t += st.model;
    for (const [k, x] of st.tools.entries()) {
      spans.push(span('tool ' + x.name, t, t + x.secs, { 'gen_ai.tool.name': x.name, 'gen_ai.tool.call.id': stepId + 'u' + k, 'swarm.tool.arguments': JSON.stringify(x.input ?? {}), 'swarm.tool.ok': x.ok ?? true, ...(x.reason ? { 'swarm.tool.reason': x.reason } : {}) }, stepId));
      t += x.secs;
    }
    spans.push(span('step ' + (i + 1), s0, t, { 'swarm.step': i + 1 }, 'task1', stepId));
    const messages: any[] = [];
    if (prev) {
      messages.push({ role: 'assistant', content: prev.uses });
      messages.push({ role: 'user', content: prev.tools.map((x: any, k: number) => ({ type: 'tool_result', tool_use_id: prev.stepId + 'u' + k, content: x.result ?? JSON.stringify({ ok: x.ok ?? true }) })) });
    } else messages.push({ role: 'user', content: 'Charter x. Your goal now: do a thing\nWhen you are done, stop.' });
    model.set(chatId, { traceId: 't', spanId: chatId, step: i + 1, request: { hash: 'h', from: 0, messages }, response: { content: uses, stopReason: 'tool_use', usage: {}, model: 'm' } });
    prev = { uses, tools: st.tools, stepId };
  });
  task.endTimeUnixNano = String(BigInt(BASE + t * 1000) * 1_000_000n);
  return { spans, model };
}

const run = (steps: Step[], opts = {}, times = {}) => { const b = build(steps, opts); return analyse('f', b.spans, b.model, times); };

test('flow: time splits by cause and visible work, and sums to the run', () => {
  const r = run([
    { at: 0, model: 2, tools: [{ name: 'walk_to', secs: 3 }] },
    { at: 0, model: 1, tools: [{ name: 'wait', secs: 10 }] },
    { at: 0, model: 4, tools: [{ name: 'gather', secs: 20 }] },
  ]);
  assert.equal(Math.round(r.seconds), 40);
  assert.equal(Math.round(r.by.model ?? 0), 7);
  assert.equal(Math.round(r.by.wait ?? 0), 10);
  assert.equal(Math.round(r.by.motor ?? 0), 3);
  assert.equal(Math.round(r.by.routine ?? 0), 20);
  assert.equal(Math.round(r.idleSeconds), 17);
  assert.equal(Math.round(r.idleShare * 100), 43);
  assert.equal(r.modelCalls.n, 3);
  assert.equal(r.modelCalls.max, 4);
  assert.equal(r.waits.n, 1);
  assert.equal(Math.round(r.waits.seconds), 10);
});

const steps2: Step[] = [{ at: 0, model: 1, tools: [{ name: 'walk_to', secs: 1 }] }, { at: 0, model: 1, tools: [{ name: 'walk_to', secs: 1 }] }];
/** Two steps with a 100 s gap from second 2 to 102, plus extra spans. */
const gapped = (...extra: SpanRecord[]) => { const b = build(steps2, { gaps: [0, 100] }); return analyse('f', [...b.spans, ...extra], b.model); };

test('flow: a final sequence counts only for the part of a gap it covers', () => {
  const r = gapped(span('final_sequence', 1, 12));
  assert.equal(Math.round(r.by.final_sequence ?? 0), 10);
  assert.equal(Math.round(r.by.gap ?? 0), 90);
  assert.equal(Math.round(r.longestStall), 91); // the gap rest and the next model call
});

test('flow: an upkeep span covers its own length, or back to the previous span border when it has none', () => {
  const long = gapped(span('upkeep', 40, 60, { 'swarm.upkeep_ran': true }));
  assert.equal(Math.round(long.by.upkeep ?? 0), 20);
  assert.equal(Math.round(long.by.gap ?? 0), 80);
  const short = gapped(span('evaluate', 70, 70), span('upkeep', 79.98, 80, { 'swarm.upkeep_ran': true }));
  assert.ok((short.by.upkeep ?? 0) < 0.1, 'a round that failed at once is no work of 10 s: ' + short.by.upkeep);
  const instant = gapped(span('evaluate', 70, 70), span('upkeep', 80, 80, { 'swarm.upkeep_ran': true }));
  assert.equal(Math.round(instant.by.upkeep ?? 0), 10);
  assert.equal(Math.round(instant.by.gap ?? 0), 90);
});

test('flow: a trailing gap is idle, and a wait span names why', () => {
  const b = build(steps2);
  const r = analyse('f', [...b.spans, span('final_sequence', 4, 14), span('stuck_wait', 24, 54, { 'swarm.wait_reason': 'waiting, nothing else to do: no coal' }), span('team_wait', 60, 70, { 'swarm.team_wait_reason': 'partner holds it' }), span('charter', 0, 1004)], b.model);
  assert.equal(Math.round(r.by.final_sequence ?? 0), 10);
  assert.equal(Math.round(r.by.stuck_wait ?? 0), 30);
  assert.equal(Math.round(r.by.team_wait ?? 0), 10);
  assert.equal(Math.round(r.by.gap ?? 0), 950);
  assert.equal(Math.round(r.longestStall), 990);
  assert.deepEqual(r.stalls[0].why, ['no coal', 'partner holds it']);
  assert.match(formatFlow([r]).join('\n'), /waiting: no coal \(\+1 more\)/);
});

test('flow: a long sleep that ends in an upkeep span stays idle, but for its last 90 seconds', () => {
  const r = gapped(span('upkeep', 2400, 2400, { 'swarm.upkeep_ran': true }));
  assert.ok((r.by.upkeep ?? 0) <= 90.5, String(r.by.upkeep));
});

test('flow: a gap that ends at an upkeep span is visible work, any other gap is idle', () => {
  const r = run([
    { at: 0, model: 1, tools: [{ name: 'walk_to', secs: 1 }] },
    { at: 0, model: 1, tools: [{ name: 'walk_to', secs: 1 }] },
  ], { gaps: [0, 4], upkeepBefore: [1] });
  assert.equal(Math.round(r.by.upkeep ?? 0), 4);
  assert.equal(r.by.gap ?? 0, 0);
  const idle = run([
    { at: 0, model: 1, tools: [{ name: 'walk_to', secs: 1 }] },
    { at: 0, model: 1, tools: [{ name: 'walk_to', secs: 1 }] },
  ], { gaps: [0, 4] });
  assert.equal(Math.round(idle.by.gap ?? 0), 4);
  assert.equal(idle.by.upkeep ?? 0, 0);
});

test('flow: the crafting queue counts as visible work while the model thinks or the agent waits', () => {
  const steps: Step[] = [
    { at: 0, model: 1, tools: [{ name: 'craft', secs: 1, input: { recipe: 'iron-gear-wheel', count: 4 } }] }, // 2 s of hand-crafting after the call ends
    { at: 0, model: 3, tools: [{ name: 'wait', secs: 5 }] },
  ];
  const r = run(steps, {}, { 'iron-gear-wheel': 0.5 });
  assert.equal(Math.round(r.by.craft_queue ?? 0), 2);
  assert.equal(Math.round(r.by.model ?? 0), 2); // 1 s before the craft, 3 s after of which 2 s are queue
  assert.equal(Math.round(r.by.wait ?? 0), 5);
  const none = run(steps);
  assert.equal(none.by.craft_queue ?? 0, 0);
  assert.equal(Math.round(none.by.model ?? 0), 4);
});

test('flow: stalls merge back-to-back idle time, longest first, with the step numbers', () => {
  const r = run([
    { at: 0, model: 1, tools: [{ name: 'walk_to', secs: 5 }] },
    { at: 0, model: 2, tools: [{ name: 'wait', secs: 30 }] },
    { at: 0, model: 3, tools: [{ name: 'wait', secs: 20 }] },
    { at: 0, model: 1, tools: [{ name: 'walk_to', secs: 5 }] },
  ]);
  assert.equal(Math.round(r.stalls[0].seconds), 56); // model 2 + wait 30 + model 3 + wait 20 + model 1
  assert.equal(r.stalls[0].stepFrom, 2);
  assert.equal(r.stalls[0].stepTo, 4);
  assert.equal(r.stalls[0].task, 1);
  assert.equal(Math.round(r.stalls[0].causes.wait ?? 0), 50);
});

test('flow: a task whose span was never written still gets a task number', () => {
  const b = build([{ at: 0, model: 1, tools: [{ name: 'walk_to', secs: 1 }] }]);
  const spans = b.spans.filter((s) => s.name !== 'task');
  assert.equal(analyse('f', spans, b.model).stalls.length ? analyse('f', spans, b.model).stalls[0].task : 1, 1);
  assert.equal(classifyDecisions(spans, b.model)[0].task, 1);
});

test('flow: time from a failed tool to the next tool', () => {
  const r = run([
    { at: 0, model: 1, tools: [{ name: 'place', secs: 1, ok: false, reason: 'blocked' }] },
    { at: 0, model: 4, tools: [{ name: 'walk_to', secs: 1 }] },
  ]);
  assert.equal(r.afterFailure.n, 1);
  assert.equal(Math.round(r.afterFailure.median), 4);
});

const kinds = (steps: Step[]) => { const b = build(steps); return classifyDecisions(b.spans, b.model); };

test('decisions: wait, done, look, after a failure (retry and reroute), plan at the start of a task', () => {
  const d = kinds([
    { at: 0, model: 1, tools: [{ name: 'look_inventory', secs: 1 }] },                                    // 1: look
    { at: 0, model: 1, tools: [{ name: 'place', secs: 1, ok: false, reason: 'blocked', input: { item: 'lab', x: 1, y: 1 } }] }, // 2: place with a new position (pick)
    { at: 0, model: 1, tools: [{ name: 'place', secs: 1, input: { item: 'lab', x: 5, y: 5 } }] },          // 3: retry after the failed place
    { at: 0, model: 1, tools: [{ name: 'walk_to', secs: 1, ok: false, reason: 'no path', input: { x: 9, y: 9 } }] },
    { at: 0, model: 1, tools: [{ name: 'gather', secs: 1, input: { resource: 'coal' } }] },               // 5: reroute
    { at: 0, model: 1, tools: [{ name: 'wait', secs: 1 }, { name: 'look_inventory', secs: 1 }] },          // 6: wait
    { at: 0, model: 1, tools: [{ name: 'finish_task', secs: 0 }] },                                       // 7: done
  ]);
  assert.deepEqual(d.map((x) => x.kind), ['look', 'pick', 'after_failure', 'pick', 'after_failure', 'wait', 'done_check']);
  assert.equal(d[2].sub, 'retry');
  assert.equal(d[4].sub, 'reroute');
  assert.deepEqual(d[2].failedTools, ['place']);
  const first = kinds([{ at: 0, model: 1, tools: [{ name: 'craft', secs: 1, input: { recipe: 'lab' } }] }]);
  assert.equal(first[0].kind, 'plan'); // step 1 acting at once
  const three = kinds([{ at: 0, model: 1, tools: [{ name: 'look_inventory', secs: 1 }] }, { at: 0, model: 1, tools: [{ name: 'craft', secs: 1 }, { name: 'walk_to', secs: 1, input: { x: 1, y: 1 } }, { name: 'gather', secs: 1 }] }]);
  assert.equal(three[1].kind, 'plan'); // three kinds of tool in one go
});

test('decisions: an action whose position was in what it saw is next_obvious, boundary at the tolerance', () => {
  const seen = { name: 'place', secs: 1, input: { item: 'stone-furnace', x: 10, y: 20 }, result: JSON.stringify({ ok: true, entity: { position: { x: 10, y: 20 } } }) };
  const at = (x: number, name = 'insert_into') => kinds([
    { at: 0, model: 1, tools: [{ name: 'look_inventory', secs: 1 }] },
    { at: 0, model: 1, tools: [seen] },
    { at: 0, model: 1, tools: [{ name, secs: 1, input: { x, y: 20, item: 'coal' } }] },
  ])[2].kind;
  assert.equal(at(10), 'next_obvious');
  assert.equal(at(10.75), 'next_obvious'); // exactly the tolerance
  assert.equal(at(10.76), 'pick');
  assert.equal(at(13, 'walk_to'), 'next_obvious'); // walk_to takes 3
  assert.equal(at(13.01, 'walk_to'), 'pick');
});

test('flow report: lines for one run and a total for several', () => {
  const b = build([{ at: 0, model: 1, tools: [{ name: 'wait', secs: 9 }] }]);
  const a = analyse('x.jsonl', b.spans, b.model);
  const one = formatFlow([a]).join('\n');
  assert.match(one, /wait\s+9\.0 s\s+90%/);
  assert.match(one, /longest stalls: 10\.0 s/);
  assert.match(formatFlow([a, a]).join('\n'), /all 2 runs/);
});

test('swarm flow: reads a file, a run directory and a run id; json has no text; a missing trace is an error', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flow-'));
  try {
    const b = build([{ at: 0, model: 1, tools: [{ name: 'wait', secs: 3 }] }]);
    const runDir = path.join(dir, 'RUN1');
    fs.mkdirSync(runDir);
    fs.writeFileSync(path.join(runDir, 'a1.jsonl'), b.spans.map((s) => JSON.stringify(s)).join('\n') + '\n');
    fs.writeFileSync(path.join(runDir, 'a1.model.jsonl'), [...b.model.values()].map((s) => JSON.stringify(s)).join('\n') + '\n');
    assert.equal(loadSpans(path.join(runDir, 'a1.jsonl')).length, b.spans.length);
    assert.equal(loadModelByspan(path.join(runDir, 'a1.jsonl')).size, 1);
    assert.match(flowCommand(runDir).join('\n'), /a1\.jsonl/);
    assert.match(flowCommand('RUN1', { tracesDir: dir }).join('\n'), /idle/);
    const j = JSON.parse(flowCommand(path.join(runDir, 'a1.jsonl'), { json: true })[0]);
    assert.equal(j[0].decisions[0].kind, 'wait');
    assert.equal('text' in j[0].decisions[0], false);
    assert.throws(() => flowCommand('nope', { tracesDir: dir }), /no such trace/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// ---------- cases ----------

test('cases: a result is digested in a few words, a failure keeps its reason', () => {
  assert.equal(digest('look_inventory', '{"ok":true,"items":{"coal":3,"wood":1},"age_ticks":0}'), 'bag: coal 3, wood 1');
  assert.equal(digest('refuel_round', '{"ok":false,"reason":"you carry 0 coal"}'), 'FAILED: you carry 0 coal');
  assert.doesNotMatch(digest('look_at', '{"ok":true,"name":"x","age_ticks":4,"seen_at_tick":9,"remembered":false}'), /age_ticks|seen_at_tick/);
});

test('cases: what the operator did after a failure is labelled retry, move, fetch, look or other', () => {
  const d = (failed: string[]) => ({ failedTools: failed } as any);
  assert.equal(FAILURE_LABEL({ calls: [{ name: 'place' }], d: d(['place']) }), 'retry');
  assert.equal(FAILURE_LABEL({ calls: [{ name: 'walk_to' }], d: d(['place']) }), 'move');
  assert.equal(FAILURE_LABEL({ calls: [{ name: 'gather' }], d: d(['refuel_round']) }), 'fetch');
  assert.equal(FAILURE_LABEL({ calls: [{ name: 'look_inventory' }], d: d(['place']) }), 'look');
  assert.equal(FAILURE_LABEL({ calls: [{ name: 'start_research' }], d: d(['place']) }), 'other');
  assert.equal(FAILURE_LABEL({ calls: [], d: d(['place']) }), null);
});

test('cases: built from a trace, only steps whose calls all worked, deterministic, the input has no machine detail', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flow-cases-'));
  try {
    const steps: Step[] = [{ at: 0, model: 1, tools: [{ name: 'look_inventory', secs: 1, result: '{"ok":true,"items":{"coal":3}}' }] }];
    for (let i = 0; i < 12; i++) steps.push({ at: 0, model: 1, tools: [{ name: i % 2 ? 'look_at' : 'look_map', secs: 1, ok: i !== 3, input: { i } }] });
    const b = build(steps);
    const file = path.join(dir, 'a1.jsonl');
    fs.writeFileSync(file, b.spans.map((s) => JSON.stringify(s)).join('\n') + '\n');
    fs.writeFileSync(path.join(dir, 'a1.model.jsonl'), [...b.model.values()].map((s) => JSON.stringify(s)).join('\n') + '\n');
    const spec = SPECS.find((s) => s.name === 'look-next')!;
    const a = buildCases(spec, [file], 100);
    assert.equal(a.length, 11); // 13 look steps: one failed (dropped) and the one after it is an after_failure decision
    assert.deepEqual(a, buildCases(spec, [file], 100));
    assert.ok(a.some((c) => c.split === 'tune') && a.some((c) => c.split === 'held'));
    assert.equal(buildCases(spec, [file], 5).length, 5);
    assert.equal(runCases(file)[1].input.bag, 'coal 3');
    assert.doesNotMatch(JSON.stringify(a), /\/Users|@/);
    const out = path.join(dir, 'x', 'c.jsonl');
    writeCases(out, a);
    assert.equal(fs.readFileSync(out, 'utf8').trim().split('\n').length, 11);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('cases: the committed case sets are valid for their reflexes, have 40 or more cases and none of the denied names', () => {
  const deny = fs.readFileSync(path.join(import.meta.dirname, '../../../reflexes/cases/denylist.txt'), 'utf8').split('\n').map((l) => l.trim().toLowerCase()).filter(Boolean);
  for (const name of ['next-tool', 'look-next', 'get-next', 'after-failure']) {
    const def = loadReflex(name);
    const cases = loadCases(name);
    assert.ok(cases.length >= 40, name + ' has ' + cases.length);
    for (const c of cases) {
      for (const f of def.inputs) assert.equal(typeof c.input[f.name], 'string', name + ' input ' + f.name);
      for (const o of def.outputs) assert.ok(o.answers!.some((a) => a.value === c.expect[o.name]), name + ' answer ' + c.expect[o.name]);
      const text = JSON.stringify(c).toLowerCase();
      for (const w of deny) assert.ok(!text.includes(w), name + ' contains ' + w);
    }
    for (const e of def.examples) assert.ok(!cases.some((c) => JSON.stringify(c.input) === JSON.stringify(e.input)), name + ' example is a case');
  }
});
