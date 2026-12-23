// The level 1 (action) runner: for each case, set up by fixtures over RCON, call one Player primitive, check
// ground truth over RCON, and write one result per case. No model, no money.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, RUNTIME } from '../paths.ts';
import { sleep, withTimeout } from '../proc.ts';
import { clientRunning, loadClient } from '../client.ts';
import { LOAD_FRACTION, NoRoomError, machine, openSlot, requireRoom, slotNames, watchLoad, type MapProfile, type Slot } from './slots.ts';
import { readSeedSets, requireNotHeldOut, seedSetOf } from './seeds.ts';
import { CALLS, loadCases, type ActionCase, type BehaviourCase, type Check, type Loaded, type MilestoneCase } from './schema.ts';
import { AGENT_ENV_BLOCKED, BudgetGuard, attemptMilestone, checkBudget, requireBilling, type GoalRow } from './milestone.ts';
import type { Threat } from './threat.ts';
import { runBrain } from './brains.ts';
import { resolveHandle, resolvePos, luaPos, type Ctx } from './ctx.ts';
import { fixtureImpls } from './fixtures.ts';
import { truthImpls } from './truth.ts';

export type CheckResult = { check: string; ok: boolean; actual: unknown; expected: string };
export type Attempt = { pass: boolean; infra: boolean; reason: string; ticks: number; wallMs: number; checks: CheckResult[] };
export type Verdict = 'pass' | 'fail' | 'flaky' | 'infra';
/** One line of runtime/eval/results/SUITE.jsonl with kind "episode": the result of one case. */
export type Episode = {
  kind: 'episode'; id: string; suite: string; level: 'action' | 'behaviour' | 'milestone'; case: string; version: number; hash: string; seed: number; slot: string;
  verdict: Verdict; pass: boolean; reason: string; ticks: number; wallMs: number; modelCalls: number; costUsd: number;
  attempts: number; passes: number; /** The machine around the episode: 1-minute load average and free memory (GB) at its start, the highest load during it, and the core count. An episode whose highest load was above the cores is overloaded: the game clients' timing was off, so it is kept out of pass rates and medians. */ loadStart: number; freeGbStart: number; loadMax: number; cores: number; overloaded: boolean; seedSet: string; /** version of eval/seeds.json the seed set came from (null: no seeds chosen) */ seedSetVersion: number | null; /** the map the server was made with: default (the game's settings) or peaceful */ mapProfile: MapProfile; viaGate: boolean;
  /** Level 3 only. */
  toolCalls?: number; toolFailures?: number; /** failures over calls, null with no calls */ toolFailureRate?: number | null; /** scored goals the agent's last evaluation left unknown (of finalTotal): tells "did not look again" from "believed wrong" */ finalUnknown?: number; finalTotal?: number; beliefAgreement?: number | null; /** (a) gated at 0.95 */ finalAgreement?: number | null; /** (a) at the final evaluation, gated at 0; a sustained goal counts when it held once in the run */ falseDone?: number | null; /** the same two by end-state truth (a sustained goal must hold at the end), kept for comparison with results before version 3 of ms-burner-city-2 */ finalAgreementEnd?: number | null; falseDoneEnd?: number | null; /** (b) declared done before truth first held, reported */ earlyDone?: number; earlyDoneLeadS?: number | null; /** (c) median ticks, reported */ timeToKnowTicks?: number | null; variant?: string; playbooks?: string[]; goals?: GoalRow[]; traceId?: string | null; outcome?: string; /** the default map's enemies, ground truth sampled by the runner: deaths, hurt at all, most enemy units within 50 tiles */ threat?: Threat; commit: string; dirty: boolean; startedAt: string; checks: CheckResult[];
};

export const resultsDir = (): string => process.env.FSWARM_EVAL_RESULTS ?? path.join(RUNTIME, 'eval/results');

/** The agent process gets no RCON settings: the runner holds RCON itself, from the server's own file. */
export function stripRconEnv(env: NodeJS.ProcessEnv = process.env): string[] {
  const gone = Object.keys(env).filter((k) => AGENT_ENV_BLOCKED.test(k));
  for (const k of gone) delete env[k];
  return gone;
}

/** Final verdict from the attempts: a first pass is a pass; after a first failure there are two reruns, and
 *  all failed is fail, any pass is flaky. Infra errors never count as a pass or a fail. */
