// The one choke point for the hands. Every consumer that changes the world (the model's tools, wait_until's fillers, fuel upkeep, watch
// rounds, refuel_round, help tasks, the final sequence) gets hands that went through guardHands: the board's areas and the rule of
// ownership are checked at every call, whatever path led there. A consumer is built from GuardedHands, a type only guardHands (or
// readOnlyHands) can make, so a raw Player cannot be handed to one by accident.
//
// The rule: an agent changes only what it placed itself, natural things (ore, trees, rocks, fish, the crash site) and containers
// another agent marked shared. Nothing at all changes inside a human's protected area (or another agent's claim), natural or not.
//
// The hands carry no raw input operations (seq, call, tap, hover, select, bridge, until): the few routines that need some get a named
// capability below (gatherHands, buildHands, powerHands) that reaches them through a hidden key.
//
// Refusals are bounded: the first refusal at a spot gives the full reason and writes the board event; the same spot again gets a short
// stop line and nothing else; after MAX_REFUSALS in a run every further attempt gets one summary line. Upkeep, filler and gather ask
// hands.spots and skip a spot that was refused.
import type { Board, Rect } from './board.ts';
import { isNatural, type Ownership } from './ownership.ts';
import type { FullHands, Hands } from './tools.ts';
import type { GatherHands } from '../../rig/src/routines/gather.ts';
import type { BeltHands, InserterHands } from '../../rig/src/build.ts';
import type { PowerHands } from '../../rig/src/routines/power.ts';

declare const guarded: unique symbol;
export type Pos = { x: number; y: number };
/** What has been refused or is off limits, for the routines that would otherwise try again. */
export type Spots = {
  /** A spot within r tiles was refused earlier in this run. */
  refused(p: Pos, r?: number): boolean;
  /** The position is inside a human's protected area (as last read). */
  inHuman(p: Pos): boolean;
  /** Reads the human areas from the board again (at most every 2 s). */
  refresh(): Promise<void>;
  count(): number;
};
/** Hands that went through guardHands. Only that function and readOnlyHands make one. */
export type GuardedHands = Hands & { readonly [guarded]: true; readonly spots?: Spots };

/** Whether the routines should leave this place alone: refused before, or inside a human's area. */
export const offLimits = (h: { spots?: Spots }, p: Pos, r = 1.5): boolean => !!h.spots && (h.spots.refused(p, r) || h.spots.inHuman(p));

export const RAW_OPS = ['call', 'hover', 'select', 'tap', 'seq', 'until', 'bridge'];
const CAP = Symbol('capabilities');
export const MAX_REFUSALS = 40;

const SIZE: Record<string, number> = {
  'burner-mining-drill': 2, 'electric-mining-drill': 3, 'stone-furnace': 2, 'steel-furnace': 2, 'electric-furnace': 3, 'wooden-chest': 1, 'iron-chest': 1, 'steel-chest': 1,
  boiler: 3, 'steam-engine': 5, 'offshore-pump': 2, 'small-electric-pole': 1, 'medium-electric-pole': 1, lab: 3, 'assembling-machine-1': 3, 'assembling-machine-2': 3,
  'transport-belt': 1, 'underground-belt': 1, splitter: 2, inserter: 1, 'burner-inserter': 1, 'long-handed-inserter': 1, pipe: 1,
};
const UNKNOWN_SIZE = 3;
const MARGIN = 0.5;
const SKIP_TYPES = new Set(['character', 'corpse', 'item-entity', 'entity-ghost', 'resource', 'tree', 'fish', 'cliff', 'simple-entity']);

type Ent = { name: string; position: Pos };
const isNum = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
const around = (p: Pos, half: number): Rect => ({ x1: p.x - half, y1: p.y - half, x2: p.x + half, y2: p.y + half });
const at = (p: Pos) => `${Math.round(p.x * 10) / 10}, ${Math.round(p.y * 10) / 10}`;
type Refusal = { ok: false; reason: string; refused: true; owner?: string; repeat?: true };
type Wrap = (f: (...a: any[]) => Promise<any>) => (...a: any[]) => Promise<any>;

