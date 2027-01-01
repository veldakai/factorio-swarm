// robot_build: what the look at the place means (reach, power, stock, danger), why a ghost waits, and that a call draws once, sets the
// direction, and leaves the map however it ends.
import './skip-waits.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { beyond, bringLines, check, nearestFit, outOfReach, REACH, robotBuild, SPAN, tooFar, whyWaits, type Part, type Reach, type RobotBuildHands } from '../../src/routines/robot-build.ts';
import { groundOf, mark, TAKEN } from '../../src/routines/belt-route.ts';
import type { Site } from '../../src/routines/build-plan.ts';
import type { Proto } from '../../src/build.ts';
import type { Chest } from '../../src/robots.ts';

const box = (r: number) => ({ left_top: { x: -r, y: -r }, right_bottom: { x: r, y: r } });
const PROTOS: Record<string, Proto> = Object.fromEntries(([
  ['laser-turret', 2, 0.7, { wireReach: 9 }], ['gun-turret', 2, 0.7, {}], ['transport-belt', 1, 0.4, { supportsDirection: true }], ['medium-electric-pole', 1, 0.15, { supplyArea: 3.5, wireReach: 9 }],
  ['artillery-turret', 3, 1.45, { supportsDirection: true }],
] as const).map(([name, w, r, more]) => [name, { name, item: name, supportsDirection: false, box: box(r), tileWidth: w, tileHeight: w, fluidboxes: [], ...more }]));
const part = (name: string, x: number, y: number, dir = 0): Part => {
  const proto = PROTOS[name]!, b = proto.box;
  return { name, x, y, dir, rotates: proto.supportsDirection, turns: proto.supportsDirection, item: name, index: 0, proto, position: { x, y }, box: { left_top: { x: x + b.left_top.x, y: y + b.left_top.y }, right_bottom: { x: x + b.right_bottom.x, y: y + b.right_bottom.y } } };
};
const PORT = { x: 0, y: 0, half: 55, on: true, net: 1 };
const reach = (parts: Part[], more: Partial<Reach> = {}): Reach => ({
  platform: false, spots: parts.map((p) => ({ electric: p.name === 'laser-turret', kind: p.name === 'gun-turret' ? 'ammo-turret' : 'x', charted: true })),
  ports: [PORT], nets: [{ id: 1, free: 5, all: 20, supply: { 'laser-turret': 10, 'gun-turret': 10, 'medium-electric-pole': 10, 'transport-belt': 10 } }], poles: [], foes: [], units: 0, ...more });
const free = (parts: Part[]): Site[] => parts.map(() => ({ type: 'x', hits: [], water: false }));
const look = (parts: Part[], more: Partial<Reach> = {}, sites = free(parts), chests: Chest[] = []) => check(parts, sites, reach(parts, more), { chests }, [], []);

test('a place on the edge of the square is reached, half a tile more is not: the nearest roboport and the tiles beyond are named', () => {
  assert.equal(beyond(PORT, { x: 55, y: -55 }), 0);
  assert.equal(outOfReach([part('laser-turret', 55, 0)], reach([])), undefined);
  assert.match(outOfReach([part('laser-turret', 55.5, 0)], reach([]))!, /1 of 1 places lie outside .* 1 tiles beyond the square of the nearest roboport, at 0, 0/);
  assert.match(outOfReach([part('laser-turret', 80, 0), part('laser-turret', 0, 0)], reach([], { ports: [PORT, { ...PORT, x: -90 }] }))!, /1 of 2 .* 80, 0: 25 tiles beyond .* at 0, 0/);
});

test('a roboport without power, none at all, or no robots: said, nothing else is asked of the plan', () => {
  const p = [part('laser-turret', 10, 0)];
  assert.match(outOfReach(p, reach(p, { ports: [{ ...PORT, on: false, net: undefined }] }))!, /at 0, 0 would reach laser-turret at 10, 0, but it has no power/);
  assert.match(outOfReach(p, reach(p, { ports: [] }))!, /no roboport on this planet/);
  assert.match(outOfReach(p, reach(p, { nets: [{ id: 1, free: 0, all: 0, supply: {} }] }))!, /no construction robots/);
});

