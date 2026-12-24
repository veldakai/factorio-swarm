// Compares kits for clearing medium and large nests at evolution 0.7 (docs/nests.md). Lab only: it needs a
// headless server of its own with nobody connected and drives it over RCON.
//   swarm server create nestlab --seed 1 --no-auto-pause && nice -n 15 ./swarm server start nestlab
//   node rig/lab/nest-large.ts KIT[,KIT] [medium,large] [1,2,3]
// Kits ending in r, rr, rr12 take tank_nest's block and rules (below).
import fs from 'node:fs';
import { loadServer } from '../src/server.ts';
import { Rcon } from '../src/rcon.ts';
import { fitBlock, BACK_HEALTH, CROWD_BACK, CROWD_TILES, SPITTERS_BACK, SPITTER_TILES } from '../src/routines/tank-nest.ts';
import { OUT_TILES } from '../src/player.ts';

type Kit = { tanks: number; turrets: number; columns: number; shell: string; peel: boolean; spots?: { x: number; y: number }[]; rules?: object };
const kit = (tanks: number, turrets: number, more: Partial<Kit> = {}): Kit =>
  ({ tanks, turrets, columns: turrets >= 60 ? 5 : 4, shell: 'cannon-shell', peel: false, ...more });

const KITS: Record<string, Kit> = {
  t1g40: kit(1, 40),
  t1g60: kit(1, 60),
  t2g40: kit(2, 40),
  t3g60: kit(3, 60),
  t1g20: kit(1, 20),
};
for (const [name, k] of Object.entries({ ...KITS })) {
  KITS[name + 'x'] = { ...k, shell: 'explosive-cannon-shell' };
  KITS[name + 'p'] = { ...k, peel: true };
  KITS[name + 'xp'] = { ...k, shell: 'explosive-cannon-shell', peel: true };
}

// tank_nest's own block, from its code on free ground: places beside and along its lane, the middle 7 tiles behind the
// lab's front, so the front row lies where the lab's does. r: the block alone; rr: with its rules for fleeing, repair
// distance and placing time; rr12: the same, repairing as near as the lab did.
const RULES = { flee: CROWD_BACK, flee_radius: CROWD_TILES, spitters: SPITTERS_BACK, spitter_tiles: SPITTER_TILES, back_health: BACK_HEALTH, repair: OUT_TILES, place_s: 3 };
for (const turrets of [20, 40]) {
  const block = await fitBlock(async () => '0', { x: 0, y: 0 }, { x: 1, y: 0 }, turrets, turrets, true);
  if (block?.spots.length !== turrets) throw new Error(`tank_nest gives no block of ${turrets}`);
  const r = kit(1, turrets, { columns: 7, spots: block.spots });
  KITS[`t1g${turrets}r`] = r;
  KITS[`t1g${turrets}rr`] = { ...r, rules: RULES };
  KITS[`t1g${turrets}rr12`] = { ...r, rules: { ...RULES, repair: 12 } };
}

const NESTS = {
  medium: { spawners: 5, worms: { small: 3, medium: 3, big: 2 }, units: 40, radius: 13 },
  large: { spawners: 11, worms: { small: 6, medium: 8, big: 4 }, units: 90, radius: 19 },
};
// Spawn weights of the 2.1.28 prototypes at evolution 0.7.
const UNITS: [string, number][] = [['medium-biter', 0.1], ['big-biter', 0.16], ['medium-spitter', 0.3], ['big-spitter', 0.16]];

