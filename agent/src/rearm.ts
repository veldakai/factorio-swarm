// The rearming duty: an agent that came back from a death, or goes about with a pistol or without armour, arms itself before anything
// else, with no model call. One walk past the team's chests brings a submachine gun, 100 of the best magazines and the best armour: ready
// made where a chest holds them, else the plates for them, and the crafting starts on the way. A chest that feeds a machine gives a quarter
// at most in 10 game minutes, one the owner keeps gives nothing, and what a teammate has claimed is left to it. All of it stays inside the team's outermost
// loaded turrets. When no chest holds a spare gun or armour, a well armed agent makes one at a quiet time and puts it with the armour stock.
// The state lives here: a new process starts fresh, and an agent that lacks something then tries at once.
import { ARMOR, betterArmour, gearUp, GUN, missingLine, shortOf, wantsArmor, wantsGun, type Gear, type GearHands, type Stack } from '../../rig/src/routines/gear-up.ts';
import { MAGAZINES, spare, takeStock, type ArmHands } from '../../rig/src/routines/arm.ts';
import { ARMOURS, rank } from '../../rig/src/routines/armour-grid.ts';
import { TURRET_TILES } from '../../rig/src/safe-route.ts';
import { loadGameData, type Recipe } from '../../rig/src/gamedata.ts';
import type { Pos } from '../../rig/src/senses.ts';
import type { ArmourDuty } from './armour.ts';
import { CHEST_TICKS, mergeChests, type Chest } from './chests.ts';
import type { UpkeepReport } from './upkeep.ts';

/** Magazines of the best kind to carry; the gun is filled up from them. */
export const ROUNDS = 100;
/** One try works no longer than this, all its parts together. */
export const TRY_MS = 3 * 60_000;
/** One part of it: a step's hooks are stopped after 90 s (loop.ts). The next step goes on. */
export const PART_MS = 75_000;
/** A try ends when this many chests gave nothing. */
export const MAX_FAILS = 2;
/** After a try that left something out, and between two looks for a spare set. */
export const AGAIN_TICKS = 10 * 3600;
/** No chest farther away than this. */
export const REACH_TILES = 150;
/** So far outside the outermost loaded turret is still beside it. */
const BESIDE = 6;
/** Fewer loaded turrets than this make no line to stay behind. */
const LINE_TURRETS = 3;
/** The most chests one walk goes to. */
export const MAX_STOPS = 6;
const MAX_SEARCH = 20_000;
/** What one more chest, and a look older than CHEST_TICKS, cost against a longer way (tiles). */
const STOP_COST = 25, OLD_COST = 40;
const CLAIM_MS = TRY_MS, MAX_SHARES = 4;
const SPARE_CLAIM = 'rearm:spare';

type Need = Record<string, number>;
export type Stop = { chest: Chest; take: Need };
export type RearmOptions = {
  hands: GearHands; take: ArmHands; tick: () => Promise<number>;
  /** What the team's chests hold (chests.ts allTeamChests), however old the look. */
  chests: () => Promise<Chest[]>;
  /** Takes these keys for so long and returns those that are this agent's now (Board.claimFuel); 0 gives them back. */
  claim?: (keys: string[], ms: number) => Promise<string[]>;
  /** The team's loaded gun turrets. */
  turrets?: () => Promise<Pos[]>;
  /** Chests nothing is taken from (turret-ammo.ts keptChests). */
  kept?: () => Pos[];
  /** An enemy that moves is near: not now. */
  danger?: () => Promise<boolean>;
  /** Whether the straight way to a chest is clear of biters seen lately. */
  safe?: (from: Pos, to: Pos) => boolean;
  /** A fight is on or just over: only a respawned agent begins then. */
  trouble?: () => boolean;
  /** No order, no attack: time for a spare set. */
  quiet?: (at?: Pos) => Promise<boolean>;
  /** The game tick of the last death. */
  died?: () => number | undefined;
  /** Looks at a chest again after a take, for what the team knows of it. */
  look?: (chest: { name: string; position: Pos }) => Promise<unknown>;
  /** Puts n of an item from the bag into a chest (Player.stashInto). */
  stash?: (chest: { name: string; position: Pos }, item: string, n: number) => Promise<{ ok: boolean; reason?: string; moved?: number; /** The chest feeds what cannot use it. */ foreign?: unknown }>;
  /** The one place where a walk of this duty is written to the trace. */
  record?: (what: string, work: (signal?: AbortSignal) => Promise<UpkeepReport | undefined>, signal?: AbortSignal) => Promise<UpkeepReport | undefined>;
  recipes?: Record<string, Recipe>; now?: () => number;
};

