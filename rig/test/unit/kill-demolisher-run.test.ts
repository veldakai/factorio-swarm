// Unit: kill_demolisher as a whole against a fake Vulcanus on a clock of its own: when it looks for the demolisher, what an order, a chat line and a
// hurt body do to it, what stands after an earlier call, and where the body is when the call returns.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { endingSoon } from '../../src/cancel.ts';
import { KEYS, MOUSE } from '../../src/keys.ts';
import { killDemolisher, legsTo, type KillHands, type KillOptions, type KillResult } from '../../src/routines/kill-demolisher.ts';
import { Memory } from '../../src/memory.ts';
import { L_LAVA, type Land } from '../../src/routines/base-plan.ts';
import { ROUNDS, TURRET } from '../../src/routines/demolisher-plan.ts';

type Pos = { x: number; y: number };
const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
const later = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const FOES = { 'small-demolisher': { health: 30000, heals: 2400, resists: 0.5 }, 'medium-demolisher': { health: 100000, heals: 7800, resists: 0.5 } };
/** The area of the demolisher: x 0 to 127, y -96 to 95. */
const inArea = (p: Pos) => p.x >= 0 && p.x < 128 && p.y >= -96 && p.y < 96;
const AREA = [0, 1, 2, 3].flatMap((x) => [-3, -2, -1, 0, 1, 2].map((y) => [x, y]));
const AT = { x: 40, y: 0 };

/** The hands and the bridge over it. Every wait is on the mocked clock. */
class Fake {
  name = 'kit';
  at: Pos = { x: -60, y: 0 };
  health: number | null = 1;
  living = true;
  /** The area of another demolisher. */
  extra: number[][] = [];
  /** Takes no more rounds. */
  jammed: (t: Pos & { rounds: number }) => boolean = () => false;
  bag = new Map<string, number>([[TURRET, 100], [ROUNDS, 900], ['pipe', 4]]);
  cursor: { name: string; count: number } | null = null;
  turrets: (Pos & { rounds: number })[] = [];
  baits: (Pos & { name: string })[] = [];
  /** Where the demolisher is; far off in its area at the start. */
  foe: Pos = { x: 120, y: 90 };
  foeName = 'small-demolisher'; foeHealth = 1;
  mouse: Pos = { x: 0, y: 0 };
  log: { what: string; t: number; at: Pos; health: number | null }[] = [];
  on: (what: string) => void = () => {};
  /** Healing a second. */
  heals = 0.02;
  bridge = { raw: async ({ code }: { code: string }) => ({ ok: true, result: JSON.stringify(this.lua(code)) }) };
  looks = { map: async (box: unknown) => ({ ok: true, value: { rect: box } }), memory: new Memory() };
  /** Only its tail is on visible ground. */
  tail = false;
  /** Whether a turret comes up; and the free slots of the bag. */
  stays: (t: Pos) => boolean = () => false;
  free = 20;
  async freeSlots() { return this.free; }

  walks: { from: Pos; to: Pos }[] = [];
  did(what: string) { this.log.push({ what, t: Date.now(), at: { ...this.at }, health: this.health }); this.on(what); }
  times(what: string) { return this.log.filter((l) => l.what === what).length; }
  lua(code: string): unknown {
    const a = JSON.parse(/\[==\[(.*?)\]==\]/s.exec(code)![1]!);
    if (code.includes('table_to_json(place)')) return { surface: 'vulcanus' };
    if (code.includes('get_ammo_damage_modifier')) return { damage: 8, magazine: 10, cooldown: 6, bullets: 0.8, turret: 0.8, speed: 0.8, foes: FOES };
    if (code.includes('dark = dark')) return { surface: 'vulcanus', areas: [...(this.living ? [AREA] : []), ...(this.extra.length ? [this.extra] : [])], dark: [] };
    if (code.includes('health_ratio')) {
      this.log.push({ what: 'look', t: Date.now(), at: { ...this.at }, health: this.health });
      return { units: this.living ? [{ name: this.foeName, ...(this.tail && /health = head and /.test(code) ? {} : { health: this.foeHealth }), ...(this.tail ? {} : { head: this.foe }), parts: [[this.foe.x, this.foe.y]] }] : [], at: this.at, health: this.health,
        turrets: a.box ? this.turrets.filter((t) => t.x >= a.box.left_top.x && t.x <= a.box.right_bottom.x && t.y >= a.box.left_top.y && t.y <= a.box.right_bottom.y).map((t) => ({ x: t.x, y: t.y, empty: !t.rounds })) : [] };
    }
    if (code.includes('rows = rows, ore = ore')) {
      const lie = this.baits.map((b) => String([Math.floor(b.x), Math.floor(b.y)]));
      const under = new Set(this.turrets.flatMap((t) => [[t.x - 1, t.y - 1], [t.x, t.y - 1], [t.x - 1, t.y], [t.x, t.y]].map(String)));
      const rows = Array.from({ length: a.h }, (_, j) => Array.from({ length: a.w }, (_, i) => { const x = a.x + i, y = a.y + j; return under.has(`${x},${y}`) || lie.includes(`${x},${y}`) ? '4' : this.living && inArea({ x, y }) ? 'g' : '0'; }).join(''));
      return { rows, ore: Array.from({ length: a.h }, () => '`'.repeat(a.w)), ores: [], wells: [], rocks: [], own: [...this.turrets.map((t) => ({ name: TURRET, x: t.x, y: t.y })), ...this.baits].filter((e) => a.own.includes(e.name)) };
    }
    const t = this.under();
    return t ? { name: TURRET, position: { x: t.x, y: t.y }, ammo: t.rounds ? [{ name: ROUNDS, count: t.rounds }] : [] } : {};
  }
  under() { return this.turrets.find((t) => Math.abs(t.x - this.mouse.x) <= 1 && Math.abs(t.y - this.mouse.y) <= 1); }