test('power: a pole of the list or a standing one whose square touches the turret; without one it is said', () => {
  const t = part('laser-turret', 10, 0), noPower = (l: Part[], more: Partial<Reach> = {}) => look(l, more).notes.some((n) => /^no power/.test(n));
  assert.equal(noPower([t]), true);
  assert.equal(noPower([t, part('medium-electric-pole', 6.5, 0.5)]), false);
  assert.equal(noPower([t], { poles: [{ x: 6.5, y: 0.5, half: 3.5, wire: 9 }] }), false);
  assert.equal(noPower([t], { poles: [{ x: 5.8, y: 0.5, half: 3.5, wire: 9 }] }), true); // ends just where the turret begins
  assert.ok(!look([t, part('laser-turret', 40, 0)]).notes.some((n) => /will not join/.test(n)), 'a turret has a wire too and is no pole');
});

test('a nest near is no reason to refuse, it is said; a worm counts at exactly its range', () => {
  const p = [part('laser-turret', 10, 0)], worm = (x: number) => look(p, { foes: [{ name: 'big-worm-turret', x, y: 0, worm: true, range: 38 }] });
  assert.deepEqual(worm(48).stop, []);
  assert.match(worm(48).notes.join(' '), /in danger: 1 big-worm-turret .* do not walk there/);
  assert.match(worm(48).notes.join(' '), /big-worm-turret at 48, 0, 38 tiles from it; it shoots 38 tiles far\. Robots/);
  assert.doesNotMatch(worm(48.1).notes.join(' '), /in danger/);
  // a nest is nearer, and of two worms the nearest gives the range
  const foes = [{ name: 'biter-spawner', x: 20, y: 0, worm: false }, { name: 'big-worm-turret', x: 45, y: 0, worm: true, range: 38 }, { name: 'medium-worm-turret', x: 30, y: 0, worm: true, range: 30 }];
  assert.match(look(p, { foes }).notes.join(' '), /the nearest biter-spawner at 20, 0, 10 tiles from it; the nearest worm, a medium-worm-turret, is 20 tiles from it and shoots 30 tiles far\./);
  assert.doesNotMatch(look(p, { foes: foes.slice(0, 1) }).notes.join(' '), /shoots/);
});

test('what stands is skipped, a tree is cleared, another ghost or thing stops, gun turrets are said to stay empty', () => {
  const l = [part('gun-turret', 0, 0), part('gun-turret', 4, 0), part('gun-turret', 8, 0), part('gun-turret', 12, 0)], sites = free(l);
  sites[0] = { ...sites[0]!, there: { name: 'gun-turret', direction: 4 } };
  sites[1] = { ...sites[1]!, hits: [{ name: 'tree-01', type: 'tree', position: { x: 4, y: 0 }, natural: true }] };
  sites[2] = { ...sites[2]!, hits: [{ name: 'small-biter', type: 'unit', position: { x: 8, y: 0 }, natural: false }] };
  const c = look(l, {}, sites);
  assert.deepEqual([c.stop, c.todo.map((p) => p.x), [...c.trees].map((p) => p.x)], [[], [4, 8, 12], [4]]);
  assert.match(c.notes.join(' '), /do not load 4 gun-turret/);
  assert.match(c.notes.join(' '), /storage chest/);
  sites[3] = { ...sites[3]!, hits: [{ name: 'stone-furnace', type: 'furnace', position: { x: 12, y: 0 }, natural: false }] };
  assert.match(look(l, {}, sites).stop[0]!, /12, 0: stone-furnace stands there/);
  const r = reach(l);
  r.spots[1]!.ghost = { name: 'radar', dir: 0, same: false };
  assert.match(check(l, free(l), r, { chests: [] }, [], []).stop[0]!, /ghost of radar/);
});

