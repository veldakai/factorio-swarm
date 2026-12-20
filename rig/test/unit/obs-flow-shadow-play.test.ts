// Loader rows for the flow numbers, the Jev shadow log, play sessions and the map and seed-set columns; and the dashboard panels that read them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { evalRows, parseSpans, playSessionRow, shadowRows, traceRows } from '../../../obs/rows.ts';
import { readDashboards } from '../../../obs/check.ts';

const dash = (uid: string) => readDashboards().find((d) => d.uid === uid)! as unknown as { panels: any[]; templating: { list: any[] } };
const sqlOf = (p: any): string => (p.targets ?? []).map((x: any) => x.rawSql ?? x.expr).join('\n');
const ep = (startedAt: string, extra: Record<string, unknown> = {}) => JSON.stringify({ kind: 'episode', id: 'i' + startedAt, suite: 's', level: 'milestone', case: 'c', version: 1, verdict: 'pass', pass: true, startedAt, ...extra });

test('eval rows carry the map profile and seed-set version: the file fields win, else they follow the start time', () => {
  const [a] = evalRows(ep('2026-12-20T07:00:00Z'));
  assert.equal(a.map_profile, 'peaceful'); assert.equal(a.seed_set_version, 1);
  const [b] = evalRows(ep('2026-12-20T09:00:00Z'));
  assert.equal(b.map_profile, 'default'); assert.equal(b.seed_set_version, 2);
  const [c] = evalRows(ep('2026-12-20T09:00:00Z', { map: 'peaceful', seedSetVersion: 3 }));
  assert.equal(c.map_profile, 'peaceful'); assert.equal(c.seed_set_version, 3);
  assert.equal(evalRows(ep('2026-12-20T07:28:00Z'))[0].map_profile, 'peaceful'); // one second before the cut
  assert.equal(evalRows(ep('2026-12-20T07:28:01Z'))[0].map_profile, 'default'); // exactly at it
  assert.equal(evalRows(ep('2026-12-20T07:39:44Z'))[0].seed_set_version, 2);
  assert.equal(evalRows(ep('2026-12-20T07:39:43Z'))[0].seed_set_version, 1);
});

test('a flow span becomes a run_flow row with the run and agent of its resource', () => {
  const span = { traceId: 't1', spanId: 's1', parentSpanId: null, name: 'flow', startTimeUnixNano: '1797761025340000000', endTimeUnixNano: '1797761025340000000',
    attributes: { 'swarm.idle_share': 0.35, 'swarm.longest_stall_seconds': 41.9, 'swarm.filler_seconds': 84.5, 'swarm.run_seconds': 1114.9 }, resource: { 'swarm.run': 'r1', 'swarm.agent': 'a1' } };
  const r = traceRows(parseSpans(JSON.stringify(span))).run_flow;
  assert.equal(r.length, 1);
  assert.deepEqual([r[0].run, r[0].agent, r[0].idle_share, r[0].longest_stall_seconds, r[0].filler_seconds], ['r1', 'a1', 0.35, 41.9, 84.5]);
  assert.equal(traceRows(parseSpans(JSON.stringify({ ...span, name: 'step 1' }))).run_flow.length, 0);
});

test('shadow rows keep agreement and both latencies, never the question or the answers', () => {
  const line = JSON.stringify({ at: '2026-12-20T09:26:01.911Z', reflex: 'chat-line', version: 2, hash: 'h', input: { text: 'secret chat' }, primary: { model: 'p', ms: 883, answer: { a: 'x' }, confidence: 0.9 }, jev: { model: 'j', ms: 224, confidence: 0.8 }, agree: true, fields: { a: true } });
  const rows = shadowRows('ps1', line + '\nnot json\n' + JSON.stringify({ at: 'bad', reflex: 'x' }) + '\n' + JSON.stringify({ at: '2026-12-20T09:27:00Z', reflex: 'chat-line', primary: { ms: 5 }, jev: { ms: 7, error: 'timeout' }, agree: null }));
  assert.equal(rows.length, 2);
  assert.deepEqual([rows[0].agent, rows[0].agree, rows[0].primary_ms, rows[0].jev_ms], ['ps1', true, 883, 224]);
  assert.deepEqual([rows[1].agree, rows[1].jev_error], [null, 'timeout']);
  assert.doesNotMatch(JSON.stringify(rows), /secret chat/);
  assert.deepEqual(shadowRows('x', ''), []);
});

