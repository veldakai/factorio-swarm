// The tool look_by_hand: which machines still depend on hands. The map is opened on the area and the sense (rig/src/by-hand.ts) reads
// what it shows. What was seen of each machine is remembered (kind 'byhand'): the runs_itself goal check reads those facts.
import { assess, MAX_PARTS, readByHand, report, WALK, type HandRead, type MachineState } from '../../rig/src/by-hand.ts';
import { feedBack, heldUpLines, MAX_MACHINES } from '../../rig/src/feed-chest.ts';
import { clipBox } from '../../rig/src/shore.ts';
import { MAX_STOPS, readStops, stopLines } from '../../rig/src/stops.ts';
import type { Looks } from '../../rig/src/looks.ts';
import type { Clock, Memory } from '../../rig/src/memory.ts';
import { tick, type Box, type Pos } from '../../rig/src/senses.ts';
import type { Tool } from './tools.ts';

export const MAX_RADIUS = 200;
const MARGIN = 16;
/** Squares round the player tried when the area does not fit the map. */
const FALLBACK = [96, 48];

const square = (c: Pos, r: number): Box => ({ left_top: { x: c.x - r, y: c.y - r }, right_bottom: { x: c.x + r, y: c.y + r } });
const ZERO = { tick: 0, wall: 0 };

/** The box round everything the agent has placed or looked at, and itself. With nothing remembered, a square round it. */
export function knownBox(memory: Memory, me: Pos): Box {
  const seen: Pos[] = [];
  for (const kind of ['at', 'placed', 'byhand']) {
    for (const k of memory.keys(kind)) {
      const p = memory.recall<{ position?: Pos }>(kind, k, ZERO)?.value.position;
      if (p) seen.push(p);
    }
  }
  if (!seen.length) return square(me, FALLBACK[1]);
  const xs = [me.x, ...seen.map((p) => p.x)], ys = [me.y, ...seen.map((p) => p.y)];
  return { left_top: { x: Math.min(...xs) - MARGIN, y: Math.min(...ys) - MARGIN }, right_bottom: { x: Math.max(...xs) + MARGIN, y: Math.max(...ys) + MARGIN } };
}

/** What the map showed replaces what was known inside it: a machine no longer there is dropped. After a read cut at its cap only what stands in the place of a machine that was read is: the others may stand unread. */
export function rememberByHand(memory: Memory, box: Box, machines: MachineState[], now: Clock, cut = false): void {
  const read = new Set(machines.map((m) => `${m.x},${m.y}`));
  const inside = (p: Pos) => p.x >= box.left_top.x && p.x <= box.right_bottom.x && p.y >= box.left_top.y && p.y <= box.right_bottom.y;
  for (const k of memory.keys('byhand')) {
    const p = memory.recall<{ position: Pos }>('byhand', k, ZERO)!.value.position;
    if (inside(p) && (!cut || read.has(`${p.x},${p.y}`))) memory.forget('byhand', k);
  }
  for (const m of machines) {
    memory.remember('byhand', `${m.name}@${m.x},${m.y}`, { name: m.name, position: { x: m.x, y: m.y }, makes: m.makes, missing: m.missing, ...(m.status ? { status: m.status } : {}), ...(m.output ? { output: m.output } : {}), ...(m.modules ? { modules: m.modules } : {}) }, now);
  }
}

/** The feeds a foreign item blocks, one row each; only asked when a machine stands. */
async function blocked(back: typeof feedBack, looks: Looks, box: Box, machines: MachineState[]): Promise<{ rows: string[]; note?: string }> {
  if (!machines.some((m) => FEED_WAITS.has(m.status ?? ''))) return { rows: [] };
  try {
    const h = await back(looks.p.bridge, looks.p.name, { box });
    return { rows: heldUpLines(h), ...(h.cut ? { note: `foreign items were looked for on the feeds of at most ${MAX_MACHINES} waiting machines, not of all` } : {}) };
  } catch (e) { return { rows: [], note: `whether a foreign item blocks a feed could not be read: ${(e as Error).message.slice(0, 120)}` }; }
}
/** What stops whole groups at the far end of their belts; said: the machines ("x,y") this explains. Only asked when a machine stands. */
async function stopped(find: typeof readStops, looks: Looks, box: Box, machines: MachineState[]): Promise<{ rows: string[]; said?: Set<string>; note?: string }> {
  if (!machines.some((m) => m.status === 'full_output' || FEED_WAITS.has(m.status ?? ''))) return { rows: [] };
  try {
    const s = await find(looks.p.bridge, looks.p.name, box);
    return { rows: stopLines(s), said: new Set(s.stops.flatMap((g) => g.machines.map((m) => `${m.x},${m.y}`))), ...(s.cut ? { note: 'not every standing machine was followed to its cause: look with a smaller radius' } : {}) };
  } catch (e) { return { rows: [], note: `what stops the standing machines could not be read: ${(e as Error).message.slice(0, 120)}` }; }
}
const FEED_WAITS = new Set(['no_fuel', 'no_ingredients', 'item_ingredient_shortage', 'missing_science_packs', 'no_ammo']);

