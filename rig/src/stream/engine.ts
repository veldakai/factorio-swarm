// The stream engine: keeps OBS equal to the layout while the stream runs, and runs the live commands. One OBS connection
// (reconnected when OBS restarts), a one-second loop that follows the layout file, the play session and the games' windows,
// and a state that the control server pushes to the overlay page and the Stream Deck. Every OBS write is a reconcile (plan.ts).
import fs from 'node:fs';
import { ObsWs } from './obsws.ts';
import { DEFAULT_LAYOUT, displayLabel, feedsOf, focusFeed, layoutText, parseLayout, stepFocus, tilesFor, MAX_AGENTS, type Canvas, type Feed, type Layout } from './layout.ts';
import { desiredState, feedInput, reconcile, WINDOWS, type Desired } from './plan.ts';
import { agentLine, capturable, ownerGameRunning, ownerWindow, type ClientWindow, type PlaySession, type WindowItem } from './feeds.ts';
import { decodePng, dataUriBytes, isBlack } from './png.ts';
import { anyOutput, outputsActive, PROFILE, MIC, type AudioReport } from './setup.ts';
import { audioSources } from './guard.ts';
import { crashReportsSince } from './crashes.ts';
import type { Command, CommandResult, Engine } from './control.ts';

export type FeedState = 'live' | 'down' | 'black';
export type FeedInfo = { name: string; kind: string; label: string; line: string; window: number; state: FeedState; slot: number | null };
export type State = {
  serving: true;
  obs: { connected: boolean; version?: string; profile?: string; collection?: string; canvas?: Canvas; onAir?: string; live?: string; warn?: string };
  layout: { focus: string; strip: boolean; labels: boolean; owner: boolean; follow: string | null };
  scenes: string[]; feeds: FeedInfo[]; slots: (string | null)[]; error?: string;
  overlay: { canvas: Canvas; labels: boolean; labelScale: number; labelOpacity: number; tiles: { feed: string; label: string; line: string; state: FeedState; kind: string; rect: { x: number; y: number; w: number; h: number } }[] };
};

export type EngineDeps = {
  layoutPath: string; connect: () => Promise<ObsWs>; clients: () => Promise<ClientWindow[]>; ps: () => Promise<string>;
  play: (name: string | null) => PlaySession; goal: (agent: string, sinceMs: number) => string | undefined;
  control: string; now?: () => number; tickMs?: number;
  /** Reads the microphone's level from a second OBS connection (check only). */
  audioCheck?: () => Promise<AudioReport[]>;
  /** How long a game window must have existed before its capture is made (a capture bound to a window that was just made stays black). Default 12000. */
  settleMs?: number;
  /** Restart a capture that stays black (its window setting goes to another window and back; the input is never removed). Default true. */
  autoHeal?: boolean;
  /** How long the capture stays on the other window during a restart. Default 1500. */
  kickDwellMs?: number;
  /** How often the feeds' pictures are looked at. Default 4000. */
  blackEveryMs?: number;
  /** How long a feed must stay black, while its client has a capturable window, before its capture is recreated. Default 8000. */
  healAfterMs?: number;
  /** Wait before the next heal of the same window: this times the number of heals so far. Default 15000. */
  healBackoffMs?: number;
  /** Where heals are logged. Default: one line on stderr. */
  log?: (line: string) => void;
  /** Whether the Factorio Swarm profile folder is complete (check only). */
  profileComplete?: () => boolean;
};

const SCENE_OF: Record<string, string> = { overview: 'Overview', grid: 'Grid', board: 'Board', starting: 'Starting soon', brb: 'Be right back' };
const CANVAS: Canvas = { w: 1920, h: 1080 };

