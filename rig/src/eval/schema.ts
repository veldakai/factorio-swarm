// Evaluation case files: the shapes, the tables of known fixtures, truth checks and primitive calls,
// and a validator that returns every problem it finds (pure: no game, no files except loadCases).
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from '../paths.ts';

export const LEVELS = ['action', 'behaviour', 'milestone', 'run'] as const;
export type Level = (typeof LEVELS)[number];
export const PREFIX: Record<Level, string> = { action: 'act-', behaviour: 'beh-', milestone: 'ms-', run: 'run-' };
/** Most a milestone case may raise its own wall cap to (MilestoneCase.wallSeconds). */
export const MAX_CASE_WALL = 7200;
/** The wall limit of a level in seconds; a case may set a lower one (a milestone case may raise it, see MilestoneCase.wallSeconds). */
export const WALL_LIMIT: Record<Level, number> = { action: 30, behaviour: 300, milestone: 1800, run: 10800 };

/** Argument kinds: pos is [dx, dy] from the anchor or "@handle"; handle is "@name". */
type Kind = 'string' | 'number' | 'int' | 'pos' | 'handle';
type Spec = { required: Record<string, Kind>; optional?: Record<string, Kind> };

export const FIXTURES: Record<string, Spec> = {
  arena: { required: {}, optional: { at: 'pos' } },
  place: { required: { entity: 'string', at: 'pos' }, optional: { as: 'string', direction: 'string' } },
  give: { required: { item: 'string', count: 'int' } },
  fill: { required: { entity: 'handle', role: 'string', item: 'string', count: 'int' } },
  find: { required: { entity: 'string', as: 'string' }, optional: { near: 'pos', radius: 'number' } },
  teleport: { required: { at: 'pos' } },
  game_speed: { required: { speed: 'number' } },
};

const AMOUNT = { atLeast: 'number', atMost: 'number', equals: 'number' } as const;
export const TRUTHS: Record<string, Spec> = {
  result_ok: { required: {} },
  result_failed: { required: {}, optional: { reason: 'string' } },
  player_items: { required: { item: 'string' }, optional: AMOUNT },
  entity_inventory: { required: { entity: 'handle', role: 'string', item: 'string' }, optional: AMOUNT },
  player_near: { required: { at: 'pos', radius: 'number' } },
  entity_near: { required: { entity: 'string', at: 'pos', radius: 'number' }, optional: AMOUNT },
  entity_near_inventory: { required: { entity: 'string', at: 'pos', radius: 'number', role: 'string', item: 'string' }, optional: AMOUNT },
  no_gui_open: { required: {} },
  no_input_held: { required: {} },
  not_walking: { required: {} },
};

/** Player methods a level-1 case may call, with the argument names in call order. */
export const CALLS: Record<string, Spec & { order: string[] }> = {
  insertInto: { order: ['entity', 'item', 'count'], required: { entity: 'handle', item: 'string' }, optional: { count: 'int' } },
  takeFrom: { order: ['entity', 'item'], required: { entity: 'handle' }, optional: { item: 'string' } },
  craft: { order: ['recipe', 'count'], required: { recipe: 'string' }, optional: { count: 'int' } },
  mine: { order: ['target', 'timeoutMs', 'want'], required: { target: 'handle' }, optional: { timeoutMs: 'int', want: 'int' } },
  walkTo: { order: ['to', 'tolerance', 'timeoutMs'], required: { to: 'pos' }, optional: { tolerance: 'number', timeoutMs: 'int' } },
  place: { order: ['item', 'at'], required: { item: 'string', at: 'pos' } },
};

