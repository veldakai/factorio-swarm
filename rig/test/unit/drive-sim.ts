// A car in a small world for the driving tests: speed, friction, brake, turning, the brake's latch and the lag of a key
// press as measured on 2.1.28 (docs/routines.md, drive_to). Time runs in game ticks, only when somebody waits.
import { CAR } from '../../src/drive-path.ts';
import type { Step } from '../../src/bridge.ts';
import { Player } from '../../src/player.ts';

export type World = { solid: (x: number, y: number) => boolean; uncharted?: (x: number, y: number) => boolean; water?: (x: number, y: number) => boolean; nests?: () => { x: number; y: number }[]; /** Nests under fog that nobody saw: they show 2 chunks round the car, and are remembered. */ fogged?: { x: number; y: number }[]; /** Moving enemies in sight. */ units?: (car: SimCar) => { x: number; y: number }[]; /** Enemies within 10 tiles of the car. */ mob?: (x: number) => boolean; /** Other people, at this tick. */ people?: (tick: number) => { x: number; y: number }[]; /** Who used the standing car last. */ user?: 'you' | 'other'; /** What the trunk holds. */ trunk?: { name: string; count: number }[]; lag?: number; /** What the brake takes a tick. */ brake?: number; rot?: number; name?: string };
const GAS2 = 0.00095, FRICTION = 0.003, BRAKE = 0.0075;

export class SimCar {
  tick = 1000; x: number; y: number; heading: number; v = 0; health = 450; seated = true; hits = 0; drops = 0;
  /** Taken by somebody. */ gone = false;
  fuel = 20; gas = 0; wheel = 1; latched = false;
  readonly down = new Set<string>();
  readonly sent: Step[] = [];
  private readonly late: { at: number; key: string; down: boolean }[] = [];
  private readonly shown = new Set<string>();
  readonly world: World;
  onTick?: () => void;
  /** Times (ticks) the body of the car, 0.2 wider all round for theirs, was over a person, and the most speed (tiles/s) at that. */
  ran = { ticks: 0, speed: 0 };
  constructor(world: World, at: { x: number; y: number }, heading = 0) { this.world = world; this.x = at.x; this.y = at.y; this.heading = heading; }

