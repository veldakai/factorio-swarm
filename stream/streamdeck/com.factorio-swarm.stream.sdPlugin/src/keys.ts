// What each Stream Deck key is: its role, the command it sends, and the face it shows for the current state.
// Pure functions of the control server's state, so they can be tested without a Stream Deck.
export const ROLES = ['overview', 'grid', 'board', 'starting', 'brb', 'code', 'grafana', 'focus-owner', 'focus-1', 'focus-2', 'focus-3', 'focus-4', 'next', 'prev', 'strip', 'labels'] as const;
export type Role = (typeof ROLES)[number];
export const ROLE_NAMES: Record<Role, string> = {
  overview: 'Overview', grid: 'Grid', board: 'Board', starting: 'Starting soon', brb: 'Be right back', code: 'Code', grafana: 'Grafana', 'focus-owner': 'Focus owner',
  'focus-1': 'Focus slot 1', 'focus-2': 'Focus slot 2', 'focus-3': 'Focus slot 3', 'focus-4': 'Focus slot 4', next: 'Next', prev: 'Previous', strip: 'Strip', labels: 'Labels',
};
export const isRole = (v: unknown): v is Role => typeof v === 'string' && (ROLES as readonly string[]).includes(v);

export type State = {
  obs?: { connected?: boolean; onAir?: string };
  layout?: { focus?: string; strip?: boolean; labels?: boolean; owner?: boolean };
  slots?: (string | null)[];
  feeds?: { name: string; state: string }[];
  code?: { state: string };
  grafana?: { state: string };
};
const SCENE: Partial<Record<Role, string>> = { overview: 'Overview', grid: 'Grid', board: 'Board', starting: 'Starting soon', brb: 'Be right back', code: 'Code', grafana: 'Grafana' };
/** The red mark: a press shows the card, not the window. No Grafana window is not one of these: the press opens it. */
const CARD_WORDS: Partial<Record<Role, Record<string, string>>> = {
  code: { missing: 'no window', hidden: 'hidden', black: '' },
  grafana: { down: 'not running', hidden: 'hidden', black: '' },
};

/** The command a key press sends; null when the key has nothing to do (an empty slot). */
export function commandFor(role: Role, s: State): { cmd: string; arg?: string } | null {
  if (SCENE[role]) return { cmd: role };
  if (role === 'focus-owner') return { cmd: 'focus', arg: 'owner' };
  if (role === 'next' || role === 'prev') return { cmd: 'focus', arg: role };
  if (role === 'strip') return { cmd: 'strip', arg: 'toggle' };
  if (role === 'labels') return { cmd: 'labels', arg: 'toggle' };
  const name = s.slots?.[Number(role.slice(-1)) - 1];
  return name ? { cmd: 'focus', arg: name } : null;
}

export type Face = { title: string; sub: string; on: boolean; dim: boolean; red: boolean };

export function faceFor(role: Role, s: State): Face {
  const air = s.obs?.onAir;
  const focusOn = air === 'Focus';
  const f = { title: ROLE_NAMES[role], sub: '', on: false, dim: false, red: false };
  if (SCENE[role]) {
    f.on = air === SCENE[role];
    const st = role === 'code' ? s.code?.state : role === 'grafana' ? s.grafana?.state : undefined, word = CARD_WORDS[role]?.[st ?? ''];
    f.red = word !== undefined;
    f.sub = word ?? (st === 'opening' ? 'starting' : '');
  }
  else if (role === 'focus-owner') { f.title = 'Owner'; f.dim = s.layout?.owner === false; f.on = focusOn && s.layout?.focus === 'owner'; f.red = s.feeds?.find((x) => x.name === 'owner')?.state === 'black'; }
  else if (role === 'next') f.title = 'Next >';
  else if (role === 'prev') f.title = '< Prev';
  else if (role === 'strip') { f.sub = s.layout?.strip ? 'ON' : 'OFF'; f.on = !!s.layout?.strip; }
  else if (role === 'labels') { f.sub = s.layout?.labels ? 'ON' : 'OFF'; f.on = !!s.layout?.labels; }
  else {
    const name = s.slots?.[Number(role.slice(-1)) - 1] ?? null;
    f.title = name ?? 'empty'; f.dim = !name;
    f.on = !!name && focusOn && s.layout?.focus === name;
    const st = s.feeds?.find((x) => x.name === name)?.state;
    f.red = st === 'black'; if (st === 'down') f.sub = 'offline';
  }
  if (s.obs?.connected === false) { f.dim = true; f.on = false; f.sub = 'OBS off'; }
  return f;
}

const esc = (x: string) => x.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

/** The key picture as an SVG data URI (144 x 144). */
export function faceSvg(f: Face): string {
  const bg = f.dim ? '#0e1216' : f.on ? '#1b7f46' : '#26303c';
  const fg = f.dim ? '#4d5a68' : '#ffffff';
  const size = f.title.length > 9 ? 22 : f.title.length > 6 ? 27 : 32;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="144" height="144" viewBox="0 0 144 144"><rect width="144" height="144" rx="14" fill="${bg}"/>`
    + `<text x="72" y="${f.sub ? 70 : 82}" font-family="Helvetica,Arial,sans-serif" font-size="${size}" font-weight="700" fill="${fg}" text-anchor="middle">${esc(f.title)}</text>`
    + (f.sub ? `<text x="72" y="104" font-family="Helvetica,Arial,sans-serif" font-size="24" fill="${fg}" opacity="0.85" text-anchor="middle">${esc(f.sub)}</text>` : '')
    + (f.red ? '<circle cx="120" cy="24" r="13" fill="#e5383b" stroke="#ffffff" stroke-width="3"/>' : '') + '</svg>';
  return 'data:image/svg+xml;charset=utf8,' + encodeURIComponent(svg);
}
