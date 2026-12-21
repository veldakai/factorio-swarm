// The one choke point for the hands. Every consumer that changes the world (the model's tools, wait_until's fillers, fuel upkeep, watch
// rounds, refuel_round, help tasks, the final sequence) gets hands that went through guardHands: the board's areas and the rule of
// ownership are checked at every call, whatever path led there. A consumer is built from GuardedHands, a type only guardHands (or
// readOnlyHands) can make, so a raw Player cannot be handed to one by accident.
//
// The rule depends on the ownership mode (agent/src/ownership.ts):
//   open    no checks on whose a thing is; every touch of another's build is still recorded.
//   norm    (default) the norm of players: usually leave others' builds alone, think first, fix or change when it clearly improves things
//           and say why. Additive acts on another's build (fuel or ingredients in, a delivery into a chest, building beside it) are allowed
//           and recorded. Changing or taking (mine, pick up, take contents, rotate, set recipe, build over) needs a stated reason: without
//           one the call returns a prompt to think first; with one it goes ahead, is announced in chat and recorded, up to a cap per run.
//           Coded routines (upkeep, filler, watch rounds) cannot give a reason, so they only do the additive group.
//   strict  an agent changes only what it placed, natural things and chests another agent marked shared; everything else is refused.
// In every mode an existing protected area (a human's, or another agent's claim) is respected: nothing changes inside it.
//
// The hands carry no raw input operations (seq, call, tap, hover, select, bridge, until): the few routines that need some get a named
// capability below (gatherHands, buildHands, powerHands) that reaches them through a hidden key.
//
// Refusals are bounded: the first refusal at a spot gives the full reason and writes the board event; the same spot again gets a short
// stop line and nothing else; after MAX_REFUSALS in a run every further attempt gets one summary line. Upkeep, filler and gather ask
// hands.spots and skip a spot that was refused.
import type { Board, Rect } from './board.ts';
import { clipChat, gpsTag, richLine, tagPlaces } from '../../rig/src/chat-text.ts';
import { isNatural, type Ownership, type OwnershipMode } from './ownership.ts';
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
export type GuardedHands = Hands & { readonly [guarded]: true; readonly spots?: Spots; readonly act?: Act; readonly touches?: () => TouchStats };
/** The reason a tool call gives for changing another's build, carried to the hands for the duration of that call. */
export type Act = { run<T>(reason: string, fn: () => Promise<T>): Promise<T> };
export type TouchStats = { mode: OwnershipMode; additive: number; changing: number; thinkFirst: number; codedSkipped: number; refusals: number; changeCap: number; capHit: boolean };

/** Runs a tool's hands calls with the reason its input gave. Hands without a reason channel (a test fake) just run. */
export const actWith = <T>(h: object, reason: string, fn: () => Promise<T>): Promise<T> => ((h as { act?: Act }).act ? (h as { act: Act }).act.run(reason, fn) : fn());
/** What counts as a stated reason: at least 12 characters and 3 words. Shorter is junk, and the think-first prompt comes again. */
export const goodReason = (r: string): boolean => r.length >= 12 && r.split(/\s+/).filter(Boolean).length >= 3;
/** Minimum gap between two chat notices of one agent. */
export const NOTICE_GAP_MS = 20_000;
/** Says the notice in chat only when a player who is not an agent is connected, and at most once per NOTICE_GAP_MS. A skipped notice is still recorded in the touch event. */
export function chatNotice(o: { say: (t: string) => Promise<unknown>; online?: () => Promise<string[]>; isAgent: (name: string) => boolean; now?: () => number }): (t: string) => Promise<void> {
  const now = o.now ?? Date.now;
  let last = -Infinity;
  return async (t) => {
    if (!o.online || now() - last < NOTICE_GAP_MS) return;
    let names: string[];
    try { names = await o.online(); } catch { return; }
    if (!names.some((n) => !o.isAgent(n))) return;
    last = now();
    await o.say(t);
  };
}
/** The same hands for coded routines (upkeep, filler, watch rounds): in norm mode they cannot give a reason, so they only do the additive group. */
export const codedHands = <H extends object>(h: H): H => ((h as any)[CODED] as H | undefined) ?? h;

