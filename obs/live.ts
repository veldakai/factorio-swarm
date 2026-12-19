// Generates the Live page and the two stream dashboards (one agent as a side panel, the team as a bottom strip).
// Run "node obs/live.ts" after changing this file; the three JSON files under grafana/dashboards are its output.
// All three read the same data: Prometheus (steps, cost, goals), Loki (what the model said, tool calls, goal and task
// lines), Postgres (minutes running). The stream pages have no navigation and no visible variables.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyNav } from './nav.ts';

const PROM = { type: 'prometheus', uid: 'prometheus' };
const LOKI = { type: 'loki', uid: 'loki' };
const PG = { type: 'grafana-postgresql-datasource', uid: 'postgres' };
const MIXED = { type: 'datasource', uid: '-- Mixed --' };
const SVC = '{service_name="factorio-swarm-agent"}';

type Json = Record<string, any>;
let nextId = 1;
const id = () => ++nextId;

const prom = (expr: string, legend: string, refId = 'A'): Json => ({ refId, datasource: PROM, expr, instant: true, range: false, legendFormat: legend });
const loki = (expr: string, lines: number, refId = 'A'): Json => ({ refId, datasource: LOKI, expr, queryType: 'range', maxLines: lines, direction: 'backward' });
const pg = (sql: string, refId = 'A'): Json => ({ refId, datasource: PG, editorMode: 'code', format: 'table', rawQuery: true, rawSql: sql });

/** The agents with a step in the last 3 minutes: the ones that are running (a hidden variable). */
const agentVar = (multi: boolean): Json => ({
  name: 'agent', label: 'Agent', type: 'query', datasource: PROM, hide: 2, refresh: 2, sort: 1,
  query: { query: 'query_result(sum by (agent) (changes(swarm_agent_steps_total[3m])) > 0)', refId: 'agent' },
  regex: '/agent="([^"]+)"/', multi, includeAll: multi, allowCustomValue: true,
  current: multi ? { text: 'All', value: '$__all' } : {},
});

const pick = (agent: string) => SVC + ' | swarm_agent="' + agent + '"';
const last = (kind: string, lines = 1) => loki(pick('$agent') + ' | swarm_kind=' + kind + ' | line_format "{{__line__}}"', lines);

type StatOpts = { title: string; x: number; y: number; w: number; h: number; targets: Json[]; text?: number; mode?: string; orientation?: string; values?: boolean; fields?: string; noValue?: string; mappings?: Json[]; description?: string; extra?: Json; colorMode?: string; decimals?: number; overrides?: Json[] };
const stat = (o: StatOpts): Json => ({
  id: id(), type: 'stat', title: o.title, description: o.description, transparent: true, datasource: MIXED,
  gridPos: { x: o.x, y: o.y, w: o.w, h: o.h }, targets: o.targets,
  options: { reduceOptions: { calcs: ['firstNotNull'], fields: o.fields ?? '', values: o.values ?? false }, textMode: o.mode ?? 'value', colorMode: o.colorMode ?? 'none', graphMode: 'none', justifyMode: 'auto', orientation: o.orientation ?? 'auto', wideLayout: true, showPercentChange: false, text: { valueSize: o.text ?? 28, titleSize: 14 } },
  fieldConfig: { defaults: { noValue: o.noValue ?? '-', color: { mode: 'fixed', fixedColor: 'text' }, mappings: o.mappings ?? [], unit: 'none', decimals: o.decimals ?? 0 }, overrides: o.overrides ?? [] },
  ...(o.extra ?? {}),
});

const LINE = '/^Line$/';
const failRed = [{ type: 'regex', options: { pattern: '.*FAILED.*', result: { color: 'red', index: 0 } } }, { type: 'regex', options: { pattern: '.*', result: { color: 'green', index: 1 } } }];
const toolLine = ' | swarm_kind="tool" | line_format "{{.gen_ai_tool_name}} {{if eq .swarm_tool_ok \\"true\\"}}ok{{else}}FAILED {{.swarm_tool_reason}}{{end}}"';

