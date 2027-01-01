// Unit tests for the dashboard files and the check helpers. No podman, no Grafana.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readDashboards, dashboardQueries, substitute } from '../../../obs/check.ts';
import { navProblems, STREAM_UIDS, TABS } from '../../../obs/nav.ts';
import { GENERATED, modelCallsExpr } from '../../../obs/live.ts';
import { STREAM_PARAMS } from '../../../obs/check.ts';
import { Telemetry } from '../../../agent/src/telemetry.ts';
import fs from 'node:fs';
import path from 'node:path';
import { parseObsArgs } from '../../src/obs.ts';
import { envMetrics, envRows, parseFreeMb, parseRssMb } from '../../../obs/env.ts';

const dash = (uid: string) => readDashboards().find((d) => d.uid === uid)! as unknown as { panels: any[] };
const sqlOf = (p: any): string => (p.targets ?? []).map((x: any) => x.rawSql ?? x.expr).join('\n');

const KNOWN = new Set(['postgres', 'prometheus', 'loki', 'tempo', '-- Grafana --']);

test('every dashboard has a stable uid, the swarm tag, a refresh and the navigation row', () => {
  const ds = readDashboards();
  assert.deepEqual(ds.map((d) => d.uid).sort(), ['swarm-agents', 'swarm-cost', 'swarm-eval', 'swarm-flow', 'swarm-home', 'swarm-host', 'swarm-item', 'swarm-live', 'swarm-matrix', 'swarm-stream-agent', 'swarm-stream-team']);
  for (const d of ds) {
    assert.ok(d.tags?.includes('swarm'), d.uid);
    assert.match(String(d.refresh), /^\d+s$/, d.uid);
    assert.equal(d.panels.some((p) => p.id === 100), !STREAM_UIDS.includes(d.uid), `${d.uid}: navigation panel`);
    const ids = d.panels.map((p) => p.id);
    assert.equal(new Set(ids).size, ids.length, `${d.uid}: panel ids are unique`);
  }
});

test('every query uses a provisioned data source and carries a query text', () => {
  for (const d of readDashboards()) {
    const qs = dashboardQueries(d, { item: 'x' });
    assert.ok(qs.length > 0, d.uid);
    for (const q of qs) {
      assert.ok(KNOWN.has(q.ds.uid!), `${q.where}: ${q.ds.uid}`);
      assert.ok(q.target.rawSql || q.target.expr, q.where);
    }
  }
});

test('the dashboards of the home page and links exist', () => {
  const home = readDashboards().find((d) => d.uid === 'swarm-home')!;
  const text = JSON.stringify(home);
  for (const uid of ['swarm-flow', 'swarm-matrix', 'swarm-cost', 'swarm-agents']) assert.ok(text.includes(`/d/${uid}/`), uid);
});

test('the navigation is the same generated row on every dashboard and lists every dashboard', () => {
  const ds = readDashboards();
  assert.deepEqual(navProblems(ds as never), []);
  assert.deepEqual(TABS.map((t) => t.uid).sort(), ds.map((d) => d.uid).filter((u) => !STREAM_UIDS.includes(u)).sort());
});

test('substitute replaces $name and ${name} but not longer names', () => {
  assert.equal(substitute("a = '$item' and ${item} and $items", { item: 'x' }), "a = 'x' and x and $items");
});

test('dashboardQueries fills the item variable in SQL and LogQL', () => {
  const item = readDashboards().find((d) => d.uid === 'swarm-item')!;
  const all = JSON.stringify(dashboardQueries(item, { item: 'registry' }));
  assert.ok(all.includes("item = 'registry'"));
  assert.ok(all.includes('item=\\"registry\\"'));
  assert.ok(!all.includes('$item'));
});

test('parseObsArgs check', () => {
  assert.deepEqual(parseObsArgs('check', []), { cmd: 'check', shots: false });
  assert.deepEqual(parseObsArgs('check', ['--shots']), { cmd: 'check', shots: true });
  assert.throws(() => parseObsArgs('check', ['x']), /usage/);
});