export type Step = { fx: string; [k: string]: unknown };
export type Check = { truth: string; within?: number; [k: string]: unknown };
export type ActionCase = {
  id: string; level: 'action'; version: number; proves: string; tags: string[]; from?: string;
  world: { save: 'lab'; anchor: 'spawn' | { nearest: string }; map?: 'default' | 'peaceful'; mapReason?: string };
  setup: Step[]; act: { call: string; args: Record<string, unknown> }; expect: Check[];
  limits: { wallSeconds: number }; repeats: { change: number; nightly: number; gate: number };
};
export type ScriptStep = { say: string } | { calls: [string, Record<string, unknown>][] };
export type Brain = { kind: 'routine'; routine: string; args?: Record<string, unknown> } | { kind: 'scripted'; script: ScriptStep[] };
export type BehaviourCase = {
  id: string; level: 'behaviour'; version: number; proves: string; tags: string[]; from?: string;
  world: { save: string; seeds: 'dev' | number[]; anchor: 'spawn' | { nearest: string }; map?: 'default' | 'peaceful'; mapReason?: string };
  setup: Step[]; brain: Brain; expect: Check[]; limits: { wallSeconds: number; steps?: number; usd?: number }; repeats: { change: number; nightly: number; gate: number };
};
/** A milestone case: one agent runs a charter from a fresh map or a save, on each seed. expectUsd is what the cost guard
 *  counts before the run (default limits.usd); limits.usd is the hard cap handed to the agent. */
export type MilestoneCase = {
  id: string; level: 'milestone'; version: number; proves: string; tags: string[]; from?: string; charter: string; /** The wall cap of this case in seconds, over the level default (WALL_LIMIT.milestone); limits.wallSeconds may be up to it. At most MAX_CASE_WALL. */ wallSeconds?: number;
  world: { save: string; seeds: 'dev' | number[]; map?: 'default' | 'peaceful'; mapReason?: string };
  agents: { model: string; playbooks: string[]; capPerHour?: number; stepsPerTask: number }[];
  limits: { wallSeconds: number; usd: number; expectUsd?: number }; score?: Record<string, unknown>; repeats: { change: number; nightly: number; gate: number };
};
/** Level 4 is checked for the shared fields only until its runner exists. */
export type OtherCase = { id: string; level: 'run'; version: number; proves: string; tags: string[] };
export type Case = ActionCase | BehaviourCase | MilestoneCase | OtherCase;
export type Loaded = { case: Case; file: string; hash: string };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isPos = (v: unknown, handles: Set<string>): boolean =>
  (Array.isArray(v) && v.length === 2 && v.every((n) => typeof n === 'number' && Number.isFinite(n))) || (typeof v === 'string' && handles.has(v));

function checkArgs(where: string, spec: Spec, o: Record<string, unknown>, skip: string[], handles: Set<string>, errs: string[]): void {
  const kinds = { ...spec.required, ...spec.optional };
  for (const k of Object.keys(spec.required)) if (!(k in o)) errs.push(`${where}: missing "${k}"`);
  for (const [k, v] of Object.entries(o)) {
    if (skip.includes(k)) continue;
    const kind = kinds[k];
    if (!kind) { errs.push(`${where}: unknown field "${k}"`); continue; }
    if (kind === 'string' && !(typeof v === 'string' && v)) errs.push(`${where}: "${k}" must be a non-empty string`);
    else if (kind === 'number' && !(typeof v === 'number' && Number.isFinite(v))) errs.push(`${where}: "${k}" must be a number`);
    else if (kind === 'int' && !Number.isInteger(v)) errs.push(`${where}: "${k}" must be a whole number`);
    else if (kind === 'pos' && !isPos(v, handles)) errs.push(`${where}: "${k}" must be [dx, dy] or a defined "@handle"`);
    else if (kind === 'handle' && !(typeof v === 'string' && handles.has(v))) errs.push(`${where}: "${k}" must be a defined "@handle" (defined: ${[...handles].join(', ')})`);
  }
}

/** Every problem in one parsed case file; an empty list means valid. `fileId` is the file name without .json. */
/** world.map is "default" (also when absent) or "peaceful": hand levels only, and only with a reason. Levels 3 and 4 always use default. */
function validateMap(w: unknown, level: Level, errs: string[]): void {
  if (!isObj(w) || w.map === undefined) { if (isObj(w) && w.mapReason !== undefined) errs.push('world.mapReason only goes with world.map "peaceful"'); return; }
  if (w.map !== 'default' && w.map !== 'peaceful') { errs.push('world.map must be "default" or "peaceful"'); return; }
  if (w.map === 'default') { if (w.mapReason !== undefined) errs.push('world.mapReason only goes with world.map "peaceful"'); return; }
  if (level !== 'action' && level !== 'behaviour') errs.push(`world.map "peaceful" is not allowed at level ${level}: milestone and run cases use the default map`);
  if (typeof w.mapReason !== 'string' || w.mapReason.trim().length < 10) errs.push('world.map "peaceful" needs world.mapReason: why the fixture needs a character that cannot be attacked');
}

