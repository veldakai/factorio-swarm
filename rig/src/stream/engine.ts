// The stream engine: keeps OBS equal to the layout while the stream runs, and runs the live commands. One OBS connection
// (reconnected when OBS restarts), a one-second loop that follows the layout file, the play session and the games' windows,
// and a state that the control server pushes to the overlay page and the Stream Deck. Every OBS write is a reconcile (plan.ts).
import fs from 'node:fs';
import { ObsWs } from './obsws.ts';
import { DEFAULT_LAYOUT, displayLabel, feedsOf, focusFeed, byFocus, DESK_SCENES, frameFeeds, framesOf, hasOverlay, isDesk, layoutText, pagesFor, parseLayout, stepFocus, tilesFor, MAX_AGENTS, SCENE_OVERLAYS, type Canvas, type Feed, type Layout } from './layout.ts';
import { TILE_SERVER } from './board-page.ts';
import { BOARD, desiredState, feedInput, reconcile, WINDOWS, type Desired } from './plan.ts';
import { CODE, judgeCode, type WindowVerdict } from './code.ts';
import { browserPid, GRAFANA, isChrome, judgeGrafana, type GrafanaHands } from './grafana.ts';
import { agentLine, capturable, ownerGameRunning, ownerWindow, type ClientWindow, type PlaySession, type WindowItem } from './feeds.ts';
import { decodePng, dataUriBytes, isBlack, isFlat } from './png.ts';
import { anyOutput, outputsActive, PROFILE, MIC, type AudioReport } from './setup.ts';
import { audioSources } from './guard.ts';
import { crashReportsSince } from './crashes.ts';
import type { Command, CommandResult, Engine } from './control.ts';

export type FeedState = 'live' | 'down' | 'black';
export type FeedInfo = { name: string; kind: string; label: string; line: string; window: number; state: FeedState; slot: number | null };
/** What the overlay page of one scene draws. */
export type SceneOverlay = { canvas: Canvas; /** height of the page when it holds one frame per game that can be in focus (framesOf); the tiles are placed on the page */ height?: number; labels: boolean; labelScale: number; labelOpacity: number; /** OBS may still show the desktop window of this scene although it may not be seen, or nobody knows yet what it shows: the page covers the canvas */ cover: boolean; tiles: { feed: string; label: string; line: string; state: FeedState; kind: string; rect: { x: number; y: number; w: number; h: number }; /** an agent's tile: a card with name, place, role and job; large: the same on the tile that fills the canvas, with the reason; or nothing */ info?: 'card' | 'large' | 'none'; where?: string; why?: string }[] };
export type State = {
  serving: true;
  obs: { connected: boolean; version?: string; profile?: string; collection?: string; canvas?: Canvas; onAir?: string; live?: string; warn?: string };
  layout: { focus: string; strip: boolean; labels: boolean; owner: boolean; follow: string | null };
  /** The VS Code window of the Code scene. ready: found and allowed, not on air and not captured. hidden: its title forbids showing it. Never carries a title. */
  code: { state: 'live' | 'ready' | 'black' | 'hidden' | 'missing'; why: string; matches: number };
  /** The window of the Grafana scene. down: Grafana does not answer. missing: no window yet, the Grafana key opens it. opening: it was opened and is not shown yet. */
  grafana: { state: 'live' | 'ready' | 'black' | 'hidden' | 'missing' | 'opening' | 'down'; why: string; matches: number };
  scenes: string[]; feeds: FeedInfo[]; slots: (string | null)[]; error?: string;
  /** Per scene with an overlay page, the same whatever is on air. */
  overlays: Record<string, SceneOverlay>;
  /** The one of the scene on air: read by the shared overlay page of earlier versions, which OBS holds until the new pages are up. */
  overlay: SceneOverlay;
};

export type EngineDeps = {
  layoutPath: string; connect: () => Promise<ObsWs>; clients: () => Promise<ClientWindow[]>; ps: () => Promise<string>;
  play: (name: string | null) => PlaySession; goal: (agent: string, sinceMs: number) => string | undefined;
  /** Where an agent is and its role, for its card ("Nauvis · fighter"). */
  where?: (agent: string) => string;
  /** Why it does what it does, for the large card; '' when that is not known. */
  why?: (agent: string) => string;
  control: string; now?: () => number; tickMs?: number;
  /** Reads the microphone's level from a second OBS connection (check only). */
  audioCheck?: () => Promise<AudioReport[]>;
  /** How long a game window must have existed before its capture is made (a capture bound to a window that was just made stays black). Default 12000. */
  settleMs?: number;
  /** Restart a capture that stays black (its window setting goes to another window and back; the input is never removed). Default true. */
  autoHeal?: boolean;
  /** How often the feeds' pictures are looked at. Default 4000. */
  blackEveryMs?: number;
  /** Asked at each look at the pictures: true skips it, so no screenshot of a feed is requested (run.ts: the file runtime/stream/black-check-off). Default: never. */
  blackOff?: () => boolean;
  /** True: the window list is not asked for once it is known; the games keep the windows it named, Code and Grafana show their card because no title is read (run.ts: the file runtime/stream/window-list-off). Default: never. */
  windowListOff?: () => boolean;
  /** True: no reads every 4 s (video, profile, collection, outputs) and no reconcile every 10 s; a changed layout or window is still followed (run.ts: the file runtime/stream/reads-off). Default: never. */
  readsOff?: () => boolean;
  /** True: all of the above and blackOff, and a changed window or agent is not followed either: after a connection is set up only commands and layout edits send requests (run.ts: the file runtime/stream/quiet). Default: never. */
  quiet?: () => boolean;
  /** How long a feed must stay black, while its client has a capturable window, before its capture is recreated. Default 8000. */
  healAfterMs?: number;
  /** Wait before the next heal of the same window: this times the number of heals so far. Default 15000. */
  healBackoffMs?: number;
  /** Where heals are logged. Default: one line on stderr. */
  log?: (line: string) => void;
  /** Whether Grafana answers, and its window. Left out: the Grafana scene shows its card. */
  grafana?: GrafanaHands;
  /** How often the window titles are read while the Code or Grafana scene is on air. Default 250. */
  codeEveryMs?: number;
  /** The server our Board page asks for /board.json (check only). Default: the tile server. */
  boardServer?: string;
  /** Whether the Factorio Swarm profile folder is complete (check only). */
  profileComplete?: () => boolean;
};

const SCENE_OF: Record<string, string> = { overview: 'Overview', grid: 'Grid', board: 'Board', code: CODE, grafana: GRAFANA, starting: 'Starting soon', brb: 'Be right back' };
/** How long a window that was opened may take to appear. */
const OPENING_MS = 20_000;
/** What is known of the desktop window of one scene (Code, Grafana), and what OBS does with it. */
type Desk = {
  scene: string; seen: WindowVerdict;
  /** Reads in a row in which the title was fine. Two are needed before the window is shown: OBS may answer with the list of the request before. */
  good: number;
  /** The items of the window in its scene, and whether OBS shows one of them (or was told to). */
  items: number[]; inputs: string[]; up: boolean;
  /** The window is being hidden: until OBS holds it no more, the page of its scene covers the canvas. */
  hiding: boolean;
  /** The input with the name in gens was asked for. */
  used: boolean;
};
const CANVAS: Canvas = { w: 1920, h: 1080 };

