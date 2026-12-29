// swarm stream: serve the control server and engine, and the commands that talk to it (docs/streaming.md).
import fs from 'node:fs';
import path from 'node:path';
import { flag, parseArgs } from '../proc.ts';
import { allClientWindows, controlFile, ensureDir, goalOf, whereNow, whyNow, layoutFile, playAgents, psList, streamDir } from './feeds.ts';
import { DEFAULT_PORT, parseCommand, startControl, type CommandResult } from './control.ts';
import { StreamEngine } from './engine.ts';
import { grafanaHands } from './grafana.ts';
import { DEFAULT_LAYOUT, layoutText, parseLayout } from './layout.ts';
import { ObsWs, obsConnection } from './obsws.ts';
import { obsRunning, startObs } from './launch.ts';
import { RESOLUTIONS, audioCheck, copyAudio, ensureCollection, ensureProfile, lastUsedCollection, notOurs, profileComplete, readAudioDefs, removeGlobalAudio, requireQuiet, setResolution, PROFILE } from './setup.ts';

export const USAGE = `usage: swarm stream serve [--follow SESSION | --no-follow] [--port N]   run the control server (OBS must be running; it reconnects)
       swarm stream status | check | apply                     what OBS holds, what is live or black, make OBS match the layout
       swarm stream overview | grid | board | code | grafana | starting | brb   put a scene on air (code: the VS Code window with this repository;
                                                               grafana: our own Grafana window, opened when it is not there)
       swarm stream focus NAME|owner|next|prev                 one game full screen
       swarm stream add NAME | remove NAME                     show or hide an agent
       swarm stream rebind NAME                                recreate one game capture (the picture stays black)
       swarm stream strip on|off | labels on|off               the small strip in Focus, name labels
       swarm stream obs [--from PROFILE_FOLDER]   start OBS in the background straight into the Factorio Swarm profile and collection (made first if missing)
       swarm stream setup [--from PROFILE_FOLDER] [--audio-from COLLECTION]   as obs, then no global audio, the microphone copied from the collection you used last
       swarm stream audio [--from COLLECTION] | audio check    copy the microphone, or check its level
       swarm stream resolution 1080p|1440p                     canvas and output size of the Factorio Swarm profile
       swarm stream plugin                                      build the Stream Deck plugin and profile into runtime/stream/`;

const port = (a: { flags: Record<string, string | true> }): number => Number(flag(a as any, 'port') ?? DEFAULT_PORT);
const controlPort = (): number => { try { return JSON.parse(fs.readFileSync(controlFile(), 'utf8')).port ?? DEFAULT_PORT; } catch { return DEFAULT_PORT; } };