export function validateCase(raw: unknown, fileId: string, dirLevel?: string): string[] {
  const errs: string[] = [];
  if (!isObj(raw)) return ['not a JSON object'];
  const level = raw.level as Level;
  if (!LEVELS.includes(level)) return [`level must be one of ${LEVELS.join(', ')}`];
  if (dirLevel !== undefined && dirLevel !== level) errs.push(`file is in cases/${dirLevel}/ but level is ${level}`);
  if (typeof raw.id !== 'string' || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(raw.id)) errs.push('id must be lower case words with dashes');
  else {
    if (raw.id !== fileId) errs.push(`id ${raw.id} must equal the file name ${fileId}`);
    if (!raw.id.startsWith(PREFIX[level])) errs.push(`id must start with ${PREFIX[level]}`);
  }
  if (!Number.isInteger(raw.version) || (raw.version as number) < 1) errs.push('version must be a whole number, 1 or more');
  if (typeof raw.proves !== 'string' || !raw.proves) errs.push('proves must be one sentence');
  if (!Array.isArray(raw.tags) || !raw.tags.length || !raw.tags.every((t) => typeof t === 'string')) errs.push('tags must be a non-empty list of strings');
  validateMap(raw.world, level, errs);
  if (level === 'action') validateAction(raw, errs);
  else if (level === 'behaviour') validateBehaviour(raw, errs);
  else if (level === 'milestone') validateMilestone(raw, errs);
  return errs;
}

function validateWorldSetup(raw: Record<string, unknown>, errs: string[], level: Level): Set<string> {
  const w = raw.world;
  if (!isObj(w)) errs.push('world must be an object');
  else if (level === 'action' ? w.save !== 'lab' : !(w.save === 'fresh' || (typeof w.save === 'string' && /^[a-z0-9-]+$/.test(w.save)))) errs.push(level === 'action' ? 'world.save must be "lab" at level action' : 'world.save must be "fresh" or a milestone save name');
  else if (!(w.anchor === 'spawn' || (isObj(w.anchor) && typeof w.anchor.nearest === 'string'))) errs.push('world.anchor must be "spawn" or {"nearest": ENTITY}');
  if (level === 'behaviour' && isObj(w)) {
    const s = w.seeds;
    if (!(s === 'dev' || (Array.isArray(s) && s.length && s.every((n) => Number.isInteger(n))))) errs.push('world.seeds must be "dev" or a list of seed numbers ("heldout" is run only by a gate)');
  }
  const handles = new Set(['@anchor']);
  if (!Array.isArray(raw.setup)) errs.push('setup must be a list');
  else raw.setup.forEach((s, i) => {
    const where = `setup[${i}]`;
    if (!isObj(s) || typeof s.fx !== 'string' || !FIXTURES[s.fx]) { errs.push(`${where}: fx must be one of ${Object.keys(FIXTURES).join(', ')}`); return; }
    checkArgs(where + ' ' + s.fx, FIXTURES[s.fx], s, ['fx'], handles, errs);
    if (typeof s.as === 'string') {
      if (handles.has('@' + s.as)) errs.push(`${where}: handle "@${s.as}" is defined twice`);
      handles.add('@' + s.as);
    }
  });
  return handles;
}

function validateExpect(raw: Record<string, unknown>, handles: Set<string>, errs: string[]): void {
  if (!Array.isArray(raw.expect) || !raw.expect.length) { errs.push('expect must be a non-empty list'); return; }
  raw.expect.forEach((c, i) => {
    const where = `expect[${i}]`;
    if (!isObj(c) || typeof c.truth !== 'string' || !TRUTHS[c.truth]) { errs.push(`${where}: truth must be one of ${Object.keys(TRUTHS).join(', ')}`); return; }
    checkArgs(where + ' ' + c.truth, TRUTHS[c.truth], c, ['truth', 'within'], handles, errs);
    if (c.within !== undefined && !(Number.isInteger(c.within) && (c.within as number) > 0)) errs.push(`${where}: within must be a whole number of ticks`);
    const amounts = ['atLeast', 'atMost', 'equals'].filter((k) => k in c);
    if (TRUTHS[c.truth].optional && 'atLeast' in TRUTHS[c.truth].optional!) if (!amounts.length) errs.push(`${where}: give atLeast, atMost or equals`);
  });
}