  async self() { return { tick: 1, position: { ...this.at }, surface: 'vulcanus', render_mode: 'chart', scale: 1, cursor: this.cursor && { ...this.cursor }, inventory: [...this.bag].map(([name, count]) => ({ name, count })) }; }
  /** As in the game: 13 tiles to each side and 7 up and down, until the wheel is turned. */
  zoomAt = 1.5;
  get px() { return 32 * this.zoomAt; }
  async view() { return { zoom: this.zoomAt }; }
  zoomed = false;
  async zoom(notches: number) { this.zoomed = true; this.zoomAt *= Math.exp(0.099 * notches); await later(250); return { ok: true, zoom: this.zoomAt, render_mode: 'game' }; }
  async guiRects() { return []; }
  toScreen(p: Pos) { return { x: (p.x - this.at.x) * this.px, y: (p.y - this.at.y) * this.px }; }
  onScreen(p: Pos) { return Math.abs(p.x) < 640 && Math.abs(p.y) < 360; }
  async closeMap() {}
  async closeGui() {}
  async releaseAll() {}
  async clearCursor() { if (this.cursor) { this.add(this.cursor.name, this.cursor.count); this.cursor = null; } return { ok: true }; }
  add(name: string, n: number) { this.bag.set(name, (this.bag.get(name) ?? 0) + n); }
  async pickItem(name: string) {
    await this.clearCursor();
    const n = this.bag.get(name) ?? 0;
    if (!n) return { ok: false, reason: 'not in inventory' };
    this.bag.delete(name);
    this.cursor = { name, count: n };
    await later(300);
    return { ok: true, count: n };
  }
  spend() { if (this.cursor && !--this.cursor.count) this.cursor = null; }
  async seq(steps: any[]) {
    for (const s of steps) {
      if (s.op === 'wait') await later(s.ms);
      else if (s.op === 'mouse_move') this.mouse = { x: s.x / this.px + this.at.x, y: s.y / this.px + this.at.y };
      else if (s.op === 'key' && s.down && s.key === KEYS['drop-cursor']) { const t = this.under(); if (t && dist(t, this.at) <= 10 && !this.jammed(t) && this.cursor?.name === ROUNDS) { t.rounds++; this.spend(); this.did('round'); } }
      else if (s.op === 'mouse_button' && s.down && s.button === MOUSE.right) {
        const t = this.under();
        if (t && this.stays(t)) this.did('refused');
        else if (t && dist(t, this.at) <= 10) { this.turrets.splice(this.turrets.indexOf(t), 1); this.add(TURRET, 1); if (t.rounds) this.add(ROUNDS, t.rounds); this.did('picked'); }
      } else if (s.op === 'mouse_button' && s.down && this.cursor && dist(this.mouse, this.at) <= 10) {
        if (this.cursor.name !== TURRET && this.baits.some((b) => dist(b, this.mouse) < 0.6)) continue; // something stands there
        const name = this.cursor.name, p = { x: Math.round(this.mouse.x * 2) / 2, y: Math.round(this.mouse.y * 2) / 2 };
        this.spend();
        if (name === TURRET) { this.turrets.push({ ...p, rounds: 0 }); this.did('put'); } else { this.baits.push({ name, ...p }); this.did('bait'); }
      }
    }
  }
  async nearby(r: number, o: { center: Pos; names?: string[] }) {
    return [...this.turrets.map((t) => ({ name: TURRET, x: t.x, y: t.y })), ...this.baits].filter((e) => dist(e, o.center) <= r && (!o.names || o.names.includes(e.name)))
      .map((e) => ({ name: e.name, type: 'container', position: { x: e.x, y: e.y }, minable: true }));
  }
  async pickUpEntity(e: { name: string; position: Pos }) { this.baits = this.baits.filter((b) => dist(b, e.position) > 0.1); this.turrets = this.turrets.filter((b) => dist(b, e.position) > 0.1); this.add(e.name, 1); return { ok: true }; }
  async until(read: () => Promise<unknown>, pred: (v: any) => boolean, ms = 2000, every = 50) {
    for (const end = Date.now() + ms; ;) { const value = await read(); if (pred(value)) return { held: true, value }; if (Date.now() > end) return { held: false, value }; await later(every); }
  }
  async walkTo(to: Pos, tolerance = 0.5) {
    this.walks.push({ from: { ...this.at }, to: { ...to } });
    while (dist(this.at, to) > tolerance) {
      const d = dist(this.at, to), step = Math.min(0.9, d);
      this.at = { x: this.at.x + (to.x - this.at.x) * step / d, y: this.at.y + (to.y - this.at.y) * step / d };
      await later(100);
    }
    this.did('walked');
    return { ok: true };
  }
}

let clock = 1_000_000; // goes on from call to call
/** Runs a call on the mocked clock. each: what the world does by itself, ten times a second. */
async function run(w: Fake, o: Partial<KillOptions> & { wanted?: () => boolean; each?: () => void } = {}): Promise<KillResult & { told: string[]; notes: string[] }> {
  const { wanted, each, ...rest } = o, told: string[] = [], notes: string[] = [];
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: clock });
  try {
    let r: KillResult | undefined, failed: unknown;
    endingSoon(() => wanted?.() ?? false, () => killDemolisher(w as unknown as KillHands, { at: AT, dryRun: false, note: (l) => notes.push(l),
      put: async (p) => { told.push(`put ${p.x},${p.y}`); }, took: async (p) => { told.push(`took ${p.x},${p.y}`); }, ...rest })).then((x) => { r = x; }, (e) => { failed = e; });
    for (let t = 0; !r && !failed && t < 1_200_000; t += 10) {
      await new Promise((go) => setImmediate(go));
      if (t % 100 === 0) { if (w.health !== null) w.health = Math.min(1, w.health + w.heals / 10); each?.(); }
      mock.timers.tick(10);
    }
    if (failed) throw failed;
    assert.ok(r, 'it did not come back');
    return { ...r, told, notes };
  } finally { clock = Date.now(); mock.timers.reset(); }
}
/** Its fight: so long after the body went back from the bait it is killed, with so many turrets lost; for 2 s before that it is hurt. */
const baited = (w: Fake) => w.baits.length > 0 || w.turrets.some(inArea);
const killedAfter = (w: Fake, ms: number, lost = 0) => { let from = 0; return () => { if (baited(w) && !inArea(w.at) && dist(w.at, { x: 0, y: 0 }) > 38) from ||= Date.now(); if (from && Date.now() - from > ms - 2000) w.foeHealth = 0.5; if (from && w.living && Date.now() - from > ms) { w.turrets.splice(0, lost); w.living = false; w.did('killed'); } }; };
const safe = (w: Fake, r: KillResult) => {
  const b = r.block!.bait;
  assert.ok(!inArea(w.at) && dist(w.at, b) >= 44, `the body is at ${JSON.stringify(w.at)}: ${JSON.stringify(r)}`);
  assert.ok(dist(r.you_stand_at!, w.at) < 1, JSON.stringify(r));
};

test('the whole of it: a hundred turrets go down loaded, it is killed, all is back in the bag and the body stands off', async () => {
  const w = new Fake(), r = await run(w, { each: killedAfter(w, 30_000, 20) });
  assert.equal(r.killed, true, JSON.stringify(r));
  assert.deepEqual([r.turrets_placed, r.turrets_lost, r.turrets_back, w.turrets.length, w.baits.length, r.magazines_used], [100, 20, 80, 0, 0, 160]);
  safe(w, r);
});

test('an order during the baiting: the baits go in, then the body walks back and is told that they lie there', async () => {
  const w = new Fake(), r = await run(w, { wanted: () => w.baits.length > 0 });
  assert.equal(r.interrupted, 'takeover', JSON.stringify(r));
  assert.ok(w.times('bait') >= 1);
  assert.match(r.reason!, /100 of your turrets stand at .* a bait lies in its area/);
  safe(w, r);
});

test('a first bait that lies there is told although the last one could not be put down', async () => {
  const w = new Fake(), seq = w.seq.bind(w);
  w.seq = async (s) => { if (w.baits.length && s.some((x: any) => x.op === 'mouse_button' && x.button === MOUSE.left)) return; await seq(s); };
  const r = await run(w);
  assert.match(r.reason!, /could not be put down/);
  assert.match(r.reason!, /a bait lies in its area/);
  safe(w, r);
});

test('an order while it builds ends it off the block, and the next call goes on with what stands', async () => {
  const w = new Fake(), r = await run(w, { wanted: () => w.turrets.length >= 30 });
  assert.equal(r.interrupted, 'takeover', JSON.stringify(r));
  assert.ok(w.turrets.length < 60 && !w.baits.length, String(w.turrets.length));
  assert.doesNotMatch(r.reason!, /bait/);
  safe(w, r);
  const again = await run(w, { each: killedAfter(w, 10_000) });
  assert.equal(again.killed, true, JSON.stringify(again));
  assert.equal(again.turrets_back, 100);
});

