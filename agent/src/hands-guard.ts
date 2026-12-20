// The one choke point for the hands. Every consumer that changes the world (the model's tools, wait_until's fillers, fuel upkeep, watch
// rounds, refuel_round, help tasks, the final sequence) gets hands that went through guardHands: the board's areas and the rule of
// ownership are checked at every call, whatever path led there. A consumer is built from GuardedHands, a type only guardHands (or
// readOnlyHands) can make, so a raw Player cannot be handed to one by accident.
//
// The rule: an agent changes only what it placed itself, natural things (ore, trees, rocks, fish, the crash site) and containers
// another agent marked shared. Nothing at all changes inside a human's protected area (or another agent's claim), natural or not.
import type { Board, Rect } from './board.ts';
import { isNatural, type Ownership } from './ownership.ts';
import type { Hands } from './tools.ts';

declare const guarded: unique symbol;
/** Hands that went through guardHands. Only that function and readOnlyHands make one. */
export type GuardedHands = Hands & { readonly [guarded]: true };

const SIZE: Record<string, number> = {
  'burner-mining-drill': 2, 'electric-mining-drill': 3, 'stone-furnace': 2, 'steel-furnace': 2, 'electric-furnace': 3, 'wooden-chest': 1, 'iron-chest': 1, 'steel-chest': 1,
  boiler: 3, 'steam-engine': 5, 'offshore-pump': 2, 'small-electric-pole': 1, 'medium-electric-pole': 1, lab: 3, 'assembling-machine-1': 3, 'assembling-machine-2': 3,
  'transport-belt': 1, 'underground-belt': 1, splitter: 2, inserter: 1, 'burner-inserter': 1, 'long-handed-inserter': 1, pipe: 1,
};
const UNKNOWN_SIZE = 3;
const MARGIN = 0.5;
const SKIP_TYPES = new Set(['character', 'corpse', 'item-entity', 'entity-ghost', 'resource', 'tree', 'fish', 'cliff', 'simple-entity']);

type Pos = { x: number; y: number };
type Ent = { name: string; position: Pos };
const isNum = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
const around = (p: Pos, half: number): Rect => ({ x1: p.x - half, y1: p.y - half, x2: p.x + half, y2: p.y + half });
const at = (p: Pos) => `${Math.round(p.x * 10) / 10}, ${Math.round(p.y * 10) / 10}`;
type Refusal = { ok: false; reason: string; refused: true; owner?: string };

export type GuardOptions = { board: Board; agent: string; own: Ownership };

/** What the model is told: whose it is and what it may do instead. */
const notYours = (verb: string, e: Ent, owner: string | undefined) =>
  `refused: ${verb} the ${e.name} at ${at(e.position)}: it is not yours${owner ? ` (placed by ${owner})` : ' (a human or another player placed it, or it is not on record)'}. ` +
  'You change only what you placed yourself, natural things and chests their owner marked shared. Build your own, or ask with board_request and let them put it in a shared chest.';

async function entityGate(o: GuardOptions, verb: string, e: Ent | undefined, mode: 'any' | 'share'): Promise<Refusal | undefined> {
  const p = e?.position;
  if (!e || typeof e.name !== 'string' || !p || !isNum(p.x) || !isNum(p.y)) return { ok: false, refused: true, reason: `refused: ${verb} needs the entity and a finite position` };
  const shared = mode === 'share' ? o.own.sharedBy(e.name, p) : undefined;
  const c = await o.board.check(o.agent, [around(p, MARGIN)], verb, shared ? { humansOnly: true } : undefined);
  if (!c.ok) return { ok: false, refused: true, reason: c.reason, owner: c.owner as string | undefined };
  if (isNatural(e.name) || o.own.owns(e.name, p) || shared) return undefined;
  const owner = o.own.ownerOf(e.name, p);
  await o.board.noted(o.agent, 'ownership_refused', { action: verb, entity: e.name, x: p.x, y: p.y, ...(owner ? { owner } : {}) });
  return { ok: false, refused: true, reason: notYours(verb, e, owner), ...(owner ? { owner } : {}) };
}

