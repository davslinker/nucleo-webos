/* SPDX-License-Identifier: AGPL-3.0-or-later */

/* ================= UI ================= */
const sheet=$('#sheet');
const obEl=id=>$(`.ob[data-id="${id}"]`,sheet);
const isEditing=()=>!!S.edit&&document.activeElement&&document.activeElement.isContentEditable;
let USERFONTS=[];
const fontList=()=>FONTS.concat(USERFONTS.map(f=>[f.n,`"${f.n}",sans-serif`,'Your fonts']));
const fontOpts=()=>{const g={};fontList().forEach(([n,v,k])=>{(g[k||'Fonts']=g[k||'Fonts']||[]).push(`<option value="${esc(v)}">${esc(n)}</option>`)});return Object.entries(g).map(([k,a])=>`<optgroup label="${k}">${a.join('')}</optgroup>`).join('')};
const resolveFont=f=>f==='@head'?deck.theme.head:(!f||f==='@body')?deck.theme.body:f;

/* ---------- dialog & popups ---------- */
function closeDlg(){$('#mback').style.display='none';$('#modal').innerHTML=''}
function dlg(title,body,btns,onopen){const m=$('#modal');m.innerHTML=`<h3>${title}</h3><div class="mb"></div><div class="modalactions"></div>`;const mb=$('.mb',m);if(typeof body==='string')mb.innerHTML=body;else mb.append(body);
 (btns||[{t:'Close'}]).forEach(b=>{const x=document.createElement('button');x.textContent=b.t;if(b.p)x.className='primary';x.onclick=()=>{if(b.fn&&b.fn()===false)return;if(!b.keep)closeDlg()};$('.modalactions',m).append(x)});
 $('#mback').style.display='flex';if(onopen)onopen(m);const f=$('input.txt,textarea.txt',m);if(f)setTimeout(()=>{f.focus();f.select&&f.select()},30);return m}
$('#mback').addEventListener('mousedown',e=>{if(e.target.id==='mback')closeDlg()});
function ask(title,label,val,cb,ok){dlg(title,`<label>${esc(label)}<input class="txt" id="askv" value="${esc(val)}"></label>`,[{t:'Cancel'},{t:ok||'OK',p:1,fn:()=>{const v=$('#askv').value.trim();if(!v)return false;cb(v)}}],m=>$('#askv').addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();const v=$('#askv').value.trim();if(v){cb(v);closeDlg()}}}))}
function confirmDlg(title,msg,cb,ok,v){dlg(title,`<p>${esc(TR(msg,v))}</p>`,[{t:'Cancel'},{t:ok||'OK',p:1,fn:()=>{cb()}}])}
let popFor=null;
function popup(anchor,html,mount,key){const p=$('#tpop');if(popFor===key&&p.classList.contains('open')){closePop();return}popFor=key;p.innerHTML=html;p.classList.add('open');const r=anchor.getBoundingClientRect();p.style.left=Math.min(r.left,innerWidth-p.offsetWidth-8)+'px';p.style.top=(r.bottom+4)+'px';if(mount)mount(p)}
function closePop(){const p=$('#tpop');p.classList.remove('open');popFor=null}
document.addEventListener('pointerdown',e=>{if(!e.target.closest('#tpop')&&!e.target.closest('[data-pop]'))closePop();if(!e.target.closest('.menuwrap'))$$('.menu.open').forEach(m=>m.classList.remove('open'));if(!e.target.closest('#cmenu'))$('#cmenu').style.display='none'},true);
function ctxMenu(x,y,items){const c=$('#cmenu');c.innerHTML=items.map(i=>i==='-'?'<hr>':`<button data-a="${i[1]}">${esc(i[0])}${i[2]?`<kbd>${i[2]}</kbd>`:''}</button>`).join('');c.style.display='block';c.style.left=Math.min(x,innerWidth-c.offsetWidth-6)+'px';c.style.top=Math.min(y,innerHeight-c.offsetHeight-6)+'px';c.onclick=e=>{const b=e.target.closest('button');if(!b)return;c.style.display='none';runAct(b.dataset.a)}}

/* colour picker */
function openColor(anchor,cur,cb,o){o=o||{};const toks=Object.keys(TOKS).map(t=>`<i data-c="${t}" title="${TOKN[t]}" style="background:${deck.theme[t]}"></i>`).join('');
 popup(anchor,`<div class="swlab">Theme colours</div><div class="swgrid">${toks}</div><div class="swlab">Colours</div><div class="swgrid">${PALETTE.map(c=>`<i data-c="${c}" title="${c}" style="background:${c}"></i>`).join('')}</div><div class="swrow"><input type="color" id="cpc" value="${/^#[0-9a-f]{6}$/i.test(rc(cur)||'')?rc(cur):'#2864c5'}" style="width:40px;height:28px;padding:0;border:0"><span class="muted" style="font-size:12px">Custom</span>${o.none?'<button data-c="none" style="margin-left:auto;padding:3px 8px">None</button>':''}</div>`,p=>{p.onclick=e=>{const i=e.target.closest('[data-c]');if(i){cb(i.dataset.c);closePop()}};const ci=$('#cpc',p);ci.oninput=()=>cb(ci.value,1);ci.onchange=()=>{cb(ci.value);closePop()}},'col'+(o.key||''))}

/* ---------- menus ---------- */
const MENUS={
 File:[['New presentation','new'],['Open…','open','Ctrl+O'],['Save','save','Ctrl+S'],['Save as…','saveas','Ctrl+Shift+S'],'-',['Export as PDF / print…','pdf','Ctrl+P'],'-',['Manage fonts…','fonts'],['Settings…','settings'],'-',['Delete this draft…','delDeck']],
 Edit:[['Undo','undo','Ctrl+Z'],['Redo','redo','Ctrl+Y'],'-',['Cut','cut','Ctrl+X'],['Copy','copy','Ctrl+C'],['Paste','paste','Ctrl+V'],['Duplicate','dup','Ctrl+D'],['Delete','del','Del'],['Select all','selall','Ctrl+A']],
 Insert:[['Text box','tool:text'],['Image…','image'],['Shape…','shapepop'],['Line','tool:line'],['Arrow','tool:arrow'],['Table…','tablepop'],['Chart…','chartpop'],'-',['Link…','link'],['Slide number & footer…','footer']],
 Slide:[['New slide','newslide','Ctrl+M'],['Duplicate slide','dupslide'],['Delete slide','delslide'],['Move slide up','mvup'],['Move slide down','mvdown'],['Skip slide in show','skipslide'],'-',['Layout…','layoutpop'],['Theme…','theme'],['Background colour…','bg'],['Background picture…','bgimg'],['Page setup…','size'],['Transition & animations','tabAnim']],
 Arrange:[['Bring to front','front'],['Bring forward','fwd'],['Send backward','bwd'],['Send to back','back'],'-',['Align left','al'],['Align centre','ac'],['Align right','ar'],['Align top','at'],['Align middle','am'],['Align bottom','ab'],['Distribute horizontally','dh'],['Distribute vertically','dv'],'-',['Flip horizontal','flipH'],['Flip vertical','flipV'],['Rotate 90°','rot90'],['Lock / unlock','lock']],
 View:[['Present from start','play','F5'],['Present from this slide','playcur','Shift+F5'],'-',['Zoom in','zin','Ctrl +'],['Zoom out','zout','Ctrl -'],['Fit to window','fit'],['Zoom 100%','z100'],'-',['Toggle grid','grid'],['Toggle snapping','snap'],'-',['Show / hide slide panel','tpL'],['Show / hide format panel','tpR'],['Show / hide speaker notes','tpN'],'-',['Slide panel larger','lwp'],['Slide panel smaller','lwm'],['Format panel larger','rwp'],['Format panel smaller','rwm'],['Notes taller','nhp'],['Notes shorter','nhm'],['Reset panel layout','plreset']],
 Help:[['Keyboard shortcuts','keys'],['About Present','about']]
};
function buildMenus(){const w=$('#menus');w.innerHTML='';Object.entries(MENUS).forEach(([n,items])=>{const d=document.createElement('div');d.className='menuwrap';d.innerHTML=`<button>${n}</button><div class="menu">${items.map(i=>i==='-'?'<hr>':`<button data-a="${i[1]}">${esc(i[0])}${i[2]?`<kbd>${i[2]}</kbd>`:''}</button>`).join('')}</div>`;const b=$('button',d),m=$('.menu',d);b.onclick=()=>{const o=m.classList.contains('open');$$('.menu.open').forEach(x=>x.classList.remove('open'));if(!o)m.classList.add('open')};m.onclick=e=>{const x=e.target.closest('button[data-a]');if(!x)return;m.classList.remove('open');runAct(x.dataset.a,x)};w.append(d)})}

/* ---------- toolbar ---------- */
function buildToolbar(){const tb=$('#toolbar');const B=(a,ic,t,cls)=>`<button data-a="${a}" title="${t}" class="${cls||''}" data-nomd>${ico(ic)}</button>`;
 tb.innerHTML=`<div class="tg">${B('undo','undo','Undo (Ctrl+Z)')}${B('redo','redo','Redo (Ctrl+Y)')}</div>
 <div class="tg">${B('tool:text','text','Text box')}<button data-a="shapepop" data-pop title="Shapes">${ico('shape')}</button>${B('tool:arrow','arrow','Arrow')}${B('tool:line','line','Line')}${B('image','image','Picture')}<button data-a="tablepop" data-pop title="Table">${ico('table')}</button><button data-a="chartpop" data-pop title="Chart">${ico('chart')}</button></div>
 <div class="tg"><select id="fontSel" title="Font" style="width:118px"></select><button data-a="szm" title="Smaller" data-nomd>−</button><input class="sz" id="szIn" title="Font size (px). Type a number and press Enter" value="28"><button data-a="szp" title="Bigger" data-nomd>+</button></div>
 <div class="tg"><button data-a="b" title="Bold (Ctrl+B)" data-nomd><b>B</b></button><button data-a="i" title="Italic (Ctrl+I)" data-nomd><i>I</i></button><button data-a="u" title="Underline (Ctrl+U)" data-nomd><u>U</u></button><button data-a="s" title="Strikethrough" data-nomd><s>S</s></button><button class="cbtn" data-a="tcol" data-pop title="Text colour" data-nomd><b>A</b><i id="tcolI" style="color:#202633"></i></button><button class="cbtn" data-a="hcol" data-pop title="Highlight" data-nomd>${ico('stroke','fill:#f4c20d33')}<i id="hcolI" style="color:#f4c20d"></i></button></div>
 <div class="tg">${B('alL','left','Align text left')}${B('alC','center','Centre')}${B('alR','right','Align text right')}${B('ul','ul','Bullets')}${B('ol','ol','Numbering')}</div>
 <div class="tg">${B('dup','copy','Duplicate (Ctrl+D)')}${B('del','trash','Delete')}</div>
 <div class="tg"><button class="wide" data-a="tabAnim" title="Animations & interactions">${ico('anim')} Animate</button></div>`;
 const fs=$('#fontSel');fs.innerHTML=fontOpts();
 fs.onchange=()=>{fmt('font',fs.value)};
 const sz=$('#szIn');sz.onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();sz._t=Date.now();fmt('size',+sz.value)}};sz.onchange=()=>{if(Date.now()-(sz._t||0)<500)return;fmt('size',+sz.value)};
 tb.onclick=e=>{const b=e.target.closest('button[data-a]');if(b)runAct(b.dataset.a,b)}}