test('ghosts drawn before are not drawn again but still need their item; bring names the chest that holds it, else the nearest that takes it', () => {
  const l = Array.from({ length: 12 }, (_, i) => part('laser-turret', 2 * i, 0)), r = reach(l);
  r.spots[0]!.ghost = { name: 'laser-turret', dir: 0, same: true };
  const c = check(l, free(l), r, { chests: [] }, [], []);
  assert.deepEqual([c.todo.length, c.lack], [11, { 'laser-turret': 2 }]);
  const chest = (name: string, mode: string, x: number, more: Partial<Chest> = {}): Chest => ({ name, mode, position: { x, y: 0 }, network: 1, items: [], ...more });
  const near = chest('storage-chest', 'storage', 1), other = chest('storage-chest', 'storage', 0, { filter: 'coal' }), holds = chest('passive-provider-chest', 'passive-provider', 20, { items: [{ name: 'laser-turret', count: 1 }] });
  assert.deepEqual(bringLines(c.lack, r, { chests: [other, near, holds] }, { x: 0, y: 0 }), ['2 laser-turret: put them into the passive-provider-chest at 20, 0']);
  assert.match(bringLines(c.lack, r, { chests: [other, near] }, { x: 0, y: 0 })[0]!, /storage-chest at 1, 0/);
  assert.match(bringLines(c.lack, r, { chests: [{ ...near, network: 2 }] }, { x: 0, y: 0 })[0]!, /none with room is in sight/);
});

test('why a ghost waits', () => {
  const p = part('laser-turret', 10, 0), o = { lacking: false, fell: false, tree: false }, net = { id: 1, free: 5, all: 20, supply: { 'laser-turret': 0 } };
  const why = (more: Partial<Reach>, x: Partial<typeof o> = {}) => whyWaits(p, reach([p], { nets: [net], ...more }), { ...o, ...x });
  assert.match(why({ ports: [] }), /no power or is gone/);
  assert.match(why({}, { fell: true }), /destroyed again/);
  assert.equal(why({}, { lacking: true }), 'no laser-turret in the network');
  assert.equal(why({}), 'a robot is on its way'); // the stock is empty because it is carried
  assert.match(why({ nets: [{ ...net, free: 0 }] }), /busy or charging/);
  assert.match(why({ units: 3 }), /3 biters/);
});

test('the read of the networks never asks get_supply_counts, which drops the client out of the game', () => {
  assert.doesNotMatch(REACH.replace(/^\s*--.*$/gm, ''), /get_supply_counts/);
});

