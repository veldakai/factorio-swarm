// The pages OBS shows as browser sources: the overlay of each scene (name labels, status lines and placeholder cards, drawn from the
// control server's state stream, so changing a label never touches OBS) and the plain cards (Starting soon, Be right back).
import { SCENE_OVERLAYS, scenesOn } from './layout.ts';

const BASE_CSS = 'html,body{margin:0;padding:0;overflow:hidden;background:transparent;font-family:-apple-system,"Helvetica Neue",Arial,sans-serif}';

/** Smallest label font on a small tile, in pixels (after labelScale). */
export const LABEL_MIN_PX = 10;

/** How often the server repeats its state to a page that guards a desktop window, and how long that page bears silence before it covers the canvas. */
export const BEAT_MS = 700, SILENT_MS = 2000;

/** The overlay page of one scene. No scene: the one all scenes shared in earlier versions, which draws what is on air (an OBS that still has its address may load it). */
export function overlayPage(scene = ''): string {
  const guarded = !!SCENE_OVERLAYS[scene]?.guarded, q = scene ? '?scene=' + encodeURIComponent(scene) : '';
  const names = guarded ? scenesOn(scene) : ['Code'];
  return `<!doctype html><meta charset="utf-8"><title>swarm overlay</title><style>${BASE_CSS}
.t{position:absolute;box-sizing:border-box}
.card{background:#14181d;color:#cfd6dd;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;border:2px solid #2a323b}
.card b{font-weight:600;letter-spacing:.02em}.card i{font-style:normal;opacity:.6;margin-top:.4em}
.lab{position:absolute;left:0;bottom:0;max-width:100%;box-sizing:border-box;background:rgba(10,12,15,.72);color:#fff;padding:.28em .6em;border-top-right-radius:6px}
.lab b{font-weight:600}.lab span{opacity:.82;margin-left:.6em}
.info{position:absolute;left:0;bottom:0;max-width:62%;box-sizing:border-box;background:#171c24;color:#e8ecf1;padding:.35em .6em .4em;border-top-right-radius:8px;line-height:1.2}
.info .h{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:#8d99a8;font-size:.8em}.info .h b{color:#ffb454;font-weight:700;font-size:1.25em;margin-right:.4em}
.info .d{font-weight:600;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden}
.info.big{top:0;bottom:auto;max-width:40%;border-radius:0 0 8px 0}
.info .w{color:#b9c3cf;font-size:.8em;margin-top:.25em;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden}
</style><div id="r"></div><script>
const LABEL_MIN_PX=${LABEL_MIN_PX};
const r=document.getElementById('r');
// The Code and Grafana scenes show a real desktop window that the control server checks all the time. When that check is gone (the server is dead or
// lost OBS), this page is the last guard: it covers the whole canvas. So it starts covered, and is uncovered only by a state that says so.
// The page holds one canvas-high frame per such scene (NAMES), each covered by itself; OBS shows one of them.
const GUARDED=${guarded},NAMES=${JSON.stringify(names)};
let canvas=null,code=GUARDED,fails=0,drawn=null;
const put=h=>{if(h!==drawn){drawn=h;r.innerHTML=h}};
const high=n=>canvas?canvas.h*n+'px':'calc(100vh*'+n+'/'+NAMES.length+')';
const covered=i=>'<div class="t card" style="left:0;top:'+(i?high(i):0)+';width:'+(canvas?canvas.w+'px':'100vw')+';height:'+high(1)+';font-size:40px"><b>'+NAMES[i]+'</b><i>back in a moment</i></div>';
const cover=()=>put(NAMES.map((_,i)=>covered(i)).join(''));
if(GUARDED)cover();
function show(s){const all=[s.overlay].concat(s.below||[]),o=all.find(x=>x);if(!o){if(GUARDED)cover();else put('');return}
canvas=o.canvas;code=GUARDED||o.tiles.some(t=>t.kind==='code');
document.body.style.width=o.canvas.w+'px';document.body.style.height=(o.height||o.canvas.h*NAMES.length)+'px';
put(NAMES.map((_,i)=>!all[i]||all[i].cover?covered(i):i?'<div class="t" style="left:0;top:'+high(i)+';width:'+canvas.w+'px;height:'+high(1)+'">'+draw(all[i])+'</div>':draw(all[i])).join(''))}
const draw=o=>o.tiles.map(t=>{const R=t.rect,fs=Math.max(11,Math.round(R.h*0.075)),lfs=Math.max(LABEL_MIN_PX,Math.round(R.h*0.075*(o.labelScale||0.75)));
const st='left:'+R.x+'px;top:'+R.y+'px;width:'+R.w+'px;height:'+R.h+'px;font-size:'+fs+'px';
const esc=x=>String(x).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
let h='';
if(t.kind!=='code'&&(t.state==='down'||t.state==='black'))h='<div class="t card" style="'+st+'"><b style="font-size:1.6em">'+esc(t.label)+'</b><i>'+(t.state==='down'?'waiting for the game window':'no picture yet')+'</i></div>';
if(o.labels&&t.info==='card')h+='<div class="t" style="'+st+';font-size:'+Math.max(LABEL_MIN_PX,Math.round(lfs*0.75))+'px;pointer-events:none"><div class="info" style="opacity:'+(o.labelOpacity||0.8)+'"><div class="h"><b>'+esc(t.feed)+'</b>'+esc(t.where||'')+'</div><div class="d">'+esc(t.line)+'</div></div></div>';
else if(o.labels&&t.info==='large')h+='<div class="t" style="'+st+';font-size:'+Math.max(LABEL_MIN_PX,Math.round(lfs*0.45))+'px;pointer-events:none"><div class="info big" style="opacity:'+(o.labelOpacity||0.8)+'"><div class="h"><b>'+esc(t.feed)+'</b>'+esc(t.where||'')+'</div>'+(t.line?'<div class="d">'+esc(t.line)+'</div>':'')+(t.why?'<div class="w">'+esc(t.why)+'</div>':'')+'</div></div>';
else if(o.labels&&t.info!=='none'&&t.kind!=='browser')h+='<div class="t" style="'+st+';font-size:'+lfs+'px;pointer-events:none"><div class="lab" style="opacity:'+(o.labelOpacity||0.8)+'"><b>'+esc(t.label)+'</b>'+(t.line?'<span>'+esc(t.line)+'</span>':'')+'</div></div>';
return h}).join('');
// The state is pushed (/events). While no stream delivers, it is asked for instead. n counts what arrived: an answer older than the last push is dropped.
let last='',heard=0,n=0,es=null,up=false;
const got=t=>{if(t!==last){show(JSON.parse(t));last=t}n++;fails=0;heard=Date.now()};
const lost=()=>{if(code){last='';cover()}};
async function poll(){const at=n;try{const t=await Promise.race([fetch('/state${q}',{cache:'no-store'}).then(x=>{if(x.ok===false)throw new Error('refused');return x.text()}),new Promise((_,no)=>setTimeout(()=>no(new Error('late')),1500))]);if(n===at)got(t)}catch(e){if(n===at&&++fails>=2)lost()}}
function connect(){if(typeof EventSource!=='function')return;const s=es=new EventSource('/events${q}');
s.onmessage=e=>{if(es!==s)return;try{got(e.data);up=true}catch(x){up=false}};
s.onerror=()=>{if(es!==s)return;up=false;if(s.readyState===2)es=null}}
async function loop(){
if(GUARDED&&up&&Date.now()-heard>=${SILENT_MS}){es.close();es=null;up=false;lost()} // an open stream that says nothing is a dead one
if(!es)connect();
if(!up)await poll();
setTimeout(loop,${BEAT_MS})}
loop();
</script>`;
}