function random(seed: number): () => number {
  let a = seed * 2654435761 >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function layout(size: keyof typeof NESTS, seed: number) {
  const n = NESTS[size];
  const rnd = random(seed * 31 + (size === 'large' ? 7 : 0));
  const nest: { name: string; x: number; y: number }[] = [];
  const put = (name: string, radius: number, gap: number) => {
    for (let tries = 0; ; tries++) {
      const r = radius * Math.sqrt(rnd());
      const a = rnd() * 2 * Math.PI;
      const at = { name, x: Math.round(r * Math.cos(a)), y: Math.round(r * Math.sin(a)) };
      if (tries > 500 || nest.every((o) => Math.hypot(o.x - at.x, o.y - at.y) >= (o.name.endsWith('spawner') && name.endsWith('spawner') ? 6 : gap))) {
        nest.push(at);
        return;
      }
    }
  };
  for (let i = 0; i < n.spawners; i++) put(i % 3 === 2 ? 'spitter-spawner' : 'biter-spawner', n.radius, 5);
  for (const [kind, count] of Object.entries(n.worms)) for (let i = 0; i < count; i++) put(kind + '-worm-turret', n.radius + 4, 4);
  const total = UNITS.reduce((s, u) => s + u[1], 0);
  const units = Array.from({ length: n.units }, () => {
    let w = rnd() * total;
    const name = UNITS.find((u) => (w -= u[1]) <= 0)?.[0] ?? UNITS[0]![0];
    const r = (n.radius + 6) * Math.sqrt(rnd());
    const a = rnd() * 2 * Math.PI;
    return { name, x: r * Math.cos(a), y: r * Math.sin(a) };
  });
  return { nest, units };
}

const info = loadServer('nestlab');
const rcon = await Rcon.connect('127.0.0.1', info.rconPort, info.rconPassword);
/** Runs Lua whose last expression is returned as JSON. */
async function lua<T>(expression: string): Promise<T> {
  const out = await rcon.lua(`rcon.print(helpers.table_to_json(${expression}))`);
  try { return JSON.parse(out) as T; } catch { throw new Error(`lab: ${out.slice(0, 500)}`); }
}
const source = '/sc ' + fs.readFileSync(new URL('./nest-large.lua', import.meta.url), 'utf8');
await rcon.command(source); // the first command of a new save only warns about achievements
const loaded = await rcon.command(source);
if (loaded.trim()) throw new Error(`lab script: ${loaded.slice(0, 500)}`);
const research = await lua<object>('LAB.research()');
console.error('research modifiers', JSON.stringify(research));

const [kits = 't1g40', sizes = 'medium', seeds = '1,2,3'] = process.argv.slice(2);
for (const name of kits.split(',')) {
  const k = KITS[name];
  if (!k) throw new Error(`no kit ${name}: ${Object.keys(KITS).join(' ')}`);
  for (const size of sizes.split(',') as (keyof typeof NESTS)[]) {
    for (const seed of seeds.split(',').map(Number)) {
      const cfg = {
        ...k, ...layout(size, seed), evolution: 0.7, limit_s: 900, back: 24, place_s: 1.2, flee: 6,
        trace: process.env.LAB_TRACE === '1', trace_every: 60, flee_radius: 24, repair: 12, back_health: 0.7, distance: 58, stand: k.peel ? 29 : 27, sector: k.peel ? 0.45 : 1.05, reach: k.peel ? 42 : 1000,
        ...k.rules,
        ...(JSON.parse(process.env.LAB_CFG ?? '{}') as object),
      };
      const json = JSON.stringify(cfg).replaceAll('\\', '\\\\').replaceAll("'", "\\'");
      await lua(`LAB.start(helpers.json_to_table('${json}'))`);
      const until = Date.now() + 300_000;
      let r = await lua<Record<string, unknown>>('LAB.result()');
      while (r.running) {
        if (Date.now() > until) { await rcon.lua('script.on_nth_tick(12, nil) game.speed = 1'); r = { ...r, end_: 'wall clock' }; break; }
        await new Promise((done) => setTimeout(done, 1000));
        r = await lua<Record<string, unknown>>('LAB.result()');
      }
      console.log(JSON.stringify({ kit: name, size, seed, ...r }));
    }
  }
}
rcon.close();
process.exit(0);
