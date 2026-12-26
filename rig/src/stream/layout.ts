// The stream layout: the one file the owner edits (runtime/stream/layout.json; a default is committed in stream/) and the
// pure computation of tile rectangles for each scene. No OBS, no processes: everything here is plain data in, data out.
export type Rect = { x: number; y: number; w: number; h: number };
export type Canvas = { w: number; h: number };
export const SCENES = ['Overview', 'Focus', 'Grid', 'Board', 'Code', 'Grafana', 'Starting soon', 'Be right back'] as const;
export type SceneName = (typeof SCENES)[number];
export const MAX_AGENTS = 4;
export const NAME_RE = /^[a-z0-9-]{1,20}$/;

export type Layout = {
  version: 1;
  /** The OBS scene collection that holds everything this tool makes. */
  collection: string;
  /** The human's own game: shown when enabled. label is the name on the tile. */
  owner: { enabled: boolean; label: string };
  /** follow: name of the play session whose agents are shown (null: none). names: always shown. hidden: never shown. */
  agents: { follow: string | null; names: string[]; hidden: string[] };
  /** Page of the Board scene; empty: our own (board-page.ts). */
  board: { url: string };
  /** Pages shown as tiles beside the games (kind browser), w and h: the size of the page as the browser draws it (smaller than the tile makes the text larger). Empty by default. */
  pages: { name: string; label: string; url: string; w: number; h: number }[];
  /** Feed in the Focus scene (and the inset in Board): "owner" or an agent name. */
  focus: string;
  /** Focus scene: the other feeds as a small strip. */
  strip: boolean;
  /** Name labels and status lines on the tiles. */
  labels: boolean;
  /** Label size relative to the tile-based default, 0.4 to 1.5. */
  labelScale: number;
  /** Opacity of the whole label box, 0.3 to 1. */
  labelOpacity: number;
  /** The words before a name on a label: "human-wellczech", "computer-mira" (empty: no prefix). */
  labelPrefix: { human: string; computer: string };
  /** Code scene: the VS Code window whose title shows this folder; hide: words that hide it while the title contains one, added to the built-in list (code.ts). */
  code: { folder: string; hide: string[] };
  /** Grafana scene: the page its window opens with. */
  grafana: { url: string };
  /** Scenes that exist in OBS (a scene left out is removed). */
  scenes: string[];
};

export const DEFAULT_LAYOUT: Layout = {
  version: 1,
  collection: 'Factorio Swarm',
  owner: { enabled: true, label: 'You' },
  agents: { follow: 'play', names: [], hidden: [] },
  board: { url: '' },
  pages: [],
  focus: 'owner',
  strip: true,
  labels: true,
  labelScale: 0.75,
  labelOpacity: 0.8,
  labelPrefix: { human: 'human', computer: 'computer' },
  code: { folder: 'factorio-swarm', hide: [] },
  grafana: { url: 'http://127.0.0.1:3030/' },
  scenes: [...SCENES],
};

const isStr = (v: unknown): v is string => typeof v === 'string';
const names = (v: unknown, what: string): string[] => {
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.some((x) => !isStr(x) || !NAME_RE.test(x))) throw new Error(`layout: ${what} must be a list of names (a-z, 0-9, -; up to 20 characters)`);
  return [...new Set(v as string[])];
};

