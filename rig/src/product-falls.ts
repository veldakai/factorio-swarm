// A made product that falls in the production window while its machines wait for an input: which input is short, and up the recipes to the first step
// that is. The machines are looked at on the map, step by step; the last step is the field that feeds them (ore-falls.ts). Read only.
import { traceShort } from './calc.ts';
import { clusters, LINES } from './dry-drills.ts';
import type { Memory } from './memory.ts';
import { GOODS, LEADS, lookAtFields, NOW_MINUTES, STEADY_MINUTES, type Fall, type FieldHands, type FieldLook } from './ore-falls.ts';
import type { Player } from './player.ts';
import { sleep } from './proc.ts';
import { CHARTED, query, type Box, type Pos } from './senses.ts';
import { clipBox } from './shore.ts';

/** What the team makes and lives on; the science packs that the research needs come on top. */
export const PRODUCTS = ['advanced-circuit', 'processing-unit', 'low-density-structure', 'plastic-bar', 'rocket-fuel', 'steel-plate', 'sulfur'];
/** Under this share of the mean of the hour it is a fall: machines with modules and full chests make a product come and go more than an ore. */
export const PRODUCT_BELOW = 0.25;
/** Fewer a minute before the fall come in single pieces: a minute without one says nothing. */
export const PRODUCT_LEAST = 2;
/** At this many a minute two minutes with none are a fall already. */
const NONE_FROM = 5, NONE_MINUTES = 2;

const mean = (l: number[]) => (l.length ? l.reduce((n, v) => n + v, 0) / l.length : 0);

/** The fall of a product, by what was made of it in each minute of the last hour, the newest first. */
export function productFall(good: string, made: number[]): Fall | undefined {
  const line = mean(made) * PRODUCT_BELOW, low = made.findIndex((v) => v <= line);
  if (low < 0 || low >= NOW_MINUTES) return undefined;
  const up = made.slice(low).findIndex((v) => v > line), minutes = low + up, ran = made.slice(minutes).filter((v) => v > line), before = mean(ran), now = mean(made.slice(0, NOW_MINUTES));
  if (up < 0 || ran.length < STEADY_MINUTES || before < PRODUCT_LEAST) return undefined;
  if (now >= line && !(before >= NONE_FROM && made.slice(0, NONE_MINUTES).every((v) => v === 0))) return undefined;
  return { good, now: Math.round(now), before: Math.round(before), minutes, usedMinutes: 0 };
}

/** A machine that makes the good. feeds: one of its inserters puts onto a line of belt that leads to the machine asked about. status and lacks (what its window shows less of than one craft takes) only of those in the box asked for. */
export type Maker = { name: string; x: number; y: number; feeds?: true; status?: string; lacks?: string[] };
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
for _, e in ipairs(s.find_entities_filtered{type = {'assembling-machine', 'furnace'}, force = P.force, area = area}) do
  local p = e.position
  if P.force.is_chunk_visible(s, chunk(p.x, p.y)) then
    local r = e.get_recipe()
    if not r and e.type == 'furnace' then local prev = e.previous_recipe r = prev and prototypes.recipe[type(prev.name) == 'string' and prev.name or prev.name.name] end
    local makes = false
    for _, q in ipairs(r and r.products or {}) do if q.name == A.good then makes = true end end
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

/** The machines in sight that make the good; without a box only where they stand. user: a machine that needs it. */
export async function readMakers(p: Pick<Player, 'bridge' | 'name'>, good: string, box?: Box, user?: Pos): Promise<Maker[]> {
  const r = await query(p.bridge, MAKERS, { player: p.name, good, ...(box ? { box } : {}), ...(user ? { user } : {}) });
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
  const dark = by((m) => m.status === 'no_power'), cold = by((m) => m.status === 'no_fuel');
  const idle = dark.length + cold.length + waits.length, most = ([['input', waits], ['power', dark], ['fuel', cold]] as const).toSorted((a, b) => b[1].length - a[1].length)[0]!;
  const [state, group] = idle > full.length && idle >= last.length / 3 ? most : full.length ? ['full', full] as const : ['working', last] as const;
  const mid = { x: mean(group.map((m) => m.x)), y: mean(group.map((m) => m.y)) }, m = [...group].sort((a, b) => Math.hypot(a.x - mid.x, a.y - mid.y) - Math.hypot(b.x - mid.x, b.y - mid.y))[0]!;
  const counts = new Map<string, number>();
  if (state === 'input') for (const w of waits) for (const i of WAITS.has(w.status ?? '') ? w.lacks ?? [] : always(w)) counts.set(i, (counts.get(i) ?? 0) + 1);
  return { state, name: m.name, at: { x: m.x, y: m.y }, count: group.length, of: last.length, lacks: [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([i]) => i) };
}

/** One step: the machines of a product, the field of a raw good, or neither: nothing here makes or digs it as far as is seen. */
export type Step = { good: string; makers?: MakerLook; field?: FieldLook };
/** What was found on the way of one look at the window: products that hang on the same input are not looked at twice. */
export type Steps = Map<string, Step>;
/** chain: from the product to the last step that is short. at: where that input is missing, for a last step without machines or a field. */
export type Why = { chain: Step[]; missing?: string; /** The input is made or dug, here, and does not get to where it is missing. */ from?: Pos };

