// The rebuild_losses tool: builds the destroyed things of one place back in one build_plan, as the team knew them (losses.ts,
// details.ts), with no list typed by the model. It crafts what the bag lacks, marks what stands as done and names what stays open.
import { buildPlan, planSeconds, MAX_ENTRIES } from '../../rig/src/routines/build-plan.ts';
import type { Board } from './board.ts';
import { planHands } from './hands-guard.ts';
import { isHeldBack, isListed, noteRefusals, planOf, revive, unknownLine, HOT_TILES, QUIET_MS, type Loss } from './losses.ts';
import type { Hands, Tool, ToolResult } from './tools.ts';

/** The longest the call waits for its own hand crafting. */
const CRAFT_WAIT_MS = 60_000;
/** Recipes that give two of the thing. */
const PAIRS = /^(transport-belt|underground-belt)$/;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const dist = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);

/** The drills of these entries with no character on their spot: only there does "no ore under it" speak of the ground. */
async function freeDrills(h: Hands, losses: Loss[]): Promise<Set<Loss>> {
  const free = new Set<Loss>();
  for (const l of losses) {
    if (l.kind !== 'mining-drill') continue;
    const radius = l.name === 'burner-mining-drill' ? 1 : l.name === 'big-mining-drill' ? 2.5 : 1.5;
    const there = await h.nearby(radius, { center: { x: l.x, y: l.y }, types: ['character'], resources: false, limit: 1 }).catch(() => undefined);
    if (there && !there.length) free.add(l);
  }
  return free;
}

/** build: build_plan; tests pass their own. */
export function rebuildTool(board: Board, agent: string, build: typeof buildPlan = buildPlan): Tool {
  return {
    name: 'rebuild_losses',
    description:
      'Build back, in one go, what biters destroyed within radius tiles of x, y, as it stood: direction, recipe, underground ends. You list nothing: the team remembers it. ' +
      'It crafts what your bag lacks, walks once, marks what stands as done, and names what is missing and what it cannot know. Refused while the place is still under attack.',
    input_schema: {
      type: 'object', additionalProperties: false, required: ['x', 'y', 'radius'],
      properties: {
        x: { type: 'number', description: 'World x of the middle of the place.' }, y: { type: 'number', description: 'World y of it.' },
        radius: { type: 'number', description: 'Tiles around it.' },
      },
    },
    effect: { cells: (i) => { const x = Number(i.x), y = Number(i.y), r = Math.min(Number(i.radius), 32); return [{ x1: x - r, y1: y - r, x2: x + r, y2: y + r }]; } },
    deadlineSeconds: () => planSeconds(Array.from({ length: MAX_ENTRIES }, () => ({}))) + CRAFT_WAIT_MS / 1000 + 30,
    async run(h, i, ctx): Promise<ToolResult> {
      const at = { x: Number(i.x), y: Number(i.y) }, radius = Number(i.radius);
      const picked = await board.losses(agent, (book): Loss[] | string => {
        // asked for here: what was given up counts again
        const here = book.list.filter((l) => isListed(l) && (l.left || !isHeldBack(l, book.now)) && dist(l, at) <= radius && (!l.by || l.by === agent || book.absent(l.by)));
        if (!here.length) return 'no open loss there that a teammate is not rebuilding';
        if (here.some((l) => book.now - l.at < QUIET_MS || book.hot.some((p) => book.now - p.at < QUIET_MS && dist(p, l) <= HOT_TILES))) return 'the place is still under attack: wait until it is quiet';
        for (const l of here) { revive(l); l.by = agent; }
        return here;
      });
      if (typeof picked === 'string') return { ok: false, reason: picked };
      const plan = planOf(picked), entries = plan.entries.slice(0, MAX_ENTRIES);
      const unknown = plan.unknown.map(unknownLine);
      if (!entries.length) return { ok: false, reason: 'which way these faced is not known', unknown };

      // the usual way to get parts: craft what the bag lacks, then wait for it
      const need = new Map<string, number>();
      for (const e of entries) need.set(e.name, (need.get(e.name) ?? 0) + 1);
      const bag = await h.looks.inventory({ refresh: true });
      const not_crafted: string[] = [];
      let crafting = false;
      for (const [name, n] of need) {
        const short = n - (bag.ok ? bag.value.filter((x) => x.name === name).reduce((s, x) => s + x.count, 0) : 0);
        if (short <= 0) continue;
        const c = await h.craft(name, PAIRS.test(name) ? Math.ceil(short / 2) : short);
        if (c.ok) crafting = true; else not_crafted.push(`${short} ${name}: ${(c as { why?: string }).why ?? c.reason}`);
      }
      for (const end = Date.now() + CRAFT_WAIT_MS; crafting && Date.now() < end && !ctx?.signal.aborted && (await h.self()).crafting.length;) await sleep(1000);

      // somebody may step off the spot while the others are built: looked at before and after
      const before = await freeDrills(h, plan.of);
      const r = await build(planHands(h), { entities: entries, partial: true, noTurn: true, ...(ctx ? { signal: ctx.signal } : {}) });
      const stands = new Set([...r.placed, ...r.already, ...r.rotated].map((s) => s.index));
      const done = plan.of.filter((_, k) => stands.has(k));
      const refused = r.failed.flatMap((f) => (plan.of[f.index] ? [{ loss: plan.of[f.index]!, reason: f.reason }] : []));
      const after = await freeDrills(h, refused.filter((f) => f.reason.startsWith('no ore under it')).map((f) => f.loss));
      const closed = await board.losses(agent, (book) => {
        for (const l of book.list) if (done.some((d) => d.name === l.name && dist(d, l) < 0.5)) { l.done = true; delete l.by; }
        return noteRefusals(book, agent, refused.map((f) => ({ ...f, free: before.has(f.loss) && after.has(f.loss) })));
      });
      h.looks.changed('inventory'); h.looks.changed('around'); h.looks.changed('at');
      const no_recipe = done.filter((l) => l.kind === 'assembling-machine' && !l.recipe).map((l) => `${l.name} at ${l.x}, ${l.y}`);
      const failed = r.failed.slice(0, 8).map((f) => `${f.name} at ${f.position.x}, ${f.position.y}: ${f.reason}`);
      const left = picked.length - done.length - closed.length;
      const out = {
        rebuilt: done.length, still_open: left, ...(closed.length ? { closed: closed.slice(0, 8) } : {}), ...(Object.keys(r.missing).length ? { missing: r.missing } : {}), ...(not_crafted.length ? { not_crafted } : {}),
        ...(unknown.length ? { unknown: unknown.slice(0, 8) } : {}), ...(no_recipe.length ? { recipe_not_known: no_recipe } : {}), ...(failed.length ? { failed } : {}),
      };
      return done.length || (closed.length && !left) ? { ok: true, ...out } : { ok: false, reason: r.ok ? 'nothing was built' : r.reason, ...out };
    },
  };
}
