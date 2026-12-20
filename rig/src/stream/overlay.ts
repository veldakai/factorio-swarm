// The two pages OBS shows as browser sources: the overlay (name labels, status lines and placeholder cards, drawn from the
// control server's state stream, so changing a label never touches OBS) and the plain cards (Starting soon, Be right back).
const BASE_CSS = 'html,body{margin:0;padding:0;overflow:hidden;background:transparent;font-family:-apple-system,"Helvetica Neue",Arial,sans-serif}';

/** Smallest label font on a small tile, in pixels (after labelScale). */
export const LABEL_MIN_PX = 10;

export function overlayPage(): string {
  return `<!doctype html><meta charset="utf-8"><title>swarm overlay</title><style>${BASE_CSS}
.t{position:absolute;box-sizing:border-box}
.card{background:#14181d;color:#cfd6dd;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;border:2px solid #2a323b}
.card b{font-weight:600;letter-spacing:.02em}.card i{font-style:normal;opacity:.6;margin-top:.4em}
.lab{position:absolute;left:0;bottom:0;max-width:100%;box-sizing:border-box;background:rgba(10,12,15,.72);color:#fff;padding:.28em .6em;border-top-right-radius:6px}
.lab b{font-weight:600}.lab span{opacity:.82;margin-left:.6em}
</style><div id="r"></div><script>
const LABEL_MIN_PX=${LABEL_MIN_PX};
const r=document.getElementById('r');
function show(s){const o=s.overlay;if(!o){r.innerHTML='';return}
document.body.style.width=o.canvas.w+'px';document.body.style.height=o.canvas.h+'px';
r.innerHTML=o.tiles.map(t=>{const R=t.rect,fs=Math.max(11,Math.round(R.h*0.075)),lfs=Math.max(LABEL_MIN_PX,Math.round(R.h*0.075*(o.labelScale||0.75)));
const st='left:'+R.x+'px;top:'+R.y+'px;width:'+R.w+'px;height:'+R.h+'px;font-size:'+fs+'px';
const esc=x=>String(x).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
let h='';
if(t.state==='down'||t.state==='black')h='<div class="t card" style="'+st+'"><b style="font-size:1.6em">'+esc(t.label)+'</b><i>'+(t.state==='down'?'waiting for the game window':'no picture yet')+'</i></div>';
if(o.labels)h+='<div class="t" style="'+st+';font-size:'+lfs+'px;pointer-events:none"><div class="lab" style="opacity:'+(o.labelOpacity||0.8)+'"><b>'+esc(t.label)+'</b>'+(t.line?'<span>'+esc(t.line)+'</span>':'')+'</div></div>';
return h}).join('')}
let last='';
async function poll(){try{const x=await fetch('/state',{cache:'no-store'});const t=await x.text();if(t!==last){last=t;show(JSON.parse(t))}}catch(e){}setTimeout(poll,700)}
poll();
</script>`;
}

export function cardPage(title: string): string {
  return `<!doctype html><meta charset="utf-8"><title>${title}</title><style>${BASE_CSS}
body{background:radial-gradient(circle at 30% 20%,#243040,#0d1117);color:#e6edf3;height:100vh;display:flex;align-items:center;justify-content:center}
h1{font-size:7vw;font-weight:600;letter-spacing:.03em;margin:0}p{opacity:.6;font-size:2vw}
</style><div style="text-align:center"><h1>${title}</h1><p>Factorio with AI agents</p></div>`;
}
