// The standing combat role: the agent that holds it attacks the nests in and beside the pollution cloud by itself. Code ranks
// the targets, asks tank_nest (dry run) what is lacking, and starts the attack; the model only gets the kit together and does
// what code cannot. With lasers, robots and artillery researched its standing duty is the border instead (border.ts): code watches the map, the
// model builds the guns. Pure logic: the board, the map, the tool and the chat are passed in.
import type { Pos } from '../../rig/src/senses.ts';
import { assess, type ThreatRead } from '../../rig/src/threats.ts';
import { linkedBase, type Nest } from '../../rig/src/routines/clear-nest.ts';
import { asCoal, basesOf, FUEL_COAL, refuses } from '../../rig/src/routines/tank-nest.ts';
import { TURRET } from '../../rig/src/routines/clear-nest.ts';
import { FUELS } from '../../rig/src/routines/drive-to.ts';
import { PACK } from '../../rig/src/routines/repair-area.ts';
import { MAGAZINE, SHELL } from '../../rig/src/tank.ts';
import type { CombatRole } from './board.ts';
import { BORDER_GOAL, borderCount, borderOf, borderText, nextSpot, spotKey, Survey, type Border, type BorderRead } from './border.ts';

/** The list of targets is looked at again after this long, and after every attack. */
export const SCOUT_MS = 10 * 60_000;
/** The border: the next window comes after this long while a side of the base was not looked at yet. */
export const UNSEEN_MS = 2 * 60_000;
/** What tank_nest says is lacking is asked again after this long while nothing else happens. */
export const CHECK_MS = 60_000;
/** The kit came no nearer for this long: until it is whole the holder does the team's work beside its own. */
export const STALL_MS = 3 * 60_000;
/** A wait of the holder while it gets the kit together lasts at most this long. */
export const LONGEST_WAIT_S = 60;
/** Tries to walk to the own tank before the model has to find the way. */
const WALKS = 3;
/** The team's work it takes meanwhile is to lie this near to its tank. */
const CLOSE_BY = 200;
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
/** What a kit is made of: a change of these in the bag or the tank is worth a new dry run. */
const KIT = [SHELL, MAGAZINE, TURRET, PACK, ...FUELS.map(([f]) => f)];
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

type Items = { name: string; count: number }[];
const isFuel = (name: string): boolean => FUELS.some(([f]) => f === name);
/** The kit in the bag and in the own tank as one comparable string: other goods come and go with other work. Fuel is burnt and picked up all the time:
 *  only whether it is enough counts, with what the tank holds (inTank). */
export const kitBag = (bag: Items, tank?: unknown, inTank: Items = []): string => JSON.stringify([bag.filter((i) => (KIT.includes(i.name) && !isFuel(i.name)) || i.name === 'tank' || /armor/.test(i.name)).map((i) => `${i.name} ${i.count}`).sort(),
  asCoal([...bag, ...inTank]) >= FUEL_COAL ? 'fuel' : 'no fuel', tank ?? null]);

/** The own tank as the dry run tells of it. */
export type Stands = { where: 'parked' | 'away'; x: number; y: number; tiles: number; holds?: Record<string, number>; seen?: string; health?: number; max_health?: number };
export function tankLine(t: Stands): string {
  const has = KIT.filter((i) => t.holds?.[i]).map((i) => `${t.holds![i]} ${i}`).join(', ');
  const health = t.max_health ? `; its health ${t.where === 'away' ? 'was' : 'is'} ${Math.floor((100 * (t.health ?? 0)) / t.max_health)} %` : '';
  return `Your tank stands at ${at(t)}, ${t.tiles} tiles from you, ${!t.holds ? 'what it holds is not known' : `and ${t.where === 'away' ? 'held' : 'holds'} ${has || 'nothing of the kit'}${t.seen ? ` (seen ${t.seen})` : ''}`}${health}. That is counted already: do not ask for a tank or for what lies in it.`;
}

/** How much is lacking, in pieces. */
const gapSize = (lacking: string[]): number => Object.values(lackingItems(lacking)).reduce((a, b) => a + b, 0) || lacking.length;
const at = (p: Pos): string => `${Math.round(p.x)}, ${Math.round(p.y)}`;
const counted = (n: number, what: string): string => `${n} ${what}${n === 1 ? '' : 's'}`;

/** What ends a tank_nest that runs: an owner's stop of all work, for the holder of the role else only a line that names it, for others any chat line. The routine drives back between its turrets first. */
export const endsAssault = (ears: { halted(): Promise<boolean>; named(): Promise<boolean>; waiting(): Promise<boolean> }, held: () => boolean) => async (): Promise<boolean> => await ears.halted() || (held() ? ears.named() : ears.waiting());

