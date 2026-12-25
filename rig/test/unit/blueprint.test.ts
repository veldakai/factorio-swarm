// The blueprint string of a mall cell: decoded and compared field by field with the owner's cell, and its fields with the strings and
// the runtime docs the game itself ships. That the game takes the string only a client can show.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { inflateSync } from 'node:zlib';
import { cellBlueprint, cellFaults, cellOf, decodeBlueprint, encodeBlueprint, requestFor, requestsFor, RED, tooLittle, versionNumber, type Blueprint, type CellSpec } from '../../src/blueprint.ts';
import { APP } from '../../src/paths.ts';

/** The owner's own cell: laser turrets, one craft is 20 steel, 12 batteries and 20 circuits. */
const TURRET: CellSpec = {
  item: 'laser-turret', recipe: 'laser-turret', machine: 'assembling-machine-2', target: 50, full: 2400,
  requests: [['steel-plate', 20], ['battery', 12], ['electronic-circuit', 20]].map(([name, n]) => ({ name: String(name), count: requestFor(Number(n)) })),
};
const f = (index: number, name: string, count: number) => ({ index, name, quality: 'normal', comparator: '=', count });

test('the string decodes to the owner\'s cell, every field', () => {
  const text = encodeBlueprint(cellBlueprint(TURRET, '2.1.28'));
  assert.match(text, /^0[A-Za-z0-9+/]+=*$/); // nothing the import box could read as a key or a line end
  // Decoded here by hand, not by the module under test.
  const json = JSON.parse(inflateSync(Buffer.from(text.slice(1), 'base64')).toString('utf8'));
  assert.deepEqual(json, { blueprint: {
    icons: [{ signal: { name: 'laser-turret' }, index: 1 }],
    entities: [
      { entity_number: 1, name: 'assembling-machine-2', position: { x: 0.5, y: 0.5 }, recipe: 'laser-turret', recipe_quality: 'normal' },
      { entity_number: 2, name: 'requester-chest', position: { x: -0.5, y: 3.5 }, request_filters: { sections: [{ index: 1, filters: [f(1, 'steel-plate', 22), f(2, 'battery', 13), f(3, 'electronic-circuit', 22)] }], request_from_buffers: true } },
      { entity_number: 3, name: 'inserter', position: { x: -0.5, y: 2.5 }, direction: 8, control_behavior: { circuit_enabled: true, circuit_condition: { first_signal: { name: 'laser-turret' }, constant: 50, comparator: '<' } } },
      { entity_number: 4, name: 'buffer-chest', position: { x: 1.5, y: 3.5 }, request_filters: { sections: [{ index: 1, filters: [f(1, 'laser-turret', 2400)] }] }, control_behavior: { read_contents: true } },
      { entity_number: 5, name: 'inserter', position: { x: 1.5, y: 2.5 } },
    ],
    wires: [[3, 1, 4, 1]],
    item: 'blueprint', label: 'mall laser-turret', version: 562954250223616,
  } });
  assert.deepEqual(decodeBlueprint(text), json.blueprint);
});

test('requests: a craft and a tenth, at least one more', () => {
  assert.deepEqual([1, 5, 9, 10, 12, 20, 100].map(requestFor), [2, 6, 10, 11, 13, 22, 110]);
});

test('goods that flow: a minute of work, at least five crafts, full robot loads', () => {
  const list = (o: Record<string, number>) => Object.entries(o).map(([name, amount]) => ({ name, amount })), counts = (l: { count: number }[]) => l.map((x) => x.count);
  const flow = { built: false, load: 4 };
  assert.deepEqual(counts(requestsFor(list({ 'electronic-circuit': 2, 'plastic-bar': 2, 'copper-cable': 4 }), { ...flow, seconds: 8 })), [16, 16, 32]); // advanced-circuit on assembling-machine-2: 7.5 crafts a minute
  assert.deepEqual(counts(requestsFor(list({ 'copper-plate': 1 }), { ...flow, seconds: 0.5 / 0.75 })), [92]); // copper-cable: 90 crafts
  assert.deepEqual(counts(requestsFor(list({ 'advanced-circuit': 5, 'electronic-circuit': 5 }), { ...flow, seconds: 60 })), [28, 28], 'five crafts, however slow');
  assert.deepEqual(counts(requestsFor(list({ stone: 50 }), { ...flow, seconds: 0.5 })), [500], 'no more than about 500 pieces');
});