/** A game with a roboport at 0, 0, whose robots build a ghost some reads after it was drawn. The map's middle is the plan's. */
function fake(o: { hand: string; dir?: number; builds?: boolean; ports?: unknown[]; nets?: Reach['nets']; chests?: object[]; health?: number; fails?: string; water?: { x: number; y: number }[]; /** The read of a place differs by where it is. */ there?: (list: { x: number; y: number }[]) => Partial<Reach>; /** The wider look stays zoomed out. */ zoomedOut?: boolean } ) {
  const state = { mode: 1, ghost: null as string | null, handDir: o.dir ?? 0, sent: [] as string[] };
  let at = { x: 0, y: 0 }, middle = { x: 0, y: 0 }, looks = 0;
  const things: { name: string; x: number; y: number; dir: number; ghost: boolean; age: number }[] = [];
  const reply = (code: string, a: { list?: { name: string; x: number; y: number }[] }): unknown => {
    if (o.fails && code.includes(o.fails)) throw new Error('lost');
    if (code.includes('physical_position')) return { health: o.health ?? 300, now: 0, alerts: [] };
    if (code.includes('collision_box') && code.includes('fluidbox_prototypes')) return Object.fromEntries(Object.values(PROTOS).map((p) => [p.name, { item: p.item, supports_direction: p.supportsDirection, box: p.box, tile_width: p.tileWidth, tile_height: p.tileHeight, fluidboxes: [], supply_area: p.supplyArea, wire: p.wireReach }]));
    if (code.includes('A.label')) return { names: [o.hand], tab: 0, first: true };
    if (code.includes('cursor_ghost')) return { surface: 'nauvis', mode: state.mode, zoom: 1, opened: 0, ghost: state.ghost, tick: 1 };
    if (code.includes('max_ports')) { // keeps to the cap it is asked for, as the Lua does
      const max = (argsOf(code) as { max_chests: number }).max_chests, all = o.chests ?? [];
      return { ports: [], chests: all.slice(0, max), networks: [], omitted: { ports: 0, chests: Math.max(0, all.length - max) } };
    }
    if (code.includes('A.foes')) return { ...reach(a.list!.map((l) => part(l.name, l.x, l.y))), ...(o.ports ? { ports: o.ports } : {}), ...(o.nets ? { nets: o.nets } : {}), spots: a.list!.map((l) => ({ electric: false, kind: 'x', charted: true, ghost: things.find((t) => t.ghost && t.x === l.x && t.y === l.y) && { name: l.name, dir: 0, same: true } })), ...o.there?.(a.list!) };
    if (code.includes('ghost = ghost, dir')) return a.list!.map((l) => { const t = things.find((x) => x.name === l.name && x.x === l.x && x.y === l.y); if (t && o.builds !== false && ++t.age > 6) t.ghost = false; return t ? { name: t.name, ghost: t.ghost, dir: t.dir } : false; });
    const wet = (x: number, y: number) => (o.water ?? []).some((w) => w.x === x && w.y === y);
    if (code.includes('string.format')) { const q = argsOf(code) as unknown as { x: number; y: number; w: number; h: number }; return Array.from({ length: q.h }, (_, j) => Array.from({ length: q.w }, (_, i) => (wet(q.x + i, q.y + j) ? '1' : '0')).join('')); }
    if (o.water && code.includes('o.hits[#o.hits+1]')) return a.list!.map((l) => { const p = (l as unknown as { position: { x: number; y: number } }).position; return { type: 'x', hits: [], water: wet(Math.floor(p.x), Math.floor(p.y)) }; });
    if (code.includes('o.hits[#o.hits+1]')) return a.list!.map((l) => { const b = l as unknown as { name: string; position: { x: number; y: number } }, t = things.find((x) => !x.ghost && x.x === b.position.x && x.y === b.position.y); return { type: 'x', hits: [], water: false, ...(t ? { there: { name: t.name, direction: t.dir } } : {}) }; });
    return [];
  };
  const h = {
    name: 'a', window: { w: 1280, h: 720, pxPerPt: 2 },
    bridge: { raw: async (r: { op: string; code?: string }) => { if (r.op === 'gui') return { ok: false, error: 'no' }; const code = r.code ?? '', m = /helpers\.json_to_table\((.*)\)/s.exec(code); void m; return { ok: true, result: JSON.stringify(reply(code, argsOf(code))) }; } },
    openMap: async () => { state.mode = 3; return { ok: true }; },
    closeMap: async () => { state.mode = 1; state.sent.push('close'); return { ok: true }; },
    releaseAll: async () => {},
    looks: { map: async (b: { left_top: { x: number; y: number }; right_bottom: { x: number; y: number } }) => { state.mode = o.zoomedOut && looks++ ? 2 : 3; middle = { x: (b.left_top.x + b.right_bottom.x) / 2, y: (b.left_top.y + b.right_bottom.y) / 2 }; return { ok: true }; } },
    view: async () => ({ position: middle, zoom: 1, render_mode: state.mode === 1 ? 'game' : state.mode === 2 ? 'chart' : 'chart_zoomed_in', density: 2 }),
    toScreen: (p: { x: number; y: number }) => ({ x: 640 + (p.x - middle.x) * 16, y: 340 + (p.y - middle.y) * 16 }),
    moveMouse: async (p: { x: number; y: number }) => { at = p; }, seq: async () => {}, type: async () => {},
    tap: async (k: string) => { if (k === 'open-character-gui') state.ghost = o.hand; if (k === 'clear-cursor') state.ghost = null; if (k === 'rotate') state.handDir = (state.handDir + 4) % 16; },
    click: async (p: { x: number; y: number }) => {
      at = p; state.sent.push('click');
      const x = middle.x + (at.x - 640) / 16, y = middle.y + (at.y - 340) / 16, old = things.find((t) => t.x === x && t.y === y);
      if (!state.ghost) return;
      if (old) old.dir = state.handDir; else things.push({ name: state.ghost, x, y, dir: state.handDir, ghost: true, age: 0 });
    },
  };
  return { h: h as unknown as RobotBuildHands, state, things };
}
/** The arguments of a query stand as JSON in its code (senses.ts). */
function argsOf(code: string): { list?: { name: string; x: number; y: number }[] } {
  const i = code.indexOf('{"player"');
  if (i < 0) return {};
  let depth = 0;
  for (let k = i; k < code.length; k++) { if (code[k] === '{') depth++; if (code[k] === '}' && !--depth) return JSON.parse(code.slice(i, k + 1)); }
  return {};
}
const BELTS = [0, 1, 2].map((i) => ({ name: 'transport-belt', x: 10.5 + i, y: 0.5, direction: 'east' }));

