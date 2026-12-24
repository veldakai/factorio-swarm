// The standing combat role: the agent that holds it attacks the nests in and beside the pollution cloud by itself. Code ranks
// the targets, asks tank_nest (dry run) what is lacking, and starts the attack; the model only gets the kit together and does
// what code cannot. Pure logic: the board, the map, the tool and the chat are passed in.
import type { Pos } from '../../rig/src/senses.ts';
import { assess, type ThreatRead } from '../../rig/src/threats.ts';
import { linkedBase, type Nest } from '../../rig/src/routines/clear-nest.ts';
import { basesOf, refuses } from '../../rig/src/routines/tank-nest.ts';
import type { CombatRole } from './board.ts';

/** The list of targets is looked at again after this long, and after every attack. */
export const SCOUT_MS = 10 * 60_000;
/** What tank_nest says is lacking is asked again after this long while nothing else happens. */
export const CHECK_MS = 60_000;
export const DEATH_REST_MS = 20 * 60_000, FAIL_REST_MS = 60 * 60_000;
/** A target with no side for the tank, or gone. */
export const NO_WAY_REST_MS = 60 * 60_000;
/** A preparing turn that brought nothing is not repeated before this, doubled each time up to the longest. */
export const RETRY_MS = 10 * 60_000, MAX_RETRY_MS = 40 * 60_000;
/** After so many model calls of preparing without the gap getting smaller, none more until the hour is over. */
export const CALLS_AN_HOUR = 30;
/** While the kit is short the dry run (it opens the map, which viewers see) comes this often, or when the bag changed. */
export const SHORT_LOOK_MS = 4 * 60_000;
const HOUR = 60 * 60_000;
/** A rest covers the nests this near its place. */
const REST_NEAR = 40;

export type Target = {
  /** A spawner or worm that is there, the one nearest to our machines. */
  at: Pos;
  nests: Nest[];
  spawners: number;
  worms: number;
  pollution: 'on' | 'near';
  distance: number;
  /** Why tank_nest does not go at it; undefined: it does. */
  big?: string;
};
export type Scouted = ThreatRead & { from: Pos };

/** Nests the pollution is on first, by distance to our machines, then those next to the cloud. Others are left alone. */
export function rankTargets(read: Scouted): Target[] {
  const out: Target[] = [];
  for (const group of basesOf(read.nests)) {
    const b = assess({ ...read, nests: group }, read.from).bases[0];
    if (!b || b.pollution === 'no') continue;
    const at = group.find((n) => n.x === b.nearestNest.x && n.y === b.nearestNest.y)!;
    const nests = linkedBase(read.nests, at);
    const big = refuses(nests);
    out.push({ at: { x: at.x, y: at.y }, nests, spawners: nests.filter((n) => !n.worm).length, worms: nests.filter((n) => n.worm).length, pollution: b.pollution, distance: b.distance, ...(big ? { big } : {}) });
  }
  return out.sort((a, b) => (a.pollution === b.pollution ? a.distance - b.distance : a.pollution === 'on' ? -1 : 1));
}

const near = (a: Pos, b: Pos): boolean => Math.hypot(a.x - b.x, a.y - b.y) <= REST_NEAR;
export const resting = (t: Target, rests: CombatRole['rests'], now: number): boolean => rests.some((r) => r.until > now && near(r, t.at));

/** tank_nest's lacking lines as items and amounts, for the chests and to see whether the gap got smaller. */
export function lackingItems(lacking: string[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const line of lacking) {
    const more = /^(\d+) more ([a-z0-9-]+)/.exec(line);
    if (more) out[more[2]!] = Number(more[1]);
    else if (line.startsWith('fuel for the tank')) out['solid-fuel'] = Number(/or (\d+) solid-fuel/.exec(line)?.[1] ?? 20);
    else if (line.startsWith('heavy-armor')) out['heavy-armor'] = 1;
    else if (line.startsWith('a tank')) out.tank = 1;
  }
  return out;
}

const at = (p: Pos): string => `${Math.round(p.x)}, ${Math.round(p.y)}`;
const counted = (n: number, what: string): string => `${n} ${what}${n === 1 ? '' : 's'}`;

export type CombatDeps = {
  agent: string;
  /** The role as the board holds it. */
  role(): CombatRole | undefined;
  note(patch: { phase?: CombatRole['phase']; target?: Pos | null; left?: Pos | null; rest?: { x: number; y: number; ms: number; why: string } }): Promise<unknown>;
  /** No other agent is in the game: nobody else would do the duties. */
  alone(): Promise<boolean>;
  /** The map window over the base and the cloud; undefined: it could not be looked at. */
  look(): Promise<Scouted | undefined>;
  /** What the bag holds, as one comparable string. */
  bag?(): Promise<string>;
  /** tank_nest, through the normal tool path. */
  tank(input: { x: number; y: number; dry_run: boolean }, ordered?: Ordered): Promise<Record<string, unknown>>;
  /** Where the chests are that hold what is lacking; "" when none is known. */
  chests(lacking: Record<string, number>): Promise<string>;
  say(line: string): Promise<unknown>;
  event(kind: string, fields: Record<string, unknown>): Promise<unknown>;
  /** Milliseconds of the board's clock (rests are kept in it). */
  now(): number;
};

