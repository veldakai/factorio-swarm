// A made product of which less and less is made in the production window while machines that use it stand for want of it: which input is short, up the
// recipes to the first step that is. The machines are looked at on the map, step by step; the last step is the field that feeds them (ore-falls.ts). Read only.
import { traceShort } from './calc.ts';
import { clusters, LINES } from './dry-drills.ts';
import { fuelWay } from './feed-chest.ts';
import type { Memory } from './memory.ts';
import { GOODS, LEADS, lookAtFields, openGate, type Fall, type FieldHands, type FieldLook, type Gate } from './ore-falls.ts';
import type { Player } from './player.ts';
import { sleep } from './proc.ts';
import { CHARTED, query, type Box, type Pos } from './senses.ts';
import { clipBox } from './shore.ts';

/** What the team makes and lives on; the science packs that the research needs come on top. */
export const PRODUCTS = ['advanced-circuit', 'processing-unit', 'low-density-structure', 'plastic-bar', 'rocket-fuel', 'steel-plate', 'sulfur'];
/** The mean of the last so many minutes is held against the best as many of the hour: a slow decline shows, and pieces that come now and then do not. */
export const SPAN = 10;
/** At this share of the best or less it is a fall, when somebody lacks it. */
export const PRODUCT_BELOW = 0.6;
/** Fewer a minute at best are single pieces. */
export const PRODUCT_LEAST = 2;

const mean = (l: number[]) => (l.length ? l.reduce((n, v) => n + v, 0) / l.length : 0);
const spanAt = (made: number[], i: number) => mean(made.slice(i, i + SPAN));
/** The mean of the last SPAN minutes. */
export const productNow = (made: number[]) => spanAt(made, 0);

/** The fall of a product, by what was made of it in each minute of the last hour, the newest first. minutes: since the best span ended. */
export function productFall(good: string, made: number[]): Fall | undefined {
  if (made.length < 2 * SPAN) return undefined;
  const spans = made.slice(0, made.length - SPAN + 1).map((_, i) => spanAt(made, i)), before = Math.max(...spans), now = spans[0]!;
  return before >= PRODUCT_LEAST && now <= before * PRODUCT_BELOW + 1e-9 ? { good, now: Math.round(now), before: Math.round(before), minutes: spans.indexOf(before), usedMinutes: 0 } : undefined;
}

/** A machine that makes the good, or that uses it (uses: then what it makes). feeds: one of its inserters puts onto a line of belt that leads to the machine asked about. status and lacks (what its window shows less of than one craft takes) only of those in the box asked for. */
export type Maker = { name: string; x: number; y: number; feeds?: true; uses?: string; status?: string; lacks?: string[] };
export const MAKERS = `local P = game.get_player(A.player)
${CHARTED}local s, out, status = P.surface, {}, {}
for k, v in pairs(defines.entity_status) do status[v] = k end
${LINES}${LEADS}local lead, hand = {}, {}
if A.user then lead, hand = leadsTo(A.user.x, A.user.y) end
local function feeds(e, chest) -- one of its inserters puts onto such a line, also by way of one chest
  if hand[e.unit_number] then return true end
  for _, i in ipairs(handsAt(e, 'pickup_target')) do
    local b = beltAt(math.floor(i.drop_position.x), math.floor(i.drop_position.y))
    if b and lead[lineOf[b.unit_number] or 0] or chest and isChest(i.drop_target) and feeds(i.drop_target, false) then return true end
  end
  return false
end
local area = A.box and {{A.box.left_top.x, A.box.left_top.y}, {A.box.right_bottom.x, A.box.right_bottom.y}} or nil
-- of a machine that needs the good, by its recipe, as a pack of the research or as fuel: what it makes, and whether it lacks the good now
local research = {}
if P.force.current_research then for _, i in ipairs(P.force.current_research.research_unit_ingredients) do research[i.name] = true end end
local function burns(e)
  local b = e.prototype.burner_prototype
  for _, c in pairs(b and prototypes.item[A.good] and prototypes.item[A.good].fuel_categories or {}) do if b.fuel_categories[c] then return true end end
  return false
end
local function need(e, r)
  if e.type == 'lab' then if research[A.good] then return 'research', e.get_inventory(defines.inventory.lab_input).get_item_count(A.good) == 0 end return nil end
  if e.status == defines.entity_status.no_fuel and burns(e) then return r and r.products[1] and r.products[1].name or e.name, true end
  for _, i in ipairs(r and r.ingredients or {}) do if i.name == A.good then
    local input = e.get_inventory(defines.inventory.crafter_input)
    return r.products[1] and r.products[1].name or e.name, (i.type == 'fluid' and e.get_fluid_count(i.name) or i.type == 'item' and input and input.get_item_count(i.name) or 0) < i.amount
  end end
end
for _, e in ipairs(s.find_entities_filtered{type = A.users and {'assembling-machine', 'furnace', 'rocket-silo', 'lab', 'boiler'} or {'assembling-machine', 'furnace'}, force = P.force, area = area}) do
  local p = e.position
  if P.force.is_chunk_visible(s, chunk(p.x, p.y)) then
    local r = (e.type == 'assembling-machine' or e.type == 'furnace' or e.type == 'rocket-silo') and e.get_recipe() or nil
    if not r and e.type == 'furnace' then local prev = e.previous_recipe r = prev and prototypes.recipe[type(prev.name) == 'string' and prev.name or prev.name.name] end
    if A.users then
      local uses, lacks = need(e, r)
      if uses then out[#out + 1] = {name = e.name, x = p.x, y = p.y, uses = uses, status = area and status[e.status] or nil, lacks = area and {lacks and A.good or nil} or nil} end
    end
    local makes = false
    for _, q in ipairs(not A.users and r and r.products or {}) do if q.name == A.good then makes = true end end
    if makes then
      local o = {name = e.name, x = p.x, y = p.y}
      if A.user and feeds(e, true) then o.feeds = true end
      if area then
        o.status, o.lacks = status[e.status], {}
        local input = e.get_inventory(defines.inventory.crafter_input)
        for _, i in ipairs(r.ingredients) do
          local has = i.type == 'fluid' and e.get_fluid_count(i.name) or i.type == 'item' and input and input.get_item_count(i.name) or 0
          if has < i.amount then o.lacks[#o.lacks + 1] = i.name end
        end
      end
      out[#out + 1] = o
    end
  end
end
return helpers.table_to_json{makers = out}`;