test('it looks for the demolisher every 5 turrets, while it puts them down and while it loads them, and goes back when it is near', async () => {
  for (const what of ['put', 'round']) {
    const w = new Fake();
    let near = 0, left = 0;
    w.on = (e) => { if (e === what && !near && w.times(what) === (what === 'put' ? 1 : 3)) { near = w.log.length; w.foe = { x: 20, y: 0 }; } };
    const r = await run(w, { wanted: () => near > 0 && w.at.x < -40 && (left ||= w.log.length) > 0 });
    const since = w.log.slice(near, left || undefined);
    assert.ok(near && left, JSON.stringify(r));
    assert.ok(since.filter((l) => l.what === 'put').length < 5, `${since.filter((l) => l.what === 'put').length} more turrets`);
    assert.ok(since.filter((l) => l.what === 'round').length <= 5 * 8, `${since.filter((l) => l.what === 'round').length} more rounds`);
    safe(w, r);
  }
});

test('no bait is put down while it is near, and with none down it is not told as drawn', async () => {
  const w = new Fake();
  const r = await run(w, { each: () => { if (w.turrets.length === 100 && w.turrets.every((t) => t.rounds >= 8)) w.foe = { x: 20, y: 0 }; } });
  assert.equal(w.times('bait'), 0);
  assert.match(r.reason!, /stays near/);
  safe(w, r);
});

test('hurt below 70 % while picking up: it goes back, rests until it is well and then picks up the rest; at 70 % it goes on', async () => {
  for (const to of [0.69, 0.7]) {
    const w = new Fake();
    w.heals = 0;
    w.on = (e) => { if (e === 'picked' && w.times('picked') === 10) w.health = to; if (e === 'walked' && w.at.x < -40 && w.health! < 0.7) w.heals = 0.02; };
    const r = await run(w, { each: killedAfter(w, 10_000) });
    const picks = w.log.filter((l) => l.what === 'picked'), rested = w.log.some((l) => l.what === 'look' && l.at.x < -40 && l.health! >= 0.9 && l.t > picks[9]!.t && l.t < picks[10]!.t);
    assert.equal(rested, to < 0.7, String(to));
    assert.ok(picks.every((p) => p.health! >= 0.7 || p === picks[9]), 'it picked up while hurt');
    assert.deepEqual([r.killed, r.turrets_back, w.turrets.length], [true, 100, 0], JSON.stringify(r));
  }
});

/** A block as an earlier call left it, with so many rounds in each turret. */
async function standing(rounds: number): Promise<Fake> {
  const w = new Fake();
  await run(w, { wanted: () => w.turrets.length >= 100 && w.turrets.every((t) => t.rounds >= 8) });
  assert.equal(w.turrets.length, 100);
  for (const t of w.turrets) t.rounds = rounds;
  // another process: nothing of the first call is remembered
  const fresh = Object.assign(new Fake(), { turrets: w.turrets, at: { x: -60, y: 0 } });
  fresh.bag.set(TURRET, 0);
  return fresh;
}

test('turrets that stand with one magazine are filled up before a bait goes in, and are told to the board', async () => {
  const w = await standing(1);
  let least = 0;
  w.on = (e) => { if (e === 'bait') least ||= Math.min(...w.turrets.map((t) => t.rounds)); };
  const r = await run(w, { each: killedAfter(w, 10_000) });
  assert.equal(least, 8, JSON.stringify(r));
  assert.equal(r.killed, true);
  assert.equal(r.magazines_used, 0); // the fake turrets fire none: what stood in them from before is no use of this call
  assert.equal(new Set(r.told.filter((l) => l.startsWith('put'))).size, 100);
  assert.equal(r.told.filter((l) => l.startsWith('took')).length, 100);
});

test('only turrets with their rounds count as ready: too few of them, and it is not drawn', async () => {
  const w = await standing(1);
  w.bag.set(ROUNDS, 7 * 79); // fills 79, 80 are needed
  const r = await run(w);
  assert.equal(w.times('bait'), 0);
  assert.match(r.reason!, /only 79 turrets with 8 magazines stand .* no piercing-rounds-magazine is left/);
  safe(w, r);
  const jam = new Fake();
  jam.jammed = (t) => t.y <= -10 && t.rounds > 0;
  const j = await run(jam);
  assert.ok(jam.turrets.length >= 80 && jam.bag.get(ROUNDS)! > 0, `${jam.turrets.length} turrets, ${jam.bag.get(ROUNDS)} rounds`);
  assert.match(j.reason!, /only \d+ turrets with 8 magazines stand/);
  assert.equal(jam.times('bait'), 0);
  const enough = await standing(1);
  enough.bag.set(ROUNDS, 7 * 80);
  assert.equal((await run(enough, { each: killedAfter(enough, 10_000) })).killed, true);
});

test('a chat line and an order after the kill do not end the picking up', async () => {
  const w = new Fake(), r = await run(w, { chat: async () => !w.living, wanted: () => !w.living, each: killedAfter(w, 10_000) });
  assert.equal(r.interrupted, undefined, JSON.stringify(r));
  assert.deepEqual([r.killed, r.turrets_back, w.turrets.length], [true, 100, 0]);
});

test('what a call left standing after the kill is picked up by the next one, in the same process and in another', async () => {
  for (const other of [false, true]) {
    let w = new Fake();
    // the time of the first call ends while it picks up
    const r = await run(w, { maxSeconds: 420, each: killedAfter(w, 90_000), took: async () => { await later(4000); } });
    assert.ok(r.killed && w.turrets.length > 5, `${w.turrets.length} stand; ${JSON.stringify(r)}`);
    assert.match(r.next!, /call again/);
    safe(w, r);
    const stands = w.turrets.length;
    if (other) w = Object.assign(new Fake(), { turrets: w.turrets, bag: w.bag, at: w.at, living: false });
    else w.extra = [[-1, 1]]; // some stand near to another area: on the map alone they could be a block against that one
    const dry = await run(w, { dryRun: true });
    assert.match(dry.next!, new RegExp(`${stands} gun turrets of a fight`), JSON.stringify(dry));
    assert.equal(w.turrets.length, stands);
    const next = await run(w, { chat: async () => true });
    assert.deepEqual([next.ok, next.turrets_back, w.turrets.length], [true, stands, 0], JSON.stringify(next));
    assert.equal(next.told.filter((l) => l.startsWith('put')).length, stands);
    assert.match((await run(w)).reason!, other ? /no living demolisher/ : /lies in no striped area/);
  }
});

test('a medium one is refused once it is seen: nothing is built and the body walks out of its area', async () => {
  const w = new Fake();
  w.foeName = 'medium-demolisher';
  const lua = w.lua.bind(w);
  w.lua = (code) => { const r = lua(code) as any; if (code.includes('health_ratio') && !inArea(w.at)) r.units = []; return r; }; // seen from inside only
  const r = await run(w);
  assert.match(r.reason!, /not started: it is a medium-demolisher/);
  assert.ok(w.log.some((l) => inArea(l.at)));
  assert.equal(w.times('put'), 0);
  safe(w, r);
});

