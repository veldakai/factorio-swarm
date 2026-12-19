// Unit tests for the dashboard files and the check helpers. No podman, no Grafana.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readDashboards, dashboardQueries, substitute } from '../../../obs/check.ts';
import { navProblems, TABS } from '../../../obs/nav.ts';
import { parseObsArgs } from '../../src/obs.ts';

const KNOWN = new Set(['postgres', 'prometheus', 'loki', 'tempo', '-- Grafana --']);

test('every dashboard has a stable uid, the swarm tag, a refresh and the navigation row', () => {
  const ds = readDashboards();
  assert.deepEqual(ds.map((d) => d.uid).sort(), ['swarm-agents', 'swarm-cost', 'swarm-flow', 'swarm-home', 'swarm-item', 'swarm-matrix']);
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