/** The machines in sight that make the good, or with 'users' that need it; without a box only where they stand. user: a machine that needs it. */
export async function readMakers(p: Pick<Player, 'bridge' | 'name'>, good: string, box?: Box, user?: Pos | 'users'): Promise<Maker[]> {
  const r = await query(p.bridge, MAKERS, { player: p.name, good, ...(box ? { box } : {}), ...(user === 'users' ? { users: true } : user ? { user } : {}) });
  return Array.isArray(r.makers) ? r.makers.map((m: Maker) => ({ ...m, ...(m.status ? { lacks: Array.isArray(m.lacks) ? m.lacks : [] } : {}) })) : [];
}

const WAITS = new Set(['item_ingredient_shortage', 'fluid_ingredient_shortage', 'no_ingredients']);
const FULL = new Set(['full_output', 'waiting_for_space_in_destination']);
/** How the machines of a good stand. input: they wait for lacks (what most of them lack first); power, fuel: they have none; full; working. */
export type MakerLook = { state: 'input' | 'power' | 'fuel' | 'full' | 'working'; name: string; at: Pos; count: number; of: number; lacks: string[] };

/** Several readings of the same machines, some moments apart. One that works but lacks the same input each time lives from hand to mouth: it waits too. */
export function judgeMakers(readings: Maker[][]): MakerLook | undefined {
  const last = readings.at(-1) ?? [];
  if (!last.length) return undefined;
  const always = (m: Maker) => (m.lacks ?? []).filter((i) => readings.every((r) => r.find((o) => o.x === m.x && o.y === m.y)?.lacks?.includes(i)));
  const by = (f: (m: Maker) => boolean) => last.filter(f);
  const waits = by((m) => WAITS.has(m.status ?? '') || (m.status === 'working' && readings.length > 1 && always(m).length > 0)), full = by((m) => FULL.has(m.status ?? ''));
  const dark = by((m) => m.status === 'no_power' || m.status === 'low_power'), cold = by((m) => m.status === 'no_fuel');
  const idle = dark.length + cold.length + waits.length, most = ([['input', waits], ['power', dark], ['fuel', cold]] as const).toSorted((a, b) => b[1].length - a[1].length)[0]!;
  const [state, group] = idle > full.length && idle >= last.length / 3 ? most : full.length ? ['full', full] as const : ['working', last] as const;
  const mid = { x: mean(group.map((m) => m.x)), y: mean(group.map((m) => m.y)) }, m = [...group].sort((a, b) => Math.hypot(a.x - mid.x, a.y - mid.y) - Math.hypot(b.x - mid.x, b.y - mid.y))[0]!;
  const counts = new Map<string, number>();
  if (state === 'input') for (const w of waits) for (const i of WAITS.has(w.status ?? '') ? w.lacks ?? [] : always(w)) counts.set(i, (counts.get(i) ?? 0) + 1);
  return { state, name: m.name, at: { x: m.x, y: m.y }, count: group.length, of: last.length, lacks: [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([i]) => i) };
}

