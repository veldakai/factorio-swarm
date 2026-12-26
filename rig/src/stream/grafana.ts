// The Grafana scene: a browser window of our own (Google Chrome, its own data folder, no tabs, no account) with the project's dashboards. Here is
// which window may be on stream (pure) and the few things done outside OBS: ask whether Grafana answers, open the window, bring it to the front.
// Opening and raising are called for a press of the Grafana key or command only. Grafana itself is never started from here.
import { execFile } from 'node:child_process';
import path from 'node:path';
import { RUNTIME } from '../paths.ts';
import type { WindowVerdict } from './code.ts';
import type { WindowItem } from './feeds.ts';

/** Name of the scene and of its feed. Upper case: no agent can have it (NAME_RE). */
export const GRAFANA = 'Grafana';
/** The one address the window can reach (browserArgs). */
export const GRAFANA_SERVER = 'http://127.0.0.1:3030';
/** OBS lists a window as "[application] title". */
const APP = '[Google Chrome] ';
/** Every page of Grafana 13 names itself "... - Grafana". Its login page and a page that still loads are "Grafana" alone: not shown. */
export const showsGrafana = (title: string): boolean => /\S - Grafana$/.test(title);
export const isChrome = (i: WindowItem): boolean => i.value > 0 && i.name.startsWith(APP);

/** The window to bind and whether it may be shown. ours: the windows of the browser process we started. items null: OBS did not answer. up: Grafana answers.
 *  A bound window is kept while it exists, else the first with a Grafana page, else the first of ours (hidden). */
export function judgeGrafana(items: WindowItem[] | null, ours: ReadonlySet<number>, up: boolean, bound: number): WindowVerdict {
  if (!items) return { window: bound, ok: false, why: 'OBS did not list the windows, so the title is unknown', matches: 0 };
  const mine = items.filter((i) => isChrome(i) && ours.has(i.value));
  const fine = mine.filter((i) => showsGrafana(i.name.slice(APP.length)));
  const w = mine.find((i) => i.value === bound) ?? fine[0] ?? mine[0];
  if (!w) return { window: 0, ok: false, why: 'the Grafana window is not open', matches: 0 };
  const why = !up ? 'Grafana does not answer' : !fine.includes(w) ? 'the title is not one of a Grafana page' : '';
  return { window: w.value, ok: !why, why, matches: fine.length };
}

/** How the window is opened. The proxy that does not exist cuts every address but Grafana's, so no link can lead to another site. */
export const browserArgs = (url: string, dir: string): string[] => [
  '--user-data-dir=' + dir, '--app=' + url, '--window-size=1440,810', // 16:9 with its title bar
  '--proxy-server=http://127.0.0.1:9', '--proxy-bypass-list=<-loopback>;' + new URL(GRAFANA_SERVER).host,
  '--no-first-run', '--no-default-browser-check', '--hide-crash-restore-bubble', '--disable-sync', '--disable-extensions', '--disable-background-networking', '--disable-features=Translate',
  '--use-mock-keychain', // the owner's keychain is not asked
  '--disable-backgrounding-occluded-windows', // goes on drawing while another window covers it
];

/** The main process of the browser with our data folder, in the output of ps; 0 when it does not run. */
export function browserPid(psText: string, dir: string): number {
  for (const l of psText.split('\n')) {
    const m = /^\s*(\d+)\s+\S.*?\/Google Chrome\.app\/Contents\/MacOS\/Google Chrome\s(.*)$/.exec(l);
    if (m && !m[2].includes('--type=') && (m[2] + ' ').includes('--user-data-dir=' + dir + ' ')) return Number(m[1]);
  }
  return 0;
}

export type GrafanaHands = {
  /** The browser's data folder: how its process is recognised. */
  dir: string;
  /** true: Grafana answers; false: it does not run or is not healthy; null: no answer in time. */
  up: (ms: number) => Promise<boolean | null>;
  open: (url: string) => Promise<void>;
  /** The numbers of all windows of a process. */
  windowsOf: (pid: number) => Promise<number[]>;
  /** Brings the process's window to the front; whether it is there afterwards. */
  front: (pid: number) => Promise<boolean>;
};

const run = (file: string, args: string[], timeout: number): Promise<string> => new Promise((res, rej) => execFile(file, args, { timeout }, (e, out, err) => (e ? rej(new Error((err || e.message).trim().slice(0, 200))) : res(out.trim()))));
/** JavaScript for Automation with the system's own frameworks: reads window numbers and owners only (no titles, no permission needed), and sends nothing to other applications. */
const jxa = (body: string, pid: number): Promise<string> => run('/usr/bin/osascript', ['-l', 'JavaScript', '-e', `ObjC.import('AppKit');function run(a){const pid=Number(a[0]);${body}}`, String(pid)], 3000);
const WINDOWS_OF = 'return JSON.stringify(ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo(0,0))).filter(w=>w.kCGWindowOwnerPID===pid).map(w=>w.kCGWindowNumber))';
const FRONT = 'const a=$.NSRunningApplication.runningApplicationWithProcessIdentifier(pid);if(a.isNil())return "no";a.activateWithOptions(3);delay(0.3);return $.NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier===pid?"yes":"no"';

export function grafanaHands(dir: string = path.join(RUNTIME, 'stream', 'grafana-browser')): GrafanaHands {
  return {
    dir,
    up: (ms) => fetch(GRAFANA_SERVER + '/api/health', { signal: AbortSignal.timeout(ms) }).then(async (r) => { await r.body?.cancel(); return r.ok; }, (e) => ((e as Error).name === 'TimeoutError' ? null : false)),
    open: async (url) => { await run('/usr/bin/open', ['-n', '-a', 'Google Chrome', '--args', ...browserArgs(url, dir)], 8000); },
    windowsOf: async (pid) => JSON.parse(await jxa(WINDOWS_OF, pid)) as number[],
    front: async (pid) => (await jxa(FRONT, pid)) === 'yes',
  };
}
