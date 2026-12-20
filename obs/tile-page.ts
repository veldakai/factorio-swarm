// The page of the stream team tile: one calm card per agent, drawn from /state.json. Text goes in with textContent only, so game text cannot inject markup.
export const PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Team</title>
<style>
  :root { --u: min(1vw, 1.78vh); --bg: #0e1116; --card: #161b22; --ink: #f1f5f9; --mute: #a3b1c2; --teal: #5eead4; --amber: #fbbf24; }
  * { box-sizing: border-box; margin: 0; }
  html, body { width: 100%; height: 100%; background: var(--bg); color: var(--ink); overflow: hidden;
    font: 500 calc(var(--u) * 3) / 1.2 -apple-system, "Helvetica Neue", Arial, sans-serif; }
  main { display: flex; flex-direction: column; height: 100%; padding: calc(var(--u) * 1.4); gap: calc(var(--u) * 1.2); }
  #cards { flex: 1; min-height: 0; display: grid; gap: calc(var(--u) * 1.2); grid-template-columns: 1fr; grid-auto-rows: 1fr; }
  #cards.many { grid-template-columns: 1fr 1fr; }
  @media (min-width: 1200px) { #cards.two { grid-template-columns: 1fr 1fr; } #cards { align-content: center; grid-auto-rows: auto; } .card { padding: calc(var(--u) * 3) calc(var(--u) * 2.4); } }
  .card { background: var(--card); border-radius: calc(var(--u) * 1.2); padding: calc(var(--u) * 1.4) calc(var(--u) * 1.8); display: flex; flex-direction: column; justify-content: center; gap: calc(var(--u) * .6); min-height: 0; overflow: hidden; transition: opacity .6s; }
  .card.stopped, .card.starting { opacity: .55; }
  .head { display: flex; align-items: baseline; gap: calc(var(--u) * 1.2); white-space: nowrap; }
  .name { font-weight: 800; font-size: calc(var(--u) * 4.2); color: var(--teal); }
  .role { font-size: calc(var(--u) * 3.3); color: var(--mute); overflow: hidden; text-overflow: ellipsis; }
  .prog { margin-left: auto; font-size: calc(var(--u) * 3.2); font-weight: 700; color: var(--teal); font-variant-numeric: tabular-nums; }
  .now { font-weight: 700; font-size: calc(var(--u) * 4.4); line-height: 1.12; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
  .act { font-size: calc(var(--u) * 3.6); color: var(--mute); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .bar { height: calc(var(--u) * .8); border-radius: 99px; background: #263040; overflow: hidden; }
  .bar i { display: block; height: 100%; background: var(--teal); border-radius: 99px; transition: width 1s; }
  .many .name { font-size: calc(var(--u) * 3.4); } .many .role, .many .prog { font-size: calc(var(--u) * 2.6); }
  .many .now { font-size: calc(var(--u) * 3.4); } .many .act { font-size: calc(var(--u) * 2.7); }
  #foot { color: var(--amber); font-size: calc(var(--u) * 3.1); font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-height: calc(var(--u) * 3.8); transition: opacity .6s; }
  #foot:empty { opacity: 0; }
  .t { transition: opacity .4s; }
</style></head>
<body><main><div id="cards"></div><div id="foot"></div></main>
<script>
const cards = document.getElementById('cards'), foot = document.getElementById('foot');
const mk = (cls, tag) => { const e = document.createElement(tag || 'div'); e.className = cls; return e; };
const set = (e, v) => { if (e.textContent !== v) e.textContent = v; };
const made = new Map();
function card(a) {
  let c = made.get(a);
  if (c) return c;
  const el = mk('card'), head = mk('head'), name = mk('name'), role = mk('role'), prog = mk('prog'), now = mk('now t'), act = mk('act t'), bar = mk('bar'), fill = document.createElement('i');
  bar.append(fill); head.append(name, role, prog); el.append(head, now, act, bar);
  c = { el, name, role, prog, now, act, bar, fill }; made.set(a, c);
  return c;
}
function draw(s) {
  const names = s.cards.map((c) => c.agent);
  cards.className = names.length > 2 ? 'many' : names.length === 2 ? 'two' : '';
  for (const k of [...made.keys()]) if (!names.includes(k)) { made.get(k).el.remove(); made.delete(k); }
  for (const a of s.cards) {
    const c = card(a.agent);
    if (!c.el.parentNode) cards.append(c.el);
    c.el.className = 'card ' + a.state;
    set(c.name, a.agent); set(c.role, a.role); set(c.now, a.now); set(c.act, a.activity);
    const has = typeof a.total === 'number' && a.total > 0;
    c.prog.style.display = c.bar.style.display = has ? '' : 'none';
    if (has) { set(c.prog, a.done + '/' + a.total); c.fill.style.width = Math.min(100, 100 * a.done / a.total) + '%'; }
  }
  set(foot, s.footer || '');
}
async function tick() {
  try { const r = await fetch('state.json' + location.search, { cache: 'no-store' }); if (r.ok) draw(await r.json()); } catch (e) { /* keep what is shown */ }
}
tick(); setInterval(tick, 2000);
</script></body></html>`;