/** The panels one agent needs. $agent is the repeated or chosen variable. */
const doing = (o: Partial<StatOpts>) => stat({ title: 'Doing now', targets: [loki(pick('$agent') + ' | swarm_kind="task" | line_format "{{.swarm_goal}}"', 1)], fields: LINE, noValue: 'waiting for its first task', description: 'The goal of the task the agent is on, from the first model request of the task.', x: 0, y: 0, w: 24, h: 4, ...o });
const doneWhen = (o: Partial<StatOpts>) => stat({ title: 'Counts as done when', targets: [loki(pick('$agent') + ' | swarm_kind="task" | line_format "{{.swarm_check}}"', 1)], fields: LINE, noValue: '-', x: 0, y: 0, w: 24, h: 3, ...o });
const why = (o: Partial<StatOpts>) => stat({ title: 'In its own words', targets: [loki(pick('$agent') + ' | swarm_kind="says" | line_format "{{ trimPrefix \\"says: \\" __line__ }}"', 1)], fields: LINE, noValue: 'nothing said yet', description: 'The text the model wrote between tool calls (says: lines in Loki). Models often call tools without saying anything.', x: 0, y: 0, w: 24, h: 4, ...o });
const who = (o: Partial<StatOpts>) => stat({ title: 'Model', targets: [prom('max by (model) (swarm_agent_model_calls_total{agent="$agent", rung!="reflex"})', '{{model}}')], mode: 'name', noValue: 'no model call yet', x: 0, y: 0, w: 24, h: 3, ...o });
const numbers = (o: Partial<StatOpts>) => stat({
  title: 'Steps, cost, cost per hour, minutes',
  targets: [
    prom('max(swarm_agent_steps_total{agent="$agent"})', 'steps', 'A'),
    prom('sum(swarm_agent_cost_usd_total{agent="$agent"})', 'cost $', 'B'),
    prom('sum(rate(swarm_agent_cost_usd_total{agent="$agent"}[5m])) * 3600', '$ per hour', 'C'),
    pg("select round(extract(epoch from now() - started_at) / 60)::int as \"minutes\" from swarm.agent_run where agent = '$agent' and status = 'running' order by started_at desc limit 1", 'D'),
  ], mode: 'value_and_name', orientation: 'horizontal', x: 0, y: 0, w: 24, h: 4, ...o,
  overrides: ['cost $', '$ per hour'].map((n) => ({ matcher: { id: 'byName', options: n }, properties: [{ id: 'decimals', value: 2 }] })),
});
const tools = (o: Partial<StatOpts>) => stat({ title: 'Last tool calls', targets: [loki(pick('$agent') + toolLine, 4)], fields: LINE, values: true, mode: 'value', orientation: 'vertical', mappings: failRed, colorMode: 'value', x: 0, y: 0, w: 24, h: 5, ...o });
// goal_result holds one row per goal of a run, overwritten by each evaluation (obs/rows.ts), so counting rows counts goals, not evaluations.
const GOALS_SQL = "select count(*) filter (where status = 'done') as done, count(*) as \"of total\", count(*) filter (where status = 'not_done') as \"to do\", count(*) filter (where status = 'unknown') as unknown from swarm.goal_result where trace_id = (select trace_id from swarm.agent_run where agent = '$agent' order by started_at desc limit 1)";
const goals = (o: Partial<StatOpts>) => stat({
  title: 'Goals', description: 'The agent\'s latest run, from its latest evaluation only (one state per goal): goals done of goals total, still to do, unknown (never looked at, or the look is too old). Goals marked later are counted: the rows do not carry that flag.',
  targets: [pg(GOALS_SQL, 'A')],
  mode: 'value_and_name', orientation: 'vertical', x: 0, y: 0, w: 24, h: 4, text: 28, noValue: '0',
  overrides: [['done', 'green'], ['of total', 'text'], ['to do', 'blue'], ['unknown', 'gray']].map(([n, c]) => ({ matcher: { id: 'byName', options: n }, properties: [{ id: 'color', value: { mode: 'fixed', fixedColor: c } }] })),
  extra: { options: { reduceOptions: { calcs: ['lastNotNull'], fields: '', values: false }, textMode: 'value_and_name', colorMode: 'background_solid', graphMode: 'none', justifyMode: 'center', orientation: o.orientation ?? 'vertical', wideLayout: true, showPercentChange: false, text: { valueSize: o.text ?? 28, titleSize: 16 } } },
  ...o,
});
const logs = (title: string, expr: string, o: Partial<StatOpts>): Json => ({
  id: id(), type: 'logs', title, transparent: true, datasource: LOKI, gridPos: { x: 0, y: 0, w: 24, h: 6, ...o }, targets: [loki(expr, 100)],
  options: { showTime: true, wrapLogMessage: true, sortOrder: 'Descending', enableLogDetails: false, dedupStrategy: 'none', prettifyLogMessage: false, showLabels: false, showCommonLabels: false, enableInfiniteScrolling: false },
});
const row = (title: string, y: number, repeat?: string): Json => ({ id: id(), type: 'row', title, collapsed: false, gridPos: { x: 0, y, w: 24, h: 1 }, panels: [], ...(repeat ? { repeat } : {}) });

const feedExpr = SVC + ' | swarm_kind=~"outcome|claim|heard|rule|task" or swarm_goal_status="done" | line_format "{{.swarm_agent}}  {{__line__}}"';

const base = (uid: string, title: string, refresh: string, vars: Json[], panels: Json[], tags = ['swarm']): Json => ({
  uid, title, tags, timezone: 'browser', schemaVersion: 41, version: 1, editable: true, graphTooltip: 0, refresh, time: { from: 'now-15m', to: 'now' }, style: 'dark', links: [],
  annotations: { list: [{ builtIn: 1, datasource: { type: 'grafana', uid: '-- Grafana --' }, enable: true, hide: true, iconColor: 'rgba(0, 211, 255, 1)', name: 'Annotations & Alerts', type: 'dashboard' }] },
  templating: { list: vars }, panels,
});