/* ---------- action dispatcher ---------- */
const ACT={};
function runAct(a,btn){if(a.startsWith('tool:')){setTool(S.tool===a.slice(5)?null:a.slice(5));return}const f=ACT[a];if(f)f(btn);else console.warn('no action',a)}
function setTool(t){S.tool=t;document.body.classList.toggle('tool-draw',!!t);$$('#toolbar [data-a^="tool:"]').forEach(b=>b.classList.toggle('on',b.dataset.a==='tool:'+t));if(t)toast({text:'Drag on the slide to draw a text box',line:'Drag on the slide to draw a line',arrow:'Drag on the slide to draw an arrow'}[t]||'Drag on the slide to draw the shape (Esc to cancel)')}

/* ---------- stage, zoom ---------- */
function setZoom(z,keepFit){S.zoom=clamp(z,.2,3);if(!keepFit)S.fit=false;const box=$('#sheetbox');box.style.width=deck.w*S.zoom+'px';box.style.height=deck.h*S.zoom+'px';sheet.style.transform=`scale(${S.zoom})`;sheet.style.setProperty('--z',S.zoom);$('#zoomr').value=Math.round(S.zoom*100);$('#zval').textContent=Math.round(S.zoom*100)+'%'}
function fitZoom(){const w=$('#stagewrap');S.fit=true;setZoom(Math.min((w.clientWidth-44)/deck.w,(w.clientHeight-44)/deck.h),true)}
function renderStage(){const r=renderSlide(cs());sheet.style.cssText=r.style.cssText;sheet.style.width=deck.w+'px';sheet.style.height=deck.h+'px';sheet.className='slide ed';sheet.replaceChildren(...r.childNodes);
 if(SET.grid){const g=document.createElement('div');g.className='grid';sheet.append(g)}
 const gl=document.createElement('div');gl.id='guides';sheet.append(gl);const sl=document.createElement('div');sl.id='selwrap';sheet.append(sl);
 setZoom(S.fit?Math.min(($('#stagewrap').clientWidth-44)/deck.w,($('#stagewrap').clientHeight-44)/deck.h):S.zoom,S.fit);fitAll(sheet);
 if(S.edit&&obEl(S.edit))S.edit=null;drawSel()}
function reObjs(ids){(ids||S.sel).forEach(id=>{const o=getObj(id);if(o)rerenderObj(o)});drawSel();thumbSoon();renderProps()}
function rerenderObj(o){const old=obEl(o.id);if(!old)return;const n=objEl(o,{});old.replaceWith(n);fitText(n);return n}

/* ---------- selection overlay ---------- */
const HND=[[-1,-1],[0,-1],[1,-1],[1,0],[1,1],[0,1],[-1,1],[-1,0]],CUR={'-1,-1':'nwse-resize','0,-1':'ns-resize','1,-1':'nesw-resize','1,0':'ew-resize','1,1':'nwse-resize','0,1':'ns-resize','-1,1':'nesw-resize','-1,0':'ew-resize'};
function drawSel(){const w=$('#selwrap');if(!w)return;w.innerHTML='';const os=selObjs();if(!os.length||S.tool==='x')return;
 os.forEach(o=>{const b=document.createElement('div');b.className='selbox';const hh=o.t==='line'?Math.max(o.h,0):o.h;b.style.cssText=`left:${o.x}px;top:${o.y}px;width:${o.w}px;height:${hh}px;transform:rotate(${o.r||0}deg)`;if(o.lock)b.style.borderStyle='dashed';
  if(os.length===1&&!S.edit&&!o.lock){HND.forEach(([hx,hy])=>{const h=document.createElement('div');h.className='hnd';h.dataset.d=hx+','+hy;h.style.cssText=`left:${(hx+1)*50}%;top:${(hy+1)*50}%;cursor:${CUR[hx+','+hy]}`;b.append(h)});const r=document.createElement('div');r.className='rline';b.append(r);const rh=document.createElement('div');rh.className='hnd rot';rh.dataset.d='rot';rh.style.cssText=`left:50%;top:calc(-26px/var(--z))`;b.append(rh)}
  w.append(b)});updToolbar()}

/* ---------- pointer interactions ---------- */
let drag=null;
const P=ev=>{const r=sheet.getBoundingClientRect();return[(ev.clientX-r.left)/S.zoom,(ev.clientY-r.top)/S.zoom]};
sheet.addEventListener('pointerdown',e=>{if(e.button===2)return;const t=e.target;
 if(S.edit&&t.closest('.ob.editing'))return;
 const hn=t.closest('.hnd');if(hn){startHandle(e,hn);return}
 if(S.tool){startDraw(e);return}
 if(S.edit)exitEdit();
 const ob=t.closest('.ob:not(.ftr)');
 if(ob){const id=ob.dataset.id,multi=e.shiftKey||e.ctrlKey||e.metaKey,was=S.sel.length===1&&S.sel[0]===id;
  if(multi){S.sel=S.sel.includes(id)?S.sel.filter(x=>x!==id):[...S.sel,id]}else if(!S.sel.includes(id))S.sel=[id];
  drawSel();renderProps();if(S.sel.includes(id))startMove(e,was)}
 else{if(!(e.shiftKey))S.sel=[];drawSel();renderProps();startBand(e)}});
sheet.addEventListener('dblclick',e=>{const ob=e.target.closest('.ob:not(.ftr)');if(!ob||S.tool)return;const o=getObj(ob.dataset.id);if(o&&['text','shape','table'].includes(o.t)&&!o.lock)startEdit(o.id,e)});
sheet.addEventListener('contextmenu',e=>{e.preventDefault();const ob=e.target.closest('.ob:not(.ftr)');if(ob&&!S.sel.includes(ob.dataset.id)){S.sel=[ob.dataset.id];drawSel();renderProps()}
 ctxMenu(e.clientX,e.clientY,S.sel.length?[['Cut','cut','Ctrl+X'],['Copy','copy','Ctrl+C'],['Duplicate','dup','Ctrl+D'],['Delete','del','Del'],'-',['Bring to front','front'],['Send to back','back'],['Lock / unlock','lock'],'-',['Animate…','tabAnim']]:[['Paste','paste','Ctrl+V'],['New slide','newslide'],['Background…','bg'],['Select all','selall']])});
function trackDrag(e,move,up){e.preventDefault();const mv=ev=>move(ev),u=ev=>{removeEventListener('pointermove',mv);removeEventListener('pointerup',u);removeEventListener('pointercancel',u);up(ev)};addEventListener('pointermove',mv);addEventListener('pointerup',u);addEventListener('pointercancel',u)}
function startMove(e,wasSole){const os=selObjs().filter(o=>!o.lock),p0=P(e);if(!os.length)return;const st=os.map(o=>({o,x:o.x,y:o.y}));let moved=false;const others=cs().objs.filter(o=>!S.sel.includes(o.id));
 trackDrag(e,ev=>{const[px,py]=P(ev);let dx=px-p0[0],dy=py-p0[1];if(!moved&&Math.hypot(dx,dy)*S.zoom<4)return;moved=true;if(ev.shiftKey){if(Math.abs(dx)>Math.abs(dy))dy=0;else dx=0}
  const bx=Math.min(...st.map(s=>s.x+dx)),by=Math.min(...st.map(s=>s.y+dy)),bx2=Math.max(...st.map(s=>s.x+dx+s.o.w)),by2=Math.max(...st.map(s=>s.y+dy+s.o.h));
  const g=SET.snap&&!ev.altKey?snapBox(bx,by,bx2,by2,others):{dx:0,dy:0,gx:[],gy:[]};dx+=g.dx;dy+=g.dy;drawGuides(g);
  st.forEach(s=>{s.o.x=Math.round(s.x+dx);s.o.y=Math.round(s.y+dy);const e2=obEl(s.o.id);if(e2){e2.style.left=s.o.x+'px';e2.style.top=s.o.y+'px'}});drawSel()},
  ev=>{drawGuides(null);if(moved){commit();thumbSoon();renderProps()}else if(wasSole&&S.sel.length===1&&['text','shape'].includes(getObj(S.sel[0]).t)&&e.target.closest('.tx'))startEdit(S.sel[0],ev)})}
function snapBox(x1,y1,x2,y2,others){const T=6/S.zoom,xs=[0,deck.w/2,deck.w],ys=[0,deck.h/2,deck.h];others.forEach(o=>{xs.push(o.x,o.x+o.w/2,o.x+o.w);ys.push(o.y,o.y+o.h/2,o.y+o.h)});
 const best=(vals,cands)=>{let b=null;vals.forEach(v=>cands.forEach(c=>{const d=c-v;if(Math.abs(d)<=T&&(!b||Math.abs(d)<Math.abs(b.d)))b={d,at:c}}));return b};
 const bx=best([x1,(x1+x2)/2,x2],xs),by=best([y1,(y1+y2)/2,y2],ys);return{dx:bx?bx.d:0,dy:by?by.d:0,gx:bx?[bx.at]:[],gy:by?[by.at]:[]}}
function drawGuides(g){const el=$('#guides');if(!el)return;el.innerHTML='';if(!g)return;g.gx.forEach(x=>el.insertAdjacentHTML('beforeend',`<div class="guide" style="left:${x}px;top:0;width:${1/S.zoom}px;height:${deck.h}px"></div>`));g.gy.forEach(y=>el.insertAdjacentHTML('beforeend',`<div class="guide" style="top:${y}px;left:0;height:${1/S.zoom}px;width:${deck.w}px"></div>`))}
function startHandle(e,hn){const o=getObj(S.sel[0]);if(!o)return;const d=hn.dataset.d,p0=P(e),s0={x:o.x,y:o.y,w:o.w,h:o.h,r:o.r||0},cx=o.x+o.w/2,cy=o.y+o.h/2;
 if(d==='rot'){trackDrag(e,ev=>{const[px,py]=P(ev);let a=Math.atan2(py-cy,px-cx)*180/Math.PI+90;if(ev.shiftKey)a=Math.round(a/15)*15;a=((a%360)+360)%360;[0,90,180,270,360].forEach(k=>{if(Math.abs(a-k)<3)a=k%360});o.r=Math.round(a);const el=obEl(o.id);if(el)el.style.transform=`rotate(${o.r}deg)`;drawSel()},()=>{commit();thumbSoon();renderProps()});return}
 const[hx,hy]=d.split(',').map(Number),rad=s0.r*Math.PI/180,cos=Math.cos(rad),sin=Math.sin(rad),minS=o.t==='line'?0:12;
 trackDrag(e,ev=>{const[px,py]=P(ev),dx=px-p0[0],dy=py-p0[1],ldx=dx*cos+dy*sin,ldy=-dx*sin+dy*cos;let nw=s0.w+hx*ldx,nh=s0.h+hy*ldy;if(!hx)nw=s0.w;if(!hy)nh=s0.h;
  if(hx&&hy&&(ev.shiftKey||(o.t==='image'&&!ev.altKey))&&s0.h>0){const ra=s0.w/s0.h;if(Math.abs(nw/s0.w)>Math.abs(nh/s0.h))nh=nw/ra;else nw=nh*ra}
  nw=Math.max(minS,nw);nh=Math.max(minS,nh);const lx=hx*(nw-s0.w)/2,ly=hy*(nh-s0.h)/2,ncx=cx+lx*cos-ly*sin,ncy=cy+lx*sin+ly*cos;
  o.w=Math.round(nw);o.h=Math.round(nh);o.x=Math.round(ncx-o.w/2);o.y=Math.round(ncy-o.h/2);rerenderObj(o);drawSel()},()=>{commit();thumbSoon();renderProps()})}
