// launch_rocket: from a standing rocket silo to a launched rocket. It walks to the silo, reads its window, puts in the parts and
// the cargo the bag holds, and launches it to a new space platform (starter pack as cargo) or to one that is in orbit here. While
// the rocket is assembling it returns with the time to come back. Every click goes to a control found on screen (layout.ts) and is verified by reading the window or the list of
// platforms. Expected problems come back as ok false, each naming the next step. Measured on 2.1.28 (docs/routines.md).
import * as senses from '../senses.ts';
import { centre, destinationRows, newPlatformButton, readTree, siloButtons, type Tree } from '../layout.ts';
import { totals, type Opened } from '../machines.ts';
import { Cancelled, type StopReason } from '../cancel.ts';
import { platformBuild, type BuildHands } from './platform-build.ts';
import { hubFull } from './platform-look.ts';
import type { Player } from '../player.ts';
import type { Entity, Pos } from '../senses.ts';

export const LAUNCH = { name: 'launch_rocket', version: 1 } as const;
export const SILO = 'rocket-silo';
export const STARTER_PACK = 'space-platform-starter-pack';
/** The target that makes a new platform; any other target is a platform's name. */
export const NEW_PLATFORM = 'new';
/** What a call may take: the walk, putting things in and the flight (28 s from Create to a platform). It never waits for the parts. */
export const LAUNCH_SECONDS = 170;
/** Seconds a rocket part takes without modules, and to raise the finished rocket. */
const PART_SECONDS = 3;
const RAISE_SECONDS = 15;
const FLIGHT_MS = 75_000;
/** The silo works ahead of what is put in: a fresh stack goes in when it holds less than this many parts' worth. */
const REFILL_PARTS = 10;

/** Stages of defines.rocket_silo_status: the finished rocket is being raised, or it is on its way out. */
const RAISING = new Set(['create_rocket', 'lights_blinking_open', 'doors_opening', 'doors_opened', 'rocket_rising', 'arms_advance']);
const LEAVING = new Set(['launch_started', 'launch_starting', 'engine_starting', 'arms_retract', 'rocket_flying']);
const READY = 'rocket_ready';

export type Counts = Record<string, number>;
export type PartRecipe = { name: string; amount: number; stack: number }[];
export type SiloState = {
  parts: number; parts_needed: number; stage: string; status: string;
  /** The rocket stands and waits for its launch. */
  ready: boolean;
  /** What the silo still has to be given for this rocket (nothing once it is built). */
  missing: Counts;
  in_silo: Counts; cargo: Counts;
  /** In the silo's own module slots: not cargo, the rocket does not carry it. */
  modules?: Counts;
};
export type Platform = { index: number; name: string; location: string | null; state: string; hub: boolean };
export type Platforms = { here: string | null; list: Platform[] };

export type LaunchHands = Pick<Player, 'self' | 'nearby' | 'walkTo' | 'openEntity' | 'opened' | 'insertInto' | 'putInSlot' | 'clearCursor' | 'closeGui' | 'openMap' | 'closeMap' | 'click' | 'until' | 'bridge' | 'name' | 'window'> & BuildHands;
export type LaunchOptions = {
  at: Pos;
  /** 'new' for a new platform, else the name of a platform in orbit here. */
  target: string;
  /** What to load; for a new platform the starter pack is taken by itself. count 0 or omitted: all that fits. */
  cargo?: { item: string; count?: number };
  dryRun?: boolean;
};
export type LaunchResult = {
  ok: boolean; reason?: string; interrupted?: StopReason;
  launched: boolean;
  /** One line for a person: what the silo shows. */
  line?: string;
  silo?: SiloState & { x: number; y: number };
  put_in?: Counts; platform?: Platform; platforms?: Omit<Platform, 'index'>[]; next?: string; note?: string;
};

