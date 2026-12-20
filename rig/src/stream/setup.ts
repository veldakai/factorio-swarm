// One-time and occasional OBS setup done through the websocket: the Factorio Swarm profile and scene collection, the microphone
// copied from the owner's own setup, no global desktop audio, the output resolution. Nothing here starts or stops a stream, a recording, the
// virtual camera or the replay buffer, and nothing touches the owner's profiles and collections: the profile is a copy made on disk
// with cp (its contents, which include the stream key, are never read by this tool), the collection is new.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { INPUT_METERS, ObsWs, type ObsConnection } from './obsws.ts';

export const OBS_HOME = path.join(os.homedir(), 'Library/Application Support/obs-studio');
export const PROFILE = 'Factorio Swarm';
export const MIC = 'swarm-mic';
/** Inputs an earlier version of this tool made that capture the whole desktop's sound: removed by setup and by the layout. */
export const LEGACY_GLOBAL = ['swarm-desktop'];
export const RESOLUTIONS = { '1080p': { w: 1920, h: 1080 }, '1440p': { w: 2560, h: 1440 } } as const;

export type Outputs = { stream: boolean; record: boolean; virtualcam: boolean; replay: boolean };
/** Whether any output is live. These are status reads; the tool has no request that starts or stops an output. */
export async function outputsActive(c: ObsWs): Promise<Outputs> {
  const [stream, record, virtualcam, replay] = await Promise.all([
    c.request('GetStreamStatus'), c.request('GetRecordStatus'), c.request('GetVirtualCamStatus'),
    c.request('GetReplayBufferStatus').catch(() => ({ outputActive: false })), // not available when the replay buffer is off
  ]);
  return { stream: !!stream.outputActive, record: !!record.outputActive, virtualcam: !!virtualcam.outputActive, replay: !!replay.outputActive };
}
export const anyOutput = (o: Outputs): string | undefined => (Object.entries(o).filter(([, v]) => v).map(([k]) => k).join(', ') || undefined);

/** Refuses with the names of the live outputs; returns when none is. */
export async function requireQuiet(c: ObsWs, what: string): Promise<void> {
  const live = anyOutput(await outputsActive(c));
  if (live) throw new Error(`not ${what}: OBS has output running (${live}). Nothing was changed.`);
}

const scenesFile = (collection: string, home = OBS_HOME) => path.join(home, 'basic/scenes', collection.replace(/ /g, '_') + '.json');

export type AudioDef = { role: 'mic'; name: string; kind: string; settings: Record<string, unknown>; volume: number; muted: boolean; monitoring: number; sync: number; balance: number;
  filters: { name: string; kind: string; settings: Record<string, unknown>; enabled: boolean }[] };

/** The microphone (Mic/Aux) of a scene collection's JSON, in the form this tool recreates it. The owner's Desktop Audio is deliberately not read. */
export function parseAudioDefs(json: any): AudioDef[] {
  const one = (key: string, role: AudioDef['role']): AudioDef | undefined => {
    const s = json?.[key];
    if (!s || typeof s !== 'object' || typeof s.id !== 'string') return undefined;
    return {
      role, name: String(s.name ?? key), kind: s.id, settings: s.settings ?? {}, volume: typeof s.volume === 'number' ? s.volume : 1, muted: !!s.muted,
      monitoring: Number.isInteger(s.monitoring_type) ? s.monitoring_type : 0, sync: Number.isInteger(s.sync) ? s.sync : 0, balance: typeof s.balance === 'number' ? s.balance : 0.5,
      filters: ((s.filters ?? []) as any[]).map((f) => ({ name: String(f.name), kind: String(f.versioned_id ?? f.id), settings: f.settings ?? {}, enabled: f.enabled !== false })),
    };
  };
  return [one('AuxAudioDevice1', 'mic')].filter((d): d is AudioDef => !!d);
}

/** Reads the audio definitions of a collection of the owner's, read-only. Throws when the collection file is not there. */
export function readAudioDefs(collection: string, home = OBS_HOME): AudioDef[] {
  const f = scenesFile(collection, home);
  if (!fs.existsSync(f)) throw new Error(`no scene collection file for ${collection} (${f})`);
  return parseAudioDefs(JSON.parse(fs.readFileSync(f, 'utf8')));
}