test('the Eval page is the tab after Agents and has the panels the brief asks for', () => {
  const order = TABS.map((x) => x.label);
  assert.equal(order[order.indexOf('Agents') + 1], 'Eval');
  const titles = dash('swarm-eval').panels.map((p) => p.title);
  for (const need of ['Pass rate by level over time', 'Pass rate by commit', 'Latest verdict per case and seed', 'Flaky list', 'Wall time and game ticks per case', 'Cost and model calls per episode', 'Held-out gate runs', 'Gate uses per seed set', 'Where we stand against the stage 1 gate']) assert.ok(titles.includes(need), need);
  const gate = sqlOf(dash('swarm-eval').panels.find((p) => p.title.startsWith('Where we stand')));
  assert.match(gate, /coalesce\(measured, 'no data'\)/);
  assert.match(gate, /at least 3 of 4/);
});

test('held-out seed numbers are not shown on the Eval page', () => {
  for (const p of dash('swarm-eval').panels) {
    const sql = sqlOf(p);
    if (p.title !== 'Gate uses per seed set' && /heldout/.test(sql) && /\bseed\b/.test(sql)) assert.match(sql, /held-out/, p.title); // the gate-use panel only counts seeds
  }
});

test('In flow now lists only items being worked on, not accepted or committed ones', () => {
  const sql = sqlOf(dash('swarm-flow').panels.find((p) => p.title === 'In flow now'));
  assert.match(sql, /o\.phase in \('brief','build','review','fix','verify','blocked'\)/);
  assert.doesNotMatch(sql, /committed|accepted/);
});

test('the phase timeline lists active items only, newest first, at most 30', () => {
  const p = dash('swarm-flow').panels.find((x) => x.title === 'Phase of each item');
  const sql = sqlOf(p);
  assert.match(sql, /limit 30/);
  assert.match(sql, /order by time, metric/);
  assert.equal(p.transformations[0].id, 'renameByRegex');
  assert.ok(p.gridPos.h >= 14);
});

test('Home and Agents carry the Machine row with the budget lines', () => {
  for (const uid of ['swarm-home', 'swarm-agents']) {
    const ps = dash(uid).panels;
    assert.ok(ps.some((p) => p.type === 'row' && p.title === 'Machine'), uid);
    const mem = ps.find((p) => p.title === 'Memory per client');
    const cpu = ps.find((p) => p.title === 'CPU per client');
    assert.equal(mem.fieldConfig.defaults.thresholds.steps.at(-1).value, 2048);
    assert.deepEqual(cpu.fieldConfig.defaults.thresholds.steps.slice(1).map((s: { value: number }) => s.value), [15, 25]); // idle, active budget
    assert.match(sqlOf(mem), /swarm_env_client_memory_mb/);
    assert.match(sqlOf(cpu), /swarm_env_client_cpu_pct/);
    assert.ok(ps.some((p) => /swarm_env_machine_free_mb/.test(sqlOf(p))), uid);
    const env = ps.find((p) => p.title.startsWith('Environment'));
    assert.match(sqlOf(env), /profile/);
    assert.match(sqlOf(env), /> case when act.agent is not null then 25 else 15 end/); // active clients are judged at 25 percent, idle at 15
  }
});