test('dear parts of things made rarely: one or two crafts, nothing is hoarded', () => {
  const list = (...n: number[]) => n.map((amount, i) => ({ name: `part-${i}`, amount })), counts = (n: number[], built = true, seconds = 1) => requestsFor(list(...n), { built, load: 4, seconds }).map((x) => x.count);
  assert.deepEqual(counts([45, 45, 45]), [50, 50, 50]); // roboport
  assert.deepEqual(counts([20, 12, 20]), [22, 13, 22]); // laser turret, the owner's own cell
  assert.deepEqual(counts([1000, 1000, 200, 1000, 1000]), [1100, 1100, 220, 1100, 1100]); // rocket silo
  assert.deepEqual(counts([10, 5, 6]), [20, 12, 12]); // substation: two
  assert.deepEqual(counts([1, 1, 1]), [8, 8, 8]); // inserter: five, they cost nothing
  assert.deepEqual([counts([25, 25]), counts([25, 26]), counts([5, 5]), counts([5, 6])], [[52, 52], [28, 29], [28, 28], [12, 12]], 'the limits: 50 and 10 pieces');
  assert.deepEqual([counts([100], false, 60), counts([101], false, 60)], [[500], [111]], 'over 100 pieces anything gets one craft');
});

test('too little is under half', () => {
  assert.deepEqual([tooLittle([{ name: 'a', count: 8 }], [{ name: 'a', count: 16 }]), tooLittle([{ name: 'a', count: 7 }], [{ name: 'a', count: 16 }]), tooLittle([], [{ name: 'a', count: 1 }])], [[], [{ name: 'a', count: 7, want: 16 }], [{ name: 'a', count: 0, want: 1 }]]);
});

test('the version is 16 bits each', () => {
  const v = BigInt(versionNumber('2.1.28'));
  assert.deepEqual([v >> 48n, (v >> 32n) & 0xffffn, (v >> 16n) & 0xffffn, v & 0xffffn], [2n, 1n, 28n, 0n]);
});

test('a cell read back has no fault; each changed setting is named', () => {
  const made = (change: (b: Blueprint) => void = () => {}) => {
    const b = structuredClone(cellBlueprint(TURRET, '2.1.28'));
    change(b);
    const c = cellOf(b.entities, b.wires);
    return [...cellFaults(c.cell, TURRET), ...(c.extra ? ['extra'] : [])];
  };
  assert.deepEqual(made(), []);
  const one = (change: (b: Blueprint) => void, say: RegExp) => { const l = made(change); assert.equal(l.length, 1, l.join('; ')); assert.match(l[0], say); };
  const e = (b: Blueprint, k: number) => b.entities[k];
  one((b) => { e(b, 0).recipe = 'gun-turret'; }, /recipe gun-turret instead of laser-turret/);
  one((b) => { e(b, 1).request_filters!.sections[0].filters[1].count = 12; }, /requests 12 battery.* instead of 13 battery/);
  one((b) => { delete e(b, 1).request_filters!.request_from_buffers; }, /"request from buffer chests" is off/);
  one((b) => { delete e(b, 2).direction; }, /direction 0 instead of 8/);
  one((b) => { (e(b, 2).control_behavior as any).circuit_condition.constant = 49; }, /laser-turret < 49 instead of laser-turret < 50/);
  one((b) => { (e(b, 2).control_behavior as any).circuit_enabled = false; }, /condition none/);
  one((b) => { b.wires = []; }, /no red wire/);
  one((b) => { b.wires[0][1] = b.wires[0][3] = 2; }, /no red wire/); // a green one
  one((b) => { e(b, 3).request_filters!.sections[0].filters[0].count = 50; }, /requests 50 laser-turret instead of 2400/);
  one((b) => { (e(b, 3).control_behavior as any).read_contents = false; }, /not read onto the wire/);
  one((b) => { e(b, 4).direction = 8; }, /direction 8 instead of 0/);
  one((b) => { e(b, 4).control_behavior = structuredClone(e(b, 2).control_behavior); }, /should have none/);
  one((b) => { b.entities.pop(); }, /missing/);
  one((b) => { b.entities.push({ entity_number: 6, name: 'inserter', position: { x: 5.5, y: 5.5 } }); }, /extra/);
});

