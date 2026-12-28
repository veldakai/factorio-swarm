// Unit: the base_layout tool: what it hands to the routine, wrong input, and that its playbook is short, loadable and names what exists.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BOARD_TOOLS } from '../../src/board-tools.ts';
import { baseTool } from '../../src/base-tool.ts';
import { Board } from '../../src/board.ts';
import { guardHands } from '../../src/hands-guard.ts';
import { Ownership } from '../../src/ownership.ts';
import { fakeHands } from './helpers.ts';
import { loadCharter } from '../../src/goals.ts';
import { loadPlaybook } from '../../src/playbooks.ts';
import { defaultTools } from '../../src/tools.ts';
import { baseNames, readBase, type Base } from '../../../rig/src/routines/base-plan.ts';

const hands = (surface = 'vulcanus') => { const stale: string[] = []; return { stale, h: { self: async () => ({ surface: 'nauvis', body_surface: surface }), looks: { changed: (k: string) => stale.push(k), memory: { invalidate: (k: string) => stale.push(k) } } } as any }; };
const EMPTY = { layout: '', stage: '', group: '', x: 0, y: 0, find: false, dry_run: true };

test('the tool hands on what was typed; empty is not given; only a build makes old looks stale', async () => {
  const got: any[] = [], t = baseTool(undefined, (async (_h: unknown, o: any) => { got.push(o); return { ok: true, seconds: 0 }; }) as any), { h, stale } = hands();
  await t.run(h, EMPTY);
  await t.run(h, { ...EMPTY, group: ' iron ', stage: 'C', x: 10, y: -4, find: true, dry_run: false });
  assert.deepEqual(stale, []);
  await t.run(h, { ...EMPTY, group: 'iron', dry_run: false });
  assert.deepEqual(got.map(({ base, ...o }) => [base.name, o]), [
    ['vulcanus-first', { stage: '', group: '', find: false, dryRun: true }],
    ['vulcanus-first', { stage: 'C', group: 'iron', at: { x: 10, y: -4 }, find: true, dryRun: false }],
    ['vulcanus-first', { stage: '', group: 'iron', find: false, dryRun: false }],
  ]);
  assert.deepEqual(stale, ['inventory', 'around', 'at', 'byhand']);
});

test('an unknown layout and a place that is no number are refused; without dry_run false nothing is built', async () => {
  const got: any[] = [], t = baseTool(undefined, (async (_h: unknown, o: any) => { got.push(o); return { ok: true, seconds: 0 }; }) as any), { h } = hands();
  assert.match(String((await t.run(h, { ...EMPTY, layout: 'castle' })).reason), /no base is called "castle"; there is: /);
  assert.match(String((await t.run(h, { ...EMPTY, x: 'left' })).reason), /must be numbers/);
  assert.equal(got.length, 0);
  await t.run(h, { ...EMPTY, group: 'iron', dry_run: undefined });
  assert.equal(got[0].dryRun, true);
});

test('an empty layout is the base of the planet the body stands on; with none for it the names are listed and nothing runs', async () => {
  const got: any[] = [], t = baseTool(undefined, (async (_h: unknown, o: any) => { got.push(o.base.name); return { ok: true, seconds: 0 }; }) as any);
  assert.match(String((await t.run(hands('aquilo').h, EMPTY)).reason), /no ready base exists for aquilo; .*vulcanus-first \(vulcanus\)/);
  const dead = { ...hands().h, self: async () => { throw new Error('no character'); } };
  assert.match(String((await t.run(dead, EMPTY)).reason), /could not read which planet you stand on.*vulcanus-first/);
  assert.deepEqual(got, []);
  await t.run(dead, { ...EMPTY, layout: 'vulcanus-first' });
  assert.deepEqual(got, ['vulcanus-first']);
});

test('claimOn only asks: owner and reason of a claim, with the board file, its events and the refusal counts as they were', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claimon-'));
  try {
    const board = new Board(dir);
    await board.claimArea('a2', { x1: 0, y1: 0, x2: 10, y2: 10 }, 'copper line');
    const f = fakeHands(), h = guardHands(f.hands, { board, agent: 'a1', own: new Ownership(dir, 'a1'), mode: 'norm' });
    const files = () => fs.readdirSync(dir).sort().map((n) => [n, fs.readFileSync(path.join(dir, n), 'utf8').trim().split('\n').map((l) => JSON.parse(l))]), before = files();
    const hit = await h.claimOn!([{ x1: 20, y1: 0, x2: 22, y2: 2 }, { x1: 9, y1: 9, x2: 12, y2: 12 }]);
    assert.equal(hit!.owner, 'a2');
    assert.match(hit!.reason, /claimed by a2 for "copper line"/);
    assert.equal(await h.claimOn!([{ x1: 20, y1: 0, x2: 22, y2: 2 }]), undefined);
    assert.deepEqual(files(), before);
    assert.deepEqual([h.spots!.count(), h.touches!().refusals, board.violations('a1'), f.calls], [0, 0, 0, []]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('registered with every field required, the reason too, and a deadline above the routine\'s own time', () => {
  const t = defaultTools().get('base_layout')!;
  assert.deepEqual([...(t.input_schema.required as string[])].sort(), Object.keys(t.input_schema.properties).sort());
  assert.ok('reason' in t.input_schema.properties);
  assert.ok(t.deadlineSeconds!({} as any)! > 200);
  for (const n of baseNames()) assert.ok(JSON.stringify(t.input_schema).includes(n), n);
});

test('the playbook is short, names groups and fields that exist, and the starter charter lets agents load it', () => {
  const p = loadPlaybook('vulcanus-base'), b = readBase('vulcanus-first') as Base;
  assert.ok(p.body.split('\n').length + 6 <= 62); // stage D has a checklist, one row for each step
  const named = [...p.body.matchAll(/`([a-z][a-z0-9_-]*)`/g)].map((m) => m[1]!), reg = defaultTools();
  const known = new Set([...b.stages.flatMap((s) => s.groups.map((g) => g.name)), ...reg.specs().map((s) => s.name), ...BOARD_TOOLS, ...Object.keys(baseTool(undefined).input_schema.properties), ...Object.keys(reg.get('route_belt')!.input_schema.properties), 'next', 'lines', 'choice', 'cargo']);
  assert.deepEqual(named.filter((n) => !known.has(n)), []);
  // Stage D: how its belts are laid, where its place is looked for, what to do about lost power and a wrong fluid.
  for (const n of ['join', 'undergrounds', 'end_direction', 'fix_power']) assert.ok(named.includes(n), n);
  assert.match(p.body, /`chem-power` with x, y on the west side of the block/);
  assert.match(p.body, /in a wrong pipe: `mine` that pipe and everything it filled/);
  assert.ok(loadCharter('starter-base-60').playbooks!.includes('vulcanus-base'));
});