/** Validates a layout file's text. Unknown keys are ignored; missing ones take the default. Throws one clear sentence. */
export function parseLayout(text: string, notes: string[] = []): Layout {
  let j: any;
  try { j = JSON.parse(text); } catch (e) { throw new Error(`layout: not valid JSON (${(e as Error).message.slice(0, 80)})`); }
  if (!j || typeof j !== 'object' || Array.isArray(j)) throw new Error('layout: the file must hold one JSON object');
  const d = DEFAULT_LAYOUT;
  const bool = (v: unknown, dflt: boolean, what: string): boolean => { if (v === undefined) return dflt; if (typeof v !== 'boolean') throw new Error(`layout: ${what} must be true or false`); return v; };
  const num = (v: unknown, dflt: number, lo: number, hi: number, what: string): number => {
    if (v === undefined) return dflt;
    if (typeof v !== 'number' || !Number.isFinite(v)) { notes.push(`layout: ${what} must be a number from ${lo} to ${hi}; using ${dflt}`); return dflt; }
    return Math.min(hi, Math.max(lo, v));
  };
  const follow = j.agents?.follow === undefined ? d.agents.follow : j.agents.follow;
  if (follow !== null && !(isStr(follow) && NAME_RE.test(follow))) throw new Error('layout: agents.follow must be a play session name or null');
  const focus = j.focus ?? d.focus;
  if (!isStr(focus) || !(focus === 'owner' || NAME_RE.test(focus))) throw new Error('layout: focus must be "owner" or an agent name');
  const url = j.board?.url ?? d.board.url;
  if (!isStr(url) || (url && !/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/.test(url))) throw new Error('layout: board.url must be an http address on this machine (127.0.0.1 or localhost), or empty for our own page');
  const label = j.owner?.label ?? d.owner.label;
  if (!isStr(label) || label.length > 40) throw new Error('layout: owner.label must be text up to 40 characters');
  const pre = (v: unknown, dflt: string, what: string): string => { if (v === undefined) return dflt; if (!isStr(v) || v.length > 20) throw new Error(`layout: labelPrefix.${what} must be text up to 20 characters`); return v; };
  // a file from before the Code or the Grafana scene (no such key) lists every scene of its time: it gets the new ones
  const later = Array.isArray(j.scenes) ? [['Code', j.code], ['Grafana', j.grafana]].filter(([n, key]) => key === undefined && !j.scenes.includes(n)).map(([n]) => n) : [];
  const scenes = Array.isArray(j.scenes) ? [...j.scenes, ...later] : j.scenes ?? d.scenes;
  if (!Array.isArray(scenes) || scenes.some((s) => !(SCENES as readonly string[]).includes(s))) throw new Error(`layout: scenes may only list ${SCENES.join(', ')}`);
  const folder = j.code?.folder ?? d.code.folder, hide = j.code?.hide ?? d.code.hide;
  if (!isStr(folder) || !folder.trim() || folder.length > 80) throw new Error('layout: code.folder must be the folder name VS Code shows in its title');
  if (!Array.isArray(hide) || hide.length > 50 || hide.some((w) => !isStr(w) || !w.trim() || w.length > 60)) throw new Error('layout: code.hide must be a list of words (up to 50, each up to 60 characters)');
  const page = j.grafana?.url ?? d.grafana.url;
  if (!isStr(page) || !/^http:\/\/127\.0\.0\.1:3030\/\S*$/.test(page)) throw new Error('layout: grafana.url must be a page of Grafana (http://127.0.0.1:3030/...)');
  const collection = j.collection ?? d.collection;
  if (!isStr(collection) || !collection.trim() || collection.length > 60) throw new Error('layout: collection must be a scene collection name');
  return {
    version: 1, collection,
    owner: { enabled: bool(j.owner?.enabled, d.owner.enabled, 'owner.enabled'), label },
    agents: { follow, names: names(j.agents?.names, 'agents.names'), hidden: names(j.agents?.hidden, 'agents.hidden') },
    board: { url }, pages: pageList(j.pages), focus, strip: bool(j.strip, d.strip, 'strip'), labels: bool(j.labels, d.labels, 'labels'), labelScale: num(j.labelScale, d.labelScale, 0.4, 1.5, 'labelScale'), labelOpacity: num(j.labelOpacity, d.labelOpacity, 0.3, 1, 'labelOpacity'), labelPrefix: { human: pre(j.labelPrefix?.human, d.labelPrefix.human, 'human'), computer: pre(j.labelPrefix?.computer, d.labelPrefix.computer, 'computer') }, code: { folder: folder.trim(), hide }, grafana: { url: page }, scenes: [...new Set(scenes as string[])],
  };
}

