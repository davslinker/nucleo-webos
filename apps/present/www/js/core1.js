/* SPDX-License-Identifier: AGPL-3.0-or-later */
'use strict';
// Present: an offline slide editor and player. Shared globals across the classic scripts of this folder.
const APP_VERSION='1.0.0';
const TR=(s,v)=>window.PresentI18n.tr(s,v);
const $=(s,r=document)=>r.querySelector(s),$$=(s,r=document)=>[...r.querySelectorAll(s)];
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const uid=()=>Math.random().toString(36).slice(2,9);
const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
const rnd=v=>Math.round(v*10)/10;
const clone=o=>JSON.parse(JSON.stringify(o));
let toastT;function toast(m,v){const t=$('#toast');if(!t)return;t.textContent=TR(m,v);t.classList.add('show');clearTimeout(toastT);toastT=setTimeout(()=>t.classList.remove('show'),2600)}

/* ---------- icons ---------- */
const IC={
 text:'<path d="M5 6V4h14v2M12 4v16M9 20h6"/>',shape:'<rect x="4" y="5" width="16" height="14" rx="2"/>',image:'<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="1.6"/><path d="M21 16l-5-5-8 8"/>',
 table:'<rect x="3" y="4" width="18" height="16" rx="1"/><path d="M3 10h18M3 15h18M9 4v16M15 4v16"/>',chart:'<path d="M4 20V4M4 20h16"/><rect x="7" y="12" width="3" height="6"/><rect x="12" y="8" width="3" height="10"/><rect x="17" y="5" width="3" height="13"/>',
 line:'<path d="M5 19L19 5"/>',arrow:'<path d="M5 19L18 6"/><path d="M9 5.5h9.5V15"/>',undo:'<path d="M9 14L4 9l5-5"/><path d="M4 9h10a6 6 0 010 12h-3"/>',redo:'<path d="M15 14l5-5-5-5"/><path d="M20 9H10a6 6 0 000 12h3"/>',
 play:'<path d="M7 4l13 8-13 8z"/>',plus:'<path d="M12 5v14M5 12h14"/>',trash:'<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>',copy:'<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 00-2-2H6a2 2 0 00-2 2v8a2 2 0 002 2h2"/>',
 front:'<rect x="9" y="9" width="11" height="11" rx="1" fill="currentColor"/><path d="M5 15V5h10"/>',back:'<rect x="4" y="4" width="11" height="11" rx="1" fill="currentColor"/><path d="M9 20h11V9"/>',
 left:'<path d="M4 6h16M4 10h10M4 14h16M4 18h10"/>',center:'<path d="M4 6h16M7 10h10M4 14h16M7 18h10"/>',right:'<path d="M4 6h16M10 10h10M4 14h16M10 18h10"/>',
 ul:'<path d="M9 6h11M9 12h11M9 18h11"/><circle cx="4.5" cy="6" r="1" fill="currentColor"/><circle cx="4.5" cy="12" r="1" fill="currentColor"/><circle cx="4.5" cy="18" r="1" fill="currentColor"/>',ol:'<path d="M10 6h10M10 12h10M10 18h10M4 5h1v4M4 14h2l-2 3h2"/>',
 fill:'<path d="M5 11l7-7 7 7-7 7z"/><path d="M19 15s2 2.2 2 3.5a2 2 0 01-4 0c0-1.3 2-3.5 2-3.5z" fill="currentColor"/>',stroke:'<rect x="5" y="5" width="14" height="14" rx="2"/>',
 al:'<path d="M4 4v16M8 8h12v3H8zM8 14h7v3H8z"/>',ac:'<path d="M12 4v16M5 8h14v3H5zM8 14h8v3H8z"/>',ar:'<path d="M20 4v16M4 8h12v3H4zM9 14h7v3H9z"/>',at:'<path d="M4 4h16M8 8v12M14 8v7"/>',am:'<path d="M4 12h16M8 5v14M14 8v8"/>',ab:'<path d="M4 20h16M8 4v12M14 9v7"/>',
 flipH:'<path d="M12 4v16M8 7L3 17h5zM16 7l5 10h-5z"/>',flipV:'<path d="M4 12h16M7 8l10-5v5zM7 16l10 5v-5z"/>',anim:'<circle cx="12" cy="12" r="3"/><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M18.4 5.6l-2.1 2.1M7.7 16.3l-2.1 2.1"/>',
 up:'<path d="M6 15l6-6 6 6"/>',down:'<path d="M6 9l6 6 6-6"/>',link:'<path d="M10 14a4 4 0 005.7 0l3-3a4 4 0 00-5.7-5.7l-1 1M14 10a4 4 0 00-5.7 0l-3 3a4 4 0 005.7 5.7l1-1"/>',
 distH:'<path d="M4 4v16M20 4v16M10 8h4v8h-4z"/>',distV:'<path d="M4 4h16M4 20h16M8 10h8v4H8z"/>',lock:'<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 018 0v3"/>',play:'<path d="M8 5l11 7-11 7z" fill="currentColor"/>',prev:'<path d="M15 5l-7 7 7 7"/>',next:'<path d="M9 5l7 7-7 7"/>',full:'<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>',close:'<path d="M6 6l12 12M18 6L6 18"/>',spark:'<path d="M12 3l2.2 6.8L21 12l-6.8 2.2L12 21l-2.2-6.8L3 12l6.8-2.2z" fill="currentColor"/>'
};
const ico=(n,s)=>`<svg class="ico" viewBox="0 0 24 24"${s?` style="${s}"`:''}>${IC[n]||''}</svg>`;

