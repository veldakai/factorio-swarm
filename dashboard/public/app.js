// Dashboard page script. Pages are lists of sections; add a section by adding to a page's list.
const PURPOSE = 'AI agents that play Factorio with humans, each through its own game client.';
const LABEL = { todo: 'To do', doing: 'Doing', done: 'Done', blocked: 'Blocked' };
const ORDER = ['done', 'doing', 'blocked', 'todo'];

const data = { matrix: null, env: null, activity: [], conn: 'wait', error: '' };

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

function now(m) {
  const title = (id, list) => (list.find((x) => x.id === id) || { title: id }).title;
  const rows = m.cells.flatMap((c) => c.items.filter((i) => i.state === 'doing' || i.state === 'blocked').map((i) => ({ i, c })));
  rows.sort((a, b) => ORDER.indexOf(a.i.state) - ORDER.indexOf(b.i.state));
  return h('section', { class: 'panel', id: 'now' },
    h('h2', {}, 'Now'),
    rows.length
      ? h('ul', {}, rows.map(({ i, c }) => h('li', {}, mark(i.state), h('span', {}, h('b', {}, i.title), ' ', h('span', { class: 'where' }, title(c.track, m.tracks) + ' / ' + title(c.stage, m.stages) + (i.note ? ' - ' + i.note : ''))))))
      : h('p', { class: 'muted' }, 'Nothing in progress or blocked.'));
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
          h('span', { class: 'txt' }, h('span', { class: 'ttl' }, i.title), i.note ? h('span', { class: 'note' }, i.note) : null))))));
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
  { id: 'status', title: 'Status', sections: [(m) => now(m), (m) => matrix(m), () => h('div', { class: 'bottom' }, environment(), activity())] },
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
  es.onopen = () => { set('conn', 'on'); refresh(['matrix', 'activity', 'environment']); };
  es.onerror = () => set('conn', 'off');
  es.addEventListener('matrix', (e) => { set('matrix', JSON.parse(e.data)); data.error = ''; refresh(['activity']); });
  es.addEventListener('environment', (e) => set('env', JSON.parse(e.data)));
}

window.addEventListener('hashchange', render);
setInterval(() => refresh(['activity']), 30000);
render();
refresh(['matrix', 'activity', 'environment']);
if (!location.search.includes('static')) connect(); // ?static: one snapshot, no live connection (for screenshots)