function validateLimitsRepeats(raw: Record<string, unknown>, errs: string[], level: Level, allowed: string[]): void {
  const l = raw.limits;
  if (!isObj(l) || !Number.isFinite(l.wallSeconds) || (l.wallSeconds as number) <= 0) errs.push('limits.wallSeconds must be a positive number');
  else if ((l.wallSeconds as number) > WALL_LIMIT[level]) errs.push(`limits.wallSeconds is over the level limit ${WALL_LIMIT[level]}`);
  else for (const k of Object.keys(l)) if (!allowed.includes(k)) errs.push(`limits.${k} is not allowed at level ${level}`);
  if (isObj(l) && l.steps !== undefined && !(Number.isInteger(l.steps) && (l.steps as number) > 0)) errs.push('limits.steps must be a whole number, 1 or more');
  if (isObj(l) && l.usd !== undefined && l.usd !== 0) errs.push('limits.usd must be 0 for a free brain (the money runner is not built)');
  const r = raw.repeats;
  if (!isObj(r) || !['change', 'nightly', 'gate'].every((k) => Number.isInteger(r[k]) && (r[k] as number) >= 0)) errs.push('repeats needs whole numbers change, nightly, gate');
}

function validateAction(raw: Record<string, unknown>, errs: string[]): void {
  const handles = validateWorldSetup(raw, errs, 'action');
  const act = raw.act;
  if (!isObj(act) || typeof act.call !== 'string' || !CALLS[act.call]) errs.push(`act.call must be one of ${Object.keys(CALLS).join(', ')}`);
  else if (!isObj(act.args)) errs.push('act.args must be an object');
  else checkArgs('act ' + act.call, CALLS[act.call], act.args, [], handles, errs);
  validateExpect(raw, handles, errs);
  validateLimitsRepeats(raw, errs, 'action', ['wallSeconds']);
}

/** A script step is {calls: [[tool, input], ...]} or {say: text}. In an input, "x+3" and "y-2" are the anchor plus an offset, "@h.x", "@h.y", "@h.name" read a handle. */
function validateScript(steps: unknown, handles: Set<string>, errs: string[]): void {
  if (!Array.isArray(steps) || !steps.length) { errs.push('brain.script must be a non-empty list of steps'); return; }
  steps.forEach((s, i) => {
    const where = `brain.script[${i}]`;
    if (isObj(s) && typeof s.say === 'string') return;
    if (!isObj(s) || !Array.isArray(s.calls) || !s.calls.length) { errs.push(`${where}: needs "calls" or "say"`); return; }
    for (const c of s.calls) {
      if (!Array.isArray(c) || typeof c[0] !== 'string' || !isObj(c[1])) { errs.push(`${where}: a call is [tool, {input}]`); continue; }
      for (const v of Object.values(c[1])) {
        const h = typeof v === 'string' ? /^@(\w+)\.(x|y|name)([+-][\d.]+)?$/.exec(v) : null;
        if (h && !handles.has('@' + h[1])) errs.push(`${where}: handle "@${h[1]}" is not defined`);
      }
    }
  });
}