export class StreamEngine implements Engine {
  layout: Layout = DEFAULT_LAYOUT;
  private deps: EngineDeps;
  private obs: ObsWs | null = null;
  private listeners = new Set<(s: unknown) => void>();
  private timer: ReturnType<typeof setInterval> | undefined;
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
  private black = new Map<string, number>();
  private blackNow = new Set<string>();
  private blackSince = new Map<string, number>();
  private layoutNote: string | undefined;
  private bound = new Map<string, number>();
  /** Per feed: the window the heals were counted for, how many, and when the last one was. At most 3 per window. */
  private heals = new Map<string, { win: number; count: number; last: number }>();
  /** Changes with every start of this server: the overlay page's address changes, so OBS loads it again (a page that was loaded while an older server was gone stays empty). */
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
    void this.tick();
  }
  stop(): void { if (this.timer) clearInterval(this.timer); this.obs?.close(); this.obs = null; }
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
      if (this.due('ps', 3000)) this.ownerRunning = ownerGameRunning(await this.deps.ps());
      if (this.due('goal', 3000)) {
        const since = this.session.session ? Date.parse(this.session.session.startedAt) : 0;
        for (const a of this.session.agents) this.goals[a] = this.deps.goal(a, since);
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
      c.onClosed(() => { if (this.obs === c) { this.obs = null; this.warn = 'OBS closed the connection; reconnecting'; this.push(); } });
      c.onEvent((e) => {
        if (e.eventType === 'CurrentProgramSceneChanged') { this.onAir = e.eventData?.sceneName ?? this.onAir; this.push(); }
        else if (e.eventType === 'CurrentSceneCollectionChanged' || e.eventType === 'CurrentProfileChanged') { this.force = true; this.at.video = 0; }
      });
      this.obs = c;
      this.version = (await c.request('GetVersion')).obsVersion;
      this.warn = '';
      this.force = true;
      this.at.video = 0;
      this.lastError = '';
      try { this.collection = await this.attachCollection(c); } catch (e) { this.warn = (e as Error).message; }
    } catch (e) { this.lastError = (e as Error).message; this.obs = null; } finally { this.connecting = false; }
  }

  /** The collection OBS is on now. */
  private async attachCollection(c: ObsWs): Promise<string> {
    return (await c.request('GetSceneCollectionList')).currentSceneCollectionName as string; // never switched from here: stream obs or stream setup does that
  }

  private async sync(): Promise<void> {
    const c = this.obs!;
    if (this.due('video', 4000)) {
      const v = await c.request('GetVideoSettings');
      const next = { w: v.baseWidth, h: v.baseHeight };
      if (next.w !== this.canvas.w || next.h !== this.canvas.h) { this.canvas = next; this.force = true; }
      this.profile = (await c.request('GetProfileList')).currentProfileName;
      const col = (await c.request('GetSceneCollectionList')).currentSceneCollectionName as string;
      if (col !== this.collection) { this.collection = col; this.force = true; }
      this.live = anyOutput(await outputsActive(c)) ?? '';
      this.warn = col !== this.layout.collection ? `OBS is on the scene collection ${col}: run swarm stream obs (OBS not running) or swarm stream setup (one switch to ours)` : '';
    }
    if (!this.onAir) this.onAir = (await c.request('GetCurrentProgramScene')).currentProgramSceneName;
    if (this.collection !== this.layout.collection) return; // never edit a collection that is not ours
    if (this.due('windows', 1500)) {
      try { this.winItems = ((await c.request('GetInputPropertiesListPropertyItems', { inputName: WINDOWS, propertyName: 'window' })).propertyItems as { itemName: string; itemValue: number }[]).map((i) => ({ name: i.itemName, value: i.itemValue })); } catch { /* the input is not made yet */ }
    }
    const key = JSON.stringify(this.want());
    if (this.force || key !== this.lastKey || this.now() - this.lastFull > 10_000) {
      await this.reconcileNow();
    }
    if (this.due('black', this.deps.blackEveryMs ?? 4000)) await this.checkBlack();
  }

  private winSeen = new Map<number, number>();

  /** The window id of each feed, once that window has existed for settleMs; 0 until then. */
  private settled(w: number): number {
    if (!w) return 0;
    const first = this.winSeen.get(w) ?? this.now();
    this.winSeen.set(w, first);
    return this.now() - first >= (this.deps.settleMs ?? 3000) ? w : 0;
  }

  private windows(): Record<string, number> {
    const ok = capturable(this.winItems);
    const ours = new Set(this.clientWins.map((w) => w.window).filter(Boolean));
    const out: Record<string, number> = {};
    for (const f of this.feeds()) {
      if (f.kind === 'agent') { const w = this.clientWins.find((x) => x.agent === f.name)?.window ?? 0; out[f.name] = this.settled(ok.has(w) ? w : 0); }
      else if (f.kind === 'owner') out[f.name] = this.ownerRunning ? this.settled(ownerWindow(this.winItems, ours)) : 0;
    }
    return out;
  }

  private audioNames: string[] = [];
  private want(): Desired {
    return desiredState({ layout: this.layout, feeds: this.feeds(), canvas: this.canvas, windows: this.windows(), control: this.deps.control, rev: this.rev, titleCrop: 28 / 748, audio: this.audioNames, gens: Object.fromEntries([...this.gens].filter(([n, g]) => g.win === this.windows()[n]).map(([n, g]) => [n, g.gen])) });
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
    this.force = false;
    const r = await reconcile(c, (have) => { this.audioNames = [MIC].filter((n) => have.inputs[n]); return this.want(); }, this.onAir);
    this.lastKey = JSON.stringify(this.want());
    this.lastFull = this.now();
    if (r.requests > 0 && this.settle < 5) { this.settle++; this.force = true; } else this.settle = 0;
    return r;
  }

  private async checkBlack(): Promise<void> {
    const c = this.obs;
    if (!c) return;
    const shown = new Set(tilesFor(this.onAir, this.feeds(), this.canvas, { focus: this.layout.focus, strip: this.layout.strip }).filter((t) => t.rect).map((t) => t.feed));
    const wins = this.windows();
    for (const f of this.feeds()) {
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

  /** Restarts one capture without removing it. OBS's screen capture restarts when its window setting changes, so the setting goes to
   *  another known window and back. Measured 2026-12-20: this brings a black capture back within a second, while removing and
   *  recreating an input of the same name leaves a dead source that stays black and cannot be added to a scene. */
  private kick(name: string, win: number): Promise<boolean> {
    const go = async (): Promise<boolean> => {
      const o = this.obs;
      if (!o) return false;
      const other = Object.values(this.windows()).find((w) => w && w !== win); // another game feed only: never some other window of the desktop
      if (!other) return false;
      await o.request('SetInputSettings', { inputName: this.inputOf(name), inputSettings: { window: other }, overlay: true });
      await new Promise((r) => setTimeout(r, this.deps.kickDwellMs ?? 1500));
      await o.request('SetInputSettings', { inputName: this.inputOf(name), inputSettings: { window: win }, overlay: true });
      return true;
    };
    const run = this.chain.then(go, go);
    this.chain = run.then(() => undefined, () => undefined);
    return run;
  }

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
    const tiles = tilesFor(this.onAir, this.feeds(), this.canvas, { focus: this.layout.focus, strip: this.layout.strip })
      .filter((t) => t.rect).map((t) => { const f = feeds.find((x) => x.name === t.feed)!; return { feed: f.name, label: displayLabel(this.layout, f, this.session.session?.owners?.[0]), line: f.line, state: f.state, kind: f.kind, rect: t.rect! }; });
    return {
      serving: true,
      obs: { connected: !!this.obs && !this.obs.closed, ...(this.version ? { version: this.version } : {}), ...(this.profile ? { profile: this.profile } : {}), ...(this.collection ? { collection: this.collection } : {}), canvas: this.canvas, ...(this.onAir ? { onAir: this.onAir } : {}), ...(this.live ? { live: this.live } : {}), ...(this.warn || this.layoutError || this.lastError ? { warn: this.warn || this.layoutError || this.lastError } : {}) },
      layout: { focus: focusFeed(this.feeds(), this.layout.focus)?.name ?? this.layout.focus, strip: this.layout.strip, labels: this.layout.labels, owner: this.layout.owner.enabled, follow: this.layout.agents.follow },
      scenes: this.layout.scenes, feeds, slots: [0, 1, 2, 3].map((i) => agents[i] ?? null),
      overlay: { canvas: this.canvas, labels: this.layout.labels, labelScale: this.layout.labelScale, labelOpacity: this.layout.labelOpacity, tiles },
    };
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

  private async toScene(name: string): Promise<void> {
    const c = this.need();
    if (!this.layout.scenes.includes(name)) throw new Error(`the scene ${name} is not in the layout`);
    if (this.force) await this.reconcileNow();
    await c.request('SetCurrentProgramScene', { sceneName: name });
    this.onAir = name;
  }

  private async exec({ cmd, arg }: Command): Promise<CommandResult> {
    const L = this.layout;
    if (cmd in SCENE_OF) { await this.toScene(SCENE_OF[cmd]); return { ok: true, message: `on air: ${SCENE_OF[cmd]}` }; }
    if (cmd === 'status') return { ok: true, message: this.statusText(), data: this.state() };
    if (cmd === 'check') return this.check();
    if (cmd === 'apply') {
      const c = this.need();
      if (this.collection !== L.collection) return { ok: false, message: `OBS is on the scene collection ${this.collection}, not ${L.collection}: run swarm stream obs (OBS not running) or swarm stream setup (one switch to ours)` };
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
      const a = arg!;
      if (!this.feeds().some((f) => f.kind !== 'browser' && f.name === a)) return { ok: false, message: `${a} is not a game feed that is shown` };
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
    if (s.obs.warn) lines.push('note     ' + s.obs.warn);
    return lines.join('\n');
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
    const crashes = crashReportsSince(this.started);
    lines.push(crashes.length ? `crash    OBS crashed since this server started: ${crashes.join(', ')}` : 'crash    no OBS crash report since this server started');
    const incomplete = this.deps.profileComplete?.() === false;
    lines.push(`profile  ${incomplete ? 'Factorio Swarm profile is INCOMPLETE (a setup failed half way): run swarm stream setup again, from the profile you want copied' : PROFILE === this.profile ? 'Factorio Swarm' : `${this.profile} (swarm stream setup makes the Factorio Swarm profile)`}`);
    lines.push(await this.micLine());
    return { ok: true, message: lines.join('\n'), data: this.state() };
  }
}
