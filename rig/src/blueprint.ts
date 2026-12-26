// Blueprint strings and the one blueprint the rig makes itself: a cell of the robot-fed mall as the owner drew it. Pure, no game
// access. A string is "0" and the base64 of the deflated JSON; the fields are those of the strings the game ships in its own data
// (tips and simulations) and of BlueprintEntity in its runtime docs (2.1.28). rig/test/unit/blueprint.test.ts decodes both.
import { deflateSync, inflateSync } from 'node:zlib';

export type Filter = { index: number; name: string; quality: 'normal'; comparator: '='; count: number };
export type BlueprintEntity = {
  entity_number: number; name: string; position: { x: number; y: number };
  /** Left out when it is north, as the game does. */
  direction?: number;
  recipe?: string; recipe_quality?: string;
  request_filters?: { sections: { index: number; filters: Filter[] }[]; request_from_buffers?: boolean };
  control_behavior?: Record<string, unknown>;
};
/** From entity, its connector, to entity, its connector. */
export type Wire = [number, number, number, number];
export type Blueprint = { icons: { signal: { name: string }; index: number }[]; entities: BlueprintEntity[]; wires: Wire[]; item: 'blueprint'; label: string; version: number };

export const encodeBlueprint = (blueprint: Blueprint): string => `0${deflateSync(Buffer.from(JSON.stringify({ blueprint })), { level: 9 }).toString('base64')}`;
export function decodeBlueprint(text: string): Blueprint {
  if (text[0] !== '0') throw new Error('not a blueprint string of format 0');
  return JSON.parse(inflateSync(Buffer.from(text.slice(1), 'base64')).toString('utf8')).blueprint;
}

/** "2.1.28" as the number in a string: 16 bits each for major, minor, patch and build. A newer number than the game's is refused by it. */
export function versionNumber(version: string): number {
  const [major = 0, minor = 0, patch = 0] = version.split('.').map(Number);
  return major * 2 ** 48 + minor * 2 ** 32 + patch * 2 ** 16;
}

/** defines.wire_connector_id.circuit_red (the shipped strings use it too). */
export const RED = 1;
/** The parts of a cell, from the middle of the machine. direction is the game's number: an inserter's points to where it picks up. */
export const CELL = {
  machine: { x: 0, y: 0, direction: 0 },
  requester: { x: -1, y: 3, direction: 0 },
  feeder: { x: -1, y: 2, direction: 8 },
  buffer: { x: 1, y: 3, direction: 0 },
  taker: { x: 1, y: 2, direction: 0 },
} as const;
export type PartKey = keyof typeof CELL;
export const PARTS = Object.keys(CELL) as PartKey[];
/** The ground of a cell from the middle of the machine: 3 x 5 tiles of parts and one row below the chests to walk in. */
export const GROUND = { x1: -1.5, y1: -1.5, x2: 1.5, y2: 4.5 } as const;
/** What the game puts under the cursor: the middle of the parts' box (measured: two chests side by side came down round the click). */
export const MIDDLE = { x: 0, y: 1 } as const;

export type CellSpec = {
  item: string; recipe: string; machine: string; target: number;
  /** What the requester chest asks for. */
  requests: { name: string; count: number }[];
  /** How many of the item the buffer chest asks for: a full chest. */
  full: number;
  fluid?: CellFluid;
};
/** The one fluid ingredient of a recipe: how the machine faces and the tile, from its middle, where the pipe joins (read from the prototype's fluid box). */
export type CellFluid = { name: string; direction: number; pipe: { x: number; y: number } };
export const INSERTER = 'inserter', REQUESTER = 'requester-chest', BUFFER = 'buffer-chest';
export const partNames = (machine: string): Record<PartKey, string> => ({ machine, requester: REQUESTER, feeder: INSERTER, buffer: BUFFER, taker: INSERTER });

/**
 * One craft and a tenth more, at least one more. Up to 10 that is a tenth rounded up; above, the nearest whole number, which gives the
 * owner's own cell (laser turret: 20, 12, 20 became 22, 13, 22).
 */
export const requestFor = (amount: number): number => Math.max(Math.ceil(amount) + 1, Math.round((amount * 11) / 10));

