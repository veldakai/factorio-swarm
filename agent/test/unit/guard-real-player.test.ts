// The guard over the real Player class (not a fake): every method the tools and routines reach must behave exactly as on the unwrapped
// Player. A Proxy that passes itself as `this` once hid the Player's own bridge from its own methods; fake hands could not show it.
import '../../../rig/test/unit/skip-waits.ts';
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Player } from '../../../rig/src/player.ts';
import { Looks } from '../../../rig/src/looks.ts';
import { Board } from '../../src/board.ts';
import { Ownership } from '../../src/ownership.ts';
import { guardHands, noBoardHands } from '../../src/hands-guard.ts';
import { defaultTools } from '../../src/tools.ts';

type Req = Record<string, any>;
const LOST = /Cannot read properties of undefined|is not a function|undefined \(reading/;
const HIDDEN = new Set(['call', 'seq', 'tap', 'hover', 'select', 'bridge', 'until', 'constructor']);

const live: { dead: boolean }[] = [];
/** After a test every fake bridge answers "closed", so a method abandoned mid-wait ends at its next request instead of holding the process. */
afterEach(() => { for (const l of live) l.dead = true; });
function realPlayer() {
  const sent: Req[] = [];
  const state = { dead: false };
  live.push(state);
  const bridge = { raw: async (r: Req) => { sent.push(r); if (state.dead) return { ok: false, error: 'closed' }; return r.op === 'lua' ? { ok: true, result: '[]' } : { ok: true }; }, close() {} };
  const p = new Player(bridge as any, 't');
  p.timeoutMs = 150;
  const hands = Object.assign(p, { looks: new Looks(p) });
  return { hands, sent };
}
const methodsOf = (o: object) => {
  const names = new Set<string>();
  for (let proto = Object.getPrototypeOf(o); proto && proto !== Object.prototype; proto = Object.getPrototypeOf(proto)) for (const n of Object.getOwnPropertyNames(proto)) names.add(n);
  return [...names].filter((n) => !HIDDEN.has(n) && typeof (o as any)[n] === 'function' && !n.startsWith('_'));
};
const ent = { name: 'stone-furnace', position: { x: 1, y: 1 } };
const ARGS: any[][] = [[ent, 'coal', 1]]; // one argument list (an entity, an item, a count): methods ignore what they do not use

/** JSON replacer that drops wall-clock fields (looks.clock returns Date.now(); two calls a millisecond apart must still compare equal) and zeroes measured milliseconds. */
const noWall = (k: string, v: unknown) => (k === 'wall' ? undefined : k.endsWith('_ms') && typeof v === 'number' ? 0 : v);

/** What one method call did: its result, or the error text. Methods that wait are cut short by the Player's own 150 ms timeouts. */
async function outcome(fn: () => Promise<unknown>): Promise<string> {
  try { return 'ok ' + JSON.stringify(await Promise.race([fn(), new Promise((_, rej) => setTimeout(() => rej(new Error('SLOW')), 400))]), noWall); } catch (e) { return 'throw ' + String((e as Error).message).replace(/\d+(\.\d+)?/g, '#'); }
}

for (const mode of ['norm'] as const) test('the real Player behind the guard (' + mode + '): every method behaves as without it, none loses an internal', { timeout: 120_000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gp-'));
  try {
    const bare = realPlayer();
    const wrapped = realPlayer();
    const guarded: any = guardHands(wrapped.hands as any, { board: new Board(dir), agent: 'a1', own: new Ownership(dir, 'a1'), mode });
    const plain = noBoardHands(realPlayer().hands as any) as any;
    const names = methodsOf(bare.hands);
    const looksNames = methodsOf(bare.hands.looks);
    assert.ok(names.length > 40 && looksNames.length > 10, 'the method lists are really enumerated: ' + names.length + ' and ' + looksNames.length);
    const bad: string[] = [];
    const check = async (label: string, run: (h: any) => Promise<unknown>) => {
      const a = await outcome(() => run(bare.hands));
      const g = await outcome(() => run(guarded));
      const n = await outcome(() => run(plain));
      if ([a, g, n].some((x) => /SLOW/.test(x))) { // a method that waits on the fake game: only a lost internal counts
        for (const x of [g, n]) if (LOST.test(x) && !LOST.test(a)) bad.push(label + ': ' + x);
        return;
      }
      if (/Cannot read properties of undefined|is not a function|undefined \(reading/.test(g) && !/Cannot read properties of undefined|is not a function|undefined \(reading/.test(a)) bad.push(label + ': ' + g);
      if (n !== a) bad.push(label + ' (no board): ' + n + ' vs ' + a);
      // a guarded call may be refused, and is then no worse: a refusal is a result, a throw must match the bare one
      if (g !== a && !/refused|think first/.test(g)) bad.push(label + ': ' + g + ' vs ' + a);
    };
    for (const n of names) {
      if (n === 'close') continue; // ends the connection both sides use
      for (const args of ARGS) await check(n + '(' + args.length + ')', (h) => h[n](...args));
    }
    for (const n of looksNames) for (const args of ARGS) await check('looks.' + n + '(' + args.length + ')', (h) => h.looks[n](...args));
    assert.deepEqual(bad, []);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('takeFromAmmoSlot is not part of the hands: the motor type does not list it and only the Player calls it inside insertInto', () => {
  const src = (f: string) => fs.readFileSync(new URL('../../src/' + f, import.meta.url), 'utf8');
  const motor = /type Motor = Pick<Player, ([^;]*)>;/.exec(src('tools.ts'))?.[1] ?? '';
  assert.ok(motor.includes("'insertInto'"), 'the Motor list was found');
  assert.ok(!motor.includes('takeFromAmmoSlot'));
  for (const f of fs.readdirSync(new URL('../../src/', import.meta.url)).filter((n) => n.endsWith('.ts'))) assert.ok(!src(f).includes('takeFromAmmoSlot'), f + ' must reach the ammo slot only through insert_into');
});

/** The measured time differs from run to run on a busy machine. */
const untimed = (s: string): string => s.replace(/"seconds":[\d.]+/g, '"seconds":0').replace(/_ms":[\d.]+/g, '_ms":0');

test('every tool gives the same result on the real Player behind the guard as on the bare one', { timeout: 120_000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gp-'));
  try {
    const bare = realPlayer().hands;
    const guarded: any = guardHands(realPlayer().hands as any, { board: new Board(dir), agent: 'a1', own: new Ownership(dir, 'a1'), mode: 'open' });
    const bad: string[] = [];
    const tools = defaultTools();
    for (const s of tools.specs()) {
      const tool = tools.get(s.name)!;
      const input: Record<string, unknown> = {};
      for (const [k, p] of Object.entries<any>((tool.input_schema as any).properties)) input[k] = p.enum ? p.enum[0] : p.type === 'string' ? (k === 'reason' ? '' : 'iron-plate') : 1;
      const a = await outcome(() => tool.run(bare as any, input));
      const g = await outcome(() => tool.run(guarded, input));
      if (!/SLOW/.test(a + g) && untimed(a) !== untimed(g)) bad.push(s.name + ': ' + g + ' vs ' + a);
      else if (LOST.test(g) && !LOST.test(a)) bad.push(s.name + ': ' + g);
    }
    assert.deepEqual(bad, []);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