function startBand(e){const p0=P(e),b=document.createElement('div');b.className='band';$('#selwrap').append(b);const base=e.shiftKey?[...S.sel]:[];let moved=false;
 trackDrag(e,ev=>{const[px,py]=P(ev);if(Math.hypot(px-p0[0],py-p0[1])*S.zoom>3)moved=true;const x=Math.min(p0[0],px),y=Math.min(p0[1],py),w=Math.abs(px-p0[0]),h=Math.abs(py-p0[1]);b.style.cssText=`left:${x}px;top:${y}px;width:${w}px;height:${h}px`;
  const hit=cs().objs.filter(o=>o.x<x+w&&o.x+o.w>x&&o.y<y+h&&o.y+Math.max(o.h,6)>y).map(o=>o.id);S.sel=[...new Set([...base,...hit])];$$('.selbox',$('#selwrap')).forEach(n=>{if(n!==b)n.remove()});os_outline()},()=>{b.remove();drawSel();renderProps()})}
function os_outline(){const w=$('#selwrap');selObjs().forEach(o=>{const b=document.createElement('div');b.className='selbox';b.style.cssText=`left:${o.x}px;top:${o.y}px;width:${o.w}px;height:${o.h}px;transform:rotate(${o.r||0}deg)`;w.append(b)})}
function startDraw(e){const tool=S.tool,p0=P(e);let o;const mk=(x,y,w,h)=>{if(tool==='text')return mkText({x,y,w,h,fit:0});if(tool==='line'||tool==='arrow')return mkObj('line',{x,y,w,h,stroke:'fg',sw:4,he:tool==='arrow'?'arrow':'none',hs:'none',dash:'',fx:0,fy:0});if(tool.startsWith('shape:'))return mkShape(tool.slice(6),{x,y,w,h})};
 const box=document.createElement('div');box.className='band';$('#selwrap').append(box);let moved=false;
 trackDrag(e,ev=>{const[px,py]=P(ev);moved=moved||Math.hypot(px-p0[0],py-p0[1])*S.zoom>5;let x=Math.min(p0[0],px),y=Math.min(p0[1],py),w=Math.abs(px-p0[0]),h=Math.abs(py-p0[1]);if(ev.shiftKey&&(tool.startsWith('shape:')||tool==='text')){w=h=Math.max(w,h)}box.style.cssText=`left:${x}px;top:${y}px;width:${w}px;height:${h}px`;box._r=[x,y,w,h,px<p0[0],py<p0[1]]},
  ev=>{box.remove();let[x,y,w,h,fx,fy]=box._r||[p0[0],p0[1],0,0];const isLine=tool==='line'||tool==='arrow';
   if(!moved){const dw=isLine?300:tool==='text'?400:240,dh=isLine?0:tool==='text'?70:150;x=p0[0]-dw/2;y=p0[1]-dh/2;w=dw;h=dh}
   o=mk(Math.round(x),Math.round(y),Math.round(Math.max(w,isLine?0:30)),Math.round(Math.max(h,isLine?0:20)));if(isLine){o.fx=fx?1:0;o.fy=fy?1:0;if(moved&&h<8&&w>=8)o.h=0}
   addObj(o);setTool(null);if(o.t==='text'||o.t==='shape')startEdit(o.id)})}
function addObj(o,noSel){cs().objs.push(o);const el=objEl(o,{});$('#guides').before(el);fitText(el);if(!noSel){S.sel=[o.id]}drawSel();renderProps();commit();thumbSoon()}

/* ---------- text editing ---------- */
let savedRange=null;
document.addEventListener('selectionchange',()=>{const s=getSelection();if(s.rangeCount&&S.edit){const ob=obEl(S.edit);if(ob&&ob.contains(s.anchorNode))savedRange=s.getRangeAt(0).cloneRange();updToolbar()}});
document.addEventListener('focusout',e=>{if(!S.edit)return;const ob=obEl(S.edit),s=getSelection();if(ob&&ob.contains(e.target)&&s.rangeCount&&ob.contains(s.anchorNode))savedRange=s.getRangeAt(0).cloneRange()},true);
function restoreRange(){const ob=obEl(S.edit);if(!ob||!savedRange)return;const tx=$('.tx',ob)||ob;const act=document.activeElement;if(!tx.contains(act)&&act!==tx&&!ob.contains(act)){const c=$('[contenteditable=true]',ob)||tx;c.focus()}const s=getSelection();s.removeAllRanges();s.addRange(savedRange)}
function startEdit(id,e){if(S.edit===id)return;if(S.edit)exitEdit();const o=getObj(id);if(!o)return;S.edit=id;const ob=obEl(id);ob.classList.add('editing');
 const onInput=()=>{const tx=$('.tx',ob);if(tx){ob.classList.toggle('empty',!tx.textContent.trim());fitText(ob)}};
 if(o.t==='table'){$$('td',ob).forEach(td=>{td.contentEditable='true';td.spellcheck=SET.spell});const td=e&&e.target.closest&&e.target.closest('td')||$('td',ob);td.focus();ob.addEventListener('keydown',tableKeys)}
 else{const tx=$('.tx',ob);tx.contentEditable='true';tx.spellcheck=SET.spell;tx.addEventListener('input',onInput);tx.focus();
  let placed=false;if(e&&e.clientX!=null&&document.caretRangeFromPoint){const r=document.caretRangeFromPoint(e.clientX,e.clientY);if(r&&tx.contains(r.startContainer)){const s=getSelection();s.removeAllRanges();s.addRange(r);placed=true;if(e.type==='dblclick')s.modify&&s.modify('extend','forward','word')}}
  if(!placed){const r=document.createRange();r.selectNodeContents(tx);r.collapse(false);const s=getSelection();s.removeAllRanges();s.addRange(r)}}
 document.execCommand('styleWithCSS',false,true);drawSel();updToolbar()}
function tableKeys(e){if(e.key!=='Tab')return;e.preventDefault();const tds=$$('td',e.currentTarget),i=tds.indexOf(document.activeElement.closest('td'));let n=i+(e.shiftKey?-1:1);if(n>=tds.length){const o=getObj(S.edit);addRow(o);return}if(n<0)n=0;tds[n].focus();const r=document.createRange();r.selectNodeContents(tds[n]);const s=getSelection();s.removeAllRanges();s.addRange(r)}
function flushEdit(){if(!S.edit)return;const o=getObj(S.edit),ob=obEl(S.edit);if(!o||!ob)return;if(o.t==='table')o.rows=$$('tr',ob).map(tr=>$$('td',tr).map(td=>clean(td.innerHTML)));else{const tx=$('.tx',ob);if(tx)o.html=clean(tx.innerHTML)}}
function exitEdit(){if(!S.edit)return;const id=S.edit,o=getObj(id),ob=obEl(id);S.edit=null;getSelection().removeAllRanges();if(!o||!ob)return;
 if(o.t==='table'){o.rows=$$('tr',ob).map(tr=>$$('td',tr).map(td=>clean(td.innerHTML)));const t=$('table',ob);if(t&&t.offsetHeight>o.h)o.h=t.offsetHeight}
 else{const tx=$('.tx',ob);if(tx)o.html=clean(tx.innerHTML)}
 const n=rerenderObj(o);drawSel();commit();thumbSoon();renderProps();document.activeElement&&document.activeElement.blur&&document.activeElement.blur()}
function addRow(o){o.rows.push(o.rows[0].map(()=>''));o.h=Math.round(o.h*(o.rows.length)/(o.rows.length-1));const keep=S.edit;S.edit=null;rerenderObj(o);S.edit=keep;const ob=obEl(o.id);ob.classList.add('editing');$$('td',ob).forEach(t=>t.contentEditable='true');ob.addEventListener('keydown',tableKeys);const tds=$$('tr:last-child td',ob);tds[0]&&tds[0].focus();drawSel()}
document.addEventListener('paste',e=>{if(S.edit){e.preventDefault();const h=e.clipboardData.getData('text/html'),t=e.clipboardData.getData('text/plain');if(h)document.execCommand('insertHTML',false,clean(h).replace(/<\/?(div|p|ul|ol|li)[^>]*>/gi,m=>/ul|ol|li/i.test(m)?m:m));else document.execCommand('insertText',false,t);return}
 if($('#mback').style.display==='flex'||/INPUT|TEXTAREA|SELECT/.test((e.target||{}).tagName))return;const files=[...(e.clipboardData.files||[])].filter(f=>f.type.startsWith('image/'));
 if(files.length){e.preventDefault();files.forEach(insertImageFile);return}
 const t=e.clipboardData.getData('text/plain');if(t&&t!=='[Present objects]'){e.preventDefault();addObj(mkText({x:140,y:140,w:600,h:120,html:esc(t).replace(/\n/g,'<br>'),fit:0}));return}
 if(S.clip){e.preventDefault();pasteObjs()}});
document.addEventListener('copy',e=>{if(S.edit||/INPUT|TEXTAREA|SELECT/.test((e.target||{}).tagName)||!S.sel.length||$('#pres').classList.contains('open'))return;e.preventDefault();S.clip=JSON.stringify(selObjs());e.clipboardData.setData('text/plain','[Present objects]')});
document.addEventListener('cut',e=>{if(S.edit||/INPUT|TEXTAREA|SELECT/.test((e.target||{}).tagName)||!S.sel.length)return;e.preventDefault();S.clip=JSON.stringify(selObjs());e.clipboardData.setData('text/plain','[Present objects]');ACT.del()});
function pasteObjs(){if(!S.clip)return;const os=JSON.parse(S.clip),idm={};os.forEach(o=>{idm[o.id]=uid()});S.sel=[];os.forEach(o=>{o.id=idm[o.id];o.x+=24;o.y+=24;cs().objs.push(o);S.sel.push(o.id)});S.clip=JSON.stringify(os);renderStage();renderProps();commit();thumbSoon()}