const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
const count = (bag: Stack[], item: string) => bag.reduce((n, s) => n + (s.name === item ? s.count : 0), 0);
const keyOf = (c: Pick<Chest, 'name' | 'x' | 'y'>) => `${c.name}@${c.x},${c.y}`;
/** What the n largest of these are together. */
const most = (list: number[], n: number) => [...list].sort((a, b) => b - a).slice(0, n).reduce((s, x) => s + x, 0);
const list = (need: Need) => Object.entries(need).map(([k, n]) => `${n} ${k}`).join(', ');

/** Whether p lies beyond the outermost loaded turrets, seen from the middle of them all. */
export function beyondTurrets(p: Pos, turrets: Pos[]): boolean {
  if (turrets.length < LINE_TURRETS) return false;
  const m = { x: turrets.reduce((n, t) => n + t.x, 0) / turrets.length, y: turrets.reduce((n, t) => n + t.y, 0) / turrets.length }, far = dist(m, p);
  if (far < 1) return false;
  const u = { x: (p.x - m.x) / far, y: (p.y - m.y) / far };
  return far - Math.max(...turrets.map((t) => (t.x - m.x) * u.x + (t.y - m.y) * u.y)) > BESIDE;
}

/** The raw material the bag is short of for one of each item, counted together. */
const shortOfAll = (items: string[], bag: Stack[], recipes: Record<string, Recipe>): Need => (!items.length ? {}
  : shortOf('*', bag, { ...recipes, '*': { categories: ['crafting'], ingredients: items.map((name) => ({ name, amount: 1 })), results: [{ name: '*', amount: 1 }] } as unknown as Recipe }));

/** The cheapest walk that brings all of need: the chests in order and what each gives. Undefined: MAX_STOPS of them do not hold it. free: what a chest may give of an item. */
export function planWalk(need: Need, from: Pos, chests: Chest[], tick: number, free: (c: Chest, item: string) => number): Stop[] | undefined {
  const items = Object.keys(need), of = new Map(chests.map((c) => [c, Object.fromEntries(items.map((i) => [i, free(c, i)]))]));
  const use = chests.filter((c) => items.some((i) => of.get(c)![i]! > 0));
  /** Whether so many of the chests can hold what is left of each item. */
  const within = (left: Need, list: Chest[], stops: number) => Object.entries(left).every(([i, n]) => most(list.map((c) => of.get(c)![i]!), stops) >= n);
  const price = (at: Pos, c: Chest) => dist(at, c) + STOP_COST + (tick - c.tick > CHEST_TICKS ? OLD_COST : 0);
  let best: { cost: number; stops: Stop[] } | undefined, looked = 0;
  const go = (at: Pos, left: Need, cost: number, stops: Stop[]): void => {
    if (!Object.keys(left).length) { if (!best || cost < best.cost) best = { cost, stops }; return; }
    const others = use.filter((c) => !stops.some((s) => s.chest === c));
    if (!within(left, others, MAX_STOPS - stops.length)) return;
    const next = others.flatMap((chest) => {
      const take: Need = {}, rest: Need = {};
      let share = 0;
      for (const [i, n] of Object.entries(left)) { const k = Math.min(n, of.get(chest)![i]!); if (k > 0) { take[i] = k; share += k / n; } if (n > k) rest[i] = n - k; }
      return share ? [{ chest, take, rest, cost: price(at, chest), share }] : [];
    }).sort((a, b) => b.share / b.cost - a.share / a.cost);
    for (const n of next) {
      if (looked++ > MAX_SEARCH) return;
      if (!best || cost + n.cost < best.cost) go(n.chest, n.rest, cost + n.cost, [...stops, { chest: n.chest, take: n.take }]);
    }
  };
  go(from, need, 0, []);
  return best?.stops;
}

