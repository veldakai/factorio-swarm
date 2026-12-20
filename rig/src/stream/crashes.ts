// OBS crash reports (macOS DiagnosticReports) newer than a moment: stream check reports them so a crash is never silent.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const REPORTS = path.join(os.homedir(), 'Library/Logs/DiagnosticReports');

/** Names of OBS-*.ips and OBS-*.crash files modified after `sinceMs` (epoch ms), oldest first. Empty when the folder cannot be read. */
export function crashReportsSince(sinceMs: number, dir = REPORTS): string[] {
  try {
    return fs.readdirSync(dir).filter((f) => /^OBS-.*\.(ips|crash)$/.test(f)).map((f) => ({ f, t: fs.statSync(path.join(dir, f)).mtimeMs })).filter((x) => x.t > sinceMs).sort((a, b) => a.t - b.t).map((x) => x.f);
  } catch { return []; }
}
