// Dashboard page script. Pages are lists of sections; add a section by adding to a page's list.
const PURPOSE = 'AI agents that play Factorio with humans, each through its own game client.';
const LABEL = { todo: 'To do', doing: 'Doing', done: 'Done', blocked: 'Blocked' };
const ORDER = ['done', 'doing', 'blocked', 'todo'];

const data = { matrix: null, work: null, workAt: 0, env: null, activity: [], conn: 'wait', error: '' };

function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (k === 'class') el.className = v;
    else if (k === 'style') el.style.cssText = v;
    else el.setAttribute(k, v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid);
  return el;
}

const mark = (state) => h('span', { class: 'mark ' + state, role: 'img', 'aria-label': LABEL[state], title: LABEL[state] });
const bar = (done, total) => h('div', { class: 'bar', role: 'progressbar', 'aria-valuenow': done, 'aria-valuemax': total }, h('i', { style: 'width:' + (total ? (100 * done) / total : 0) + '%' }));
const items = (cell) => (cell ? cell.items : []);
const count = (list) => ({ done: list.filter((i) => i.state === 'done').length, total: list.length });

function stats(m) {
  const all = m.cells.flatMap((c) => c.items);
  const stages = m.stages.map((s) => ({ stage: s, ...count(m.cells.filter((c) => c.stage === s.id).flatMap((c) => c.items)) }));
  const current = stages.find((s) => s.done < s.total) || stages[stages.length - 1];
  return { all: count(all), stages, current };
}

// ---- sections -------------------------------------------------------------

// ---- development flow (work log) ---------------------------------------------

const PHASES = ['brief', 'build', 'review', 'fix', 'accepted', 'committed'];
const DOT = ' \xb7 ';
let ticks = []; // closures that refresh live text (time in phase, time left); rebuilt on every render

const span = (cls, text) => h('span', { class: cls }, text);
function dur(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return s + 's';
  if (s < 3600) return Math.floor(s / 60) + 'm ' + String(s % 60).padStart(2, '0') + 's';
  return Math.floor(s / 3600) + 'h ' + String(Math.floor((s % 3600) / 60)).padStart(2, '0') + 'm';
}
const ago = (iso) => (Date.now() - Date.parse(iso) < 5000 ? 'just now' : dur(Date.now() - Date.parse(iso)) + ' ago');
const usd = (n) => '$' + n.toFixed(2);
const tok = (n) => (n >= 1e6 ? (n / 1e6).toFixed(2) + 'M' : n >= 1000 ? Math.round(n / 1000) + 'k' : String(n));
const family = (id) => (id ? (id.match(/haiku|sonnet|opus|fable/) || [id.replace(/^claude-/, '')])[0] : '');
/** A span whose text is recomputed every second without re-rendering the page. */
function tick(fn, cls) {
  const el = h('span', cls ? { class: cls } : {});
  const update = () => { el.textContent = fn(); };
  update();
  ticks.push(update);
  return el;
}

function phaseTrack(w) {
  const reached = new Set(w.history.map((x) => x.phase));
  const rounds = w.history.filter((x) => x.phase === 'review').length;
  return h('div', { class: 'track-ph' }, PHASES.map((p) =>
    h('span', { class: 'ph' + (p === w.phase ? (p === 'committed' ? ' cur done' : ' cur') : reached.has(p) ? ' passed' : '') }, p, p === 'review' && rounds > 1 ? h('em', {}, 'x' + rounds) : null)));
}