test('draws each once the right way round, tells the team first, sees it built and leaves the map; the same call again draws nothing', async () => {
  const f = fake({ hand: 'transport-belt' }), told: number[] = [];
  const r = await robotBuild(f.h, { entities: BELTS, watchSeconds: 5, drawing: async (g) => { told.push(g.length, f.things.length); } });
  assert.equal(r.ok, true, r.reason);
  assert.deepEqual([r.placed, r.finished, told], [{ 'transport-belt': 3 }, true, [3, 0]]);
  assert.deepEqual(f.things.map((t) => [t.x, t.dir]), [[10.5, 4], [11.5, 4], [12.5, 4]]);
  assert.deepEqual([f.state.mode, f.state.ghost], [1, null]);
  f.state.sent.length = 0;
  const again = await robotBuild(f.h, { entities: BELTS, watchSeconds: 5 });
  assert.deepEqual([again.ok, again.finished, f.state.sent.includes('click')], [true, true, false]);
});

test('an artillery turret with no direction asked is drawn as the hand holds it, not turned with R', async () => {
  const f = fake({ hand: 'artillery-turret', dir: 4 });
  const r = await robotBuild(f.h, { entities: [{ name: 'artillery-turret', x: 10.5, y: 0.5 }], watchSeconds: 5 });
  assert.equal(r.ok, true, r.reason);
  assert.deepEqual(f.things.map((t) => [t.name, t.dir]), [['artillery-turret', 4]]);
});

test('what the robots have not built when the time is over is said, and to leave it to them', async () => {
  const f = fake({ hand: 'transport-belt', dir: 4, builds: false });
  const r = await robotBuild(f.h, { entities: BELTS, watchSeconds: 0 });
  assert.deepEqual([r.ok, r.finished, r.line], [true, false, '0 of 3 stand, 3 are ghosts']);
  assert.match(r.next!, /do not walk there/);
  assert.equal(r.waits!.length, 3);
});

test('a dry run, a place out of reach, an unknown name and a failing read draw nothing and leave the map', async () => {
  const run = async (o: Partial<Parameters<typeof fake>[0]>, entities = BELTS, dryRun = false) => { const f = fake({ hand: 'transport-belt', ...o }); const r = await robotBuild(f.h, { entities, dryRun }); assert.deepEqual([f.things.length, f.state.mode], [0, 1]); return r; };
  assert.equal((await run({}, BELTS, true)).ok, true);
  assert.match((await run({ ports: [{ ...PORT, x: 200 }] })).reason!, /nothing was drawn: 3 of 3 places lie outside/);
  assert.match((await run({}, [{ name: 'nothing', x: 0, y: 0, direction: 'east' }])).reason!, /no entity of that name/);
  assert.match((await run({ fails: 'A.foes' })).reason!, /broke off: lost/);
});

test('a missing part names the chest that takes it, also when 100 other chests come first', async () => {
  const chest = (mode: string, x: number) => ({ name: `${mode}-chest`, position: { x, y: 3 }, mode, network: 1 });
  const chests = [...Array.from({ length: 100 }, (_, i) => chest('requester', i)), chest('passive-provider', -7)];
  const f = fake({ hand: 'transport-belt', chests, nets: [{ id: 1, free: 5, all: 20, supply: {} }] });
  const r = await robotBuild(f.h, { entities: BELTS, dryRun: true });
  assert.deepEqual(r.bring, ['3 transport-belt: put them into the passive-provider-chest at -7, 3']);
});