const LOCAL = /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/;
function pageList(v: unknown): Layout['pages'] {
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.length > 2) throw new Error('layout: pages must be a list of at most two {name, label, url}');
  return v.map((p: any) => {
    if (!isStr(p?.name) || !NAME_RE.test(p.name) || p.name === 'owner' || !isStr(p.label) || p.label.length > 40 || !isStr(p.url) || !LOCAL.test(p.url)) throw new Error('layout: each page needs a name (a-z, 0-9, -), a label and an http address on this machine');
    const w = p.w ?? 640, h = p.h ?? 360;
    if (![w, h].every((n) => Number.isInteger(n) && n >= 200 && n <= 3840)) throw new Error('layout: a page w and h are whole numbers from 200 to 3840');
    return { name: p.name, label: p.label, url: p.url, w, h };
  });
}

export const layoutText = (l: Layout): string => JSON.stringify(l, null, 2) + '\n';

/** The text on a tile: prefix-name for the owner (the session's owner name, else the layout's label) and for agents; a page keeps its label. */
export function displayLabel(l: Layout, f: { name: string; kind: string; label: string }, ownerName?: string): string {
  const join = (p: string, n: string) => (p ? p + '-' : '') + n;
  if (f.kind === 'owner') return join(l.labelPrefix.human, ownerName || f.label);
  if (f.kind === 'agent') return join(l.labelPrefix.computer, f.name);
  return f.label;
}

/** The scenes that show one real desktop window, and the label on it ('': none). The scene's name is also the name of its feed (kind code). */
export const DESK_SCENES: Readonly<Record<string, { label: string }>> = { Code: { label: 'VS Code' }, Grafana: { label: '' } };
export const isDesk = (scene: string): boolean => Object.hasOwn(DESK_SCENES, scene);

export type Feed = { name: string; kind: 'owner' | 'agent' | 'browser' | 'code'; label: string; url?: string; w?: number; h?: number };

/** The feeds in screen order: the owner first, then the agents (session, then added by name), at most MAX_AGENTS of them. */
export function feedsOf(l: Layout, sessionAgents: string[]): Feed[] {
  const agents: string[] = [];
  for (const n of [...(l.agents.follow ? sessionAgents : []), ...l.agents.names]) if (!l.agents.hidden.includes(n) && !agents.includes(n)) agents.push(n);
  return [...(l.owner.enabled ? [{ name: 'owner', kind: 'owner' as const, label: l.owner.label }] : []), ...agents.slice(0, MAX_AGENTS).map((n) => ({ name: n, kind: 'agent' as const, label: n })), ...l.pages.map((p) => ({ name: p.name, kind: 'browser' as const, label: p.label, url: p.url, w: p.w, h: p.h }))];
}

/** The feed to focus: the wanted one, else the first. undefined with no feeds. */
export const focusFeed = (feeds: Feed[], want: string): Feed | undefined => feeds.find((f) => f.name === want) ?? feeds[0];

/** The next or previous game after `from` (wraps around); pages are passed over. */
export function stepFocus(all: Feed[], from: string, dir: 1 | -1): string | undefined {
  const feeds = all.filter((f) => f.kind !== 'browser');
  if (!feeds.length) return undefined;
  const i = feeds.findIndex((f) => f.name === from);
  return feeds[(((i < 0 ? (dir === 1 ? -1 : 0) : i) + dir) % feeds.length + feeds.length) % feeds.length].name;
}

export type Tile = { feed: string; /** null: the feed is not drawn in this scene */ rect: Rect | null };
const RATIO = 16 / 9;
const margin = (c: Canvas): number => Math.max(4, Math.round(Math.min(c.w, c.h) * 0.012));

/** The largest 16:9 rectangle inside the cell, centred. */
export function fit(cell: Rect, ratio = RATIO): Rect {
  let w = Math.min(cell.w, cell.h * ratio);
  const h = Math.floor(w / ratio);
  w = Math.floor(w);
  return { x: Math.floor(cell.x + (cell.w - w) / 2), y: Math.floor(cell.y + (cell.h - h) / 2), w, h };
}