export type GuardOptions = { board: Board; agent: string; own: Ownership; /** The game tick, stamped on what this agent places. */ tick?: () => Promise<number>; now?: () => number };

/** What the model is told: whose it is and what it may do instead. */
const notYours = (verb: string, e: Ent, owner: string | undefined) =>
  `refused: ${verb} the ${e.name} at ${at(e.position)}: it is not yours${owner ? ` (placed by ${owner})` : ' (a human or another player placed it, or it is not on record)'}. ` +
  'You change only what you placed yourself, natural things and chests their owner marked shared. Build your own, or ask with board_request and let them put it in a shared chest. Do not try this place again.';

/** The hands, checked at every call that changes the world or a container. A refusal is {ok: false, reason, refused: true}. */
export function guardHands(rawIn: FullHands, o: GuardOptions): GuardedHands {
  const raw = rawIn;
  const now = o.now ?? Date.now;
  // ----- refusal bookkeeping -----
  const seen = new Map<string, Pos>();
  let total = 0, capNoted = false;
  let humans: Rect[] = [], lastRefresh = -Infinity;
  const key = (label: string, p: Pos) => `${label}@${Math.round(p.x * 2)},${Math.round(p.y * 2)}`;
  const spots: Spots = {
    refused: (p, r = 1.5) => [...seen.values()].some((q) => Math.hypot(q.x - p.x, q.y - p.y) <= r),
    inHuman: (p) => humans.some((r) => p.x >= r.x1 && p.x <= r.x2 && p.y >= r.y1 && p.y <= r.y2),
    refresh: async () => {
      if (now() - lastRefresh < 2000) return;
      lastRefresh = now();
      try { humans = (await o.board.list(o.agent)).claims.filter((c) => c.human).map((c) => c.rect); } catch { /* the last reading stays */ }
    },
    count: () => total,
  };
  /** A refusal that need not be asked again: the cap, or this very spot refused before. */
  const early = async (label: string, p: Pos): Promise<Refusal | undefined> => {
    if (total >= MAX_REFUSALS) {
      total++;
      if (!capNoted) { capNoted = true; await o.board.noted(o.agent, 'refusal_cap', { refusals: MAX_REFUSALS }); }
      return { ok: false, refused: true, repeat: true, reason: `refused: ${MAX_REFUSALS} refusals in this run. Everything that is not yours stays off limits: stop trying and work only on what you placed yourself.` };
    }
    if (seen.has(key(label, p))) { total++; return { ok: false, refused: true, repeat: true, reason: `refused again: the ${label} at ${at(p)} is off limits to you (the reason was given before). Do something else.` }; }
    return undefined;
  };
  const refuse = (label: string, p: Pos, r: Refusal): Refusal => { seen.set(key(label, p), p); total++; return r; };

  const entityGate = async (verb: string, e: Ent | undefined, mode: 'any' | 'share'): Promise<Refusal | undefined> => {
    const p = e?.position;
    if (!e || typeof e.name !== 'string' || !p || !isNum(p.x) || !isNum(p.y)) return { ok: false, refused: true, reason: `refused: ${verb} needs the entity and a finite position` };
    const stop = await early(e.name, p);
    if (stop) return stop;
    await spots.refresh();
    const shared = mode === 'share' ? o.own.sharedBy(e.name, p) : undefined;
    const c = await o.board.check(o.agent, [around(p, MARGIN)], verb, shared ? { humansOnly: true } : undefined);
    if (!c.ok) return refuse(e.name, p, { ok: false, refused: true, reason: c.reason, owner: c.owner as string | undefined });
    if (isNatural(e.name) || o.own.owns(e.name, p) || shared) return undefined;
    const owner = o.own.ownerOf(e.name, p);
    await o.board.noted(o.agent, 'ownership_refused', { action: verb, entity: e.name, x: p.x, y: p.y, ...(owner ? { owner } : {}) });
    return refuse(e.name, p, { ok: false, refused: true, reason: notYours(verb, e, owner), ...(owner ? { owner } : {}) });
  };

  const gate = (verb: string, mode: 'any' | 'share', after?: (r: any, a: any[]) => void): Wrap => (f) => async (...a: any[]) => {
    const refused = await entityGate(verb, a[0], mode);
    if (refused) return refused;
    const r = await f(...a);
    if (r?.ok && after) after(r, a);
    return r;
  };
  const wrappers: Record<string, Wrap> = {
    mine: gate('mine', 'any', (_r, a) => o.own.forget(a[0].name, a[0].position)),
    pickUpEntity: gate('pick_up_entity', 'any', (_r, a) => o.own.forget(a[0].name, a[0].position)),
    rotateEntity: gate('rotate', 'any'),
    insertInto: gate('insert_into', 'share'),
    takeFrom: gate('take_from', 'share'),
    pickFromSlot: gate('pick_from_slot', 'any'),
    putInSlot: gate('put_in_slot', 'any'),
    place: (f) => async (item: string, pos: Pos, ...rest: any[]) => {
      if (!pos || !isNum(pos.x) || !isNum(pos.y)) return { ok: false, refused: true, reason: 'refused: place needs a finite position' };
      const label = String(item);
      const stop = await early(label, pos);
      if (stop) return stop;
      await spots.refresh();
      const size = SIZE[label] ?? UNKNOWN_SIZE;
      const c = await o.board.check(o.agent, [around(pos, size / 2 + MARGIN)], 'place');
      if (!c.ok) return refuse(label, pos, { ok: false, refused: true, reason: c.reason, owner: c.owner as string | undefined });
      // Nothing is built over what someone else placed (the game may "place" onto a machine of the same name that already stands).
      if (typeof raw.nearby === 'function') {
        let list;
        try { list = await raw.nearby(size + 4, { center: pos, resources: false, limit: 60 }); } catch (e) {
          return { ok: false, refused: true, reason: `refused: place could not see what stands at ${at(pos)} (${(e as Error).message.slice(0, 80)})` };
        }
        const mine = around(pos, size / 2 - 0.05);
        for (const e of list) {
          if (isNatural(e.name, e.type) || SKIP_TYPES.has(e.type) || !e.box) continue;
          const b = e.box;
          if (b.right_bottom.x <= mine.x1 || b.left_top.x >= mine.x2 || b.right_bottom.y <= mine.y1 || b.left_top.y >= mine.y2) continue;
          if (o.own.owns(e.name, e.position)) continue;
          const owner = o.own.ownerOf(e.name, e.position);
          await o.board.noted(o.agent, 'ownership_refused', { action: 'place', entity: e.name, x: e.position.x, y: e.position.y, ...(owner ? { owner } : {}) });
          return refuse(label, pos, { ok: false, refused: true, reason: `refused: place ${item} at ${at(pos)}: a ${e.name} that is not yours stands there${owner ? ` (placed by ${owner})` : ''}. Build somewhere else; do not try this place again.`, ...(owner ? { owner } : {}) });
        }
      }
      const r = await f(item, pos, ...rest);
      if (r?.ok) {
        let tick: number | undefined;
        try { tick = await o.tick?.(); } catch { /* the stamp is a nicety */ }
        o.own.record(r.entity?.name ?? label, r.entity?.position ?? pos, tick);
      }
      return r;
    },
  };
  /** A look that finds something else (or nothing) where this agent recorded a placement: the record is dropped. */
  const lookAt: Wrap = (f) => async (...a: any[]) => {
    const r = await f(...a);
    const e = a[0] as Ent | undefined;
    if (e?.position && isNum(e.position.x) && isNum(e.position.y)) {
      if (r?.ok && r.value?.position) o.own.confirm(r.value);
      else if (r && r.ok === false && /nothing there/.test(String(r.reason))) o.own.forget(e.name, e.position);
    }
    return r;
  };
  const lookWrappers: Record<string, Wrap> = { setRecipe: gate('set_recipe', 'any'), feedLab: gate('feed_lab', 'any'), at: lookAt };
  const wrapObj = <T extends object>(t: T, table: Record<string, Wrap>, over?: (k: string) => unknown): T => new Proxy(t, {
    get(target, k) {
      const v = Reflect.get(target, k, target);
      if (typeof k !== 'string') return v;
      const x = over?.(k);
      if (x !== undefined) return x;
      if (typeof v !== 'function') return v;
      const bound = v.bind(target);
      return table[k] ? table[k](bound) : bound;
    },
  });
  const looks = raw.looks ? wrapObj(raw.looks, lookWrappers) : raw.looks;
  const full = wrapObj(raw, wrappers, (k) => (k === 'looks' ? looks : undefined));
  return hide(full, spots) as unknown as GuardedHands;
}

