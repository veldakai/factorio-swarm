// Unit tests for the dashboard files and the check helpers. No podman, no Grafana.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readDashboards, dashboardQueries, substitute } from '../../../obs/check.ts';
import { navProblems, TABS } from '../../../obs/nav.ts';
import { parseObsArgs } from '../../src/obs.ts';
import { envMetrics, envRows, parseFreeMb, parseRssMb } from '../../../obs/env.ts';

const dash = (uid: string) => readDashboards().find((d) => d.uid === uid)! as unknown as { panels: any[] };
const sqlOf = (p: any): string => (p.targets ?? []).map((x: any) => x.rawSql ?? x.expr).join('\n');

const KNOWN = new Set(['postgres', 'prometheus', 'loki', 'tempo', '-- Grafana --']);

test('every dashboard has a stable uid, the swarm tag, a refresh and the navigation row', () => {
  const ds = readDashboards();
  assert.deepEqual(ds.map((d) => d.uid).sort(), ['swarm-agents', 'swarm-cost', 'swarm-eval', 'swarm-flow', 'swarm-home', 'swarm-item', 'swarm-matrix']);
  for (const d of ds) {
    assert.ok(d.tags?.includes('swarm'), d.uid);
    assert.match(String(d.refresh), /^\d+s$/, d.uid);
    assert.ok(d.panels.some((p) => p.id === 100), `${d.uid}: navigation panel`);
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
  assert.deepEqual(TABS.map((t) => t.uid).sort(), ds.map((d) => d.uid).sort());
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
  assert.match(sql, /o\.phase in \('brief','build','review','fix','blocked'\)/);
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
    assert.equal(cpu.fieldConfig.defaults.thresholds.steps.at(-1).value, 15);
    assert.match(sqlOf(mem), /swarm_env_client_memory_mb/);
    assert.match(sqlOf(cpu), /swarm_env_client_cpu_pct/);
    assert.ok(ps.some((p) => /swarm_env_machine_free_mb/.test(sqlOf(p))), uid);
    const env = ps.find((p) => p.title.startsWith('Environment'));
    assert.match(sqlOf(env), /profile/);
  }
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