export function verdictOf(attempts: Attempt[]): Verdict {
  const real = attempts.filter((a) => !a.infra);
  if (!real.length) return 'infra';
  if (real.length === attempts.length && attempts[0].pass) return 'pass';
  if (real.every((a) => !a.pass)) return attempts.some((a) => a.infra) ? 'infra' : 'fail';
  return real[0].pass && real.every((a) => a.pass) ? 'pass' : 'flaky';
}

const describe = (c: Check): string => {
  const { truth, within, ...rest } = c;
  void within;
  const amount = ['atLeast', 'atMost', 'equals'].filter((k) => k in rest).map((k) => `${k} ${rest[k]}`).join(', ');
  const what = Object.entries(rest).filter(([k]) => !['atLeast', 'atMost', 'equals'].includes(k)).map(([k, v]) => `${k}=${typeof v === 'string' ? v : JSON.stringify(v)}`).join(' ');
  return [what, amount].filter(Boolean).join(' ');
};

async function resolveAnchor(c: ActionCase | BehaviourCase, lua: Slot['lua']): Promise<{ x: number; y: number }> {
  const near = typeof c.world.anchor === 'object' ? c.world.anchor.nearest : null;
  const a = await lua(`
    local s = P.surface
    local sp = P.force.get_spawn_position(s)
    ${near ? `s.request_to_generate_chunks(sp, 6) s.force_generate_chunk_requests()
    local best, bd
    for _, e in ipairs(s.find_entities_filtered{position = sp, radius = 180, name = '${near}'}) do
      local d = (e.position.x - sp.x) ^ 2 + (e.position.y - sp.y) ^ 2
      if not bd or d < bd then best, bd = e, d end
    end
    if not best then return nil end
    return {x = math.floor(best.position.x), y = math.floor(best.position.y)}` : 'return {x = math.floor(sp.x), y = math.floor(sp.y)}'}`);
  if (!a) throw new Error(`anchor: no ${near} within 180 tiles of spawn`);
  return a;
}

/** Calls the primitive named by the case with its arguments resolved from the case's handles and anchor. */
async function callPrimitive(slot: Slot, ctx: Ctx, act: ActionCase['act']): Promise<any> {
  const spec = CALLS[act.call];
  const kinds = { ...spec.required, ...spec.optional };
  const args = spec.order.map((name) => {
    const v = act.args[name];
    if (v === undefined) return undefined;
    return kinds[name] === 'pos' ? resolvePos(v, ctx) : kinds[name] === 'handle' ? resolveHandle(v, ctx) : v;
  });
  while (args.length && args[args.length - 1] === undefined) args.pop();
  if (act.call === 'place') { const [item, at] = args as [string, { x: number; y: number }]; return slot.player.place(item, at); }
  return (slot.player as any)[act.call](...args);
}