/** k equal tiles (1: whole canvas; 2 to 4: two columns; 5 and more: three), the last row centred. */
export function evenTiles(k: number, c: Canvas): Rect[] {
  if (k <= 0) return [];
  if (k === 1) return [fit({ x: 0, y: 0, w: c.w, h: c.h })];
  const m = margin(c);
  const cols = k <= 4 ? 2 : 3, rows = Math.ceil(k / cols);
  const t = fit({ x: 0, y: 0, w: (c.w - (cols + 1) * m) / cols, h: (c.h - (rows + 1) * m) / rows });
  const top = Math.floor((c.h - (rows * t.h + (rows - 1) * m)) / 2);
  const out: Rect[] = [];
  for (let i = 0; i < k; i++) {
    const row = Math.floor(i / cols), inRow = Math.min(cols, k - row * cols);
    const left = Math.floor((c.w - (inRow * t.w + (inRow - 1) * m)) / 2);
    out.push({ x: left + (i - row * cols) * (t.w + m), y: top + row * (t.h + m), w: t.w, h: t.h });
  }
  return out;
}

/** Owner large on the left, the agents as a column on the right; pages share the strip below the owner, who then sits at the top edge.
 *  With no owner it is the Grid: the agents share the canvas evenly. */
function overviewTiles(feeds: Feed[], c: Canvas): Tile[] {
  const owner = feeds.find((f) => f.kind === 'owner');
  const agents = feeds.filter((f) => f.kind === 'agent'), pages = feeds.filter((f) => f.kind === 'browser');
  if (!owner) return gridTiles(feeds, c);
  if (!agents.length) return feeds.map((f) => ({ feed: f.name, rect: f === owner ? fit({ x: 0, y: 0, w: c.w, h: c.h }) : null }));
  const m = margin(c), n = agents.length;
  const tw = Math.floor(Math.min(c.w * 0.26, ((c.h - (n + 1) * m) / n) * RATIO));
  const th = Math.floor(tw / RATIO);
  const top = Math.floor((c.h - (n * th + (n - 1) * m)) / 2);
  const ow = c.w - tw - 3 * m, oh = Math.floor(ow / RATIO), k = pages.length;
  const pw = Math.floor((ow - (k - 1) * m) / Math.max(1, k));
  return [
    { feed: owner.name, rect: k ? { x: m, y: m, w: ow, h: oh } : fit({ x: m, y: m, w: ow, h: c.h - 2 * m }) },
    ...agents.map((a, i) => ({ feed: a.name, rect: { x: c.w - m - tw, y: top + i * (th + m), w: tw, h: th } })),
    ...pages.map((p, i) => ({ feed: p.name, rect: { x: m + i * (pw + m), y: oh + 2 * m, w: pw, h: c.h - oh - 3 * m } })),
  ];
}

/** The agents as equal tiles. The owner's game and the pages are not drawn here (Overview shows them), unless there is no agent. */
function gridTiles(feeds: Feed[], c: Canvas): Tile[] {
  const agents = feeds.filter((f) => f.kind === 'agent');
  const shown = agents.length ? agents : feeds;
  const rects = evenTiles(shown.length, c);
  return feeds.map((f) => ({ feed: f.name, rect: rects[shown.indexOf(f)] ?? null }));
}

/** One feed fills the canvas; the other games are a small strip along the bottom edge (right to left), or hidden. Pages are not in the strip: unreadable there. */
function focusTiles(feeds: Feed[], c: Canvas, focus: string, strip: boolean): Tile[] {
  const main = focusFeed(feeds, focus);
  const m = margin(c), sw = Math.round(c.w * 0.16), sh = Math.round(sw / RATIO);
  let k = 0;
  return feeds.map((f) => {
    if (f === main) return { feed: f.name, rect: fit({ x: 0, y: 0, w: c.w, h: c.h }) };
    if (!strip || f.kind === 'browser') return { feed: f.name, rect: null };
    const i = k++;
    return { feed: f.name, rect: { x: c.w - m - (i + 1) * sw - i * m, y: c.h - m - sh, w: sw, h: sh } };
  });
}