/**
 * Makes the microphone input in the current collection with the same device, volume, balance, monitoring,
 * sync offset and every filter with its settings. An existing swarm-mic input is updated, never duplicated.
 * They join every scene on the next apply (the layout makes them shared). Returns what was done.
 */
export async function copyAudio(c: ObsWs, defs: AudioDef[], homeScene: string): Promise<string[]> {
  await requireQuiet(c, 'changing audio');
  const have = new Set(((await c.request('GetInputList')).inputs as { inputName: string }[]).map((i) => i.inputName));
  const scenes = ((await c.request('GetSceneList')).scenes as { sceneName: string }[]).map((s) => s.sceneName);
  if (!scenes.includes(homeScene)) { if (scenes.length) homeScene = scenes[0]; else await c.request('CreateScene', { sceneName: homeScene }); }
  const out: string[] = [];
  for (const d of defs) {
    const name = MIC;
    if (have.has(name)) await c.request('SetInputSettings', { inputName: name, inputSettings: d.settings, overlay: false });
    else await c.request('CreateInput', { sceneName: homeScene, inputName: name, inputKind: d.kind, inputSettings: d.settings, sceneItemEnabled: true });
    const filters = ((await c.request('GetSourceFilterList', { sourceName: name })).filters as { filterName: string }[]);
    for (const f of filters) await c.request('RemoveSourceFilter', { sourceName: name, filterName: f.filterName });
    for (const [i, f] of d.filters.entries()) {
      await c.request('CreateSourceFilter', { sourceName: name, filterName: f.name, filterKind: f.kind, filterSettings: f.settings, filterIndex: i });
      if (!f.enabled) await c.request('SetSourceFilterEnabled', { sourceName: name, filterName: f.name, filterEnabled: false });
    }
    await c.request('SetInputVolume', { inputName: name, inputVolumeMul: d.volume });
    await c.request('SetInputAudioBalance', { inputName: name, inputAudioBalance: d.balance });
    await c.request('SetInputAudioSyncOffset', { inputName: name, inputAudioSyncOffset: Math.round(d.sync / 1e6) });
    await c.request('SetInputAudioMonitorType', { inputName: name, monitorType: ['OBS_MONITORING_TYPE_NONE', 'OBS_MONITORING_TYPE_MONITOR_ONLY', 'OBS_MONITORING_TYPE_MONITOR_AND_OUTPUT'][d.monitoring] ?? 'OBS_MONITORING_TYPE_NONE' });
    await c.request('SetInputMute', { inputName: name, inputMuted: d.muted });
    out.push(`${name}: ${d.kind}, volume ${d.volume}, ${d.filters.length} filter(s)${d.filters.length ? ' (' + d.filters.map((f) => f.name).join(', ') + ')' : ''}`);
  }
  return out;
}

/**
 * No global sound in the Factorio Swarm profile and collection: Desktop Audio and Desktop Audio 2 are set to disabled in this profile only
 * (never the owner's own), inputs our tool made earlier that capture the desktop are removed, and so is any desktop or output input
 * of this collection. Needs the Factorio Swarm profile and collection to be current. Returns what was done.
 */
export async function removeGlobalAudio(c: ObsWs, collection: string): Promise<string[]> {
  const out: string[] = [];
  const cur = (await c.request('GetProfileList')).currentProfileName;
  const col = (await c.request('GetSceneCollectionList')).currentSceneCollectionName;
  if (cur !== PROFILE || col !== collection) throw new Error(`global audio is only removed in the ${PROFILE} profile and collection (OBS is on ${cur} / ${col})`);
  await requireQuiet(c, 'removing global audio');
  for (const n of ['DesktopDevice1', 'DesktopDevice2']) await c.request('SetProfileParameter', { parameterCategory: 'Audio', parameterName: n, parameterValue: 'disabled' });
  out.push('Desktop Audio and Desktop Audio 2 disabled in the profile');
  const special = (await c.request('GetSpecialInputs')) as Record<string, string | null>;
  const bad = new Set<string>([special.desktop1, special.desktop2].filter((x): x is string => !!x));
  for (const i of (await c.request('GetInputList')).inputs as { inputName: string; inputKind: string }[]) {
    if (['coreaudio_output_capture', 'display_capture', 'window_capture'].includes(i.inputKind) && (i.inputName.startsWith('swarm-') || i.inputName.startsWith('feed:'))) bad.add(i.inputName);
    if (LEGACY_GLOBAL.includes(i.inputName)) bad.add(i.inputName);
  }
  for (const n of bad) { await c.request('RemoveInput', { inputName: n }); out.push(`removed ${n}`); }
  return out;
}