/** Whether the routines should leave this place alone: refused before, or inside a human's area. */
export const offLimits = (h: { spots?: Spots }, p: Pos, r = 1.5): boolean => !!h.spots && (h.spots.refused(p, r) || h.spots.inHuman(p));

export const RAW_OPS = ['call', 'hover', 'select', 'tap', 'seq', 'until', 'bridge'];
const CAP = Symbol('capabilities');
const CODED = Symbol('coded');
/** Placing within this many tiles of another's build counts as building beside it; a pole counts when it reaches a machine within POLE_REACH (belts, pipes and walls carry no power). */
const BESIDE = 2, POLE_REACH = 3.5;
const POLE_CARRIES = new Set(['transport-belt', 'underground-belt', 'splitter', 'pipe', 'pipe-to-ground', 'wall', 'gate', 'straight-rail', 'curved-rail-a', 'curved-rail-b', 'electric-pole', 'lamp']);
/** Changing or taking acts on others' builds one agent may do in one run in norm mode. */
export const MAX_CHANGES = 10;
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

export type GuardOptions = { board: Board; agent: string; own: Ownership; /** Default norm. */ mode?: OwnershipMode; /** Changing acts on others' builds per run in norm mode (default MAX_CHANGES). */ maxChanges?: number;
  /** The game tick, stamped on what this agent places. */ tick?: () => Promise<number>; now?: () => number;
  /** Says one line in game chat (the announcement before an agent changes another's build). */ say?: (line: string) => Promise<unknown>;
  /** The other agents of the team: coded upkeep may take fuel from a chest one of them placed (a human's chest stays untouched). */ agentNames?: string[] };
/** Items a coded routine may take from a teammate agent's chest: what the fuel upkeep carries to machines. */
export const FUEL_ITEMS = ['coal', 'wood'];
/** Seconds between two board lines about coal taken from one teammate chest. */
export const FUEL_TAKE_NOTE_MS = 10 * 60 * 1000;

/** What the model is told: whose it is and what it may do instead. */
const notYours = (verb: string, e: Ent, owner: string | undefined) =>
  `refused: ${verb} the ${e.name} at ${at(e.position)}: it is not yours${owner ? ` (placed by ${owner})` : ' (a human or another player placed it, or it is not on record)'}. ` +
  'You change only what you placed yourself, natural things and chests their owner marked shared. Build your own, or ask with board_request and let them put it in a shared chest. Do not try this place again.';