/** What the overlay draws in each scene that shows games; a scene with a row here has an overlay page of its own (a page holds one of the six connections
 *  a browser allows to one address). agents: an agent's tile has a card (name, place, role, job) or nothing; large: only the agent that fills the canvas has
 *  one, with the reason too, and nothing else has a label. guarded: the scene shows a real desktop window,
 *  so its page covers everything when it is told to or hears nothing. page: the scene is drawn on the page of that scene, as a frame below it (framesOf). */
export const SCENE_OVERLAYS: Readonly<Record<string, { agents: 'card' | 'large' | 'none'; guarded?: true; page?: string }>> = {
  Overview: { agents: 'none' }, // the page below the owner's game says more
  Focus: { agents: 'large' },
  Grid: { agents: 'card' },
  Board: { agents: 'none' },
  Code: { agents: 'none', guarded: true },
  Grafana: { agents: 'none', guarded: true, page: 'Code' },
};
export const hasOverlay = (scene: string): boolean => Object.hasOwn(SCENE_OVERLAYS, scene);
/** The page a scene is drawn on, named by a scene, and the scenes on one page from top to bottom. */
export const pageOf = (scene: string): string => SCENE_OVERLAYS[scene]?.page ?? scene;
export const scenesOn = (page: string): string[] => Object.keys(SCENE_OVERLAYS).filter((s) => pageOf(s) === page);
export const pagesFor = (scenes: string[]): string[] => [...new Set(scenes.filter(hasOverlay).map(pageOf))];

/** A page whose card depends on the focus draws every choice of focus at once, in canvas-high frames one below the other: the frame of a game is its place among
 *  the games. OBS shows one frame (a crop), so a new focus moves the card and the picture in the same batch and the page has nothing to draw.
 *  A page that several scenes share has one frame per scene in the same way. */
export const byFocus = (scene: string): boolean => SCENE_OVERLAYS[scene]?.agents === 'large';
export const framesOf = (scene: string): number => (byFocus(scene) ? MAX_AGENTS + 1 : Math.max(1, scenesOn(pageOf(scene)).length));
export const frameFeeds = (feeds: Feed[]): Feed[] => feeds.filter((f) => f.kind !== 'browser');
/** Which frame of its page a scene shows. */
export const frameOf = (scene: string, feeds: Feed[], focus: string): number => (!byFocus(scene) ? scenesOn(pageOf(scene)).indexOf(scene) : Math.max(0, frameFeeds(feeds).findIndex((f) => f.name === focusFeed(feeds, focus)?.name)));

/** Tiles of one of the scenes that show games. Feeds with no rectangle are not drawn. */
export function tilesFor(scene: string, feeds: Feed[], c: Canvas, o: { focus: string; strip: boolean }): Tile[] {
  if (scene === 'Overview') return overviewTiles(feeds, c);
  if (scene === 'Grid') return gridTiles(feeds, c);
  if (scene === 'Focus') return focusTiles(feeds, c, o.focus, o.strip);
  if (isDesk(scene)) { // the desktop window full screen (not one of the feeds), the agents as the strip of the Focus scene
    const desk: Feed = { name: scene, kind: 'code', label: DESK_SCENES[scene].label };
    const strip = focusTiles([desk, ...feeds.filter((f) => f.kind === 'agent')], c, scene, o.strip);
    return [...strip, ...feeds.filter((f) => f.kind !== 'agent').map((f) => ({ feed: f.name, rect: null }))];
  }
  if (scene === 'Board') {
    const main = focusFeed(feeds, o.focus);
    const w = Math.round(c.w * 0.28), m = margin(c);
    return feeds.map((f) => ({ feed: f.name, rect: f === main ? { x: c.w - m - w, y: c.h - m - Math.round(w / RATIO), w, h: Math.round(w / RATIO) } : null }));
  }
  return [];
}
