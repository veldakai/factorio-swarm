// One navigation for every dashboard: a full-width HTML text panel at the top (y=0, h=2),
// generated from this list. Run "node obs/nav.ts" after adding a dashboard; swarm obs check
// fails when a dashboard's panel differs from what this file generates.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const NAV_PANEL_ID = 100;
export const NAV_HEIGHT = 2;

/** The tabs in the order the owner works: overview, the work, money, the game, the evaluation, one item. */
export const TABS = [
  { uid: 'swarm-home', slug: 'home', label: 'Home', title: 'Home', purpose: 'Where the project stands right now' },
  { uid: 'swarm-live', slug: 'live', label: 'Live', title: 'Live', purpose: 'Who is doing what and why, right now' },
  { uid: 'swarm-matrix', slug: 'build-matrix', label: 'Matrix', title: 'Build matrix', purpose: 'Every track and stage, what is done and what blocks' },
  { uid: 'swarm-flow', slug: 'development-flow', label: 'Flow', title: 'Development flow', purpose: 'Who works on what, phase by phase, and what it produced' },
  { uid: 'swarm-cost', slug: 'cost', label: 'Cost', title: 'Cost', purpose: 'What a session, an item and a commit cost' },
  { uid: 'swarm-agents', slug: 'game-agents', label: 'Agents', title: 'Game agents', purpose: 'Servers, clients and the agents playing' },
  { uid: 'swarm-eval', slug: 'evaluation', label: 'Eval', title: 'Evaluation', purpose: 'Which cases pass on which seeds, and where we stand against the gate' },
  { uid: 'swarm-item', slug: 'item', label: 'Item', title: 'Item', purpose: 'One build-matrix item: phases, runs, commits, events' },
  { uid: 'swarm-host', slug: 'machine', label: 'Machine', title: 'Machine', purpose: 'What this Mac is doing: GPU, CPU, memory' },
];

/** The stream dashboards (OBS browser sources): no navigation row, no visible variables. */
export const STREAM_UIDS = ['swarm-stream-agent', 'swarm-stream-team'];

// Variables carried over to the target dashboard when the current one has them.
const SHARED_VARS = ['session', 'range', 'item'];

type Dash = { uid: string; title?: string; links?: unknown[]; panels: { id: number; type?: string; gridPos: { x: number; y: number; w: number; h: number } }[]; templating?: { list: { name: string; hide?: number }[] } };

const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');

export function navContent(d: Dash): string {
  const have = new Set((d.templating?.list ?? []).map((v) => v.name));
  const vars = SHARED_VARS.filter((v) => have.has(v)).map((v) => '&${' + v + ':queryparam}').join('');
  const tab = (t: (typeof TABS)[number]): string => {
    const active = t.uid === d.uid;
    const style = 'display:inline-block;padding:6px 16px;margin-right:4px;border-radius:6px;font-size:15px;font-weight:600;text-decoration:none;' +
      (active ? 'background:#3274d9;color:#fff;' : 'background:#22252b;color:#c7d0d9;');
    return '<a href="/d/' + t.uid + '/' + t.slug + '?orgId=1&${__url_time_range}' + vars + '" style="' + style + '"' + (active ? ' aria-current="page"' : '') + '>' + esc(t.label) + '</a>';
  };
  const me = TABS.find((t) => t.uid === d.uid);
  const purpose = me ? '<span style="margin-left:16px;color:#9fa7b3;font-size:14px"><b style="color:#e6e9ee">' + esc(me.title) + '</b> &middot; ' + esc(me.purpose) + '</span>' : '';
  return '<div style="white-space:nowrap">' + TABS.map(tab).join('') + purpose + '</div>';
}

export function navPanel(d: Dash): Record<string, unknown> {
  return {
    id: NAV_PANEL_ID, type: 'text', title: '', transparent: true,
    gridPos: { x: 0, y: 0, w: 24, h: NAV_HEIGHT },
    options: { mode: 'html', content: navContent(d) },
  };
}

/** Puts the navigation panel in place (replacing the old one), moves the rest below it. */
export function applyNav(d: Dash & Record<string, any>): void {
  const had = d.panels.some((p) => p.id === NAV_PANEL_ID);
  const others = d.panels.filter((p) => p.id !== NAV_PANEL_ID && !(p.type === 'text' && /^\[Development flow\]/.test((p as any).options?.content ?? '')));
  if (!had) for (const p of others) p.gridPos.y += NAV_HEIGHT;
  d.panels = [navPanel(d) as any, ...others];
  d.links = [];
  const me = TABS.find((t) => t.uid === d.uid);
  if (me) d.title = me.title;
}

/** Problems with the navigation of these dashboards; empty when all is as generated. */
export function navProblems(dashes: Dash[]): string[] {
  const out: string[] = [];
  for (const d of dashes) {
    if (STREAM_UIDS.includes(d.uid)) {
      if (d.panels.some((p) => p.id === NAV_PANEL_ID)) out.push(d.uid + ': a stream dashboard has no navigation panel');
      if ((d.templating?.list ?? []).some((v: { hide?: number }) => v.hide !== 2)) out.push(d.uid + ': a stream dashboard shows a variable');
      continue;
    }
    const nav = d.panels.filter((p) => p.id === NAV_PANEL_ID);
    if (nav.length !== 1) { out.push(d.uid + ': navigation panel missing; run node obs/nav.ts'); continue; }
    if (JSON.stringify(nav[0]) !== JSON.stringify(navPanel(d))) out.push(d.uid + ': navigation differs from the generated one; run node obs/nav.ts');
    if (d.panels.some((p) => p.id !== NAV_PANEL_ID && p.gridPos.y < NAV_HEIGHT)) out.push(d.uid + ': a panel sits in the navigation row');
    if ((d.links ?? []).length) out.push(d.uid + ': has dashboard links; the navigation panel replaces them');
    if (!TABS.some((t) => t.uid === d.uid)) out.push(d.uid + ': not listed in obs/nav.ts TABS');
  }
  return out;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'grafana/dashboards');
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.json')).sort()) {
    if (f.startsWith('stream-')) continue; // the stream dashboards have no navigation (obs/live.ts)
    const p = path.join(dir, f);
    const d = JSON.parse(fs.readFileSync(p, 'utf8'));
    applyNav(d);
    fs.writeFileSync(p, JSON.stringify(d, null, 2) + '\n');
    console.log('nav applied: ' + f);
  }
}