/** One run of one case. Expected game failures are a fail with the failing check; anything thrown is an infra error. */
export async function attempt(slot: Slot, c: ActionCase | BehaviourCase): Promise<Attempt> {
  const t0 = Date.now();
  const logOffset = fs.existsSync(slot.serverLog) ? fs.statSync(slot.serverLog).size : 0;
  const ctx: Ctx = { player: slot.client, lua: slot.lua, anchor: { x: 0, y: 0 }, handles: new Map(), p: slot.player };
  const checks: CheckResult[] = [];
  let tick0 = 0, tick1 = 0;
  try {
    await slot.lua('game.speed = 1 return true');
    ctx.anchor = await resolveAnchor(c, slot.lua);
    for (const s of c.setup) await fixtureImpls[s.fx](ctx, s);
    await sleep(700); // fixtures reach the client a moment later
    tick0 = await slot.tick();
    const call = c.level === 'action' ? callPrimitive(slot, ctx, c.act) : runBrain(slot, ctx, c);
    const OVERRAN = Symbol('overran');
    let timer: ReturnType<typeof setTimeout> | undefined;
    const limit = new Promise<typeof OVERRAN>((r) => { timer = setTimeout(() => r(OVERRAN), c.limits.wallSeconds * 1000); });
    try {
      const r = await Promise.race([call, limit]);
      if (r === OVERRAN) {
        // The primitive keeps running in the background unless its connection is cut: isolate it, then release input.
        const iso = await slot.isolate(call);
        ctx.p = slot.player;
        ctx.result = { ok: false, reason: `wall limit ${c.limits.wallSeconds} s` };
        checks.push({ check: 'call_cut_off', ok: iso.cutOff, actual: { cutOff: iso.cutOff, callEnded: iso.stopped, released: iso.released }, expected: 'the overrunning call can send no more input, and what it held was released' });
      } else ctx.result = r;
    } catch (e) {
      ctx.result = { ok: false, reason: (e as Error).message };
    } finally {
      clearTimeout(timer);
    }
    await slot.player.releaseAll().catch(() => {});
    tick1 = await slot.tick();
    for (const e of c.expect) {
      const end = Date.now() + ((e.within ?? 0) * 1000) / 60;
      let v = await truthImpls[e.truth](ctx, e);
      while (!v.ok && Date.now() < end) { await sleep(250); v = await truthImpls[e.truth](ctx, e); }
      checks.push({ check: e.truth, ok: v.ok, actual: v.actual, expected: describe(e) });
    }
    // Standing checks of every level-1 case.
    const inGame = await withTimeout(slot.player.self(), 5000, 'client self').then(() => true, () => false);
    checks.push({ check: 'client_in_game', ok: inGame, actual: inGame, expected: 'true' });
    const fresh = fs.existsSync(slot.serverLog) ? fs.readFileSync(slot.serverLog, 'utf8').slice(logOffset) : '';
    const desync = fresh.split('\n').filter((l) => /desync/i.test(l));
    checks.push({ check: 'no_desync', ok: !desync.length, actual: desync.slice(0, 2), expected: 'no desync line in the server log' });
  } catch (e) {
    await slot.player.releaseAll().catch(() => {});
    await slot.lua('game.speed = 1 return true').catch(() => {});
    return { pass: false, infra: true, reason: 'infra: ' + (e as Error).message, ticks: 0, wallMs: Date.now() - t0, checks };
  }
  await slot.lua('game.speed = 1 return true').catch(() => {});
  const bad = checks.find((k) => !k.ok);
  return {
    pass: !bad, infra: false, ticks: tick1 - tick0, wallMs: Date.now() - t0, checks,
    reason: bad ? `${bad.check} ${bad.expected}: got ${JSON.stringify(bad.actual)}` : '',
  };
}

function git(args: string[]): string {
  return spawnSync('git', args, { cwd: ROOT, encoding: 'utf8', timeout: 10_000 }).stdout?.trim() ?? '';
}

export type SuiteOptions = { level: 'action' | 'behaviour' | 'milestone'; slots: string[]; seed?: number; seeds?: number[]; budget?: number; /** Who pays (level milestone; required there): subscription or api. */ billing?: string; /** Replaces the case's playbooks (an A/B variant, named by variant). */ playbooks?: string[]; variant?: string; caseId?: string; keep?: boolean; viaGate?: boolean; log?: (line: string) => void };

/** The seeds a case runs on: the --seed given, the chosen dev seeds, or its own list. Level 1 runs on the one seed of the slot. */
export function seedsFor(c: ActionCase | BehaviourCase | MilestoneCase, override: number[] | undefined): (number | undefined)[] {
  if (override !== undefined) return override;
  if (c.level === 'action') return [undefined];
  if (c.world.seeds === 'dev') {
    const dev = readSeedSets()?.dev.map((s) => s.seed);
    if (!dev?.length) throw new Error(`case ${c.id} runs on the dev seeds, but none are chosen (swarm eval seeds screen, then choose)`);
    return dev;
  }
  return c.world.seeds;
}

/** Runs the cases of one level. Each seed gets a slot server and client (the slots take seeds from a queue, in parallel);
 *  a case that fails is rerun twice. Returns the episodes and the results file. */
