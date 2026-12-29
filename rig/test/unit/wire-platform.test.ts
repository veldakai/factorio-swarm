// wire on a platform: the remote view is opened and left, the platform's surface is read, the hub is an end, a wrong name is refused.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inputStop } from '../../src/cancel.ts';
import { wireThings, type WireHands, type WireOptions } from '../../src/routines/wire.ts';

const THINGS = [{ name: 'inserter', x: -4.5, y: 3.5 }, { name: 'space-platform-hub', x: 0, y: 0 }];
const O: WireOptions = { from: { name: 'inserter', position: { x: -4.5, y: 3.5 } }, to: { name: 'space-platform-hub', position: { x: 0, y: 0 } }, platform: 'one' };

/** Ground and platform, a mouse that selects what lies under it, and clicks that open windows or draw the wire. */
function fake(o: { sends?: boolean; alarm?: 'removed' | 'stuck' } = {}) {
  const state = { surface: 'nauvis', opened: 0, hand: '', wired: false, sends: o.sends ?? true, health: 300 };
  const seen: string[] = [];
  let at = { x: 0, y: 0 }, ends = 0, window: (typeof THINGS)[number] | null = null;
  const under = () => (state.surface === 'platform-1' ? THINGS.find((t) => Math.hypot(640 + t.x * 16 - at.x, 360 + t.y * 16 - at.y) < 2) : undefined);
  // The hub's window: the circuit panel with a block of two ticks and the output block, "read contents" first.
  const tick = (i: number, parent: number, y: number) => ['ControlCheckBox', 100, y, 20, 10, 2, i, parent];
  const widgets = [['agui::Window', 0, 0, 500, 500, 1, 0, -1], tick(1, 0, 100), tick(2, 0, 120), ['agui::Frame', 0, 150, 200, 200, 2, 3, 0], tick(4, 3, 200), tick(5, 3, 220), tick(6, 3, 240)];
  const end = (t: (typeof THINGS)[number], type: string) => ({ x: t.x, y: t.y, type, wires: { red: state.wired ? ['other'] : [], green: [] } });
  const reply = (lua: string): unknown => {
    if (lua.includes('physical_position')) return { health: state.health, now: 0, alerts: [] };
    if (lua.includes('space_platform_state')) return { here: 'nauvis', list: [{ index: 1, name: 'one', location: 'nauvis', state: 'waiting_at_station', hub: true }] };
    if (lua.includes('q.surface.name')) return { name: 'platform-1' };
    if (lua.includes('tileGhosts')) return { surface: state.surface, hub: { x: 0, y: 0 } };
    if (lua.includes('get_wire_connector')) {
      seen.push('wire read on ' + state.surface);
      if (state.surface !== 'platform-1') return { wired: false };
      return { from: end(THINGS[0], 'inserter'), to: end(THINGS[1], 'space-platform-hub'), wired: state.wired, reach: true, distance: 5.7, longest: 9, switchable: true, sends: state.sends, hand: state.hand };
    }
    if (lua.includes('show_entity_info')) return { hand: state.hand, x: under()?.x ?? 99, y: under()?.y ?? 99, alt: false };
    if (lua.includes('cursor_ghost')) return { surface: state.surface, zoom: 0.5, opened: state.opened, selected: under()?.name, at: under() && { x: under()!.x, y: under()!.y }, tick: 1 };
    return [];
  };
  const h = {
    name: 'a', window: { w: 1280, h: 720, pxPerPt: 1 },
    bridge: { raw: async (q: { op?: string; code?: string }) => (q.op === 'gui' ? { ok: true, widgets } : { ok: true, result: JSON.stringify(reply(q.code ?? '')) }) },
    openMap: async () => { state.surface = 'platform-1'; seen.push('view opened'); return { ok: true }; },
    closeMap: async () => { state.surface = 'nauvis'; seen.push('view closed'); return { ok: true }; },
    closeGui: async () => ({ ok: true }), clearCursor: async () => ({ ok: true }), releaseAll: async () => {}, zoom: async () => ({ ok: true }),
    view: async () => ({ position: { x: 0, y: 0 }, zoom: 0.5, density: 2 }),
    toScreen: (p: { x: number; y: number }) => ({ x: 640 + p.x * 16, y: 360 + p.y * 16 }),
    moveMouse: async (p: typeof at) => { at = p; },
    seq: async () => { state.hand = 'red-wire'; },
    tap: async (key: string) => { if (key === 'toggle-menu') { state.opened = 0; window = null; } if (key === 'clear-cursor') state.hand = ''; },
    click: async (p: typeof at) => {
      // The box of "read contents": the first tick of the output block.
      if (window && p.x === 110 && p.y === 205) { state.sends = true; seen.push('ticked'); return; }
      at = p;
      if (state.hand) { if (++ends % 2 === 0 && !(o.alarm === 'stuck' && state.wired)) state.wired = !state.wired; return; }
      // The window opened for the condition: the body is hit meanwhile, and the stopped call's next input throws as the Player's does.
      if (o.alarm && state.wired && state.health === 300) {
        state.health = 100;
        await new Promise((r) => setTimeout(r, 800));
        throw inputStop();
      }
      window = under() ?? null;
      state.opened = window ? 1 : 0;
    },
    opened: async () => window && { name: window.name, position: { x: window.x, y: window.y } },
    until: async <T>(read: () => Promise<T>, ok: (v: T) => boolean) => { const value = await read(); return { held: ok(value), value }; },
  };
  return { h: h as unknown as WireHands, state, seen };
}