test('after the kill the body stays off until the ash has burnt out', async () => {
  const w = new Fake();
  await run(w, { each: killedAfter(w, 10_000) });
  const kill = w.log.find((l) => l.what === 'killed')!, first = w.log.find((l) => l.t > kill.t && dist(l.at, { x: 0, y: 0 }) < 35)!;
  assert.ok(first.t - kill.t >= 15_000, `${first.t - kill.t} ms`);
});

/** After the first gesture or walk for which when() is true the body has this health; it heals only where it waits. */
function hurtOnce(w: Fake, when: () => boolean, to: number | null = 0.3) {
  const seq = w.seq.bind(w);
  let hit = 0;
  const strike = () => { if (!hit && when()) { hit = w.log.length; w.health = to; } };
  w.heals = 0;
  w.seq = async (s) => { await seq(s); strike(); };
  w.on = (e) => { if (e === 'walked') strike(); if (e === 'walked' && w.at.x < -40) w.heals = 0.02; };
  return () => hit;
}

test('hurt below 70 % while it puts turrets down, loads them or baits: it goes back, rests until it is well, and then finishes', async () => {
  const cases: [string, (w: Fake) => boolean][] = [
    ['put', (w) => w.times('put') >= 20], ['round', (w) => w.times('round') >= 20 * 8 + 1], ['bait', (w) => w.times('bait') === 1], ['before the bait', (w) => w.times('round') === 800],
    ['on the way to the bait', (w) => w.times('round') === 800 && inArea(w.at)]];
  for (const [what, when] of cases) {
    const w = new Fake(), hit = hurtOnce(w, () => when(w)), kill = killedAfter(w, 10_000), r = await run(w, { each: () => { if (w.times('bait') >= 4) kill(); } });
    assert.ok(hit(), what);
    const acts = w.log.filter((l) => ['put', 'round', 'bait'].includes(l.what)), after = w.log.slice(hit()), next = after.findIndex((l) => ['put', 'round', 'bait'].includes(l.what));
    assert.deepEqual(acts.filter((l) => l.health! < 0.7), [], `${what}: it went on while hurt`);
    assert.ok(!after.some((l) => l.what === 'walked' && inArea(l.at) && l.health! < 0.7), `${what}: it walked into the area while hurt`);
    assert.ok(next > 0 && after.slice(0, next).some((l) => l.at.x < -40 && l.health! >= 0.9), `${what}: it did not rest until it was well`);
    assert.deepEqual([r.killed, r.turrets_back, w.turrets.length], [true, 100, 0], `${what}: ${JSON.stringify(r)}`);
  }
});

test('the demolisher that is shot dead while the body rests between two baits ends the baiting', async () => {
  const w = new Fake(), hit = hurtOnce(w, () => w.times('bait') === 1), r = await run(w, { each: killedAfter(w, 10_000) });
  assert.ok(hit());
  assert.deepEqual([r.killed, w.times('bait'), r.turrets_back], [true, 1, 100], JSON.stringify(r));
});

test('a body that dies while it builds or while it rests ends the call', async () => {
  for (const to of [null, 0.3]) {
    const w = new Fake(), hit = hurtOnce(w, () => w.times('put') >= 20, to);
    let rested = 0;
    const r = await run(w, { each: () => { if (hit() && w.at.x < -40 && ++rested === 50) w.health = null; } });
    assert.match(r.reason!, /^you died; \d+ of \d+ turrets stand/, JSON.stringify(r));
    assert.ok(!w.log.slice(hit()).some((l) => ['put', 'round', 'bait'].includes(l.what)));
  }
});

test('full turrets count with an empty bag, in another process, also when some of them are not full', async () => {
  for (const poor of [0, 20]) {
    const w = await standing(8);
    w.bag.delete(ROUNDS);
    for (const t of w.turrets.slice(0, poor)) t.rounds = 4;
    const r = await run(w, { each: killedAfter(w, 10_000) });
    assert.equal(r.killed, true, `${poor}: ${JSON.stringify(r)}`);
  }
  const few = await standing(8);
  few.bag.delete(ROUNDS);
  for (const t of few.turrets.slice(0, 21)) t.rounds = 4;
  assert.match((await run(few)).reason!, /only 79 turrets with 8 magazines stand/);
});

test('no bait item in the bag: one turret is kept back as bait; when that leaves too few, a bait is named and nothing is built', async () => {
  const w = new Fake();
  w.bag.delete('pipe');
  const r = await run(w, { each: killedAfter(w, 10_000) });
  assert.deepEqual([r.killed, r.turrets_placed, r.turrets_lost, r.turrets_back, w.turrets.length], [true, 99, 0, 100, 0], JSON.stringify(r));
  for (const [turrets, starts] of [[80, false], [81, true]] as const) for (const dryRun of [true, false]) {
    const few = new Fake();
    few.bag.delete('pipe');
    few.bag.set(TURRET, turrets);
    const f = await run(few, { dryRun, each: killedAfter(few, 10_000) });
    assert.equal(!!f.missing?.some((m) => /wooden-chest as bait/.test(m)), !starts, JSON.stringify(f));
    if (dryRun) assert.match(f.next!, starts ? /^enough to start/ : /^get what is missing first: at least 1 wooden-chest as bait/);
    else if (starts) assert.equal(f.killed, true, JSON.stringify(f));
    else assert.match(f.reason!, /^not started, you lack at least 1 wooden-chest as bait/);
    if (!starts) assert.equal(few.times('put'), 0);
  }
});

test('the bait of an earlier call in this process lies there: the next call needs no other and waits on', async () => {
  for (const item of ['pipe', TURRET]) {
    const w = new Fake();
    w.bag.delete('pipe');
    if (item === 'pipe') w.bag.set('pipe', 1);
    const first = await run(w, { wanted: () => baited(w) && w.at.x < -40 });
    assert.equal(first.interrupted, 'takeover', JSON.stringify(first));
    const had = w.turrets.length;
    w.log = [];
    const r = await run(w, { each: killedAfter(w, 60_000) }); // after it has looked at every turret
    assert.equal(r.killed, true, `${item}: ${JSON.stringify(r)}`);
    assert.equal(w.times('bait') + w.times('put'), 0, item);
    assert.deepEqual([w.turrets.length, w.baits.length, r.turrets_back, r.turrets_lost], [0, 0, had, 0], item);
  }
});

test('the dry run names the rounds of empty turrets that stand, and what is needed at least beside what is wished for', async () => {
  const w = await standing(0);
  w.bag.delete(ROUNDS);
  const r = await run(w, { dryRun: true });
  assert.deepEqual(r.missing, [`800 ${ROUNDS}`], JSON.stringify(r));
  assert.match(r.next!, /^get what is missing first: at least 640 piercing/);
  const some = new Fake();
  some.bag.set(TURRET, 80);
  some.bag.set(ROUNDS, 640);
  const s = await run(some, { dryRun: true });
  assert.deepEqual(s.missing, ['20 gun-turret', `160 ${ROUNDS}`]);
  assert.match(s.next!, /^enough to start, fewer than wished for: call with dry_run false.* Needed at least: 80 turrets that stand and a bait, with 8 magazines in each .* Wished for: 100 turrets and 800 magazines, for that you lack 20 gun-turret and 160 piercing-rounds-magazine/);
  some.bag.set(TURRET, 79);
  assert.match((await run(some, { dryRun: true })).next!, /^get what is missing first: at least 1 gun-turret\./);
});

