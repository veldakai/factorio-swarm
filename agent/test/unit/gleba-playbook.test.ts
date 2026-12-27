// The Gleba playbook against the game data: recipes, technologies, rates, rocket loads and the places of the cell. Nobody has played it yet.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { loadPlaybook } from '../../src/playbooks.ts';
import { BOARD_TOOLS } from '../../src/board-tools.ts';
import { defaultTools } from '../../src/tools.ts';

type Part = { name: string; amount: number };
type Game = { version: string; recipes: Record<string, { time: number; categories: string[]; ingredients: Part[]; results: Part[] }>; techs: Record<string, { trigger: boolean; prerequisites: string[] }>; fuels: Record<string, { category: string }>; machines: Record<string, { speed: number }>; tiers: Record<string, { size?: string }> };
const game = JSON.parse(fs.readFileSync(new URL('../../../data/gamedata.json', import.meta.url), 'utf8')) as Game;
const book = loadPlaybook('gleba-base');
/** The rows of the table whose heading begins with these cells, cells trimmed. */
function table(head: string): string[][] {
  const lines = book.body.split('\n'), at = lines.findIndex((l) => l.startsWith(`| ${head} |`));
  assert.ok(at >= 0, head);
  const end = lines.findIndex((l, i) => i > at && !l.startsWith('|'));
  return lines.slice(at + 2, end < 0 ? undefined : end).map((l) => l.split('|').slice(1, -1).map((c) => c.trim()));
}
/** "3 iron-plate, 1 landfill" as pairs. */
const parts = (text: string): [string, number][] => [...text.matchAll(/(\d+) ([a-z][a-z0-9-]+)/g)].map((m) => [m[2]!, Number(m[1])]);
const places = (text: string): { x: number; y: number }[] => [...text.matchAll(/(-?\d+(?:\.5)?), (-?\d+(?:\.5)?)/g)].map((m) => ({ x: Number(m[1]), y: Number(m[2]) }));

test('the numbers are of the version the playbook names; its tools exist', () => {
  assert.equal(game.version, '2.1.28');
  assert.match(book.body, /\(2\.1\.28\)/);
  const known = new Set([...defaultTools().specs().map((s) => s.name), ...BOARD_TOOLS, 'go_anyway', 'dry_run', 'smallest_load', 'by_action']);
  assert.deepEqual([...book.body.matchAll(/`([a-z]+(?:_[a-z]+)+)`/g)].map((m) => m[1]!).filter((n) => !known.has(n)), []);
});

test('each recipe row has the ingredients, amounts and seconds of the game, and the rate of a biochamber', () => {
  const rows = table('Recipe');
  assert.equal(rows.length, 8);
  for (const [name, takes, gives, seconds, rate] of rows as [string, string, string, string, string][]) {
    const r = game.recipes[name]!;
    assert.deepEqual(parts(takes).sort(), r.ingredients.map((i) => [i.name, i.amount]).sort(), name);
    assert.equal(Number(seconds), r.time, name);
    assert.ok(r.categories.includes('organic'), name);
    const main = r.results.find((p) => gives.includes(`${p.amount} ${p.name}`) || (p.amount === 1 && gives.includes('1 pack')));
    assert.ok(main, `${name}: ${gives}`);
    if (rate === 'by hand') continue;
    const crafts = (60 * game.machines.biochamber!.speed) / r.time;
    // an egg craft gives its own egg back: the half more comes only on the new one
    assert.equal(parseFloat(rate), crafts * 1.5 * (name === 'pentapod-egg' ? main.amount - 1 : main.amount), name);
  }
});

test('the technologies exist, are opened by an act and stand in an order that works', () => {
  const names = table('Technology').map((r) => r[0]!), seen = new Set(['planet-discovery-gleba']);
  assert.equal(names.at(-1), 'agricultural-science-pack');
  for (const n of names) {
    assert.ok(game.techs[n]?.trigger, n);
    for (const p of game.techs[n]!.prerequisites) assert.ok(seen.has(p), `${n} before ${p}`);
    seen.add(n);
  }
});

test('what 10 and 60 packs a minute take follows from the recipes', () => {
  for (const [packs, yumako, jellynut, bioflux, nutrients] of table('Packs a minute').map((r) => r.slice(0, 5).map(Number)) as number[][]) {
    const near = (is: number, want: number, what: string) => assert.ok(Math.abs(is - want) <= Math.max(1, want * 0.06), `${packs} packs, ${what}: ${is}, reckoned ${want}`);
    const eggs = packs! / 1.5, chambers = packs === 10 ? 6 : 12; // working all the time: fewer than stand
    const food = (eggs / 1.5) * 30 + chambers * 15;
    near(nutrients!, food, 'nutrients');
    near(bioflux!, packs! / 1.5 + food / 12, 'bioflux'); // 5 bioflux are 60 nutrients
    near(yumako!, (bioflux! / 6) * 15 / 3, 'yumako');
    near(jellynut!, (bioflux! / 6) * 12 / 6, 'jellynut');
  }
});