function flowRow(w) {
  const received = data.workAt;
  const blocked = w.phase === 'blocked';
  const waiting = w.phase === 'accepted';
  const finished = w.phase === 'committed';
  const who = [w.agent, family(w.model)].filter(Boolean).join(DOT);
  const left = () => (w.phaseLeftMs === null ? null : w.phaseLeftMs - (Date.now() - received));
  const eta = w.etaMs === null
    ? span('muted', blocked ? 'blocked' : waiting ? 'waiting to commit' : finished ? 'committed' : '')
    : tick(() => {
      const l = left();
      return l < 0 ? 'overdue by ' + dur(-l) : '~' + dur(w.etaMs - Math.max(0, w.phaseLeftMs) + l) + ' left';
    }, w.phaseLeftMs - (Date.now() - received) < 0 ? 'over' : '');
  return h('li', { class: 'flow' + (blocked ? ' blocked' : '') },
    h('div', { class: 'what' }, h('b', {}, w.title), blocked ? span('tag', 'BLOCKED') : null, waiting ? span('tag wait', 'waiting to commit') : null,
      w.note ? span('note', w.note) : null),
    phaseTrack(w),
    span('who', who),
    h('span', { class: 'inph' }, blocked || finished ? '' : [tick(() => dur(Date.now() - Date.parse(w.since))), span('muted', ' in ' + w.phase)]),
    h('span', { class: 'eta' }, eta),
    h('span', { class: 'cost', title: w.costSource === 'measured' ? 'measured from the linked runs\' transcripts' : w.costSource === 'estimate' ? 'estimate: hand-entered spend at a blended rate' : 'no usage recorded' },
      w.costSource === 'none' ? '-' : tok(w.tokens) + ' tok' + DOT + (w.costSource === 'estimate' ? '~' : '') + usd(w.costUsd)));
}

function flowSection() {
  const w = data.work;
  if (!w) return h('section', { class: 'panel', id: 'now' }, h('h2', {}, 'In flow'), h('p', { class: 'muted' }, 'Waiting for data.'));
  const rows = w.items.filter((i) => i.phase && (i.phase !== 'committed' || Date.now() - Date.parse(i.since) < 3600_000));
  const rank = (i) => (i.phase === 'blocked' ? 0 : i.phase === 'committed' ? 2 : 1);
  rows.sort((a, b) => rank(a) - rank(b) || Date.parse(a.since) - Date.parse(b.since));
  return h('section', { class: 'panel', id: 'now' }, h('h2', {}, h('span', {}, 'In flow'), span('muted small', 'finished items stay for an hour')),
    rows.length ? h('ul', {}, rows.map(flowRow)) : h('p', { class: 'muted' }, 'Nothing in flow. Log work with: swarm work phase ITEM PHASE'));
}

function costNote(w) {
  const u = w.usage;
  const skipped = w.skipped ? ' ' + w.skipped + ' malformed log line(s) skipped.' : '';
  if (!u) return h('p', { class: 'muted small' }, 'Estimate from hand-entered spend at a blended rate; the lead\'s own usage is not included.'
    + (w.usageError ? ' Transcripts not read: ' + w.usageError : '') + skipped);
  const pct = u.measured.costUsd ? Math.round((u.lead.costUsd / u.measured.costUsd) * 100) : 0;
  return h('div', {},
    h('div', { class: 'chips' }, span('muted', 'of which'),
      h('span', { class: 'chip' }, 'lead ', h('b', {}, usd(u.lead.costUsd)), span('muted', ' ' + pct + '%')),
      h('span', { class: 'chip' }, 'runs not linked to an item ', h('b', {}, usd(u.unattributed.costUsd)))),
    h('p', { class: 'muted small' }, 'Measured from this session\'s Claude Code transcripts at per-kind token prices (' + u.linkedRuns + ' run(s) linked to items by --run, '
      + u.unlinkedRuns + ' not). Items without a linked run show a hand-entered estimate (~) at a blended rate'
      + (u.covered.costUsd ? '; those ' + usd(u.covered.costUsd) + ' lie inside the session and are not added to the total again' : '')
      + '. Transcripts are re-read every 15 s.' + skipped));
}