test('not come in time: a safe distance is told only from 45 tiles on, else how near it is', async () => {
  for (const [off, says] of [[20, /only 20 tiles from you/], [44, /only 44 tiles from you/], [45, /at a safe distance/]] as const) {
    const w = new Fake();
    let from = 0;
    const r = await run(w, { maxSeconds: 420, each: () => { if (!baited(w) || w.at.x > -40) return; from ||= Date.now(); if (Date.now() - from < 20_000) return; w.at = { x: Math.round(w.at.x), y: Math.round(w.at.y) }; w.foe = { x: w.at.x, y: w.at.y + off }; } });
    assert.match(r.reason!, /it has not come yet/, JSON.stringify(r));
    assert.match(r.reason!, says);
    if (off < 45) assert.doesNotMatch(r.reason!, /safe distance/);
  }
});

test('while it waits for the fight a body that is hurt, or has the demolisher near, walks farther off', async () => {
  for (const what of ['hurt', 'near', 'nothing']) {
    const w = new Fake();
    let from = 0, far = 0;
    const bait = { x: 0, y: 0 };
    const kill = killedAfter(w, 60_000);
    await run(w, { each: () => {
      if (baited(w) && w.at.x < -40) from ||= Date.now();
      if (from && w.living && Date.now() - from > 5000) {
        if (Date.now() - from < 6000) { if (what === 'hurt') w.health = 0.85; if (what === 'near') w.foe = { x: w.at.x, y: w.at.y + 34 }; }
        far = Math.max(far, dist(w.at, bait));
      }
      kill();
    } });
    assert.equal(far > 80, what !== 'nothing', `${what}: ${far}`);
  }
});

test('a lost fight: the body walks 95 tiles off although it is unhurt and the demolisher is not near it', async () => {
  const w = new Fake();
  let from = 0;
  const r = await run(w, { each: () => { if (baited(w) && w.at.x < -40) from ||= Date.now(); if (from && Date.now() - from > 5000) w.turrets = []; } });
  assert.match(r.reason!, /the fight is lost/, JSON.stringify(r));
  assert.equal(r.lowest_health, 100);
  assert.ok(dist(w.at, r.block!.bait) > 90, JSON.stringify(r));
});

test('nothing goes down or is loaded for 30 s: the body walks back and the reason names what was in the way', async () => {
  const cases: [RegExp, (w: Fake) => void][] = [
    [/click: \d+ clicks near .* put no turret down/, (w) => { const seq = w.seq.bind(w); w.seq = async (s) => { if (w.cursor?.name === TURRET) { for (const x of s) if (x.op === 'wait') await later(x.ms); } else await seq(s); }; }],
    [/walk: no way to .*: a cliff/, (w) => { const walk = w.walkTo.bind(w); (w as any).walkTo = async (to: Pos, t: number) => { if (to.x > -30) { await later(16_000); return { ok: false, reason: 'a cliff' }; } return walk(to, t); }; }],
    [/hand: gun-turret: layout mismatch/, (w) => { w.pickItem = async () => { await later(3000); return { ok: false, reason: 'layout mismatch' }; }; }],  ];
  for (const [says, spoil] of cases) {
    const w = new Fake();
    spoil(w);
    const r = await run(w);
    assert.match(r.reason!, /^nothing went down or was loaded for \d+ s, 0 turrets stand/, JSON.stringify(r));
    assert.match(r.reason!, says);
    assert.ok(r.seconds >= 30 && r.seconds < 80, String(r.seconds));
    assert.match(r.next!, /call again/);
    safe(w, r);
  }
});

/** Its size is seen from inside the area only, and only when() says so. */
const hidden = (w: Fake, when: () => boolean = () => true) => { const lua = w.lua.bind(w); w.lua = (code) => { const r = lua(code) as any; if (code.includes('health_ratio') && !(inArea(w.at) && when())) r.units = []; return r; }; };

test('at 20 % health it takes no step into the area, neither to search nor to bait, until it is at 90 %', async () => {
  for (const search of [true, false]) {
    const w = new Fake();
    let first: number | undefined;
    if (search) hidden(w);
    w.health = 0.2;
    const kill = killedAfter(w, 10_000), r = await run(w, { each: () => { if (inArea(w.at)) first ??= w.health!; if (w.times('put') >= 100) kill(); } });
    assert.ok(first! >= 0.9, `${search}: ${first}`);
    assert.deepEqual([r.lowest_health, r.killed], [20, true], JSON.stringify(r));
  }
});

test('10 % a second from the first step into the area, on the search or on the way to the first bait: it turns back in time, rests and then does it', async () => {
  for (const search of [true, false]) {
    const w = new Fake();
    let burnt = false, was = false;
    if (search) hidden(w, () => burnt);
    w.heals = 0;
    const kill = killedAfter(w, 10_000), r = await run(w, { each: () => {
      if (!burnt && inArea(w.at)) { was = true; w.health = w.health === null || w.health <= 0.01 ? null : w.health - 0.01; }
      if (was && !inArea(w.at)) { burnt = true; if (w.at.x < -40) w.heals = 0.02; }
      if (w.times('put') >= 100) kill();
    } });
    assert.ok(was && r.lowest_health! > 10 && r.lowest_health! < 70, `${search}: ${JSON.stringify(r)}`);
    assert.deepEqual([r.killed, r.turrets_back, w.turrets.length], [true, 100, 0], `${search}: ${JSON.stringify(r)}`);
  }
});

test('into the area and to the turrets it walks at most 10 tiles without a look at its health', async () => {
  const w = new Fake();
  let seen = false;
  hidden(w, () => (seen ||= w.at.x > 40));
  const r = await run(w, { each: killedAfter(w, 10_000) });
  assert.equal(r.killed, true, JSON.stringify(r));
  const there = w.walks.filter(({ to }) => to.x > -30); // back to where it waits is one walk
  assert.ok(there.length > 30 && there.some(({ to }) => inArea(to)));
  assert.deepEqual(there.filter(({ from, to }) => dist(from, to) > 10.01).map((x) => JSON.stringify(x)), []);
});

test('a way in legs leads round lava and round the turrets that stand', () => {
  // 60 x 40 tiles, a river of lava at x 30 with a ford at y 36 and 37, a row of turrets before the target
  const rows = Array.from({ length: 40 }, (_, y) => Array.from({ length: 60 }, (_, x) => (x >= 30 && x < 33 && y !== 36 && y !== 37 ? L_LAVA : 0))).flat();
  const land = { x: 0, y: 0, w: 60, h: 40, cells: Uint8Array.from(rows), ore: new Uint8Array(2400), ores: [], wells: [], rocks: [] } satisfies Land;
  const turrets = Array.from({ length: 10 }, (_, i) => ({ x: 45, y: 1 + 2 * i })), to = { x: 50.5, y: 5.5 }, next = legsTo(land, turrets, to);
  let me = { x: 5.5, y: 5.5 }, legs = 0;
  for (; dist(me, to) > 0.1 && legs < 30; legs++) {
    const p = next(me);
    assert.ok(dist(p, me) <= 10.01, JSON.stringify([me, p]));
    for (let i = 0; i <= 20; i++) { const q = { x: me.x + (p.x - me.x) * i / 20, y: me.y + (p.y - me.y) * i / 20 }; assert.ok(!(q.x >= 30 && q.x < 33 && (q.y < 36 || q.y >= 38)) && !turrets.some((t) => Math.abs(t.x - q.x) < 1 && Math.abs(t.y - q.y) < 1), JSON.stringify([me, p])); }
    me = p;
  }
  assert.ok(legs < 16, String(legs));
});

