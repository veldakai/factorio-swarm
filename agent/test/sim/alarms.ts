// One hour of attacks on the places of a live map, played by scripted agents against a real Board and attackWatch: how often agents are called
// off their work, how far they walk, and how long places that need somebody wait. No game and no model. Run it with
//   node agent/test/sim/alarms.ts [--seeds 1,2,3] [--agents 3,4] [--minutes 60] [--at "kit:-76,170;mira:77,60"] [--steady] [--orders] [--areas N] [--zones] [--travel [--uncovered]] [--walk-fights] [--tree DIR,DIR]
// --tree: other checkouts of this repository (git archive, git worktree) whose board.ts and fight-tool.ts are played against the same attacks.
// --steady: each agent's work places lie within 100 tiles of its first one, not all over the base. --orders: each has an open order.
// --areas N: the places are shared out, and the first N agents work in their share and hold an order whose alarm areas (swarm play order --alarms)
// are the box round it; a tree that does not know such areas gets the same order without them. --zones: zones switched on, where the tree has the switch.
// --travel: every agent holds an order with an alarm area. The last one's is an outpost OUTPOST_TILES west of the base; it goes to and fro between a
// place in the base, where it loads, and the outpost. The others share the base; --uncovered: the last one's share of it is in nobody's area.
// A second table counts the calls out of area. --walk-fights (always with --travel): an agent called to an alarm is reported as fighting from its
// first step, as the fight tool does; without it only once an enemy is on its screen.
// The attacks are drawn with the counts in places.json; the same seed gives every tree the same attacks, work places and start positions.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import type { Alert, Combat } from '../../../rig/src/combat.ts';
import { rngOf, type Rng } from '../unit/sim.ts';
import type { Rect } from '../../src/board.ts';
import { divide } from '../../src/zones.ts';

type Pos = { x: number; y: number };
type Kind = 'held' | 'one' | 'need';
type Place = Pos & { turrets: [number, number][] } & Record<Kind, number>;
const MAP = JSON.parse(fs.readFileSync(new URL('./places.json', import.meta.url), 'utf8')) as { hours: number; places: Place[]; works: string[]; ammo: number[]; delay: number[] };
const NAMES = ['juno', 'kit', 'mira', 'nova', 'otto', 'pax'];
const WALK = 8, SEES = 30, STOP = 12; // tiles a second; an enemy this near is on the screen; how near the fight goes
const LISTED_S = { entity_under_attack: 9, entity_destroyed: 28 }; // how long the game keeps an alert (snapshots of the live board)
/** An agent's alarm area reaches this far round the places of its share. */
const ROUND_TILES = 40;
const OUTPOST_TILES = 500;
const GIVES_UP_S = 180, FALLS_EVERY_S = 15, ROUND_S = 600, SITE_S = 360;