function totalsAndLatest() {
  const w = data.work;
  if (!w) return h('div');
  const split = (obj, name) => Object.entries(obj).sort((a, b) => b[1].costUsd - a[1].costUsd)
    .map(([k, v]) => h('span', { class: 'chip' }, name(k) + ' ', h('b', {}, usd(v.costUsd)), span('muted', ' ' + tok(v.tokens))));
  const totals = h('section', { class: 'panel' }, h('h2', {}, w.usage ? 'Cost (measured)' : 'Cost (estimate)'),
    h('div', { class: 'tot' },
      h('div', {}, span('big2', usd(w.today.costUsd)), span('muted', ' today')),
      h('div', {}, span('big2', usd(w.total.costUsd)), span('muted', ' overall' + DOT + tok(w.total.tokens) + ' tokens'))),
    h('div', { class: 'chips' }, span('muted', 'by role'), split(w.byRole, (k) => k)),
    h('div', { class: 'chips' }, span('muted', 'by model'), split(w.byModel, (k) => family(k) || k)),
    costNote(w));
  const feed = h('section', { class: 'panel' }, h('h2', {}, 'Latest'),
    w.events.length ? h('ul', {}, w.events.map((e) => h('li', { class: 'ev' },
      h('b', {}, e.item), ' ', e.phase === 'accepted' ? 'accepted, waiting to commit' : 'entered ' + e.phase,
      e.agent ? span('muted', DOT + e.agent) : null,
      e.note ? span('muted', DOT + e.note) : null,
      e.commit ? span('mono', ' ' + e.commit) : null,
      tick(() => ago(e.at), 'when'))))
      : h('p', { class: 'muted' }, 'No log events yet.'));
  return h('div', { class: 'bottom' }, totals, feed);
}

function phaseLabel(id) {
  const w = data.work && data.work.items.find((x) => x.item === id);
  return w && w.phase ? span('phase-label', w.phase === 'accepted' ? 'to commit' : w.phase) : null;
}

function matrix(m) {
  const st = stats(m);
  const legend = h('span', { class: 'legend' }, ['todo', 'doing', 'done', 'blocked'].map((s) => h('span', {}, mark(s), LABEL[s])));
  const grid = h('div', { class: 'matrix', style: 'grid-template-columns: 9.5rem repeat(' + m.stages.length + ', 1fr)' });
  grid.append(h('div', { class: 'head' }));
  for (const s of st.stages) {
    grid.append(h('div', { class: 'head' + (s.stage.id === st.current.stage.id ? ' cur' : '') },
      h('div', { class: 't' }, h('span', {}, s.stage.title), h('span', { class: 'muted' }, s.done + '/' + s.total)),
      h('div', { class: 'g' }, s.stage.goal),
      bar(s.done, s.total)));
  }
  for (const t of m.tracks) {
    grid.append(h('div', { class: 'track' }, t.title));
    for (const s of m.stages) {
      const list = items(m.cells.find((c) => c.track === t.id && c.stage === s.id));
      if (!list.length) { grid.append(h('div', { class: 'cell empty', 'aria-label': 'empty' }, '-')); continue; }
      const c = count(list);
      grid.append(h('div', { class: 'cell' },
        h('span', { class: 'count' }, c.done + '/' + c.total),
        h('ul', {}, list.map((i) => h('li', { class: i.state, title: i.id + (i.changed ? ' (changed ' + i.changed + ')' : '') },
          mark(i.state),
          h('span', { class: 'txt' }, h('span', { class: 'ttl' }, i.title), i.state === 'doing' ? phaseLabel(i.id) : null, i.note ? h('span', { class: 'note' }, i.note) : null))))));
    }
  }
  return h('section', { class: 'panel' }, h('h2', {}, h('span', {}, 'Build matrix'), legend), grid);
}

function environment() {
  const e = data.env;
  const servers = e ? e.servers.filter((s) => s.running) : [];
  const clients = e ? e.clients.filter((c) => c.running) : [];
  let body;
  if (!e) body = h('p', { class: 'muted' }, 'Waiting for data.');
  else if (!servers.length && !clients.length) body = h('p', { class: 'muted' }, 'Nothing running.');
  else body = h('ul', {},
    servers.map((s) => h('li', {}, mark('done'), h('b', {}, 'server ' + s.name), h('span', { class: 'mono' }, 'port ' + s.port))),
    clients.map((c) => h('li', {}, mark(c.bridge ? 'done' : 'doing'), h('b', {}, 'agent ' + c.agent), h('span', { class: 'mono' }, c.connect), h('span', { class: 'when' }, c.bridge ? 'bridge ok' : 'bridge not answering'))));
  return h('section', { class: 'panel' }, h('h2', {}, 'Environment'), body);
}