test('the nearest shift at which the whole list fits: free ground and a working square for each, none within 20 tiles: nothing', () => {
  const list = [part('laser-turret', 1, 1), part('laser-turret', 5, 1)], g = groundOf(-40, -40, 80, 80);
  mark(g, { x: 1, y: 1 }, TAKEN);
  assert.deepEqual(nearestFit(list, g, reach(list)), { x: 0, y: -1 });
  // the square ends at x 3: both turrets have to go west of it
  assert.deepEqual(nearestFit(list, g, reach(list, { ports: [{ ...PORT, half: 3 }] })), { x: -2, y: 0 });
  g.cells.fill(TAKEN);
  assert.equal(nearestFit(list, g, reach(list)), undefined);
});

test('a refused list on water names the shift where all of it fits', async () => {
  const f = fake({ hand: 'transport-belt', water: [{ x: 11, y: 0 }] });
  const r = await robotBuild(f.h, { entities: BELTS, dryRun: true });
  assert.equal(r.ok, false);
  assert.match(r.reason!, /^nothing was drawn: transport-belt at 11\.5, 0\.5: water there\. The whole list fits shifted by x 0, y -1 .*transport-belt at 10\.5, -0\.5 then/);
  assert.equal(f.things.length, 0);
});

test('a list wholly outside robot reach says that, and nothing about a shift', async () => {
  const f = fake({ hand: 'transport-belt', ports: [{ ...PORT, x: 200 }], nets: [] });
  const r = await robotBuild(f.h, { entities: BELTS, dryRun: true });
  assert.match(r.reason!, /3 of 3 places lie outside every construction square/);
  assert.doesNotMatch(r.reason!, /shift/i);
});

test('a shift is not named when the read there finds no robots, a nest, a worm or a ghost, or a teammate claims it', async () => {
  const shifted = (l: { y: number }[]) => l[0]!.y < 0;
  const refused = async (there: Partial<Reach>, claimed = false) => {
    const f = fake({ hand: 'transport-belt', water: [{ x: 11, y: 0 }], there: (l) => (shifted(l) ? there : {}) });
    const r = await robotBuild(f.h, { entities: BELTS, dryRun: true, claimed: async (l) => claimed && shifted(l) });
    assert.match(r.reason!, /water there/);
    return /shift/i.test(r.reason!);
  };
  assert.equal(await refused({}), true);
  assert.equal(await refused({ nets: [{ id: 1, free: 0, all: 0, supply: {} }] }), false);
  assert.equal(await refused({ foes: [{ name: 'biter-spawner', x: 20, y: 0, worm: false }] }), false);
  assert.equal(await refused({ foes: [{ name: 'big-worm-turret', x: 40, y: 0, worm: true, range: 38 }] }), false);
  assert.equal(await refused({ spots: BELTS.map(() => ({ electric: false, kind: 'x', charted: true, ghost: { name: 'radar', dir: 0, same: false } })) }), false);
  assert.equal(await refused({}, true), false);
});

test('a wider look that stays zoomed out names no shift', async () => {
  const f = fake({ hand: 'transport-belt', water: [{ x: 11, y: 0 }], zoomedOut: true });
  const r = await robotBuild(f.h, { entities: BELTS, dryRun: true });
  assert.match(r.reason!, /water there$/);
});

test('a list too wide to see is told its span, the limit and the most of it one call takes', () => {
  const at = (x: number, y: number) => ({ x, y });
  assert.equal(tooFar([at(0, 0), at(10, 10), at(20, SPAN.y), at(20, SPAN.y + 4)]),
    'nothing was drawn: the list reaches too far to see it at once: it spans 20 tiles east to west and 60 north to south, and one call takes about 100 by 56. Next: send the 3 of 4 entries with x 0 to 20 and y 0 to 56, then the rest');
  assert.match(tooFar([at(0, 0), at(SPAN.x, SPAN.y)]), /Next: split it into parts$/);
  // within the rough limit the map's zoom refused it: no limit is said
  assert.equal(tooFar([at(0, 0), at(9, 8)]),
    'nothing was drawn: the list reaches too far to see it at once: it spans 9 tiles east to west and 8 north to south. Next: split it into parts');
});
