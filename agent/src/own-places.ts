// What is known to be ours at a place, so that a tool walks a long way to it on its own (tools.ts walkingFirst), and which nearer
// chest holds what a far one does. Read from this agent's memory and records and from what the team wrote on the board; no look is made.
import type { Memory } from '../../rig/src/memory.ts';
import type { Pos } from '../../rig/src/senses.ts';
import type { Board } from './board.ts';
import { CHEST_TICKS, type Chest } from './chests.ts';
import { isNatural, type Ownership } from './ownership.ts';

export type OwnPlaces = {
  own(name: string | undefined, at: Pos): Promise<boolean>;
  /** A chest much nearer to `from` that holds `item`, or without one what the chest at `at` holds, as words; undefined: none known. */
  nearer(at: Pos, from: Pos, item?: string): Promise<string | undefined>;
  /** By the records (no look): the other agents that built within so many tiles of these spots, and all agents that keep a record. Absent: no records. */
  builders?(at: Pos[], tiles: number): { there: string[]; team: string[] };
};

/** A position this close names the same thing (as look_at allows). */
const SAME_TILES = 1.5;
/** A chest is named only when it saves at least this much of the way. */
export const NEARER_TILES = 50;
const SOME = 5;
const ENEMY = /worm|spawner|biter|spitter|stomper|strafer|wriggler|pentapod|demolisher/;

type Thing = { name?: string; type?: string; x: number; y: number };
const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);

export function ownPlaces(o: { agent: string; memory: Memory; tick?: () => Promise<number>; board?: Board; own?: Ownership }): OwnPlaces {
  const remembered = (): Thing[] => ['at', 'placed', 'built', 'told'].flatMap((kind) => o.memory.keys(kind).flatMap((k) => {
    const v = o.memory.recall<{ name?: string; type?: string; position?: Pos }>(kind, k, { tick: 0, wall: 0 })?.value;
    return v?.position ? [{ name: v.name, type: v.type, ...v.position }] : [];
  }));
  const chests = async (): Promise<Chest[]> => (await o.board?.chests(o.agent, (l) => l).catch(() => undefined)) ?? [];
  const written = async (): Promise<Thing[]> => (await o.board?.losses(o.agent, (b) => [...b.list, ...b.anchors, ...b.turrets.map((t) => ({ name: 'gun-turret', x: t.x, y: t.y }))], { read: true }).catch(() => undefined)) ?? [];
  const records = o.own;
  return {
    ...(records ? { builders: (at: Pos[], tiles: number) => ({ there: [...new Set(at.flatMap((p) => records.builtNear(p, tiles)))], team: records.teammates() }) } : {}),
    async own(name, at) {
      if (name && (isNatural(name) || ENEMY.test(name))) return false;
      if (name && o.own?.owns(name, at)) return true;
      const is = (t: Thing) => dist(t, at) <= SAME_TILES && (!name || !t.name || t.name === name) && !(t.name && (isNatural(t.name, t.type) || ENEMY.test(t.name)));
      return remembered().some(is) || (await chests()).some(is) || (await written()).some(is);
    },
    async nearer(at, from, item) {
      const list = await chests(), far = list.find((c) => dist(c, at) <= SAME_TILES);
      if (!far && !item) return undefined;
      const tick = o.tick ? await o.tick().catch(() => undefined) : undefined;
      for (const [name, had] of item ? [[item, SOME] as const] : Object.entries(far!.items).sort((a, b) => b[1] - a[1])) {
        const c = list.filter((c) => !c.feeds && (c.items[name] ?? 0) >= Math.min(SOME, had) && (tick === undefined || tick - c.tick <= CHEST_TICKS)
          && dist(from, c) <= dist(from, at) - NEARER_TILES).sort((a, b) => dist(from, a) - dist(from, b))[0];
        if (c) return `${c.items[name]} ${name} seen in the ${c.name} at ${c.x},${c.y}, ${Math.round(dist(from, c))} tiles from where you were`;
      }
      return undefined;
    },
  };
}