/** The hands, checked at every call that changes the world or a container. A refusal is {ok: false, reason, refused: true}. */
export function guardHands(raw: Hands, o: GuardOptions): GuardedHands {
  const gate = (verb: string, mode: 'any' | 'share', after?: (r: any, a: any[]) => void) => (f: (...a: any[]) => Promise<any>) => async (...a: any[]) => {
    const refused = await entityGate(o, verb, a[0], mode);
    if (refused) return refused;
    const r = await f(...a);
    if (r?.ok && after) after(r, a);
    return r;
  };
  const wrappers: Record<string, (f: (...a: any[]) => Promise<any>) => (...a: any[]) => Promise<any>> = {
    mine: gate('mine', 'any', (_r, a) => o.own.forget(a[0].name, a[0].position)),
    pickUpEntity: gate('pick_up_entity', 'any', (_r, a) => o.own.forget(a[0].name, a[0].position)),
    rotateEntity: gate('rotate', 'any'),
    insertInto: gate('insert_into', 'share'),
    takeFrom: gate('take_from', 'share'),
    pickFromSlot: gate('pick_from_slot', 'any'),
    putInSlot: gate('put_in_slot', 'any'),
    place: (f) => async (item: string, pos: Pos, ...rest: any[]) => {
      if (!pos || !isNum(pos.x) || !isNum(pos.y)) return { ok: false, refused: true, reason: 'refused: place needs a finite position' };
      const size = SIZE[String(item)] ?? UNKNOWN_SIZE;
      const c = await o.board.check(o.agent, [around(pos, size / 2 + MARGIN)], 'place');
      if (!c.ok) return { ok: false, refused: true, reason: c.reason, owner: c.owner };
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
          return { ok: false, refused: true, reason: `refused: place ${item} at ${at(pos)}: a ${e.name} that is not yours stands there${owner ? ` (placed by ${owner})` : ''}. Build somewhere else.`, ...(owner ? { owner } : {}) };
        }
      }
      const r = await f(item, pos, ...rest);
      if (r?.ok) o.own.record(r.entity?.name ?? String(item), r.entity?.position ?? pos);
      return r;
    },
  };
  const lookWrappers: Record<string, (f: (...a: any[]) => Promise<any>) => (...a: any[]) => Promise<any>> = {
    setRecipe: gate('set_recipe', 'any'),
    feedLab: gate('feed_lab', 'any'),
  };
  const wrapObj = <T extends object>(t: T, table: Record<string, (f: (...a: any[]) => Promise<any>) => (...a: any[]) => Promise<any>>, extra?: (k: string) => unknown): T => new Proxy(t, {
    get(target, k) {
      const v = Reflect.get(target, k, target);
      if (typeof k !== 'string') return v;
      const x = extra?.(k);
      if (x !== undefined) return x;
      if (typeof v !== 'function') return v;
      const bound = v.bind(target);
      return table[k] ? table[k](bound) : bound;
    },
  });
  const looks = raw.looks ? wrapObj(raw.looks, lookWrappers) : raw.looks;
  return wrapObj(raw, wrappers, (k) => (k === 'looks' ? looks : undefined)) as GuardedHands;
}

/** For an agent that has no board (no shared game): the hands as they are. The only place a raw Player becomes GuardedHands; run.ts uses it only when there is no board. */
export const noBoardHands = (raw: Hands): GuardedHands => raw as GuardedHands;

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
  return mk(raw, { mine: 'mine', place: 'place', insertInto: 'insert_into', takeFrom: 'take_from', pickFromSlot: 'pick_from_slot', putInSlot: 'put_in_slot', rotateEntity: 'rotate', pickUpEntity: 'pick_up_entity' }, looks) as GuardedHands;
}
