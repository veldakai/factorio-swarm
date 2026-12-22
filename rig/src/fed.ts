// The "fed" mark: a machine that a belt keeps supplied with fuel (a furnace or burner inserter; a boiler behind a coal feed later).
// A marked machine is left out of hand-fuelling until looks show it without fuel for more than two game minutes: then the feed is
// broken, that is said once, and the machine may be fuelled by hand. Kept in Memory (kind 'fed'), so it survives a restart.
import type { Clock, Memory } from './memory.ts';
import type { Hovered, Pos } from './senses.ts';

export const FED_DRY_TICKS = 7200;
export type FedMachine = { name: string; position: Pos };
type Mark = FedMachine & { drySince?: number; dryLast?: number; checkedAt?: number; reported?: boolean };
/** fed: leave it alone. check: seen dry over two minutes ago and not looked at since: look again. broken: may be fuelled by hand. */
export type FedState = 'no' | 'fed' | 'check' | 'broken';

const ZERO = { tick: 0, wall: 0 };
const same = (a: FedMachine, b: FedMachine) => a.name === b.name && Math.hypot(a.position.x - b.position.x, a.position.y - b.position.y) < 0.5;
const keyOf = (memory: Memory, m: FedMachine) => memory.keys('fed').find((k) => same(memory.recall<Mark>('fed', k, ZERO)!.value, m));

/** Marks a machine as fed. One already marked keeps what was seen of it. */
export function markFed(memory: Memory, m: FedMachine, now: Clock): void {
  if (keyOf(memory, m) === undefined) memory.remember<Mark>('fed', `${m.name}@${m.position.x},${m.position.y}`, { name: m.name, position: m.position }, now);
}

/** The machine was removed, or one was placed anew there. */
export function unfed(memory: Memory, m: FedMachine): void {
  const key = keyOf(memory, m);
  if (key !== undefined) memory.forget('fed', key);
}

/** The mark, brought up to date with the last look at the machine (a look from before the mark says nothing about the feed). */
function read(memory: Memory, key: string): Mark {
  const f = memory.recall<Mark>('fed', key, ZERO)!, mark = f.value;
  let look: { tick: number; value: Hovered } | undefined;
  for (const k of memory.keys('at')) {
    const l = memory.recall<Hovered>('at', k, ZERO)!;
    if (l.value?.position && l.tick > f.tick && same(l.value, mark) && (!look || l.tick > look.tick)) look = l;
  }
  if (!look || look.tick <= (mark.dryLast ?? -1)) return mark;
  const next: Mark = look.value.status === 'no_fuel' ? { ...mark, drySince: mark.drySince ?? look.tick, dryLast: look.tick } : { name: mark.name, position: mark.position };
  if (next.drySince !== undefined || mark.drySince !== undefined) memory.remember('fed', key, next, { tick: f.tick, wall: f.wall });
  return next;
}

const stateOf = (m: Mark, now: Clock): FedState => {
  if (m.drySince === undefined) return 'fed';
  if (m.dryLast! - m.drySince > FED_DRY_TICKS) return 'broken';
  return now.tick - m.drySince > FED_DRY_TICKS && now.tick - (m.checkedAt ?? 0) > FED_DRY_TICKS ? 'check' : 'fed';
};

export function fedState(memory: Memory, m: FedMachine, now: Clock): FedState {
  const key = keyOf(memory, m);
  return key === undefined ? 'no' : stateOf(read(memory, key), now);
}

/** The machines that need a second look, noted as looked for so one that cannot be reached is not tried at once again. */
export function fedToCheck(memory: Memory, now: Clock): FedMachine[] {
  const out: FedMachine[] = [];
  for (const key of memory.keys('fed')) {
    const m = read(memory, key);
    if (stateOf(m, now) !== 'check') continue;
    const f = memory.recall<Mark>('fed', key, ZERO)!;
    memory.remember('fed', key, { ...m, checkedAt: now.tick }, { tick: f.tick, wall: f.wall });
    out.push({ name: m.name, position: m.position });
  }
  return out;
}

/** One line for each feed found broken since the last call: each is said once, until the machine is seen with fuel again. */
export function brokenFeeds(memory: Memory, now: Clock): string[] {
  const out: string[] = [];
  for (const key of memory.keys('fed')) {
    const m = read(memory, key);
    if (m.reported || stateOf(m, now) !== 'broken') continue;
    const f = memory.recall<Mark>('fed', key, ZERO)!;
    memory.remember('fed', key, { ...m, reported: true }, { tick: f.tick, wall: f.wall });
    out.push(`broken feed: the ${m.name} at ${m.position.x}, ${m.position.y} has had no fuel for over 2 minutes although a belt should feed it; check the belt and its inserter, fuel it by hand until then`);
  }
  return out;
}