/** The texts of the card in the Grafana scene; each is one frame of its page, in this order. */
export const CARD_NOTES = ['back in a moment', 'is starting', 'is not running'] as const;

/** Lies under a desktop window: seen beside a window of another shape, and whenever the window is hidden. One canvas-high frame per text; OBS shows one (a crop). */
export function deskCardPage(title: string, notes: readonly string[] = [CARD_NOTES[0]]): string {
  return `<!doctype html><meta charset="utf-8"><title>${title}</title><style>${BASE_CSS}
body{background:#0d1117;color:#e6edf3}div{height:calc(100vh/${notes.length});display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center}
h1{font-size:3vw;font-weight:600;margin:0}p{opacity:.6;font-size:1.3vw}
</style>${notes.map((n) => `<div><h1>${title}</h1><p>${n}</p></div>`).join('')}`;
}

export function cardPage(title: string): string {
  return `<!doctype html><meta charset="utf-8"><title>${title}</title><style>${BASE_CSS}
body{background:radial-gradient(circle at 30% 20%,#243040,#0d1117);color:#e6edf3;height:100vh;display:flex;align-items:center;justify-content:center}
h1{font-size:7vw;font-weight:600;letter-spacing:.03em;margin:0}p{opacity:.6;font-size:2vw}
</style><div style="text-align:center"><h1>${title}</h1><p>Factorio with AI agents</p></div>`;
}