/** One command to the running control server. */
export async function callControl(cmd: string, arg?: string, p = controlPort(), ms = 12_000): Promise<CommandResult> {
  parseCommand(cmd, arg);
  let r: Response;
  try {
    r = await fetch(`http://127.0.0.1:${p}/cmd`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-swarm': '1' }, body: JSON.stringify({ cmd, ...(arg !== undefined ? { arg } : {}) }), signal: AbortSignal.timeout(ms) });
  } catch { throw new Error('the stream control server is not running: start it with swarm stream serve (or swarm play start --stream)'); }
  return (await r.json()) as CommandResult;
}

const serving = async (p: number): Promise<boolean> => fetch(`http://127.0.0.1:${p}/state`, { signal: AbortSignal.timeout(800) }).then((r) => r.ok, () => false);

/** The control server that answers on the port, whoever started it, and whether it reaches OBS; undefined: none answers. */
export async function controlState(p = DEFAULT_PORT): Promise<{ obs: boolean } | undefined> {
  try {
    const r = await fetch(`http://127.0.0.1:${p}/state`, { signal: AbortSignal.timeout(3000) });
    return r.ok ? { obs: ((await r.json()) as { obs?: { connected?: boolean } }).obs?.connected === true } : undefined;
  } catch { return undefined; }
}

/** Sets which play session the layout follows (null: none), in the layout file. */
export function setFollow(follow: string | null, file = layoutFile()): void {
  ensureDir(path.dirname(file));
  const l = fs.existsSync(file) ? parseLayout(fs.readFileSync(file, 'utf8')) : DEFAULT_LAYOUT;
  if (l.agents.follow === follow && fs.existsSync(file)) return;
  fs.writeFileSync(file, layoutText({ ...l, agents: { ...l.agents, follow } }));
}

/** A switch for tests on OBS: on while this file exists, no restart needed (docs/streaming.md). */
const switchFile = (name: string) => (): boolean => fs.existsSync(path.join(streamDir(), name));

export type Serving = { port: number; reused: boolean; stop: () => Promise<void> };

/** Starts the engine and the control server (or reuses one that runs). The caller keeps the process alive and calls stop. */
export async function startStream(o: { port?: number; follow?: string | null } = {}): Promise<Serving> {
  const p = o.port ?? DEFAULT_PORT;
  if (o.follow !== undefined) setFollow(o.follow);
  if (await serving(p)) return { port: p, reused: true, stop: async () => {} };
  ensureDir(streamDir());
  const engine = new StreamEngine({
    layoutPath: layoutFile(), connect: () => ObsWs.connect(obsConnection(), 3000), clients: allClientWindows, ps: psList, play: playAgents, goal: goalOf, where: (a) => whereNow(a), why: (a) => whyNow(a), audioCheck: () => audioCheck(obsConnection(), 2000), profileComplete: () => profileComplete(), grafana: grafanaHands(),
    blackOff: switchFile('black-check-off'), windowListOff: switchFile('window-list-off'), readsOff: switchFile('reads-off'), quiet: switchFile('quiet'),
    control: `http://127.0.0.1:${p}`,
  });
  const ctl = await startControl(engine, p);
  fs.writeFileSync(controlFile(), JSON.stringify({ port: ctl.port, pid: process.pid, started: new Date().toISOString() }) + '\n');
  engine.start();
  return { port: ctl.port, reused: false, stop: async () => { await engine.stop(); await ctl.close(); try { fs.rmSync(controlFile()); } catch { /* gone */ } } };
}

async function serve(rest: string[]): Promise<void> {
  const a = parseArgs(rest, ['no-follow']);
  const follow = a.flags['no-follow'] === true ? null : flag(a, 'follow');
  const s = await startStream({ port: port(a), ...(follow !== undefined ? { follow } : {}) });
  if (s.reused) { console.log(`a stream control server already runs on port ${s.port}`); return; }
  console.log(`stream control on http://127.0.0.1:${s.port}  layout ${layoutFile()}  (Ctrl-C stops; OBS is reached on its websocket, reconnecting while it is not there)`);
  await new Promise<void>((resolve) => { for (const sig of ['SIGINT', 'SIGTERM'] as const) process.once(sig, () => { console.log(`${sig}: stopping`); void s.stop().then(resolve); }); });
}

async function withObs<T>(fn: (c: ObsWs) => Promise<T>): Promise<T> {
  const c = await ObsWs.connect(obsConnection(), 4000);
  try { return await fn(c); } finally { c.close(); }
}

/** Every command that changes OBS refuses unless our profile and collection are current; it tells the owner what to run instead of switching. */
async function requireOurs(c: ObsWs): Promise<void> { const why = await notOurs(c, DEFAULT_LAYOUT.collection); if (why) throw new Error(why); }

async function applyIfServing(): Promise<void> {
  if (await serving(controlPort())) console.log((await callControl('apply')).message);
  else console.log('(no stream control server is running: swarm stream serve applies the layout when it starts)');
}

/** The collection the audio is copied from: --from, else the owner's collection that is current. */
async function audioSource(c: ObsWs, from: string | undefined): Promise<string> {
  if (from) return from;
  const cur = (await c.request('GetSceneCollectionList')).currentSceneCollectionName as string;
  if (cur === DEFAULT_LAYOUT.collection) throw new Error('the Factorio Swarm collection is current: say where the audio is copied from with --from COLLECTION');
  return cur;
}

export async function streamCommand(sub: string | undefined, rest: string[]): Promise<void> {
  if (sub === 'serve') return serve(rest);
  const a = parseArgs(rest);
  if (sub === 'obs') { console.log(await startObs({ from: flag(a, 'from') })); return; }
  if (sub === 'setup') {
    // OBS not running: it is started straight into our profile and collection (made on disk first when missing). Running in the owner's own
    // profile: one switch, straight to ours, and it stays there. The owner's profiles and collections are never switched to or restored.
    const prior = obsRunning() ? undefined : lastUsedCollection();
    if (!obsRunning()) console.log(await startObs({ from: flag(a, 'from') }));
    await withObs(async (c) => {
      await requireQuiet(c, 'setting up');
      const audioFrom = flag(a, 'audio-from') ?? ((await c.request('GetSceneCollectionList')).currentSceneCollectionName !== DEFAULT_LAYOUT.collection ? (await c.request('GetSceneCollectionList')).currentSceneCollectionName : prior);
      console.log(await ensureProfile(c));
      console.log(await ensureCollection(c, DEFAULT_LAYOUT.collection));
      try { (await removeGlobalAudio(c, DEFAULT_LAYOUT.collection)).forEach((l) => console.log('audio    ' + l)); } catch (e) { console.log('audio    global audio NOT removed: ' + (e as Error).message); }
      if (!audioFrom || audioFrom === DEFAULT_LAYOUT.collection) throw new Error('say which collection the microphone is copied from with --audio-from COLLECTION');
      try { (await copyAudio(c, readAudioDefs(audioFrom), 'Starting soon')).forEach((l) => console.log('audio    ' + l)); } catch (e) { console.log('audio    not copied: ' + (e as Error).message); }
      const v = await c.request('GetVideoSettings');
      console.log(`canvas   ${v.baseWidth}x${v.baseHeight} (swarm stream resolution 1080p|1440p changes it)`);
    });
    return applyIfServing();
  }
  if (sub === 'audio') {
    if (a.pos[0] === 'check') {
      for (const r of await audioCheck(obsConnection())) console.log(r.exists ? `${r.input}: ${r.muted ? 'MUTED' : 'not muted'}, volume ${r.volumeDb} dB, ${r.filters} filter(s), peak ${r.peakDb === null ? 'no meter events' : r.peakDb + ' dB'}` : `${r.input}: missing (swarm stream audio)`);
      return;
    }
    await withObs(async (c) => { await requireOurs(c); (await copyAudio(c, readAudioDefs(await audioSource(c, flag(a, 'from'))), 'Starting soon')).forEach((l) => console.log(l)); });
    return applyIfServing();
  }
  if (sub === 'resolution') {
    const which = a.pos[0] as keyof typeof RESOLUTIONS;
    if (!(which in RESOLUTIONS)) throw new Error('usage: swarm stream resolution 1080p|1440p');
    console.log(await withObs(async (c) => { await requireOurs(c); return setResolution(c, which); }));
    await new Promise((r) => setTimeout(r, 300));
    return applyIfServing();
  }
  if (sub === 'plugin') { const { buildPlugin } = await import('./sdplugin.ts'); return buildPlugin(); }
  if (!sub || sub === 'help' || sub === '--help') { console.log(USAGE); return; }
  const arg = a.pos[0];
  const r = await callControl(sub, arg);
  console.log(r.message);
  if (!r.ok) throw new Error('the command did not run');
}
void PROFILE;