/* ---------- themes, fonts, layouts ---------- */
const F_SANS='Inter,"Segoe UI",Calibri,Carlito,Arial,sans-serif',F_SERIF='Georgia,"Times New Roman",serif';
const THEMES={
 nucleo:{n:'Nucleo',bg:'#ffffff',fg:'#202633',accent:'#2864c5',accent2:'#e07b39',muted:'#697386',head:F_SANS,body:F_SANS},
 midnight:{n:'Midnight',bg:'#172235',fg:'#f2f5fb',accent:'#8fb5ff',accent2:'#ffb86b',muted:'#9fb0cc',head:F_SANS,body:F_SANS},
 paper:{n:'Paper',bg:'#faf6ee',fg:'#2b2620',accent:'#a4472b',accent2:'#3b6e5b',muted:'#80766a',head:F_SERIF,body:F_SERIF},
 forest:{n:'Forest',bg:'#f1f6f1',fg:'#1f2d24',accent:'#2f7d4f',accent2:'#c9852b',muted:'#60756a',head:F_SANS,body:F_SANS},
 sunset:{n:'Sunset',bg:'#fff4ec',fg:'#3a2018',accent:'#d6492f',accent2:'#f2a33a',muted:'#8a6a5e',head:F_SANS,body:F_SANS},
 ocean:{n:'Ocean',bg:'#0b2a3d',fg:'#e9f6fb',accent:'#47c1e8',accent2:'#f5c04e',muted:'#8ab3c4',head:F_SANS,body:F_SANS},
 plum:{n:'Plum',bg:'#f5f0fa',fg:'#2a1c3a',accent:'#7a3fb4',accent2:'#e0587a',muted:'#7d6e90',head:F_SANS,body:F_SANS},
 mono:{n:'Mono',bg:'#ffffff',fg:'#111111',accent:'#111111',accent2:'#8a8a8a',muted:'#777777',head:'"Courier New",Courier,monospace',body:'"Courier New",Courier,monospace'}
};
const FONTS=[['Theme body','@body','Theme'],['Theme heading','@head','Theme'],
 ['Calibri','Calibri,Carlito,sans-serif','Office-style'],['Arial','Arial,"Liberation Sans",Helvetica,sans-serif','Office-style'],['Helvetica','Helvetica,Arial,"Liberation Sans",sans-serif','Office-style'],['Georgia','Georgia,"DejaVu Serif",serif','Office-style'],['Times New Roman','"Times New Roman",Times,"Liberation Serif",serif','Office-style'],['Verdana','Verdana,Geneva,"DejaVu Sans",sans-serif','Office-style'],['Tahoma','Tahoma,Geneva,"DejaVu Sans",sans-serif','Office-style'],['Trebuchet MS','"Trebuchet MS","DejaVu Sans",sans-serif','Office-style'],['Palatino Linotype','"Palatino Linotype",Palatino,"Book Antiqua",serif','Office-style'],['Garamond','Garamond,"EB Garamond","Times New Roman",serif','Office-style'],['Courier New','"Courier New",Courier,"Liberation Mono",monospace','Office-style'],['Comic Sans MS','"Comic Sans MS","Comic Neue",cursive','Office-style'],
 ['Liberation Sans','"Liberation Sans",Arial,sans-serif','Free / LibreOffice'],['Liberation Serif','"Liberation Serif","Times New Roman",serif','Free / LibreOffice'],['Liberation Mono','"Liberation Mono","Courier New",monospace','Free / LibreOffice'],['Carlito','Carlito,Calibri,sans-serif','Free / LibreOffice'],['Caladea','Caladea,Cambria,serif','Free / LibreOffice'],['DejaVu Sans','"DejaVu Sans",Verdana,sans-serif','Free / LibreOffice'],['DejaVu Serif','"DejaVu Serif",Georgia,serif','Free / LibreOffice'],['DejaVu Sans Mono','"DejaVu Sans Mono","Courier New",monospace','Free / LibreOffice']];
const TOKS={bg:'--t-bg',fg:'--t-fg',accent:'--t-accent',accent2:'--t-accent2',muted:'--t-muted'};
const TOKN={bg:'Background',fg:'Text',accent:'Accent 1',accent2:'Accent 2',muted:'Muted'};
const PALETTE=['#000000','#434343','#808080','#b7b7b7','#ffffff','#d93025','#f28b25','#f4c20d','#34a853','#12a4a4','#2864c5','#7a3fb4','#e0587a','#8b5a2b','#a4c2f4','#fce5cd'];
const cv=c=>(!c||c==='none')?'transparent':(TOKS[c]?`var(${TOKS[c]})`:c);
const themeVars=t=>`--t-bg:${t.bg};--t-fg:${t.fg};--t-accent:${t.accent};--t-accent2:${t.accent2};--t-muted:${t.muted};--t-head:${t.head};--t-body:${t.body}`;
const rc=(c,dk)=>{dk=dk||deck;if(!c||c==='none')return null;return TOKS[c]?dk.theme[c]:c};          // resolved colour
const fontCss=f=>f==='@head'?'var(--t-head)':(!f||f==='@body')?'var(--t-body)':f;
const chartPal=()=>['accent','accent2','#2f9e6e','#8e5bd0','#d94f70','#e0b43b','#3a9ad9','#7a8699'];