export type AudioReport = { input: string; exists: boolean; muted?: boolean; volumeDb?: number; peakDb?: number | null; filters?: number };

/** For the microphone: exists, muted, volume, and the highest level seen in `ms` of meter events (null: no meter events). Records nothing. */
export async function audioCheck(conn: ObsConnection, ms = 2500): Promise<AudioReport[]> {
  const c = await ObsWs.connect(conn, 4000, INPUT_METERS | 8);
  try {
    const names = ((await c.request('GetInputList')).inputs as { inputName: string }[]).map((i) => i.inputName);
    const peaks = new Map<string, number>();
    c.onEvent((e) => {
      if (e.eventType !== 'InputVolumeMeters') return;
      for (const inp of (e.eventData?.inputs ?? []) as { inputName: string; inputLevelsMul: number[][] }[]) {
        const m = Math.max(0, ...inp.inputLevelsMul.map((ch) => ch[2] ?? 0)); // the input peak of each channel (before the volume fader)
        peaks.set(inp.inputName, Math.max(peaks.get(inp.inputName) ?? 0, m));
      }
    });
    await new Promise((r) => setTimeout(r, ms));
    const out: AudioReport[] = [];
    for (const n of [MIC]) {
      if (!names.includes(n)) { out.push({ input: n, exists: false }); continue; }
      const [vol, mute, filters] = await Promise.all([c.request('GetInputVolume', { inputName: n }), c.request('GetInputMute', { inputName: n }), c.request('GetSourceFilterList', { sourceName: n })]);
      const p = peaks.get(n);
      out.push({ input: n, exists: true, muted: !!mute.inputMuted, volumeDb: Math.round(vol.inputVolumeDb * 10) / 10, peakDb: p === undefined ? null : p > 0 ? Math.round(20 * Math.log10(p) * 10) / 10 : -100, filters: (filters.filters as unknown[]).length });
    }
    return out;
  } finally { c.close(); }
}

const DONE = '.swarm-profile-complete';
const profileDir = (home: string) => path.join(home, 'basic/profiles', PROFILE.replace(/ /g, '_')); // OBS names the folder of a profile like this

/** The Factorio Swarm profile is complete once a copy finished (a marker written last) or it holds service.json and basic.ini. A half-made one is not. */
export function profileComplete(home = OBS_HOME): boolean {
  const d = profileDir(home);
  return fs.existsSync(path.join(d, DONE)) || (fs.existsSync(path.join(d, 'service.json')) && fs.existsSync(path.join(d, 'basic.ini')));
}

/** Puts a copy of the profile folder `from` into the Factorio_Swarm profile folder that OBS made, named Factorio Swarm in its basic.ini. The completion marker is written last. */
export function copyProfile(from: string, home = OBS_HOME): void {
  const src = path.join(home, 'basic/profiles', from), dst = profileDir(home);
  if (from === PROFILE) throw new Error(`cannot copy the ${PROFILE} profile onto itself: name another with --from`);
  if (!fs.existsSync(src)) throw new Error(`no OBS profile named ${from} to copy`);
  fs.mkdirSync(dst, { recursive: true });
  fs.rmSync(path.join(dst, DONE), { force: true });
  execFileSync('cp', ['-R', src + '/.', dst], { timeout: 10_000 }); // a copy by the operating system: this tool never reads the files
  execFileSync('sed', ['-i', '', `/^\\[General\\]$/,/^\\[/ s/^Name=.*/Name=${PROFILE}/`, path.join(dst, 'basic.ini')], { timeout: 5000 });
  fs.writeFileSync(path.join(dst, DONE), 'copied\n');
}

/**
 * Switches to the Factorio Swarm profile, when no output is live. OBS lists profiles only when it makes or loads them, so a new one is
 * made by OBS itself (CreateProfile), left, filled with a copy of `from` (default: the profile that is current) on disk while it is not
 * current, and then switched to: OBS loads the copy, service and encoder settings included, and the stream key is never read here.
 * A half-made profile from an earlier failure is repaired the same way. On any failure the owner's previous profile is made current again.
 */
