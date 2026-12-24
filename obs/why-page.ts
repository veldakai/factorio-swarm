// The strip below the owner's game, 1430 x 237: the agents side by side with what each does, why, and a late change of
// plan. It polls /why.json; only a changed text fades, nothing reloads or moves. Text is set with textContent only.
export const WHY_PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>why</title><style>
html,body{margin:0;padding:0;width:100vw;height:100vh;overflow:hidden;background:#0e1116;color:#e8ecf1;font-family:-apple-system,"Helvetica Neue",Arial,sans-serif}
#row{display:flex;gap:8px;height:100%;padding:6px;box-sizing:border-box}
.card{flex:1 1 0;min-width:0;background:#171c24;border-radius:8px;padding:8px 10px;box-sizing:border-box;overflow:hidden;display:flex;flex-direction:column;gap:5px}
.card.quiet{opacity:.55}
div,span{overflow-wrap:anywhere}
.head{display:flex;gap:8px;align-items:baseline;white-space:nowrap;min-width:0}
.name{font-size:21px;line-height:25px;font-weight:700;color:#ffb454}
.where{font-size:15px;color:#8d99a8;overflow:hidden;text-overflow:ellipsis;min-width:0}
.clamp{display:-webkit-box;-webkit-box-orient:vertical;overflow:hidden;flex:none;transition:opacity .5s}
.doing{font-size:21px;line-height:25px;font-weight:600;-webkit-line-clamp:2}
.why{font-size:17px;line-height:21px;color:#b9c3d0;-webkit-line-clamp:3}
.changed{font-size:15px;line-height:18px;color:#7fd1c4;-webkit-line-clamp:2;border-top:1px solid #2a323d;padding-top:5px}
.changed:empty{display:none}
.fade{opacity:0}
</style></head><body><div id="row"></div><script>
const row = document.getElementById('row'), cards = new Map();
let good = Date.now();
const el = (p, c) => { const e = document.createElement(c === 'name' || c === 'where' ? 'span' : 'div'); e.className = c; p.append(e); return e; };
function put(e, text) {
  if (e.dataset.v === text) return;
  e.dataset.v = text; e.classList.add('fade');
  setTimeout(() => { e.textContent = e.dataset.v; e.classList.remove('fade'); }, 500);
}
function make() {
  const c = el(row, 'card'), h = el(c, 'head');
  return { c, name: el(h, 'name'), where: el(h, 'where'), doing: el(c, 'clamp doing'), why: el(c, 'clamp why'), changed: el(c, 'clamp changed') };
}
function draw(state) {
  const list = state.cards.slice(0, 4);
  for (const [n, v] of cards) if (!list.some((x) => x.agent === n)) { v.c.remove(); cards.delete(n); }
  for (const x of list) {
    let v = cards.get(x.agent);
    if (!v) { v = make(); cards.set(x.agent, v); }
    v.name.textContent = x.agent; v.where.textContent = x.place + ' · ' + x.role;
    put(v.doing, x.doing); put(v.why, x.why); put(v.changed, x.changed ? 'Changed: ' + x.changed : '');
    v.c.classList.toggle('quiet', x.by === 'none');
  }
}
async function poll() {
  try {
    const r = await fetch('/why.json', { signal: AbortSignal.timeout(2500), cache: 'no-store' });
    if (!r.ok) throw new Error(r.status);
    draw(await r.json()); good = Date.now();
  } catch {
    if (Date.now() - good > 240000) for (const v of cards.values()) { put(v.doing, 'No news for a while'); put(v.why, ''); put(v.changed, ''); v.c.classList.add('quiet'); }
  }
  setTimeout(poll, 3000);
}
poll();
</script></body></html>`;