const boardEvents = (o: Partial<StatOpts>): Json => ({
  id: id(), type: 'table', title: 'Board events', transparent: true, datasource: PG, gridPos: { x: 0, y: 0, w: 24, h: 8, ...o },
  description: 'The team board log (docs/team.md): claims, releases, refused calls, tasks and messages between agents, newest first, last 50.',
  targets: [pg("select at as time, kind, agent, left(detail, 300) as detail from swarm.board_event order by at desc limit 50", 'A')],
  fieldConfig: { defaults: { noValue: 'No board events yet', custom: { align: 'auto', cellOptions: { type: 'auto' } } }, overrides: [{ matcher: { id: 'byName', options: 'time' }, properties: [{ id: 'custom.width', value: 170 }] }, { matcher: { id: 'byName', options: 'kind' }, properties: [{ id: 'custom.width', value: 150 }] }, { matcher: { id: 'byName', options: 'agent' }, properties: [{ id: 'custom.width', value: 110 }] }] },
  options: { showHeader: true, cellHeight: 'sm' },
});

export function liveDashboard(): Json {
  nextId = 100;
  const y = 3;
  const card = [
    row('$agent', 2, 'agent'),
    who({ x: 0, y, w: 4, h: 4, text: 32 }),
    doing({ x: 4, y, w: 9, h: 4, text: 18 }),
    why({ x: 13, y, w: 7, h: 4, text: 18 }),
    numbers({ x: 20, y, w: 4, h: 4, text: 20 }),
    logs('Last tool calls', pick('$agent') + toolLine, { x: 0, y: y + 4, w: 10, h: 6 }),
    doneWhen({ x: 10, y: y + 4, w: 8, h: 6, text: 16 }),
    goals({ x: 18, y: y + 4, w: 6, h: 6 }),
  ];
  const d = base('swarm-live', 'Live', '5s', [agentVar(true)], [...card, row('Events across agents', y + 10), logs('Goals done, tasks, claims, what owners said, rules added', feedExpr, { x: 0, y: y + 11, w: 24, h: 10 }),
    row('Team board', y + 21), boardEvents({ x: 0, y: y + 22, w: 24, h: 8 })]);
  applyNav(d as never);
  return d;
}

export function streamAgentDashboard(): Json {
  nextId = 200;
  const panels = [
    who({ x: 0, y: 0, w: 24, h: 2, text: 36, title: '', targets: [prom('max by (model) (swarm_agent_model_calls_total{agent="$agent", rung!="reflex"})', '$agent  {{model}}')] }),
    doing({ x: 0, y: 2, w: 24, h: 4, text: 24 }),
    why({ x: 0, y: 6, w: 24, h: 6, text: 22 }),
    tools({ x: 0, y: 12, w: 24, h: 5, text: 20, orientation: 'horizontal' }),
    goals({ x: 0, y: 17, w: 24, h: 4, text: 28 }),
    numbers({ x: 0, y: 21, w: 24, h: 4, text: 24, orientation: 'vertical' }),
  ];
  return base('swarm-stream-agent', 'Stream: one agent', '5s', [agentVar(false)], panels, ['swarm', 'stream']);
}

export function streamTeamDashboard(): Json {
  nextId = 300;
  const rep = { repeat: 'agent', repeatDirection: 'h', maxPerRow: 6 };
  const said = stat({
    title: '', x: 0, y: 0, w: 24, h: 3, fields: LINE, text: 22, noValue: 'waiting for its first words', extra: rep,
    targets: [loki(pick('$agent') + ' | swarm_kind=~"says|task" | line_format "{{.swarm_agent}}  {{if eq .swarm_kind \\"task\\"}}{{.swarm_goal}}{{else}}{{ trimPrefix \\"says: \\" __line__ }}{{end}}"', 1)],
  });
  const nums = goals({ title: '', x: 0, y: 3, w: 24, h: 3, text: 24 });
  (nums as Json).repeat = 'agent'; (nums as Json).repeatDirection = 'h'; (nums as Json).maxPerRow = 6;
  (nums as Json).options.text.valueSize = 24;
  return base('swarm-stream-team', 'Stream: team', '5s', [agentVar(true)], [said, nums], ['swarm', 'stream']);
}

export const GENERATED: Record<string, () => Json> = { 'live.json': liveDashboard, 'stream-agent.json': streamAgentDashboard, 'stream-team.json': streamTeamDashboard };

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'grafana/dashboards');
  for (const [f, make] of Object.entries(GENERATED)) {
    fs.writeFileSync(path.join(dir, f), JSON.stringify(make(), null, 2) + '\n');
    console.log('written: ' + f);
  }
}
