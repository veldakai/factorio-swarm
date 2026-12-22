// What may be sent to OBS. Every request passes validateRequest before it leaves: OBS 32 crashes (a null string in the obs-websocket plugin)
// on some payloads, and a crash in the middle of a stream is not acceptable. Pure: no OBS needed. Two things are decided here:
// only source kinds and capture types that can never capture the whole desktop (picture or sound), and only request shapes we have tested.

/** Source kinds this tool may create. Never display_capture, window_capture or coreaudio_output_capture (desktop picture or sound). */
export const ALLOWED_KINDS = ['browser_source', 'screen_capture', 'coreaudio_input_capture'] as const;
/** Kinds that must never exist in our collection, listed for the tests and the check: cameras, other video capture devices, the whole desktop. Anything not in ALLOWED_KINDS is refused anyway. */
export const FORBIDDEN_KINDS = ['macos-avcapture', 'macos-avcapture-fast', 'av_capture_input_v2', 'av_capture_input', 'display_capture', 'window_capture', 'coreaudio_output_capture', 'sck_audio_capture', 'syphon-input'] as const;
/** screen_capture type 1 is one window (and the sound of that window's application); 0 (display) and 2 (application) are not used. The macOS audio capture source (sck_audio_capture) is not used: its type 0 is the whole desktop's sound and its application list crashes OBS. */
export const WINDOW_TYPE = 1;
export const APP_AUDIO_TYPE = 1;
/** Audio kinds and what they carry: the guard of stream check lists every audio source with one of these words, and flags GLOBAL. */
export const AUDIO_KIND_SCOPE: Record<string, string> = { coreaudio_input_capture: 'microphone', sck_audio_capture: 'one application (type 1) or the whole desktop (type 0)', coreaudio_output_capture: 'GLOBAL desktop or output audio', display_capture: 'GLOBAL display capture', window_capture: 'window capture (legacy)' };

/** Request types the engine, setup and checks send. Anything else is refused unless the developer flag allows experiments. */
export const KNOWN_REQUESTS = new Set([
  'CreateInput', 'CreateProfile', 'CreateScene', 'CreateSceneItem', 'CreateSourceFilter', 'GetCurrentProgramScene', 'GetInputList', 'GetInputMute', 'GetInputPropertiesListPropertyItems',
  'GetInputSettings', 'GetInputVolume', 'GetProfileList', 'GetRecordStatus', 'GetReplayBufferStatus', 'GetSceneCollectionList', 'GetSceneItemList', 'GetSceneList', 'GetSourceFilterList',
  'GetSourceScreenshot', 'GetStreamStatus', 'GetVersion', 'GetVideoSettings', 'GetVirtualCamStatus', 'GetSpecialInputs', 'GetInputAudioMonitorType', 'RemoveInput', 'RemoveScene', 'RemoveSceneItem', 'RemoveSourceFilter',
  'SetCurrentProfile', 'SetCurrentProgramScene', 'SetCurrentSceneCollection', 'CreateSceneCollection', 'SetInputAudioBalance', 'SetInputAudioMonitorType', 'SetInputAudioSyncOffset', 'SetInputMute', 'SetInputSettings',
  'SetInputVolume', 'SetSceneItemEnabled', 'SetSceneItemIndex', 'SetSceneItemTransform', 'SetSourceFilterEnabled', 'SetVideoSettings', 'SetProfileParameter',
]);

const BUNDLE_ID = /^[A-Za-z0-9][A-Za-z0-9.-]*$/;
const isStr = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;

/** The first null, undefined, NaN or infinite value in a payload (a path), or undefined when there is none. */
export function badValue(v: unknown, path = ''): string | undefined {
  if (v === null || v === undefined) return path || 'payload';
  if (typeof v === 'number') return Number.isFinite(v) ? undefined : path;
  if (typeof v === 'function' || typeof v === 'symbol' || typeof v === 'bigint') return path;
  if (Array.isArray(v)) { for (let i = 0; i < v.length; i++) { const b = badValue(v[i], path + '[' + i + ']'); if (b) return b; } return undefined; }
  if (typeof v === 'object') { for (const [k, x] of Object.entries(v as object)) { const b = badValue(x, path ? path + '.' + k : k); if (b) return b; } }
  return undefined;
}