/** One step: the machines of a product, the field of a raw good, or neither: nothing here makes or digs it as far as is seen. */
export type Step = { good: string; makers?: MakerLook; field?: FieldLook };
/** What was found up to now, by good; products that hang on the same input are not looked at twice, and a walk that was stopped goes on from here. */
export type Steps = Map<string, Step>;
/** chain: from a machine that lacks the product (good: what it makes) to the last step that is short. missing: what that one lacks, when it is made or
 *  dug here and does not get there; from: where, and whether there is enough of it. fuel: of machines that have none, what keeps it from them. */
export type Why = { chain: Step[]; missing?: string; from?: Pos & { full: boolean }; fuel?: string };

/** Machines of one step stand no farther apart than this; so many groups of them are looked at, and so many steps. */
const GROUP = 40, GROUPS = 3, STEPS = 8;
/** Half of what one look at the map shows, and the time between two readings. */
const HALF = 60, AGAIN_MS = 1500;

/** One look at the map at a group of machines, read again while again() says so, 3 times at most. */
async function readGroup(h: FieldHands, good: string, group: Maker[], users: boolean, again: (last: Maker[]) => boolean, wait: Wait, gate: Gate): Promise<Maker[][]> {
  const xs = group.map((m) => m.x), ys = group.map((m) => m.y), x = (Math.min(...xs) + Math.max(...xs)) / 2, y = (Math.min(...ys) + Math.max(...ys)) / 2;
  const box = { left_top: { x: Math.max(Math.min(...xs) - 5, x - HALF), y: Math.max(Math.min(...ys) - 5, y - HALF) }, right_bottom: { x: Math.min(Math.max(...xs) + 5, x + HALF), y: Math.min(Math.max(...ys) + 5, y + HALF) } };
  return gate(`${good}${users ? ' users' : ''} ${JSON.stringify(box)}`, async () => {
    const m = await h.looks.map(box, { refresh: true, keepOpen: true }), shown = m.ok ? clipBox(box, m.value.rect) : null, readings: Maker[][] = [];
    while (shown && readings.length < 3 && (!readings.length || again(readings.at(-1)!))) {
      if (readings.length) await wait(AGAIN_MS);
      readings.push((await readMakers(h, good, shown, users ? 'users' : undefined)).filter((o) => group.some((g) => g.x === o.x && g.y === o.y)));
    }
    return readings;
  });
}
type Wait = (ms: number) => Promise<void>;
const groupsOf = (all: Maker[]) => clusters(all, (a, b) => Math.hypot(a.x - b.x, a.y - b.y) <= GROUP);

const STANDS = new Set([...WAITS, 'no_fuel', 'missing_science_packs']);
/** Machines in sight that stand for want of the good, in every reading: a machine whose inserter is on its way lacks it for a moment. */
async function lookAtUsers(h: FieldHands, good: string, wait: Wait, gate: Gate): Promise<Step | undefined> {
  const lack = (l: Maker[]) => l.filter((m) => STANDS.has(m.status ?? '') && m.lacks?.includes(good));
  for (const g of groupsOf(await readMakers(h, good, undefined, 'users')).sort((a, b) => b.length - a.length).slice(0, GROUPS)) {
    const readings = (await readGroup(h, good, g, true, (l) => lack(l).length > 0, wait, gate)).map(lack);
    const stand = readings.length > 2 ? readings.at(-1)!.filter((m) => readings.every((r) => r.some((o) => o.x === m.x && o.y === m.y))) : [], m = stand[0];
    if (m) return { good: m.uses ?? m.name, makers: { state: 'input', name: m.name, at: { x: m.x, y: m.y }, count: stand.filter((o) => o.name === m.name).length, of: g.filter((o) => o.name === m.name).length, lacks: [good] } };
  }
  return undefined;
}
/** Whether a machine in sight stands for want of the good. */
export const isWanted = async (h: FieldHands, good: string, gate: Gate = openGate, wait: Wait = sleep): Promise<boolean> => {
  try { return (await lookAtUsers(h, good, wait, gate)) !== undefined; } finally { await h.closeMap(); }
};

