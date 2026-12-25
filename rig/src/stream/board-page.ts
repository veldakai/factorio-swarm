// The page of the Board scene: the team at a glance, 1920 x 1080 (scaled to other canvases). The corner at the bottom right stays free
// for the inset of the focused game. The control server serves it, so OBS loads it again with every start of that server; its content
// comes from the tile server (/board.json), asked every 3 s. It is never empty: the heading stands in the page itself, and without an
// answer it says so and keeps what it had. Text is set with textContent only.

/** Where the tile server answers (obs/tile-server.ts). */
export const TILE_SERVER = 'http://127.0.0.1:3031';

/** data: the address of the server that has /board.json; empty: the one the page came from. */
export const boardPage = (data = ''): string => `<!doctype html><html><head><meta charset="utf-8"><title>board</title><style>
html,body{margin:0;padding:0;height:100%;overflow:hidden;background:#0e1116!important;color:#e8ecf1;font-family:-apple-system,"Helvetica Neue",Arial,sans-serif}
#all{position:relative;width:1920px;height:1080px;transform-origin:0 0;overflow:hidden}
.box{position:absolute;box-sizing:border-box;background:#171c24;border-radius:10px;padding:16px 20px;overflow:hidden}
.clamp{display:-webkit-box;-webkit-box-orient:vertical;overflow:hidden;overflow-wrap:anywhere}
h1{position:absolute;left:20px;top:10px;margin:0;font-size:36px;line-height:44px}
#news{position:absolute;right:20px;top:16px;font-size:24px;line-height:34px;color:#8d99a8}#news.old{color:#ffb454}
h2{margin:0 0 8px;font-size:22px;line-height:26px;font-weight:600;color:#7fd1c4}
.head{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.name{font-size:36px;line-height:42px;font-weight:700;color:#ffb454;margin-right:14px}.where{font-size:24px;color:#8d99a8}
.doing{font-size:32px;line-height:38px;font-weight:600;-webkit-line-clamp:2;margin-top:6px}
.why{font-size:25px;line-height:31px;color:#b9c3d0;-webkit-line-clamp:3;margin-top:6px}
.order{font-size:21px;line-height:27px;color:#8d99a8;-webkit-line-clamp:3;margin-top:10px;border-top:1px solid #2a323d;padding-top:9px}.order:empty{display:none}
.fighting{box-shadow:inset 6px 0 #e5534b}.dead{box-shadow:inset 6px 0 #8d99a8}.quiet{opacity:.6}
.big{font-size:32px;line-height:38px;font-weight:600;-webkit-line-clamp:2}.line{font-size:24px;line-height:31px;color:#b9c3d0;-webkit-line-clamp:6;margin-top:8px}.warn{color:#ffb454}
.ev{font-size:23px;line-height:46px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.ev b{color:#ffb454;margin-right:10px}.ev i{font-style:normal;color:#8d99a8;display:inline-block;width:120px}
#wait{position:absolute;left:13px;right:13px;top:330px;text-align:center;font-size:52px;font-weight:600}#wait p{font-size:30px;font-weight:400;color:#b9c3d0}
[hidden]{display:none!important}
</style></head><body><div id="all"><h1>The team</h1><div id="news">connecting</div>
<div id="wait"><span id="w1">The board is on its way</span><p id="w2">Waiting for the first news from the team</p></div>
<div id="main" hidden><div id="agents"></div>
<div class="box" style="left:1369px;top:66px;width:538px;height:336px"><h2>Research</h2><div id="r1" class="clamp big"></div><div id="r2" class="clamp line warn" style="-webkit-line-clamp:2"></div><div id="r3" class="clamp line" style="-webkit-line-clamp:3"></div></div>
<div class="box" style="left:1369px;top:414px;width:538px;height:336px"><h2>The ship</h2><div id="s1" class="clamp line" style="font-size:27px;line-height:35px"></div><div id="s2" class="line" style="color:#8d99a8;font-size:21px"></div></div>
<div class="box" style="left:13px;top:762px;width:1344px;height:305px"><h2>Last events</h2><div id="events"></div></div></div></div><script>
const $=id=>document.getElementById(id),SERVER=${JSON.stringify(data)};
const fit=()=>{$('all').style.transform='scale('+innerWidth/1920+')'};fit();addEventListener('resize',fit);
const el=(p,tag,c,t)=>{const e=document.createElement(tag);e.className=c;e.textContent=t||'';p.append(e);return e};
const ago=ms=>{const m=Math.floor(ms/60000);return m<1?'now':m<60?m+' min ago':Math.floor(m/60)+' h ago'};
let good=0,last='';
function draw(v){
  const on=v.session&&v.agents.length>0;
  $('main').hidden=!on;$('wait').hidden=on;
  if(!on){$('w1').textContent='The team is not playing now';$('w2').textContent='The board fills by itself when the next session starts';return}
  const a=$('agents');a.replaceChildren();
  v.agents.slice(0,4).forEach((x,i)=>{const n=Math.min(4,v.agents.length),wide=n===1,tall=n<=2;
    const c=el(a,'div','box '+x.state);c.style.cssText='left:'+(13+(i%2)*678)+'px;top:'+(66+(i>1?348:0))+'px;width:'+(wide?1344:666)+'px;height:'+(tall?684:336)+'px';
    const h=el(c,'div','head');el(h,'span','name',x.agent);el(h,'span','where',[x.place,x.role,x.state==='fighting'?'fighting':x.state==='dead'?'coming back to life':''].filter(Boolean).join(' · '));
    el(c,'div','clamp doing',x.doing);el(c,'div','clamp why',x.why);el(c,'div','clamp order',x.order?'Order: '+x.order:'')});
  const r=v.research;
  $('r1').textContent=r?r.name.charAt(0).toUpperCase()+r.name.slice(1):'Nothing chosen';
  $('r2').textContent=r&&r.lacks.length?'The labs lack '+r.lacks.join(', ')+' science':'';
  $('r3').textContent=r?(r.lacks.length||!r.needs.length?'':'Needs '+r.needs.join(', ')+' science. ')+(r.next.length?'Next: '+r.next.join(', '):''):'';
  $('s1').textContent=v.ship?v.ship.text:'No news of the ship';$('s2').textContent=v.ship?v.ship.agent+', '+ago(v.at-v.ship.t):'';
  const e=$('events');e.replaceChildren();
  for(const x of v.events){const l=el(e,'div','ev');el(l,'i','',ago(v.at-x.t));el(l,'b','',x.agent);l.append(x.text)}
  if(!v.events.length)el(e,'div','ev','Nothing in the last hour');
}
async function poll(){
  try{const r=await fetch(SERVER+'/board.json',{signal:AbortSignal.timeout(2500),cache:'no-store'});if(!r.ok)throw new Error(r.status);
    const t=await r.text();if(t!==last){draw(JSON.parse(t));last=t}good=Date.now()}catch{}
  const old=Date.now()-good>20000;
  $('news').className=old?'old':'';
  $('news').textContent=!good?'no news yet, trying again':old?'no news since '+new Date(good).toTimeString().slice(0,5):'live';
  setTimeout(poll,3000);
}
poll();
</script></body></html>`;