const PLATFORMS = `local P = game.get_player(A.player)
local names = {}
for k, v in pairs(defines.space_platform_state) do names[v] = k end
local out = {}
for _, q in pairs(P.force.platforms) do
  if q.valid then out[#out+1] = {index = q.index, name = q.name, location = q.space_location and q.space_location.name or false, state = names[q.state], hub = q.hub ~= nil} end
end
local home = P.physical_surface.planet
return helpers.table_to_json{here = home and home.name or false, list = out}`;

/** The own side's space platforms, as the list of surfaces beside the remote view shows them, and the planet the character is on. */
export async function readPlatforms(h: Pick<Player, 'bridge' | 'name'>): Promise<Platforms> {
  const r = await senses.query(h.bridge, PLATFORMS, { player: h.name });
  return { here: r.here || null, list: (Array.isArray(r.list) ? r.list : []).map((p: Platform & { location: string | false }) => ({ ...p, location: p.location || null })) };
}

const PART = `local r = prototypes.recipe[A.recipe]
local out = {}
for _, i in ipairs(r and r.ingredients or {}) do
  if i.type == 'item' then out[#out+1] = {name = i.name, amount = i.amount, stack = prototypes.item[i.name].stack_size} end
end
return #out > 0 and helpers.table_to_json(out) or '[]'`;

const ITEM = `local p = prototypes.item[A.item]
return helpers.table_to_json{module = p ~= nil and p.type == 'module', stack = p and p.stack_size or 1}`;

/** Whether an item is a module, and how many make a stack: what its tooltip shows. */
export const readItem = (h: Pick<Player, 'bridge'>, item: string): Promise<{ module?: boolean; stack?: number }> => senses.query(h.bridge, ITEM, { item });

/** What one rocket part is made of: the recipe the silo window shows. */
export const readPart = (h: Pick<Player, 'bridge'>, recipe: string): Promise<PartRecipe> => senses.query(h.bridge, PART, { recipe });

/** The state of the silo from its open window and the recipe of a rocket part. */
export function siloState(o: Opened, recipe: PartRecipe): SiloState {
  const r = o.rocket ?? { parts: 0, parts_needed: 0, stage: 'unknown' };
  const in_silo = totals(o.inventories.input), missing: Counts = {};
  if (r.stage !== READY && !RAISING.has(r.stage) && !LEAVING.has(r.stage)) {
    const left = r.parts_needed - r.parts - ((o.progress ?? 0) > 0 ? 1 : 0); // the part in work has its material already
    for (const i of recipe) { const n = left * i.amount - (in_silo[i.name] ?? 0); if (n > 0) missing[i.name] = n; }
  }
  return { parts: r.parts, parts_needed: r.parts_needed, stage: r.stage, status: o.status, ready: r.stage === READY, missing, in_silo, cargo: totals(o.inventories.cargo),
    ...(o.inventories.modules?.items.length ? { modules: totals(o.inventories.modules) } : {}) };
}

export const words = (c: Counts): string => Object.entries(c).map(([n, k]) => `${k} ${n}`).join(', ');
/** What is missing that the bag does not hold. */
export function lacking(missing: Counts, bag: Counts): Counts {
  const out: Counts = {};
  for (const [n, k] of Object.entries(missing)) if (k > (bag[n] ?? 0)) out[n] = k - (bag[n] ?? 0);
  return out;
}
/** The names in the order the game's destination list shows them (measured: by letter, capitals alike). */
export const listOrder = (names: string[]): string[] => [...names].sort((a, b) => { const x = a.toLowerCase(), y = b.toLowerCase(); return x < y ? -1 : x > y ? 1 : 0; });