function validateMilestone(raw: Record<string, unknown>, errs: string[]): void {
  if (typeof raw.charter !== 'string' || !/^[a-z0-9][a-z0-9-]*$/.test(raw.charter)) errs.push('charter must be a charter name (charters/NAME.json)');
  else if (!fs.existsSync(path.join(ROOT, 'charters', raw.charter + '.json'))) errs.push(`charter ${raw.charter} has no file charters/${raw.charter}.json`);
  const w = raw.world;
  if (!isObj(w) || typeof w.save !== 'string' || !/^[a-z0-9-]+$/.test(w.save)) errs.push('world.save must be "fresh" or a milestone save name');
  else if (!(w.seeds === 'dev' || (Array.isArray(w.seeds) && w.seeds.length && w.seeds.every((n) => Number.isInteger(n))))) errs.push('world.seeds must be "dev" or a list of seed numbers ("heldout" is run only by a gate)');
  const a = raw.agents;
  if (!Array.isArray(a) || a.length !== 1) errs.push('agents must hold exactly one agent (team cases are not built)');
  else {
    const x = a[0];
    if (!isObj(x) || typeof x.model !== 'string' || !x.model) errs.push('agents[0].model must be a model id');
    else {
      if (!Array.isArray(x.playbooks) || !x.playbooks.every((p) => typeof p === 'string')) errs.push('agents[0].playbooks must be a list of playbook names');
      if (!(Number.isInteger(x.stepsPerTask) && (x.stepsPerTask as number) > 0)) errs.push('agents[0].stepsPerTask must be a whole number, 1 or more');
    }
  }
  if (raw.wallSeconds !== undefined && !(Number.isInteger(raw.wallSeconds) && (raw.wallSeconds as number) > WALL_LIMIT.milestone && (raw.wallSeconds as number) <= MAX_CASE_WALL)) errs.push(`wallSeconds must be a whole number of seconds above ${WALL_LIMIT.milestone} and at most ${MAX_CASE_WALL}, or left out (then ${WALL_LIMIT.milestone})`);
  const cap = Number.isInteger(raw.wallSeconds) && (raw.wallSeconds as number) > WALL_LIMIT.milestone && (raw.wallSeconds as number) <= MAX_CASE_WALL ? (raw.wallSeconds as number) : WALL_LIMIT.milestone;
  const l = raw.limits;
  if (!isObj(l) || !(Number.isFinite(l.wallSeconds) && (l.wallSeconds as number) > 0 && (l.wallSeconds as number) <= cap)) errs.push(`limits.wallSeconds must be 1 to ${cap}`);
  else if (!(Number.isFinite(l.usd) && (l.usd as number) > 0 && (l.usd as number) <= 0.6)) errs.push('limits.usd must be above 0 and at most 0.60 (the level limit; --allow-over is not built)');
  else if (l.expectUsd !== undefined && !(Number.isFinite(l.expectUsd) && (l.expectUsd as number) > 0 && (l.expectUsd as number) <= (l.usd as number))) errs.push('limits.expectUsd must be above 0 and at most limits.usd');
  const r = raw.repeats;
  if (!isObj(r) || !['change', 'nightly', 'gate'].every((k) => Number.isInteger(r[k]) && (r[k] as number) >= 0)) errs.push('repeats needs whole numbers change, nightly, gate');
}

function validateBehaviour(raw: Record<string, unknown>, errs: string[]): void {
  const handles = validateWorldSetup(raw, errs, 'behaviour');
  const b = raw.brain;
  if (!isObj(b) || (b.kind !== 'routine' && b.kind !== 'scripted')) errs.push('brain.kind must be "routine" or "scripted" (an operator brain needs the money runner, not built)');
  else if (b.kind === 'routine') {
    if (typeof b.routine !== 'string' || !/^[a-z]+$/.test(b.routine)) errs.push('brain.routine must be a routine name');
    if (b.args !== undefined && !isObj(b.args)) errs.push('brain.args must be an object');
  } else validateScript(b.script, handles, errs);
  validateExpect(raw, handles, errs);
  validateLimitsRepeats(raw, errs, 'behaviour', ['wallSeconds', 'steps', 'usd']);
}

/** Reads eval/cases/LEVEL/ID.json. Throws one error naming every invalid file. */
export function loadCases(dir = process.env.FSWARM_EVAL_CASES ?? path.join(ROOT, 'eval/cases')): Loaded[] {
  const out: Loaded[] = [];
  const bad: string[] = [];
  if (!fs.existsSync(dir)) return out;
  for (const lv of fs.readdirSync(dir).sort()) {
    const d = path.join(dir, lv);
    if (!fs.statSync(d).isDirectory()) continue;
    for (const f of fs.readdirSync(d).sort()) {
      if (!f.endsWith('.json')) continue;
      const file = path.join(d, f);
      const text = fs.readFileSync(file, 'utf8');
      let raw: unknown;
      try { raw = JSON.parse(text); } catch (e) { bad.push(`${lv}/${f}: not JSON (${(e as Error).message})`); continue; }
      const errs = validateCase(raw, f.slice(0, -5), lv);
      if (errs.length) bad.push(...errs.map((e) => `${lv}/${f}: ${e}`));
      else out.push({ case: raw as Case, file, hash: 'sha256:' + createHash('sha256').update(text).digest('hex').slice(0, 16) });
    }
  }
  if (bad.length) throw new Error('invalid case files:\n  ' + bad.join('\n  '));
  return out;
}