export async function runSuite(o: SuiteOptions): Promise<{ episodes: Episode[]; file: string; suite: string }> {
  const log = o.log ?? console.log;
  const billing = o.level === 'milestone' ? requireBilling(o.billing) : undefined;
  const removed = stripRconEnv();
  if (removed.length) log(`note: removed ${removed.join(', ')} from this process's environment`);
  const cases = loadCases().map((l) => l).filter((l): l is Loaded & { case: ActionCase | BehaviourCase | MilestoneCase } => l.case.level === o.level && (!o.caseId || l.case.id === o.caseId));
  if (!cases.length) throw new Error(o.caseId ? `no ${o.level} case ${o.caseId}` : `no ${o.level} cases`);
  // seed -> the cases that run on it (undefined: the slot's own seed)
  const bySeed = new Map<string, { seed: number | undefined; save: string; map: MapProfile; list: Loaded[] }>();
  for (const l of cases) for (const s of seedsFor(l.case as ActionCase | BehaviourCase | MilestoneCase, o.seeds ?? (o.seed !== undefined ? [o.seed] : undefined))) {
    const save = l.case.world.save, map: MapProfile = l.case.world.map ?? 'default', key = `${s}|${save}|${map}`;
    bySeed.set(key, { seed: s, save, map, list: [...(bySeed.get(key)?.list ?? []), l] });
  }
  for (const { seed: s } of bySeed.values()) if (s !== undefined) requireNotHeldOut(s, o.viaGate === true);
  const suite = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15) + `-${o.level}-${o.slots.join('+')}${o.variant ? '-' + o.variant : ''}`;
  const suiteCommit = git(['rev-parse', '--short', 'HEAD']);
  const suiteDirty = git(['status', '--porcelain']).length > 0;
  fs.mkdirSync(resultsDir(), { recursive: true });
  const file = path.join(resultsDir(), suite + '.jsonl');
  fs.writeFileSync(file, JSON.stringify({ kind: 'suite', id: suite, level: o.level, slots: o.slots, commit: suiteCommit, dirty: suiteDirty, startedAt: new Date().toISOString(), rconEnvRemoved: removed.length > 0, viaGate: o.viaGate === true }) + '\n');
  const episodes: Episode[] = [];
  const queue = [...bySeed.values()];
  const guard = o.level === 'milestone' ? new BudgetGuard(o.budget!) : undefined;
  if (o.level === 'milestone') { // money: refuse before anything starts
    const jobs = [...bySeed.values()].flatMap((j) => j.list.map((l) => { const c = l.case as MilestoneCase; return { expectUsd: c.limits.expectUsd ?? c.limits.usd }; }));
    const est = checkBudget(jobs, o.budget);
    log(`estimated cost ${est.toFixed(2)} USD for ${jobs.length} episode(s), budget ${o.budget} USD, billing ${billing}`);
  }
  // Pre-flight: refuse before anything starts when the machine cannot take the clients this run will add (one seed per slot at a time).
  const used = o.slots.slice(0, Math.max(1, queue.length));
  const fresh = used.filter((s) => { try { return !clientRunning(loadClient(slotNames(s).client)); } catch { return true; } }).length;
  if (fresh) requireRoom(fresh, LOAD_FRACTION);
  // A worker that finds no room on the machine (load or memory, after waiting) hands its seed back and stops, when another worker is
  // still going: the run then has as many slots at once as the machine allows. The last worker never stops, it fails the run.
  let alive = o.slots.length;
  const retires = (e: unknown, slotName: string, say: (s: string) => void): boolean => {
    if (!(e instanceof NoRoomError) || alive <= 1) return false;
    say(`  slot ${slotName} stops: ${e.message}; its seeds go to the other ${alive - 1} slot(s)`);
    return true;
  };
  const worker = async (slotName: string) => {
    for (let job = queue.shift(); job; job = queue.shift()) {
      const { seed, save, map, list } = job;
      if (o.level === 'milestone') {
        for (const [i, { case: mc, hash }] of (list as { case: MilestoneCase; hash: string }[]).entries()) {
          const expect = mc.limits.expectUsd ?? mc.limits.usd;
          const room = guard!.reserve(expect); // synchronous: no other worker runs between the check and the reservation
          if (!room.ok) { log(`SKIP  ${mc.id} seed ${seed}: ${room.why}`); continue; }
          let actual = 0;
          let slot: Slot;
          try { slot = await openSlot({ slot: slotName, seed, save, map, keep: o.keep, viaGate: o.viaGate, pristine: true }); } catch (e) {
            guard!.settle(expect, 0);
            if (retires(e, slotName, log)) { queue.unshift({ ...job, list: list.slice(i) }); return; } // the machine has no room for this worker: the others take its seeds
            throw e;
          }
          try {
            const startedAt = new Date().toISOString();
            const commit = git(['rev-parse', '--short', 'HEAD']), dirty = git(['status', '--porcelain']).length > 0; // the code this episode runs on
            const m0 = machine(), watch = watchLoad();
            const r = await attemptMilestone(slot, o.playbooks ? { ...mc, agents: [{ ...mc.agents[0], playbooks: o.playbooks }] } : mc, billing!, log);
            const load = loadFacts(m0, watch.stop());
            actual = r.costUsd;
            const verdict: Verdict = r.infra ? 'infra' : r.pass ? 'pass' : 'fail';
            const checks = r.checks;
            const ep: Episode = {
              kind: 'episode', id: `${suite}:${mc.id}:${slot.seed}`, suite, level: 'milestone', case: mc.id, version: mc.version, hash, seed: slot.seed, slot: slotName, verdict, pass: r.pass,
              reason: r.reason, ticks: r.ticks, wallMs: r.wallMs, modelCalls: r.modelCalls, costUsd: r.costUsd, attempts: 1, passes: r.pass ? 1 : 0, seedSet: seedSetOf(slot.seed), seedSetVersion: readSeedSets()?.version ?? null, mapProfile: map, viaGate: o.viaGate === true, ...load,
              commit, dirty, startedAt, checks, toolCalls: r.toolCalls, toolFailures: r.toolFailures, toolFailureRate: r.toolCalls ? r.toolFailures / r.toolCalls : null, finalUnknown: r.finalUnknown, finalTotal: r.finalTotal, beliefAgreement: r.beliefTotal ? r.beliefAgree / r.beliefTotal : null, finalAgreement: r.finalTotal ? r.finalAgree / r.finalTotal : null, falseDone: r.falseDone, finalAgreementEnd: r.finalTotal ? r.finalAgreeEnd / r.finalTotal : null, falseDoneEnd: r.falseDoneEnd, earlyDone: r.earlyDone, earlyDoneLeadS: r.earlyLeadS, timeToKnowTicks: r.timeToKnow, playbooks: o.playbooks ?? mc.agents[0].playbooks, ...(o.variant ? { variant: o.variant } : {}), goals: r.goals, traceId: r.traceId, outcome: r.outcome, threat: r.threat,
            };
            episodes.push(ep);
            fs.appendFileSync(file, JSON.stringify(ep) + '\n');
            log(`${verdict.toUpperCase().padEnd(5)} ${mc.id} v${mc.version} seed ${slot.seed}  ${r.ticks} ticks ${(r.wallMs / 1000).toFixed(0)} s  ${r.modelCalls} calls ${r.costUsd.toFixed(4)}  tool failures ${r.toolFailures}/${r.toolCalls}  final agreement ${ep.finalAgreement == null ? '-' : (ep.finalAgreement * 100).toFixed(0) + '%'} (${r.finalUnknown} of ${r.finalTotal} unknown)  load ${ep.loadStart} to max ${ep.loadMax} of ${ep.cores} cores${ep.overloaded ? ' OVERLOADED' : ''}  threat: died ${r.threat?.deaths ?? '-'} attacked ${r.threat?.attacked ?? '-'} units within 50 ${r.threat?.maxNear50 ?? '-'}  false done ${r.falseDone ?? 'null'}  early done ${r.earlyDone}  time to know ${r.timeToKnow ?? '-'} ticks${r.pass ? '' : '  ' + r.reason}`);
          } finally {
            guard!.settle(expect, actual);
            await slot.close();
          }
        }
        continue;
      }
      let slot: Slot;
      try { slot = await openSlot({ slot: slotName, seed, save, map, keep: o.keep, viaGate: o.viaGate }); } catch (e) {
        if (retires(e, slotName, log)) { queue.unshift(job); return; }
        throw e;
      }
      try {
        for (const { case: c, hash } of list as { case: ActionCase | BehaviourCase; hash: string }[]) {
          const startedAt = new Date().toISOString();
          const commit = git(['rev-parse', '--short', 'HEAD']), dirty = git(['status', '--porcelain']).length > 0;
          const m0 = machine(), watch = watchLoad();
          const attempts: Attempt[] = [];
          for (;;) { // infra errors retry once; a first failure gets two reruns (docs/evaluation.md, flakiness)
            let a = await attempt(slot, c);
            if (a.infra) a = await attempt(slot, c);
            attempts.push(a);
            const needMore = attempts.length === 1 ? !a.pass && !a.infra : attempts.length < 3 && !attempts[0].pass && !attempts[0].infra;
            if (!needMore) break;
          }
          const load = loadFacts(m0, watch.stop());
          const verdict = verdictOf(attempts);
          const last = attempts[attempts.length - 1];
          const shown = attempts.find((a) => !a.pass) ?? last;
          const ep: Episode = {
            kind: 'episode', id: `${suite}:${c.id}:${slot.seed}`, suite, level: c.level, case: c.id, version: c.version, hash, seed: slot.seed, slot: slotName,
            verdict, pass: verdict === 'pass', reason: verdict === 'pass' ? '' : shown.reason, ticks: last.ticks, wallMs: last.wallMs, modelCalls: 0, costUsd: 0,
            attempts: attempts.length, passes: attempts.filter((a) => a.pass).length, seedSet: seedSetOf(slot.seed), seedSetVersion: readSeedSets()?.version ?? null, mapProfile: map, viaGate: o.viaGate === true, ...load, commit, dirty, startedAt, checks: shown.checks,
          };
          episodes.push(ep);
          fs.appendFileSync(file, JSON.stringify(ep) + '\n');
          log(`${verdict.toUpperCase().padEnd(5)} ${c.id.padEnd(30)} v${c.version} seed ${slot.seed}  ${String(ep.ticks).padStart(4)} ticks ${(ep.wallMs / 1000).toFixed(1).padStart(5)} s${ep.pass ? '' : '  ' + ep.reason}${attempts.length > 1 ? `  (${ep.passes}/${attempts.length} attempts passed)` : ''}`);
        }
      } finally {
        await slot.close();
      }
    }
  };
  // A failed worker empties the queue; the others finish their job and close their slot before the error goes up.
  const done = await Promise.allSettled(o.slots.map((s) => worker(s).catch((e) => { queue.length = 0; throw e; }).finally(() => { alive--; })));
  const failed = done.find((d) => d.status === 'rejected');
  if (failed) throw (failed as PromiseRejectedResult).reason;
  return { episodes, file, suite };
}