test('full turrets and those the bag can load are what counts at the start: 98 full, one empty and no magazines begin, 79 full do not', async () => {
  const w = await standing(8);
  w.bag.delete(ROUNDS);
  w.turrets.pop();
  w.turrets[0]!.rounds = 0;
  const r = await run(w, { each: killedAfter(w, 10_000) });
  assert.equal(r.killed, true, JSON.stringify(r));
  for (const [full, rounds, starts] of [[79, 0, false], [79, 7, false], [79, 8, true], [80, 0, true]] as const) {
    const few = await standing(8);
    few.turrets.splice(0, 20 - (full === 80 ? 1 : 0));
    if (full === 79) few.turrets[0]!.rounds = 0;
    assert.deepEqual([few.turrets.length, few.turrets.filter((t) => t.rounds).length], [80 + (full === 80 ? 1 : 0), full + (full === 80 ? 1 : 0)]);
    few.bag.set(ROUNDS, rounds);
    const f = await run(few, { each: killedAfter(few, 10_000) });
    assert.equal(f.killed, starts || undefined, `${full}, ${rounds}: ${JSON.stringify(f)}`);
    if (!starts) assert.match(f.reason!, new RegExp(`^not started, you lack at least ${8 - rounds} piercing`));
  }
});

test('a bait of an earlier call that is eaten while it builds does not count: the turret kept back goes in', async () => {
  const w = new Fake();
  w.bag.set('pipe', 1);
  await run(w, { wanted: () => baited(w) && w.at.x < -40 });
  assert.deepEqual([w.baits.length, w.turrets.length], [1, 100]);
  w.turrets.pop();
  w.bag.set(TURRET, 1);
  for (const t of w.turrets) t.rounds = 7;
  w.log = [];
  w.on = (e) => { if (e === 'round' && w.times('round') === 30) w.baits = []; };
  const r = await run(w, { each: () => { if (w.times('round') > 30) kill(); } }), bait = w.log.find((l) => l.what === 'put');
  function kill() { slain ??= killedAfter(w, 10_000); slain(); }
  assert.ok(bait && inArea({ x: bait.at.x + 4, y: bait.at.y }), JSON.stringify(r));
  assert.deepEqual([r.killed, r.turrets_back, w.turrets.length], [true, 100, 0], JSON.stringify(r));
});
let slain: (() => void) | undefined;

test('what a teammate put there is no bait and stays: a bait of its own goes in, and only that is picked up', async () => {
  for (const late of [false, true]) {
    const w = new Fake(), theirs = [{ name: 'small-electric-pole', x: 3.5, y: -1.5 }, { name: 'transport-belt', x: 6.5, y: -1.5 }, { name: 'pipe', x: 3.5, y: 2.5 }];
    w.bag.set('pipe', 1);
    if (!late) w.baits.push(...theirs);
    w.on = (e) => { if (late && e === 'round' && w.times('round') === 800) w.baits.push(...theirs); };
    let own = 0;
    const kill = killedAfter(w, 10_000), r = await run(w, { each: () => { own = Math.max(own, w.baits.length); if (w.times('bait')) kill(); } });
    assert.deepEqual([r.killed, w.times('bait'), own], [true, 1, 4], `${late}: ${JSON.stringify(r)}`);
    assert.deepEqual(w.baits, theirs);
  }
});

test('the demolisher comes near on the way to the bait and leaves after 25 s: the bait goes in in the same call; when it stays, it is the reason', async () => {
  for (const stays of [false, true]) {
    const w = new Fake();
    w.bag.set('pipe', 1);
    let from = 0;
    // 50 tiles from the block, so near only to a body that goes in
    const kill = killedAfter(w, 10_000), r = await run(w, { each: () => { if (!from && inArea(w.at)) { from = Date.now(); w.foe = { x: 50, y: 0 }; } if (from && !stays && Date.now() - from > 25_000) w.foe = { x: 120, y: 90 }; kill(); } });
    assert.ok(from);
    assert.equal(w.times('bait'), stays ? 0 : 1, JSON.stringify(r));
    if (stays) assert.match(r.reason!, /^the demolisher stays near .* no bait was put down/); else assert.equal(r.killed, true, JSON.stringify(r));
    safe(w, r);
  }
});

test('killed on the way to a bait, with no turret lost and no fight seen: it is told as killed and all turrets come back', async () => {
  const w = new Fake(), r = await run(w, { each: () => { if (inArea(w.at)) w.living = false; } });
  assert.deepEqual([r.killed, r.turrets_lost, r.turrets_back, w.turrets.length, w.baits.length, r.fight_seconds], [true, 0, 100, 0, 0, undefined], JSON.stringify(r));
  safe(w, r);
});

test('nothing goes down for 30 s with enough loaded turrets and some still to place: it goes on to the bait', async () => {
  const w = new Fake(), walk = w.walkTo.bind(w), full = () => w.turrets.filter((t) => t.rounds >= 8).length;
  let shut = true;
  w.walkTo = (async (to: Pos, t: number) => { if (shut && full() >= 80 && to.x > -30) { await later(16_000); return { ok: false, reason: 'a cliff' }; } return walk(to, t); }) as any;
  const lua = w.lua.bind(w);
  w.lua = (code) => { if (code.includes('rows = rows, ore = ore') && full() >= 80) shut = false; return lua(code); }; // the land is read again: on to the bait
  const r = await run(w, { each: killedAfter(w, 10_000) });
  assert.ok(r.turrets_placed! >= 80 && r.turrets_placed! < 100, String(r.turrets_placed));
  assert.deepEqual([r.killed, r.turrets_back, w.turrets.length], [true, r.turrets_placed, 0], JSON.stringify(r));
});

test('the demolisher stays near before a turret stands: the call waits for it and goes on when it leaves; when it stays, it is the reason', async () => {
  for (const stays of [false, true]) {
    const w = new Fake(), walk = w.walkTo.bind(w), kill = killedAfter(w, 10_000);
    const t0 = clock;
    (w as any).walkTo = async (to: Pos, t: number) => { const r = await walk(to, t); if (stays || Date.now() - t0 < 100_000) w.foe = { x: -20, y: w.at.y }; return r; };
    const r = await run(w, { each: () => { if (!stays && Date.now() - t0 > 100_000 && w.living) w.foe = { x: 120, y: 90 }; kill(); } });
    if (!stays) { assert.equal(r.killed, true, JSON.stringify(r)); continue; }
    assert.match(r.reason!, /only 0 turrets with 8 magazines stand .* The last obstacle: demolisher: \d+ tiles from the block or from you\. Call again/);
    safe(w, r);
  }
});