test('Agents counts GUI layout fallbacks; Live shows board events and goals from the latest evaluation', () => {
  assert.match(sqlOf(dash('swarm-agents').panels.find((p) => p.title === 'GUI layout fallbacks')), /swarm_agent_gui_layout_fallbacks_total/);
  const live = dash('swarm-live').panels;
  assert.match(sqlOf(live.find((p) => p.title === 'Board events')), /swarm\.board_event/);
  assert.match(sqlOf(live.find((p) => p.title === 'Goals')), /swarm\.goal_result where trace_id = \(select trace_id from swarm\.agent_run/);
});

test('Eval has final agreement, false done and time to know panels, and gate rows for them', () => {
  const ps = dash('swarm-eval').panels;
  assert.match(sqlOf(ps.find((p) => p.title === 'Final agreement per case')), /final_agreement/);
  assert.match(sqlOf(ps.find((p) => p.title === 'False done per case')), /false_done/);
  assert.match(sqlOf(ps.find((p) => p.title === 'Median time to know per case')), /time_to_know_ticks \/ 60/);
  const gate = sqlOf(ps.find((p) => p.title.startsWith('Where we stand')));
  assert.match(gate, /'final agreement \(level 3\)', 'at least 95%/);
  assert.match(gate, /'false done \(level 3\)', 'zero'/);
});

test('Agents shows model and trace per run, cost by model and tool failures by tool and reason', () => {
  const ps = dash('swarm-agents').panels;
  const runs = sqlOf(ps.find((p) => p.title === 'Runs'));
  for (const col of ['model', 'steps', 'cost_usd', 'outcome', 'trace_id']) assert.match(runs, new RegExp(col));
  assert.match(sqlOf(ps.find((p) => p.title === 'Cost by model')), /group by 1/);
  assert.match(sqlOf(ps.find((p) => p.title === 'Failures by tool and reason')), /group by tool, reason/);
  assert.ok(ps.some((p) => p.title === 'Tool failure rate by tool'));
});

test('parseFreeMb counts free, inactive and speculative pages; parseRssMb reads ps rss in KB', () => {
  const vm = 'Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages free:      1000.\nPages active:   5000.\nPages inactive:  500.\nPages speculative: 100.\n';
  assert.equal(parseFreeMb(vm), Math.round((1600 * 16384) / 1048576));
  assert.equal(parseFreeMb('nothing'), null);
  assert.deepEqual([...parseRssMb('  10  2048\n 11 1024\nbad line\n')], [[10, 2], [11, 1]]);
});

test('server memory and the machine row become gauges; a stopped server sends none', () => {
  const rows = envRows([{ name: 's1', port: 1, rconPort: 2, pid: 5, running: true }, { name: 's2', port: 3, rconPort: 4, pid: 6, running: false }], [], 't', [], { serverMb: { s1: 480, s2: 300 }, freeMb: 9000 });
  const by = Object.fromEntries(envMetrics(rows).map((m) => [m.name, m.points]));
  assert.deepEqual(by['swarm.env.server_memory_mb'].map((p) => [p.attrs?.server, p.value]), [['s1', 480]]);
  assert.deepEqual(by['swarm.env.machine_free_mb'].map((p) => p.value), [9000]);
  assert.equal(rows.find((r) => r.kind === 'machine')?.memory_mb, 9000);
});

test('Live is the tab after Home, and the three live files are what obs/live.ts generates', () => {
  const order = TABS.map((x) => x.label);
  assert.equal(order[order.indexOf('Home') + 1], 'Live');
  const dir = path.join(path.dirname(new URL(import.meta.url).pathname), '../../../obs/grafana/dashboards');
  for (const [f, make] of Object.entries(GENERATED)) assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')), JSON.parse(JSON.stringify(make())), `${f} is stale: run node obs/live.ts`);
});

test('the Live page repeats one card per running agent and has the event feed', () => {
  const live = dash('swarm-live');
  const row = live.panels.find((p) => p.type === 'row' && p.repeat === 'agent');
  assert.ok(row, 'repeated row');
  const titles = live.panels.map((p) => p.title);
  for (const need of ['Doing now', 'In its own words', 'Last tool calls', 'Goals', 'Steps, cost, cost per hour, minutes']) assert.ok(titles.includes(need), need);
  assert.match(sqlOf(live.panels.find((p) => p.type === 'logs' && /Goals done/.test(p.title))), /outcome\|claim\|heard\|rule/);
});

test('the stream dashboards hide every variable, carry the stream tag and fit their panels', () => {
  for (const uid of STREAM_UIDS) {
    const d = readDashboards().find((x) => x.uid === uid)! as unknown as { tags: string[]; refresh: string; templating: { list: { hide: number }[] }; panels: any[] };
    assert.ok(d.tags.includes('stream'), uid);
    assert.equal(d.refresh, '5s');
    assert.ok(d.templating.list.length > 0 && d.templating.list.every((v) => v.hide === 2), uid);
    for (const p of d.panels) assert.ok(p.gridPos.x + p.gridPos.w <= 24, uid);
  }
  const strip = dash('swarm-stream-team').panels;
  assert.ok(strip.every((p) => p.repeat === 'agent' && p.repeatDirection === 'h'));
  const side = dash('swarm-stream-agent').panels;
  assert.ok(Math.max(...side.map((p) => p.gridPos.y + p.gridPos.h)) <= 25, 'the side panel fits 1080 pixels');
  assert.match(STREAM_PARAMS, /hideTimePicker=true.*hideVariables=true/);
});

test('navProblems flags a variable that shows on a stream dashboard', () => {
  const bad = { uid: 'swarm-stream-team', panels: [], templating: { list: [{ name: 'agent', hide: 0 }] } };
  assert.match(navProblems([bad] as never).join(), /shows a variable/);
});

// ----- what the agent emits for the Live page
const span = (name: string, attributes: Record<string, any>, status = { code: 'OK' }) => ({
  traceId: 't'.repeat(32), spanId: 's'.repeat(16), parentSpanId: null, name, kind: 'INTERNAL' as const,
  startTimeUnixNano: '1000000000', endTimeUnixNano: '2000000000', status, attributes, resource: {},
}) as never;
const bodies = (t: Telemetry): string[] => t.take().filter((r) => r.path === '/v1/logs').flatMap((r) => (r.body as any).resourceLogs[0].scopeLogs[0].logRecords.map((l: any) => l.body.stringValue));
const kinds = (t: Telemetry): string[] => t.take().filter((r) => r.path === '/v1/logs').flatMap((r) => (r.body as any).resourceLogs[0].scopeLogs[0].logRecords.map((l: any) => l.attributes.find((a: any) => a.key === 'swarm.kind')?.value.stringValue));

test('telemetry: a task start line carries the goal and the check, without the boilerplate', () => {
  const t = new Telemetry({ agent: 'x1', run: 'r', flushMs: 0 });
  t.noteTaskStart('Charter c v1: text\nYour goal now: Place a stone furnace\nIt counts as done when you have seen 1 stone-furnace. Only what you have looked at counts, so look before you finish.\nFinish soon.');
  const logs = t.take().find((r) => r.path === '/v1/logs')!;
  const rec = (logs.body as any).resourceLogs[0].scopeLogs[0].logRecords[0];
  assert.equal(rec.body.stringValue, 'task goal: Place a stone furnace | done when you have seen 1 stone-furnace.');
  assert.ok(!('traceId' in rec), 'no trace id before the first span');
});

test('telemetry: claims, heard chat and added rules become log lines of their own kind', () => {
  const t = new Telemetry({ agent: 'x1', run: 'r', flushMs: 0 });
  t.onSpan(span('claim', { 'swarm.goal_id': 'g1', 'swarm.claim_status': 'blocked', 'swarm.claim_reason': 'no ore in sight', 'swarm.check_status': 'not_done' }));
  t.onSpan(span('chat claude-haiku-5-5', { 'gen_ai.request.model': 'claude-haiku-5-5', 'swarm.rung': 'reflex', 'swarm.reflex': 'chat-line', 'swarm.answer': '{"kind":"instruction"}' }));
  t.onSpan(span('chat claude-haiku-5-5', { 'gen_ai.request.model': 'claude-haiku-5-5', 'swarm.rung': 'reflex', 'swarm.reflex': 'interpret-rule', 'swarm.answer': '{"rule":"stay near the ore"}' }));
  const all = t.take().filter((r) => r.path === '/v1/logs').flatMap((r) => (r.body as any).resourceLogs[0].scopeLogs[0].logRecords as any[]);
  const byKind = (k: string) => all.filter((l) => l.attributes.some((a: any) => a.key === 'swarm.kind' && a.value.stringValue === k));
  assert.match(byKind('claim')[0].body.stringValue, /^claim g1 blocked: no ore in sight/);
  assert.equal(byKind('claim')[0].severityText, 'WARN');
  assert.match(byKind('heard')[0].body.stringValue, /instruction/);
  assert.match(byKind('rule')[0].body.stringValue, /stay near the ore/);
});

test('the model tables name role, model and effort the same way on Live and Cost', () => {
  const live = dash('swarm-live').panels;
  const card = live.find((p) => p.title === 'Models of $agent, last 15 minutes');
  const all = live.find((p) => p.title === 'Model calls by agent, model and effort');
  const cost = dash('swarm-cost').panels.find((p) => p.title.startsWith('Game agents: model calls'));
  assert.equal(sqlOf(card), modelCallsExpr('15m', ['role', 'model', 'effort'], '{agent="$agent"}'));
  assert.equal(sqlOf(all), modelCallsExpr('$__range', ['agent', 'role', 'model', 'effort']));
  assert.equal(sqlOf(cost), sqlOf(all));
  assert.deepEqual(cost.transformations, all.transformations);
  assert.match(sqlOf(card), /"role", "strong", "use", "operator\/claude-sonnet-5-6"/);
  assert.match(sqlOf(card), /"effort", "not recorded", "effort", ""/);
});
