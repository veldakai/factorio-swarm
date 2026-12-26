// The Code scene: which VS Code window may be on stream, decided from its title alone. Pure. Anything unknown is "not allowed":
// the owner has other private repositories, so a window is shown only while its title names the one folder and no secret file.
import type { WindowItem } from './feeds.ts';

/** Name of the scene and of its feed. Upper case: no agent can have it (NAME_RE). */
export const CODE = 'Code';
/** OBS lists a window as "[application] title"; VS Code (com.microsoft.VSCode) names itself Code. */
const APP = '[Code] ';
/** Words in a title that hide the window, compared without case. The owner's own words are added to them (layout: code.hide). */
export const SECRET_WORDS = ['.env', 'credential', '.pem', '.key', '.p12', 'id_rsa', 'id_ed25519', 'secret', 'token'] as const;

export type CodeRule = { folder: string; hide: string[] };
/** What is known of the one desktop window a scene shows (Code, Grafana). */
export type WindowVerdict = { /** the bound window, 0: none */ window: number; /** its title allows showing it now */ ok: boolean; /** why it is not shown; never a title */ why: string; /** how many windows would do */ matches: number };

/** True when a VS Code title (file — folder, folder alone, or with a profile name last) names this folder as its folder; a file of that name in another folder does not count. */
export function showsFolder(title: string, folder: string): boolean {
  const parts = title.split(' — ').map((p) => p.trim());
  return parts.length === 1 ? parts[0] === folder : parts.length <= 3 && parts[1] === folder;
}

/** The secret word a title contains, or undefined. */
export function secretWord(title: string, extra: string[]): string | undefined {
  const t = title.normalize('NFKC').toLowerCase();
  return [...SECRET_WORDS, ...extra].find((w) => t.includes(w.normalize('NFKC').toLowerCase()));
}

/** The window to bind and whether it may be shown. items null: OBS did not answer, so the titles are unknown. A bound window is kept while its title names the folder, else the first that does. */
export function judgeCode(items: WindowItem[] | null, rule: CodeRule, bound: number): WindowVerdict {
  if (!items) return { window: bound, ok: false, why: 'OBS did not list the windows, so the title is unknown', matches: 0 };
  const match = items.filter((i) => i.value > 0 && i.name.startsWith(APP) && showsFolder(i.name.slice(APP.length), rule.folder));
  const w = match.find((i) => i.value === bound) ?? match[0];
  if (!w) return { window: 0, ok: false, why: `no VS Code window shows the folder ${rule.folder}`, matches: 0 };
  const bad = secretWord(w.name.slice(APP.length), rule.hide);
  return { window: w.value, ok: !bad, why: bad ? `the title contains "${bad}"` : '', matches: match.length };
}