export function rearmDuty(o: RearmOptions) {
  const now = o.now ?? Date.now, recipes = () => o.recipes ?? loadGameData().recipes;
  let busy = false, lacking = false, after = -Infinity, stuck = false, spareAfter = -Infinity;
  /** The try under way: it goes on at the next step. */
  let run: { spent: number; fails: number; got: string[]; stops: number; dead: boolean } | undefined;
  let startedAt = -Infinity; // the tick the last try began
  let deathSeen = -Infinity; // the last death a step knew of
  let turrets: Pos[] = [];
  let own: Chest[] = []; // what this duty saw in the chests it opened, newer than what the team knows
  let took: { item: string; chest: string; n: number; tick: number }[] = []; // by this duty in the last AGAIN_TICKS: a feeding chest gives a quarter of what it held before
  const gave = (c: Chest, item: string) => took.reduce((n, t) => n + (t.item === item && t.chest === keyOf(c) ? t.n : 0), 0);
  const noSpares = new Set<string>(); // chests that refused a spare gun or armour, for what they feed: until a restart or another surface
  const bad = new Map<string, number>(); // a chest that gave nothing -> the tick until which it is left out
  const theirs = new Map<string, number>(); // item@chest -> what teammates have claimed there
  let held: string[] = [];

  const release = async () => { const keys = held; held = []; theirs.clear(); if (keys.length) await o.claim?.(keys, 0).catch(() => []); };

  type World = { me: Pos; bag: Stack[]; g: Gear; tick: number; chests: Chest[]; free: (c: Chest, item: string) => number };
  const world = async (): Promise<World> => {
    const [g, me, tick, all] = [await o.hands.gear(), await o.hands.self(), await o.tick(), await o.chests()];
    turrets = await o.turrets?.().catch(() => turrets) ?? turrets;
    const kept = o.kept?.() ?? [], from = me.position!;
    own = own.filter((c) => tick - c.tick < CHEST_TICKS);
    took = took.filter((t) => tick - t.tick < AGAIN_TICKS);
    const chests = mergeChests(all, own, tick, Infinity).filter((c) => dist(from, c) <= REACH_TILES && (bad.get(keyOf(c)) ?? -Infinity) <= tick && !kept.some((k) => dist(k, c) < 1)
      && !beyondTurrets(c, turrets) && (o.safe?.(from, c) ?? true));
    return { me: from, bag: me.inventory, g, tick, chests, free: (c, item) => Math.max(0, spare(c.items[item] ?? 0, c.feeds, gave(c, item)) - (theirs.get(`${item}@${keyOf(c)}`) ?? 0)) };
  };

  const magazinesOf = (w: World, kind: string) => count(w.bag, kind) + w.g.ammo.reduce((n, s) => n + (s?.name === kind ? s.count : 0), 0);
  /** What is still to be fetched, in the order gun, magazines, armour, each only when the chests can give all of it; lacks: what they cannot. without: no material is fetched for these. */
  const wanted = (w: World, without: string[] = []): { need: Need; craft: string[]; lacks: string[] } => {
    const lacks: string[] = [], craft: string[] = [], has = (item: string) => count(w.bag, item) > 0 || w.g.queued.includes(item);
    let need: Need = {}, ready: Need = {};
    const total = (item: string) => w.chests.reduce((n, c) => n + w.free(c, item), 0);
    const fits = (n: Need) => Object.entries(n).every(([i, k]) => total(i) >= k);
    const material = (item: string): void => {
      const all = shortOfAll([...craft, item], w.bag, recipes()), rest = shortOfAll(craft, w.bag, recipes());
      const its = Object.fromEntries(Object.entries(all).flatMap(([i, n]) => (n > (rest[i] ?? 0) ? [[i, n - (rest[i] ?? 0)]] : [])));
      if (without.includes(item) && Object.keys(its).length) { lacks.push(`${missingLine(item, its)}, spread over more than ${MAX_STOPS} chests`); return; }
      if (fits(all)) { craft.push(item); return; }
      const gone = Object.fromEntries(Object.entries(all).flatMap(([i, n]) => (total(i) < n ? [[i, n - total(i)]] : [])));
      lacks.push(`${missingLine(item, gone)} than the team's chests can give`);
    };
    if (wantsGun(w.g) && !has(GUN)) { if (total(GUN)) ready[GUN] = 1; else material(GUN); }
    // as many as a walk can bring beside a gun and armour
    const kinds = MAGAZINES.map((kind) => ({ kind, have: magazinesOf(w, kind), more: most(w.chests.map((c) => w.free(c, kind)), MAX_STOPS - 2) }));
    if (!kinds.some((k) => k.have >= ROUNDS && !kinds.some((b) => MAGAZINES.indexOf(b.kind) < MAGAZINES.indexOf(k.kind) && b.have + b.more >= ROUNDS))) {
      const k = kinds.find((x) => x.have + x.more >= ROUNDS) ?? [...kinds].sort((a, b) => b.have + b.more - a.have - a.more)[0]!, n = Math.min(ROUNDS - k.have, k.more);
      if (n > 0) ready[k.kind] = n;
      if (k.have + n < ROUNDS) lacks.push(`the team's chests cannot give ${ROUNDS - k.have - n} more magazines`);
    }
    if (wantsArmor(w.g) && !has(ARMOR) && !(rank(betterArmour(w.g, w.bag)) >= rank(ARMOR))) {
      const best = [...ARMOURS].reverse().find((a) => rank(a) > rank(w.g.armor) && total(a) > 0);
      if (best && rank(best) >= rank(ARMOR)) ready[best] = 1;
      else {
        material(ARMOR);
        if (best && !craft.includes(ARMOR) && !count(w.bag, best)) ready[best] = 1; // light armour until then
      }
    }
    need = { ...ready, ...shortOfAll(craft, w.bag, recipes()) };
    return { need, craft, lacks };
  };

  /** Claims what the walk takes. False: a teammate was first somewhere, and the plan has to be made anew without its share. */
  const claimed = async (stops: Stop[], w: World): Promise<boolean> => {
    if (!o.claim) return true;
    const claim = async (key: string) => (await o.claim!([key], CLAIM_MS).catch(() => [key])).length > 0; // a busy board holds nobody up
    for (const { chest, take } of stops) for (const [item, n] of Object.entries(take)) {
      const at = `${item}@${keyOf(chest)}`, mine = held.find((k) => k.startsWith(`rearm:${at}#`));
      if (mine && await claim(mine)) continue; // for another while
      held = held.filter((k) => k !== mine);
      const shares = Math.min(MAX_SHARES, Math.floor(w.free(chest, item) / n));
      let got = false;
      for (let i = 1; i <= shares && !got; i++) {
        const key = `rearm:${at}#${i}`;
        got = await claim(key);
        if (got) held.push(key);
      }
      // the arming duty and the ammunition round claim the whole chest (stocks.ts)
      if (got && MAGAZINES.includes(item)) {
        const key = `arm:${keyOf(chest)}`;
        if (await claim(key)) held.push(key);
        else if (w.free(chest, item) < 2 * n + 200) got = false;
      }
      if (!got) { theirs.set(at, Infinity); return false; }
    }
    return true;
  };

  /** want: what is wanted when no material is fetched for those named. */
  const plan = async (w: World, want: (without: string[]) => { need: Need; craft: string[]; lacks: string[] }) => {
    const without: string[] = [];
    for (;;) { // every round leaves one item of one chest out, or the material of one craft
      const x = want(without), stops = Object.keys(x.need).length ? planWalk(x.need, w.me, w.chests, w.tick, w.free) : [];
      if (stops && await claimed(stops, w)) return { ...x, stops };
      if (stops) continue;
      const drop = [ARMOR, GUN].find((i) => x.craft.includes(i) && !without.includes(i));
      if (!drop) return { ...x, stops: [], lacks: [...x.lacks, `${list(x.need)}: spread over more than ${MAX_STOPS} chests`] };
      without.push(drop);
    }
  };

  /** Takes all of a stop; what came. */
  const visit = async (s: Stop, until: number, signal?: AbortSignal): Promise<{ took: Need; why?: string }> => {
    const at = { name: s.chest.name, position: { x: s.chest.x, y: s.chest.y } }, came: Need = {};
    let why: string | undefined, contents: { name: string; count: number }[] | undefined, emptied: boolean | undefined;
    for (const [item, n] of Object.entries(s.take)) {
      const r = await takeStock(o.take, at, item, () => n, { ...(signal ? { signal } : {}), ...(s.chest.feeds ? { emptied: true } : {}), gave: gave(s.chest, item), deadline: until, now });
      if (r.contents) { contents = r.contents; emptied = r.emptied; }
      if (r.taken) { came[item] = r.taken; took.push({ item, chest: keyOf(s.chest), n: r.taken, tick: await o.tick() }); } else why ??= r.reason ?? 'nothing came';
      if (signal?.aborted || (!r.ok && !r.contents)) break; // the chest cannot be reached or opened
    }
    if (contents) {
      const items: Record<string, number> = {};
      for (const c of contents) if (c.count > 0) items[c.name] = (items[c.name] ?? 0) + c.count;
      own = [...own.filter((c) => keyOf(c) !== keyOf(s.chest)), { ...s.chest, items, tick: await o.tick(), ...(emptied ? { feeds: true as const } : {}) }];
    }
    if (!signal?.aborted) await o.look?.(at).catch(() => {});
    return { took: came, ...(why ? { why } : {}) };
  };

  /** Starts what the bag already holds the material for, so that it is made during the walk. */
  const startCrafts = async (items: string[], made?: string[]): Promise<void> => {
    for (const item of items) {
      const bag = (await o.hands.self()).inventory;
      if (count(bag, item) || (await o.hands.gear()).queued.includes(item)) continue;
      if (Object.keys(shortOf(item, bag, recipes())).length) return; // the first comes first: what is left of its material is not used up
      if (!(await o.hands.craft(item, 1)).ok) return; // gear_up says why
      made?.push(`crafted ${item}`);
      await o.hands.closeGui();
    }
  };

  /** The gun's slot is filled up from the bag. */
  const fillGun = async (): Promise<void> => {
    const g = await o.hands.gear(), i = g.selected - 1, slot = g.ammo[i];
    if (g.guns[i] !== GUN || !slot || slot.count >= ROUNDS || !count((await o.hands.self()).inventory, slot.name)) return;
    if (!(await o.hands.pickItem(slot.name)).ok) return;
    await o.hands.closeGui();
    const at = await o.hands.hudSlot('ammo', i);
    if (at) await o.hands.click(at);
    await o.hands.clearCursor();
  };

  const worn = (g: Gear) => `${g.guns[g.selected - 1] ?? 'no gun'}${g.ammo[g.selected - 1] ? ` with ${g.ammo[g.selected - 1]!.count} ${g.ammo[g.selected - 1]!.name}` : ''}, ${g.armor ?? 'no armour'}`;
  const report = (text: string, ran: boolean, ok: boolean): UpkeepReport => ({ line: `Arming: ${text}`, ran, ok, reminder: true }) as UpkeepReport;

  /** One part of a try. */
  const part = async (r: NonNullable<typeof run>, signal?: AbortSignal): Promise<UpkeepReport | undefined> => {
    const from = now(), until = from + Math.min(PART_MS, TRY_MS - r.spent), stopped = () => signal?.aborted, late = () => now() >= until;
    const before = r.got.length;
    let lacks: string[] = [], why: string | undefined;
    const goesOn = (): UpkeepReport | undefined => {
      r.spent += now() - from;
      return r.got.length > before ? report(`done for you so far: ${r.got.join(', ')}. The rest follows by itself at your next step.`, true, true) : undefined;
    };
    while (!late() && r.fails < MAX_FAILS) {
      const w = await world(), p = await plan(w, (without) => wanted(w, without));
      lacks = p.lacks;
      if (stopped()) return goesOn();
      const next = p.stops[0];
      await startCrafts(p.craft, r.got);
      if (!next) break;
      const { took, why: no } = await visit(next, until, signal);
      if (Object.keys(took).length) { r.stops++; r.got.push(`${list(took)} from the ${next.chest.name} at ${next.chest.x}, ${next.chest.y}`); }
      if (stopped()) return goesOn();
      if (no && !Object.keys(took).length && !late()) {
        r.fails++;
        why = `the ${next.chest.name} at ${next.chest.x}, ${next.chest.y}: ${no}`;
        bad.set(keyOf(next.chest), (await o.tick()) + AGAIN_TICKS);
      }
    }
    const left = until - now(), dressed = await gearUp(o.hands, { recipes: recipes(), craftWaitMs: Math.max(1000, left), ...(signal ? { signal } : {}) });
    if (stopped()) return goesOn();
    if (dressed.ok) await fillGun();
    const g = await o.hands.gear(), bag = (await o.hands.self()).inventory, tick = await o.tick();
    r.spent += now() - from;
    r.got.push(...dressed.did);
    const lacksGun = wantsGun(g), lacksArmor = wantsArmor(g);
    lacking = lacksGun || lacksArmor;
    if (lacking && r.spent < TRY_MS && r.fails < MAX_FAILS && (late() || /still crafting/.test(dressed.reason ?? ''))) {
      return report(`done for you so far: ${r.got.join(', ') || 'nothing yet'}. The rest follows by itself at your next step.`, true, true);
    }
    // over: done, or given up for now
    run = undefined;
    after = lacking ? tick + AGAIN_TICKS : -Infinity;
    stuck = lacking && !!makeable(g, bag);
    await release();
    const did = r.got.length ? `${r.dead ? 'after your death ' : ''}done for you: ${r.got.join(', ')}. You have ${worn(g)}.` : `you have ${worn(g)}.`;
    if (!lacking) return report(`${did}${lacks.length ? ` Not done: ${lacks.join('; ')}.` : ''}`, true, true);
    const still = Object.entries(dressed.missing).map(([item, m]) => missingLine(item, m));
    const reason = [...(lacks.length ? lacks : still), ...(why ? [why] : []), ...(!dressed.ok && dressed.reason ? [dressed.reason] : []), ...(r.spent >= TRY_MS ? ['3 minutes were not enough'] : [])];
    return report(`${did} Missing: ${reason.join('; ') || 'unknown'}. Tried again by itself in 10 minutes.`, r.got.length > 0, false);
  };

  /** What of the wanted things the bag holds or can make now. */
  const makeable = (g: Gear, bag: Stack[]): string | undefined => {
    const can = (item: string) => count(bag, item) > 0 || !Object.keys(shortOf(item, bag, recipes())).length;
    return wantsGun(g) && can(GUN) ? GUN : betterArmour(g, bag) ?? (wantsArmor(g) && can(ARMOR) ? ARMOR : undefined);
  };

  const guarded = async (work: () => Promise<UpkeepReport | undefined>, signal?: AbortSignal): Promise<UpkeepReport | undefined> => {
    if (busy) return undefined;
    busy = true;
    try { return await work(); } catch (e) {
      const text = (e instanceof Error ? e.message : String(e)).slice(0, 160);
      if (signal?.aborted || /no character/.test(text)) return undefined; // stopped, or dead: a later step goes on
      run = undefined;
      after = spareAfter = await o.tick().then((t) => t + AGAIN_TICKS, () => after);
      await release();
      return report(`it failed: ${text}. Tried again by itself in 10 minutes.`, false, false);
    } finally { busy = false; }
  };
  const recorded = (what: string, work: (signal?: AbortSignal) => Promise<UpkeepReport | undefined>, signal?: AbortSignal) => (o.record ? o.record(what, work, signal) : work(signal));

  const step = (signal?: AbortSignal): Promise<UpkeepReport | undefined> => guarded(async () => {
    if (signal?.aborted) return undefined;
    const g = await o.hands.gear(), me = await o.hands.self();
    lacking = wantsGun(g) || wantsArmor(g);
    deathSeen = o.died?.() ?? deathSeen;
    if (!lacking) { if (run) { run = undefined; await release(); } after = -Infinity; return undefined; }
    if (me.opened !== 'none' || me.cursor || !me.position) return undefined; // the model is using a window or its hand
    const tick = await o.tick(), died = o.died?.(), dead = died !== undefined && died >= startedAt && died <= tick && tick - died < AGAIN_TICKS;
    if (dead) { after = -Infinity; run = undefined; stuck = false; } // a new body: what the last one tried says nothing
    const has = makeable(g, me.inventory);
    if (!has) stuck = false;
    if (!run && tick < after && (!has || stuck)) return undefined;
    if ((!run && !dead && o.trouble?.()) || await o.danger?.()) return undefined;
    if (!run) { run = { spent: 0, fails: 0, got: [], stops: 0, dead }; startedAt = tick + 1; }
    const r = run;
    return recorded(r.dead ? 'arming after a respawn' : 'arming', (s) => part(r, s), signal);
  }, signal);

  /** A free gun slot takes a gun that was just made: it goes back into the bag. */
  const gunToBag = async (index: number): Promise<void> => {
    await o.hands.closeGui();
    const at = await o.hands.hudSlot('gun', index);
    if (!at) return;
    await o.hands.click(at);
    if ((await o.hands.openInventory()).ok) { const free = await o.hands.freeBagSlot(); if (free) await o.hands.click(free); }
    await o.hands.clearCursor();
    await o.hands.closeGui();
  };

  /** Makes the spare gun or armour that no chest of the team holds and puts it with the armour stock. */
  const spareSet = (signal?: AbortSignal): Promise<UpkeepReport | undefined> => guarded(async () => {
    if (!o.stash || lacking || signal?.aborted || o.trouble?.()) return undefined;
    const tick = await o.tick();
    if (tick < spareAfter || !(await o.quiet?.() ?? true) || await o.danger?.()) return undefined;
    spareAfter = tick + AGAIN_TICKS;
    const w = await world(), me = await o.hands.self();
    if (me.opened !== 'none' || me.cursor || !w.g.known.gun || !w.g.known.armor) return undefined;
    const all = await o.chests(), holds = (test: (i: string) => boolean) => all.filter((c) => Object.entries(c.items).some(([i, n]) => n > 0 && test(i)));
    const isArmour = (i: string) => rank(i) >= rank(ARMOR), make = [...(holds((i) => i === GUN).length ? [] : [GUN]), ...(holds(isArmour).length ? [] : [ARMOR])];
    if (!make.length) return undefined;
    // where the armour stock is: a chest with a gun or armour, else the largest free stock of magazines
    const rounds = (c: Chest) => MAGAZINES.reduce((n, m) => n + (c.items[m] ?? 0), 0);
    const home = w.chests.filter((c) => !c.feeds && !noSpares.has(keyOf(c))).sort((a, b) => Number(Object.keys(b.items).some((i) => i === GUN || isArmour(i))) - Number(Object.keys(a.items).some((i) => i === GUN || isArmour(i))) || rounds(b) - rounds(a))[0];
    if (!home || (!rounds(home) && !Object.keys(home.items).some((i) => i === GUN || isArmour(i)))) return undefined;
    if (!(await o.quiet?.({ x: home.x, y: home.y }) ?? true)) return undefined; // nor at the chest
    if (o.claim && !(await o.claim([SPARE_CLAIM], CLAIM_MS)).length) return undefined; // a teammate makes it
    try {
      const craft = make.filter((i) => !count(w.bag, i));
      if (Object.entries(shortOfAll(craft, w.bag, recipes())).some(([i, n]) => w.chests.reduce((s, c) => s + w.free(c, i), 0) < n)) return undefined; // no material: nothing is begun
      return await recorded('a spare gun and armour', async (signal) => {
        const until = now() + PART_MS;
        let fails = 0;
        for (;;) {
          const x = await world(), left = craft.filter((i) => !count(x.bag, i) && !x.g.queued.includes(i) && x.g.guns.filter((n) => n === i).length < 2);
          const p = await plan(x, () => ({ need: shortOfAll(left, x.bag, recipes()), craft: left, lacks: [] }));
          await startCrafts(left);
          if (!p.stops[0]) break;
          const v = await visit(p.stops[0], until, signal);
          if (signal?.aborted || now() >= until) return undefined;
          if (!Object.keys(v.took).length) { if (++fails >= MAX_FAILS) return undefined; bad.set(keyOf(p.stops[0].chest), x.tick + AGAIN_TICKS); }
        }
        const put: string[] = [];
        let refused = '';
        for (const item of make) {
          let g = await o.hands.gear();
          while (!count((await o.hands.self()).inventory, item) && g.queued.includes(item) && now() < until && !signal?.aborted) { await new Promise((r) => setTimeout(r, 500)); g = await o.hands.gear(); }
          const second = item === GUN ? g.guns.findLastIndex((n, i) => n === GUN && i !== g.selected - 1) : -1;
          if (!count((await o.hands.self()).inventory, item) && second >= 0) await gunToBag(second);
          if (signal?.aborted || !count((await o.hands.self()).inventory, item)) continue;
          const at = { name: home.name, position: { x: home.x, y: home.y } };
          if (!(await o.take.walkTo(at.position, 6, Math.max(1, until - now()))).ok) break;
          const r = await o.stash!(at, item, 1);
          if (r.moved) put.push(item);
          else if (r.foreign) { noSpares.add(keyOf(home)); refused = `a spare ${item} made, it is in your bag: ${r.reason}. That chest is not tried again.`; break; }
          await o.look?.(at).catch(() => {});
        }
        return put.length ? report(`a spare ${put.join(' and ')} made and put into the ${home.name} at ${home.x}, ${home.y}, for whoever needs it next.${refused && ` ${refused}`}`, true, true) : refused ? report(refused, true, false) : undefined;
      }, signal);
    } finally { await release(); await o.claim?.([SPARE_CLAIM], 0).catch(() => []); }
  }, signal);

  return {
    step, spareSet,
    /** The agent lacks a gun or armour, by its last step. */
    lacking: (): boolean => lacking,
    /** Asked at every step (duties.ts, pressing): a try that has begun goes on, one that is due waits for no turn, and a death is looked into at once. */
    going: (): boolean => run !== undefined || lacking || (o.died?.() ?? -Infinity) > deathSeen,
    /** Whether a call to a far place ends the work: an attack in reach of loaded turrets is answered with what the agent has, another waits until it is armed. */
    yields: async (attacks: () => Promise<Pos[]>): Promise<boolean> => {
      if (!busy || !lacking) return true;
      const [places, loaded] = [await attacks(), await o.turrets?.().catch(() => turrets) ?? turrets];
      return places.some((p) => loaded.some((t) => dist(t, p) <= TURRET_TILES));
    },
    /** Another surface: the places known here lie elsewhere. */
    moved: (): void => { own = []; took = []; turrets = []; bad.clear(); noSpares.clear(); after = spareAfter = -Infinity; run = undefined; void release(); },
  };
}
export type RearmDuty = ReturnType<typeof rearmDuty>;

/** The armour duty with rearming before it: while the agent lacks a gun or armour the older duty leaves the chests alone. */
export const withRearm = (armour: ArmourDuty, rearm: RearmDuty): ArmourDuty & { going: () => boolean } => ({
  ...armour,
  going: rearm.going,
  step: async (signal, told) => {
    const r = await rearm.step(signal);
    if (r || rearm.lacking()) return r;
    return await armour.step(signal, told) ?? (signal?.aborted ? undefined : await rearm.spareSet(signal));
  },
});