function activity() {
  const a = data.activity;
  return h('section', { class: 'panel' }, h('h2', {}, 'Recent activity'),
    a.length ? h('ul', {}, a.map((c) => h('li', {}, h('span', { class: 'mono' }, c.hash), h('span', { class: 'subj' }, c.subject), h('span', { class: 'when' }, c.when))))
      : h('p', { class: 'muted' }, 'No commits to show.'));
}

// ---- pages and header --------------------------------------------------------

const pages = [
  { id: 'status', title: 'Status', sections: [() => flowSection(), () => totalsAndLatest(), (m) => matrix(m), () => h('div', { class: 'bottom' }, environment(), activity())] },
];

function header(m) {
  const st = stats(m);
  const live = h('span', { class: 'live ' + data.conn }, h('i'), { on: 'live', wait: 'connecting', off: 'offline, retrying' }[data.conn]);
  const route = location.hash.slice(2) || pages[0].id;
  return h('header', {},
    h('div', { class: 'title' }, h('h1', {}, m.project), h('p', {}, PURPOSE)),
    h('div', {},
      h('div', { class: 'big' }, st.all.done + ' / ' + st.all.total, h('span', { class: 'muted', style: 'font-size:1rem;font-weight:400' }, ' done')),
      bar(st.all.done, st.all.total)),
    h('div', {},
      h('div', { class: 'stage-now' }, h('span', { class: 'muted' }, 'Current stage: '), h('b', {}, st.current.stage.title)),
      h('div', { class: 'muted' }, st.current.stage.goal),
      h('nav', {}, pages.map((p) => h('a', { href: '#/' + p.id, class: p.id === route ? 'on' : '' }, p.title)), live)));
}

function render() {
  const app = document.getElementById('app');
  if (!data.matrix) { app.replaceChildren(h('p', { class: data.error ? 'err' : 'muted' }, data.error || 'Loading...')); return; }
  const route = location.hash.slice(2);
  const page = pages.find((p) => p.id === route) || pages[0];
  ticks = [];
  app.replaceChildren(header(data.matrix), ...page.sections.map((s) => s(data.matrix)));
}

// ---- data ---------------------------------------------------------------------

async function get(url) {
  const r = await fetch(url, { cache: 'no-store' });
  if (!r.ok) throw new Error(url + ': ' + r.status + ' ' + ((await r.json().catch(() => ({}))).error || ''));
  return r.json();
}
async function refresh(what) {
  try {
    if (what.includes('matrix')) { data.matrix = await get('/api/matrix'); data.error = ''; }
    if (what.includes('work')) { data.work = await get('/api/work'); data.workAt = Date.now(); }
    if (what.includes('activity')) data.activity = await get('/api/activity');
    if (what.includes('environment')) data.env = await get('/api/environment');
  } catch (e) { data.error = e.message; }
  render();
}
function set(key, value) {
  const before = JSON.stringify(data[key]);
  data[key] = value;
  if (JSON.stringify(value) !== before) render();
}
function connect() {
  const es = new EventSource('/events');
  es.onopen = () => { set('conn', 'on'); refresh(['matrix', 'work', 'activity', 'environment']); };
  es.onerror = () => set('conn', 'off');
  es.addEventListener('matrix', (e) => { set('matrix', JSON.parse(e.data)); data.error = ''; refresh(['activity']); });
  es.addEventListener('work', (e) => { data.work = JSON.parse(e.data); data.workAt = Date.now(); render(); refresh(['activity']); });
  es.addEventListener('environment', (e) => set('env', JSON.parse(e.data)));
}

window.addEventListener('hashchange', render);
setInterval(() => refresh(['activity']), 30000);
setInterval(() => ticks.forEach((f) => f()), 1000);
render();
refresh(['matrix', 'work', 'activity', 'environment']);
if (!location.search.includes('static')) connect(); // ?static: one snapshot, no live connection (for screenshots)
