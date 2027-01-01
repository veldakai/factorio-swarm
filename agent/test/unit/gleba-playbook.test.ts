// The Gleba playbook against the game data: recipes, technologies, rates, rocket loads and the places of the cell. Nobody has played it yet.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { loadPlaybook } from '../../src/playbooks.ts';
import { BOARD_TOOLS } from '../../src/board-tools.ts';
import { defaultTools } from '../../src/tools.ts';
import { playbookPath } from '../../src/playbooks.ts';

type Part = { name: string; amount: number };
type Game = { version: string; recipes: Record<string, { time: number; categories: string[]; ingredients: Part[]; results: Part[] }>; techs: Record<string, { trigger: boolean; prerequisites: string[] }>; fuels: Record<string, { category: string; joules: number }>; machines: Record<string, { speed: number }>; tiers: Record<string, { size?: string; wire?: number; rate?: number }> };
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
  'iron-plate': 1, 'copper-plate': 1, 'steel-plate': 2.5, 'electronic-circuit': 0.5, 'processing-unit': 10 / 3, 'low-density-structure': 5, 'rocket-fuel': 10,
  'big-mining-drill': 50, substation: 20, 'big-electric-pole': 20, 'gun-turret': 20, roboport: 100, 'logistic-robot': 20, 'requester-chest': 20, 'passive-provider-chest': 20, 'steel-chest': 20,
  'fast-transport-belt': 10, 'heating-tower': 100, 'artillery-turret': 200, 'artillery-shell': 100,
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

/** What one of an item takes, down to the goods the rockets carry and stone. */
function raw(item: string, n: number, into: Record<string, number> = {}): Record<string, number> {
  const r = game.recipes[item];
  if (['iron-plate', 'copper-plate', 'steel-plate', 'electronic-circuit', 'stone'].includes(item) || !r) { into[item] = (into[item] ?? 0) + n; return into; }
  const crafts = Math.ceil(n / r.results.find((p) => p.name === item)!.amount);
  for (const i of r.ingredients) raw(i.name, i.amount * crafts, into);
  return into;
}
const hour = book.body.slice(book.body.indexOf('## The first hour'), book.body.indexOf('## The cell'));

test('E run by hand: the fuel lasts, no slot takes more than a stack, eggs and nutrients suffice for the other five', () => {
  const STACK: Record<string, number> = { nutrients: 100, 'yumako-mash': 100, 'pentapod-egg': 20 }; // item.lua
  const burns = game.fuels.nutrients!.joules / 500_000; // the biochamber takes 500 kW
  let fuel = 0, eggs = 1, nutrients = 5, crafts = 0, recipe = '';
  for (const [runs, put, fed, seconds, take] of table('E runs') as [string, string, string, string, string][]) {
    if (game.recipes[runs]) { recipe = runs; crafts = 0; } // the bonus bar starts with the recipe
    const r = game.recipes[recipe]!, first = parts(put)[0]!, main = r.results[0]!;
    const n = first[1] / r.ingredients.find((i) => i.name === first[0])!.amount;
    for (const [item, amount] of parts(put)) {
      assert.ok(amount <= STACK[item]!, `${runs}: ${amount} ${item}`);
      assert.equal(amount, n * r.ingredients.find((i) => i.name === item)!.amount, runs);
    }
    assert.equal(Number(seconds), (n * r.time) / game.machines.biochamber!.speed, runs);
    for (let round = 0; round < (Number(/(\d+) times/.exec(runs)?.[1]) || 1); round++) {
      const more = parts(fed)[0]?.[1] ?? 0, used = Number(seconds) / burns;
      fuel += more;
      assert.ok(fuel >= used && fuel <= STACK.nutrients!, `${runs}: fuel ${fuel}, burns ${used}`);
      fuel -= used;
      const bonus = Math.floor((crafts + n) / 2) - Math.floor(crafts / 2);
      crafts += n;
      const made = main.name === 'pentapod-egg' ? 2 * n + bonus : main.amount * (n + bonus); // the egg put in is not multiplied
      assert.deepEqual(parts(take), [[main.name, made]], runs);
      assert.ok(made <= STACK[main.name]!, runs);
      for (const [item, amount] of parts(put)) if (item === 'nutrients') nutrients -= amount; else if (item === 'pentapod-egg') { assert.ok(eggs >= amount, runs); eggs -= amount; }
      nutrients -= more;
      if (main.name === 'nutrients') nutrients += made; else eggs += made;
      assert.ok(nutrients >= 0, runs);
    }
  }
  assert.deepEqual([eggs, nutrients], [7, 210]);
  assert.match(hour, /7 eggs.*210 nutrients/);
  assert.ok(nutrients >= 5 * 5 + 5 * 20 && eggs >= 5 + 1);
});

