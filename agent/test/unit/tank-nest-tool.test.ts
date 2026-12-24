// tank_nest as a model calls it: what the dry run says, that the kills go to the team's records and the block to the next call, how a
// waiting chat line and a new order reach the routine, and that the tank's record follows it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { endingSoon } from '../../../rig/src/cancel.ts';
import { Memory } from '../../../rig/src/memory.ts';
import type { TankNestOptions, TankNestResult } from '../../../rig/src/routines/tank-nest.ts';
import { callTool } from '../../src/loop.ts';
import { tankNestTool } from '../../src/tank-nest-tool.ts';
import { defaultTools } from '../../src/tools.ts';

const nests = [{ x: 100, y: 0, worm: false }, { x: 104, y: 0, worm: true }];
function hands(moved: unknown[] = []) {
  const memory = new Memory(), shown: unknown[] = [];
  const raw = async (r: { code: string }) => {
    const json = (v: unknown) => ({ ok: true, result: JSON.stringify(v) });
    if (r.code.includes('riding_state')) return json({ tick: 9, name: 'tank', position: { x: 40, y: 0 }, orientation: 0, speed: 0, health: 2000, max: 2000, fuel: 5, gas: 0, wheel: 1 });
    if (r.code.includes('polluted')) return json({ nests, own: {}, polluted: {}, turrets: {} });
    return json([true, true]);
  };
  const p = { bridge: { raw }, name: 't', closeMap: async () => { shown.push('closed'); } };
  const looks = { p, memory, map: async (box: unknown) => { shown.push(box); return { ok: true, value: { rect: box } }; }, changed: () => {} };
  const h = { ...p, looks, self: async () => ({ position: { x: 0, y: 0 }, inventory: [], health: 250 }), cars: { owns: () => true, moved: (...a: unknown[]) => moved.push(a), underWay: () => {}, where: () => [], gone: (...a: unknown[]) => moved.push(['gone', ...a]) } };
  return { h: h as never, memory, shown };
}
const ran = (o: Partial<TankNestResult>): TankNestResult => ({ ok: true, cleared: false, left: [], killed: [], ...o });

test('it is in the default set, says its limits, and a call may last as long as the routine and the way back', () => {
  const t = defaultTools().get('tank_nest')!;
  assert.match(t.description, /at most 30 spawners and worms together/);
  assert.match(t.description, /up to 8: 50 cannon-shell, 800 piercing-rounds-magazine, 20 gun-turret, 30 repair-pack; up to 14: .*1000 .*20 gun-turret.*; up to 30: 50 cannon-shell, 1300 piercing-rounds-magazine, 40 gun-turret, 50 repair-pack/);
  assert.equal(t.deadlineSeconds!({ dry_run: false }), 960);
  assert.equal(t.deadlineSeconds!({ dry_run: true }), 60);
  assert.ok(t.ownAlarm);
});

test('the map is opened on the nest and closed again; the dry run counts what is left and says how old the sight is', async () => {
  const { h, shown } = hands();
  const r = await tankNestTool(undefined, undefined, async (_p, o) => { const l = await o.look(); assert.equal(o.dryRun, true); return ran({ dry_run: true, left: l.nests }); }).run(h, { x: 100, y: 0, dry_run: true });
  assert.deepEqual([r.ok, r.spawners_left, r.worms_left, r.left, r.sight], [true, 1, 1, undefined, undefined], JSON.stringify(r));
  assert.deepEqual(shown[0], { left_top: { x: -100, y: -200 }, right_bottom: { x: 300, y: 200 } });
  assert.equal(shown.at(-1), 'closed');
});

test('a call that broke off: its block is kept for the next one near there, and given up once the nest is cleared', async () => {
  const { h, memory } = hands(), block = { centre: { x: 40, y: 0 }, front: { x: 1, y: 0 }, spots: [{ x: 40, y: 4 }], wait: { x: 53, y: 0 } }, seen: TankNestOptions[] = [];
  const tool = (r: Partial<TankNestResult>) => tankNestTool(undefined, undefined, async (_p, o) => { seen.push(o); return ran(r); });
  await tool({ ok: false, reason: 'out of time', left: nests, standing: block }).run(h, { x: 100, y: 0, dry_run: false });
  await tool({ ok: false }).run(h, { x: 900, y: 0, dry_run: false });
  await tool({ cleared: true, killed: nests }).run(h, { x: 100, y: 0, dry_run: false });
  await tool({}).run(h, { x: 100, y: 0, dry_run: false });
  assert.deepEqual(seen.map((o) => o.again), [undefined, undefined, block, undefined]);
  assert.equal(memory.recall('tank_nest', 'block', { tick: 0, wall: 0 }), undefined);
});

test('a new order does not cut it: the routine is asked to end at its safe place, and its own answer comes back', async () => {
  let asked = false;
  const t = { ...tankNestTool(undefined, undefined, async (_p, o) => { for (let i = 0; i < 60 && !asked; i++) { await new Promise((r) => setTimeout(r, 50)); asked = await o.ask!(); } return ran({ ok: false, reason: 'back between the turrets' }); }), watch: undefined };
  const r = await callTool(t, hands().h, { x: 100, y: 0, dry_run: false }, { limitMs: 10_000, ordered: async () => 'o1: come home' } as never);
  assert.deepEqual([asked, r.why, r.result.reason], [true, undefined, 'back between the turrets'], JSON.stringify(r));
});

test('a chat line and a new order are asked for by the routine; the tank is recorded where it stands, or gone', async () => {
  const moved: unknown[] = [], { h } = hands(moved), asked: boolean[] = [];
  const once = (chat: boolean, lost = false) => tankNestTool(async () => chat, undefined, async (_p, o) => { o.boarded!({ x: 1, y: 2 }); asked.push(await o.ask!()); return ran(lost ? { ok: false, tank_health: 'destroyed' } : {}); });
  await once(true).run(h, { x: 100, y: 0, dry_run: false });
  await once(false).run(h, { x: 100, y: 0, dry_run: false });
  await endingSoon(() => true, () => once(false).run(h, { x: 100, y: 0, dry_run: false }));
  assert.deepEqual(asked, [true, false, true]);
  assert.deepEqual((moved[0] as unknown[]).slice(0, 4), ['tank', { x: 1, y: 2 }, { x: 40, y: 0 }, true]);
});
