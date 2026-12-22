// Unit: ready() with the real Player over a fake client whose key presses take effect some ticks late, as after a join.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Player, INPUT_LAG_TICKS, INPUT_PROBES } from '../../src/player.ts';
import { KEYS } from '../../src/keys.ts';

type Req = Record<string, any>;
/** lag(n): ticks the n-th alt-mode press takes. importOpen: the Import string window covers the game until Escape. */
function fake(lag: (n: number) => number, o: { alt?: boolean; importOpen?: boolean } = {}) {
  const st = { tick: 100, alt: !!o.alt, importOpen: !!o.importOpen, presses: 0 };
  const keys: string[] = [];
  const bridge = { raw: async (r: Req) => {
    if (r.op === 'lua') {
      if (r.code.includes('show_entity_info')) return { ok: true, result: JSON.stringify({ on: st.alt }) };
      if (r.code.includes('tostring(game.tick)')) return { ok: true, result: String(st.tick) };
      return { ok: true, result: JSON.stringify({ name: 't', position: { x: 0, y: 0 }, tick: st.tick, health: 250, reach: { build: 10 }, render_mode: 'game', opened: 'none', cursor: '\0' }) };
    }
    if (r.op === 'gui') return { ok: true, widgets: st.importOpen ? [['15ImportStringGui', 800, 400, 800, 500, 1, 0, -1]] : [] };
    for (const s of r.op === 'seq' ? r.steps : [r]) {
      if (s.op !== 'key' || !s.down) continue;
      keys.push(s.key);
      if (s.key === KEYS['toggle-menu']) st.importOpen = false;
      if (s.key === KEYS['show-info']) { st.alt = !st.alt; st.tick += lag(++st.presses); }
    }
    return { ok: true };
  }, close() {} };
  const p = new Player(bridge as any, 't');
  p.window = { w: 1280, h: 720, pxPerPt: 2 };
  return { p, st, keys };
}

test('late input after a join: ready() waits until presses show at normal speed, then turns alt mode on', async () => {
  const f = fake((n) => (n <= 4 ? 35 : 5));
  const r = await f.p.ready();
  assert.equal(r.ok, true);
  assert.ok(f.st.presses >= 4 + INPUT_PROBES, String(f.st.presses));
  assert.equal(f.st.alt, true);
});

test('a press that takes exactly INPUT_LAG_TICKS is normal speed', async () => {
  const f = fake(() => INPUT_LAG_TICKS);
  assert.equal((await f.p.ready()).ok, true);
});

test('input that stays one tick too slow: ready() gives up within its bound, says the lag, and leaves alt mode as it was', async () => {
  const f = fake(() => INPUT_LAG_TICKS + 1);
  f.p.altMode = false;
  const r = await f.p.ready(5000);
  assert.equal(r.ok, false);
  assert.match(!r.ok ? r.reason : '', new RegExp(`late after 5 s \\(last key press ${INPUT_LAG_TICKS + 1} ticks`));
  assert.ok(r.waitedMs < 8000, String(r.waitedMs));
  assert.equal(f.st.alt, false);
});

test('the Import string window left open is closed with Escape before the probe', async () => {
  const f = fake(() => 5, { importOpen: true });
  const r = await f.p.ready();
  assert.equal(r.ok, true);
  assert.equal(f.st.importOpen, false);
  assert.equal(f.keys[0], KEYS['toggle-menu']);
});
