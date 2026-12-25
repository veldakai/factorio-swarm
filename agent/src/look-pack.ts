// The screen looks ('around' facts) as they are kept in memory.json. Looks overlap: the same entity is seen hundreds of
// times, so each distinct entity is stored once in a table and a look is a list of row numbers. Nothing is lost: box is
// the shape's offsets from the position, dist is what the game query computes from the view centre (rect) and the box,
// and an entity for which either does not reproduce is stored whole. Each look is encoded once, so a save stays cheap.
import type { MemorySnapshot } from '../../rig/src/memory.ts';

/** The newest looks stay plain under facts.around, so older code that loads the file still knows the recent screen. */
export const PLAIN_LOOKS = 10;

/** Unused rows tolerated before the table is rebuilt. */
export const SPARE_ROWS = 1000;

type Facts = MemorySnapshot[string];
type Point = { x: number; y: number };
type Box = { left_top: Point; right_bottom: Point; orientation?: number };
type Entity = Record<string, unknown> & { position?: Point; box?: Box; dist?: number };
type Value = { rect?: Box; entities?: Entity[] };
/** shape number, x, y, and dist only when it differs from the computed one; or the whole entity. */
type Row = [number, number, number, number?] | Entity;
/** A plain look (key only; it is under facts.around), or key, tick, wall, invalid, the rest of the value, row numbers. */
type Look = [string] | [string, number, number, number, object, number[]];
export type PackedLooks = { v: 1; shapes: (Record<string, unknown> & { off: number[]; turn?: number })[]; rows: Row[]; at: Look[] };

function distOf(rect: Box, box: Box): number {
  const x = (rect.left_top.x + rect.right_bottom.x) / 2, y = (rect.left_top.y + rect.right_bottom.y) / 2;
  return Math.hypot(Math.max(box.left_top.x - x, 0, x - box.right_bottom.x), Math.max(box.left_top.y - y, 0, y - box.right_bottom.y));
}

const onlyXY = (p: Point | undefined): p is Point => !!p && Object.keys(p).length === 2 && Number.isFinite(p.x) && Number.isFinite(p.y);

export class LookPacker {
  private shapes: string[] = [];
  private rows: string[] = [];
  private shapeIds = new Map<string, number>();
  private rowIds = new Map<string, number>();
  /** The encoded rest and row numbers of a look's value (values are never changed, only replaced). */
  private done = new WeakMap<object, { body: string; ids: number[] }>();

  private id(list: string[], ids: Map<string, number>, json: string): number {
    let n = ids.get(json);
    if (n === undefined) ids.set(json, (n = list.push(json) - 1));
    return n;
  }

  private row(e: Entity, rect: Box | undefined): number {
    const { position: p, box, dist, ...rest } = e;
    const turn = box?.orientation;
    if (rect && onlyXY(p) && box && Object.keys(box).length === (turn === undefined ? 2 : 3) && onlyXY(box.left_top) && onlyXY(box.right_bottom) && typeof dist === 'number') {
      const off = [box.left_top.x - p.x, box.left_top.y - p.y, box.right_bottom.x - p.x, box.right_bottom.y - p.y];
      if (p.x + off[0]! === box.left_top.x && p.y + off[1]! === box.left_top.y && p.x + off[2]! === box.right_bottom.x && p.y + off[3]! === box.right_bottom.y) {
        const shape = this.id(this.shapes, this.shapeIds, JSON.stringify({ ...rest, off, turn }));
        const exact = Math.abs(distOf(rect, box) - dist) < 1e-6;
        return this.id(this.rows, this.rowIds, JSON.stringify(exact ? [shape, p.x, p.y] : [shape, p.x, p.y, dist]));
      }
    }
    return this.id(this.rows, this.rowIds, JSON.stringify(e));
  }

  /** Splits the looks into the plain newest ones and the JSON of the packed list (all looks, in their order). */
  pack(looks: Facts): { plain: Facts; json: string } {
    const newest = new Set(Object.keys(looks).sort((a, b) => looks[b]!.tick - looks[a]!.tick).slice(0, PLAIN_LOOKS));
    const plain: Facts = {}, at: string[] = [], used = new Set<number>();
    for (const [key, f] of Object.entries(looks)) {
      const v = f.value as Value | null;
      if (newest.has(key) || !v || !Array.isArray(v.entities)) { plain[key] = f; at.push(JSON.stringify([key])); continue; }
      let done = this.done.get(v);
      if (done === undefined) {
        const { entities, ...rest } = v;
        const ids = entities!.map((e) => this.row(e, v.rect));
        this.done.set(v, (done = { body: `${JSON.stringify(rest)},[${ids.join()}]`, ids }));
      }
      for (const n of done.ids) used.add(n);
      at.push(`[${JSON.stringify(key)},${f.tick},${f.wall},${f.invalid ? 1 : 0},${done.body}]`);
    }
    // Rows of looks that were replaced or dropped stay in the table: rebuilt once they are most of it.
    if (this.rows.length > 2 * used.size + SPARE_ROWS) {
      this.shapes = []; this.rows = []; this.shapeIds = new Map(); this.rowIds = new Map(); this.done = new WeakMap();
      return this.pack(looks);
    }
    return { plain, json: `{"v":1,"shapes":[${this.shapes.join()}],"rows":[${this.rows.join()}],"at":[${at.join()}]}` };
  }

  /** The looks of a file as facts again. A damaged look is left out; a packed list of an unknown form gives the plain ones. */
  unpack(packed: unknown, plain: Facts = {}): Facts {
    const p = packed as PackedLooks | undefined;
    if (!p || p.v !== 1 || !Array.isArray(p.shapes) || !Array.isArray(p.rows) || !Array.isArray(p.at)) return plain;
    // the table is taken over, so the first save after a load encodes nothing again
    this.shapes = p.shapes.map((s) => JSON.stringify(s));
    this.rows = p.rows.map((r) => JSON.stringify(r));
    this.shapeIds = new Map(this.shapes.map((s, i) => [s, i]));
    this.rowIds = new Map(this.rows.map((s, i) => [s, i]));
    const out: Facts = {};
    for (const look of p.at) {
      try {
        const [key, tick, wall, invalid, rest, ids] = look as [string, number, number, number, Value, number[]];
        if (ids === undefined) { if (Object.hasOwn(plain, key)) out[key] = plain[key]!; continue; }
        const entities = ids.map((n): Entity => {
          const r = p.rows[n]!;
          if (!Array.isArray(r)) return { ...r };
          const [s, x, y, dist] = r;
          const { off, turn, ...shape } = p.shapes[s]!;
          const box = { left_top: { x: x + off[0]!, y: y + off[1]! }, right_bottom: { x: x + off[2]!, y: y + off[3]! }, ...(turn === undefined ? {} : { orientation: turn }) };
          return { ...shape, position: { x, y }, box, dist: dist ?? distOf(rest.rect!, box) };
        });
        const value = { ...rest, entities };
        out[key] = { value, tick, wall, invalid: invalid === 1 };
        this.done.set(value, { body: `${JSON.stringify(rest)},[${ids.join()}]`, ids });
      } catch { /* a damaged look: the others stay */ }
    }
    return { ...out, ...Object.fromEntries(Object.entries(plain).filter(([k]) => !Object.hasOwn(out, k))) };
  }
}