/** Of the machines that make it those whose belt leads to the user, else the nearest group that is short. */
async function lookAtMakers(h: FieldHands, good: string, user: Pos, wait: Wait, gate: Gate): Promise<MakerLook | undefined> {
  const from = (l: Maker[]) => Math.min(...l.map((m) => Math.hypot(m.x - user.x, m.y - user.y)));
  const all = await readMakers(h, good, undefined, user), feed = all.filter((m) => m.feeds), seen: Maker[][] = [[], [], []];
  for (const g of groupsOf(feed.length ? feed : all).sort((a, b) => from(a) - from(b)).slice(0, GROUPS)) {
    const readings = await readGroup(h, good, g, false, (l) => l.some((o) => o.status === 'working' && o.lacks?.length), wait, gate), look = judgeMakers(readings);
    if (!look) continue;
    if (!feed.length && !['full', 'working'].includes(look.state)) return look;
    seen.forEach((l, i) => l.push(...readings[Math.min(i, readings.length - 1)]!)); // what was read once stands so in all
  }
  return judgeMakers(seen);
}

const isRaw = (good: string) => GOODS.items.includes(good) || GOODS.fluids.includes(good);
const isShort = (s: Step | undefined): boolean | undefined => s && (s.makers ? !['full', 'working'].includes(s.makers.state) : !['full', 'working'].includes(s.field?.state ?? ''));

/** What keeps the fuel from the machines of a step that have none, with the map on them. */
async function lookAtFuel(h: FieldHands, l: MakerLook, gate: Gate): Promise<string | undefined> {
  const box = { left_top: { x: l.at.x - HALF, y: l.at.y - HALF }, right_bottom: { x: l.at.x + HALF, y: l.at.y + HALF } };
  return gate(`fuel ${JSON.stringify(box)}`, async () => {
    const m = await h.looks.map(box, { refresh: true, keepOpen: true }), shown = m.ok ? clipBox(box, m.value.rect) : null;
    return shown ? fuelWay(h.bridge, h.name, l.name, l.at, shown) : undefined;
  });
}

/** Why a product is short, with the map open at each step; undefined: no machine in sight stands for want of it. The map is closed again. */
export async function whyFell(h: FieldHands, good: string, steps: Steps, memory?: Pick<Memory, 'recall'>, gate: Gate = openGate, wait: Wait = sleep): Promise<Why | undefined> {
  const user = `user of ${good}`; // its key: the machine that lacks the product may itself make one that is looked at
  const lacks = (item: string) => steps.get(item)?.makers?.lacks ?? [], short = (item: string) => isShort(steps.get(item));
  let chain: Step[], fuel: string | undefined;
  try {
    if (!steps.has(user)) steps.set(user, await lookAtUsers(h, good, wait, gate) ?? { good });
    if (!steps.get(user)!.makers) return undefined;
    for (let i = 0; i < STEPS; i++) {
      const next = traceShort([user], lacks, short).unmeasured[0];
      if (next === undefined) break;
      const at = [...steps.values()].find((s) => s.makers?.lacks.includes(next))!.makers!.at, makers = await lookAtMakers(h, next, at, wait, gate);
      const field = makers || !isRaw(next) ? undefined : (await lookAtFields(h, next, memory, { at: [at] }, gate)).sort((a, b) => rank(a) - rank(b))[0];
      steps.set(next, { good: next, ...(makers ? { makers } : {}), ...(field ? { field } : {}) });
    }
    chain = way(user, traceShort([user], lacks, short).roots[0] ?? user, lacks, short).map((g) => steps.get(g)!);
    const last = chain.at(-1)!.makers;
    if (last?.state === 'fuel') fuel = await lookAtFuel(h, last, gate);
  } finally {
    await h.closeMap();
  }
  const end = chain.at(-1)!.makers;
  const missing = end?.state === 'input' ? end.lacks[0] : undefined, made = missing === undefined ? undefined : steps.get(missing)?.makers ?? steps.get(missing)?.field;
  return { chain, ...(missing === undefined ? {} : { missing }), ...(made ? { from: { ...made.at, full: made.state === 'full' } } : {}), ...(fuel ? { fuel } : {}) };
}
/** Of several fields the one that says most: dry or without power, then unseen, then the rest. */
const rank = (l: FieldLook) => (l.guess ? 4 : 0) + (['dry', 'power'].includes(l.state) ? 0 : l.state === 'unseen' ? 1 : 2);

/** The goods from the product to the root, over short ones only. */
function way(from: string, to: string, lacks: (i: string) => string[], short: (i: string) => boolean | undefined, seen = new Set<string>()): string[] {
  if (from === to) return [to];
  seen.add(from);
  for (const i of lacks(from)) if (!seen.has(i) && short(i)) { const rest = way(i, to, lacks, short, seen); if (rest.at(-1) === to) return [from, ...rest]; }
  return [from];
}