export const byHandTool = (read: typeof readByHand = readByHand, back: typeof feedBack = feedBack, find: typeof readStops = readStops): Tool => ({
  name: 'look_by_hand',
  description:
    'Which standing machines still depend on hands? Opens the map on an area and checks every assembling machine with a recipe, lab, furnace, boiler, burner drill, burner inserter and gun turret: ' +
    'do its ingredients, science packs, fuel and ammunition arrive by themselves (by inserter from a fed belt, a machine, a chest that an inserter, drill or logistic robots fill, a landing pad, or a stock chest of 1000 packs), and does something take its output away. ' +
    `Answers "N of M machines run by themselves, how many depend on hands, and how many cannot be told" (a belt from outside the area counts when a drill or machine within ${WALK} pieces feeds it; look with a larger radius only when a row says that a belt or inserter takes from outside: for a chest that asks robots or a landing pad, see that the network or the pad holds the item) and rows, worst first, with positions and the missing link: each row is work to finish (add the inserter, belt or drill). The first rows, "Stopped: ...", name for at most ${MAX_STOPS} standing groups the one thing at the far end of their belt that stops them all (a full or limited chest, a belt that ends in nothing, an inserter with a wrong filter, without power or fuel): mend that one thing first. Then what stops the feed of single machines (a foreign item in an inserter\'s hand or where a belt ends, an inserter whose filter or source is wrong), with its place. "Leaves the looked-at area at" is only the edge of this look, not a cut belt. ` +
    `radius: tiles round x, y; radius 0 means the whole base you know (x and y are then ignored). One look reads at most ${MAX_PARTS} machines and belts: a large base needs several looks of radius 60, larger ones are often cut short. Power is not checked, of fluids only that a boiler, heat exchanger, turbine or machine has none. Only charted land.`,
  input_schema: { type: 'object', properties: {
    x: { type: 'number', description: 'Centre of the area.' }, y: { type: 'number', description: 'Centre of the area.' },
    radius: { type: 'number', description: `Tiles round the centre, at most ${MAX_RADIUS}; 0 for the whole base you know.` },
  }, required: ['x', 'y', 'radius'], additionalProperties: false },
  effect: 'read',
  async run(h, i) {
    const looks = h.looks as unknown as Looks; // the sense needs the bridge; it only reads
    const radius = Number(i.radius), centre = { x: Number(i.x), y: Number(i.y) };
    if (!(radius >= 0 && Number.isFinite(radius + centre.x + centre.y))) return { ok: false, reason: 'x, y and radius must be numbers, radius 0 or more' };
    try {
      const me = (await h.self()).position;
      const asked = radius ? square(centre, Math.min(radius, MAX_RADIUS)) : knownBox(looks.memory, me);
      let why = 'the map did not open';
      for (const [n, box] of [asked, ...FALLBACK.map((r) => square(radius ? centre : me, r))].entries()) {
        if (n && box.right_bottom.x - box.left_top.x >= asked.right_bottom.x - asked.left_top.x) continue;
        const shown = await looks.map(box, { refresh: true, keepOpen: true });
        if (!shown.ok) { why = shown.reason; await h.closeMap(); if (/fit/.test(why)) continue; break; }
        const part = clipBox(box, shown.value.rect); // read only what the map showed
        if (!part) { why = 'the map shows none of that area'; break; }
        const data: HandRead = await read(looks.p.bridge, looks.p.name, part);
        const machines = assess(data);
        rememberByHand(looks.memory, part, machines, { tick: await tick(looks.p.bridge), wall: Date.now() }, data.cut);
        const stops = await stopped(find, looks, part, machines), jam = await blocked(back, looks, part, machines);
        const r = report(machines, data.cut, data.sides, stops.said, data.parts);
        const r1 = (v: number) => Math.round(v);
        return { ok: true, total: r.total, rows: [...stops.rows, ...jam.rows, ...r.rows], area: `${r1(part.left_top.x)},${r1(part.left_top.y)} to ${r1(part.right_bottom.x)},${r1(part.right_bottom.y)}`,
          ...(n ? { note: 'the whole area did not fit the map: only the area named was checked' } : {}),
          ...(stops.note ? { stops_note: stops.note } : {}),
          ...(jam.note ? { feeds_note: jam.note } : {}),
          ...(data.unread ? { not_read: `what belts from outside, robots and the landing pad bring, and modules, could not be read everywhere: ${data.unread.slice(0, 200)}` } : {}) };
      }
      return { ok: false, reason: `could not look: ${why}` };
    } catch (e) {
      return { ok: false, reason: `could not look: ${e instanceof Error ? e.message : String(e)}` };
    } finally {
      await h.closeMap().catch(() => {});
    }
  },
});
export const lookByHand: Tool = byHandTool();
