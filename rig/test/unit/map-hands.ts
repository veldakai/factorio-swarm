// Test helper: turns the fake hands of a window test into hands far from the thing. Beside it nothing opens (out of reach); the map shows
// the things, the mouse selects the one under it, and a click there opens its window, whose clicks go to the fake as before.
type Pos = { x: number; y: number };
type Thing = { name: string; position: Pos };
type Fake = Record<string, any>;

/** open: opens the window of a thing in the fake; isOpen, picking: its window is open, a selection window over it is; dark: nobody sees the place. */
export function mapHands(h: Fake, o: { things: Thing[]; open: (t: Thing) => unknown; isOpen: () => boolean; picking: () => boolean; dark?: boolean }) {
  const s = { map: false, maps: 0, walks: 0, middle: { x: 0, y: 0 } as Pos, mouse: { x: 0, y: 0 } as Pos, opened: null as Thing | null };
  const under = () => o.things.find((t) => s.map && !o.isOpen() && Math.abs(s.middle.x + (s.mouse.x - 640) / 50 - t.position.x) < 0.5 && Math.abs(s.middle.y + (s.mouse.y - 360) / 50 - t.position.y) < 0.5);
  const reply = (c: string): unknown => {
    if (c.includes('physical_position')) return { health: 300, now: 1000, alerts: [] };
    if (c.includes('is_chunk_visible') && !c.includes('o.dark')) return o.dark ? [1] : [];
    if (c.includes('cursor_ghost')) { const t = under(); return { surface: 'nauvis', opened: o.isOpen() ? 1 : 0, tick: 1, ...(t ? { selected: t.name, at: t.position } : {}) }; }
    return undefined;
  };
  const far: Fake = {
    bridge: { raw: async (q: { op: string; code?: string }) => { const own = q.op === 'gui' ? undefined : reply(q.code ?? ''); return own === undefined ? h.bridge.raw(q) : { ok: true, result: JSON.stringify(own) }; } },
    view: async () => ({ surface: 'nauvis', position: s.map ? s.middle : { x: 0, y: 0 }, zoom: 1, density: 1, render_mode: s.map ? 'chart_zoomed_in' : 'game' }),
    toScreen: (p: Pos) => ({ x: 640 + (p.x - s.middle.x) * 50, y: 360 + (p.y - s.middle.y) * 50 }),
    nearby: async (_: number, q: { center: Pos }) => o.things.filter((t) => Math.hypot(t.position.x - q.center.x, t.position.y - q.center.y) < 0.6),
    openEntity: async () => ({ ok: false, reason: 'out of reach', distance: 100 }),
    opened: async () => (o.isOpen() ? { ...s.opened, inventories: {} } : null),
    walkTo: async () => { s.walks++; return { ok: false, reason: 'no way' }; },
    openMap: async () => { s.map = true; return { ok: true }; }, closeMap: async () => { s.map = false; return { ok: true }; },
    clearCursor: async () => ({ ok: true }), releaseAll: async () => {}, seq: async () => {},
    moveMouse: async (p: Pos) => { s.mouse = p; await h.moveMouse(p); },
    click: async (p: Pos, button?: number) => { s.mouse = p; const t = under(); if (t) { s.opened = t; await o.open(t); } else if (o.isOpen()) await h.click(p, button); else throw new Error('a click on the bare map'); },
    tap: async (k: string) => { if (o.picking()) await h.tap(k); else await h.closeGui(); },
    looks: { map: async (b: { left_top: Pos; right_bottom: Pos }) => { s.maps++; s.map = true; s.middle = { x: (b.left_top.x + b.right_bottom.x) / 2, y: (b.left_top.y + b.right_bottom.y) / 2 }; return { ok: true }; } },
  };
  return { h: { ...h, ...far } as any, s };
}