/* ---------- formatting ---------- */
function stripInline(html,props){const t=document.createElement('template');t.innerHTML=html;$$('[style]',t.content).forEach(n=>{props.forEach(p=>n.style.removeProperty(p));if(!n.getAttribute('style'))n.removeAttribute('style')});$$('span:not([style])',t.content).forEach(n=>n.replaceWith(...n.childNodes));return t.innerHTML}
function withAll(o,fn){const tx=$('.tx',obEl(o.id));if(!tx)return;tx.contentEditable='true';tx.focus();const r=document.createRange();r.selectNodeContents(tx);const s=getSelection();s.removeAllRanges();s.addRange(r);document.execCommand('styleWithCSS',false,true);fn();o.html=clean(tx.innerHTML);tx.contentEditable='false';s.removeAllRanges();tx.blur()}
function textObjs(){return selObjs().filter(o=>o.t==='text'||o.t==='shape'||o.t==='table')}
function fmt(cmd,val){
 if(S.edit){restoreRange();const x=(c,v)=>document.execCommand(c,false,v);document.execCommand('styleWithCSS',false,true);
  switch(cmd){case'b':x('bold');break;case'i':x('italic');break;case'u':x('underline');break;case's':x('strikeThrough');break;
   case'color':x('foreColor',rc(val)||val);break;case'hl':val==='none'?x('hiliteColor','transparent'):x('hiliteColor',rc(val)||val);break;
   case'font':x('fontName',resolveFont(val));break;case'size':applySize(val);break;
   case'alL':x('justifyLeft');break;case'alC':x('justifyCenter');break;case'alR':x('justifyRight');break;case'ul':x('insertUnorderedList');break;case'ol':x('insertOrderedList');break}
  const ob=obEl(S.edit);if(ob)fitText(ob);updToolbar();return}
 const os=textObjs();if(!os.length)return;
 os.forEach(o=>{if(o.t==='table'){if(cmd==='b')o.hb=!o.hb;if(cmd==='color'){o.col=val}if(cmd==='font')o.font=val;if(cmd==='size')o.fs=clamp(Math.round(val),6,200);return}
  switch(cmd){case'b':o.b=o.b?0:1;o.html=stripInline(o.html,['font-weight']);break;case'i':o.i=o.i?0:1;o.html=stripInline(o.html,['font-style']);break;
   case'u':o.u=o.u?0:1;break;case's':o.s=o.s?0:1;break;case'color':o.col=val;o.html=stripInline(o.html,['color']);break;case'hl':withAll(o,()=>document.execCommand('hiliteColor',false,val==='none'?'transparent':rc(val)||val));break;
   case'font':o.font=val;o.html=stripInline(o.html,['font-family']);break;case'size':o.fs=clamp(Math.round(val),6,300);o.html=stripInline(o.html,['font-size']);break;
   case'alL':o.al='left';break;case'alC':o.al='center';break;case'alR':o.al='right';break;
   case'ul':withAll(o,()=>document.execCommand('insertUnorderedList'));break;case'ol':withAll(o,()=>document.execCommand('insertOrderedList'));break}});
 reObjs(os.map(o=>o.id));commit()}