/** The hands, checked at every call that changes the world or a container. A refusal is {ok: false, reason, refused: true}. */
export function guardHands(rawIn: FullHands, o: GuardOptions): GuardedHands {
  const raw = rawIn;
  const mode: OwnershipMode = o.mode ?? 'norm';
  const maxChanges = o.maxChanges ?? MAX_CHANGES;
  const now = o.now ?? Date.now;
  // ----- bookkeeping shared by the model's hands and the coded view -----
  const seen = new Map<string, Pos>();
  const claimRefused = new Map<string, () => Promise<boolean>>(); // refusals by a claim: asked again, whether it still holds (a request may have been posted since)
  const seenCoded = new Map<string, Pos>(); // spots a coded routine was told to skip: the model, which can give a reason, is not told "again"
  let total = 0, capNoted = false;
  let humans: Rect[] = [], lastRefresh = -Infinity;
  let reason = ''; // what the tool call in flight said it is for
  const stats = { additive: 0, changing: 0, thinkFirst: 0, codedSkipped: 0, capHit: false };
  const key = (label: string, p: Pos) => label + '@' + Math.round(p.x * 2) + ',' + Math.round(p.y * 2);
  const spots: Spots = {
    refused: (p, r = 1.5) => [...seen.values(), ...seenCoded.values()].some((q) => Math.hypot(q.x - p.x, q.y - p.y) <= r),
    inHuman: (p) => humans.some((r) => p.x >= r.x1 && p.x <= r.x2 && p.y >= r.y1 && p.y <= r.y2),
    refresh: async () => {
      if (now() - lastRefresh < 2000) return;
      lastRefresh = now();
      try { humans = (await o.board.list(o.agent)).claims.filter((c) => c.human).map((c) => c.rect); } catch { /* the last reading stays */ }
    },
    count: () => total,
  };
  const act: Act = { async run(r, fn) { reason = String(r ?? '').trim().slice(0, 160); try { return await fn(); } finally { reason = ''; } } };
  const touches = (): TouchStats => ({ mode, additive: stats.additive, changing: stats.changing, thinkFirst: stats.thinkFirst, codedSkipped: stats.codedSkipped, refusals: total, changeCap: maxChanges, capHit: stats.capHit });
  /** A refusal that need not be asked again: the cap, or this very spot refused before. */
  const early = async (label: string, p: Pos, coded = false): Promise<Refusal | undefined> => {
    if (total >= MAX_REFUSALS) {
      total++;
      if (!capNoted) { capNoted = true; await o.board.noted(o.agent, 'refusal_cap', { refusals: MAX_REFUSALS }); }
      return { ok: false, refused: true, repeat: true, reason: 'refused: ' + MAX_REFUSALS + ' refusals in this run. Stop trying what is refused and work on something else.' };
    }
    const again = claimRefused.get(key(label, p));
    if (again) {
      if (await again()) { total++; return { ok: false, refused: true, repeat: true, reason: 'refused again: the ' + label + ' at ' + at(p) + ' is still inside a claim of someone else (the reason was given before). Ask the holder on the board, or use a spot outside the claim.' }; }
      claimRefused.delete(key(label, p)); seen.delete(key(label, p));
    }
    if (seen.has(key(label, p)) || (coded && seenCoded.has(key(label, p)))) { total++; return { ok: false, refused: true, repeat: true, reason: 'refused again: the ' + label + ' at ' + at(p) + ' is off limits to you (the reason was given before). Do something else.' }; }
    return undefined;
  };
  const refuse = (label: string, p: Pos, r: Refusal): Refusal => { seen.set(key(label, p), p); total++; return r; };
  /** A refusal by a teammate's claim is remembered with the question to ask again; a human's stays as it always was. */
  const refuseClaim = (label: string, p: Pos, c: { reason: string; owner?: unknown; human?: boolean }, again: () => Promise<boolean>): Refusal => {
    if (!c.human) claimRefused.set(key(label, p), again);
    return refuse(label, p, { ok: false, refused: true, reason: c.reason, owner: c.owner as string | undefined });
  };

  type Group = 'additive' | 'changing';
  /** Records one touch of another's build: an event (who, whose, what act, group, reason, where) and the counters. */
  const touch = async (verb: string, group: Group, e: Ent, owner: string | undefined, why: string, coded: boolean) => {
    stats[group]++;
    await o.board.noted(o.agent, 'touch', { act: verb, group, mode, entity: e.name, x: e.position.x, y: e.position.y, owner: owner ?? 'unknown', ...(why ? { reason: why } : {}), ...(coded ? { coded: true } : {}) });
  };
  const thinkFirst = (verb: string, e: Ent, owner: string | undefined, tooShort = false) => {
    stats.thinkFirst++;
    return { ok: false as const, thinkFirst: true as const, reason:
      (tooShort ? 'that reason is too short: give at least 12 characters and 3 words saying what it is for and why changing it helps. ' : '') + 'think first: the ' + e.name + ' at ' + at(e.position) + ' is ' + (owner ? owner + "'s" : 'not on your record (a human or another player placed it)') + '. What does it seem to be for? Would ' + verb.replace(/_/g, ' ') + ' it make things better (a missing pole, an obsolete or blocking build) or only get in their way? ' +
      "Usually leave other players' builds alone. If it clearly improves things, call again with a short reason (one sentence); nothing is refused once you give one." };
  };

  type Decision = { stop: Refusal | ReturnType<typeof thinkFirst> } | { after?: (r?: any) => Promise<void>; before?: () => Promise<void> };
  /** The decision for one act on an entity: a refusal (or think-first), or what to do around the act. */
  const fuelNoted = new Map<string, number>(); // chest -> wall time of the last board line about a take from it
  const decide = async (verb: string, group: Group, e: Ent | undefined, mode2: 'any' | 'share', coded: boolean, item?: unknown): Promise<Decision> => {
    const p = e?.position;
    if (!e || typeof e.name !== 'string' || !p || !isNum(p.x) || !isNum(p.y)) return { stop: { ok: false, refused: true, reason: 'refused: ' + verb + ' needs the entity and a finite position' } };
    const stop = await early(e.name, p, coded);
    if (stop) return { stop };
    await spots.refresh();
    const shared = mode === 'strict' && mode2 === 'share' ? o.own.sharedBy(e.name, p) : undefined;
    // Cooperation (not in strict mode): additive help and hand-gathering of natural things (ore not under another's drill) inside a teammate's claim.
    const help = mode === 'strict' ? undefined : group === 'additive' ? { additive: true } : verb === 'mine' && isNatural(e.name) && !o.own.drillOver(p) ? { natural: true } : undefined;
    // What this agent placed itself is never refused by a teammate's claim (only a human's protected area stops it): a claim laid over my own chest is no reason to lose it.
    const mine = !isNatural(e.name) && o.own.owns(e.name, p);
    const copts = shared || mine ? { humansOnly: true } : help ? { help } : {};
    const c = await o.board.check(o.agent, [around(p, MARGIN)], verb, copts);
    const owner = mine ? undefined : o.own.ownerOf(e.name, p);
    if (!c.ok) {
      // a refusal says whose the thing is as well as which claim stops it
      const whose = owner ? ` (the ${e.name} at ${at(p)} was placed by ${owner})` : '';
      return { stop: refuseClaim(e.name, p, { ...c, reason: c.reason + whose }, async () => !(await o.board.check(o.agent, [around(p, MARGIN)], verb, { ...copts, probe: true })).ok) };
    }
    if (isNatural(e.name) || mine) return {};
    if (mode === 'open') return { after: () => touch(verb, group, e, owner, '', coded) };
    if (mode === 'strict') {
      if (shared) return {};
      await o.board.noted(o.agent, 'ownership_refused', { action: verb, entity: e.name, x: p.x, y: p.y, ...(owner ? { owner } : {}) });
      return { stop: refuse(e.name, p, { ok: false, refused: true, reason: notYours(verb, e, owner), ...(owner ? { owner } : {}) }) };
    }
    // norm
    if (group === 'additive') return { after: () => touch(verb, group, e, owner, '', coded) };
    // Fuel for the machines (coal, wood) may be taken from a chest a teammate AGENT placed: the coded upkeep and the refuel routine put the keep amount back.
    // A human's chest, and anything but fuel, stays off limits to coded routines.
    if (coded && verb === 'take_from' && typeof item === 'string' && FUEL_ITEMS.includes(item) && owner && (o.agentNames ?? []).includes(owner)) {
      return { after: async (r) => {
        const k = key(e.name, p), n = (r?.taken?.[item] ?? 0) as number;
        if (now() - (fuelNoted.get(k) ?? -Infinity) < FUEL_TAKE_NOTE_MS) return;
        fuelNoted.set(k, now());
        try { await o.board.message(o.agent, 'all', `${o.agent} took ${n} ${item} from the chest at ${at(p)} for the boiler`, o.tick ? await o.tick() : null); } catch { /* the board line is a courtesy */ }
      } };
    }
    if (coded) {
      stats.codedSkipped++; seenCoded.set(key(e.name, p), p); // once per spot: upkeep and the filler do not retry it every round
      await o.board.noted(o.agent, 'coded_skipped', { action: verb, entity: e.name, x: p.x, y: p.y, owner: owner ?? 'unknown' });
      return { stop: { ok: false, refused: true, reason: "norm: a coded routine does not change or take from another's build (it cannot say why)" } };
    }
    if (!goodReason(reason)) return { stop: thinkFirst(verb, e, owner, !!reason) };
    if (stats.changing >= maxChanges) { // counts acts that went through, not attempts
      if (!stats.capHit) { stats.capHit = true; await o.board.noted(o.agent, 'change_cap', { cap: maxChanges }); }
      return { stop: { ok: false, refused: true, reason: 'refused: you have already changed or taken from others builds ' + maxChanges + ' times in this run, the most one run may. Work on your own builds.' } };
    }
    const why = reason;
    return {
      before: async () => { try { await o.say?.(clipChat(`${o.agent}: ${verb.replace(/_/g, ' ')} the ${richLine('{entity:' + e.name + '}', { known: new Set([e.name]) })} at ${gpsTag(p)}, ${tagPlaces(why)}`, 200)); } catch { /* chat is a courtesy */ } },
      after: () => touch(verb, group, e, owner, why, coded),
    };
  };

  const build = (coded: boolean) => {
    const gate = (verb: string, group: Group, mode2: 'any' | 'share', onOk?: (r: any, a: any[]) => void): Wrap => (f) => async (...a: any[]) => {
      const d = await decide(verb, group, a[0], mode2, coded, a[1]);
      if ('stop' in d) return d.stop;
      await d.before?.();
      const r = await f(...a);
      if (r?.ok) { onOk?.(r, a); await d.after?.(r); }
      return r;
    };
    const wrappers: Record<string, Wrap> = {
      mine: gate('mine', 'changing', 'any', (_r, a) => o.own.forget(a[0].name, a[0].position)),
      pickUpEntity: gate('pick_up_entity', 'changing', 'any', (_r, a) => o.own.forget(a[0].name, a[0].position)),
      rotateEntity: gate('rotate', 'changing', 'any'),
      insertInto: gate('insert_into', 'additive', 'share'),
      takeFrom: gate('take_from', 'changing', 'share'),
      pickFromSlot: gate('pick_from_slot', 'changing', 'any'),
      putInSlot: gate('put_in_slot', 'additive', 'any'),
      stashInto: gate('stash_into', 'additive', 'any'),
      place: (f) => async (item: string, pos: Pos, ...rest: any[]) => {
        if (!pos || !isNum(pos.x) || !isNum(pos.y)) return { ok: false, refused: true, reason: 'refused: place needs a finite position' };
        const label = String(item);
        const stop = await early(label, pos, coded);
        if (stop) return stop;
        await spots.refresh();
        const size = SIZE[label] ?? UNKNOWN_SIZE;
        const box = around(pos, size / 2 + MARGIN);
        // A thing the claim's holder asked for may go inside the claim (not in strict mode); building beside the holder's work is judged below.
        const copts = mode === 'strict' ? {} : { help: { item: label } };
        const c = await o.board.check(o.agent, [box], 'place', copts);
        if (!c.ok && (c.human || typeof raw.nearby !== 'function' || mode === 'strict')) return refuseClaim(label, pos, c, async () => !(await o.board.check(o.agent, [box], 'place', { ...copts, probe: true })).ok);
        let after: (() => Promise<void>) | undefined, before: (() => Promise<void>) | undefined;
        let beside: { e: any; gap: number } | undefined;
        let pole = false;
        // Building over something someone else placed is a change of it (the game may "place" onto a machine of the same name that already stands).
        if (typeof raw.nearby === 'function') {
          let list;
          try { list = await raw.nearby(size + 4, { center: pos, resources: false, limit: 60 }); } catch (e) {
            return { ok: false, refused: true, reason: 'refused: place could not see what stands at ' + at(pos) + ' (' + (e as Error).message.slice(0, 80) + ')' };
          }
          const mine = around(pos, size / 2 - 0.05);
          pole = /pole|substation/.test(label);
          for (const e of list) {
            if (isNatural(e.name, e.type) || SKIP_TYPES.has(e.type) || !e.box) continue;
            const b = e.box;
            if (b.right_bottom.x <= mine.x1 || b.left_top.x >= mine.x2 || b.right_bottom.y <= mine.y1 || b.left_top.y >= mine.y2) {
              // beside another's build (within 2 tiles), or a pole reaching another's machine: a helpful, additive touch
              const gap = Math.hypot(Math.max(b.left_top.x - mine.x2, mine.x1 - b.right_bottom.x, 0), Math.max(b.left_top.y - mine.y2, mine.y1 - b.right_bottom.y, 0));
              const reach = pole ? (POLE_CARRIES.has(e.type) ? -1 : POLE_REACH) : BESIDE;
              if (gap <= reach && !o.own.owns(e.name, e.position) && (!beside || gap < beside.gap)) beside = { e, gap };
              continue;
            }
            if (o.own.owns(e.name, e.position)) continue;
            const d = await decide('place', 'changing', { name: e.name, position: e.position }, 'any', coded);
            if ('stop' in d) return { ...d.stop, reason: d.stop.reason + ' (placing ' + item + ' at ' + at(pos) + ' would build over it)' };
            after = d.after; before = d.before;
            break;
          }
        }
        if (!c.ok) { // inside a teammate's claim, nothing asked for: allowed only beside the holder's work
          if (!beside || after) return refuseClaim(label, pos, c, async () => !(await o.board.check(o.agent, [box], 'place', { ...copts, probe: true })).ok);
          const c2 = await o.board.check(o.agent, [box], 'place', { help: { additive: true } });
          if (!c2.ok) return refuseClaim(label, pos, c2, async () => !(await o.board.check(o.agent, [box], 'place', { ...copts, probe: true })).ok);
        }
        await before?.();
        const r = await f(item, pos, ...rest);
        if (r?.ok) {
          let tick: number | undefined;
          try { tick = await o.tick?.(); } catch { /* the stamp is a nicety */ }
          o.own.record(r.entity?.name ?? label, r.entity?.position ?? pos, tick);
          await after?.();
          if (!after && beside && mode !== 'strict') await touch(pole ? 'place_pole' : 'place_beside', 'additive', { name: beside.e.name, position: beside.e.position }, o.own.ownerOf(beside.e.name, beside.e.position), '', coded);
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
    const lookWrappers: Record<string, Wrap> = { setRecipe: gate('set_recipe', 'changing', 'any'), feedLab: gate('feed_lab', 'additive', 'any'), at: lookAt };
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
    return wrapObj(raw, wrappers, (k) => (k === 'looks' ? looks : undefined));
  };
  const extras = { spots, act, touches };
  return hide(build(false), extras, hide(build(true), extras)) as unknown as GuardedHands;
}

/** The hands without the raw operations; the full set sits behind a key only the named capabilities know. */
function hide<T extends object>(full: T, extras?: Record<string, unknown>, coded?: object): T {
  return new Proxy(full, {
    get(target, k) {
      if (k === CAP) return target;
      if (k === CODED) return coded;
      if (typeof k === 'string') {
        if (RAW_OPS.includes(k)) return undefined;
        if (extras && k in extras) return extras[k];
      }
      const v = Reflect.get(target, k, target);
      return typeof v === 'function' ? v.bind(target) : v; // a method runs on the real object: its own bridge and helpers stay reachable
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
  return hide(mk(raw, { mine: 'mine', place: 'place', insertInto: 'insert_into', takeFrom: 'take_from', pickFromSlot: 'pick_from_slot', putInSlot: 'put_in_slot', stashInto: 'stash_into', rotateEntity: 'rotate', pickUpEntity: 'pick_up_entity' }, looks)) as unknown as GuardedHands;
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
