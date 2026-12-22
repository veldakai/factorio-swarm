// Unit: the threats assessment, the look_threats tool over a fake map, and the reminder.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Memory } from '../../../rig/src/memory.ts';
import { assess, direction, type ThreatRead } from '../../../rig/src/threats.ts';
import { lookThreats, threatLines, threatsReminder, withThreatsReminder, REMEMBER_TICKS, REMIND_TICKS } from '../../src/threats-tool.ts';
import type { Hands } from '../../src/tools.ts';

const origin = { x: 0, y: 0 };
const read: ThreatRead = {
  nests: [{ x: 200, y: 0, worm: false }, { x: 220, y: 10, worm: true }, { x: 0, y: -300, worm: false }],
  own: [{ x: 0, y: 0, n: 6 }],
  polluted: [{ cx: 0, cy: 0, p: 500 }, { cx: 6, cy: 0, p: 3 }],
};

test('compass: y grows to the south', () => {
  assert.deepEqual([direction(origin, { x: 0, y: -1 }), direction(origin, { x: 1, y: 0 }), direction(origin, { x: -1, y: 1 })], ['north', 'east', 'south-west']);
});

test('nests group into bases; pollution is on, near or not', () => {
  const t = assess(read, origin);
  assert.deepEqual(t.bases.map((b) => [b.spawners, b.worms, b.direction, b.pollution, Math.round(b.distance)]),
    [[1, 1, 'east', 'on', 200], [1, 0, 'north', 'no', 300]]);
  assert.equal(assess({ ...read, polluted: [{ cx: 4, cy: 0, p: 1 }] }, origin).bases[0].pollution, 'near'); // 2 chunks off
  assert.equal(assess({ ...read, polluted: [{ cx: 3, cy: 0, p: 1 }] }, origin).bases[0].pollution, 'no'); // 3 chunks off
  const lines = threatLines(t, 320).join('\n');
  assert.match(lines, /Pollution reaches the nest at 210, 5 \(east\): attacks come\. Put 4 gun turrets with 10 firearm magazines each on the east side of the base at about 12, 0\./);
  assert.match(lines, /small nest at 210, 5 .* near enough to clear/);
  assert.match(threatLines(assess({ nests: [], own: [], polluted: [] }, origin), 320).join('\n'), /Nothing near/);
});

function fake(o: { fail?: boolean } = {}) {
  const calls: string[] = [];
  const st = { tick: 1000 };
  const bridge = {
    raw: async (op: { code: string }) => {
      if (op.code.includes('get_pollution')) { if (o.fail) return { ok: false, error: 'boom' }; calls.push('read'); return { ok: true, result: JSON.stringify({ ...read, nests: {} }) }; }
      return { ok: true, result: JSON.stringify(String(st.tick)) };
    },
  };
  const memory = new Memory();
  const looks = {
    memory, p: { bridge, name: 'bot' },
    map: async (area: unknown) => { calls.push('map'); return { ok: true, value: { rect: area } }; },
  };
  const hands = { looks, self: async () => ({ position: origin }), closeMap: async () => { calls.push('close'); return { ok: true }; } } as unknown as Hands;
  return { hands, calls, st, memory };
}

test('look_threats shows the map, reads, closes it, and remembers for some minutes', async () => {
  const f = fake();
  const a = await lookThreats.run(f.hands, {});
  assert.equal(a.ok, true);
  assert.deepEqual(f.calls.slice(0, 3), ['map', 'read', 'close']);
  f.calls.length = 0;
  f.st.tick += REMEMBER_TICKS;
  assert.equal((await lookThreats.run(f.hands, {})).remembered, true);
  assert.deepEqual(f.calls, []);
  f.st.tick += 1;
  assert.equal((await lookThreats.run(f.hands, {})).remembered, false);
});

test('a read that fails closes the map and says why', async () => {
  const f = fake({ fail: true });
  const r = await lookThreats.run(f.hands, {});
  assert.equal(r.ok, false);
  assert.match(String(r.reason), /boom/);
  assert.equal(f.calls.at(-1), 'close');
});

test('the reminder: at 5 burners with no look, or an old look; at most once per 10 minutes', async () => {
  const m = new Memory();
  const now = (tick: number) => ({ tick, wall: 0 });
  const burner = (i: number) => m.remember('placed', `stone-furnace@${i},0`, { name: 'stone-furnace', position: { x: i, y: 0 } }, now(0));
  for (let i = 0; i < 4; i++) burner(i);
  assert.equal(threatsReminder(m, now(10)), undefined);
  burner(4);
  assert.match(threatsReminder(m, now(10))!, /not looked/);
  assert.equal(threatsReminder(m, now(9 + REMIND_TICKS)), undefined);
  m.remember('threats', 'me', {}, now(100_000));
  assert.equal(threatsReminder(m, now(100_000 + REMIND_TICKS)), undefined);
  assert.match(threatsReminder(m, now(100_001 + REMIND_TICKS))!, /10 minutes old/);
  const step = withThreatsReminder(async () => ({ line: 'fuel', ran: true, ok: true }), m, async () => 999_999);
  assert.equal((await step())!.line, 'fuel');
});