const LAYOUTS={
 title:{n:'Title',o:[{role:'title',x:.1,y:.28,w:.8,h:.22,fs:64,al:'center',va:'bottom',b:1,ph:'Click to add title'},{role:'sub',x:.15,y:.54,w:.7,h:.14,fs:30,al:'center',va:'top',col:'muted',ph:'Subtitle'}]},
 content:{n:'Title + content',o:[{role:'title',x:.06,y:.05,w:.88,h:.15,fs:44,va:'mid',b:1,ph:'Click to add title'},{role:'body',x:.06,y:.24,w:.88,h:.66,fs:30,va:'top',bul:1,ph:'Click to add text'}]},
 section:{n:'Section',o:[{role:'title',x:.08,y:.36,w:.84,h:.2,fs:56,va:'mid',b:1,col:'accent',ph:'Section title'}]},
 two:{n:'Two columns',o:[{role:'title',x:.06,y:.05,w:.88,h:.15,fs:44,va:'mid',b:1,ph:'Click to add title'},{role:'body',x:.06,y:.24,w:.42,h:.66,fs:28,va:'top',bul:1,ph:'Left column'},{role:'body',x:.52,y:.24,w:.42,h:.66,fs:28,va:'top',bul:1,ph:'Right column'}]},
 titleonly:{n:'Title only',o:[{role:'title',x:.06,y:.05,w:.88,h:.15,fs:44,va:'mid',b:1,ph:'Click to add title'}]},
 blank:{n:'Blank',o:[]}
};

/* ---------- model ---------- */
let deck,S={cur:0,sel:[],edit:null,zoom:1,fit:true,tool:null,tab:'fmt',aSel:null,clip:null};
let hist=[],hpos=-1,dirty=false;
const SET={noWarn:false,auto:true,snap:true,grid:false,spell:false,lv:true,rv:true,nv:true,lw:null,rw:null,nh:null};
async function loadSettings(){try{Object.assign(SET,await PresentHost.settings.load())}catch(e){}}
function saveSettings(){try{PresentHost.settings.save(SET).catch(()=>{})}catch(e){}}

function mkObj(t,p){return Object.assign({id:uid(),t,x:100,y:100,w:300,h:160,r:0},p)}
function mkText(p){return mkObj('text',Object.assign({html:'',fs:28,col:'fg',font:'@body',al:'left',va:'top',fit:0,pad:8},p))}
function mkShape(kind,p){return mkObj('shape',Object.assign({shape:kind,fill:'accent',stroke:'none',sw:2,html:'',fs:26,col:'bg',font:'@body',al:'center',va:'mid',pad:10,op:1,rad:.16,dash:''},p))}
function layoutObjs(key,dw,dh){return (LAYOUTS[key]||LAYOUTS.blank).o.map(l=>{const o=mkText({role:l.role,x:Math.round(l.x*dw),y:Math.round(l.y*dh),w:Math.round(l.w*dw),h:Math.round(l.h*dh),fs:Math.round(l.fs*dh/720),al:l.al||'left',va:l.va||'top',b:l.b?1:0,col:l.col||'fg',font:l.role==='title'?'@head':'@body',ph:l.ph,fit:1,html:l.bul?'<ul><li><br></li></ul>':''});return o})}
function mkSlide(layout,dw,dh){return{id:uid(),layout,bg:'',notes:'',skip:0,tr:{type:'none',dir:'left',dur:500},objs:layoutObjs(layout,dw||deck.w,dh||deck.h),anims:[]}}
function newDeck(demo){const d={v:1,id:uid(),title:'Untitled presentation',w:1280,h:720,theme:Object.assign({key:'nucleo'},THEMES.nucleo),foot:{num:0,text:'',on:0},assets:{},slides:[]};deck=d;d.slides.push(mkSlide('title'));const s=d.slides[0];s.objs[0].html='Untitled presentation';s.objs[1].html=esc(TR('Click to edit this subtitle'));if(demo)addDemo(d);return d}
function addDemo(d){const tx=(o,html)=>{o.html=html;return o},fade={type:'fade',dir:'left',dur:450};
 const s1=d.slides[0];s1.objs[0].html=esc(TR('Welcome to Present'));s1.objs[1].html=esc(TR('Slides that travel with you, offline'));s1.tr=fade;s1.notes=TR('Press F5 to start the show. Arrow keys or clicks move forward; P opens the presenter view.');
 const s2=mkSlide('content',d.w,d.h);s2.tr=fade;tx(s2.objs[0],esc(TR('What is inside')));tx(s2.objs[1],'<ul>'+['Text, shapes, pictures, tables and charts','Entrance, emphasis and exit animations','Click-triggered interactions','Presenter view with notes and a timer','Save as PowerPoint or PDF'].map(x=>'<li>'+esc(TR(x))+'</li>').join('')+'</ul>');
 const badge=mkShape('round',{id:'badge',x:830,y:560,w:360,h:90,fill:'accent2',html:'<b>'+esc(TR('Works fully offline'))+'</b>',fs:30,col:'bg',rad:.5,name:TR('Offline badge')});s2.objs.push(badge);s2.anims=[{o:'badge',k:'in',eff:'pop',trig:'click',tobj:'',dir:'left',dur:500,delay:0}];s2.notes=TR('Click once in the show to pop the badge in.');
 const s3=mkSlide('titleonly',d.w,d.h);s3.tr=fade;tx(s3.objs[0],esc(TR('Try an interaction')));
 const btn=mkShape('round',{id:'btn',x:90,y:260,w:360,h:96,fill:'accent',html:'<b>'+esc(TR('Click me'))+'</b>',fs:34,col:'bg',rad:.25,name:TR('Reveal button'),act:{type:'toggle',obj:'panel'}});
 const panel=mkShape('round',{id:'panel',x:560,y:200,w:620,h:300,fill:'accent2',html:esc(TR('Hello! I was hidden until you clicked the button. Click it again to hide me.')),fs:34,col:'bg',rad:.08,hidden:1,name:TR('Hidden panel'),pad:28});
 const star=mkShape('star',{id:'star',x:150,y:430,w:200,h:200,fill:'fg',name:TR('Star')});
 const hint=mkText({id:'hint',x:90,y:660,w:1100,h:44,fs:20,col:'muted',html:esc(TR('Present with F5. “Click me” shows or hides the panel; clicking the star triggers a pulse animation.')),pad:0,name:TR('Hint')});
 s3.objs.push(btn,panel,star,hint);s3.anims=[{o:'star',k:'emph',eff:'spin',trig:'obj',tobj:'star',dir:'left',dur:700,delay:0}];s3.notes=TR('Interactions: select an object, open the Animate tab and choose what happens when it is clicked.');
 d.slides.push(s2,s3)}