/** One line for a person: how far the rocket is, what is missing, what it carries. */
export function describe(s: SiloState): string {
  const rocket = s.ready ? 'the rocket is ready to launch' : RAISING.has(s.stage) ? 'the rocket is built and being raised (about 15 s)' : LEAVING.has(s.stage) ? 'a rocket is leaving'
    : `${s.parts} of ${s.parts_needed} rocket parts made`;
  const need = Object.keys(s.missing).length ? `; still to put in: ${words(s.missing)}` : '';
  const cargo = Object.keys(s.cargo).length ? `cargo: ${words(s.cargo)}` : 'no cargo';
  const modules = s.modules ? `; in the silo's own module slots, not cargo: ${words(s.modules)}` : '';
  return `${rocket}${need}; ${cargo}${modules}${s.status === 'no_power' || s.status === 'low_power' ? `; status ${s.status}` : ''}`;
}

const PACK_NEXT = `make one ${STARTER_PACK} (20 steel-plate, 20 processing-unit, 60 space-platform-foundation: craft does it by hand, 60 s) and carry it here`;

const OR_WAIT = ', or wait, the belt brings them, when inserters feed the silo';

/** What is asked of a platform by name and is not so: other cargo, too many, or fewer in the silo and bag than asked. */
export function cargoFault(s: SiloState, bag: Counts, cargo: { item: string; count?: number }): string | null {
  const { item, count = 0 } = cargo, inRocket = s.cargo[item] ?? 0, have = inRocket + (bag[item] ?? 0);
  const holds = Object.keys(s.cargo).length ? words(s.cargo) : 'no cargo';
  if (Object.keys(s.cargo).some((n) => n !== item) || (count && inRocket > count))
    return `the silo holds ${holds}, not what was asked (${count || 'any number of'} ${item}). Next: take that out with take_from, or call with empty cargo to send what is in it`;
  if (have < Math.max(count, 1)) return `the silo holds ${holds} and your bag ${bag[item] ?? 0} ${item}: missing ${Math.max(count, 1) - have} ${item}. Next: ${s.modules?.[item] ? `${s.modules[item]} are in the silo's own module slots, take_from gets them back` : 'get them'}, then call again`;
  return null;
}

/** Seconds until the silo wants something again: a refill from the bag, else the finished rocket. */
export function comeBack(s: SiloState, recipe: PartRecipe): number {
  if (RAISING.has(s.stage)) return RAISE_SECONDS;
  const refills = recipe.filter((i) => (s.missing[i.name] ?? 0) > 0).map((i) => (s.in_silo[i.name] ?? 0) / i.amount * PART_SECONDS);
  return Math.max(5, Math.ceil(refills.length ? Math.min(...refills) : (s.parts_needed - s.parts) * PART_SECONDS + RAISE_SECONDS));
}

/** What to do next, from what the silo, the bag and the list of platforms show. */
export function nextStep(s: SiloState, bag: Counts, target: string, here: Platform[]): string {
  if (s.status === 'no_power') return 'the silo has no power: call fix_power on it';
  const short = lacking(s.missing, bag), steps: string[] = [];
  if (Object.keys(short).length) steps.push(`bring ${words(short)}${OR_WAIT}`);
  if (target === NEW_PLATFORM) {
    if (!s.cargo[STARTER_PACK]) {
      if (Object.keys(s.cargo).length) steps.push(`take ${words(s.cargo)} out of the rocket (take_from): a starter pack fills it alone`);
      if (!bag[STARTER_PACK]) steps.push(PACK_NEXT);
    }
  } else if (!here.some((p) => p.name === target)) steps.push(here.length ? `name a platform in orbit here: ${here.map((p) => p.name).join(', ')}` : `no platform is in orbit here: target ${NEW_PLATFORM} makes the first`);
  return steps.length ? steps.join('; ') : 'call launch_rocket with dry_run false';
}

const bagOf = (inv: { name: string; count: number }[]): Counts => { const o: Counts = {}; for (const i of inv) o[i.name] = (o[i.name] ?? 0) + i.count; return o; };
const at = (p: Pos) => `${Math.round(p.x * 10) / 10}, ${Math.round(p.y * 10) / 10}`;

/** A refusal: it ends the run with what was done so far. */
class Refused extends Error {}