test('a repeat call goes on where the last one ended: turrets it saw full are not looked at again, the bait goes in at once', async () => {
  const w = new Fake(), first = await run(w, { each: () => { if (w.times('round') === 800) w.foe = { x: 20, y: 0 }; } });
  assert.match(first.reason!, /stays near .* Call again/, JSON.stringify(first));
  assert.deepEqual([w.turrets.length, w.baits.length], [100, 0]);
  w.foe = { x: 120, y: 90 };
  w.log = [];
  const r = await run(w, { each: killedAfter(w, 10_000) });
  assert.ok(!r.notes.some((l) => /looked at/.test(l)) && r.build_seconds! < 5, JSON.stringify(r));
  assert.deepEqual([r.killed, w.times('round'), r.turrets_back], [true, 0, 100], JSON.stringify(r));
});

test('no way leads between 95 full turrets of another process: they are looked at from behind the block and count', async () => {
  const w = await standing(8), walk = w.walkTo.bind(w), lua = w.lua.bind(w);
  w.turrets.splice(60, 5);
  w.bag.set(TURRET, 4);
  let looked = false;
  w.lua = (code) => { if (code.includes('rows = rows, ore = ore') && w.zoomed) looked = true; return lua(code); }; // the land is read again: on to the bait
  w.walkTo = (async (to: Pos, t: number) => { if (!looked && w.turrets.some((q) => dist(q, to) < 3)) { await later(16_000); return { ok: false, reason: 'stuck' }; } return walk(to, t); }) as any;
  const r = await run(w, { each: killedAfter(w, 10_000) });
  assert.ok(r.notes.some((l) => /looked at 9\d of 95 turrets that stand, 9\d are full/.test(l)), JSON.stringify(r));
  assert.equal(r.killed, true, JSON.stringify(r));
  assert.ok(Math.abs(w.zoomAt - 1.5) < 0.01, 'the view is as it was');
});

test('every bait is eaten and it does not come: new ones go in, in the same call', async () => {
  const w = new Fake();
  w.bag.set('pipe', 8);
  let from = 0, eaten = false;
  const kill = killedAfter(w, 10_000), r = await run(w, { each: () => { if (!eaten && w.times('bait') >= 4 && w.at.x < -40) { from ||= Date.now(); if (Date.now() - from > 20_000) { w.baits = []; eaten = true; } } if (eaten) kill(); } });
  assert.ok(eaten && r.notes.some((l) => /every bait is eaten/.test(l)), JSON.stringify(r));
  assert.deepEqual([r.killed, r.turrets_back, w.times('bait') > 4], [true, 100, true], JSON.stringify(r));
});

test('it is shot at, takes ten turrets, goes off and heals: the rest is filled up again and a bait goes in, in the same call', async () => {
  const w = new Fake();
  w.bag.set('pipe', 9);
  w.bag.set(ROUNDS, 1500);
  let from = 0, over = false, least = 0;
  w.on = (e) => { if (e === 'bait' && over) least ||= Math.min(...w.turrets.map((t) => t.rounds)); };
  const kill = killedAfter(w, 10_000), r = await run(w, { each: () => {
    if (over) { if (least) kill(); return; }
    if (w.times('bait') < 4 || w.at.x > -40) return;
    from ||= Date.now();
    if (Date.now() - from > 5000 && w.foeHealth === 1) { w.foeHealth = 0.6; w.turrets.splice(0, 10); w.baits = []; for (const t of w.turrets) t.rounds = 5; }
    if (Date.now() - from > 9000) { w.foeHealth = 1; over = true; }
  } });
  assert.equal(least, 8, JSON.stringify(r));
  assert.deepEqual([r.killed, r.turrets_placed, r.turrets_lost, r.turrets_back], [true, 100, 10, 90], JSON.stringify(r));
});

test('baits all gone and none left in the bag: it says so and what to get', async () => {
  const w = await standing(8);
  w.bag.delete('pipe');
  w.bag.set(TURRET, 1);
  w.on = (e) => { if (e === 'put' && baited(w)) w.on = () => {}; };
  let from = 0;
  const r = await run(w, { each: () => { if (baited(w) && w.at.x < -40) { from ||= Date.now(); if (Date.now() - from > 5000) w.turrets = w.turrets.filter((t) => !inArea(t)); } } });
  assert.match(r.reason!, /no bait lies in its area and none is left in the bag/, JSON.stringify(r));
  safe(w, r);
});

test('no long walk leads back from the bait: the body goes out in short legs and does not wait beside the bait', async () => {
  const w = new Fake(), walk = w.walkTo.bind(w);
  w.walkTo = (async (to: Pos, t: number) => { if (inArea(w.at) && dist(w.at, to) > 10.5) { await later(100); return { ok: false, reason: 'pinned' }; } return walk(to, t); }) as any;
  let near = 0;
  const kill = killedAfter(w, 10_000), r = await run(w, { each: () => { if (w.times('bait') >= 4 && w.living && inArea(w.at)) near++; kill(); } });
  assert.equal(r.killed, true, JSON.stringify(r));
  assert.ok(near < 100, `${near / 10} s in the area with the baits down`);
  safe(w, r);
});

test('the bait does not go down at first: it is tried again in the same call', async () => {
  const w = new Fake(), seq = w.seq.bind(w);
  w.bag.set('pipe', 1);
  let clicks = 0;
  w.seq = async (s) => { if (w.cursor?.name === 'pipe' && s.some((x: any) => x.op === 'mouse_button') && ++clicks <= 6) return; await seq(s); };
  const r = await run(w, { each: killedAfter(w, 10_000) });
  assert.deepEqual([r.killed, clicks], [true, 7], JSON.stringify(r));
});

test('it moves while it is looked for: when all of its area was seen once, the search goes on in the same call, for 150 s at most', async () => {
  for (const comes of [true, false]) {
    const w = new Fake(), t0 = clock;
    hidden(w, () => comes && Date.now() - t0 > 100_000);
    const r = await run(w, { each: killedAfter(w, 10_000) });
    assert.ok(r.notes.some((l) => /once more/.test(l)), JSON.stringify(r));
    if (comes) { assert.equal(r.killed, true, JSON.stringify(r)); continue; }
    assert.match(r.reason!, /not seen in 1[5-9]\d s of searching.*Call again/, JSON.stringify(r));
    safe(w, r);
  }
});

/** A fight that takes so many turrets, from 5 s after the body went back from the baits; keep: whether the baits are left. */
const lostAfter = (w: Fake, lost: number, keep: boolean) => { let from = 0; return () => { if (baited(w) && w.at.x < -40) from ||= Date.now(); if (from && Date.now() - from > 5000 && w.turrets.length === 100) { w.turrets.splice(0, lost); if (!keep) w.baits = []; } }; };
/** The program is loaded again: another process with what the agent's memory file holds. */
const reloaded = (w: Fake) => { const memory = new Memory(); memory.restore(JSON.parse(JSON.stringify(w.looks.memory.snapshot()))); return Object.assign(new Fake(), { turrets: w.turrets, baits: w.baits, bag: w.bag, at: w.at, looks: { ...w.looks, memory } }); };