export class StreamEngine implements Engine {
  layout: Layout = DEFAULT_LAYOUT;
  private deps: EngineDeps;
  private obs: ObsWs | null = null;
  private listeners = new Set<(s: unknown) => void>();
  private timer: ReturnType<typeof setInterval> | undefined;
  private codeTimer: ReturnType<typeof setInterval> | undefined;
  private busy = false;
  private connecting = false;
  private layoutStamp = 0;
  private layoutError: string | undefined;
  private canvas: Canvas = CANVAS;
  private onAir = '';
  private version = ''; private profile = ''; private collection = ''; private warn = ''; private live = '';
  private clientWins: ClientWindow[] = [];
  private winItems: WindowItem[] = [];
  private ownerRunning = false;  private started = Date.now();
  private session: PlaySession = { agents: [], alive: false };
  private goals: Record<string, string | undefined> = {};
  private wheres: Record<string, string> = {};
  private whys: Record<string, string> = {};
  private black = new Map<string, number>();
  private blackNow = new Set<string>();
  private blackSince = new Map<string, number>();
  /** The reads of sync() are wanted once, also while they are switched off: a new connection, another profile or collection. */
  private readsDue = true;
  /** OBS has answered with its window list once. Until then it is asked for although it is switched off: without it every game would lose its capture. */
  private listKnown = false;
  private layoutNote: string | undefined;
  private bound = new Map<string, number>();
  /** Per feed: the window the heals were counted for, how many, and when the last one was. At most 3 per window. */
  private heals = new Map<string, { win: number; count: number; last: number }>();
  /** When the overlay page of a scene first asked this server for its state. */
  private pages = new Map<string, number>();
  /** Changes with every start of this server: the overlay pages' addresses change, so OBS loads them again (a page that was loaded while an older server was gone stays empty). */
  private rev = Date.now().toString(36);
  private chain: Promise<unknown> = Promise.resolve();
  private lastKey = ''; private force = true; private settle = 0; private lastFull = 0;
  private at: Record<string, number> = {};
  private lastJson = '';
  lastError = '';

  constructor(deps: EngineDeps) { this.deps = deps; }
  private now = () => (this.deps.now ?? Date.now)();
  private due(what: string, every: number): boolean { const t = this.now(); if (t - (this.at[what] ?? 0) < every) return false; this.at[what] = t; return true; }

  start(): void {
    this.loadLayout(true);
    this.timer = setInterval(() => void this.tick(), this.deps.tickMs ?? 1000);
    this.codeTimer = setInterval(() => { if (this.obs && isDesk(this.onAir) && this.collection === this.layout.collection) void this.readWindows(); }, this.deps.codeEveryMs ?? 250);
    void this.tick();
  }
  /** Stops the loops and, because nobody checks its title any more, hides the desktop windows before leaving OBS. */
  async stop(): Promise<void> {
    this.stopped = true;
    clearInterval(this.timer); clearInterval(this.codeTimer);
    const c = this.obs;
    if (c && !c.closed) for (const d of this.desks.filter((x) => x.up)) {
      await this.disableDesk(c, d);
      await Promise.race([this.chain, new Promise((r) => setTimeout(r, 800))]); // a reconcile that was on its way could have shown it again
      if (d.up) await this.disableDesk(c, d);
      await Promise.all(d.inputs.map((inputName) => c.request('RemoveInput', { inputName }, 1000).catch(() => undefined)));
    }
    c?.close();
    this.obs = null;
  }
  onState(fn: (s: unknown) => void): () => void { this.listeners.add(fn); return () => this.listeners.delete(fn); }

  // ----- layout file -----
  private loadLayout(first = false): void {
    let st: fs.Stats | undefined;
    try { st = fs.statSync(this.deps.layoutPath); } catch { /* not there */ }
    if (!st) { if (first || this.layoutStamp !== -1) { this.saveLayout(this.layout); this.layoutStamp = -1; } return; }
    if (st.mtimeMs === this.layoutStamp) return;
    this.layoutStamp = st.mtimeMs;
    try { const notes: string[] = []; this.layout = parseLayout(fs.readFileSync(this.deps.layoutPath, 'utf8'), notes); this.layoutNote = notes[0]; this.layoutError = undefined; this.force = true; } catch (e) { this.layoutError = (e as Error).message; }
  }
  private saveLayout(l: Layout): void {
    this.layout = l;
    fs.mkdirSync(this.deps.layoutPath.replace(/\/[^/]*$/, ''), { recursive: true });
    const tmp = this.deps.layoutPath + '.tmp';
    fs.writeFileSync(tmp, layoutText(l));
    fs.renameSync(tmp, this.deps.layoutPath);
    this.layoutStamp = fs.statSync(this.deps.layoutPath).mtimeMs; // our own write is not a change to reload
    this.force = true;
  }

  // ----- the loop -----
  private feeds(): Feed[] { return feedsOf(this.layout, this.session.agents); }