/** Why these settings may not be given to an input of this kind (kind '' = unknown: only the shared rules), or undefined when they may. */
export function settingsProblem(kind: string, s: Record<string, unknown>): string | undefined {
  if (kind && !(ALLOWED_KINDS as readonly string[]).includes(kind)) return `source kind ${kind} is not allowed (it could capture the whole desktop)`;
  if ('application' in s && !(isStr(s.application) && BUNDLE_ID.test(s.application))) return 'application must be a non-empty bundle id (an empty one crashes OBS)';
  if ('type' in s && s.type !== WINDOW_TYPE) return 'capture type must be 1 (one window, one application): 0 is the whole display or the whole desktop sound';
  if ('window' in s && !(Number.isInteger(s.window) && (s.window as number) >= 0)) return 'window must be a window number';
  if (kind === 'screen_capture' && 'type' in s && !('window' in s)) return 'a window capture needs a window';
  if (kind === 'browser_source') { if ('url' in s && !isStr(s.url)) return 'url must be a non-empty string'; for (const k of ['width', 'height']) if (k in s && !(Number.isInteger(s[k]) && (s[k] as number) > 0)) return k + ' must be a positive integer'; }
  if (kind === 'coreaudio_input_capture' && 'device_id' in s && !isStr(s.device_id)) return 'device_id must be a non-empty string';
  return undefined;
}

export type Experiments = { experimental?: boolean };

/** Why a request must not be sent, or undefined. The same rules for a single request and for each request of a batch. */
export function requestProblem(type: string, data: Record<string, unknown> | undefined, opts: Experiments = {}): string | undefined {
  if (!isStr(type)) return 'request type missing';
  if (!KNOWN_REQUESTS.has(type) && !opts.experimental) return `${type} is not a request this tool has tested (experiments need the developer flag)`;
  if (data !== undefined) { const b = badValue(data); if (b) return `${b} is null, undefined or not a finite number`; }
  const d = data ?? {};
  for (const k of ['inputName', 'sceneName', 'sourceName', 'profileName', 'sceneCollectionName', 'filterName', 'propertyName']) if (k in d && !isStr(d[k])) return `${k} must be a non-empty string`;
  if (type === 'CreateInput') {
    if (!isStr(d.inputKind)) return 'inputKind must be a non-empty string';
    if (!(ALLOWED_KINDS as readonly string[]).includes(d.inputKind)) return `source kind ${d.inputKind} is not allowed (it could capture the whole desktop)`;
    if (d.inputSettings !== undefined && (typeof d.inputSettings !== 'object' || Array.isArray(d.inputSettings))) return 'inputSettings must be an object';
    return settingsProblem(d.inputKind, (d.inputSettings ?? {}) as Record<string, unknown>);
  }
  if (type === 'SetInputSettings') {
    if (!isStr(d.inputName)) return 'inputName must be a non-empty string';
    if (typeof d.inputSettings !== 'object' || Array.isArray(d.inputSettings)) return 'inputSettings must be an object';
    return settingsProblem('', d.inputSettings as Record<string, unknown>);
  }
  if (type === 'SetInputMute' && typeof d.inputMuted !== 'boolean') return 'inputMuted must be true or false';
  if (type === 'GetInputPropertiesListPropertyItems') {
    // listing the 'application' property of the application audio capture crashes OBS 32.1.2 (measured twice): only window lists are asked for
    if (d.propertyName !== 'window') return 'only the window list of a screen capture may be asked for (the application list crashes OBS)';
  }
  if (type === 'SetProfileParameter' && !(d.parameterCategory === 'Audio' && ['DesktopDevice1', 'DesktopDevice2'].includes(String(d.parameterName)) && d.parameterValue === 'disabled')) return 'only the global desktop audio devices may be set, and only to disabled';
  return undefined;
}

export type AuditedInput = { name: string; kind: string; settings?: Record<string, unknown> };
/** For stream check: one line per audio source with its kind and what it carries; GLOBAL marks anything that is not one microphone or one application. */
export function audioSources(inputs: AuditedInput[]): { name: string; kind: string; scope: string; global: boolean }[] {
  return inputs.filter((i) => /audio|aux/i.test(i.kind) || i.kind === 'display_capture').map((i) => {
    const global = i.kind === 'coreaudio_output_capture' || i.kind === 'display_capture' || i.kind === 'window_capture' || (i.kind === 'sck_audio_capture' && i.settings?.type !== APP_AUDIO_TYPE);
    return { name: i.name, kind: i.kind, scope: global ? 'GLOBAL' : i.kind === 'sck_audio_capture' ? 'application ' + String(i.settings?.application ?? '?') : (AUDIO_KIND_SCOPE[i.kind] ?? 'unknown'), global };
  });
}