/** The order watch of one running tool call: the line that ends it, if any. */
export type Ordered = () => Promise<string | undefined>;

/** A turn for the model; done is told how many model calls it took. */
export type CombatJob = { text: string; done(steps: number): void };

export class CombatLoop {
  private readonly d: CombatDeps;
  private list: { targets: Target[]; at: number } | undefined;
  private notBefore = 0;
  private saidTooBig = false;
  /** A place tank_nest says has to go first. */
  private first: Pos | undefined;
  private readonly failures = new Map<string, number>();
  /** Tries at a place after which turrets of ours still stood there (this run only). */
  private readonly tries = new Map<string, number>();
  private gap: { key: string; best: number; idle: number; last: number } | undefined;
  private calls: { at: number; n: number }[] = [];
  private aloneSeen: { is: boolean; at: number } | undefined;
  /** The last dry run that found the kit short. */
  private short: { key: string; bag: string; at: number } | undefined;

  constructor(d: CombatDeps) { this.d = d; }

  held(): boolean { return this.d.role()?.by === this.d.agent; }

  /**
   * Once, when a run begins: a phase stored by a run that crashed or restarted is cleared, so that nothing takes it for an attack under way.
   * A target it was attacking is kept as left: turrets may stand there.
   */
  async start(): Promise<void> {
    const role = this.d.role();
    if (role?.by !== this.d.agent) return;
    await this.d.note({ phase: 'scout', target: null, ...(role.phase === 'attack' && role.target ? { left: role.target } : {}) });
  }

  /** Whether the duties of the base are left to the others. */
  async drops(): Promise<boolean> {
    if (!this.held()) return false;
    const now = this.d.now();
    if (!this.aloneSeen || now - this.aloneSeen.at >= CHECK_MS) this.aloneSeen = { is: await this.d.alone().catch(() => false), at: now };
    return !this.aloneSeen.is;
  }

  /** One step of the loop: idle (nothing to do now), acted (an attack was made), or a job for the model. */
  async step(forAttack?: () => Promise<Ordered | undefined>): Promise<'idle' | 'acted' | CombatJob> {
    const role = this.d.role();
    if (role?.by !== this.d.agent || this.d.now() < this.notBefore) return 'idle';
    this.notBefore = this.d.now() + CHECK_MS; // whatever fails below is not tried again at once
    // Turrets of an earlier attack still stand out there: that place comes next, unless it rests.
    const kept = role.left && !resting({ at: role.left } as Target, role.rests, this.d.now()) ? role.left : undefined;
    let target: Target | undefined, stocking = false;
    if (kept) target = { at: kept, nests: [], spawners: 0, worms: 0, pollution: 'on', distance: 0 };
    else {
      if (!this.list || this.d.now() - this.list.at >= SCOUT_MS) {
        await this.d.note({ phase: 'scout', target: null });
        const read = await this.d.look();
        if (!read) return 'idle';
        this.list = { targets: rankTargets(read), at: this.d.now() };
      }
      const open = this.list.targets.filter((t) => !resting(t, role.rests, this.d.now()));
      target = open.find((t) => !t.big);
      stocking = !target;
      if (!target) {
        target = [...open].sort((a, b) => b.nests.length - a.nests.length)[0];
        if (!target) return 'idle';
        if (!this.saidTooBig) {
          this.saidTooBig = true;
          await this.d.say('Every nest by our pollution is too big for my tank for now. I am getting the kit ready for the biggest one.');
        }
      }
    }
    const place = !kept && !stocking && this.first ? this.first : target.at;
    const bag = (await this.d.bag?.().catch(() => '')) ?? '', short = this.short;
    if (short && short.key === at(place) && short.bag === bag && this.d.now() - short.at < SHORT_LOOK_MS) return 'idle';
    const dry = await this.d.tank({ x: place.x, y: place.y, dry_run: true });
    if (dry.ok !== true) {
      if (/^no worm or spawner is known/.test(String(dry.reason))) { this.first = undefined; this.list = undefined; if (kept) await this.d.note({ left: null }); await this.rest(place, NO_WAY_REST_MS, 'gone'); }
      return 'idle';
    }
    const lacking = (dry.lacking as string[] | undefined) ?? [], advice = String(dry.advice ?? '');
    const stands = (dry.left_standing as Pos[] | undefined)?.length ?? 0;
    this.short = lacking.length ? { key: at(place), bag, at: this.d.now() } : undefined;
    if (!stands) {
      this.tries.delete(at(place));
      if (kept) await this.d.note({ left: null }); // none of them stands any more
    } else {
      if (!kept) await this.d.note({ left: place });
      if (await this.giveUp(place)) return 'idle';
      // A dead nest, or one too big by now: the call without dry_run only picks the turrets up, whatever the kit.
      if ((dry.spawners_left === 0 && dry.worms_left === 0) || advice.startsWith('do not')) return this.attack(target, place, await forAttack?.());
      // Advised against otherwise: tank_nest would refuse, so the model fetches them.
      if (lacking.length || (advice.startsWith('not now') && !/drive_to/.test(advice) && !dry.first)) return this.fetch(target, place, dry.left_standing as Pos[]);
    }
    if (lacking.length) return this.prepare(target, lacking);
    this.gap = undefined;
    if (stocking) return 'idle';
    if (advice.startsWith('go')) return this.attack(target, place, await forAttack?.());
    const first = dry.first as Pos | undefined;
    if (first && (!this.first || !near(first, this.first))) { this.first = first; this.notBefore = 0; return 'idle'; }
    this.first = undefined;
    if (/drive_to/.test(advice)) return this.job(target, `drive:${at(target.at)}`, 1, `tank_nest cannot start from where your tank is: ${advice}. Do that.`);
    await this.rest(target.at, NO_WAY_REST_MS, advice.slice(0, 200));
    return 'idle';
  }