test('55 of 100 turrets lost: with a bait left it says to stay off and to pick up nothing, else only while the demolisher is away; so does the next call', async () => {
  for (const keep of [true, false]) for (const other of [false, true]) {
    let w = new Fake();
    const r = await run(w, { each: lostAfter(w, 55, keep) }), what = `${keep}, ${other}`;
    assert.match(r.reason!, /^the fight is lost: 55 of 100/, JSON.stringify(r));
    if (other) w = reloaded(w);
    const at = { ...w.at }, again = await run(w), dry = await run(w, { dryRun: true });
    assert.match(again.reason!, /^not started, you lack at least 35 gun-turret/, JSON.stringify(again));
    assert.ok(dist(w.at, at) < 1 && !w.log.some((l) => l.what === 'picked'), what);
    for (const x of [r, again]) {
      assert.equal(/A bait of yours still lies in its area/.test(x.reason!), keep, `${what}: ${x.reason}`);
      assert.match(x.next!, keep ? /^stay 100 tiles off -?\d+, -?\d+: .*Do not pick up the 45 turrets/ : /^pick up the 45 turrets that stand at .* only while the demolisher is not within 45 tiles of them/, what);
    }
    assert.equal(/do not pick up turrets there/.test(dry.next!), keep, dry.next);
  }
});

test('the bag is full after 30 turrets, or one place refuses: the picking up ends within 30 s and says why', async () => {
  for (const full of [true, false]) {
    const w = new Fake();
    w.stays = () => { if (w.times('picked') < 30) return false; if (full) w.free = 0; return true; };
    const r = await run(w, { each: killedAfter(w, 10_000) }), first = w.log.find((l) => l.what === 'refused')!;
    assert.deepEqual([r.killed, w.times('refused'), r.turrets_back, w.turrets.length], [true, 3, 30, 70], JSON.stringify(r));
    assert.ok(clock - first.t < 30_000, `${clock - first.t} ms`);
    if (full) assert.match(r.next!, /^the bag is full: empty some slots, then call again .* 70 turrets still stand/);
    else {
      const [, x, y] = /^70 turrets still stand at .*: the one at (-?\d+), (-?\d+) did not come up/.exec(r.next!) ?? [];
      assert.ok(w.turrets.some((t) => t.x === Number(x) && t.y === Number(y)), r.next);
      assert.doesNotMatch(r.next!, /bag/);
    }
    safe(w, r);
    w.stays = () => false;
    w.free = 20;
    assert.deepEqual([(await run(w)).turrets_back, w.turrets.length], [70, 0]);
  }
});

test('the body runs on for more than a tile after a walk: each turret is taken up from under the cursor, never its neighbour', async () => {
  const w = new Fake(), walk = w.walkTo.bind(w), hit: string[] = [];
  w.walkTo = (async (to: Pos, t: number) => { const r = await walk(to, t); if (!w.living && w.at.x > -30) setTimeout(() => { w.at = { x: w.at.x + 1.3, y: w.at.y }; }, 60); return r; }) as any;
  const self = w.self.bind(w);
  w.self = async () => { if (!w.living) await later(10); return self(); }; // reading the screen takes a moment
  w.stays = (t) => { hit.push(`took ${t.x},${t.y}`); return false; };
  const r = await run(w, { each: killedAfter(w, 10_000) });
  assert.deepEqual([r.turrets_back, w.turrets.length], [100, 0], JSON.stringify(r));
  assert.deepEqual(r.told.filter((l) => l.startsWith('took')), hit);
});

test('two turrets in a row that do not come up at first do not end the picking up', async () => {
  const w = new Fake();
  w.stays = () => w.times('picked') === 30 && w.times('refused') < 2;
  const r = await run(w, { each: killedAfter(w, 10_000) });
  assert.deepEqual([w.times('refused'), r.turrets_back, w.turrets.length], [2, 100, 0], JSON.stringify(r));
});

test('only its tail is in sight and it is not whole: no fight begins on that; with the head in sight it does', async () => {
  for (const tail of [true, false]) {
    const w = new Fake();
    w.tail = tail;
    const r = await run(w, { maxSeconds: 420, each: () => { if (baited(w) && w.at.x < -40) w.foeHealth = 0.5; } });
    assert.equal(r.notes.some((l) => /the fight begins/.test(l)), !tail, JSON.stringify(r));
    assert.equal(r.its_lowest_health, tail ? undefined : 50);
  }
});

test('hurt until the time is over on a repeat call: the reason names the turrets that stand', async () => {
  for (const stands of [20, 0]) {
    const w = new Fake();
    w.turrets = (await standing(8)).turrets.slice(0, stands);
    w.health = 0.3;
    w.heals = 0;
    const r = await run(w, { maxSeconds: 240 });
    assert.match(r.reason!, stands ? /^you are hurt and rested, .*: 20 turrets of an earlier call stand at -?\d+, -?\d+\. Call again/ : /nothing was built\. Call again/, JSON.stringify(r));
    assert.equal(w.times('put'), 0);
  }
});

test('a new process knows the baits of the one before: no other goes in, and they are picked up after the kill', async () => {
  const before = new Fake();
  await run(before, { wanted: () => baited(before) && before.at.x < -40 });
  assert.deepEqual([before.baits.length, before.turrets.length], [4, 100]);
  const w = reloaded(before), r = await run(w, { each: killedAfter(w, 60_000) });
  assert.deepEqual([r.killed, w.times('bait'), w.baits.length, w.turrets.length, r.turrets_back], [true, 0, 0, 0, 100], JSON.stringify(r));
  assert.deepEqual(w.looks.memory.keys('demolisher_baits'), []);
});

test('a cut right after the click that puts the bait down: the memory has it', async () => {
  const w = new Fake(), stop = new AbortController();
  w.on = (e) => { if (e === 'bait') setTimeout(() => stop.abort(), 1); };
  w.clearCursor = async () => { if (stop.signal.aborted) throw new Error('halted'); if (w.cursor) { w.add(w.cursor.name, w.cursor.count); w.cursor = null; } return { ok: true }; };
  await run(w, { signal: stop.signal });
  const [key] = w.looks.memory.keys('demolisher_baits');
  assert.deepEqual(w.looks.memory.recall<any>('demolisher_baits', key!, { tick: 1, wall: 0 })?.value.baits, w.baits.map(({ name, x, y }) => ({ name, x, y })));
  assert.equal(w.baits.length, 1);
});

test('while it waits longer than a minute it notes once a minute why; a short wait notes nothing', async () => {
  const w = new Fake(), r = await run(w, { each: killedAfter(w, 200_000) }), lines = r.notes.filter((l) => /waits for/.test(l)), at = lines.map(Number.parseFloat);
  assert.equal(lines.length, 3, JSON.stringify(r.notes));
  assert.match(lines[0]!, /waits for 1 min: the demolisher has to come to the bait, it is \d+ tiles from the block, 100 turrets stand/);
  assert.ok(at.slice(1).every((t, i) => t - at[i]! >= 60 && t - at[i]! < 62), String(at));
  const hurt = new Fake();
  hurt.health = 0.1;
  hurt.heals = 0.005;
  assert.match((await run(hurt, { each: killedAfter(hurt, 10_000) })).notes.find((l) => /waits for/.test(l))!, /waits for 1 min: you are hurt and rest, health \d+ %/);
  const quick = new Fake();
  assert.ok(!(await run(quick, { each: killedAfter(quick, 30_000) })).notes.some((l) => /waits for/.test(l)));
});