  private step(): void {
    this.tick++;
    let pressed = false;
    for (; this.late[0] && this.late[0].at <= this.tick; this.late.shift()) { const k = this.late[0]!; if (k.down) this.shown.add(k.key); else this.shown.delete(k.key); pressed = true; }
    const w = this.shown.has('W'), s = this.shown.has('S');
    if (!w && !s) this.latched = false;
    if (pressed && ((this.v > 0 && s) || (this.v < 0 && w))) this.latched = true;
    this.gas = !w && !s ? 0 : this.latched ? 2 : w ? 1 : 3;
    this.wheel = this.shown.has('A') === this.shown.has('D') ? 1 : this.shown.has('A') ? 0 : 2;
    if (this.gas === 2) this.v = Math.sign(this.v) * Math.max(0, Math.abs(this.v) - (this.world.brake ?? BRAKE));
    else if (this.gas) this.v = (this.gas === 1 ? 1 : -1) * Math.sqrt(this.v * this.v + GAS2 * (this.gas === 1 ? 1 : 0.6));
    this.v *= 1 - FRICTION;
    if (this.v && this.wheel !== 1) this.heading += (this.wheel - 1) * (this.world.rot ?? 0.015) * 2 * Math.PI * Math.sign(this.v);
    const nx = this.x + Math.sin(this.heading) * this.v, ny = this.y - Math.cos(this.heading) * this.v;
    if (this.blocked(nx, ny)) { if (Math.abs(this.v) > 0.03) this.hits++; this.v = 0; } else { this.x = nx; this.y = ny; }
    for (const p of this.world.people?.(this.tick) ?? []) if (this.over(p)) { this.ran.ticks++; this.ran.speed = Math.max(this.ran.speed, Math.abs(this.v) * 60); }
    this.onTick?.();
  }
  private over(p: { x: number; y: number }): boolean {
    const f = { x: Math.sin(this.heading), y: -Math.cos(this.heading) }, dx = p.x - this.x, dy = p.y - this.y;
    return Math.abs(dx * f.x + dy * f.y) < 1.2 && Math.abs(dy * f.x - dx * f.y) < 0.9;
  }
  /** Its box of 1.4 x 2 tiles touches something solid there. */
  private blocked(x: number, y: number): boolean {
    const f = { x: Math.sin(this.heading), y: -Math.cos(this.heading) };
    for (const a of [-1, -0.5, 0, 0.5, 1]) for (const b of [-0.7, 0, 0.7]) {
      const px = Math.floor(x + f.x * a - f.y * b), py = Math.floor(y + f.y * a + f.x * b);
      if (this.world.solid(px, py) || this.world.water?.(px, py)) return true;
    }
    return false;
  }
  run(ms: number): void { for (let n = Math.max(1, Math.round(ms / (1000 / 60))); n > 0; n--) this.step(); }
  private press(s: Step): void {
    if (s.op === 'wait') { this.run(s.ms as number); return; }
    if (s.op !== 'key') return;
    if (s.key === 'Return') { if (s.down) { this.seated = !this.seated; } return; }
    if (s.down) this.down.add(s.key as string); else this.down.delete(s.key as string);
    this.late.push({ at: this.tick + (this.world.lag ?? 4), key: s.key as string, down: !!s.down });
  }
  private cells(a: { x: number; y: number; size: number }): string {
    let out = '';
    for (let y = a.y; y < a.y + a.size; y++) for (let x = a.x; x < a.x + a.size; x++) out += this.world.uncharted?.(x, y) ? '?' : this.world.water?.(x, y) ? 'w' : this.world.solid(x, y) ? '1' : '0';
    return out;
  }
  /** The hands the driving takes, over this world. */
  hands(over: Record<string, unknown> = {}) {
    const car = this;
    const raw = async (r: { op: string; code: string }) => {
      const a = JSON.parse(/\[==\[(.*)\]==\]/s.exec(r.code)![1]!), json = (v: unknown) => ({ ok: true, result: JSON.stringify(v) });
      if (r.code.includes('riding_state')) {
        return json(car.seated ? { tick: car.tick, name: car.world.name ?? 'car', position: { x: car.x, y: car.y }, orientation: car.heading / (2 * Math.PI), speed: car.v, health: car.health, max: 450, fuel: car.fuel, gas: car.gas, wheel: car.wheel }
          : { tick: car.tick, on_foot: true, position: { x: car.x, y: car.y }, alive: true });
      }
      if (r.code.includes('close = n')) return json({ close: car.world.mob?.(car.x) ? 5 : 0 });
      if (r.code.includes("{'character', 'car'}")) return json(car.world.people?.(car.tick) ?? []);
      if (r.code.includes('last_user')) return json({ tick: car.tick, users: car.world.user ? a.at.map((_: unknown, k: number) => ({ i: k + 1, by: car.world.user })) : {} });
      if (r.code.includes('car_trunk')) return json(car.world.trunk ?? []);
      if (r.code.includes('get_passenger')) return json(car.seated || Math.abs(car.v) >= 0.01 || car.gone ? [] : [{ name: car.world.name ?? 'car', position: { x: car.x, y: car.y }, dist: 3, fuel: car.fuel }]);
      if (r.code.includes('table.concat(cell)')) return json({ cells: car.cells(a) });
      const chunk = (n: number) => Math.floor(n / 32), sees = (p: { x: number; y: number }) => Math.abs(chunk(p.x) - chunk(car.x)) <= 2 && Math.abs(chunk(p.y) - chunk(car.y)) <= 2;
      const shown = (car.world.fogged ?? []).filter(sees).map((n) => ({ ...n, worm: false }));
      if (r.code.includes('units = units')) return json({ tick: car.tick, nests: [...(car.world.nests?.() ?? []), ...shown], units: car.world.units?.(car) ?? {} });
      return json({ nests: [...(car.world.nests?.() ?? []), ...shown, ...(a.known ?? []).filter((k: { x: number; y: number }) => !shown.some((n) => n.x === k.x && n.y === k.y))], own: {}, polluted: {}, turrets: {} });
    };
    const seq = async (steps: Step[]) => { car.sent.push(...steps); for (const s of steps) car.press(s); };
    const h: Record<string, unknown> = {
      bridge: { raw }, name: 't', seq,
      key: (key: string, down: boolean) => seq([{ op: 'key', key, down }]),
      tap: (key: string) => seq([{ op: 'key', key: key === 'toggle-driving' ? 'Return' : key, down: true }, { op: 'wait', ms: 40 }, { op: 'key', key: key === 'toggle-driving' ? 'Return' : key, down: false }]),
      releaseAll: async () => { for (const key of [...car.down]) await seq([{ op: 'key', key, down: false }]); },
      until: async (read: () => Promise<unknown>, pred: (v: any) => boolean, ms = 2000) => { for (const end = car.tick + ms * 0.06; ;) { const value = await read(); if (pred(value)) return { held: true, value }; if (car.tick > end) return { held: false, value }; car.run(50); } },
      self: async () => ({ position: { x: car.x, y: car.y }, reach: { build: 10, reach: 10, resource: 2.7 }, inventory: [{ name: 'coal', count: 50 }], health: 250 }),
      walkTo: async (p: { x: number; y: number }) => ({ ok: true, position: p }),
      nearby: async () => [], closeMap: async () => ({ ok: true }), closeGui: async () => ({ ok: true }), clearCursor: async () => ({ ok: true }),
      ...over,
    };
    return h as any;
  }
  /** The real Player in this world. asked: the Lua of its reads. */
  player(): { p: Player; asked: string[] } {
    const car = this, h = car.hands(), asked: string[] = [];
    const p = new Player({ raw: async (r: any) => {
      if (r.op === 'seq') { await h.seq(r.steps); return { ok: true }; }
      if (r.op !== 'lua') { await h.seq([r]); return { ok: true }; }
      asked.push(r.code);
      car.run(20);
      if (r.code.includes('render_mode = P.render_mode == 1')) return { ok: true, result: JSON.stringify({ position: { x: car.x, y: car.y }, zoom: 1, render_mode: 'game', density: 1, ...(car.seated ? { driving: true } : {}) }) };
      if (['riding_state', 'get_passenger', 'close = n', 'table.concat(cell)', 'last_user', 'car_trunk', "{'character', 'car'}", 'polluted = polluted', 'units = units'].some((s) => r.code.includes(s))) return h.bridge.raw(r);
      return { ok: true, result: JSON.stringify({ alive: true, position: { x: car.x, y: car.y } }) };
    } } as never, 't');
    return { p, asked };
  }
  pause = async (ms: number) => { this.run(ms); };
}
export { CAR };