/** Seconds of work the requester chest holds, so that the machine never waits for a robot; at least this many crafts, about this many pieces at most. */
const WORK_SECONDS = 60, WORK_CRAFTS = 5, WORK_PIECES = 500;
/** What costs next to nothing: smelted, cut or cast in one step, and the green circuit. */
const CHEAP = new Set(['iron-plate', 'copper-plate', 'steel-plate', 'copper-cable', 'iron-gear-wheel', 'iron-stick', 'electronic-circuit', 'pipe', 'stone', 'stone-brick', 'plastic-bar']);
/** A craft of dear parts that takes less than this many seconds gets two. */
const QUICK_SECONDS = 5;
/**
 * What the requester chest asks for. Only cheap parts: what the machine uses in a minute, or five crafts of a thing that is placed, worn
 * or put into slots (built), for that is made up to its target and then seldom; in full robot loads. With one dearer part in it (a
 * machine, a module, red circuits): one craft, so that nothing of worth lies idle. seconds: of one craft on this machine. load: what one robot carries.
 */
export function requestsFor(ingredients: { name: string; amount: number }[], o: { seconds: number; built: boolean; load: number }): { name: string; count: number }[] {
  if (!ingredients.every((i) => CHEAP.has(i.name))) return ingredients.map((i) => ({ name: i.name, count: o.seconds < QUICK_SECONDS ? Math.ceil(i.amount * 2) : requestFor(i.amount) }));
  const pieces = ingredients.reduce((n, i) => n + i.amount, 0), crafts = Math.min(Math.floor(WORK_PIECES / pieces), Math.max(WORK_CRAFTS, o.built ? 0 : Math.ceil(WORK_SECONDS / o.seconds)));
  return ingredients.map((i) => ({ name: i.name, count: crafts > 1 ? Math.ceil((i.amount * crafts) / o.load) * o.load : requestFor(i.amount) }));
}
type Asked = { name: string; count: number }[];
/** What a chest asks for less than half as much of as it should: the machine waits for robots. More is no fault, and a little less neither. */
export const tooLittle = (asks: Asked, want: Asked): { name: string; count: number; want: number }[] =>
  want.flatMap((w) => { const count = asks.filter((a) => a.name === w.name).reduce((n, a) => n + a.count, 0); return count * 2 < w.count ? [{ name: w.name, count, want: w.count }] : []; });

/** The requester chest of a cell takes from buffer chests, for there the other cells keep what they make; not when it asks for what its own cell makes: robots would carry that from its buffer chest round and back. */
export const takesFromBuffers = (c: Pick<CellSpec, 'item' | 'requests'>): boolean => !c.requests.some((r) => r.name === c.item);

const filter = (name: string, count: number, k: number): Filter => ({ index: k + 1, name, quality: 'normal', comparator: '=', count });

export function cellBlueprint(c: CellSpec, version: string): Blueprint {
  const names = partNames(c.machine);
  const settings: Record<PartKey, Partial<BlueprintEntity>> = {
    machine: { recipe: c.recipe, recipe_quality: 'normal', ...(c.fluid?.direction ? { direction: c.fluid.direction } : {}) },
    requester: { request_filters: { sections: [{ index: 1, filters: c.requests.map((r, k) => filter(r.name, r.count, k)) }], ...(takesFromBuffers(c) ? { request_from_buffers: true } : {}) } },
    feeder: { control_behavior: { circuit_enabled: true, circuit_condition: { first_signal: { name: c.item }, constant: c.target, comparator: '<' } } },
    buffer: { request_filters: { sections: [{ index: 1, filters: [filter(c.item, c.full, 0)] }] }, control_behavior: { read_contents: true } },
    taker: {},
  };
  const entities = PARTS.map((k, n): BlueprintEntity => {
    const { x, y, direction } = CELL[k];
    return { entity_number: n + 1, name: names[k], position: { x: x + 0.5, y: y + 0.5 }, ...(direction ? { direction } : {}), ...settings[k] };
  });
  const no = (k: PartKey) => PARTS.indexOf(k) + 1;
  return { icons: [{ signal: { name: c.item }, index: 1 }], entities, wires: [[no('feeder'), RED, no('buffer'), RED]], item: 'blueprint', label: `mall ${c.item}`, version: versionNumber(version) };
}

/** One part as it is, in a blueprint or on the ground (mall-cell.ts reads both into this). */
export type PartState = {
  name: string; ghost?: boolean; direction: number; recipe?: string;
  requests?: { name: string; count: number }[]; from_buffers?: boolean;
  condition?: { on: boolean; signal?: string; comparator?: string; constant?: number };
  /** Undefined: nothing says otherwise, and the game reads contents unless told not to. */
  reads?: boolean;
  /** Parts of the cell a red wire leads to. */
  red?: PartKey[];
};
export type CellState = Partial<Record<PartKey, PartState>>;