const cs=()=>deck.slides[S.cur];
const getObj=(id,sl)=>(sl||cs()).objs.find(o=>o.id===id);
const selObjs=()=>S.sel.map(id=>getObj(id)).filter(Boolean);
const OBJ_KEYS={text:'Text {n}',shape:'Shape {n}',image:'Picture {n}',line:'Line {n}',table:'Table {n}',chart:'Chart {n}'};
const objLabel=o=>o.name||TR(OBJ_KEYS[o.t]||'Object {n}',{n:cs().objs.indexOf(o)+1});
const slideInfo=()=>TR('Slide {n} of {total}',{n:S.cur+1,total:deck.slides.length});
const objName=o=>o.name||({text:'Text',shape:'Shape',image:'Picture',line:'Line',table:'Table',chart:'Chart'}[o.t]||'Object')+' '+(cs().objs.indexOf(o)+1);

/* ---------- history ---------- */
const snap=()=>JSON.stringify(Object.assign({},deck,{assets:0}));
function commit(){const s=snap();if(hist[hpos]===s)return;hist=hist.slice(0,hpos+1);hist.push(s);if(hist.length>80)hist.shift();hpos=hist.length-1;dirty=true;updUndo();scheduleSave()}
function restoreSnap(s){const d=JSON.parse(s);d.assets=deck.assets;deck=d;S.cur=clamp(S.cur,0,deck.slides.length-1);S.sel=S.sel.filter(id=>getObj(id));S.edit=null;S.aSel=null;refreshAll()}
function undo(){if(S.edit)return;if(hpos>0){hpos--;restoreSnap(hist[hpos]);dirty=true;scheduleSave()}}
function redo(){if(S.edit)return;if(hpos<hist.length-1){hpos++;restoreSnap(hist[hpos]);dirty=true;scheduleSave()}}
function updUndo(){const u=$('[data-a=undo]'),r=$('[data-a=redo]');if(u)u.disabled=hpos<=0;if(r)r.disabled=hpos>=hist.length-1}