  private async tick(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      this.loadLayout();
      this.session = this.deps.play(this.layout.agents.follow);
      if (this.due('clients', 1400)) this.clientWins = await this.deps.clients();
      if (this.due('ps', this.opening ? 900 : 3000)) {
        const ps = await this.deps.ps();
        this.ownerRunning = ownerGameRunning(ps);
        this.browserIs(this.deps.grafana ? browserPid(ps, this.deps.grafana.dir) : 0);
      }
      if (this.deps.grafana && this.layout.scenes.includes(GRAFANA) && this.due('grafana', this.onAir === GRAFANA ? 2000 : 5000)) void this.askGrafana();
      if (this.due('goal', 3000)) {
        const since = this.session.session ? Date.parse(this.session.session.startedAt) : 0;
        for (const a of this.session.agents) { this.goals[a] = this.deps.goal(a, since); this.wheres[a] = this.deps.where?.(a) ?? ''; this.whys[a] = this.deps.why?.(a) ?? ''; }
      }
      if (!this.obs && !this.connecting && this.due('connect', 3000)) await this.connect();
      if (this.obs) await this.sync();
    } catch (e) {
      this.lastError = (e as Error).message;
      if (this.obs?.closed) this.obs = null;
    } finally { this.busy = false; this.push(); }
  }

  private async connect(): Promise<void> {
    this.connecting = true;
    try {
      const c = await this.deps.connect();
      c.onClosed(() => { if (this.obs === c) { this.obs = null; this.distrust(); this.warn = 'OBS closed the connection; reconnecting'; this.push(); } });
      c.onEvent((e) => {
        if (e.eventType === 'CurrentProgramSceneChanged') {
          const was = this.onAir;
          this.onAir = e.eventData?.sceneName ?? was;
          if (isDesk(this.onAir) && was !== this.onAir && this.goingTo !== this.onAir) this.distrust(); // switched by hand: titles read slowly until now are too old
          void this.hideWrong();
          this.push();
        }
        else if (e.eventType === 'CurrentSceneCollectionChanging') { this.collectionIs(''); this.at.video = this.now(); } // nothing is asked while OBS changes it
        else if (e.eventType === 'CurrentSceneCollectionChanged') { this.collectionIs(e.eventData?.sceneCollectionName ?? ''); this.at.video = 0; this.readsDue = true; }
        else if (e.eventType === 'CurrentProfileChanged') { this.force = true; this.at.video = 0; this.readsDue = true; }
      });
      this.distrust();
      this.onAir = ''; this.collection = ''; // asked again: OBS may have been restarted
      this.obs = c;
      this.version = (await c.request('GetVersion')).obsVersion;
      this.warn = '';
      this.force = true;
      this.at.video = 0; this.readsDue = true;
      this.lastError = '';
      try { this.collection = await this.attachCollection(c); } catch (e) { this.warn = (e as Error).message; }
    } catch (e) { this.lastError = (e as Error).message; this.obs = null; } finally { this.connecting = false; }
  }

  /** The collection OBS is on now. */
  private async attachCollection(c: ObsWs): Promise<string> {
    return (await c.request('GetSceneCollectionList')).currentSceneCollectionName as string; // never switched from here: stream obs or stream setup does that
  }

  /** OBS is on another collection now ('' = not known yet). What it shows is unknown until the next reconcile: Code and Grafana are covered at once, and their titles must be read again. */
  private collectionIs(name: string): void {
    this.collection = name;
    this.reconciled = null;
    this.distrust();
    this.force = true;
    this.push();
  }
  private notOurs(): string { return `OBS is on the scene collection ${this.collection || '(not known yet)'}, not ${this.layout.collection}: run swarm stream obs (OBS not running) or swarm stream setup (one switch to ours)`; }

  private async sync(): Promise<void> {
    const c = this.obs!;
    const quiet = this.off('quiet'), readsOff = quiet || this.off('readsOff');
    if ((!readsOff || this.readsDue) && this.due('video', 4000)) {
      const v = await c.request('GetVideoSettings');
      const next = { w: v.baseWidth, h: v.baseHeight };
      if (next.w !== this.canvas.w || next.h !== this.canvas.h) { this.canvas = next; this.force = true; }
      this.profile = (await c.request('GetProfileList')).currentProfileName;
      const col = (await c.request('GetSceneCollectionList')).currentSceneCollectionName as string;
      if (col !== this.collection) this.collectionIs(col);
      this.live = anyOutput(await outputsActive(c)) ?? '';
      this.warn = col !== this.layout.collection ? `OBS is on the scene collection ${col}: run swarm stream obs (OBS not running) or swarm stream setup (one switch to ours)` : '';
      this.readsDue = false;
    }
    if (!this.onAir) this.onAir = (await c.request('GetCurrentProgramScene')).currentProgramSceneName;
    if (this.collection !== this.layout.collection) return; // never edit a collection that is not ours
    if (this.due('windows', 1500)) await this.readWindows();
    const key = JSON.stringify(this.want());
    if (this.force || this.reconciled !== c || (!quiet && key !== this.lastKey) || (!readsOff && this.now() - this.lastFull > 10_000)) {
      await this.reconcileNow();
    }
    if (this.due('black', this.deps.blackEveryMs ?? 4000)) await this.checkBlack();
  }

  private off(what: 'blackOff' | 'windowListOff' | 'readsOff' | 'quiet'): boolean { return this.deps[what]?.() ?? false; }

  // ----- the desktop windows (Code and Grafana scenes) -----
  private desks: Desk[] = Object.keys(DESK_SCENES).map((scene) => ({ scene, seen: { window: 0, ok: false, why: 'the windows were not read yet', matches: 0 }, good: 0, items: [], inputs: [], up: false, hiding: false, used: false }));
  private desk(scene: string): Desk { return this.desks.find((d) => d.scene === scene)!; }
  /** The scene with a desktop window that a command is about to put on air. */
  private goingTo = '';
  private stopped = false;
  private reading: Promise<void> | undefined;

  private titleFine(d: Desk): boolean { return !this.stopped && d.seen.ok && d.good >= 2; }
  private deskShown(d: Desk): boolean { return this.titleFine(d) && (this.onAir === d.scene || this.goingTo === d.scene); }
  /** Forgets that the titles were fine: they must be read again, twice, before a window is shown. */
  private distrust(): void { for (const d of this.desks) d.good = 0; }

  /** Reads the window list and judges each window by its title at every read. No answer in time is an unknown title. Titles stay in memory. */
  private readWindows(): Promise<void> {
    this.reading ??= this.readWindowsOnce().finally(() => { this.reading = undefined; });
    return this.reading;
  }
  private async readWindowsOnce(): Promise<void> {
    const c = this.obs;
    if (!c) return;
    if (this.listKnown && (this.off('windowListOff') || this.off('quiet'))) { // no title is read: the desktop windows are hidden, not left up unchecked
      for (const d of this.desks) { d.good = 0; d.seen = { ...d.seen, ok: false, why: 'the window list is switched off, so its title is not known' }; }
      return this.hideWrong();
    }
    let items: WindowItem[] | null = null;
    try { items = ((await c.request('GetInputPropertiesListPropertyItems', { inputName: WINDOWS, propertyName: 'window' }, 1000)).propertyItems as { itemName: string; itemValue: number }[]).map((i) => ({ name: String(i.itemName ?? ''), value: i.itemValue })); } catch { /* the input is not made yet, or OBS is slow */ }
    if (items) { this.winItems = items; if (!this.listKnown) { this.listKnown = true; this.force = true; } }
    if (this.opening) for (const i of this.winItems.filter(isChrome)) this.settled(i.value); // a new window waits from its first sight, not from when it is known to be ours
    for (const d of this.desks) {
      const was = d.seen.window;
      d.seen = d.scene === CODE ? judgeCode(items, this.layout.code, was) : judgeGrafana(items, this.ours, this.grafanaUp, was);
      d.good = !d.seen.ok ? 0 : d.seen.window === was ? d.good + 1 : 1;
      this.settled(d.seen.window); // its waiting time starts when it is first seen, not when it is first shown
      if (d.seen.window !== was) this.fresh(d);
    }
    if (this.due('owners', 1000)) void this.learnOwners();
    if (!this.opening) this.raiseNew = false; // too late: the owner is at something else by now
    else if (this.raiseNew && this.desk(GRAFANA).seen.window) { this.raiseNew = false; void this.raise(); }
    await this.hideWrong();
  }

  /** The next input of the window gets a name never used before, also not by an earlier server (the count starts at the time in seconds). */
  private fresh(d: Desk): void { this.gens.set(d.scene, { win: d.seen.window, gen: Math.max((this.gens.get(d.scene)?.gen ?? 0) + 1, Math.floor(this.started / 1000)) }); }
  /** The capture exists only while it may be seen, and each showing gets a new one. Measured: a capture that waits disabled, old or new, keeps an earlier picture and
   *  draws it for one frame when it is enabled, which can be the secret file the window was hidden for. */
  private retire(d: Desk): void { if (d.used) { d.used = false; this.fresh(d); } }

  /** Hides every desktop window that OBS shows and that may not be seen now. */
  private async hideWrong(): Promise<void> { await Promise.all(this.desks.filter((d) => d.up && !this.deskShown(d)).map((d) => this.hideDesk(d))); }
  /** Hides a window with one request, not waiting for the loop; then a reconcile, in case one that was on its way showed it again. */
  private async hideDesk(d: Desk): Promise<void> {
    const c = this.obs;
    d.hiding = true;
    this.push(); // the overlay page covers the canvas if OBS does not answer
    if (!c) return;
    await this.disableDesk(c, d);
    this.retire(d);
    this.force = true;
    void this.reconcileNow().catch(() => undefined); // the loop tries again
    this.push();
  }
  private async disableDesk(c: ObsWs, d: Desk): Promise<void> {
    const done = await Promise.all(d.items.map((id) => c.request('SetSceneItemEnabled', { sceneName: d.scene, sceneItemId: id, sceneItemEnabled: false }, 1000).then(() => true, () => false)));
    if (done.every(Boolean)) d.up = false;
  }

  // ----- the Grafana window: ours by its process -----
  private grafanaUp = false; private grafanaFails = 0;
  /** The browser process we started (0: none) and which Chrome windows are its own (true) or not (false); one that is not in here is unknown and never shown. */
  private browser = 0;
  private owners = new Map<number, boolean>();
  private get ours(): ReadonlySet<number> { return new Set([...this.owners].filter(([, own]) => own).map(([w]) => w)); }
  /** Until when a window that was opened may still appear; 0: none was. */
  private openUntil = 0;
  private get opening(): boolean { return this.now() < this.openUntil; }
  private openProblem = '';
  /** The window that appears while the opening runs is brought to the front, never a later one: a browser that ran already opens it behind. */
  private raiseNew = false;

  private browserIs(pid: number): void { if (pid !== this.browser) { this.browser = pid; this.owners.clear(); } }
  /** Down after two refusals in a row, or five silences: one can be a busy machine. */
  private async askGrafana(): Promise<void> {
    const up = await this.deps.grafana!.up(1500);
    if (up) { this.grafanaUp = true; this.grafanaFails = 0; } else if ((this.grafanaFails += up === false ? 1 : 0.4) >= 2) this.grafanaUp = false;
  }
  /** Asks the system which of the Chrome windows never seen before belong to our browser. No process is started while there is nothing new. */
  private async learnOwners(): Promise<void> {
    const pid = this.browser, fresh = this.winItems.filter((i) => isChrome(i) && !this.owners.has(i.value));
    if (!pid || !fresh.length) return;
    try {
      const own = await this.deps.grafana!.windowsOf(pid);
      if (pid === this.browser) for (const i of fresh) this.owners.set(i.value, own.includes(i.value));
    } catch { /* still unknown: not shown, asked again */ }
  }
  private raise(): Promise<boolean> { return this.browser ? this.deps.grafana!.front(this.browser).catch(() => false) : Promise.resolve(false); }

  /** Our window is in OBS's list, whatever its title. */
  private get windowThere(): boolean { return this.winItems.some((i) => isChrome(i) && this.owners.get(i.value)); }
  /** For a press of the key only: the window comes to the front, or is opened when there is none. Returns what the owner should know. */
  private async handGrafana(): Promise<string> {
    const g = this.deps.grafana;
    if (!g || !this.grafanaUp) return '';
    if (this.windowThere) return (await this.raise()) ? '' : 'the window did not come to the front: click the second Chrome icon in the Dock';
    if (this.opening) return '';
    this.openUntil = this.now() + OPENING_MS;
    this.openProblem = '';
    this.raiseNew = this.browser > 0;
    g.open(this.layout.grafana.url).then(() => { this.at.ps = 0; }, (e) => { this.openUntil = 0; this.raiseNew = false; this.openProblem = 'the window could not be opened: ' + (e as Error).message; });
    return '';
  }

  private deskInfo(d: Desk): State['code'] {
    const { why, matches } = d.seen;
    if (!this.layout.scenes.includes(d.scene)) return { state: 'missing', why: `the scene ${d.scene} is not in the layout`, matches };
    if (!this.obs || !d.seen.window) return { state: 'missing', why: this.obs ? why : 'OBS is not connected', matches };
    if (!d.seen.ok) return { state: 'hidden', why, matches };
    return { state: !d.up ? 'ready' : this.blackNow.has(d.scene) ? 'black' : 'live', why: '', matches };
  }
  private codeInfo(): State['code'] { return this.deskInfo(this.desk(CODE)); }
  private grafanaInfo(): State['grafana'] {
    const i = this.deskInfo(this.desk(GRAFANA));
    if (!this.obs || !this.layout.scenes.includes(GRAFANA) || i.state === 'live' || i.state === 'black') return i;
    if (!this.grafanaUp) return { state: 'down', why: 'Grafana does not answer (swarm obs up starts it)', matches: 0 };
    if (this.opening && (i.state !== 'ready' || this.onAir === GRAFANA)) return { state: 'opening', why: '', matches: i.matches };
    return i.state === 'missing' && this.openUntil ? { ...i, why: 'the window did not open: press the key again' } : i.state === 'missing' && this.openProblem ? { ...i, why: this.openProblem } : i;
  }
  private grafanaText(): string {
    const i = this.grafanaInfo();
    if (i.state === 'missing') return `missing  ${i.why}${/the Grafana window is not open/.test(i.why) ? ' (swarm stream grafana opens it)' : ''}`;
    return i.state === 'hidden' ? `HIDDEN   ${i.why}` : i.state === 'down' ? `DOWN     ${i.why}` : i.state === 'opening' ? 'opening  the window is on its way' : `${i.state.padEnd(8)} window found`;
  }
  private codeText(): string {
    const i = this.codeInfo();
    return (i.state === 'missing' ? `missing  ${i.why}` : i.state === 'hidden' ? `HIDDEN   ${i.why}` : `${i.state.padEnd(8)} window found`)
      + (i.matches > 1 ? `; ${i.matches} VS Code windows show the folder, the first found is used` : '');
  }

  private winSeen = new Map<number, number>();

  /** The window id of each feed, once that window has existed for settleMs; 0 until then. */
  private settled(w: number): number {
    if (!w) return 0;
    const first = this.winSeen.get(w) ?? this.now();
    this.winSeen.set(w, first);
    return this.now() - first >= (this.deps.settleMs ?? 3000) ? w : 0;
  }

  /** The connection on which a reconcile has succeeded. Until that is the present one, nobody knows what OBS shows: an earlier server may have left a desktop window up. */
  private reconciled: ObsWs | null = null;
  /** The game captures OBS already holds, from an earlier server: they show their windows, so these need no waiting time, and a capture that was replaced keeps its generation.
   *  Without this every start of the server removed all games and made them again. Not for the VS Code and Grafana windows, which get a new capture at each showing. */
  private adopt(names: string[]): void {
    const held = names.flatMap((n) => { const m = /^feed:(.+)@(\d+)(?:\.(\d+))?$/.exec(n); return m && !isDesk(m[1]) ? [{ name: m[1], win: Number(m[2]), gen: Number(m[3] ?? 0) }] : []; });
    for (const h of held) this.winSeen.set(h.win, -Infinity);
    const now = this.windows();
    for (const h of held) if (now[h.name] === h.win && h.gen > this.gen(h.name, h.win)) this.gens.set(h.name, { win: h.win, gen: h.gen });
  }

  private windows(): Record<string, number> {
    const ok = capturable(this.winItems);
    const ours = new Set(this.clientWins.map((w) => w.window).filter(Boolean));
    const out: Record<string, number> = {};
    for (const f of this.feeds()) {
      if (f.kind === 'agent') { const w = this.clientWins.find((x) => x.agent === f.name)?.window ?? 0; out[f.name] = this.settled(ok.has(w) ? w : 0); }
      else if (f.kind === 'owner') out[f.name] = this.ownerRunning ? this.settled(ownerWindow(this.winItems, ours)) : 0;
    }
    for (const d of this.desks) out[d.scene] = this.deskShown(d) ? this.settled(d.seen.window) : 0;
    return out;
  }

  private audioNames: string[] = [];
  /** An overlay page of this scene runs and asked for its state (control.ts). */
  pageSeen(scene: string): void { if (!this.pages.has(scene)) this.pages.set(scene, this.now()); }
  /** Every overlay page has had a second to draw. Until then the shared page of earlier versions stays, if OBS has it: no scene is without an overlay. */
  private pagesUp(): boolean { return pagesFor(this.layout.scenes).every((n) => this.now() - (this.pages.get(n) ?? Infinity) >= 1000); }
  private want(): Desired {
    return desiredState({ layout: this.layout, feeds: this.feeds(), canvas: this.canvas, windows: this.windows(), control: this.deps.control, rev: this.rev, holdOld: !this.pagesUp(), titleCrop: 28 / 748, audio: this.audioNames, note: { opening: 1, down: 2 }[this.grafanaInfo().state as string] ?? 0, gens: Object.fromEntries([...this.gens].filter(([n, g]) => g.win === this.windows()[n]).map(([n, g]) => [n, g.gen])) });
  }

  /** Reconciles OBS to the layout now. Rebuilds until the picture sizes of newly bound windows are known (the title bar crop). */
  reconcileNow(): Promise<{ passes: number; requests: number }> {
    const run = this.chain.then(() => this.reconcileOnce(), () => this.reconcileOnce());
    this.chain = run.catch(() => undefined); // one reconcile at a time: the loop and a command must not both remove the same input
    return run;
  }

  private async reconcileOnce(): Promise<{ passes: number; requests: number }> {
    const c = this.obs;
    if (!c) throw new Error('OBS is not connected');
    if (this.collection !== this.layout.collection) throw new Error(this.notOurs()); // never edit a collection that is not ours
    this.force = false;
    const r = await reconcile(c, (have) => {
      if (this.collection !== this.layout.collection) throw new Error(this.notOurs()); // changed while OBS answered
      if (this.reconciled !== c) this.adopt(Object.keys(have.inputs));
      this.audioNames = [MIC].filter((n) => have.inputs[n]);
      for (const d of this.desks) {
        const items = (have.scenes[d.scene] ?? []).filter((i) => i.source.startsWith(`feed:${d.scene}@`));
        d.items = items.map((i) => i.id);
        d.inputs = items.map((i) => i.source);
        const show = this.deskShown(d);
        if (show) d.used = true; else this.retire(d);
        d.up = items.some((i) => i.enabled) || (items.length > 0 && show); // what is sent next, in this same step
        d.hiding = d.up && !show;
        if (d.scene === GRAFANA && d.up && show) this.openUntil = 0;
      }
      return this.want();
    }, this.onAir);
    this.reconciled = c;
    this.lastKey = JSON.stringify(this.want());
    this.lastFull = this.now();
    this.lastError = ''; // OBS holds the layout: what went wrong before is over
    if (r.requests > 0 && this.settle < 5) { this.settle++; this.force = true; } else this.settle = 0;
    return r;
  }

  private async checkBlack(): Promise<void> {
    const c = this.obs;
    if (!c) return;
    if (this.off('blackOff') || this.off('quiet')) { this.black.clear(); this.blackNow.clear(); this.blackSince.clear(); return; } // an old black mark would keep the placeholder card over a feed nobody looks at
    const shown = new Set(tilesFor(this.onAir, this.feeds(), this.canvas, { focus: this.layout.focus, strip: this.layout.strip }).filter((t) => t.rect).map((t) => t.feed));
    const wins = this.windows();
    for (const d of this.desks) if (this.deskShown(d)) shown.add(d.scene); else shown.delete(d.scene);
    for (const f of [...this.feeds(), ...this.desks.map((d) => ({ name: d.scene, kind: 'code' }))]) {
      if (f.kind === 'browser') continue;
      const forget = () => { this.black.delete(f.name); this.blackNow.delete(f.name); this.blackSince.delete(f.name); };
      if (!shown.has(f.name) || !wins[f.name]) { forget(); this.bound.delete(f.name); continue; }
      if (this.bound.get(f.name) !== wins[f.name]) { forget(); this.bound.set(f.name, wins[f.name]); } // a new window: what was seen of the old one says nothing
      try {
        const r = await c.request('GetSourceScreenshot', { sourceName: this.inputOf(f.name), imageFormat: 'png', imageWidth: 64, imageHeight: 36 }, 2000);
        const dark = isBlack(decodePng(dataUriBytes(r.imageData)));
        const n = dark ? (this.black.get(f.name) ?? 0) + 1 : 0;
        this.black.set(f.name, n);
        if (n >= 2) this.blackNow.add(f.name); else this.blackNow.delete(f.name);
        if (!dark) this.blackSince.delete(f.name);
        else if (!this.blackSince.has(f.name)) this.blackSince.set(f.name, this.now());
        else if (this.deps.autoHeal !== false && (this.heals.get(f.name)?.win !== wins[f.name] || this.heals.get(f.name)!.count < 5) && this.now() - this.blackSince.get(f.name)! >= (this.deps.healAfterMs ?? 8000)) await this.heal(f.name, wins[f.name]);
      } catch { /* not readable now */ }
    }
  }

  /** Recreates the capture of a feed that stays black while its client has a window. The tile shows the placeholder card meanwhile (state black). */
  private async heal(name: string, win: number): Promise<void> {
    const t = this.now();
    let h = this.heals.get(name);
    if (!h || h.win !== win) { h = { win, count: 0, last: 0 }; this.heals.set(name, h); }
    if (h.count > 0 && t - h.last < (this.deps.healBackoffMs ?? 10_000)) return;
    h.count++; h.last = t;
    this.blackSince.delete(name); // the black mark stays until a lit frame is seen: the placeholder card covers the tile during the restart
    (this.deps.log ?? ((l) => console.error(l)))(`stream: feed ${name} black for over ${Math.round((this.deps.healAfterMs ?? 8000) / 1000)} s with window ${win}: replacing its capture with a fresh one (${h.count})`);
    this.gens.set(name, { win, gen: (this.gens.get(name)?.win === win ? this.gens.get(name)!.gen : 0) + 1 });
    await this.reconcileNow();
  }

  /** Per feed: how many times the capture of its current window was replaced by a fresh input. */
  private gens = new Map<string, { win: number; gen: number }>();
  private gen(name: string, win: number): number { const g = this.gens.get(name); return g && g.win === win ? g.gen : 0; }
  /** The OBS input that shows this feed now. */
  private inputOf(name: string): string { const w = this.windows()[name] ?? 0; return feedInput(name, w, this.gen(name, w)); }

  // ----- state -----
  private feedInfos(): FeedInfo[] {
    const wins = this.windows();
    const agents = this.feeds().filter((f) => f.kind === 'agent').map((f) => f.name);
    return this.feeds().map((f) => {
      const window = wins[f.name] ?? 0;
      const state: FeedState = f.kind === 'browser' ? 'live' : !window ? 'down' : this.blackNow.has(f.name) ? 'black' : 'live';
      const line = f.kind === 'agent' ? agentLine(this.session.session, f.name, this.goals[f.name]) : f.kind === 'owner' ? '' : '';
      return { name: f.name, kind: f.kind, label: f.label, line, window, state, slot: f.kind === 'agent' ? agents.indexOf(f.name) + 1 : null };
    });
  }

  state(): State {
    const feeds = this.feedInfos();
    const agents = feeds.filter((f) => f.kind === 'agent').map((f) => f.name);
    const deskFeed = (d: Desk): FeedInfo => { const { state } = this.deskInfo(d); return { name: d.scene, kind: 'code', label: DESK_SCENES[d.scene].label, line: '', window: d.seen.window, state: state === 'black' || state === 'live' ? state : 'down', slot: null }; };
    const base = { canvas: this.canvas, labels: this.layout.labels, labelScale: this.layout.labelScale, labelOpacity: this.layout.labelOpacity };
    const tiles = (scene: string, focus: string, top = 0): SceneOverlay['tiles'] => tilesFor(scene, this.feeds(), this.canvas, { focus, strip: this.layout.strip })
      .filter((t) => t.rect).map((t) => { const f = isDesk(t.feed) ? deskFeed(this.desk(t.feed)) : feeds.find((x) => x.name === t.feed)!; return { feed: f.name, label: displayLabel(this.layout, f, this.session.session?.owners?.[0]), line: f.line, state: f.state, kind: f.kind, rect: { ...t.rect!, y: t.rect!.y + top }, ...this.cardOf(scene, f, focus) }; });
    const overlays = Object.fromEntries(this.layout.scenes.filter(hasOverlay).map((scene): [string, SceneOverlay] => [scene, {
      ...base, cover: !!SCENE_OVERLAYS[scene].guarded && (!this.obs || this.reconciled !== this.obs || this.deskWrong(scene)),
      ...(byFocus(scene)
        ? { height: this.canvas.h * framesOf(scene), tiles: frameFeeds(this.feeds()).flatMap((g, i) => tiles(scene, g.name, i * this.canvas.h)) }
        : { tiles: tiles(scene, this.layout.focus) }),
    }]));
    return {
      serving: true,
      obs: { connected: !!this.obs && !this.obs.closed, ...(this.version ? { version: this.version } : {}), ...(this.profile ? { profile: this.profile } : {}), ...(this.collection ? { collection: this.collection } : {}), canvas: this.canvas, ...(this.onAir ? { onAir: this.onAir } : {}), ...(this.live ? { live: this.live } : {}), ...(this.warn || this.layoutError || this.lastError ? { warn: this.warn || this.layoutError || this.lastError } : {}) },
      layout: { focus: focusFeed(this.feeds(), this.layout.focus)?.name ?? this.layout.focus, strip: this.layout.strip, labels: this.layout.labels, owner: this.layout.owner.enabled, follow: this.layout.agents.follow },
      code: this.codeInfo(), grafana: this.grafanaInfo(), scenes: this.layout.scenes, feeds, slots: [0, 1, 2, 3].map((i) => agents[i] ?? null),
      overlays, overlay: byFocus(this.onAir) && overlays[this.onAir] ? { ...base, cover: false, tiles: tiles(this.onAir, this.layout.focus) } : overlays[this.onAir] ?? { ...base, cover: false, tiles: [] },
    };
  }

  /** OBS may show the desktop window of this scene although it may not be seen. */
  private deskWrong(scene: string): boolean { const d = this.desk(scene); return d.up && (d.hiding || !this.titleFine(d)); }

  /** What a tile carries in this scene (SCENE_OVERLAYS). */
  private cardOf(scene: string, f: FeedInfo, focus: string): Partial<SceneOverlay['tiles'][number]> {
    const agents = SCENE_OVERLAYS[scene].agents, large = agents === 'large';
    if (f.kind !== 'agent') return large || (f.kind === 'code' && !f.label) ? { info: 'none' } : {};
    if (agents === 'none' || (large && f.name !== focusFeed(this.feeds(), focus)?.name)) return { info: 'none' };
    return { info: large ? 'large' : 'card', line: f.line.replace(/^playing: /, ''), where: this.wheres[f.name] ?? '', ...(large && this.whys[f.name] ? { why: this.whys[f.name] } : {}) };
  }

  private push(): void {
    const s = this.state();
    const j = JSON.stringify(s);
    if (j === this.lastJson) return;
    this.lastJson = j;
    for (const l of this.listeners) l(s);
  }

  // ----- commands -----
  private need(): ObsWs { if (!this.obs || this.obs.closed) throw new Error('OBS is not connected (start OBS; this server reconnects by itself)'); return this.obs; }

  async run(cmd: Command): Promise<CommandResult> {
    try {
      const r = await this.exec(cmd);
      this.push();
      return r;
    } catch (e) { return { ok: false, message: (e as Error).message }; }
  }

  /** ready: run when the windows were read and before the scene is prepared. */
  private async toScene(name: string, ready?: () => Promise<void>): Promise<void> {
    const c = this.need();
    if (!this.layout.scenes.includes(name)) throw new Error(`the scene ${name} is not in the layout`);
    if (!isDesk(name) || this.onAir === name) {
      await ready?.();
      if (this.force) await this.reconcileNow();
      await c.request('SetCurrentProgramScene', { sceneName: name });
      this.onAir = name;
      await this.hideWrong();
      return;
    }
    // Code, Grafana: the title is read twice now, not taken from the slow loop; then the window (or its card) is ready before the scene goes on air
    this.goingTo = name;
    this.distrust();
    try {
      if (this.collection === this.layout.collection) for (let i = 0; i < 3 && this.desk(name).good < 2; i++) { if (i) await new Promise((r) => setTimeout(r, 120)); await this.readWindows(); }
      await ready?.();
      await this.reconcileNow();
      await c.request('SetCurrentProgramScene', { sceneName: name });
      this.onAir = name;
    } finally {
      this.goingTo = '';
      await this.hideWrong();
    }
  }

  /** The Grafana key: the scene goes on air with the window, or with its card while the window opens; the window comes to the front for the owner's mouse. */
  private async toGrafana(): Promise<CommandResult> {
    this.need();
    if (this.collection !== this.layout.collection) return { ok: false, message: this.notOurs() };
    const up = await this.deps.grafana?.up(300);
    if (up !== null && up !== undefined) { this.grafanaUp = up; this.grafanaFails = up ? 0 : 2; } // no answer in time: what is known stays
    let hand: Promise<string> = Promise.resolve('');
    await this.toScene(GRAFANA, async () => {
      if (!this.windowThere) await Promise.race([this.learnOwners(), new Promise((r) => setTimeout(r, 400))]); // it may be there and not known yet
      hand = this.handGrafana();
    });
    const note = await Promise.race([hand, new Promise<string>((r) => setTimeout(() => r(''), 2500))]);
    return { ok: true, message: `on air: ${GRAFANA}  (${this.grafanaText().replace(/ +/g, ' ')}${this.desk(GRAFANA).up ? '' : '; the card is shown'})${note ? '\n' + note : ''}` };
  }

  private async exec({ cmd, arg }: Command): Promise<CommandResult> {
    const L = this.layout;
    if (cmd === 'grafana') return this.toGrafana();
    if (cmd in SCENE_OF) { await this.toScene(SCENE_OF[cmd]); return { ok: true, message: `on air: ${SCENE_OF[cmd]}${cmd === 'code' ? `  (${this.codeText().replace(/ +/g, ' ')}${this.desk(CODE).up ? '' : '; the card is shown'})` : ''}` }; }
    if (cmd === 'status') return { ok: true, message: this.statusText(), data: this.state() };
    if (cmd === 'check') return this.check();
    if (cmd === 'apply') {
      const c = this.need();
      if (this.collection !== L.collection) return { ok: false, message: this.notOurs() };
      const r = await this.reconcileNow();
      this.settle = 0; this.force = false;
      return { ok: true, message: r.requests ? `applied: ${r.requests} OBS request(s) in ${r.passes} round(s)` : 'OBS already matches the layout (nothing changed)' };
    }
    if (cmd === 'focus') {
      const feeds = this.feeds();
      if (!feeds.length) throw new Error('there is nothing to focus: no game feed');
      const cur = focusFeed(feeds, L.focus)!.name;
      const target = arg === 'next' ? stepFocus(feeds, cur, 1)! : arg === 'prev' ? stepFocus(feeds, cur, -1)! : arg!;
      if (target === 'owner' && !L.owner.enabled) throw new Error('the owner feed is off in the layout');
      if (!feeds.some((f) => f.name === target)) throw new Error(`no feed named ${target} (have: ${feeds.map((f) => f.name).join(', ')})`);
      this.saveLayout({ ...L, focus: target });
      await this.reconcileNow();
      await this.toScene('Focus');
      return { ok: true, message: `focus: ${target}` };
    }
    if (cmd === 'strip' || cmd === 'labels') {
      const cur = cmd === 'strip' ? L.strip : L.labels;
      const next = arg === 'toggle' ? !cur : arg === 'on';
      this.saveLayout({ ...L, [cmd]: next });
      if (cmd === 'strip' && this.obs) await this.reconcileNow();
      return { ok: true, message: `${cmd} ${next ? 'on' : 'off'}` };
    }
    if (cmd === 'add') {
      const a = arg!;
      if (this.feeds().some((f) => f.name === a)) return { ok: true, message: `${a} is already shown` };
      if (this.feeds().filter((f) => f.kind === 'agent').length >= MAX_AGENTS) throw new Error(`at most ${MAX_AGENTS} agents are shown: remove one first`);
      this.saveLayout({ ...L, agents: { ...L.agents, names: [...L.agents.names.filter((n) => n !== a), a], hidden: L.agents.hidden.filter((n) => n !== a) } });
      if (this.obs) await this.reconcileNow();
      return { ok: true, message: `added ${a}${this.windows()[a] ? '' : ' (its game window is not there yet: a placeholder shows until it is)'}` };
    }
    if (cmd === 'rebind') {
      const a = this.feeds().some((f) => f.name === arg) ? arg! : this.desks.find((d) => d.scene.toLowerCase() === arg)?.scene ?? arg!;
      if (!isDesk(a) && !this.feeds().some((f) => f.kind !== 'browser' && f.name === a)) return { ok: false, message: `${a} is not a game feed that is shown` };
      if (!this.windows()[a]) return { ok: false, message: `${a} has no game window yet (the placeholder shows; try again when it is there)` };
      this.need();
      this.black.delete(a); this.blackNow.delete(a); this.blackSince.delete(a);
      const w = this.windows()[a];
      this.gens.set(a, { win: w, gen: this.gen(a, w) + 1 });
      await this.reconcileNow();
      return { ok: true, message: `replaced the capture of ${a} with a fresh one` };
    }
    if (cmd === 'remove') {
      const a = arg!;
      const shown = this.feeds().some((f) => f.kind === 'agent' && f.name === a);
      if (!shown) return { ok: true, message: `${a} is not shown (already removed)` };
      const inSession = this.session.agents.includes(a) && !!L.agents.follow;
      this.saveLayout({ ...L, focus: L.focus === a ? 'owner' : L.focus, agents: { ...L.agents, names: L.agents.names.filter((n) => n !== a), hidden: inSession ? [...new Set([...L.agents.hidden, a])] : L.agents.hidden } });
      if (this.obs) await this.reconcileNow();
      return { ok: true, message: `removed ${a}` };
    }
    throw new Error('unknown command');
  }

  private healNote(name: string): string {
    const h = this.heals.get(name);
    return h && h.count ? `  (capture restarted ${h.count} time${h.count > 1 ? 's' : ''} for window ${h.win}, last ${Math.round((this.now() - h.last) / 1000)} s ago)` : '';
  }

  private statusText(): string {
    const s = this.state();
    const lines = [`OBS ${s.obs.connected ? `${this.version}, profile ${s.obs.profile}, collection ${s.obs.collection}, canvas ${s.obs.canvas?.w}x${s.obs.canvas?.h}, on air: ${s.obs.onAir ?? '?'}` : 'not connected'}${s.obs.live ? `  LIVE OUTPUT: ${s.obs.live}` : ''}`];
    if (this.layoutNote) lines.push('note     ' + this.layoutNote);
    lines.push(`layout   focus ${s.layout.focus}, strip ${s.layout.strip ? 'on' : 'off'}, labels ${s.layout.labels ? 'on' : 'off'}, follows play session ${s.layout.follow ?? '(none)'}`);
    for (const f of s.feeds) lines.push(`feed     ${f.name.padEnd(8)} ${f.state.padEnd(6)} ${f.kind === 'agent' ? 'slot ' + f.slot + '  ' : ''}${f.line}${this.healNote(f.name)}`);
    if (this.off('blackOff')) lines.push('black check  OFF (runtime/stream/black-check-off exists)');
    if (this.off('windowListOff')) lines.push('window list  OFF (runtime/stream/window-list-off exists)');
    if (this.off('readsOff')) lines.push('reads        OFF (runtime/stream/reads-off exists)');
    if (this.off('quiet')) lines.push('quiet        ON: no periodic request to OBS (runtime/stream/quiet exists)');
    lines.push('code     ' + this.codeText());
    lines.push('grafana  ' + this.grafanaText());
    if (s.obs.warn) lines.push('note     ' + s.obs.warn);
    return lines.join('\n');
  }

  /** The page of the Board scene: its picture in OBS, and for our own page whether its news arrive (without them it is drawn too: it says that it waits). */
  private async boardLine(c: ObsWs): Promise<string> {
    if (!this.layout.scenes.includes('Board')) return 'board    not in the layout';
    const [seen, lack] = await Promise.all([this.boardPicture(c), this.layout.board.url ? '' : this.boardLack()]);
    return 'board    ' + (!lack ? seen : seen === 'drawn' ? `NO NEWS: the page is drawn, but ${lack}` : `${seen}. Also, ${lack}`);
  }

  /** Why our own page gets no news, or ''. */
  private async boardLack(): Promise<string> {
    const server = this.deps.boardServer ?? TILE_SERVER;
    try {
      const r = await fetch(server + '/board.json', { signal: AbortSignal.timeout(2500) });
      await r.body?.cancel();
      if (r.status === 200) return '';
      return `the tile server (${server}) answers ${r.status} for the board's news. ${r.status === 404 ? 'It runs older code: restart the tile server' : 'Look at its log'}`;
    } catch (e) { return `the tile server (${server}) ${(e as Error).name === 'TimeoutError' ? 'gave no answer within 2.5 s' : 'cannot be reached'}. Restart the tile server`; }
  }

  /** Drawn, or blank. It is painted while a scene of ours is on air (parked outside the canvas), so blank means that it does not work. */
  private async boardPicture(c: ObsWs): Promise<string> {
    const own = !this.layout.board.url;
    if (!this.layout.scenes.includes(this.onAir)) return `not known: OBS paints it only while a scene of ours is on air (now ${this.onAir || 'unknown'})`;
    try {
      const r = await c.request('GetSourceScreenshot', { sourceName: BOARD, imageFormat: 'png', imageWidth: 480, imageHeight: 270 }, 3000);
      return isFlat(decodePng(dataUriBytes(r.imageData))) ? `BLANK: the page ${own ? 'of this server' : this.layout.board.url} shows nothing in OBS. ${own ? 'Restart this control server: OBS then loads the page again' : 'Look whether its server answers, or set board.url to "" in the layout file for our own page'}` : 'drawn';
    } catch (e) { return `not known: no picture of ${BOARD} (${(e as Error).message})`; }
  }

  /** The microphone: present, muted or not, and whether a level was seen within 2 s. */
  private async micLine(): Promise<string> {
    const hint = 'check the macOS microphone permission for OBS (System Settings, Privacy and Security, Microphone) and the device\'s own mute';
    if (!this.deps.audioCheck) return 'mic      not checked';
    try {
      const m = (await this.deps.audioCheck()).find((r) => r.input === MIC);
      if (!m?.exists) return `mic      ${MIC} missing (swarm stream audio)`;
      const seen = m.peakDb !== null && m.peakDb !== undefined && m.peakDb > -90;
      return `mic      ${MIC} present, ${m.muted ? 'MUTED in OBS' : 'not muted'}, level ${seen ? 'seen (' + m.peakDb + ' dB)' : m.peakDb === null ? 'no meter events within 2 s' : 'none within 2 s (silence)'}${seen && !m.muted ? '' : ': ' + hint}`;
    } catch (e) { return `mic      not checked: ${(e as Error).message}`; }
  }

  private async check(): Promise<CommandResult> {
    const c = this.need();
    this.at.black = 0;
    await this.checkBlack();
    const lines = [this.statusText(), ''];
    for (const cw of this.clientWins) lines.push(`client   ${cw.agent.padEnd(8)} ${cw.running ? 'running' : 'stopped'}  profile ${cw.profile ?? '?'}  ${cw.window ? 'window ' + cw.window : 'no window'}  ${cw.running && (cw.profile === 'background' || !cw.window) ? 'NOT capturable (background profile hides the window)' : cw.running ? 'capturable' : ''}`);
    lines.push(`game     owner's own game ${this.ownerRunning ? 'running' : 'not running'}`);
    const inputs = ((await c.request('GetInputList')).inputs as { inputName: string }[]).map((i) => i.inputName);
    const all = (await c.request('GetInputList')).inputs as { inputName: string; inputKind: string }[];
    const withSettings = await Promise.all(all.filter((i) => /audio|capture/.test(i.inputKind)).map(async (i) => ({ name: i.inputName, kind: i.inputKind, settings: (await c.request('GetInputSettings', { inputName: i.inputName }).catch(() => ({ inputSettings: {} }))).inputSettings as Record<string, unknown> })));
    const special = (await c.request('GetSpecialInputs').catch(() => ({}))) as Record<string, string | null>;
    for (const a of audioSources(withSettings)) lines.push(`audio    ${a.name.padEnd(18)} ${a.kind.padEnd(24)} ${a.global ? 'GLOBAL: remove it (swarm stream setup does)' : a.scope}`);
    for (const [k, v] of Object.entries(special)) if (v) lines.push(`audio    ${v.padEnd(18)} special input ${k} GLOBAL: set Desktop Audio to disabled in the Factorio Swarm profile (swarm stream setup does)`);
    lines.push(`audio    ${MIC} ${inputs.includes(MIC) ? 'present' : 'missing (swarm stream audio)'}; owner game sound: with the window capture of ${this.inputOf('owner')} (window ${this.windows().owner || 'none'})`);
    for (const d of this.desks.filter((x) => x.up)) lines.push(`audio    ${DESK_SCENES[d.scene].label || d.scene} window ${await c.request('GetInputMute', { inputName: this.inputOf(d.scene) }).then((r) => (r.inputMuted ? 'muted' : `NOT MUTED: swarm stream rebind ${d.scene.toLowerCase()}`), () => 'not known')}`);
    const crashes = crashReportsSince(this.started);
    lines.push(crashes.length ? `crash    OBS crashed since this server started: ${crashes.join(', ')}` : 'crash    no OBS crash report since this server started');
    const incomplete = this.deps.profileComplete?.() === false;
    lines.push(`profile  ${incomplete ? 'Factorio Swarm profile is INCOMPLETE (a setup failed half way): run swarm stream setup again, from the profile you want copied' : PROFILE === this.profile ? 'Factorio Swarm' : `${this.profile} (swarm stream setup makes the Factorio Swarm profile)`}`);
    lines.push(await this.boardLine(c));
    lines.push(await this.micLine());
    return { ok: true, message: lines.join('\n'), data: this.state() };
  }
}