const list = (r: { name: string; count: number }[] | undefined) => (r ?? []).map((x) => `${x.count} ${x.name}`).sort().join(', ') || 'nothing';
/** Every way in which the parts that are there differ from the cell wanted. better: a cell that stands. A better machine is no fault there, nor are requests of another size that are not too small. */
export function cellFaults(s: CellState, c: CellSpec, better: string[] = []): string[] {
  const names = partNames(c.machine), out: string[] = [];
  const say = (k: PartKey, what: string) => out.push(`${names[k]} at ${CELL[k].x}, ${CELL[k].y} from the machine: ${what}`);
  for (const k of PARTS) {
    const p = s[k];
    if (!p) { say(k, 'missing'); continue; }
    if (p.name !== names[k] && !(k === 'machine' && better.includes(p.name))) { say(k, `${p.name} instead`); continue; }
    if ((k === 'feeder' || k === 'taker') && p.direction !== CELL[k].direction) say(k, `direction ${p.direction} instead of ${CELL[k].direction}`);
    if (k === 'machine' && c.fluid && p.direction !== c.fluid.direction) say(k, `direction ${p.direction} instead of ${c.fluid.direction}: its fluid input is not at the pipe's tile`);
    if (k === 'machine' && p.recipe !== c.recipe) say(k, `recipe ${p.recipe ?? 'none'} instead of ${c.recipe}`);
    const want = k === 'requester' ? c.requests : k === 'buffer' ? [{ name: c.item, count: c.full }] : null;
    const sized = k === 'requester' && better.length > 0 && !tooLittle(p.requests ?? [], c.requests).length && (p.requests ?? []).every((r) => c.requests.some((w) => w.name === r.name));
    if (want && !sized && list(p.requests) !== list(want)) say(k, `requests ${list(p.requests)} instead of ${list(want)}`);
    if (k === 'requester' && !p.from_buffers && takesFromBuffers(c)) say(k, '"request from buffer chests" is off');
    if (k === 'requester' && p.from_buffers && !takesFromBuffers(c)) say(k, `"request from buffer chests" is on, and it asks for ${c.item} itself: robots carry it round`);
    if (k === 'buffer' && p.reads === false) say(k, 'its contents are not read onto the wire');
    if (k === 'feeder') {
      const w = p.condition, is = w?.on ? `${w.signal ?? 'nothing'} ${w.comparator ?? '?'} ${w.constant ?? '?'}` : 'none', should = `${c.item} < ${c.target}`;
      if (is !== should) say(k, `condition ${is} instead of ${should}`);
      if (!p.red?.includes('buffer')) say(k, 'no red wire to the buffer chest');
    }
    if (k === 'taker' && p.condition?.on) say(k, 'has a condition and should have none');
  }
  return out;
}

const at = (n: number) => Math.round(n * 2) / 2;
/** A blueprint's parts as a cell, whatever its positions count from: the machine is the middle. wires: of the string, or each entity's own as the game's API lists them. */
export function cellOf(entities: (BlueprintEntity & { wires?: Wire[] })[], wires: Wire[] = []): { cell: CellState; extra: number } {
  const m = entities.find((e) => /^assembling-machine/.test(e.name)), cell: CellState = {}, keyOf = new Map<number, PartKey>();
  if (!m) return { cell, extra: entities.length };
  for (const e of entities) {
    const k = PARTS.find((p) => at(e.position.x - m.position.x) === CELL[p].x && at(e.position.y - m.position.y) === CELL[p].y);
    if (k) keyOf.set(e.entity_number, k);
  }
  const all = [...wires, ...entities.flatMap((e) => (Array.isArray(e.wires) ? e.wires : []))];
  for (const e of entities) {
    const k = keyOf.get(e.entity_number);
    if (!k) continue;
    const c = (e.control_behavior ?? {}) as { circuit_enabled?: boolean; circuit_condition?: { first_signal?: { name?: string }; comparator?: string; constant?: number }; read_contents?: boolean };
    const w = c.circuit_condition, sections = Array.isArray(e.request_filters?.sections) ? e.request_filters!.sections : [];
    cell[k] = {
      name: e.name, direction: e.direction ?? 0, ...(e.recipe ? { recipe: e.recipe } : {}),
      requests: sections.flatMap((s) => (Array.isArray(s.filters) ? s.filters : []).map((f) => ({ name: f.name, count: f.count }))),
      from_buffers: e.request_filters?.request_from_buffers === true,
      condition: { on: c.circuit_enabled === true, signal: w?.first_signal?.name, comparator: w?.comparator ?? '<', constant: w?.constant ?? 0 },
      ...(c.read_contents === undefined ? {} : { reads: c.read_contents }),
      red: all.flatMap(([a, ca, b, cb]) => (ca !== RED || cb !== RED ? [] : a === e.entity_number ? [keyOf.get(b)] : b === e.entity_number ? [keyOf.get(a)] : [])).filter((x): x is PartKey => !!x),
    };
  }
  return { cell, extra: entities.length - Object.keys(cell).length };
}