test('a play session row lists the humans online and whether the supervisor is alive', () => {
  const s = { name: 'play', server: { name: 'play' }, startedAt: '2026-12-20T09:00:00Z', agents: [{ name: 'mira' }, { name: 'kit' }], agentCap: 1, sessionCap: 3, humans: ['alex'], paused: false, capReached: false, team: true, jev: false };
  const r = playSessionRow(s, true, Date.parse('2026-12-20T09:05:00Z'))!;
  assert.deepEqual([r.agents, r.humans, r.alive, r.agent_cap, r.paused], ['mira,kit', 'alex', true, 1, false]);
  assert.equal(playSessionRow({} as never, true, 0), null);
  assert.equal(playSessionRow({ ...s, humans: [] }, false, 0)!.humans, '');
});

test('Live cards show the flow numbers, spend against the cap and the last chat heard; Live has the team and play panels', () => {
  const live = dash('swarm-live').panels;
  const by = (t: string) => live.find((p) => p.title === t);
  assert.match(sqlOf(by('Idle share')), /swarm_agent_idle_share/);
  assert.deepEqual(by('Idle share').fieldConfig.defaults.thresholds.steps.map((s: any) => [s.value, s.color]), [[null, 'green'], [0.25, 'orange'], [0.4, 'red']]);
  assert.match(sqlOf(by('Longest stall')), /swarm_agent_longest_stall_seconds/);
  assert.deepEqual(by('Longest stall').fieldConfig.defaults.thresholds.steps.at(-1), { value: 30, color: 'red' });
  assert.match(sqlOf(by('Filler steps, seconds')), /filler_steps_total[\s\S]*filler_seconds_total/);
  assert.match(sqlOf(by('Spend this hour, cap')), /increase\(swarm_agent_cost_usd_total[\s\S]*play_session/);
  assert.match(sqlOf(by('Last chat heard')), /swarm_kind="heard"/);
  assert.match(sqlOf(by('Human online')), /swarm\.play_session/);
  assert.match(sqlOf(live.find((p) => p.title.startsWith('Team:'))), /claim_refused[\s\S]*request_met/);
  assert.match(sqlOf(by('Board requests')), /request_open[\s\S]*request_met/);
});

test('Eval filters by map and seed-set version, defaults to the current ones, and the gate has the provisional idle share row', () => {
  const d = dash('swarm-eval');
  assert.deepEqual(d.templating.list.map((v) => v.name), ['mapprofile', 'setver']);
  assert.match(d.templating.list[0].query.rawSql, /order by o/); // 'default (current)' sorts first
  assert.match(d.templating.list[1].query.rawSql, /-v as o/); // the newest version sorts first
  const unfiltered = new Set(['Held-out gate runs', 'Gate uses per seed set', 'Evaluation spend (range)']);
  for (const p of d.panels.filter((p) => p.targets?.some((t: any) => /eval_episode|eval_case_latest/.test(t.rawSql ?? '')))) {
    const sql = sqlOf(p);
    if (unfiltered.has(p.title) || p.title === 'Held-out gate runs') assert.doesNotMatch(sql, /\$mapprofile/, p.title);
    else assert.match(sql, /like '\$mapprofile'.*like '\$setver'/, p.title);
  }
  const gate = sqlOf(d.panels.find((p) => p.title.startsWith('Where we stand')));
  assert.match(gate, /'idle share \(stage 1\)', 'median at most 25% \(provisional\)'/);
  const cost = sqlOf(d.panels.find((p) => p.title === 'Cost and model calls per episode'));
  assert.match(cost, /idle_pct[\s\S]*longest_stall_s/);
  assert.match(cost, /git_commit as commit/);
});

test('Agents has the flow bars and the Jev shadow panels, with no data text', () => {
  const ps = dash('swarm-agents').panels;
  assert.match(sqlOf(ps.find((p) => p.title.startsWith('Idle share by agent'))), /swarm_agent_idle_share/);
  assert.match(sqlOf(ps.find((p) => p.title.startsWith('Longest stall by agent'))), /swarm_agent_longest_stall_seconds/);
  assert.match(sqlOf(ps.find((p) => p.title === 'Filler by agent')), /filler_steps_total[\s\S]*filler_seconds_total/);
  const ag = ps.find((p) => p.title === 'Jev shadow: agreement');
  assert.match(sqlOf(ag), /swarm\.shadow_ask/);
  assert.equal(ag.fieldConfig.defaults.noValue, 'no data');
  assert.match(sqlOf(ps.find((p) => p.title === 'Jev shadow: median latency')), /percentile_cont\(0\.5\)[\s\S]*jev_ms/);
});