/** Kilograms of one, from item.lua of the game or by its rule for items without a weight. */
const KG: Record<string, number> = {
  'iron-plate': 1, 'copper-plate': 1, 'steel-plate': 2.5, 'electronic-circuit': 0.5, 'processing-unit': 10 / 3, 'electric-engine-unit': 2.5, 'low-density-structure': 5, 'rocket-fuel': 10,
  'big-mining-drill': 50, substation: 20, 'big-electric-pole': 20, 'gun-turret': 20, roboport: 100, 'logistic-robot': 20, 'requester-chest': 20, 'passive-provider-chest': 20, 'steel-chest': 20,
  'fast-transport-belt': 10, 'heating-tower': 100, 'artillery-turret': 200, 'artillery-shell': 100, 'assembling-machine-2': 20, 'electric-furnace': 20,
};
const loads = table('Rocket').map((r) => ({ rocket: r[0]!, load: parts(r[1]!), kg: Number(r[2]) }));

test('each rocket weighs what its row says and no more than 1000 kg', () => {
  for (const { rocket, load, kg } of loads) {
    const sum = load.reduce((n, [item, count]) => { assert.ok(KG[item], item); return n + count * KG[item]!; }, 0);
    assert.ok(Math.abs(sum - kg) < 1, `rocket ${rocket}: ${sum}`);
    assert.ok(sum <= 1000, rocket);
  }
});

test('nothing on the cell stands on another thing, and it is powered', () => {
  const stands: { name: string; x: number; y: number; w: number; h: number }[] = [];
  const add = (name: string, at: { x: number; y: number }[], w: number, h = w) => at.forEach((p) => stands.push({ name, ...p, w, h }));
  for (const r of table('biochamber | At')) add('biochamber', places(r[1]!), 3);
  for (const r of table('fast-inserter carries')) add('fast-inserter', places(r[2]!), 1);
  const size: Record<string, [number, number]> = { substation: [2, 2], roboport: [4, 4], boiler: [3, 2], 'steam-engine': [3, 5], 'gun-turret': [2, 2] };
  for (const r of table('Other parts')) { const name = r[0]!.split(',')[0]!; add(name, places(r[1]!), ...(size[name] ?? [1, 1])); }
  for (let x = -3.5; x <= 13.5; x++) add('fast-transport-belt', [{ x, y: 0.5 }], 1);
  const taken = new Map<string, string>();
  for (const e of stands) for (let x = e.x - e.w / 2 + 0.5; x < e.x + e.w / 2; x++) for (let y = e.y - e.h / 2 + 0.5; y < e.y + e.h / 2; y++) {
    assert.equal(taken.get(`${x},${y}`), undefined, `${e.name} at ${e.x}, ${e.y}`);
    taken.set(`${x},${y}`, e.name);
  }
  assert.equal(taken.get('4.5,5.5'), undefined, 'the water pipe of E');
  const poles = stands.filter((e) => e.name === 'substation');
  assert.ok(Math.hypot(poles[0]!.x - poles[1]!.x, poles[0]!.y - poles[1]!.y) <= 18);
  for (const e of stands.filter((s) => ['fast-inserter', 'roboport', 'steam-engine'].includes(s.name))) assert.ok(poles.some((p) => Math.abs(p.x - e.x) < 9 + e.w / 2 && Math.abs(p.y - e.y) < 9 + e.h / 2), `${e.name} at ${e.x}, ${e.y}`);
  // every inserter takes from one thing and drops on another
  const step = { north: [0, -1], south: [0, 1], east: [1, 0], west: [-1, 0] } as const;
  const count: Record<string, number> = {};
  for (const e of stands) count[e.name] = (count[e.name] ?? 0) + 1;
  for (const r of table('fast-inserter carries')) for (const p of places(r[2]!)) {
    const [dx, dy] = step[r[0] as keyof typeof step];
    for (const k of [-1, 1]) assert.match(taken.get(`${p.x + k * dx},${p.y + k * dy}`) ?? '', /biochamber|belt|chest|boiler/, `inserter at ${p.x}, ${p.y}`);
  }
  // rockets 1 and 2 carry it: the biochambers, inserters, engines and pipes are crafted there
  const have: Record<string, number> = {};
  for (const l of loads.slice(0, 2)) for (const [item, n] of l.load) have[item] = (have[item] ?? 0) + n;
  for (const n of ['substation', 'roboport', 'requester-chest', 'passive-provider-chest', 'steel-chest', 'fast-transport-belt', 'gun-turret']) assert.ok((have[n] ?? 0) >= count[n]!, `${n}: ${count[n]}`);
  assert.equal(count['fast-inserter'], 23);
  const second = Object.fromEntries(loads[1]!.load);
  assert.ok(second['iron-plate']! >= 23 * 5 && second['electronic-circuit']! >= 23 * 3);
});

test('what the end of the belt gets can burn, and the text says what cannot', () => {
  const end = table('fast-inserter carries').find((r) => r[0] === 'east' && r[2] === '14.5, 0.5')![1]!.split(', ');
  for (const item of [...end, 'yumako', 'jellynut', 'yumako-mash', 'jelly', 'yumako-seed', 'jellynut-seed']) assert.equal(game.fuels[item]!.category, 'chemical', item);
  for (const item of ['nutrients', 'bioflux']) assert.notEqual(game.fuels[item]!.category, 'chemical', item);
  assert.match(book.body, /They do not burn nutrients and bioflux/);
});