  private async rest(p: Pos, ms: number, why: string): Promise<void> { await this.d.note({ rest: { x: p.x, y: p.y, ms, why } }); }

  private async prepare(target: Target, lacking: string[]): Promise<'idle' | CombatJob> {
    const items = lackingItems(lacking), size = Object.values(items).reduce((a, b) => a + b, 0) || lacking.length;
    const where = await this.d.chests(items).catch(() => '');
    return this.job(target, at(target.at), size,
      `Get exactly this, nothing more: ${lacking.join('; ')}.${where ? ` Chests that held some: ${where}.` : ''}\n` +
      'Order: take it from chests, then from machine outputs, then craft it. What you cannot have, ask the team for once with board_request, with the amounts (not again while your request is open).');
  }

  /** Turrets still stand there after two tries: the place rests as after a failure, so that it is not gone at every minute. */
  private async giveUp(place: Pos): Promise<boolean> {
    const key = at(place);
    if ((this.tries.get(key) ?? 0) < 2) return false;
    this.tries.delete(key);
    this.failures.delete(key);
    await this.rest(place, FAIL_REST_MS, 'turrets left standing');
    await this.d.say(`My turrets at ${key} still stand after two tries. I leave them for now.`);
    return true;
  }

  private async fetch(target: Target, place: Pos, turrets: Pos[]): Promise<'idle' | CombatJob> {
    const key = at(place), mean = (n: number[]) => n.reduce((s, v) => s + v, 0) / n.length;
    const middle = { x: mean(turrets.map((t) => t.x)), y: mean(turrets.map((t) => t.y)) }; // the block stands some 58 tiles from the nest
    const job = await this.job(target, `fetch:${key}`, 1, '',
      `Combat role, yours alone: ${counted(turrets.length, 'turret')} of your attack on the nest at ${key} still stand round ${at(middle)}, and tank_nest cannot attack from there now. Go to the turrets, not to the nest.\n` +
      'Fetch them with the tools you have: go there when nothing is near and pick each up (pick_up_entity). Then call finish_task with status done, or blocked and why.');
    if (job === 'idle') return job;
    return { text: job.text, done: (steps) => { this.tries.set(key, (this.tries.get(key) ?? 0) + 1); job.done(steps); } };
  }