test('E by hand goes through put_in_slot, each item in the slot its recipe gives it', () => {
  const props = (defaultTools().specs().find((s) => s.name === 'put_in_slot')!.input_schema as { properties: Record<string, { description?: string }> }).properties;
  for (const p of ['role', 'slot', 'item', 'n']) assert.ok(props[p], p);
  assert.match(props.role!.description!, /"input"/);
  const slot = (recipe: string, item: string) => game.recipes[recipe]!.ingredients.filter((i) => !(i as Part & { fluid?: boolean }).fluid).findIndex((i) => i.name === item) + 1;
  const text = hour.slice(hour.indexOf('**E by hand.**'), hour.indexOf('| E runs |'));
  assert.match(text, /"Put in": `put_in_slot`\*\*, role input, with n: /);
  assert.match(text, /Fuel: `insert_into`/);
  assert.ok(text.includes(`yumako-mash slot ${slot('nutrients-from-yumako-mash', 'yumako-mash')}; pentapod-egg slot ${slot('pentapod-egg', 'pentapod-egg')}, nutrients slot ${slot('pentapod-egg', 'nutrients')} (\`insert_into\` fills the fuel slot).`));
  assert.ok(hour.includes(`by \`put_in_slot\` one back into E (slot ${slot('pentapod-egg', 'pentapod-egg')}), one into S (slot ${slot('agricultural-science-pack', 'pentapod-egg')})`));
  assert.match(table('You see').find((r) => r[0] === 'E has no egg')![2]!, /^`put_in_slot` an egg, input slot 1;/);
  // why: insert_into gives the fuel slot whatever has a fuel value
  for (const item of ['yumako-mash', 'pentapod-egg', 'nutrients']) assert.ok(game.fuels[item]!.joules > 0, item);
});

test('the spoilage is enough also with one egg only, and rotted nutrients have a way back', () => {
  const [, crafts, jelly, spoilage] = /`craft` (\d+) jellynut-processing: (\d+) jelly, after 4 minutes (\d+) spoilage/.exec(hour)!.map(Number) as number[];
  const each = game.recipes['jellynut-processing']!.results.find((p) => p.name === 'jelly')!.amount, takes = game.recipes['nutrients-from-spoilage']!.ingredients[0]!.amount;
  assert.deepEqual([jelly, spoilage], [crafts! * each, crafts! * each]);
  const rounds = [...hour.matchAll(/`craft` (\d+) nutrients-from-spoilage/g)].map((m) => Number(m[1]) * takes); // step 3 and step 6
  const second = Number(/10 new nutrients from the other (\d+) spoilage/.exec(hour)![1]);
  assert.deepEqual([...rounds, second], [100, 100, 10 * takes]);
  assert.equal(spoilage! - rounds[0]!, Number(/Keep (\d+) spoilage/.exec(hour)![1]));
  assert.ok(spoilage! >= rounds[0]! + rounds[1]! + second);
  assert.ok(crafts! <= 10 * 50, 'ten jellystem give 50 each');
  assert.match(hour, new RegExp(`Rotted\\?\\*\\* Row "no fuel" at the end, its 5 nutrients from ${5 * takes} spoilage`));
  assert.match(table('You see')[0]!.join(' '), /no fuel.*40 mash and 5 nutrients/);
});