/** Machines of one step stand no farther apart than this; so many groups of them are looked at, and so many steps. */
const GROUP = 40, GROUPS = 3, STEPS = 8;
/** Half of what one look at the map shows, and the time between two readings. */
const HALF = 60, AGAIN_MS = 1500;

/** Of the machines that make it: all of them for the product itself (no user), else those whose belt leads to the user, else the nearest group that is short. */
async function lookAtMakers(h: FieldHands, good: string, user: Pos | undefined, wait: (ms: number) => Promise<void>): Promise<MakerLook | undefined> {
  const from = (l: Maker[]) => (user ? Math.min(...l.map((m) => Math.hypot(m.x - user.x, m.y - user.y))) : -l.length);
  const all = await readMakers(h, good, undefined, user), feed = all.filter((m) => m.feeds), whole = !user || feed.length > 0;
  const groups = clusters(feed.length ? feed : all, (a, b) => Math.hypot(a.x - b.x, a.y - b.y) <= GROUP).sort((a, b) => from(a) - from(b)).slice(0, GROUPS);
  const seen: Maker[][] = [[], [], []];
  for (const g of groups) {
    const xs = g.map((m) => m.x), ys = g.map((m) => m.y), x = (Math.min(...xs) + Math.max(...xs)) / 2, y = (Math.min(...ys) + Math.max(...ys)) / 2;
    const box = { left_top: { x: Math.max(Math.min(...xs) - 5, x - HALF), y: Math.max(Math.min(...ys) - 5, y - HALF) }, right_bottom: { x: Math.min(Math.max(...xs) + 5, x + HALF), y: Math.min(Math.max(...ys) + 5, y + HALF) } };
    const m = await h.looks.map(box, { refresh: true, keepOpen: true }), shown = m.ok ? clipBox(box, m.value.rect) : null;
    if (!shown) continue;
    const read = async () => (await readMakers(h, good, shown)).filter((m) => g.some((o) => o.x === m.x && o.y === m.y)), readings = [await read()];
    while (readings.length < seen.length && readings.at(-1)!.some((o) => o.status === 'working' && o.lacks?.length)) { await wait(AGAIN_MS); readings.push(await read()); }
    const look = judgeMakers(readings);
    if (!whole && look && !['full', 'working'].includes(look.state)) return look;
    seen.forEach((l, i) => l.push(...readings[Math.min(i, readings.length - 1)]!)); // what was read once stands so in all
  }
  return judgeMakers(seen);
}

const isRaw = (good: string) => GOODS.items.includes(good) || GOODS.fluids.includes(good);
const isShort = (s: Step | undefined): boolean | undefined => s && (s.makers ? !['full', 'working'].includes(s.makers.state) : !['full', 'working'].includes(s.field?.state ?? ''));

/** Why a product is no longer made, with the map open at each step; undefined: its machines do not wait. The map is closed again. */
export async function whyFell(h: FieldHands, good: string, steps: Steps, memory?: Pick<Memory, 'recall'>, wait: (ms: number) => Promise<void> = sleep): Promise<Why | undefined> {
  const lacks = (item: string) => steps.get(item)?.makers?.lacks ?? [], short = (item: string) => isShort(steps.get(item));
  const wants = (item: string) => [...steps.values()].find((s) => s.makers?.lacks.includes(item))?.makers;
  try {
    const top = steps.get(good) ?? { good, ...withLook('makers', await lookAtMakers(h, good, undefined, wait)) };
    steps.set(good, top);
    if (!top.makers || !short(good)) return undefined;
    for (let i = 0; i < STEPS; i++) {
      const next = traceShort([good], lacks, short).unmeasured[0];
      if (next === undefined) break;
      const user = wants(next), makers = await lookAtMakers(h, next, user?.at, wait);
      const field = makers || !isRaw(next) ? undefined : (await lookAtFields(h, next, memory, user ? { at: [user.at] } : {})).sort((a, b) => rank(a) - rank(b))[0];
      steps.set(next, { good: next, ...withLook('makers', makers), ...withLook('field', field) });
    }
  } finally {
    await h.closeMap();
  }
  const root = traceShort([good], lacks, short).roots[0] ?? good, chain = way(good, root, lacks, short).map((g) => steps.get(g)!), end = chain.at(-1)!;
  const missing = end.makers?.state === 'input' ? end.makers.lacks[0] : undefined, made = missing === undefined ? undefined : steps.get(missing);
  const from = made?.makers?.at ?? made?.field?.at;
  return { chain, ...(missing === undefined ? {} : { missing }), ...(from ? { from } : {}) };
}
const withLook = <K extends string, V>(key: K, look: V | undefined) => (look === undefined ? {} : { [key]: look }) as { [k in K]?: V };
/** Of several fields the one that says most: dry or without power, then unseen, then the rest. */
const rank = (l: FieldLook) => (l.guess ? 4 : 0) + (['dry', 'power'].includes(l.state) ? 0 : l.state === 'unseen' ? 1 : 2);

/** The goods from the product to the root, over short ones only. */
function way(from: string, to: string, lacks: (i: string) => string[], short: (i: string) => boolean | undefined, seen = new Set<string>()): string[] {
  if (from === to) return [to];
  seen.add(from);
  for (const i of lacks(from)) if (!seen.has(i) && short(i)) { const rest = way(i, to, lacks, short, seen); if (rest.at(-1) === to) return [from, ...rest]; }
  return [from];
}