const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
const pick = <T>(r: Rng, xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!;

/** An attack. held: over by itself after lasts. one: a turret falls at falls, and it is over. need: goes on until somebody fought there for need seconds. */
type Raid = { place: Place; kind: Kind; from: number; lasts: number; falls: number; need: number; foes: number; hit: Pos[] };
type Live = Raid & { fought: number; wait: number; total: number; lost: number; over?: number };

function draw(r: Rng, seconds: number): Raid[] {
  const out: Raid[] = [];
  for (const place of MAP.places) for (const kind of ['held', 'one', 'need'] as const) {
    const rate = place[kind] / MAP.hours / 3600;
    for (let t = -Math.log(1 - r()) / rate; t < seconds; t -= Math.log(1 - r()) / rate) {
      const hit = place.turrets.slice(0, 6).map(([x, y]) => ({ x, y })).sort(() => r() - 0.5).slice(0, kind === 'held' ? 1 : 4);
      out.push({ place, kind, from: Math.round(t), lasts: 3 + Math.floor(-Math.log(1 - r()) * 15), falls: pick(r, MAP.delay), need: 8 + Math.floor(r() * 12), foes: kind === 'need' ? 2 + Math.floor(r() * r() * 40) : 1 + Math.floor(r() * 10), hit });
    }
  }
  return out.sort((a, b) => a.from - b.from);
}

export type Result = { calls: number; /** To places where nothing fell, one thing fell, somebody was needed. */ to: Record<Kind, number>; tiles: number; needing: number; longest: number; total: number; /** The same from the first loss on. */ sinceLoss: number; unanswered: number; fallen: number; lostWork: number; /** Calls to places outside the called agent's area; those of the one that travels (--travel). */ out: number; traveller: number; travellerLost: number; /** Places in need that are in nobody's area: how many, their wait, and how many were never cleared. */ bare: number; bareWait: number; bareUnanswered: number };

async function play(tree: string, seed: string, agents: number, seconds: number, at: Record<string, Pos>, o: { orders: boolean; steady: boolean; areas: number; zones: boolean; travel?: boolean; uncovered?: boolean; walkFights?: boolean }): Promise<Result> {
  const load = (f: string) => import(pathToFileURL(path.join(tree, f)).href);
  const { Board } = await load('agent/src/board.ts') as typeof import('../../src/board.ts');
  const { attackWatch, standingOf } = await load('agent/src/fight-tool.ts') as typeof import('../../src/fight-tool.ts');
  const { Memory } = await load('rig/src/memory.ts') as typeof import('../../../rig/src/memory.ts');
  // everything random is drawn before the play, so that every tree meets the same
  const r = rngOf('alarms ' + seed), raids = draw(r, seconds), names = NAMES.slice(0, agents);
  const spots = MAP.works.map((w) => { const [x, y] = w.split('@')[1]!.split(',').map(Number); return { x: x!, y: y! }; });
  const inside = (q: Rect, p: Pos) => p.x >= q.x1 && p.x <= q.x2 && p.y >= q.y1 && p.y <= q.y2, area: Record<string, Rect> = {};
  const traveller = o.travel ? names.at(-1) : undefined, sharing = traveller && !o.uncovered ? names.slice(0, -1) : names;
  if (o.areas || o.travel) {
    const mid = (k: 'x' | 'y') => MAP.places.reduce((s, p) => s + p[k], 0) / MAP.places.length;
    for (const z of divide(MAP.places.map((p) => ({ x: p.x, y: p.y, weight: 1 })), sharing.map((agent) => ({ agent, ...(at[agent] ?? { x: mid('x'), y: mid('y') }) }))).slice(0, agents)) {
      if (o.travel ? z.agent === traveller : names.indexOf(z.agent) >= o.areas) continue;
      const mine = MAP.places.filter((p) => inside(z.rect, p)), xs = mine.map((p) => p.x), ys = mine.map((p) => p.y);
      area[z.agent] = { x1: Math.min(...xs) - ROUND_TILES, y1: Math.min(...ys) - ROUND_TILES, x2: Math.max(...xs) + ROUND_TILES, y2: Math.max(...ys) + ROUND_TILES };
    }
  }
  const post = { x: Math.min(...MAP.places.map((p) => p.x)) - OUTPOST_TILES, y: MAP.places.reduce((s, p) => s + p.y, 0) / MAP.places.length };
  if (traveller) area[traveller] = { x1: post.x - ROUND_TILES, y1: post.y - ROUND_TILES, x2: post.x + ROUND_TILES, y2: post.y + ROUND_TILES };
  const covered = (p: Pos) => names.some((n) => !area[n] || inside(area[n]!, p));
  const sites = names.map((n) => {
    if (n === traveller) return Array.from({ length: Math.ceil(seconds / SITE_S) + 1 }, (_, i) => (i % 2 ? post : pick(r, spots)));
    const own = spots.filter((s) => area[n] && inside(area[n]!, s)); // an agent with an area works in it
    if (own.length) return Array.from({ length: Math.ceil(seconds / SITE_S) + 1 }, () => pick(r, own));
    const first = at[n] ?? pick(r, spots), near = spots.filter((s) => dist(s, first) <= 100), from = o.steady && near.length ? near : spots;
    return [first, ...Array.from({ length: Math.ceil(seconds / SITE_S) }, () => pick(r, from))];
  });
  const pos: Record<string, Pos> = Object.fromEntries(names.map((n, i) => [n, { ...sites[i]![0]! }]));
  const looks = MAP.places.map(() => ({ from: Math.floor(r() * ROUND_S), ammo: Array.from({ length: Math.ceil(seconds / ROUND_S) + 2 }, () => pick(r, MAP.ammo)) }));

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'alarms-')), clock = { t: 1_000_000_000, tick: 1_000_000 };
  try {
    const works = Object.fromEntries(MAP.works.map((w) => [w, clock.t]));
    fs.writeFileSync(path.join(dir, 'board.json'), JSON.stringify({ seq: 0, tasks: [], claims: [], messages: [], agents: [], requests: [], works }));
    const b = new Board(dir, { now: () => clock.t });
    const look = (i: number, n: number) => b.turretLooks(names[i % agents]!, MAP.places[i]!.turrets.map(([x, y]) => ({ x, y, ammo: looks[i]!.ammo[n]!, tick: clock.tick })));
    for (const i of MAP.places.keys()) await look(i, 0);
    if (o.zones) await b.switchZones?.(true);
    for (const n of names) if (o.orders || area[n]) await b.postHuman('human:lead', n, ['keep the factory running'], false, area[n] ? [area[n]!] : []);
    for (let i = 0; i < 24; i++) { clock.t += 5000; clock.tick += 300; for (const n of names) await b.standing(n, { ...pos[n]!, alive: true, armed: true, foes: false }); }

    const res: Result = { calls: 0, to: { held: 0, one: 0, need: 0 }, tiles: 0, needing: 0, longest: 0, total: 0, sinceLoss: 0, unanswered: 0, fallen: 0, lostWork: 0, out: 0, traveller: 0, travellerLost: 0, bare: 0, bareWait: 0, bareUnanswered: 0 };
    const live: Live[] = [], alerts: (Alert & { last: number })[] = [];
    let T = 0;
    const alarm = (type: Alert['type'], p: Pos) => {
      const had = alerts.find((a) => a.type === type && a.x === p.x && a.y === p.y); // the alert of a thing hit again while it is listed keeps its tick
      if (had) had.last = T; else alerts.push({ type, name: 'gun-turret', ...p, tick: clock.tick, last: T });
    };
    const foes = (p: Pos) => live.filter((a) => a.over === undefined && dist(p, a.place) <= SEES);
    const screen = (n: string): Combat => ({ tick: clock.tick, position: { ...pos[n]! }, health: 250, maxHealth: 250, gun: 'submachine-gun', ammo: 'firearm-magazine', magazines: 100, loadedSlot: 1, selectedSlot: 1, spare: 100, armour: null, turrets: [], friends: [],
      enemies: foes(pos[n]!).map((a) => ({ name: 'medium-biter', kind: 'unit', count: a.foes, nearest: { x: a.place.x, y: a.place.y }, distance: dist(pos[n]!, a.place) })), alerts: alerts.map(({ last: _, ...a }) => a).sort((x, y) => y.tick - x.tick).slice(0, 30) } as Combat);
    const who = names.map((n, i) => ({ n, i, task: undefined as Pos | undefined, none: 0, watch: attackWatch(async () => screen(n), new Memory(), () => clock.t, { board: b, agent: n }) }));

    for (; T < seconds; T++, clock.t += 1000, clock.tick += 60) {
      for (const [i, l] of looks.entries()) if (T > 0 && (T + l.from) % ROUND_S === 0) await look(i, 1 + Math.floor(T / ROUND_S));
      while (raids[0]?.from === T) { const a = raids.shift()!; live.push({ ...a, fought: 0, wait: 0, total: 0, lost: 0 }); if (a.kind === 'need') { res.needing++; if (!covered(a.place)) res.bare++; } }
      for (const a of live) if (a.over === undefined) {
        const age = T - a.from;
        if (age % 3 === 0) alarm('entity_under_attack', a.hit[Math.floor(age / 6) % a.hit.length]!);
        if (a.kind !== 'held' && age >= a.falls + a.lost * FALLS_EVERY_S && a.lost < (a.kind === 'one' ? 1 : a.hit.length)) { alarm('entity_destroyed', a.hit[a.lost++]!); res.fallen++; }
      }
      for (let i = alerts.length - 1; i >= 0; i--) if (T - alerts[i]!.last > LISTED_S[alerts[i]!.type as keyof typeof LISTED_S]) alerts.splice(i, 1);
      for (const w of who) {
        const p = pos[w.n]!, c = screen(w.n), fighting = !!w.task && c.enemies.length > 0;
        if (T % 3 === 0) await b.standing(w.n, standingOf(c, o.travel || o.walkFights ? !!w.task : fighting));
        if (!fighting && T % 3 === w.i % 3) {
          const line = await w.watch.line(), m = line && /at (-?\d+), (-?\d+)/.exec(line);
          if (m && /go and fight/.test(line!)) {
            res.calls++; w.task = { x: Number(m[1]), y: Number(m[2]) }; w.none = 0;
            if (area[w.n] && !inside(area[w.n]!, w.task)) { res.out++; if (w.n === traveller) res.traveller++; }
            const a = live.filter((l) => dist(l.place, w.task!) <= 40).sort((p, q) => Number(q.over === undefined) - Number(p.over === undefined) || q.from - p.from)[0];
            if (a) res.to[a.kind]++;
          }
          else if (m && / is over/.test(line!) && w.task && dist(w.task, { x: Number(m[1]), y: Number(m[2]) }) <= 40) w.task = undefined;
        }
        if (w.task && dist(p, w.task) <= STOP + 1) { w.none = c.enemies.length ? 0 : w.none + 1; if (w.none >= 4) { w.task = undefined; w.none = 0; } }
        const site = sites[w.i]![Math.floor(T / SITE_S)]!, to = w.task ?? site, d = dist(p, to), go = fighting ? 0 : Math.min(WALK, Math.max(0, d - (w.task ? STOP : 0)));
        if (go > 0) { p.x += (to.x - p.x) * go / d; p.y += (to.y - p.y) * go / d; }
        if (w.task) { res.lostWork++; res.tiles += go; if (w.n === traveller) res.travellerLost++; }
      }
      for (const a of live) if (a.over === undefined) {
        const there = who.some((w) => w.task && dist(pos[w.n]!, a.place) <= SEES);
        if (there) { a.fought++; a.wait = 0; } else { a.wait++; a.total++; }
        if (a.kind === 'need') { res.longest = Math.max(res.longest, a.wait); if (!there) { res.total++; if (!covered(a.place)) res.bareWait++; if (a.lost) res.sinceLoss++; } }
        const age = T - a.from;
        if (a.kind === 'held' ? age >= a.lasts || there && a.fought >= 5 : a.kind === 'one' ? a.lost === 1 : a.fought >= a.need || age >= GIVES_UP_S) { a.over = T; if (a.kind === 'need' && a.fought < a.need) { res.unanswered++; if (!covered(a.place)) res.bareUnanswered++; } }
      }
    }
    return res;
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

if (import.meta.main) {
  const { values: v } = parseArgs({ options: { seeds: { type: 'string', default: '1,2,3' }, agents: { type: 'string', default: '3,4' }, minutes: { type: 'string', default: '60' }, at: { type: 'string', default: '' }, orders: { type: 'boolean', default: false }, steady: { type: 'boolean', default: false }, areas: { type: 'string', default: '0' }, zones: { type: 'boolean', default: false }, travel: { type: 'boolean', default: false }, uncovered: { type: 'boolean', default: false }, 'walk-fights': { type: 'boolean', default: false }, tree: { type: 'string' } } });
  const here = path.resolve(import.meta.dirname, '../../..'), trees = [here, ...(v.tree?.split(',') ?? []).map((t) => path.resolve(t))], minutes = Number(v.minutes);
  const at = Object.fromEntries(v.at.split(';').filter(Boolean).map((s) => { const m = /^([\w-]+):(-?\d+),(-?\d+)$/.exec(s.trim()); if (!m) throw new Error(`--at takes "name:x,y;name:x,y", not ${s}`); return [m[1]!, { x: Number(m[2]), y: Number(m[3]) }]; }));
  if (!(minutes > 0)) throw new Error('--minutes takes a number');
  console.log('| Agents | Seed | Code | Calls | to held / one fell / in need | Tiles walked to alarms | Places in need | Longest wait s | Total wait s | after the first loss | Never cleared | Turrets fallen | Work lost s |\n| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  const more: string[] = [];
  for (const n of v.agents.split(',').map(Number)) for (const seed of v.seeds.split(',')) for (const tree of trees) {
    const r = await play(tree, seed, n, minutes * 60, at, { orders: v.orders, steady: v.steady, areas: Number(v.areas), zones: v.zones, travel: v.travel, uncovered: v.uncovered, walkFights: v['walk-fights'] });
    more.push(`| ${n} | ${seed} | ${tree === here ? 'this tree' : path.basename(tree)} | ${[r.out, r.traveller, r.travellerLost, r.bare, r.bareWait, r.bareUnanswered].join(' | ')} |`);
    console.log(`| ${n} | ${seed} | ${tree === here ? 'this tree' : path.basename(tree)} | ${[r.calls, `${r.to.held} / ${r.to.one} / ${r.to.need}`, Math.round(r.tiles), r.needing, r.longest, r.total, r.sinceLoss, r.unanswered, r.fallen, r.lostWork].join(' | ')} |`);
  }
  if (v.travel || Number(v.areas)) console.log(['', '| Agents | Seed | Code | Calls out of area | of these the one that travels | Its work lost s | Places in need in no area | Their total wait s | Never cleared |', '| --- | --- | --- | --- | --- | --- | --- | --- | --- |', ...more].join('\n'));
}