export async function launchRocket(h: LaunchHands, o: LaunchOptions): Promise<LaunchResult> {
  const res: LaunchResult = { ok: false, launched: false };
  const put: Counts = {};
  const refuse = (why: string): never => { throw new Refused(why); };
  const tree = (): Promise<Tree | null> => readTree(h.bridge, h.window.pxPerPt);
  const leave = async () => { await h.closeMap().catch(() => {}); await h.closeGui().catch(() => {}); };

  /** Set just before the click that launches: from then on the rocket may be on its way. */
  let clicked = false;
  let silo: Entity | undefined, recipe: PartRecipe | undefined;
  /** The silo's window as last looked at. */
  let shown: Opened | undefined;
  /** Opens the silo's window (or finds it open) and reads it. */
  const look = async (): Promise<SiloState> => {
    const r = await h.openEntity(silo!);
    if (!r.ok) return refuse(`the silo's window did not open: ${r.reason}. Next: close_gui, then call again`);
    if (!r.opened.rocket) return refuse('the silo window shows no rocket progress. Next: look_at the silo');
    recipe ??= await readPart(h, r.opened.recipe ?? 'rocket-part');
    shown = r.opened;
    const s = siloState(r.opened, recipe);
    res.silo = { ...s, x: silo!.position.x, y: silo!.position.y };
    res.line = describe(s);
    return s;
  };
  const insert = async (item: string, count?: number) => {
    const r = await h.insertInto(silo!, item, count);
    if (r.moved) put[item] = (put[item] ?? 0) + (r.moved as number);
    return r as { ok: boolean; reason?: string; moved?: number };
  };

  /**
   * For an item a quick transfer gives to the silo itself (a module, a rocket part's ingredient): up to n from the bag are
   * clicked into cargo slots. Returns why it stopped short, if it did.
   */
  const intoCargo = async (item: string, n: number, stack: number): Promise<string | undefined> => {
    let why: string | undefined;
    try {
      for (let i = 0; i < 20 && n > 0 && !why; i++) {
        const cargo = shown!.inventories.cargo;
        const slot = cargo?.items.find((x) => x.name === item && x.count < stack)?.slot
          ?? Array.from({ length: Math.max(cargo?.size ?? 0, 10) }, (_, k) => k + 1).find((k) => !cargo?.items.some((x) => x.slot === k));
        if (slot === undefined) return 'no cargo slot is free';
        const bag = (await h.self()).inventory.filter((x) => x.name === item).reduce((a, x) => a + x.count, 0);
        const k = Math.min(n, bag, stack - (cargo?.items.find((x) => x.slot === slot)?.count ?? 0));
        if (k <= 0) break;
        const r = await h.putInSlot(silo!, 'cargo', slot, { item, n: k, min: k });
        await h.clearCursor(); // what is left in the hand goes back to the bag
        if (r.ok) n -= r.count;
        else why = r.reason;
        await look();
      }
    } finally {
      await h.clearCursor().catch(() => {});
    }
    return why;
  };

  const run = async (): Promise<void> => {
    [silo] = await h.nearby(4, { center: o.at, names: [SILO], limit: 1, reach: true });
    if (!silo) refuse(`no rocket silo stands at ${at(o.at)}. Next: find it with look_around, or place one (9 x 9 tiles, needs electricity)`);
    if (!silo!.reachable) {
      const w = await h.walkTo(silo!.position, 8, 60_000);
      if (!w.ok) refuse(`could not walk to the silo: ${w.reason}. Next: walk_to a place beside it, then call again`);
    }
    // The list of surfaces beside the remote view names the platforms.
    const m = await h.openMap();
    if (!m.ok) refuse(`could not look at the list of platforms: ${m.reason}. Next: close_gui, then call again`);
    const seen = await readPlatforms(h);
    await h.closeMap();
    const here = seen.list.filter((p) => p.hub && p.location !== null && p.location === seen.here);
    res.platforms = seen.list.map(({ index: _, ...p }) => p);

    // A full hub takes no rocket: look into it in remote view, as platform_build does, before anything is loaded.
    if (o.target !== NEW_PLATFORM && here.filter((p) => p.name === o.target).length === 1) {
      const hub = await platformBuild(h, { platform: o.target, dryRun: true, fresh: true });
      // An alarm or a stop during the look ends this call too: nothing is loaded or clicked while the character is wanted.
      if (hub.interrupted) {
        const stop = new Cancelled(hub.interrupted);
        stop.message = [hub.reason ?? stop.message, hub.next].filter(Boolean).join('. ');
        throw stop;
      }
      // The look leaves the platform view; loading and clicking need the ground, so see that it did.
      const back = await h.closeMap();
      if (!back.ok) refuse(`the platform view is still open after the look into the hub (${back.reason}): nothing was loaded. Next: call close_map, then launch_rocket again`);
      if (hub.slots?.free === 0) refuse(hubFull(o.target, hub.slots, hub.stock!));
      if (!hub.slots) res.note = `the hub's free slots could not be read (${hub.reason ?? 'no count'})`;
    }

    let s = await look();
    let bag = bagOf((await h.self()).inventory);
    const named = o.cargo?.item ?? '';
    const fault = o.target !== NEW_PLATFORM && named && !LEAVING.has(s.stage) && here.filter((p) => p.name === o.target).length === 1
      ? cargoFault(s, bag, o.cargo!) : null;
    if (fault && o.dryRun) refuse(fault);
    if (o.dryRun) { res.next = nextStep(s, bag, o.target, here); res.ok = true; return; }

    const fresh = o.target === NEW_PLATFORM;
    const item = fresh ? STARTER_PACK : o.cargo?.item || '';
    if (fresh && o.cargo?.item && o.cargo.item !== STARTER_PACK) refuse(`a rocket for a new platform carries the ${STARTER_PACK} alone (it weighs the whole ton). Next: call again without cargo, then send ${o.cargo.item} with the next rocket to the platform by name`);
    if (!fresh) {
      const same = here.filter((p) => p.name === o.target).length;
      if (same !== 1) refuse(same ? `${same} platforms are called ${o.target}: the list does not tell them apart. Next: have a person rename one` : `no platform called ${o.target} is in orbit here. Next: ${nextStep({ ...s, missing: {}, status: '' }, bag, o.target, here)}`);
      if (!item && !Object.keys(s.cargo).length) refuse('the rocket is empty and no cargo was named. Next: call again with cargo');
    }
    if (LEAVING.has(s.stage)) {
      await h.closeGui();
      await h.until(async () => { s = await look(); return s; }, (x) => !LEAVING.has(x.stage), 45_000, 1000);
      if (LEAVING.has(s.stage)) refuse('the last rocket is still leaving. Next: call again in half a minute');
    }

    const wrong = !fresh && item ? cargoFault(s, bag, o.cargo!) : null;
    if (wrong) refuse(wrong);

    // The cargo goes in first: the silo takes it before the rocket is built.
    const problems: string[] = [];
    const inRocket = s.cargo[item] ?? 0;
    const others = Object.keys(s.cargo).filter((n) => n !== item);
    if (fresh && others.length) refuse(`the rocket holds ${words(s.cargo)}, and a ${STARTER_PACK} needs it empty. Next: take that out with take_from, or send it to a platform by name`);
    // All that fits of a part's ingredient leaves what this rocket still needs.
    const want = !item ? 0 : fresh ? 1 - inRocket : o.cargo?.count ? Math.max(0, o.cargo.count - inRocket) : Math.max(0, (bag[item] ?? 0) - (s.missing[item] ?? 0));
    if (want > 0 && !bag[item]) problems.push(fresh ? `no ${STARTER_PACK} in the rocket or your bag: ${PACK_NEXT}` : `no ${item} in your bag: get ${want}${s.modules?.[item] ? ` (${s.modules[item]} are in the silo's own module slots: take_from gets them back)` : ''}`);
    else if (want > 0) {
      let left = Math.min(want, bag[item]);
      const kind = await readItem(h, item);
      const own = kind.module || recipe!.some((i) => i.name === item);
      if (own) {
        const why = await intoCargo(item, left, kind.stack ?? 1);
        const gained = (shown!.inventories.cargo ? totals(shown!.inventories.cargo)[item] ?? 0 : 0) - inRocket;
        if (gained > 0) put[item] = gained;
        else if (!inRocket) refuse(`could not load ${item}: ${why ?? 'the cargo slots show none of it'}. Next: look at the rocket's cargo with dry_run; one rocket lifts one ton`);
        left = 0;
      }
      for (let i = 0; i < 20 && left > 0; i++) { // a stack or 50 pieces at a time; the rocket is full when nothing moves any more
        const r = await insert(item, left);
        if (!r.moved) { if (!inRocket && !put[item]) refuse(`could not load ${item}: ${r.reason}. Next: look at the rocket's cargo with dry_run; one rocket lifts one ton`); break; }
        left -= r.moved;
      }
      // A quick transfer may give an item to the silo itself: the window says so.
      if (!own) {
        const had = s;
        s = await look();
        const kept = [s.modules, s.in_silo].reduce((a, c, i) => a + Math.max(0, (c?.[item] ?? 0) - ([had.modules, had.in_silo][i]?.[item] ?? 0)), 0);
        if (kept) refuse(`${kept} ${item} went into the silo itself, not into the rocket. Next: take_from the silo, then tell a person`);
      }
      if (!fresh && (put[item] ?? 0) < want) res.note = `${res.note ? `${res.note}; ` : ''}only ${put[item] ?? 0} of ${want} ${item} went into the rocket (your bag held ${bag[item]}, one rocket lifts one ton)`;
    }

    // The parts: what the bag holds goes in, a stack of each. The call does not wait for the silo.
    s = await look();
    if (!s.ready) {
      if (!RAISING.has(s.stage)) {
        if (s.status === 'no_power') problems.push('the silo has no power: call fix_power on it');
        bag = bagOf((await h.self()).inventory);
        const short = lacking(s.missing, bag);
        let moved = false;
        for (const i of recipe!) {
          const holds = s.in_silo[i.name] ?? 0;
          const n = Math.min(s.missing[i.name] ?? 0, bag[i.name] ?? 0, i.stack - holds);
          if (n <= 0 || holds >= REFILL_PARTS * i.amount) continue;
          const r = await insert(i.name, n);
          if (r.moved) moved = true;
          else problems.push(`could not put ${i.name} into the silo: ${r.reason}`);
        }
        if (Object.keys(short).length) problems.push(`the rocket needs more than you carry: bring ${words(short)}${OR_WAIT}`);
        if (moved) s = await look(); // the result shows the silo as it was left
      }
      if (problems.length) refuse(`not launched, ${describe(s)}. Next: ${problems.join('; ')}; then call again`);
      if (!s.ready) {
        res.ok = true;
        res.line = `assembling, come back in about ${comeBack(s, recipe!)} s: ${describe(s)}`;
        res.next = 'do something else meanwhile, then call launch_rocket again with the same inputs: it goes on, and launches when the rocket is ready';
        return;
      }
    }
    if (problems.length) refuse(`the rocket is ready, not launched. Next: ${problems.join('; ')}; then call again`);
    if (!Object.keys(s.cargo).length) refuse('the rocket is ready but shows no cargo. Next: call with dry_run, then again with cargo');

    const b = await tree().then((t) => t && siloButtons(t));
    if (!b) refuse('the launch buttons were not found in the silo window: clicked nothing. Next: call again; when it stays so, tell a person');
    if (fresh) await launchNew(b!.build);
    else await deliver(b!.deliver, listOrder(here.map((p) => p.name)));
  };

  /** Build new space platform, Create, then the rocket flies by itself; the remote view the game opens lists the new platform. */
  const launchNew = async (button: Parameters<typeof centre>[0]): Promise<void> => {
    const before = new Set((await readPlatforms(h)).list.map((p) => p.index));
    await h.click(centre(button));
    const dialog = await h.until(async () => { const t = await tree(); return t && newPlatformButton(t); }, (x) => !!x, 3000, 100);
    if (!dialog.held) refuse('the game did not open the New space platform dialog: nothing launched. Next: call with dry_run and look at the rocket');
    clicked = true;
    await h.click(centre(dialog.value!));
    const mine = async () => (await readPlatforms(h)).list.find((p) => !before.has(p.index));
    const made = await h.until(mine, (p) => !!p, 5000, 200);
    if (!made.held) refuse('Create was clicked but no new platform shows in the list. Next: call with dry_run before you try again');
    res.launched = true;
    res.platform = made.value;
    const up = await h.until(mine, (p) => !!p?.hub, FLIGHT_MS, 500);
    res.platform = up.value ?? made.value;
    if (!up.held) refuse(`the rocket was launched but platform ${made.value!.name} has no hub yet (${res.platform!.state}). Next: call with dry_run in half a minute`);
    res.ok = true;
    res.line = `launched: platform ${res.platform!.name} is in orbit above ${res.platform!.location}`;
    delete res.silo; // read before the launch
    res.next = `platform ${res.platform!.name} is in orbit: send it what it needs with launch_rocket, target ${res.platform!.name}`;
  };

  /** Deliver cargo, the platform's row in the list, then the silo shows the rocket leaving. */
  const deliver = async (button: Parameters<typeof centre>[0], names: string[]): Promise<void> => {
    await h.click(centre(button));
    const list = await h.until(async () => { const t = await tree(); return t && destinationRows(t); }, (x) => !!x?.length, 3000, 100);
    const rows = list.value ?? [];
    if (rows.length !== names.length) refuse(`the list of destinations shows ${rows.length} rows, not the ${names.length} platforms in orbit here: clicked none. Next: call again; when it stays so, tell a person`);
    const row = rows[names.indexOf(o.target)];
    if (!row.shown) refuse(`${o.target} is below the visible part of the list of destinations: clicked nothing. Next: tell a person`);
    clicked = true;
    await h.click(centre(row.rect));
    let s: SiloState | undefined;
    const went = await h.until(async () => { s = await look(); return s; }, (x) => LEAVING.has(x.stage), 6000, 300);
    if (!went.held) refuse('the destination was clicked but the rocket does not leave. Next: call with dry_run and look at it');
    res.launched = true;
    const gone = await h.until(async () => { s = await look(); return s; }, (x) => !LEAVING.has(x.stage), 45_000, 500);
    if (!gone.held) refuse('the rocket was launched but the silo still shows it leaving. Next: call with dry_run in half a minute');
    res.platform = (await readPlatforms(h)).list.find((p) => p.name === o.target);
    res.ok = true;
    res.line = `launched: the rocket has left for ${o.target}`;
    res.next = `the cargo reaches ${o.target} within half a minute`;
  };

  let stopped = false;
  try {
    await run();
  } catch (e) {
    res.ok = false;
    res.reason = (e as Error).message;
    if (e instanceof Cancelled) { stopped = true; res.interrupted = e.why; }
    else if (!(e instanceof Refused)) res.reason = `broke off: ${res.reason}. Next: call with dry_run and look at the silo`;
    // Cut off after the launch click: whether the rocket left was not seen.
    if (clicked && !(e instanceof Refused)) res.reason = `launch clicked, then ${stopped ? 'stopped' : `broke off: ${(e as Error).message}`}. Next: look at the platforms (dry_run) before launching again`;
  }
  if (!stopped) await leave(); // a stopped call may send no input: its caller puts the view back
  if (Object.keys(put).length) res.put_in = put;
  return res;
}