/** The hands without the raw operations; the full set sits behind a key only the named capabilities know. */
function hide<T extends object>(full: T, spots?: Spots): T {
  return new Proxy(full, {
    get(target, k) {
      if (k === CAP) return target;
      if (typeof k === 'string') {
        if (RAW_OPS.includes(k)) return undefined;
        if (k === 'spots' && spots) return spots;
      }
      return Reflect.get(target, k, target);
    },
  });
}

/** For an agent that has no board (no shared game): the hands as they are, minus the raw operations. The only place a raw Player becomes GuardedHands; run.ts uses it only when there is no board. */
export const noBoardHands = (raw: FullHands): GuardedHands => hide(raw) as unknown as GuardedHands;

/** Hands that change nothing: every changing call is refused. For a tool set that has no board (a wait without a waiter only looks). */
export function readOnlyHands(raw: Hands): GuardedHands {
  const no = (verb: string) => async () => ({ ok: false, refused: true, reason: `refused: ${verb} is not available here` });
  const mk = <T extends object>(t: T, names: Record<string, string>, looksOf?: unknown): T => new Proxy(t, {
    get(target, k) {
      if (typeof k === 'string') {
        if (names[k]) return no(names[k]);
        if (k === 'looks' && looksOf) return looksOf;
      }
      const v = Reflect.get(target, k, target);
      return typeof v === 'function' ? v.bind(target) : v;
    },
  });
  const looks = raw.looks ? mk(raw.looks, { setRecipe: 'set_recipe', feedLab: 'feed_lab' }) : undefined;
  return hide(mk(raw, { mine: 'mine', place: 'place', insertInto: 'insert_into', takeFrom: 'take_from', pickFromSlot: 'pick_from_slot', putInSlot: 'put_in_slot', rotateEntity: 'rotate', pickUpEntity: 'pick_up_entity' }, looks)) as unknown as GuardedHands;
}

// ----- named capabilities: the raw operations a routine really needs -----
const fullOf = (h: object): any => (h as any)[CAP] ?? h; // hands that never went through hide (a test fake) are their own full set
const bindAll = <T extends object>(t: T, over: Record<string, unknown> = {}): T => new Proxy(t, {
  get(target, k) {
    if (typeof k === 'string' && k in over) return over[k];
    const v = Reflect.get(target, k, target);
    return typeof v === 'function' ? v.bind(target) : v;
  },
});

/** gather: its only raw operation is one read-only Lua query (what ore tiles lie around). */
export function gatherHands(h: Hands): GatherHands {
  const f = fullOf(h);
  return bindAll(f, { call: (req: { op?: string }) => { if (req?.op !== 'lua') throw new Error('gather may only ask a read-only lua query'); return f.call(req); } }) as GatherHands;
}
/** belt runs and inserters: hover, tap, seq, until and the bridge of the build gestures. */
export function buildHands(h: Hands): BeltHands & InserterHands { return bindAll(fullOf(h)) as BeltHands & InserterHands; }
/** setup_power: select and the bridge, for reading placement spots and the status of what it built. */
export function powerHands(h: Hands): PowerHands { return bindAll(fullOf(h)) as PowerHands; }