  /** A model turn, unless one was made lately and the gap has not got smaller since. */
  private async job(target: Target, key: string, size: number, todo: string, whole?: string): Promise<'idle' | CombatJob> {
    const now = this.d.now();
    if (this.gap?.key !== key) this.gap = { key, best: Infinity, idle: this.gap?.idle ?? 0, last: this.gap?.last ?? -Infinity };
    const gap = this.gap, smaller = size < gap.best && gap.best !== Infinity;
    if (smaller) { gap.idle = 0; this.calls = []; }
    gap.best = Math.min(gap.best, size);
    const wait = gap.idle === 0 ? CHECK_MS : Math.min(MAX_RETRY_MS, RETRY_MS * 2 ** (gap.idle - 1));
    this.calls = this.calls.filter((c) => now - c.at < HOUR);
    if (now - gap.last < wait || this.calls.reduce((n, c) => n + c.n, 0) >= CALLS_AN_HOUR) return 'idle';
    await this.d.note({ phase: 'prepare', target: target.at });
    return {
      text: whole ?? `Combat role, yours alone: you attack the biter nests for the team (playbook combat). The next target is at ${at(target.at)} (${target.nests.length ? `${counted(target.spawners, 'spawner')}, ${counted(target.worms, 'worm')}` : 'your turrets still stand there'}).\n${todo}\n` +
        'The attack starts by itself when all is there. Then call finish_task with status done, or blocked and what is missing.',
      done: (steps) => { gap.last = this.d.now(); gap.idle++; this.calls.push({ at: this.d.now(), n: steps }); this.notBefore = this.d.now(); },
    };
  }

  private async attack(target: Target, place: Pos, ordered?: Ordered): Promise<'idle' | 'acted' | CombatJob> {
    await this.d.note({ phase: 'attack', target: place });
    let r: Record<string, unknown>;
    try { r = await this.d.tank({ x: place.x, y: place.y, dry_run: false }, ordered); }
    catch (e) { r = { ok: false, reason: e instanceof Error ? e.message : String(e), cleared: false }; }
    this.list = undefined; // looked at again after every attack
    this.first = undefined;
    this.notBefore = this.d.now() + CHECK_MS; // what waited for the attack (a chat line, an order) gets its turn first
    // Turrets still on the ground keep this place next; only a clearing without any takes the note away (a result of an early stop may name none).
    const stands = !!(r.left_standing as Pos[] | undefined)?.length, was = this.d.role()?.left;
    const left = stands ? { left: place } : r.cleared === true && was && near(was, place) ? { left: null } : {};
    await this.d.note({ phase: 'scout', target: null, ...left });
    const killed = typeof r.killed === 'string' ? r.killed : '', cleared = r.cleared === true, key = at(place);
    // A try that did not bring them back; a word that ended it, or one that destroyed some and goes on, is none.
    if (stands && !r.interrupted && !/somebody waits for you/.test(String(r.reason)) && (cleared || !killed)) this.tries.set(key, (this.tries.get(key) ?? 0) + 1);
    const used = [r.shells_used ? counted(Number(r.shells_used), 'shell') : '', r.turrets_lost ? `${counted(Number(r.turrets_lost), 'turret')} lost` : ''].filter(Boolean).join(', ');
    await this.d.event('assault', { x: place.x, y: place.y, cleared, killed, shells_used: r.shells_used ?? 0, turrets_lost: r.turrets_lost ?? 0, seconds: r.seconds ?? 0, reason: String(r.reason ?? '').slice(0, 200), interrupted: r.interrupted ?? '' });
    if (r.interrupted === 'died') {
      await this.rest(place, DEATH_REST_MS, 'died there');
      await this.d.say(`I died attacking the nest at ${key}. I leave it alone for a while.`);
      return 'acted';
    }
    if (cleared) {
      this.failures.delete(key);
      if (!killed && !stands && was && near(was, place)) await this.d.say(`I picked up my turrets at ${key}.`);
      else await this.d.say(`Cleared the nest at ${key}${killed ? `: ${killed} destroyed` : ''}${used ? `, ${used}` : ''}.`);
      await this.giveUp(place);
      return 'acted';
    }
    if (r.broke_off === true) { // given up for good: not the next call's to go on with
      this.failures.delete(key);
      await this.rest(place, FAIL_REST_MS, String(r.reason ?? 'broke off').slice(0, 200));
      await this.d.say(`I gave up the nest at ${key} and drove home${killed ? ` after destroying ${killed}` : ''}. My turrets stay out there.`);
      return 'acted';
    }
    if (killed) { this.failures.delete(key); await this.d.say(`At the nest at ${key}: ${killed} destroyed${used ? `, ${used}` : ''}. Not all of it yet.`); return 'acted'; }
    if (r.interrupted || /somebody waits for you/.test(String(r.reason))) return 'acted'; // an order or a word: not the nest's fault
    if (await this.giveUp(place)) return 'acted';
    const next = String(r.next ?? '');
    if (/drive_to/.test(next)) return this.job(target, `drive:${key}`, 1, `The attack stopped: ${String(r.reason)}. Do this first: ${next}.`);
    const n = (this.failures.get(key) ?? 0) + 1;
    this.failures.set(key, n);
    if (n >= 2) {
      this.failures.delete(key);
      await this.rest(place, FAIL_REST_MS, String(r.reason ?? 'failed').slice(0, 200));
      await this.d.say(`Two tries at the nest at ${key} destroyed nothing. I take another one.`);
    }
    return 'acted';
  }
}