function applySize(px){px=clamp(Math.round(px),6,300);const ob=obEl(S.edit);if(!ob)return;document.execCommand('fontSize',false,'7');$$('font[size="7"],[style*="xxx-large"]',ob).forEach(n=>{if(n.tagName==='FONT'){const sp=document.createElement('span');sp.style.fontSize=px+'px';sp.append(...n.childNodes);n.replaceWith(sp)}else n.style.fontSize=px+'px'});$$('span',ob).forEach(sp=>{if(sp.style.fontSize&&sp.querySelector('span[style*="font-size"]'))$$('span[style*="font-size"]',sp).forEach(c=>c.style.fontSize='')})}
function updToolbar(){const fsel=$('#fontSel'),sz=$('#szIn');if(!fsel)return;const os=textObjs(),o=os[0];let size=null,fam=null,tc=null,st={};
 if(S.edit&&getSelection().anchorNode){const n=getSelection().anchorNode,el=n.nodeType===1?n:n.parentElement;if(el&&obEl(S.edit)&&obEl(S.edit).contains(el)){const cs_=getComputedStyle(el);size=Math.round(parseFloat(cs_.fontSize));fam=cs_.fontFamily;tc=cs_.color;['bold','italic','underline','strikeThrough'].forEach((c,i)=>{try{st['biuS'[i]]=document.queryCommandState(c)}catch(e){}})}}
 else if(o){size=o.fs;fam=o.font;tc=dC(o.col);st={b:o.b,i:o.i,u:o.u,s:o.s}}
 if(document.activeElement!==sz&&size)sz.value=size;
 if(fam&&document.activeElement!==fsel){const m=[...fsel.options].find(x=>x.value===fam)||[...fsel.options].find(x=>fam.split(',')[0].replace(/["']/g,'').trim().toLowerCase()===x.value.split(',')[0].replace(/["']/g,'').trim().toLowerCase());if(m)fsel.value=m.value}
 $$('#toolbar [data-a=b],#toolbar [data-a=i],#toolbar [data-a=u],#toolbar [data-a=s]').forEach(b=>b.classList.toggle('on',!!st[b.dataset.a]));
 const sc=selObjs()[0];$('#tcolI')&&($('#tcolI').style.color=tc||'#202633');if(sc){const f=$('#fillI'),s=$('#strI');if(f)f.style.color=(sc.fill&&sc.fill!=='none')?dC(sc.fill):'transparent';if(s)s.style.color=(sc.stroke&&sc.stroke!=='none')?dC(sc.stroke):'#bbb'}
 updUndo();$$('#toolbar [data-a=undo]')}

/* ---------- thumbnails ---------- */
let thumbT;function thumbSoon(){clearTimeout(thumbT);thumbT=setTimeout(()=>{renderThumbs();$('#sinfo').textContent=slideInfo()},120)}
function renderThumbs(){const box=$('#thumbs');const keep=box.scrollTop;box.innerHTML='';const tw=Math.max(56,($('#thumbs').offsetWidth||206)-44),k=tw/deck.w;
 deck.slides.forEach((sl,i)=>{const d=document.createElement('div');d.className='th'+(i===S.cur?' cur':'')+(sl.skip?' skip':'');d.draggable=true;d.dataset.i=i;const pv=document.createElement('div');pv.className='pv';pv.style.height=deck.h*k+'px';pv.style.width=tw+'px';const s=renderSlide(sl,{print:1});s.style.transform=`scale(${k})`;pv.append(s);d.innerHTML=`<span class="no">${i+1}</span>`;d.append(pv);if(sl.anims&&sl.anims.length||sl.tr&&sl.tr.type!=='none')d.insertAdjacentHTML('beforeend',`<span class="badge">${ico('spark','width:10px;height:10px')}</span>`);box.append(d)});
 const add=document.createElement('button');add.className='primary';add.style.cssText='margin:8px 8px 0;flex:none';add.textContent='+ '+TR('New slide');add.onclick=()=>ACT.newslide();box.append(add);box.scrollTop=keep;fitAll(box)}
$('#thumbs').addEventListener('click',e=>{const t=e.target.closest('.th');if(t)gotoSlide(+t.dataset.i)});
$('#thumbs').addEventListener('contextmenu',e=>{e.preventDefault();const t=e.target.closest('.th');if(t)gotoSlide(+t.dataset.i);ctxMenu(e.clientX,e.clientY,[['New slide','newslide'],['Duplicate slide','dupslide'],['Delete slide','delslide'],'-',['Move up','mvup'],['Move down','mvdown'],['Skip slide in show','skipslide']])});
let dragI=null;
$('#thumbs').addEventListener('dragstart',e=>{const t=e.target.closest('.th');if(!t)return;dragI=+t.dataset.i;e.dataTransfer.effectAllowed='move';e.dataTransfer.setData('text/plain','slide')});
$('#thumbs').addEventListener('dragover',e=>{if(dragI==null)return;e.preventDefault();$$('.th.drop,.th.dropa').forEach(x=>x.classList.remove('drop','dropa'));const t=e.target.closest('.th');if(t){const r=t.getBoundingClientRect();t.classList.add(e.clientY<r.top+r.height/2?'drop':'dropa')}});
$('#thumbs').addEventListener('drop',e=>{if(dragI==null)return;e.preventDefault();const t=e.target.closest('.th');let to=t?+t.dataset.i:deck.slides.length-1;if(t){const r=t.getBoundingClientRect();if(e.clientY>=r.top+r.height/2)to++}
 const[s]=deck.slides.splice(dragI,1);if(to>dragI)to--;deck.slides.splice(to,0,s);S.cur=to;dragI=null;refreshAll();commit()});
$('#thumbs').addEventListener('dragend',()=>{dragI=null;$$('.th.drop,.th.dropa').forEach(x=>x.classList.remove('drop','dropa'))});
function gotoSlide(i){if(S.edit)exitEdit();S.cur=clamp(i,0,deck.slides.length-1);S.sel=[];S.aSel=null;refreshAll()}

/* ---------- properties panel ---------- */
const TABS=[['fmt','Format'],['anim','Animate'],['slide','Slide']];
function renderTabs(){$('#ptabs').innerHTML=TABS.map(([k,n])=>`<button data-t="${k}" class="${S.tab===k?'on':''}">${n}</button>`).join('')}
$('#ptabs').addEventListener('click',e=>{const b=e.target.closest('button');if(b){S.tab=b.dataset.t;renderProps()}});
const fr=(l,h)=>`<div class="fr"><label>${l}</label>${h}</div>`;
const nI=(f,v,mn,mx,st)=>`<input type="number" data-f="${f}" value="${v===undefined?'':rnd(v)}" ${mn!=null?`min="${mn}"`:''} ${mx!=null?`max="${mx}"`:''} step="${st||1}">`;
const sI=(f,v,opts)=>`<select data-f="${f}">${opts.map(([a,b])=>`<option value="${esc(a)}" ${String(a)===String(v)?'selected':''}>${esc(b)}</option>`).join('')}</select>`;
const dC=c=>rc(c)||'transparent';
const cI=(f,v,lab,none)=>`<button class="cb" data-col="${f}" data-none="${none?1:0}"><i><b style="background:${dC(v)}"></b></i>${lab||''}</button>`;
const kI=(f,v,l)=>`<label style="display:flex;gap:8px;align-items:center;font-size:13px;color:var(--ink);width:auto"><input type="checkbox" data-f="${f}" ${v?'checked':''}>${l}</label>`;
function renderProps(){renderTabs();const b=$('#pbody');const keepScroll=b.scrollTop;
 b.innerHTML=S.tab==='anim'?renderAnimTab():S.tab==='slide'?renderSlideTab():renderFmtTab();b.scrollTop=keepScroll;$('#notesTa').value=cs().notes||'';$('#sinfo').textContent=slideInfo()}
function renderFmtTab(){const os=selObjs();if(!os.length)return `<div class="sec"><h4>Nothing selected</h4><div class="empty-note">Click an object to format it, or use the Insert tools above.</div></div>`+slideBasics();
 const o=os[0],multi=os.length>1;let h='';
 h+=`<div class="sec"><h4>${multi?esc(TR('{n} objects',{n:os.length})):esc(objLabel(o))}</h4>`+(multi?'':fr('Name',`<input type="text" data-f="name" value="${esc(o.name||'')}" placeholder="${esc(objLabel(o))}">`))+`</div>`;
 h+=`<div class="sec"><h4>Position & size</h4><div class="fr q"><div>${nI('x',o.x)}<small>X</small></div><div>${nI('y',o.y)}<small>Y</small></div></div><div class="fr q"><div>${nI('w',o.w,o.t==='line'?0:10)}<small>Width</small></div><div>${nI('h',o.h,o.t==='line'?0:10)}<small>Height</small></div><div>${nI('r',o.r||0,0,359)}<small>Rotate°</small></div></div>`+
  `<div class="btnrow" style="margin-top:6px"><button class="ib" data-a="flipH" title="Flip horizontal">${ico('flipH')}</button><button class="ib" data-a="flipV" title="Flip vertical">${ico('flipV')}</button><button class="ib" data-a="front" title="Bring to front">${ico('front')}</button><button class="ib" data-a="back" title="Send to back">${ico('back')}</button><button class="ib ${o.lock?'on':''}" data-a="lock" title="Lock position">${ico('lock')}</button></div></div>`;
 h+=`<div class="sec"><h4>Align</h4><div class="btnrow">${['al','ac','ar','at','am','ab'].map((a,i)=>`<button class="ib" data-a="${a}" title="${['Left','Centre','Right','Top','Middle','Bottom'][i]}">${ico(a)}</button>`).join('')}<button class="ib" data-a="dh" title="Distribute horizontally" ${os.length<3?'disabled':''}>${ico('distH')}</button><button class="ib" data-a="dv" title="Distribute vertically" ${os.length<3?'disabled':''}>${ico('distV')}</button></div></div>`;
 if(!multi||os.every(x=>x.t===o.t)){
  if(o.t==='shape')h+=`<div class="sec"><h4>Shape</h4>`+fr('Type',sI('shape',o.shape,Object.entries(SHAPES).map(([k,v])=>[k,v[0]])))+fr('Fill',cI('fill',o.fill,'',1))+fr('Outline',cI('stroke',o.stroke,'',1)+`<input type="number" data-f="sw" value="${o.sw}" min="1" max="30" style="max-width:56px">`)+fr('Dash',sI('dash',o.dash||'',[['','Solid'],['dash','Dashed'],['dot','Dotted']]))+(o.shape==='round'?fr('Corners',`<input type="range" data-f="rad" min="0" max=".5" step=".02" value="${o.rad}">`):'')+fr('Opacity',`<input type="range" data-f="op" min=".05" max="1" step=".05" value="${o.op??1}">`)+`</div>`;
  if(o.t==='text')h+=`<div class="sec"><h4>Box</h4>`+fr('Fill',cI('fill',o.fill||'none',o.fill&&o.fill!=='none'?'':'None',1))+fr('Outline',cI('stroke',o.stroke||'none',o.stroke&&o.stroke!=='none'?'':'None',1)+`<input type="number" data-f="sw" value="${o.sw||2}" min="1" max="30" style="max-width:56px">`)+`</div>`;
  if(o.t==='text'||o.t==='shape')h+=`<div class="sec"><h4>Text</h4>`+fr('Vertical',sI('va',o.va||'top',[['top','Top'],['mid','Middle'],['bottom','Bottom']]))+fr('Padding',nI('pad',o.pad??8,0,200))+fr('Spacing',sI('lh',o.lh||1.2,[[1,'Tight 1.0'],[1.2,'Normal 1.2'],[1.5,'Relaxed 1.5'],[2,'Double 2.0']]))+`<div class="fr"><label></label>${kI('fit',o.fit,'Shrink text to fit')}</div></div>`;
  if(o.t==='line')h+=`<div class="sec"><h4>Line</h4>`+fr('Colour',cI('stroke',o.stroke||'fg',''))+fr('Width',nI('sw',o.sw||3,1,40))+fr('Dash',sI('dash',o.dash||'',[['','Solid'],['dash','Dashed'],['dot','Dotted']]))+fr('Start',sI('hs',o.hs||'none',[['none','None'],['arrow','Open arrow'],['closed','Closed arrow'],['stealth','Stealth'],['diamond','Diamond'],['dot','Dot']]))+fr('End',sI('he',o.he||'none',[['none','None'],['arrow','Open arrow'],['closed','Closed arrow'],['stealth','Stealth'],['diamond','Diamond'],['dot','Dot']]))+fr('Head size',sI('hz',o.hz||'m',[['s','Small'],['m','Medium'],['l','Large']]))+`</div>`;
  if(o.t==='image')h+=`<div class="sec"><h4>Picture</h4>`+fr('Fit',sI('imfit',o.imfit||'fill',[['fill','Stretch'],['contain','Fit inside'],['cover','Fill (crop)']]))+fr('Corners',nI('rad',o.rad||0,0,400))+fr('Border',cI('stroke',o.stroke||'none','',1)+`<input type="number" data-f="sw" value="${o.sw||2}" min="1" max="30" style="max-width:56px">`)+fr('Opacity',`<input type="range" data-f="op" min=".05" max="1" step=".05" value="${o.op??1}">`)+fr('Alt text',`<input type="text" data-f="alt" value="${esc(o.alt||'')}">`)+`<div class="btnrow"><button data-a="replimg">Replace picture…</button></div></div>`;
  if(o.t==='table')h+=`<div class="sec"><h4>Table</h4><div class="btnrow"><button data-a="addrow">+ Row</button><button data-a="delrow">− Row</button><button data-a="addcol">+ Column</button><button data-a="delcol">− Column</button></div>`+fr('Text size',nI('fs',o.fs||22,8,100))+`<div class="fr"><label></label>${kI('hdr',o.hdr,'Header row')}</div><div class="fr"><label></label>${kI('zebra',o.zebra,'Banded rows')}</div>`+fr('Header',cI('hfill',o.hfill||'accent',''))+fr('Cells',cI('fill',o.fill||'none','',1))+fr('Borders',cI('stroke',o.stroke||'muted',''))+`</div>`;
  if(o.t==='chart')h+=`<div class="sec"><h4>Chart</h4>`+fr('Type',sI('kind',o.kind||'column',[['column','Columns'],['bar','Bars'],['line','Lines'],['pie','Pie'],['donut','Doughnut']]))+fr('Title',`<input type="text" data-f="title" value="${esc(o.title||'')}">`)+fr('Text size',nI('fs',o.fs||15,8,60))+`<div class="fr"><label></label>${kI('vals',o.vals,'Show values')}</div><div class="fr"><label></label>${kI('legend',o.legend!==false,'Legend')}</div><div class="swlab">Data (CSV: first row = series names, first column = labels)</div><div class="fr"><textarea id="cdata" rows="6" style="font-family:ui-monospace,Menlo,monospace;font-size:12px">${esc(cdToCsv(o.cd))}</textarea></div><div class="btnrow"><button data-a="applychart">Apply data</button></div></div>`}
 return h}
function slideBasics(){const sl=cs(),bi=sl.bgimg&&deck.assets[sl.bgimg.a]?sl.bgimg:null;return `<div class="sec"><h4>Slide background</h4>`+fr('Colour',cI('sbg',sl.bg||'bg','',0))+`<div class="btnrow"><button data-a="bgreset">Theme default</button><button data-a="theme">Change theme…</button></div></div>`+
 `<div class="sec"><h4>Background picture</h4>`+(bi?`<div class="bgprev"><img alt="" src="${deck.assets[bi.a]}"></div>`+fr('Fit',sI('bgfit',bi.fit||'cover',[['cover','Fill slide (crop)'],['contain','Fit inside'],['stretch','Stretch']]))+fr('Darken',`<input type="range" min="0" max="85" step="1" value="${Math.round((bi.dim||0)*100)}" data-bgdim="1">`):'')+`<div class="btnrow"><button data-a="bgimg">${bi?'Change picture…':'Choose picture…'}</button>${bi?'<button data-a="bgimgall">Use on all slides</button><button data-a="bgimgrm">Remove</button>':''}</div></div>`}
function renderSlideTab(){const sl=cs();const tr=sl.tr||{type:'none'};return slideBasics()+`<div class="sec"><h4>Layout</h4><div class="btnrow"><button data-a="layoutpop" data-pop>Apply layout…</button><button data-a="size">Page size…</button></div></div>`+
 `<div class="sec"><h4>Transition</h4>`+fr('Effect',sI('trtype',tr.type,TRANS.map(t=>[t[0],t[1]])))+fr('Direction',sI('trdir',tr.dir||'left',[['left','From left'],['right','From right'],['top','From top'],['bottom','From bottom']]))+fr('Duration',nI('trdur',tr.dur||500,100,3000,50)+'<span class="muted">ms</span>')+`<div class="btnrow"><button data-a="trall">Apply to all slides</button></div></div>`+
 `<div class="sec"><h4>Show</h4><div class="fr"><label></label>${kI('skip',sl.skip,'Skip this slide when presenting')}</div></div>`}
$('#pbody').addEventListener('click',e=>{const c=e.target.closest('[data-col]');if(c){const f=c.dataset.col,none=c.dataset.none==='1';
  const cur=f==='sbg'?(cs().bg||'bg'):(selObjs()[0]||{})[f];openColor(c,cur,(v,live)=>{if(f==='sbg'){cs().bg=v==='bg'?'':v;renderStage();if(!live){commit();thumbSoon();renderProps()}return}setProp(f,v,live)},{none,key:f});return}
 const b=e.target.closest('button[data-a],.arow[data-a]');if(b){runAct(b.dataset.a,b)}});
function setProp(f,v,live){const os=selObjs();os.forEach(o=>{o[f]=v;if(f==='stroke'&&v!=='none'&&!o.sw)o.sw=2;if(f==='fill'&&o.t==='text'&&v!=='none'){}});if(f==='fill'||f==='stroke'||f==='hfill'){}
 reObjsLive(os);if(!live){commit();renderProps()}}
function reObjsLive(os){os.forEach(o=>rerenderObj(o));drawSel();thumbSoon();updToolbar()}
$('#pbody').addEventListener('input',e=>{const t=e.target;if(t.dataset.bgdim&&cs().bgimg){cs().bgimg.dim=+t.value/100;renderStage();return}if(t.type==='range'&&t.dataset.f){selObjs().forEach(o=>{o[t.dataset.f]=+t.value});reObjsLive(selObjs())}});
$('#pbody').addEventListener('change',e=>{const t=e.target,f=t.dataset.f;if(t.dataset.anim){animChange(t);return}if(t.dataset.bgdim){commit();thumbSoon();return}if(!f)return;let v=t.type==='checkbox'?t.checked:t.type==='number'?+t.value:t.type==='range'?+t.value:t.value;
 if(f==='trtype'||f==='trdir'||f==='trdur'){const sl=cs();sl.tr=sl.tr||{type:'none',dir:'left',dur:500};sl.tr[f.slice(2)]=f==='trdur'?+v:v;commit();return}
 if(f==='bgfit'&&cs().bgimg){cs().bgimg.fit=v;renderStage();commit();thumbSoon();return}
 if(f==='skip'){cs().skip=v?1:0;commit();renderThumbs();return}
 const os=selObjs();if(!os.length)return;if(f==='x'||f==='y'||f==='w'||f==='h'||f==='r'){os.forEach(o=>{o[f]=Math.round(v);if(f==='r')o.r=((Math.round(v)%360)+360)%360})}
 else if(f==='lh'){os.forEach(o=>{o.lh=+v})}
 else os.forEach(o=>{o[f]=v;if(f==='hdr'&&v&&o.t==='table'&&!o.hfill)o.hfill='accent'});
 if(f==='kind'&&os[0].t==='chart')os.forEach(o=>o.kind=v);
 reObjs();commit()});

/* ---------- arrange / insert actions ---------- */
function bbox(os){const x=Math.min(...os.map(o=>o.x)),y=Math.min(...os.map(o=>o.y)),x2=Math.max(...os.map(o=>o.x+o.w)),y2=Math.max(...os.map(o=>o.y+o.h));return{x,y,x2,y2,w:x2-x,h:y2-y}}
function alignObjs(m){const os=selObjs();if(!os.length)return;const b=os.length>1?bbox(os):{x:0,y:0,x2:deck.w,y2:deck.h,w:deck.w,h:deck.h};os.forEach(o=>{if(m==='al')o.x=b.x;if(m==='ar')o.x=b.x2-o.w;if(m==='ac')o.x=Math.round(b.x+(b.w-o.w)/2);if(m==='at')o.y=b.y;if(m==='ab')o.y=b.y2-o.h;if(m==='am')o.y=Math.round(b.y+(b.h-o.h)/2)});reObjs();commit()}
function distribute(axis){const os=selObjs().slice().sort((a,b)=>axis==='x'?a.x-b.x:a.y-b.y);if(os.length<3)return;const k=axis==='x'?['x','w']:['y','h'],first=os[0][k[0]],last=os[os.length-1][k[0]]+os[os.length-1][k[1]],tot=os.reduce((s,o)=>s+o[k[1]],0),gap=(last-first-tot)/(os.length-1);let p=first;os.forEach(o=>{o[k[0]]=Math.round(p);p+=o[k[1]]+gap});reObjs();commit()}
function zorder(m){const sl=cs(),os=selObjs();if(!os.length)return;const ids=new Set(S.sel);let a=sl.objs;if(m==='front')a=[...a.filter(o=>!ids.has(o.id)),...a.filter(o=>ids.has(o.id))];if(m==='back')a=[...a.filter(o=>ids.has(o.id)),...a.filter(o=>!ids.has(o.id))];
 if(m==='fwd'){for(let i=a.length-2;i>=0;i--)if(ids.has(a[i].id)&&!ids.has(a[i+1].id))[a[i],a[i+1]]=[a[i+1],a[i]]}if(m==='bwd'){for(let i=1;i<a.length;i++)if(ids.has(a[i].id)&&!ids.has(a[i-1].id))[a[i],a[i-1]]=[a[i-1],a[i]]}
 sl.objs=a;renderStage();renderProps();commit();thumbSoon()}
function dupObjs(){const os=selObjs();if(!os.length)return;const c=os.map(o=>Object.assign(clone(o),{id:uid(),x:o.x+24,y:o.y+24}));c.forEach(o=>cs().objs.push(o));S.sel=c.map(o=>o.id);renderStage();renderProps();commit();thumbSoon()}
function delObjs(){if(S.edit)return;const ids=new Set(S.sel);if(!ids.size)return;const sl=cs();sl.objs=sl.objs.filter(o=>!ids.has(o.id));sl.anims=(sl.anims||[]).filter(a=>!ids.has(a.o)&&!(a.tobj&&ids.has(a.tobj)));sl.objs.forEach(o=>{if(o.act&&ids.has(o.act.obj))o.act={type:'none'}});S.sel=[];S.aSel=null;renderStage();renderProps();commit();thumbSoon()}
function readImageFile(file,cb){if(!file||!file.type.startsWith('image/'))return;const rd=new FileReader();rd.onload=()=>{const url=rd.result;
 if(/svg|gif/.test(file.type)||file.size<60000&&!/jpe?g/.test(file.type)){cb(url);return}
 const im=new Image();im.onload=()=>{const M=1920,k=Math.min(1,M/Math.max(im.width,im.height)),c=document.createElement('canvas');c.width=Math.round(im.width*k);c.height=Math.round(im.height*k);c.getContext('2d').drawImage(im,0,0,c.width,c.height);let out;
  if(/jpe?g/.test(file.type))out=c.toDataURL('image/jpeg',.86);else{out=c.toDataURL('image/png');if(out.length>1.4e6){const w=c.toDataURL('image/webp',.86);if(w.startsWith('data:image/webp'))out=w}}cb(out,im.width/im.height)};im.onerror=()=>toast('Could not read that picture');im.src=url};rd.readAsDataURL(file)}
function insertImageFile(file,pos){readImageFile(file,(url,ratio)=>placeImage(url,pos,ratio))}
function placeImage(url,pos,ratio,replaceId){const done=r=>{if(replaceId){const o=getObj(replaceId);if(o){const id='a'+uid();deck.assets[id]=url;o.a=id;o.src='';rerenderObj(o);commit();thumbSoon();return}}
  const id='a'+uid();deck.assets[id]=url;let w=Math.min(deck.w*.6,r*deck.h*.6),h=w/r;if(h>deck.h*.75){h=deck.h*.75;w=h*r}const p=pos||[deck.w/2,deck.h/2];addObj(mkObj('image',{a:id,x:Math.round(p[0]-w/2),y:Math.round(p[1]-h/2),w:Math.round(w),h:Math.round(h),imfit:'fill',rad:0,stroke:'none',sw:2,op:1,alt:''}))};
 if(ratio)return done(ratio);const im=new Image();im.onload=()=>done(im.width/im.height||1.5);im.onerror=()=>done(1.5);im.src=url}
const stageWrap=$('#stagewrap');stageWrap.addEventListener('dragover',e=>{if([...e.dataTransfer.types].includes('Files'))e.preventDefault()});stageWrap.addEventListener('drop',e=>{const fs=[...e.dataTransfer.files];if(!fs.length)return;e.preventDefault();const im=fs.filter(f=>f.type.startsWith('image/'));if(im.length){im.forEach(f=>insertImageFile(f,P(e)));return}if(/\.(npres|json)$/i.test(fs[0].name))openFile(fs[0])});
function newTable(r,c){const rows=Array.from({length:r},(_,i)=>Array.from({length:c},(_,j)=>i===0?'Column '+(j+1):''));const w=Math.min(deck.w*.84,c*210),h=r*58;return mkObj('table',{rows,hdr:1,zebra:1,fs:22,font:'@body',col:'fg',stroke:'muted',fill:'none',hfill:'accent',hcol:'bg',x:Math.round((deck.w-w)/2),y:Math.round(deck.h*.3),w:Math.round(w),h})}
function newChart(kind){const pie=kind==='pie'||kind==='donut';return mkObj('chart',{kind,x:Math.round(deck.w*.2),y:Math.round(deck.h*.2),w:Math.round(deck.w*.6),h:Math.round(deck.h*.62),fs:15,title:'',vals:pie?1:0,legend:true,cd:pie?{labels:['Alpha','Beta','Gamma','Delta'],series:[{n:'Share',v:[40,25,20,15]}]}:{labels:['Q1','Q2','Q3','Q4'],series:[{n:'2025',v:[12,19,8,15]},{n:'2026',v:[14,22,11,18]}]}})}
function layoutPreview(k){return `<div class="lp">${LAYOUTS[k].o.map(l=>`<i style="left:${l.x*100}%;top:${l.y*100}%;width:${l.w*100}%;height:${Math.max(l.h*100,10)}%"></i>`).join('')}</div>`}
const SAMPLE_TX=['Untitled presentation','Click to edit this subtitle'];
const emptyTx=o=>{if(o.t!=='text')return false;const t=String(o.html||'').replace(/<[^>]*>/g,'').replace(/&nbsp;/g,' ').trim();return !t||SAMPLE_TX.includes(t)||t===TR(SAMPLE_TX[1])};
function applyLayout(key){const sl=cs(),defs=layoutObjs(key,deck.w,deck.h),used=new Set();defs.forEach(d=>{const m=sl.objs.find(o=>o.t==='text'&&o.role===d.role&&!used.has(o.id));if(m){used.add(m.id);Object.assign(m,{x:d.x,y:d.y,w:d.w,h:d.h,fs:d.fs,al:d.al,va:d.va,b:d.b,col:d.col,ph:d.ph,fit:1})}else{sl.objs.push(d);used.add(d.id)}});
 /* tidy up: placeholders the new layout does not use are erased when empty; ones holding text become plain text boxes */
 const rm=new Set();let kept=0;sl.objs.forEach(o=>{if(o.t==='text'&&o.role&&!used.has(o.id)){if(emptyTx(o))rm.add(o.id);else{delete o.role;delete o.ph;kept++}}});
 if(rm.size){sl.objs=sl.objs.filter(o=>!rm.has(o.id));sl.anims=(sl.anims||[]).filter(a=>!rm.has(a.o)&&!rm.has(a.tobj));sl.objs.forEach(o=>{if(o.act&&rm.has(o.act.obj))o.act={type:'none'}})}
 sl.layout=key;S.sel=[];renderStage();renderProps();commit();thumbSoon();if(rm.size||kept)toast([rm.size?(rm.size>1?TR('Removed {n} empty placeholders',{n:rm.size}):TR('Removed 1 empty placeholder')):'',kept?(kept>1?TR('Kept {n} text boxes with your text',{n:kept}):TR('Kept 1 text box with your text')):''].filter(Boolean).join(' · '))}
function setTheme(k,custom){const t=Object.assign({key:k},custom||THEMES[k]);deck.theme=t;refreshAll();commit()}
function slidesFrom(sl,i){deck.slides.splice(i,0,sl);S.cur=i;S.sel=[];S.aSel=null;refreshAll();commit()}
Object.assign(ACT,{
 undo,redo,
 cut(){document.execCommand('cut')},copy(){document.execCommand('copy')},paste(){if(S.clip&&!S.edit)pasteObjs();else toast('Use Ctrl+V to paste')},dup:dupObjs,del:delObjs,
 selall(){if(S.edit)return;S.sel=cs().objs.map(o=>o.id);drawSel();renderProps()},
 front(){zorder('front')},back(){zorder('back')},fwd(){zorder('fwd')},bwd(){zorder('bwd')},
 al(){alignObjs('al')},ac(){alignObjs('ac')},ar(){alignObjs('ar')},at(){alignObjs('at')},am(){alignObjs('am')},ab(){alignObjs('ab')},dh(){distribute('x')},dv(){distribute('y')},
 flipH(){selObjs().forEach(o=>{if(o.t==='line')o.fx=o.fx?0:1;else o.flipH=!o.flipH});reObjs();commit()},flipV(){selObjs().forEach(o=>{if(o.t==='line')o.fy=o.fy?0:1;else o.flipV=!o.flipV});reObjs();commit()},
 rot90(){selObjs().forEach(o=>{o.r=((o.r||0)+90)%360});reObjs();commit()},lock(){const os=selObjs();const v=!os.every(o=>o.lock);os.forEach(o=>o.lock=v);drawSel();renderProps();commit()},
 b(){fmt('b')},i(){fmt('i')},u(){fmt('u')},s(){fmt('s')},alL(){fmt('alL')},alC(){fmt('alC')},alR(){fmt('alR')},ul(){fmt('ul')},ol(){fmt('ol')},
 szp(){const v=(+$('#szIn').value||28);fmt('size',v+(v>=48?4:2))},szm(){const v=(+$('#szIn').value||28);fmt('size',Math.max(6,v-(v>48?4:2)))},
 tcol(b){openColor(b,(textObjs()[0]||{}).col||'fg',(v,live)=>{if(S.edit)restoreRange();fmt('color',v)},{key:'tc'})},
 hcol(b){openColor(b,'none',(v)=>{if(S.edit)restoreRange();fmt('hl',v)},{none:1,key:'hl'})},
 fillc(b){const o=selObjs()[0];if(!o)return toast('Select an object first');openColor(b,o.fill||'none',(v,live)=>setProp('fill',v,live),{none:1,key:'fi'})},
 strc(b){const o=selObjs()[0];if(!o)return toast('Select an object first');openColor(b,o.stroke||'none',(v,live)=>setProp('stroke',v,live),{none:1,key:'st'})},
 image(){const f=$('#fileIn');f.accept='image/*';f.multiple=true;f.onchange=()=>{[...f.files].forEach(x=>insertImageFile(x));f.value=''};f.click()},
 replimg(){const o=selObjs()[0];if(!o)return;const f=$('#fileIn');f.accept='image/*';f.multiple=false;f.onchange=()=>{const x=f.files[0];f.value='';if(!x)return;const rd=new FileReader();rd.onload=()=>placeImage(rd.result,null,0,o.id);rd.readAsDataURL(x)};f.click()},
 shapepop(b){b=b||$('[data-a=shapepop]');popup(b,`<div class="shapegrid">${Object.entries(SHAPES).map(([k,v])=>`<button data-k="${k}" title="${v[0]}"><svg viewBox="0 0 24 24"><path d="${v[1](20,18,{rad:.2})}" transform="translate(2 3)" fill="#9db8e8" stroke="#2864c5"/></svg></button>`).join('')}</div>`,p=>{p.onclick=e=>{const x=e.target.closest('[data-k]');if(x){closePop();setTool('shape:'+x.dataset.k)}}},'shape')},
 tablepop(b){b=b||$('[data-a=tablepop]');popup(b,`<div class="tablepick"><div class="cells">${Array.from({length:64},(_,i)=>`<i data-r="${Math.floor(i/8)+1}" data-c="${i%8+1}"></i>`).join('')}</div><div class="muted" id="tpl" style="margin-top:6px;font-size:12px;text-align:center">Pick size</div></div>`,p=>{const cells=$$('.cells i',p);p.onmouseover=e=>{const t=e.target.closest('i');if(!t)return;cells.forEach(c=>c.classList.toggle('hot',+c.dataset.r<=+t.dataset.r&&+c.dataset.c<=+t.dataset.c));$('#tpl',p).textContent=t.dataset.c+' × '+t.dataset.r};p.onclick=e=>{const t=e.target.closest('i');if(t){closePop();addObj(newTable(+t.dataset.r,+t.dataset.c))}}},'table')},
 chartpop(b){b=b||$('[data-a=chartpop]');popup(b,`<div class="btnrow" style="flex-direction:column;align-items:stretch;gap:4px;min-width:150px">${[['column','Column chart'],['bar','Bar chart'],['line','Line chart'],['pie','Pie chart'],['donut','Doughnut chart']].map(([k,n])=>`<button data-k="${k}" style="text-align:left;padding:6px 10px">${n}</button>`).join('')}</div>`,p=>{p.onclick=e=>{const x=e.target.closest('[data-k]');if(x){closePop();addObj(newChart(x.dataset.k))}}},'chart')},
 layoutpop(b){b=b||$('[data-a=layoutpop]');const add=!b||b.closest('#toolbar')||(b.closest('.menu'));popup(b||$('#toolbar'),`<div class="swlab" style="margin:0 0 6px">${add?'New slide with layout':'Apply layout to this slide'}</div><div class="layoutgrid">${Object.entries(LAYOUTS).map(([k,v])=>`<button data-k="${k}">${layoutPreview(k)}${v.n}</button>`).join('')}</div>`,p=>{p.onclick=e=>{const x=e.target.closest('[data-k]');if(!x)return;closePop();if(add)ACT.newslide(x.dataset.k);else applyLayout(x.dataset.k)}},'layout'+(add?'a':'b'))},
 newslide(k){if(S.edit)exitEdit();const sl=mkSlide(typeof k==='string'?k:(cs().layout==='title'?'content':cs().layout||'content'));if(deck.slides[S.cur]&&deck.slides[S.cur].tr)sl.tr=clone(deck.slides[S.cur].tr);slidesFrom(sl,S.cur+1)},
 dupslide(){const sl=clone(cs()),m={};sl.id=uid();sl.objs.forEach(o=>{m[o.id]=uid();o.id=m[o.id]});sl.anims.forEach(a=>{a.o=m[a.o]||a.o;if(a.tobj)a.tobj=m[a.tobj]||a.tobj});sl.objs.forEach(o=>{if(o.act&&o.act.obj)o.act.obj=m[o.act.obj]||o.act.obj});slidesFrom(sl,S.cur+1)},
 delslide(){if(deck.slides.length<2){toast('A presentation needs at least one slide');return}deck.slides.splice(S.cur,1);S.cur=Math.min(S.cur,deck.slides.length-1);S.sel=[];S.aSel=null;refreshAll();commit()},
 mvup(){if(S.cur>0){const[s]=deck.slides.splice(S.cur,1);deck.slides.splice(--S.cur,0,s);refreshAll();commit()}},mvdown(){if(S.cur<deck.slides.length-1){const[s]=deck.slides.splice(S.cur,1);deck.slides.splice(++S.cur,0,s);refreshAll();commit()}},
 skipslide(){cs().skip=cs().skip?0:1;renderThumbs();renderProps();commit()},
 theme(){const cur=deck.theme;const m=dlg('Theme',`<div class="themegrid">${Object.entries(THEMES).map(([k,t])=>`<button data-k="${k}"><div class="tp" style="background:${t.bg}"><i style="background:${t.fg}"></i><i style="background:${t.accent}"></i><i style="background:${t.accent2}"></i></div>${t.n}</button>`).join('')}</div><div class="swlab" style="margin-top:12px">Customise colours</div><div class="grid2" id="tcust" style="display:grid;grid-template-columns:repeat(5,1fr);gap:8px">${Object.keys(TOKS).map(k=>`<label style="font-size:11px">${TOKN[k]}<input type="color" data-k="${k}" value="${cur[k]}" style="width:100%;height:30px;padding:0;border:1px solid var(--line)"></label>`).join('')}</div><div class="swlab" style="margin-top:10px">Fonts</div><div class="fr q"><div><select id="thHead">${fontList().filter(f=>!f[1].startsWith('@')).map(([n,v])=>`<option value="${esc(v)}" ${v===cur.head?'selected':''}>${esc(n)}</option>`).join('')}</select><small>Headings</small></div><div><select id="thBody">${fontList().filter(f=>!f[1].startsWith('@')).map(([n,v])=>`<option value="${esc(v)}" ${v===cur.body?'selected':''}>${esc(n)}</option>`).join('')}</select><small>Body</small></div></div>`,[{t:'Close'}]);
  m.querySelector('.themegrid').onclick=e=>{const b=e.target.closest('[data-k]');if(b){setTheme(b.dataset.k);closeDlg()}};
  const upd=()=>{const t=Object.assign({},deck.theme);$$('#tcust input',m).forEach(i=>t[i.dataset.k]=i.value);t.head=$('#thHead',m).value;t.body=$('#thBody',m).value;t.key='custom';deck.theme=t;refreshAll()};$$('#tcust input',m).forEach(i=>{i.oninput=upd;i.onchange=()=>commit()});$('#thHead',m).onchange=()=>{upd();commit()};$('#thBody',m).onchange=()=>{upd();commit()}},
 bg(){const b=$('[data-col=sbg]');S.tab='slide';renderProps();setTimeout(()=>{const x=$('[data-col=sbg]');x&&x.click()},50)},
 bgimg(){const f=$('#fileIn');f.accept='image/*';f.multiple=false;f.onchange=()=>{const x=f.files[0];f.value='';if(x)readImageFile(x,url=>{const id='a'+uid();deck.assets[id]=url;const prev=cs().bgimg;cs().bgimg={a:id,fit:prev?prev.fit:'cover',dim:prev?prev.dim:0};renderStage();renderProps();commit();thumbSoon()})};f.click()},
 bgimgrm(){delete cs().bgimg;renderStage();renderProps();commit();thumbSoon()},
 bgimgall(){const b=cs().bgimg;if(!b)return;deck.slides.forEach(s=>{s.bgimg=Object.assign({},b)});renderStage();renderThumbs();commit();toast('Picture applied to all slides')},
 bgreset(){cs().bg='';renderStage();renderProps();commit();thumbSoon()},
 size(){const d=deck;dlg('Page size',`<label>Slide size<select id="psz" class="txt"><option value="1280x720" ${d.w===1280?'selected':''}>Widescreen 16:9</option><option value="960x720" ${d.w===960?'selected':''}>Standard 4:3</option><option value="1152x720" ${d.w===1152?'selected':''}>Widescreen 16:10</option><option value="720x720" ${d.w===720?'selected':''}>Square 1:1</option></select></label><p class="muted" style="font-size:12px">Everything is scaled to fit the new page shape.</p>`,[{t:'Cancel'},{t:'Apply',p:1,fn:()=>{const[w,h]=$('#psz').value.split('x').map(Number);if(w===deck.w&&h===deck.h)return;const k=Math.min(w/deck.w,h/deck.h),ox=(w-deck.w*k)/2,oy=(h-deck.h*k)/2;deck.slides.forEach(s=>s.objs.forEach(o=>{o.x=Math.round(o.x*k+ox);o.y=Math.round(o.y*k+oy);o.w=Math.round(o.w*k);o.h=Math.round(o.h*k);if(o.fs)o.fs=Math.max(6,Math.round(o.fs*k));if(o.t==='line'||o.stroke!=='none')o.sw=o.sw?Math.max(1,Math.round(o.sw*k)):o.sw}));deck.w=w;deck.h=h;S.fit=true;refreshAll();commit()}}])},
 footer(){const f=deck.foot;dlg('Slide number & footer',`<label class="chk" style="display:flex;gap:8px;align-items:center;color:var(--ink);font-size:14px"><input type="checkbox" id="fon" ${f.on?'checked':''}> Show footer on slides</label><label class="chk" style="display:flex;gap:8px;align-items:center;color:var(--ink);font-size:14px;margin-top:6px"><input type="checkbox" id="fnum" ${f.num?'checked':''}> Slide number</label><label style="margin-top:8px">Footer text<input class="txt" id="ftx" value="${esc(f.text)}"></label>`,[{t:'Cancel'},{t:'Apply',p:1,fn:()=>{deck.foot={on:$('#fon').checked?1:0,num:$('#fnum').checked?1:0,text:$('#ftx').value};refreshAll();commit()}}])},
 link(){if(!S.edit){toast('Select some text in a text box first');return}const sel=savedRange?savedRange.toString():'';ask('Insert link','Web address (https://…)', 'https://',u=>{if(!/^(https?:|mailto:)/i.test(u))u='https://'+u;restoreRange();document.execCommand('createLink',false,u)},'Link')},
 zin(){setZoom(S.zoom*1.15)},zout(){setZoom(S.zoom/1.15)},z100(){setZoom(1)},fit(){fitZoom()},
 grid(){SET.grid=!SET.grid;saveSettings();renderStage();toast(SET.grid?'Grid on':'Grid off')},snap(){SET.snap=!SET.snap;saveSettings();toast(SET.snap?'Snapping on':'Snapping off')},
 notes(){ACT.tpN()},tpL(){SET.lv=SET.lv===false;pSave()},tpR(){SET.rv=SET.rv===false;pSave()},tpN(){SET.nv=SET.nv===false;pSave()},
 lwp(){SET.lw=(SET.lw||curW('#thumbs'))+30;pSave()},lwm(){SET.lw=(SET.lw||curW('#thumbs'))-30;pSave()},rwp(){SET.rw=(SET.rw||curW('#props'))+40;pSave()},rwm(){SET.rw=(SET.rw||curW('#props'))-40;pSave()},nhp(){SET.nh=(SET.nh||curH('#notes'))+30;pSave()},nhm(){SET.nh=(SET.nh||curH('#notes'))-30;pSave()},plreset(){SET.lw=SET.rw=SET.nh=null;SET.lv=SET.rv=SET.nv=true;pSave()},
 tabAnim(){S.tab='anim';renderProps()},
 trall(){const t=clone(cs().tr);deck.slides.forEach(s=>s.tr=clone(t));commit();renderThumbs();toast('Transition applied to all slides')},
 addrow(){const o=selObjs()[0];if(o&&o.t==='table'){syncTable(o);o.rows.push(o.rows[0].map(()=>''));o.h=Math.round(o.h*o.rows.length/(o.rows.length-1));reObjs();commit()}},
 delrow(){const o=selObjs()[0];if(o&&o.t==='table'&&o.rows.length>1){syncTable(o);o.h=Math.round(o.h*(o.rows.length-1)/o.rows.length);o.rows.pop();reObjs();commit()}},
 addcol(){const o=selObjs()[0];if(o&&o.t==='table'){syncTable(o);o.rows.forEach((r,i)=>r.push(i===0&&o.hdr?'Column '+(r.length+1):''));reObjs();commit()}},
 delcol(){const o=selObjs()[0];if(o&&o.t==='table'&&o.rows[0].length>1){syncTable(o);o.rows.forEach(r=>r.pop());reObjs();commit()}},
 applychart(){const o=selObjs()[0];if(!o||o.t!=='chart')return;const cd=csvToCd($('#cdata').value);if(!cd){toast('Need a header row and at least one data row');return}o.cd=cd;reObjs();commit()},
 keys(){dlg('Keyboard shortcuts',`<table style="width:100%;font-size:13px;border-collapse:collapse">${[['F5 / Shift+F5','Present from start / this slide'],['Ctrl+M','New slide'],['Ctrl+D','Duplicate'],['Del','Delete'],['Arrows (Shift = ×10)','Nudge selected objects'],['Enter / double-click','Edit text'],['Esc','Stop editing / deselect / cancel tool'],['Ctrl+Z / Ctrl+Y','Undo / redo'],['Ctrl+C / X / V','Copy / cut / paste objects, pictures and text'],['Ctrl+B / I / U','Bold / italic / underline'],['Ctrl+A','Select all objects'],['Ctrl+S / Ctrl+O','Save / open'],['Ctrl + wheel','Zoom'],['Shift while dragging','Constrain axis / keep proportions / snap rotation'],['Alt while dragging','Disable snapping'],['Present: → ↓ Space / ← ↑','Next / previous'],['Present: B / W','Black / white screen'],['Present: P','Presenter view with notes'],['Present: L','Laser pointer'],['Present: number + Enter','Go to slide'],['Present: Esc','Exit']].map(r=>`<tr><td style="padding:4px 6px;white-space:nowrap"><kbd style="background:#eef1f6;border-radius:4px;padding:1px 6px">${r[0]}</kbd></td><td style="padding:4px 6px;color:var(--muted)">${r[1]}</td></tr>`).join('')}</table>`)},
 about(){dlg('About Present',`<p><b>${esc(TR('Present {version} beta',{version:APP_VERSION}))}</b> — ${esc(TR('a small, offline presentation maker for NucleoOS.'))}</p><p class="muted">${esc(TR('Slides, shapes, pictures, tables, charts, animations, click-triggered interactions, a presenter view, and saving as PowerPoint or PDF. Drafts stay on this device. Nothing is sent anywhere.'))}</p><p class="muted" style="font-size:12px">${esc(TR('Beta: please report anything that breaks.'))}</p>`)}
});
function syncTable(o){const ob=obEl(o.id);if(ob&&S.edit===o.id)o.rows=$$('tr',ob).map(tr=>$$('td',tr).map(td=>clean(td.innerHTML)))}

/* ---------- keyboard ---------- */
document.addEventListener('keydown',e=>{
 if($('#pres').classList.contains('open'))return;
 const mod=e.ctrlKey||e.metaKey,k=e.key,tg=e.target,inField=/INPUT|TEXTAREA|SELECT/.test(tg.tagName);
 if($('#mback').style.display==='flex'){if(k==='Escape')closeDlg();return}
 if(k==='Escape'){if($('#tpop').classList.contains('open')){closePop();return}if(S.tool){setTool(null);return}if(S.edit){exitEdit();return}if(S.sel.length){S.sel=[];drawSel();renderProps()}return}
 if(mod&&k.toLowerCase()==='s'){e.preventDefault();runAct(e.shiftKey?'saveas':'save');return}
 if(mod&&k.toLowerCase()==='o'){e.preventDefault();runAct('open');return}
 if(mod&&k.toLowerCase()==='p'){e.preventDefault();runAct('pdf');return}
 if(k==='F5'){e.preventDefault();runAct(e.shiftKey?'playcur':'play');return}
 if(inField)return;
 if(S.edit){if(mod&&k.toLowerCase()==='b'){e.preventDefault();fmt('b')}if(mod&&k.toLowerCase()==='i'){e.preventDefault();fmt('i')}if(mod&&k.toLowerCase()==='u'){e.preventDefault();fmt('u')}return}
 if(mod&&k.toLowerCase()==='z'){e.preventDefault();e.shiftKey?redo():undo();return}
 if(mod&&k.toLowerCase()==='y'){e.preventDefault();redo();return}
 if(mod&&k.toLowerCase()==='d'){e.preventDefault();dupObjs();return}
 if(mod&&k.toLowerCase()==='a'){e.preventDefault();ACT.selall();return}
 if(mod&&k.toLowerCase()==='m'){e.preventDefault();ACT.newslide();return}
 if(mod&&(k==='+'||k==='=')){e.preventDefault();ACT.zin();return}if(mod&&k==='-'){e.preventDefault();ACT.zout();return}
 if(k==='Delete'||k==='Backspace'){if(S.sel.length){e.preventDefault();delObjs()}else if(k==='Delete'){}return}
 if(k==='Enter'&&S.sel.length===1){const o=getObj(S.sel[0]);if(o&&['text','shape','table'].includes(o.t)){e.preventDefault();startEdit(o.id)}return}
 if(k.startsWith('Arrow')){const d=e.shiftKey?10:1;if(S.sel.length){e.preventDefault();selObjs().forEach(o=>{if(o.lock)return;if(k==='ArrowLeft')o.x-=d;if(k==='ArrowRight')o.x+=d;if(k==='ArrowUp')o.y-=d;if(k==='ArrowDown')o.y+=d});S.sel.forEach(id=>{const o=getObj(id),el=obEl(id);if(o&&el){el.style.left=o.x+'px';el.style.top=o.y+'px'}});drawSel();clearTimeout(window._nt);window._nt=setTimeout(()=>{commit();thumbSoon();renderProps()},350)}
  else if(k==='ArrowUp'||k==='ArrowLeft')gotoSlide(S.cur-1);else if(k==='ArrowDown'||k==='ArrowRight')gotoSlide(S.cur+1);return}
 if(k==='PageUp'){gotoSlide(S.cur-1)}if(k==='PageDown'){gotoSlide(S.cur+1)}});
$('#stagewrap').addEventListener('wheel',e=>{if(e.ctrlKey||e.metaKey){e.preventDefault();setZoom(S.zoom*(e.deltaY<0?1.1:1/1.1))}},{passive:false});
$('#zoomr').oninput=e=>setZoom(+e.target.value/100);$('#bFit').onclick=fitZoom;
addEventListener('resize',()=>{if(S.fit)fitZoom();thumbSoon()});
$('#notesTa').addEventListener('input',e=>{cs().notes=e.target.value;dirty=true;scheduleSave()});$('#notesTa').addEventListener('change',()=>commit());
$('#title').addEventListener('input',e=>{deck.title=e.target.value;dirty=true;scheduleSave()});$('#title').addEventListener('change',()=>commit());

function refreshAll(){$('#title').value=deck.title;renderStage();renderThumbs();renderProps();updUndo();$('#sinfo').textContent=slideInfo()}

/* ---------- panel layout: resizable / hideable side panels and notes ---------- */
const curW=s=>$(s).offsetWidth||0,curH=s=>$(s).offsetHeight||0;
function applyPanels(){const d=document.documentElement.style,B=document.body.classList,W=innerWidth;
 const lw=SET.lw==null?null:clamp(SET.lw,120,Math.min(400,W*.4)),rw=SET.rw==null?null:clamp(SET.rw,200,Math.min(580,W*.5)),nh=SET.nh==null?null:clamp(SET.nh,40,Math.max(60,innerHeight*.5));
 if(lw==null)d.removeProperty('--lw');else d.setProperty('--lw',lw+'px');
 if(rw==null){d.removeProperty('--rw');d.setProperty('--rz',1)}else{d.setProperty('--rw',rw+'px');d.setProperty('--rz',clamp(rw/292,.78,1.7))}
 if(nh==null)d.removeProperty('--nh');else d.setProperty('--nh',nh+'px');
 B.toggle('hideL',SET.lv===false);B.toggle('hideR',SET.rv===false);B.toggle('hideN',SET.nv===false);
 $$('.ptog button').forEach(b=>b.classList.toggle('on',({tpL:SET.lv,tpR:SET.rv,tpN:SET.nv})[b.dataset.a]!==false));
 clearTimeout(applyPanels._t);applyPanels._t=setTimeout(()=>{renderThumbs();if(S.fit)fitZoom()},60)}
function pSave(){saveSettings();applyPanels()}
function splitDrag(id,key,get,calc){const el=$(id);el.addEventListener('pointerdown',e=>{e.preventDefault();el.setPointerCapture(e.pointerId);el.classList.add('drag');const p0=e.clientX,q0=e.clientY,v0=get();
  const mv=ev=>{SET[key]=Math.round(calc(v0,ev.clientX-p0,ev.clientY-q0));applyPanels()},up=()=>{el.classList.remove('drag');el.removeEventListener('pointermove',mv);el.removeEventListener('pointerup',up);saveSettings()};el.addEventListener('pointermove',mv);el.addEventListener('pointerup',up)});
 el.addEventListener('dblclick',()=>{SET[key]=null;pSave()})}
splitDrag('#spL','lw',()=>curW('#thumbs'),(v,dx)=>v+dx);splitDrag('#spR','rw',()=>curW('#props'),(v,dx)=>v-dx);splitDrag('#spN','nh',()=>curH('#notes'),(v,dx,dy)=>v-dy);
$('#statusbar').addEventListener('click',e=>{const b=e.target.closest('.ptog button');if(b)ACT[b.dataset.a]()});

document.addEventListener('mousedown',e=>{if(e.target.closest&&e.target.closest('[data-nomd]'))e.preventDefault()});