export const runActionSuite = (o: Omit<SuiteOptions, 'level' | 'slots'> & { slot: string }) => runSuite({ ...o, level: 'action', slots: [o.slot] });

/** The load columns of an episode row from the machine at its start and the highest load seen during it. */
export function loadFacts(start: { availableGb: number; load: number; cores: number }, loadMax: number): Pick<Episode, 'loadStart' | 'freeGbStart' | 'loadMax' | 'cores' | 'overloaded'> {
  const r = (x: number) => Math.round(x * 100) / 100;
  return { loadStart: r(start.load), freeGbStart: r(start.availableGb), loadMax: r(Math.max(loadMax, start.load)), cores: start.cores, overloaded: loadMax > start.cores };
}

/** Pass rates count the clean episodes only; the overloaded ones (highest load above the cores) are shown on their own line. */
export function summary(episodes: Episode[]): string {
  const clean = episodes.filter((e) => !e.overloaded), over = episodes.filter((e) => e.overloaded);
  const n = (list: Episode[], v: Verdict) => list.filter((e) => e.verdict === v).length;
  const line = (list: Episode[]) => `${list.length} cases: ${n(list, 'pass')} pass, ${n(list, 'fail')} fail, ${n(list, 'flaky')} flaky, ${n(list, 'infra')} infra`;
  return line(clean) + (over.length ? `\noverloaded (highest load above ${over[0].cores} cores), not counted above: ${line(over)}` : '');
}

/** Median of a column over the clean episodes (overloaded ones are left out), null when none. */
export function cleanMedian(episodes: Episode[], f: (e: Episode) => number | null | undefined): number | null {
  const v = episodes.filter((e) => !e.overloaded).map(f).filter((x): x is number => typeof x === 'number').sort((a, b) => a - b);
  return v.length ? (v.length % 2 ? v[(v.length - 1) / 2] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2) : null;
}
