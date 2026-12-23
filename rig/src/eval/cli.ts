// swarm eval check | run | seeds | gate: validate the case files, run a level on a slot, screen and choose seeds, take a gate.
import fs from 'node:fs';
import { flag, parseArgs, type Args } from '../proc.ts';
import { loadCases } from './schema.ts';
import { runSuite, summary } from './run.ts';
import { SCREEN_FILE, SEEDS_FILE, TRAIT_TEXT, chooseSets, readSeedSets, requireNotHeldOut, screen, type ScreenRow } from './seeds.ts';
import { DEFAULT_SLOTS, expandSlots } from './slots.ts';
import { runGate } from './gate.ts';
import { cleanAtStart } from '../client.ts';
import { runAb } from './ab.ts';
import { requireBilling } from './milestone.ts';
import { BUILDERS, buildSave, gameVersion, readManifest, staleReason } from './saves.ts';

const USAGE = `usage: swarm eval check
       swarm eval run --level action|behaviour|milestone [--case ID] [--budget USD --billing subscription|api (both required at milestone)] [--seed N[,N]] [--slot ev1[,ev2] | --slots N (default 3)] [--keep]
       swarm eval ab --case ID --playbook NAME --budget USD --billing subscription|api [--seed N[,N]] [--slot ev1[,ev2]]
       swarm eval seeds screen --from N --count 60 [--step 104729] [--map default|peaceful] | choose [--force] | list
       swarm eval saves build NAME [--seeds N,N] | check
       swarm eval gate stage-1 [--slot ev1] [--seed N]`;

/** An unknown flag is an error: a misspelt or unsupported one must not be ignored while the run goes on without it. */
export function onlyFlags(a: Args, allowed: string[], what: string): void {
  const bad = Object.keys(a.flags).filter((k) => !allowed.includes(k));
  if (bad.length) throw new Error(`${what}: unknown flag ${bad.map((k) => '--' + k).join(', ')} (known: ${allowed.map((k) => '--' + k).join(' ')})`);
}

/** The slots of --slots N, --slot ev1[,ev3] or --slots ev1,ev2 (default DEFAULT_SLOTS, 3); both flags at once is an error. */
export function slotsOf(a: Args): string[] {
  const n = flag(a, 'slots'), l = flag(a, 'slot');
  if (n !== undefined && l !== undefined) throw new Error('give --slots or --slot, not both');
  return expandSlots(n ?? l ?? String(DEFAULT_SLOTS));
}

const int = (v: string | undefined, what: string): number | undefined => {
  if (v === undefined) return undefined;
  if (!Number.isInteger(Number(v))) throw new Error(`--${what} must be a whole number`);
  return Number(v);
};

async function seedsCommand(sub: string | undefined, rest: string[]): Promise<void> {
  const a = parseArgs(rest, ['force']);
  onlyFlags(a, sub === 'screen' ? ['from', 'count', 'step', 'map'] : sub === 'choose' ? ['force'] : [], `eval seeds ${sub}`);
  if (sub === 'screen') {
    const from = int(flag(a, 'from'), 'from'), count = int(flag(a, 'count'), 'count');
    if (from === undefined || count === undefined || count < 1) throw new Error(USAGE);
    const map = flag(a, 'map') ?? 'default';
    if (map !== 'default' && map !== 'peaceful') throw new Error('--map must be default or peaceful');
    const rows = await screen(from, count, console.log, int(flag(a, 'step'), 'step'), map);
    console.log(`${rows.filter((r) => r.valid).length} of ${rows.length} valid; written to ${SCREEN_FILE}. Next: swarm eval seeds choose`);
  } else if (sub === 'choose') {
    if (fs.existsSync(SEEDS_FILE) && a.flags.force !== true) throw new Error('eval/seeds.json exists: held-out numbers are written once (replace the set after three gates with --force, which raises the version)');
    const screened = JSON.parse(fs.readFileSync(SCREEN_FILE, 'utf8')) as { from: number; count: number; rows: ScreenRow[] };
    const old = readSeedSets();
    const sets = chooseSets(screened.rows, { dev: old?.dev.map((c) => c.seed) ?? [], heldout: old?.heldout.map((c) => c.seed) ?? [] });
    const out = { version: (old?.version ?? 0) + 1, screenedFrom: screened.from, screenedCount: screened.count, at: new Date().toISOString(), dev: sets.dev, heldout: sets.heldout, ...(sets.missing.length ? { missingTraits: sets.missing } : {}) };
    if (sets.missing.length) console.log(`no screened seed has: ${sets.missing.map((t) => TRAIT_TEXT[t]).join('; ')}`);
    fs.writeFileSync(SEEDS_FILE, JSON.stringify(out, null, 2) + '\n');
    console.log(`written ${SEEDS_FILE} (version ${out.version})`);
    await seedsCommand('list', []);
  } else if (sub === 'list') {
    const s = readSeedSets();
    if (!s) { console.log('no seeds chosen yet (swarm eval seeds screen, then choose)'); return; }
    for (const c of s.dev) console.log(`dev     ${c.seed} ${c.class} score ${c.score}: ${c.why ?? ''}`);
    console.log(`heldout: ${s.heldout.map((c) => c.class).join(', ')} (numbers are not printed here; they are in eval/seeds.json for the gate)`);
  } else throw new Error(USAGE);
}