export type CombatDeps = {
  agent: string;
  /** The role as the board holds it. */
  role(): CombatRole | undefined;
  note(patch: { phase?: CombatRole['phase']; target?: Pos | null; left?: Pos | null; free?: boolean; rest?: { x: number; y: number; ms: number; why: string } }): Promise<unknown>;
  /** No other agent is in the game: nobody else would do the duties. */
  alone(): Promise<boolean>;
  /** The map window over the base and the cloud; undefined: it could not be looked at. border: roboports and guns too, the window round at, or round the middle of the base. */
  look(border?: { at?: Pos }): Promise<(Scouted & Partial<BorderRead>) | undefined>;
  /** What the bag holds, as one comparable string. */
  bag?(): Promise<string>;
  /** Laser turrets and construction robots are researched: nests are for laser_strike, no tank attack starts. */
  lasers?(): boolean;
  /** Artillery is researched: with lasers() the border is the holder's standing duty. */
  artillery?(): boolean;
  /** tank_nest, through the normal tool path. */
  tank(input: { x: number; y: number; dry_run: boolean }, ordered?: Ordered): Promise<Record<string, unknown>>;
  /** Walks to the own tank, through the normal tool path. */
  walk?(to: Pos, ordered?: Ordered): Promise<Record<string, unknown>>;
  /** Where what is lacking, or what it is crafted of, was seen; "" when no place is known. */
  chests(lacking: Record<string, number>): Promise<string>;
  say(line: string): Promise<unknown>;
  /** An owner's stop of all work holds: no attack, no way to one, no kit. */
  halted?(): Promise<boolean>;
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
  private toLasers = false;
  /** The border is the duty; at: the last try to look, wait: until the next one. */
  private guards = false;
  private border: { at: number; wait: number; is?: Border } | undefined;
  private readonly survey = new Survey();
  /** The guns and places turns were given for, with the number of the turn; the last one. */
  private readonly given = new Map<string, number>();
  private last: Pos | undefined;
  /** The last place for a new gun a turn was given for. */
  private place: Pos | undefined;
  /** A place tank_nest says has to go first. */
  private first: Pos | undefined;
  private readonly failures = new Map<string, number>();
  /** Tries at a place after which turrets of ours still stood there (this run only). */
  private readonly tries = new Map<string, number>();
  private gap: { key: string; best: number; idle: number; last: number } | undefined;
  private calls: { at: number; n: number }[] = [];
  /** The smallest gap the kit had so far and since when; what is lacking now, in words, and the tank. */
  private need: { size: number; since: number; lacking: string[]; tank?: Stands } | undefined;
  private walks = 0;
  /** Why the last walk to the tank ended short of it. */
  private noWay = '';
  /** A model turn of the role runs. */
  private turn = false;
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
    await this.d.note({ phase: 'scout', target: null, free: false, ...(role.phase === 'attack' && role.target ? { left: role.target } : {}) });
  }

  /** It gets the kit together: nothing it waits for is worth a long wait. The team's work a free holder does meanwhile may wait as ever. */
  preparing(): boolean { const role = this.d.role(); return this.held() && role!.phase === 'prepare' && (!role!.free || this.turn); }

  /** For the prompt of other work the holder does while its kit waits. */
  besides(): string | undefined {
    if (this.held() && this.toLasers) {
      const left = this.d.role()!.left;
      if (this.guards) return `${this.guarding()}${left ? ` Turrets of an earlier attack still stand at ${at(left)}: pick them up when nothing is near.` : ''}`;
      return `You hold the combat role. Laser turrets and construction robots are researched, so no tank attack starts: the nests are left to laser_strike (playbook defence). Do this work meanwhile.${left ? ` Turrets of an earlier attack still stand at ${at(left)}: pick them up when nothing is near.` : ''}`;
    }
    if (!this.held() || !this.d.role()!.free || !this.need) return undefined;
    const tank = this.need.tank;
    return `You hold the combat role; its kit still lacks ${this.need.lacking.join('; ')}. Until it is there you do this work${tank ? `: keep within ${CLOSE_BY} tiles of your tank at ${at(tank)}` : ', close by'}, in short steps, and pick up what the kit lacks where you pass it. The attack starts by itself when all is there.`;
  }

  /** The kit came no nearer for STALL_MS: the holder is free for the team's work. */
  private async stalled(): Promise<'idle'> {
    if (this.need && !this.d.role()?.free && this.d.now() - this.need.since >= STALL_MS) { await this.d.note({ free: true }); this.aloneSeen = undefined; }
    return 'idle';
  }

  /** Before it goes: the team's work it took meanwhile is given back in the round that comes first. True: there was such a time. */
  private async backToRole(): Promise<boolean> {
    if (!this.d.role()?.free) return false;
    await this.d.note({ free: false });
    this.aloneSeen = this.short = undefined;
    this.notBefore = this.d.now();
    return true;
  }

  /** Whether the duties of the base are left to the others. */
  async drops(): Promise<boolean> {
    if (!this.held()) return false;
    const now = this.d.now();
    if (!this.aloneSeen || now - this.aloneSeen.at >= CHECK_MS) this.aloneSeen = { is: await this.d.alone().catch(() => false), at: now };
    return !this.aloneSeen.is;
  }

  /** One step of the loop: idle (nothing to do now), acted (an attack was made), or a job for the model. orderDue: an open order may go on now. */
  async step(forAttack?: () => Promise<Ordered | undefined>, orderDue?: () => Promise<boolean>): Promise<'idle' | 'acted' | CombatJob> {
    this.turn = false; // also when the last one threw
    const role = this.d.role();
    if (role?.by !== this.d.agent || this.d.now() < this.notBefore || await this.d.halted?.()) return 'idle';
    this.notBefore = this.d.now() + CHECK_MS; // whatever fails below is not tried again at once
    this.toLasers = !!this.d.lasers?.();
    if (this.toLasers) {
      if (!role.free || role.phase !== 'scout') await this.d.note({ phase: 'scout', target: null, free: true });
      this.aloneSeen = this.need = undefined;
      this.guards = !!this.d.artillery?.();
      return this.guards ? this.guard(orderDue) : 'idle';
    }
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
    if (short && short.key === at(place) && short.bag === bag && this.d.now() - short.at < SHORT_LOOK_MS) return this.stalled();
    const dry = await this.d.tank({ x: place.x, y: place.y, dry_run: true });
    if (dry.ok !== true) {
      if (/^no worm or spawner is known/.test(String(dry.reason))) { this.first = undefined; this.list = undefined; if (kept) await this.d.note({ left: null }); await this.rest(place, NO_WAY_REST_MS, 'gone'); }
      return 'idle';
    }
    const lacking = (dry.lacking as string[] | undefined) ?? [], advice = String(dry.advice ?? '');
    const stands = (dry.left_standing as Pos[] | undefined)?.length ?? 0;
    const tank = dry.tank as Stands | undefined, away = tank?.where === 'away' ? tank : undefined;
    if (!away) { this.walks = 0; this.noWay = ''; }
    // A tank code could not walk to is lacking too: the holder does not stand still for it.
    const wants = lacking.length || !away || this.walks < WALKS ? lacking : ['the way to your tank'];
    this.short = wants.length ? { key: at(place), bag, at: this.d.now() } : undefined;
    if (!wants.length) this.need = undefined;
    else {
      const size = gapSize(wants), was = this.need;
      this.need = { size: Math.min(size, was?.size ?? size), since: !was || size < was.size ? this.d.now() : was.since, lacking: wants, ...(tank ? { tank } : {}) };
    }
    if (!stands) {
      this.tries.delete(at(place));
      if (kept) await this.d.note({ left: null }); // none of them stands any more
    } else {
      if (!kept) await this.d.note({ left: place });
      if (await this.giveUp(place)) return 'idle';
      // A dead nest, or one too big by now: the call without dry_run only picks the turrets up, whatever the kit.
      if ((dry.spawners_left === 0 && dry.worms_left === 0) || advice.startsWith('do not')) {
        if (!wants.length && await this.backToRole()) return 'acted';
        return away ? this.walk(target, away, await forAttack?.()) : this.attack(target, place, await forAttack?.());
      }
      // Advised against otherwise: tank_nest would refuse, so the model fetches them.
      if (lacking.length || (advice.startsWith('not now') && !/drive_to/.test(advice) && !dry.first)) return this.orStalled(await this.fetch(target, place, dry.left_standing as Pos[]));
    }
    if (lacking.length) return this.orStalled(await this.prepare(target, lacking, tank));
    if (!wants.length) this.gap = undefined;
    if (stocking) return 'idle';
    if (!wants.length && await this.backToRole()) return 'acted';
    if (away && advice.startsWith('first walk')) return this.walk(target, away, await forAttack?.());
    if (advice.startsWith('go')) return this.attack(target, place, await forAttack?.());
    const first = dry.first as Pos | undefined;
    if (first && (!this.first || !near(first, this.first))) { this.first = first; this.notBefore = 0; return 'idle'; }
    this.first = undefined;
    if (/drive_to/.test(advice)) return this.job(target, `drive:${at(target.at)}`, 1, `tank_nest cannot start from where your tank is: ${advice}. Do that.`);
    await this.rest(target.at, NO_WAY_REST_MS, advice.slice(0, 200));
    return 'idle';
  }

  /** The role in other work: the border and its two numbers. */
  private guarding(): string {
    const is = this.border?.is;
    return `You hold the combat role, and with it the border: ${BORDER_GOAL} (playbook combat, The border). ${is ? borderCount(is, this.d.now()) : 'It was not looked at yet.'} ` +
      'laser_strike is for a nest no gun can reach. The border gets turns of its own; do this work meanwhile.';
  }

  /** One window of the map for the border; undefined: it could not be looked at. */
  private async window(now: number, aim?: Pos): Promise<Border | undefined> {
    this.border = { ...this.border, at: now, wait: SCOUT_MS }; // before the look: one that fails is not repeated sooner either
    const read = await this.d.look(aim ? { at: aim } : {}).catch((e: unknown) => { this.survey.failed(aim); throw e; });
    if (!read) { this.survey.failed(aim); await this.d.event('border', { failed: true }); return undefined; }
    this.survey.add(now, read);
    const is = borderOf(this.survey.all()!);
    this.border = { at: now, wait: is.unseen.length ? UNSEEN_MS : SCOUT_MS, is };
    await this.d.event('border', { in_cloud: is.inCloud, near: is.near, covered: is.covered, cover_unknown: is.unsure, unseen: is.unseen.join(', ') });
    return is;
  }

  /** The standing duty: a window of the map every SCOUT_MS, also while there is nothing to do, and every UNSEEN_MS until all sides were looked at; a turn
   *  while spawners are in or near the cloud. An order that rests or waits for something does not hold it back. */
  private async guard(orderDue?: () => Promise<boolean>): Promise<'idle' | CombatJob> {
    const now = this.d.now();
    if ((!this.border || now - this.border.at >= this.border.wait) && !await this.window(now, this.survey.next(now, this.last))) return 'idle';
    let is = this.border!.is;
    const size = is ? is.inCloud + is.near : 0;
    if (!is || !size) { if (is && !is.unseen.length) this.gap = undefined; return 'idle'; }
    if (this.gap?.key === 'border' && size * 10 > this.gap.best * 11) this.gap.best = size; // clearly more nests than before: fewer than now is progress; one more or less is not
    if (size <= is.unsure) return 'idle'; // what a gun reaches is not known for any: first the windows beside them
    if (await orderDue?.()) return 'idle';
    let spot = nextSpot(is, this.given);
    if (!spot && !is.lacksPort && !is.unread) return 'idle'; // nests known and not known side by side: the same
    const gap = this.due('border', size);
    if (!gap) return 'idle';
    if (spot) this.given.set(spotKey(spot), Math.max(0, ...this.given.values()) + 1);
    const gun = spot?.gun;
    if (gun?.seen !== undefined && now - gun.seen >= SCOUT_MS) { // its nests may be dead by now: looked at before the turn
      this.notBefore = now + SCOUT_MS; // a look that fails is not repeated sooner
      const fresh = await this.window(now, { x: gun.x, y: gun.y });
      if (!fresh) return 'idle';
      const still = fresh.guns.find((g) => at(g) === at(gun));
      this.notBefore = now + CHECK_MS; // also when its nests are dead: one look at a time, not a burst over all guns
      if (!still) return 'idle'; // a later look takes what is left
      is = fresh; spot = { gun: still };
    }
    const where = spot?.gun ?? spot?.place ?? is.groups[0], before = this.place;
    this.last = where && { x: where.x, y: where.y };
    if (spot?.place) this.place = this.last;
    return this.turnOf(gap, borderText(is, now, spot, before));
  }

  private async rest(p: Pos, ms: number, why: string): Promise<void> { await this.d.note({ rest: { x: p.x, y: p.y, ms, why } }); }

  private orStalled(r: 'idle' | CombatJob): 'idle' | CombatJob | Promise<'idle'> { return r === 'idle' ? this.stalled() : r; }

  /** To the own tank on foot; the next step looks again. The model finds the way when code did not get there. */
  private async walk(target: Target, tank: Stands, ordered?: Ordered): Promise<'idle' | 'acted' | CombatJob> {
    if (!this.d.walk || this.walks >= WALKS) return this.orStalled(await this.job(target, `walk:${at(tank)}`, 1, `${tankLine(tank)} The kit is whole: go there, then the attack starts.${this.noWay ? ` ${counted(this.walks, 'walk')} there failed, the last one: ${this.noWay}. Find another way round.` : ''}`));
    if (await this.d.halted?.()) return 'idle'; // said during the look
    this.walks++;
    await this.d.note({ phase: 'prepare', target: target.at });
    let stopped = false;
    const ends: Ordered = async () => ((stopped ||= !!(await this.d.halted?.())) ? 'the owner said stop' : ordered?.()); // asked while it walks
    const r = await this.d.walk({ x: tank.x, y: tank.y }, ends).catch((e: unknown) => ({ ok: false, reason: e instanceof Error ? e.message : String(e) })); // where it stands now shows in the next dry run
    this.notBefore = this.d.now();
    if (stopped && r.ok !== true) { this.walks--; return 'acted'; } // the way itself did not fail
    this.noWay = r.ok === true ? '' : String(r.reason ?? 'no reason given').slice(0, 200);
    return 'acted';
  }

  private async prepare(target: Target, lacking: string[], tank?: Stands): Promise<'idle' | CombatJob> {
    const items = lackingItems(lacking), size = gapSize(lacking);
    const where = await this.d.chests(items).catch(() => '');
    return this.job(target, at(target.at), size,
      `${tank ? `${tankLine(tank)}\n` : ''}Get exactly this, nothing more: ${lacking.join('; ')}.${where ? `\nKnown places: ${where}` : ''}\n` +
      'Order: take it from chests first, then from machine outputs, then craft it. The body of a dead player is only an option, and only one named without "careful". An ingredient that lies on a belt comes off with clear_belt over the few tiles you need. What you cannot have, ask the team for once with board_request, with the amounts (not again while your request is open).\n' +
      `Do not stand and wait: while a craft runs fetch the next thing, and no wait is longer than ${LONGEST_WAIT_S} seconds.`);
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

  /** Whether a model turn is due: not when one was made lately and the gap has not got smaller since. */
  private due(key: string, size: number): NonNullable<CombatLoop['gap']> | undefined {
    const now = this.d.now();
    if (this.gap?.key !== key) this.gap = { key, best: Infinity, idle: this.gap?.idle ?? 0, last: this.gap?.last ?? -Infinity };
    const gap = this.gap, smaller = size < gap.best && gap.best !== Infinity;
    if (smaller) { gap.idle = 0; if (key !== 'border') this.calls = []; } // the border has no end: its calls of the hour count on
    gap.best = Math.min(gap.best, size);
    const wait = gap.idle === 0 ? CHECK_MS : Math.min(MAX_RETRY_MS, RETRY_MS * 2 ** (gap.idle - 1));
    this.calls = this.calls.filter((c) => now - c.at < HOUR);
    if (now - gap.last < wait || this.calls.reduce((n, c) => n + c.n, 0) >= CALLS_AN_HOUR) return undefined;
    return gap;
  }

  private turnOf(gap: NonNullable<CombatLoop['gap']>, text: string): CombatJob {
    this.turn = true;
    return { text, done: (steps) => { this.turn = false; gap.last = this.d.now(); gap.idle++; this.calls.push({ at: this.d.now(), n: steps }); this.notBefore = this.d.now(); } };
  }

  /** A model turn for the kit or the way, when one is due. */
  private async job(target: Target, key: string, size: number, todo: string, whole?: string): Promise<'idle' | CombatJob> {
    const gap = this.due(key, size);
    if (!gap) return 'idle';
    await this.d.note({ phase: 'prepare', target: target.at });
    return this.turnOf(gap, whole ?? `Combat role, yours alone: you attack the biter nests for the team (playbook combat). The next target is at ${at(target.at)} (${target.nests.length ? `${counted(target.spawners, 'spawner')}, ${counted(target.worms, 'worm')}` : 'your turrets still stand there'}).\n${todo}\n` +
        'The attack starts by itself when all is there. Then call finish_task with status done, or blocked and what is missing.');
  }

  private async attack(target: Target, place: Pos, ordered?: Ordered): Promise<'idle' | 'acted' | CombatJob> {
    if (await this.d.halted?.()) return 'idle'; // said during the look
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