/* ---------- sanitising rich text ---------- */
const OKTAG=new Set('B,I,U,S,STRIKE,STRONG,EM,SUB,SUP,BR,DIV,P,SPAN,UL,OL,LI,A,H1,H2,H3'.split(',')),DROP=new Set('SCRIPT,STYLE,IFRAME,OBJECT,EMBED,LINK,META,SVG,IMG,VIDEO,AUDIO,FORM,INPUT,BUTTON,TEXTAREA,SELECT,TEMPLATE,NOSCRIPT'.split(','));
function clean(html){const t=document.createElement('template');t.innerHTML=html||'';
 (function walk(n){[...n.childNodes].forEach(c=>{if(c.nodeType===3)return;if(c.nodeType!==1){c.remove();return}
  if(DROP.has(c.tagName)){c.remove();return}
  walk(c);if(!OKTAG.has(c.tagName)){c.replaceWith(...c.childNodes);return}
  const st=c.style,keep=[],g=(p,v)=>{if(v)keep.push(p+':'+v)};
  if(/^(SPAN|DIV|P|LI|UL|OL|A|B|I|U|S)$/.test(c.tagName)){
   const col=st.color;if(col&&!/url|expression|javascript/i.test(col))g('color',col);
   const fs=st.fontSize;if(fs&&/^[\d.]+px$/.test(fs))g('font-size',fs);
   const ff=st.fontFamily;if(ff&&!/[;<>{}]|url\(/i.test(ff))g('font-family',ff);
   if(st.fontWeight)g('font-weight',st.fontWeight);if(st.fontStyle)g('font-style',st.fontStyle);
   const td=st.textDecorationLine||st.textDecoration;if(td&&/^[a-z -]+$/.test(td))g('text-decoration',td);
   const bg=st.backgroundColor;if(bg&&!/url|expression/i.test(bg))g('background-color',bg);
   const ta=st.textAlign;if(ta&&/^(left|right|center|justify)$/.test(ta))g('text-align',ta);
   const lh=st.lineHeight;if(lh&&/^[\d.]+$/.test(lh))g('line-height',lh)}
  const href=c.tagName==='A'?(c.getAttribute('href')||''):'';
  [...c.attributes].forEach(a=>c.removeAttribute(a.name));
  if(keep.length)c.setAttribute('style',keep.join(';'));
  if(c.tagName==='A'){if(/^(https?:|mailto:|#)/i.test(href)){c.setAttribute('href',href);c.setAttribute('rel','noopener')}else c.replaceWith(...c.childNodes)}
 })})(t.content);
 return t.innerHTML}

/* ---------- shapes ---------- */
const pts=(a,w,h)=>'M'+a.map(([x,y])=>(x*w).toFixed(1)+' '+(y*h).toFixed(1)).join('L')+'Z';
const SHAPES={
 rect:['Rectangle',(w,h)=>`M0 0H${w}V${h}H0Z`],
 round:['Rounded rectangle',(w,h,o)=>{const r=Math.min(clamp((o&&o.rad!=null?o.rad:.16),0,.5)*Math.min(w,h),Math.min(w,h)/2);return `M${r} 0H${w-r}A${r} ${r} 0 0 1 ${w} ${r}V${h-r}A${r} ${r} 0 0 1 ${w-r} ${h}H${r}A${r} ${r} 0 0 1 0 ${h-r}V${r}A${r} ${r} 0 0 1 ${r} 0Z`}],
 ellipse:['Ellipse',(w,h)=>`M0 ${h/2}A${w/2} ${h/2} 0 1 0 ${w} ${h/2}A${w/2} ${h/2} 0 1 0 0 ${h/2}Z`],
 triangle:['Triangle',(w,h)=>pts([[.5,0],[1,1],[0,1]],w,h)],
 rtri:['Right triangle',(w,h)=>pts([[0,0],[1,1],[0,1]],w,h)],
 diamond:['Diamond',(w,h)=>pts([[.5,0],[1,.5],[.5,1],[0,.5]],w,h)],
 pentagon:['Pentagon',(w,h)=>pts([[.5,0],[1,.38],[.81,1],[.19,1],[0,.38]],w,h)],
 hexagon:['Hexagon',(w,h)=>pts([[.25,0],[.75,0],[1,.5],[.75,1],[.25,1],[0,.5]],w,h)],
 star:['Star',(w,h)=>pts(Array.from({length:10},(_,i)=>{const a=(-90+36*i)*Math.PI/180,r=i%2?.2:.5;return[.5+r*Math.cos(a)*1.05,.5+r*Math.sin(a)*1.05]}),w,h)],
 arrowR:['Arrow right',(w,h)=>pts([[0,.3],[.6,.3],[.6,0],[1,.5],[.6,1],[.6,.7],[0,.7]],w,h)],
 arrowL:['Arrow left',(w,h)=>pts([[1,.3],[.4,.3],[.4,0],[0,.5],[.4,1],[.4,.7],[1,.7]],w,h)],
 chevron:['Chevron',(w,h)=>pts([[0,0],[.7,0],[1,.5],[.7,1],[0,1],[.3,.5]],w,h)],
 callout:['Speech bubble',(w,h)=>`M0 0H${w}V${h*.76}H${w*.42}L${w*.2} ${h}L${w*.26} ${h*.76}H0Z`],
 plus:['Cross',(w,h)=>pts([[.35,0],[.65,0],[.65,.35],[1,.35],[1,.65],[.65,.65],[.65,1],[.35,1],[.35,.65],[0,.65],[0,.35],[.35,.35]],w,h)],
 heart:['Heart',(w,h)=>{const P=[[.5,.95],[.05,.6],[0,.3],[.25,.12],[.4,.02],[.5,.15],[.5,.25],[.5,.15],[.6,.02],[.75,.12],[1,.3],[.95,.6],[.5,.95]].map(([x,y])=>[x*w,y*h].map(v=>v.toFixed(1)));return `M${P[0]}C${P[1]} ${P[2]} ${P[3]}C${P[4]} ${P[5]} ${P[6]}C${P[7]} ${P[8]} ${P[9]}C${P[10]} ${P[11]} ${P[12]}Z`}]
};
const dashArr=(d,sw)=>d==='dash'?`${sw*4} ${sw*3}`:d==='dot'?`${sw} ${sw*2}`:'';
function shapeSvg(o){const w=Math.max(1,o.w),h=Math.max(1,o.h),sw=o.stroke&&o.stroke!=='none'?o.sw:0,d=(SHAPES[o.shape]||SHAPES.rect)[1](w,h,o);
 return `<svg class="fig" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none"><path d="${d}" style="fill:${cv(o.fill)};stroke:${sw?cv(o.stroke):'none'};stroke-width:${sw}px;opacity:${o.op??1}" ${o.dash?`stroke-dasharray="${dashArr(o.dash,o.sw)}"`:''} stroke-linejoin="round"/></svg>`}
function lineSvg(o,hit){const w=o.w,h=o.h,x1=o.fx?w:0,y1=o.fy?h:0,x2=o.fx?0:w,y2=o.fy?0:h,sw=o.sw||3,col=cv(o.stroke||'fg');let s='';
 const head=(x,y,ax,ay,kind)=>{if(!kind||kind==='none')return'';const k={s:.7,m:1,l:1.5}[o.hz||'m']||1,a=Math.atan2(ay-y,ax-x),L=(sw*4+6)*k,ca=Math.cos(a),sa=Math.sin(a),p=t=>[x+L*Math.cos(a+t),y+L*Math.sin(a+t)],F=`fill:${col};stroke:${col};stroke-width:${Math.max(1,sw*.4)}px`;
  if(kind==='arrow'){const [a1,b1]=p(.45),[a2,b2]=p(-.45);return `<path d="M${a1} ${b1}L${x} ${y}L${a2} ${b2}" style="fill:none;stroke:${col};stroke-width:${sw}px" stroke-linecap="round" stroke-linejoin="round"/>`}
  if(kind==='closed'){const [a1,b1]=p(.42),[a2,b2]=p(-.42);return `<path d="M${x} ${y}L${a1} ${b1}L${a2} ${b2}Z" style="${F}" stroke-linejoin="round"/>`}
  if(kind==='stealth'){const [a1,b1]=p(.5),[a2,b2]=p(-.5);return `<path d="M${x} ${y}L${a1} ${b1}L${x+L*.58*ca} ${y+L*.58*sa}L${a2} ${b2}Z" style="${F}" stroke-linejoin="round"/>`}
  if(kind==='diamond'){const hw=L*.32,cx=x+L/2*ca,cy=y+L/2*sa;return `<path d="M${x} ${y}L${cx-sa*hw} ${cy+ca*hw}L${x+L*ca} ${y+L*sa}L${cx+sa*hw} ${cy-ca*hw}Z" style="${F}" stroke-linejoin="round"/>`}
  if(kind==='dot')return `<circle cx="${x}" cy="${y}" r="${sw*1.5*k+1}" style="fill:${col}"/>`;return''};
 return `<svg class="fig" viewBox="0 0 ${Math.max(w,1)} ${Math.max(h,1)}" preserveAspectRatio="none" style="overflow:visible"><line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" style="stroke:${col};stroke-width:${sw}px" ${o.dash?`stroke-dasharray="${dashArr(o.dash,sw)}"`:''} stroke-linecap="round"/>${hit?`<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" style="stroke:rgba(0,0,0,.004);stroke-width:${Math.max(18,sw+12)}px;pointer-events:stroke"/>`:''}${head(x1,y1,x2,y2,o.hs)}${head(x2,y2,x1,y1,o.he)}</svg>`}

/* ---------- charts ---------- */
function parseCsv(t){return t.trim().split(/\r?\n/).filter(Boolean).map(l=>l.split(/[,\t;]/).map(s=>s.trim()))}
function csvToCd(t){const r=parseCsv(t);if(r.length<2)return null;const head=r[0].slice(1),labels=r.slice(1).map(x=>x[0]||'');const series=head.map((n,i)=>({n,v:r.slice(1).map(x=>parseFloat(x[i+1])||0)}));return{labels,series}}
const cdToCsv=cd=>[['',...cd.series.map(s=>s.n)].join(','),...cd.labels.map((l,i)=>[l,...cd.series.map(s=>s.v[i]??0)].join(','))].join('\n');
function niceMax(v){if(v<=0)return 1;const p=Math.pow(10,Math.floor(Math.log10(v))),n=v/p;return(n<=1?1:n<=2?2:n<=2.5?2.5:n<=5?5:10)*p}
function chartSvg(o,w,h){const cd=o.cd,pal=chartPal(),k=o.kind||'column',fs=o.fs||15,fmt=v=>Math.abs(v)>=1000?(v/1000).toFixed(1).replace(/\.0$/,'')+'k':String(Math.round(v*100)/100);
 const T=(x,y,t,a,extra)=>`<text x="${x}" y="${y}" text-anchor="${a||'middle'}" style="font:${fs}px var(--t-body);fill:var(--t-fg)" ${extra||''}>${esc(t)}</text>`;
 const col=i=>cv(pal[i%pal.length]);let s='',top=o.title?fs+22:10;if(o.title)s+=T(w/2,fs+6,o.title,'middle','font-weight="700"');
 const legend=o.legend!==false&&(k==='pie'||k==='donut'||cd.series.length>1),lh=legend?fs+14:0,bot=lh+(k==='pie'||k==='donut'?8:fs+14);
 if(k==='pie'||k==='donut'){const vals=cd.series[0]?cd.series[0].v:[],tot=vals.reduce((a,b)=>a+Math.max(0,b),0)||1,cx=w/2,cy=top+(h-top-lh-8)/2,R=Math.max(10,Math.min(w/2-16,(h-top-lh-16)/2));let a0=-Math.PI/2;
  vals.forEach((v,i)=>{const fr=Math.max(0,v)/tot,a1=a0+fr*Math.PI*2,big=fr>.5?1:0,p=(a,r)=>[cx+r*Math.cos(a),cy+r*Math.sin(a)];const r0=k==='donut'?R*.55:0;
   const [x0,y0]=p(a0,R),[x1,y1]=p(a1,R),[x2,y2]=p(a1,r0),[x3,y3]=p(a0,r0);
   const d=fr>=.9999?`M${cx-R} ${cy}A${R} ${R} 0 1 1 ${cx+R} ${cy}A${R} ${R} 0 1 1 ${cx-R} ${cy}Z`:(k==='donut'?`M${x0} ${y0}A${R} ${R} 0 ${big} 1 ${x1} ${y1}L${x2} ${y2}A${r0} ${r0} 0 ${big} 0 ${x3} ${y3}Z`:`M${cx} ${cy}L${x0} ${y0}A${R} ${R} 0 ${big} 1 ${x1} ${y1}Z`);
   s+=`<path d="${d}" style="fill:${col(i)};stroke:var(--t-bg);stroke-width:2px"/>`;
   if(o.vals!==false&&fr>.04){const [tx,ty]=p((a0+a1)/2,k==='donut'?R*.78:R*.64);s+=T(tx,ty+fs/3,Math.round(fr*100)+'%','middle','style="font:700 '+fs+'px var(--t-body);fill:#fff"')}a0=a1});
  if(legend)s+=legendSvg(cd.labels,col,w,h,fs);return s}
 const all=cd.series.flatMap(x=>x.v),mx=niceMax(Math.max(0,...all)),mn=Math.min(0,...all),lo=mn<0?-niceMax(-mn):0,rng=mx-lo||1,L=48,Rm=14,x0=L,x1=w-Rm,y0=top,y1=h-bot,ph=y1-y0,pw=x1-x0,Y=v=>y1-(v-lo)/rng*ph;
 if(k==='bar'){/* horizontal */const n=cd.labels.length,gh=ph/Math.max(1,n),sc=cd.series.length,bh=gh*.7/sc,LL=Math.min(110,w*.22),X=v=>x0+LL-L+(v-lo)/rng*(pw-LL+L);
  for(let i=0;i<=4;i++){const v=lo+rng*i/4,x=X(v);s+=`<line x1="${x}" y1="${y0}" x2="${x}" y2="${y1}" style="stroke:var(--t-muted);opacity:.25"/>`+T(x,y1+fs+3,fmt(v))}
  cd.labels.forEach((lb,i)=>{s+=T(x0+LL-L-6,y0+gh*i+gh/2+fs/3,lb,'end');cd.series.forEach((se,j)=>{const v=se.v[i]||0,bx=Math.min(X(0),X(v)),by=y0+gh*i+gh*.15+bh*j;s+=`<rect x="${bx}" y="${by}" width="${Math.abs(X(v)-X(0))}" height="${bh}" rx="2" style="fill:${col(j)}"/>`;if(o.vals)s+=T(X(v)+4,by+bh/2+fs/3,fmt(v),'start')})})}
 else{for(let i=0;i<=4;i++){const v=lo+rng*i/4,y=Y(v);s+=`<line x1="${x0}" y1="${y}" x2="${x1}" y2="${y}" style="stroke:var(--t-muted);opacity:.25"/>`+T(x0-6,y+fs/3,fmt(v),'end')}
  const n=cd.labels.length,gw=pw/Math.max(1,n),sc=cd.series.length;
  cd.labels.forEach((lb,i)=>s+=T(x0+gw*i+gw/2,y1+fs+4,lb.length>12&&n>6?lb.slice(0,11)+'…':lb));
  if(k==='line'){cd.series.forEach((se,j)=>{const P=se.v.map((v,i)=>[x0+gw*i+gw/2,Y(v)]);s+=`<path d="M${P.map(p=>p.join(' ')).join('L')}" style="fill:none;stroke:${col(j)};stroke-width:3px" stroke-linejoin="round" stroke-linecap="round"/>`+P.map(([x,y],i)=>`<circle cx="${x}" cy="${y}" r="4.5" style="fill:${col(j)}"/>`+(o.vals?T(x,y-9,fmt(se.v[i])):'')).join('')})}
  else{const bw=gw*.72/sc;cd.labels.forEach((_,i)=>cd.series.forEach((se,j)=>{const v=se.v[i]||0,bx=x0+gw*i+gw*.14+bw*j,by=Math.min(Y(v),Y(0));s+=`<rect x="${bx}" y="${by}" width="${bw}" height="${Math.abs(Y(v)-Y(0))}" rx="2" style="fill:${col(j)}"/>`+(o.vals?T(bx+bw/2,by-5,fmt(v)):'')}))}
  s+=`<line x1="${x0}" y1="${Y(0)}" x2="${x1}" y2="${Y(0)}" style="stroke:var(--t-muted)"/>`}
 if(legend)s+=legendSvg(cd.series.map(x=>x.n),col,w,h,fs);return s}
function legendSvg(names,col,w,h,fs){const wd=names.map(n=>n.length*fs*.58+fs+22),tot=wd.reduce((a,b)=>a+b,0);let x=Math.max(8,(w-tot)/2),s='';names.forEach((n,i)=>{s+=`<rect x="${x}" y="${h-fs-8}" width="${fs*.8}" height="${fs*.8}" rx="2" style="fill:${col(i)}"/><text x="${x+fs}" y="${h-fs*.25-8}" style="font:${fs}px var(--t-body);fill:var(--t-fg)">${esc(n)}</text>`;x+=wd[i]});return s}

/* ---------- object & slide rendering ---------- */
function textStyle(o,extra){let s=`font-size:${o.fs||28}px;font-family:${fontCss(o.font)};color:${cv(o.col)};text-align:${o.al||'left'};padding:${o.pad??8}px;${o.b?'font-weight:700;':''}${o.i?'font-style:italic;':''}${(o.u||o.s)?`text-decoration:${[o.u&&'underline',o.s&&'line-through'].filter(Boolean).join(' ')};`:''}line-height:${o.lh||1.2};`;return s+(extra||'')}
const VA={top:'flex-start',mid:'center',bottom:'flex-end'};
function objEl(o,opt){opt=opt||{};const e=document.createElement('div');e.className='ob '+o.t+(o.hidden?(opt.live?'':' hid'):'');e.dataset.id=o.id;
 e.style.cssText=`left:${o.x}px;top:${o.y}px;width:${o.w}px;height:${o.t==='line'?Math.max(o.h,1):o.h}px;${o.r?`transform:rotate(${o.r}deg);`:''}`;
 const inn=document.createElement('div');inn.className='in';e.appendChild(inn);
 if(o.t==='text'||o.t==='shape'){
  if(o.t==='shape'){inn.insertAdjacentHTML('beforeend',shapeSvg(o))}
  inn.style.justifyContent=VA[o.va||'top'];
  if(o.t==='text'){if(o.fill&&o.fill!=='none')inn.style.background=cv(o.fill);if(o.stroke&&o.stroke!=='none')inn.style.border=`${o.sw||2}px solid ${cv(o.stroke)}`}
  const tx=document.createElement('div');tx.className='tx';tx.style.cssText=textStyle(o);tx.dataset.fs=o.fs||28;if(o.ph)tx.dataset.ph=TR(o.ph);tx.innerHTML=clean(o.html);inn.appendChild(tx);
  if(o.fit)e.dataset.fit='1';
  const emp=!tx.textContent.trim();if(emp&&!opt.live&&!opt.print)e.classList.add('empty')}
 else if(o.t==='image'){const src=deck.assets[o.a]||o.src||'';inn.innerHTML=`<img alt="${esc(o.alt||'')}" src="${src}" draggable="false" style="object-fit:${o.imfit||'fill'};border-radius:${o.rad||0}px;${o.stroke&&o.stroke!=='none'?`border:${o.sw||2}px solid ${cv(o.stroke)};`:''}opacity:${o.op??1}">`}
 else if(o.t==='line'){inn.innerHTML=lineSvg(o,!opt.print&&!opt.live)}
 else if(o.t==='table'){inn.innerHTML=tableHtml(o)}
 else if(o.t==='chart'){inn.innerHTML=`<svg class="fig" viewBox="0 0 ${o.w} ${o.h}" preserveAspectRatio="none">${chartSvg(o,o.w,o.h)}</svg>`}
 if(o.flipH||o.flipV){const f=$('svg.fig,img',inn);if(f)f.style.transform=`${o.flipH?'scaleX(-1) ':''}${o.flipV?'scaleY(-1)':''}`}
 if(opt.live&&o.act&&o.act.type&&o.act.type!=='none')e.classList.add('act');
 return e}
function tableHtml(o){const bd=`1px solid ${cv(o.stroke||'muted')}`;return '<table style="font-size:'+(o.fs||22)+'px;font-family:'+fontCss(o.font)+';color:'+cv(o.col||'fg')+'">'+o.rows.map((r,i)=>'<tr>'+r.map(c=>{const hd=o.hdr&&i===0,bg=hd?cv(o.hfill||'accent'):(o.zebra&&i%2===0?'rgba(128,128,128,.14)':cv(o.fill&&o.fill!=='none'?o.fill:'none'));return `<td style="border:${bd};background:${bg};${hd?`color:${cv(o.hcol||'bg')};font-weight:700;`:''}">${clean(c)}</td>`}).join('')+'</tr>').join('')+'</table>'}
function footerEls(sl,i,opt){const f=deck.foot,out=[];if(!f.on)return out;const mk=(t,al)=>{const d=document.createElement('div');d.className='ob ftr';d.style.cssText=`left:${al==='l'?40:al==='r'?deck.w-240:deck.w/2-200}px;width:200px;${al==='c'?'width:400px;':''}top:${deck.h-48}px;height:32px;font-size:16px;color:var(--t-muted);font-family:var(--t-body);text-align:${al==='l'?'left':al==='r'?'right':'center'};line-height:32px;pointer-events:none`;d.textContent=t;return d};
 if(f.text)out.push(mk(f.text,'c'));if(f.num)out.push(mk(String(i+1),'r'));return out}
function renderSlide(sl,opt){opt=opt||{};const d=document.createElement('div');d.className='slide';d.style.cssText=themeVars(deck.theme)+`;width:${deck.w}px;height:${deck.h}px;background:${cv(sl.bg||'bg')}`;
 const bi=sl.bgimg;if(bi&&deck.assets[bi.a]){const im=document.createElement('img');im.className='bgi';im.alt='';im.draggable=false;im.src=deck.assets[bi.a];im.style.objectFit=bi.fit==='contain'?'contain':bi.fit==='stretch'?'fill':'cover';d.appendChild(im);if(bi.dim>0){const dm=document.createElement('div');dm.className='bgdim';dm.style.opacity=bi.dim;d.appendChild(dm)}}
 sl.objs.forEach(o=>d.appendChild(objEl(o,opt)));if(!opt.noFoot)footerEls(sl,deck.slides.indexOf(sl),opt).forEach(f=>d.appendChild(f));return d}
function fitText(ob){if(ob.dataset.fit!=='1')return;const tx=ob.querySelector('.tx'),inn=ob.querySelector('.in');if(!tx||!inn)return;const base=+tx.dataset.fs;tx.style.fontSize=base+'px';const lim=inn.clientHeight;if(!lim||tx.offsetHeight<=lim+1)return;let lo=8,hi=base;for(let i=0;i<8;i++){const m=(lo+hi)/2;tx.style.fontSize=m+'px';if(tx.offsetHeight<=lim+1)lo=m;else hi=m}tx.style.fontSize=lo+'px'}
const fitAll=root=>$$('.ob[data-fit="1"]',root).forEach(fitText);