async function savesCommand(sub: string | undefined, rest: string[]): Promise<void> {
  const a = parseArgs(rest);
  onlyFlags(a, sub === 'build' ? ['seeds'] : [], `eval saves ${sub}`);
  if (sub === 'build') {
    const name = a.pos[0];
    if (!name) throw new Error(USAGE);
    const seeds = flag(a, 'seeds')?.split(',').map(Number);
    if (seeds?.some((n) => !Number.isInteger(n))) throw new Error('--seeds must be whole numbers');
    const e = await buildSave(name, seeds, console.log);
    console.log(`${e.name} version ${e.version} (game ${e.game}, mods ${e.mods}) for seeds ${Object.keys(e.seeds).join(' ')}`);
  } else if (sub === 'check') {
    let bad = 0;
    for (const e of readManifest()) for (const seed of Object.keys(e.seeds)) {
      const why = staleReason(e.name, Number(seed));
      console.log(`${e.name} v${e.version} seed ${seed}: ${why ? 'STALE: ' + why : 'fresh'}`);
      if (why) bad++;
    }
    for (const name of Object.keys(BUILDERS)) if (!readManifest().some((m) => m.name === name)) { console.log(`${name}: never built (game ${gameVersion()})`); bad++; }
    if (bad) throw new Error(`${bad} stale or missing save(s): swarm eval saves build NAME`);
  } else throw new Error(USAGE);
}

export async function evalCommand(sub: string | undefined, rest: string[]): Promise<void> {
  if (sub === 'check') {
    onlyFlags(parseArgs(rest), [], 'eval check');
    const all = loadCases();
    const by = new Map<string, number>();
    for (const l of all) by.set(l.case.level, (by.get(l.case.level) ?? 0) + 1);
    console.log(`${all.length} case files valid (${[...by].map(([k, n]) => `${n} ${k}`).join(', ')})`);
    return;
  }
  if (sub === 'seeds') return seedsCommand(rest[0], rest.slice(1));
  if (sub === 'ab') {
    const a = parseArgs(rest);
    onlyFlags(a, ['case', 'playbook', 'budget', 'billing', 'seed', 'slot', 'slots'], 'eval ab');
    const caseId = flag(a, 'case'), playbook = flag(a, 'playbook'), b = flag(a, 'budget');
    if (!caseId || !playbook || b === undefined || !Number.isFinite(Number(b))) throw new Error(USAGE);
    const billing = requireBilling(flag(a, 'billing'));
    const seeds = flag(a, 'seed')?.split(',').map(Number);
    if (seeds?.some((n) => !Number.isInteger(n))) throw new Error('--seed must be whole numbers');
    for (const s of seeds ?? []) requireNotHeldOut(s, false);
    const r = await runAb({ caseId, playbook, slots: slotsOf(a), seeds, budget: Number(b), billing });
    console.log(r.lines.join('\n'));
    return;
  }
  if (sub === 'saves') return savesCommand(rest[0], rest.slice(1));
  if (sub === 'gate') {
    const a = parseArgs(rest.slice(1));
    onlyFlags(a, ['slot', 'slots', 'seed'], 'eval gate');
    const slots = slotsOf(a);
    const ok = await runGate(rest[0] ?? '', { slot: slots[0], slots, seed: int(flag(a, 'seed'), 'seed') });
    if (!ok) throw new Error('gate failed');
    return;
  }
  if (sub !== 'run') throw new Error(USAGE);
  const a = parseArgs(rest, ['keep']);
  onlyFlags(a, ['level', 'case', 'budget', 'billing', 'seed', 'slot', 'slots', 'keep'], 'eval run');
  const level = flag(a, 'level');
  if (level !== 'action' && level !== 'behaviour' && level !== 'milestone') throw new Error(level ? `level "${level}" has no runner yet (action, behaviour, milestone)` : USAGE);
  const budget = flag(a, 'budget') === undefined ? undefined : Number(flag(a, 'budget'));
  if (budget !== undefined && !Number.isFinite(budget)) throw new Error('--budget must be a number of USD');
  const billing = level === 'milestone' ? requireBilling(flag(a, 'billing')) : undefined;
  const seeds = flag(a, 'seed')?.split(',').map(Number);
  if (seeds?.some((n) => !Number.isInteger(n))) throw new Error('--seed must be whole numbers');
  for (const s of seeds ?? []) requireNotHeldOut(s, false);
  cleanAtStart(console.log);
  const { episodes, file } = await runSuite({ level, slots: slotsOf(a), seeds, caseId: flag(a, 'case'), budget, billing, keep: a.flags.keep === true });
  console.log(summary(episodes) + `\nresults: ${file}`);
  if (episodes.some((e) => !e.pass)) throw new Error('some cases did not pass');
}