test('with a platform its view is opened, its surface read, the hub taken as an end and the view left', async () => {
  const f = fake();
  const r = await wireThings(f.h, undefined, O);
  assert.deepEqual([r.ok, r.wire, r.platform], [true, 'added', 'one'], r.reason);
  assert.deepEqual([f.state.wired, f.state.surface, f.state.hand, f.state.opened], [true, 'nauvis', '', 0]);
  assert.deepEqual([...new Set(f.seen)], ['view closed', 'view opened', 'wire read on platform-1']);
  assert.equal(f.seen.at(-1), 'view closed');
});

test('a hub that does not read its contents gets the tick in its window', async () => {
  const f = fake({ sends: false });
  const r = await wireThings(f.h, undefined, O);
  assert.equal(r.ok, true, r.reason);
  assert.ok(f.seen.includes('ticked'));
  assert.match(r.note!, /ticked now/);
});

test('an unknown platform is refused with the names there are, and nothing is wired', async () => {
  const f = fake();
  const r = await wireThings(f.h, undefined, { ...O, platform: 'two' });
  assert.deepEqual([r.ok, r.reason, f.state.wired, f.state.surface], [false, 'name one platform: one', false, 'nauvis']);
});

test('a hub given as the from end gets the tick too', async () => {
  const f = fake({ sends: false });
  const r = await wireThings(f.h, undefined, { ...O, from: O.to, to: O.from });
  assert.equal(r.ok, true, r.reason);
  assert.ok(f.seen.includes('ticked'));
  assert.match(r.note!, /ticked now/);
});

test('an alarm after the wire is laid says what was left: the wire and the condition that is not set', async () => {
  for (const [alarm, wire] of [['stuck', 'the wire of this call is still there'], ['removed', 'no wire was left']] as const) {
    const f = fake({ alarm });
    const r = await wireThings(f.h, undefined, { ...O, condition: { item: 'iron-plate', comparator: '>', count: 400 } });
    assert.deepEqual([r.ok, r.interrupted, f.state.wired], [false, 'alarm', alarm === 'stuck'], r.reason);
    assert.match(r.reason!, /your character is in danger/);
    assert.ok(r.reason!.includes(wire) && r.reason!.includes('the condition asked for is not set'), r.reason);
  }
});