test('landfill comes after the stone for it, before the first biochamber', () => {
  const [, stone, landfill] = /`take_from` the steel-chest (\d+) stone, `craft` (\d+) landfill/.exec(hour)!.map(Number) as number[];
  assert.equal(stone, landfill! * game.recipes.landfill!.ingredients[0]!.amount);
  assert.ok(landfill! >= 6 + 2, 'six biochambers, two towers');
  assert.equal(hour.match(/\d+ landfill/g)!.length, 1);
  const at = hour.indexOf('10 landfill');
  assert.ok(at > hour.indexOf('\n4. ') && at < hour.indexOf('\n5. '));
});

test('rockets 1 and 2 hold what the first hour crafts, with iron for the pipes', () => {
  const need: Record<string, number> = {}, have: Record<string, number> = {};
  for (const l of loads.slice(0, 2)) for (const [item, n] of l.load) have[item] = (have[item] ?? 0) + n;
  const plant = /`craft` offshore-pump, ([^.]*)\./.exec(hour)![1]!;
  assert.deepEqual(parts(plant).map((p) => p[0]), ['boiler', 'steam-engine', 'medium-electric-pole', 'steel-chest']);
  for (const [item, n] of parts(plant)) raw(item, n, need);
  assert.equal(need.stone, 10);
  assert.match(hour, /gather` 10 stone by hand/);
  raw('offshore-pump', 1, need);
  const magazines = Number(/(\d+) firearm-magazine/.exec(hour)![1]), better = Number(/piercing-rounds-magazine, count (\d+)/.exec(hour)![1]);
  assert.ok(magazines >= have['gun-turret']! * 5 + 20 && have['gun-turret'] === 12);
  raw('firearm-magazine', magazines, need);
  for (const i of game.recipes['piercing-rounds-magazine']!.ingredients) if (i.name !== 'firearm-magazine') raw(i.name, i.amount * better, need);
  raw('fast-inserter', 23, need);
  for (const [item, n] of [['iron-plate', 20], ['electronic-circuit', 5]] as const) raw(item, 6 * n, need); // six biochambers
  for (const [item, n] of [['steel-plate', 10], ['electronic-circuit', 3]] as const) raw(item, 2 * n, need); // two towers
  for (const item of ['copper-plate', 'steel-plate', 'electronic-circuit']) assert.ok(have[item]! >= need[item]!, `${item}: ${need[item]}`);
  assert.ok(have['iron-plate']! - need['iron-plate']! >= 60, `iron-plate: ${need['iron-plate']}`);
});

test('the poles have the wire and the ground of the game, and enough of them are there', () => {
  for (const [who, wire, feeds] of table('Pole') as [string, string, string][]) {
    const [name, count] = who.split(', '), tier = game.tiers[name!]!;
    assert.equal(Number(wire), tier.wire, name);
    assert.equal(parseInt(feeds), 2 * tier.rate!, name);
    const carried = loads.slice(0, 2).flatMap((l) => l.load).find(([item]) => item === name)?.[1];
    assert.ok(carried === undefined ? hour.includes(`${count} ${name}`) : carried >= Number(count), name);
  }
});

test('the text stays short enough for a small context', () => {
  const all = fs.readFileSync(playbookPath('gleba-base'), 'utf8');
  assert.ok(all.length <= 13_000, String(all.length));
});

test('what the end of the belt gets can burn, and the text says what cannot', () => {
  const end = table('fast-inserter carries').find((r) => r[0] === 'east' && r[2] === '14.5, 0.5')![1]!.split(', ');
  for (const item of [...end, 'yumako', 'jellynut', 'yumako-mash', 'jelly', 'yumako-seed', 'jellynut-seed']) assert.equal(game.fuels[item]!.category, 'chemical', item);
  for (const item of ['nutrients', 'bioflux']) assert.notEqual(game.fuels[item]!.category, 'chemical', item);
  assert.match(book.body, /They do not burn nutrients and bioflux/);
});