const DOC = path.join(APP, 'Contents/doc-html/runtime-api.json');
test('every field of the cell is one the game\'s runtime docs name', { skip: !fs.existsSync(DOC) && 'no game here' }, () => {
  const concepts = JSON.parse(fs.readFileSync(DOC, 'utf8')).concepts as { name: string; type: any }[];
  const names = (n: string, group?: string): string[] => {
    const t = concepts.find((c) => c.name === n)!.type;
    return [...t.parameters, ...(group ? t.variant_parameter_groups.find((g: any) => g.name === group).parameters : [])].map((p: any) => p.name);
  };
  const within = (o: object, allowed: string[], what: string) => assert.deepEqual(Object.keys(o).filter((k) => !allowed.includes(k)), [], what);
  const kind: Record<string, [string, string?]> = { 'assembling-machine-2': ['assembling-machine'], inserter: ['inserter', 'InserterBlueprintControlBehavior'], 'requester-chest': ['logistic-container'], 'buffer-chest': ['logistic-container', 'LogisticContainerBlueprintControlBehavior'] };
  for (const e of cellBlueprint(TURRET, '2.1.28').entities) {
    const [group, control] = kind[e.name];
    within(e, names('BlueprintEntity', group), e.name);
    if (e.control_behavior) within(e.control_behavior, names(control!), `${e.name} control`);
    const w = e.control_behavior?.circuit_condition as object | undefined;
    if (w) within(w, names('CircuitCondition'), 'condition');
    if (e.request_filters) {
      within(e.request_filters, names('BlueprintLogisticSections'), 'requests');
      for (const s of e.request_filters.sections) for (const x of s.filters) within(x, names('BlueprintLogisticFilter'), 'filter');
    }
  }
});

const DATA = path.join(APP, 'Contents/data');
test('the strings in the game\'s own data have the same shape', { skip: !fs.existsSync(DATA) && 'no game here' }, () => {
  const all: Blueprint[] = [];
  for (const file of ['base/prototypes/tips-and-tricks-simulations.lua', 'base/prototypes/factoriopedia-simulations.lua', 'space-age/prototypes/tips-and-tricks-simulations.lua']) {
    for (const m of fs.readFileSync(path.join(DATA, file), 'utf8').matchAll(/["'[](0e[A-Za-z0-9+/=]{40,})/g)) { const b = decodeBlueprint(m[1]); if (b) all.push(b); }
  }
  assert.ok(all.length > 20, `only ${all.length} strings`);
  const mine = cellBlueprint(TURRET, '2.1.28'), entities = all.flatMap((b) => b.entities ?? []);
  assert.ok(all.every((b) => b.item === mine.item && Array.isArray(b.icons)));
  // The filters of a request, key for key: the game's own buffer chest has exactly these.
  const theirs = entities.find((e) => e.name === 'buffer-chest' && e.request_filters)!.request_filters!.sections[0];
  const ours = mine.entities[3].request_filters!.sections[0];
  assert.deepEqual([Object.keys(ours).sort(), Object.keys(ours.filters[0]).sort()], [Object.keys(theirs).sort(), Object.keys(theirs.filters[0]).sort()]);
  assert.ok(entities.some((e) => e.request_filters?.request_from_buffers === true), 'request_from_buffers stands beside the sections');
  // A red wire between two circuit parts, and a condition with the same three keys.
  assert.ok(all.some((b) => b.wires?.some((w) => w.length === 4 && w[1] === RED && w[3] === RED)));
  const cond = entities.map((e) => e.control_behavior?.circuit_condition as object | undefined).find(Boolean)!;
  assert.deepEqual(Object.keys(mine.entities[2].control_behavior!.circuit_condition as object).sort(), Object.keys(cond).sort());
  assert.ok(Math.max(...all.map((b) => b.version)) <= mine.version, 'no string of the game is newer than the game');
});