export async function ensureProfile(c: ObsWs, from?: string, home = OBS_HOME): Promise<string> {
  const cur = (await c.request('GetProfileList')) as { currentProfileName: string; profiles: string[] };
  const prev = cur.currentProfileName;
  const complete = profileComplete(home);
  if (prev === PROFILE && complete) return `profile ${PROFILE} is current`;
  await requireQuiet(c, 'switching the OBS profile');
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const listed = cur.profiles.includes(PROFILE);
  const repaired = !complete;
  try {
    if (repaired) {
      const src = from ?? (prev !== PROFILE ? prev : undefined);
      if (!src) throw new Error(`the ${PROFILE} profile is incomplete: say which profile to copy with --from`);
      if (!cur.profiles.includes(src)) throw new Error(`no OBS profile named ${src} to copy`);
      if (src === PROFILE) throw new Error(`cannot copy the ${PROFILE} profile onto itself: name another with --from`);
      if (!listed) { await c.request('CreateProfile', { profileName: PROFILE }, 8000); await wait(800); }
      await c.request('SetCurrentProfile', { profileName: prev !== PROFILE ? prev : src }, 8000); // OBS writes the profile it leaves and must not be on it
      await wait(800);
      copyProfile(src, home);
    }
    await c.request('SetCurrentProfile', { profileName: PROFILE }, 8000);
    await wait(1500);
    const after = (await c.request('GetProfileList')).currentProfileName;
    if (after !== PROFILE) throw new Error(`OBS did not switch to the ${PROFILE} profile (it is on ${after})`);
    return `${repaired ? (listed ? 'repaired' : 'made') : 'switched to'} profile ${PROFILE}${repaired ? ` as a copy of ${from ?? prev}` : ''}`;
  } catch (e) {
    if (prev !== PROFILE) await c.request('SetCurrentProfile', { profileName: prev }, 8000).catch(() => {}); // leave the owner on their own profile
    throw e;
  }
}

/** Switches to the layout's scene collection (making it when it is new), when no output is live. */
export async function ensureCollection(c: ObsWs, name: string): Promise<string> {
  const l = (await c.request('GetSceneCollectionList')) as { currentSceneCollectionName: string; sceneCollections: string[] };
  if (l.currentSceneCollectionName === name) return `collection ${name} is current`;
  await requireQuiet(c, 'switching the OBS scene collection');
  try {
    // obs-websocket: requests during a scene collection change are undefined behaviour and can crash OBS, so wait for its event first
    const changed = new Promise<void>((r) => { const off = c.onEvent((e) => { if (e.eventType === 'CurrentSceneCollectionChanged') { off(); r(); } }); setTimeout(() => { off(); r(); }, 3000); });
    await c.request(l.sceneCollections.includes(name) ? 'SetCurrentSceneCollection' : 'CreateSceneCollection', { sceneCollectionName: name }, 8000);
    await changed;
    for (let i = 0; i < 20; i++) {
      await new Promise((r) => setTimeout(r, 250));
      if ((await c.request('GetSceneCollectionList')).currentSceneCollectionName === name) return `${l.sceneCollections.includes(name) ? 'switched to' : 'made'} collection ${name}`;
    }
    throw new Error(`OBS did not switch to the scene collection ${name}`);
  } catch (e) {
    await c.request('SetCurrentSceneCollection', { sceneCollectionName: l.currentSceneCollectionName }, 8000).catch(() => {}); // leave the owner on their own collection
    throw e;
  }
}

/** Base and output size of the current profile, 1080p or 1440p. Only in the Factorio Swarm profile, only with no output live. */
export async function setResolution(c: ObsWs, which: keyof typeof RESOLUTIONS): Promise<string> {
  const r = RESOLUTIONS[which];
  if (!r) throw new Error('resolution is 1080p or 1440p');
  const cur = (await c.request('GetProfileList')).currentProfileName;
  if (cur !== PROFILE) throw new Error(`OBS is on the profile ${cur}: run swarm stream setup first (the resolution is only ever changed in the ${PROFILE} profile)`);
  await requireQuiet(c, 'changing the resolution');
  const v = await c.request('GetVideoSettings');
  await c.request('SetVideoSettings', { baseWidth: r.w, baseHeight: r.h, outputWidth: r.w, outputHeight: r.h, fpsNumerator: v.fpsNumerator, fpsDenominator: v.fpsDenominator });
  return `canvas and output ${r.w}x${r.h} at ${v.fpsNumerator / v.fpsDenominator} fps`;
}
