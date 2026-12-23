/* SPDX-License-Identifier: AGPL-3.0-or-later */

/* ================= animations, transitions, interactions ================= */
const EFFECTS={
 in:[['fade','Fade'],['fly','Fly in'],['zoom','Zoom'],['wipe','Wipe'],['spin','Spin in'],['drop','Drop & bounce'],['pop','Pop']],
 out:[['fade','Fade out'],['fly','Fly out'],['zoom','Zoom out'],['wipe','Wipe out'],['spin','Spin out']],
 emph:[['pulse','Pulse'],['grow','Grow & shrink'],['spin','Spin'],['shake','Shake'],['flash','Flash'],['wobble','Wobble']]};
const KN={in:'Entrance',emph:'Emphasis',out:'Exit'};
const TRANS=[['none','None'],['fade','Fade'],['push','Push'],['cover','Cover'],['uncover','Uncover'],['wipe','Wipe'],['zoom','Zoom'],['flip','Flip']];
const DIRV={left:[-100,0],right:[100,0],top:[0,-100],bottom:[0,100]};
const effName=a=>((EFFECTS[a.k]||[]).find(e=>e[0]===a.eff)||[0,a.eff])[1];
const ACTS=[['none','Nothing'],['next','Go to next slide'],['prev','Go to previous slide'],['first','Go to first slide'],['last','Go to last slide'],['slide','Go to slide number…'],['show','Show an object'],['hide','Hide an object'],['toggle','Show / hide an object'],['url','Open a web link'],['end','End the show']];

function frames(a,o){const d=a.dir||'left',W=deck.w,H=deck.h;
 const off={left:[-(o.x+o.w+60),0],right:[W-o.x+60,0],top:[0,-(o.y+o.h+60)],bottom:[0,H-o.y+60]}[d]||[0,0];
 const clip={left:'inset(0 100% 0 0)',right:'inset(0 0 0 100%)',top:'inset(0 0 100% 0)',bottom:'inset(100% 0 0 0)'}[d];
 let fr,ease='ease-out';
 if(a.k==='emph'){switch(a.eff){
  case'pulse':fr=[{transform:'scale(1)'},{transform:'scale(1.14)'},{transform:'scale(1)'}];break;
  case'grow':fr=[{transform:'scale(1)'},{transform:'scale(1.3)',offset:.45},{transform:'scale(1.3)',offset:.6},{transform:'scale(1)'}];ease='ease-in-out';break;
  case'spin':fr=[{transform:'rotate(0)'},{transform:'rotate(360deg)'}];ease='ease-in-out';break;
  case'shake':fr=[0,-12,12,-10,10,-6,6,0].map(x=>({transform:`translateX(${x}px)`}));ease='linear';break;
  case'flash':fr=[{opacity:1},{opacity:0},{opacity:1},{opacity:0},{opacity:1}];ease='linear';break;
  default:fr=[{transform:'rotate(0)'},{transform:'rotate(-7deg)'},{transform:'rotate(7deg)'},{transform:'rotate(-4deg)'},{transform:'rotate(4deg)'},{transform:'rotate(0)'}];ease='ease-in-out'}
  return{fr,ease}}
 switch(a.eff){
  case'fade':fr=[{opacity:0},{opacity:1}];break;
  case'fly':fr=[{transform:`translate(${off[0]}px,${off[1]}px)`},{transform:'none'}];ease='cubic-bezier(.2,.8,.3,1)';break;
  case'zoom':fr=[{transform:'scale(.15)',opacity:0},{transform:'scale(1)',opacity:1}];ease='cubic-bezier(.2,.8,.3,1)';break;
  case'wipe':fr=[{clipPath:clip},{clipPath:'inset(0 0 0 0)'}];ease='linear';break;
  case'spin':fr=[{transform:'rotate(-360deg) scale(.1)',opacity:0},{transform:'none',opacity:1}];break;
  case'drop':fr=[{transform:`translateY(${-(o.y+o.h+60)}px)`,offset:0},{transform:'translateY(0)',offset:.6},{transform:'translateY(-26px)',offset:.76},{transform:'translateY(0)',offset:.9},{transform:'translateY(-7px)',offset:.95},{transform:'translateY(0)',offset:1}];ease='ease-in';break;
  default:fr=[{transform:'scale(.4)',opacity:0},{transform:'scale(1.12)',opacity:1,offset:.7},{transform:'scale(1)',opacity:1}]}
 if(a.k==='out'){fr=fr.slice().reverse().map(f=>{const g=Object.assign({},f);delete g.offset;return g});ease='ease-in'}
 return{fr,ease}}
function runAnim(root,sl,a){const ob=$(`.ob[data-id="${a.o}"]`,root),o=getObj(a.o,sl);if(!ob||!o)return Promise.resolve();const inn=$('.in',ob),f=frames(a,o);
 if(a.k==='in'){ob.style.visibility='visible'}
 const an=inn.animate(f.fr,{duration:Math.max(1,a.dur||600),delay:a.delay||0,easing:f.ease,fill:a.k==='emph'?'none':'both'});
 return an.finished.then(()=>{if(a.k==='out')ob.style.visibility='hidden';try{an.cancel()}catch(e){}}).catch(()=>{})}
function buildSteps(sl){const steps=[],byObj={};let cur=null;(sl.anims||[]).forEach(a=>{if(!getObj(a.o,sl))return;if(a.trig==='obj'){if(getObj(a.tobj,sl))(byObj[a.tobj]=byObj[a.tobj]||[]).push(a);return}
  if(a.trig==='click'||!cur){cur={click:a.trig==='click',list:[]};steps.push(cur)}cur.list.push(a)});return{steps,byObj}}
function playStep(root,sl,st){let pStart=0,pEnd=0;return Promise.all(st.list.map((a,i)=>{let start;if(i===0)start=0;else if(a.trig==='after')start=pEnd;else start=pStart;pStart=start;pEnd=start+(a.delay||0)+(a.dur||600);return runAnim(root,sl,Object.assign({},a,{delay:(a.delay||0)+start}))}))}
function finalizeAnim(root,a){const ob=$(`.ob[data-id="${a.o}"]`,root);if(!ob)return;if(a.k==='in')ob.style.visibility='visible';if(a.k==='out')ob.style.visibility='hidden'}
function setVis(root,id,mode){const ob=$(`.ob[data-id="${id}"]`,root);if(!ob)return;const vis=ob.style.visibility!=='hidden',want=mode==='toggle'?!vis:mode==='show';if(want===vis)return;const inn=$('.in',ob);
 if(want){ob.style.visibility='visible';inn.animate([{opacity:0},{opacity:1}],{duration:250,easing:'ease-out'})}else{inn.animate([{opacity:1},{opacity:0}],{duration:200,easing:'ease-in'}).finished.then(()=>{ob.style.visibility='hidden'}).catch(()=>{ob.style.visibility='hidden'})}}

/* ---------- Animate tab ---------- */
function renderAnimTab(){const sl=cs(),an=sl.anims||[],o=selObjs()[0],sel=S.aSel!=null?an[S.aSel]:null;let h='';
 h+=`<div class="sec"><h4>Animations on this slide</h4>`+(an.length?`<div class="alist">${an.map((a,i)=>{const ob=getObj(a.o);const tr=esc(a.trig==='click'?TR('on click'):a.trig==='with'?TR('with previous'):a.trig==='after'?TR('after previous'):TR('when “{name}” clicked',{name:getObj(a.tobj)?objLabel(getObj(a.tobj)):'?'}));return `<div class="arow ${S.aSel===i?'on':''}" data-a="asel" data-i="${i}"><span class="n">${i+1}</span><span class="t">${esc(ob?objLabel(ob):TR('(missing)'))}<br><small>${esc(TR(KN[a.k]))} · ${esc(TR(effName(a)))} · ${tr}</small></span></div>`}).join('')}</div>`:`<div class="empty-note">No animations yet. Select an object, then add one below.</div>`)+
  `<div class="btnrow" style="margin-top:8px"><button data-a="playcur" class="primary">${ico('play','width:12px;height:12px')} Preview slide</button>${sel?`<button class="ib" data-a="aup" title="Earlier">${ico('up')}</button><button class="ib" data-a="adn" title="Later">${ico('down')}</button><button data-a="adel">Remove</button>`:''}</div></div>`;
 h+=`<div class="sec"><h4>${esc(o?TR('Add animation to {name}',{name:objLabel(o)}):TR('Add animation'))}</h4>`+(o?`<div class="btnrow">${['in','emph','out'].map(k=>`<button data-a="aadd" data-k="${k}">+ ${KN[k]}</button>`).join('')}</div><div class="muted" style="font-size:12px;margin-top:6px">Adds the first effect of that kind; you can change it right after.</div>`:`<div class="empty-note">Select an object on the slide first.</div>`)+`</div>`;
 if(sel){const objs=sl.objs;h+=`<div class="sec"><h4>${esc(TR('Animation {n} settings',{n:S.aSel+1}))}</h4>`+fr('Object',`<select data-anim="o">${objs.map(x=>`<option value="${x.id}" ${x.id===sel.o?'selected':''}>${esc(objLabel(x))}</option>`).join('')}</select>`)+
  fr('Type',`<select data-anim="k">${['in','emph','out'].map(k=>`<option value="${k}" ${sel.k===k?'selected':''}>${KN[k]}</option>`).join('')}</select>`)+
  fr('Effect',`<select data-anim="eff">${EFFECTS[sel.k].map(e=>`<option value="${e[0]}" ${sel.eff===e[0]?'selected':''}>${e[1]}</option>`).join('')}</select>`)+
  (['fly','wipe'].includes(sel.eff)&&sel.k!=='emph'?fr('From',`<select data-anim="dir">${[['left','Left'],['right','Right'],['top','Top'],['bottom','Bottom']].map(d=>`<option value="${d[0]}" ${sel.dir===d[0]?'selected':''}>${d[1]}</option>`).join('')}</select>`):'')+
  fr('Start',`<select data-anim="trig">${[['click','On click'],['with','With previous'],['after','After previous'],['obj','When another object is clicked']].map(t=>`<option value="${t[0]}" ${sel.trig===t[0]?'selected':''}>${t[1]}</option>`).join('')}</select>`)+
  (sel.trig==='obj'?fr('Clicked',`<select data-anim="tobj">${objs.filter(x=>x.id!==sel.o||true).map(x=>`<option value="${x.id}" ${x.id===sel.tobj?'selected':''}>${esc(objLabel(x))}</option>`).join('')}</select>`):'')+
  fr('Duration',`<input type="number" data-anim="dur" value="${sel.dur||600}" min="50" max="10000" step="50"><span class="muted">ms</span>`)+fr('Delay',`<input type="number" data-anim="delay" value="${sel.delay||0}" min="0" max="20000" step="100"><span class="muted">ms</span>`)+`</div>`}
 if(o){const a=o.act||{type:'none'};h+=`<div class="sec"><h4>${esc(TR('When {name} is clicked (in the show)',{name:objLabel(o)}))}</h4>`+fr('Do',`<select data-anim="act.type">${ACTS.map(t=>`<option value="${t[0]}" ${a.type===t[0]?'selected':''}>${t[1]}</option>`).join('')}</select>`)+
  (a.type==='slide'?fr('Slide no.',`<input type="number" data-anim="act.n" value="${a.n||1}" min="1" max="${deck.slides.length}">`):'')+
  (['show','hide','toggle'].includes(a.type)?fr('Object',`<select data-anim="act.obj">${cs().objs.filter(x=>x.id!==o.id).map(x=>`<option value="${x.id}" ${x.id===a.obj?'selected':''}>${esc(objLabel(x))}</option>`).join('')||'<option value="">(no other objects)</option>'}</select>`):'')+
  (a.type==='url'?fr('Link',`<input type="text" data-anim="act.url" value="${esc(a.url||'https://')}">`):'')+
  `<div class="fr"><label></label>${kI('hidden',o.hidden,'Start hidden')}</div><div class="muted" style="font-size:12px">Tip: “Show an object” on a button, plus “Start hidden” on the target, makes a click-to-reveal.</div></div>`}
 return h}
function animChange(t){const f=t.dataset.anim,v=t.type==='number'?+t.value:t.type==='checkbox'?t.checked:t.value,sl=cs();
 if(f==='hidden'){selObjs().forEach(o=>o.hidden=v?1:0);reObjs();commit();return}
 if(f.startsWith('act.')){const o=selObjs()[0];if(!o)return;o.act=o.act||{type:'none'};o.act[f.slice(4)]=v;if(f==='act.type'){if(['show','hide','toggle'].includes(v)&&!o.act.obj){const x=sl.objs.find(x=>x.id!==o.id);o.act.obj=x?x.id:''}}commit();renderProps();return}
 const a=(sl.anims||[])[S.aSel];if(!a)return;a[f]=v;
 if(f==='k'||f==='eff'){if(f==='k')a.eff=EFFECTS[v][0];if(!EFFECTS[a.k].some(e=>e[0]===a.eff))a.eff=EFFECTS[a.k][0][0]}
 if(f==='trig'&&v==='obj'&&!a.tobj){const x=sl.objs.find(x=>x.id!==a.o);a.tobj=x?x.id:a.o}
 commit();renderProps();thumbSoon()}
Object.assign(ACT,{
 asel(b){S.aSel=+b.dataset.i;const a=cs().anims[S.aSel];if(a&&!S.sel.includes(a.o)&&getObj(a.o)){S.sel=[a.o];drawSel()}renderProps()},
 aadd(b){const o=selObjs()[0];if(!o)return;const k=b.dataset.k,sl=cs();sl.anims=sl.anims||[];sl.anims.push({o:o.id,k,eff:EFFECTS[k][0][0],trig:'click',tobj:'',dir:'left',dur:600,delay:0});S.aSel=sl.anims.length-1;commit();renderProps();renderThumbs()},
 adel(){const sl=cs();if(S.aSel==null)return;sl.anims.splice(S.aSel,1);S.aSel=sl.anims.length?Math.min(S.aSel,sl.anims.length-1):null;commit();renderProps();renderThumbs()},
 aup(){const an=cs().anims,i=S.aSel;if(i>0){[an[i-1],an[i]]=[an[i],an[i-1]];S.aSel=i-1;commit();renderProps()}},
 adn(){const an=cs().anims,i=S.aSel;if(i<an.length-1){[an[i+1],an[i]]=[an[i],an[i+1]];S.aSel=i+1;commit();renderProps()}},
 play(){openPres(firstShown())},playcur(){openPres(S.cur)}});
const firstShown=()=>{const i=deck.slides.findIndex(s=>!s.skip);return i<0?0:i};

/* ================= present mode ================= */
const PL={open:false,i:0,steps:[],by:{},si:0,el:null,wrap:null,standalone:false,busy:false,fired:new Set(),presenter:false,t0:0,timer:0,laser:false,num:''};
function openPres(start,o){o=o||{};if(S.edit)exitEdit();const p=$('#pres');PL.standalone=!!o.standalone;PL.open=true;PL.presenter=false;PL.laser=false;PL.num='';
 p.innerHTML=`<div class="pstage"></div><div class="blank"></div><div class="laser"></div><div class="pctl"><button data-p="prev" title="Previous">${ico('prev')}</button><span id="pno" style="align-self:center;min-width:56px;text-align:center"></span><button data-p="next" title="Next">${ico('next')}</button><button data-p="pv" title="Presenter view (P)">Notes</button><button data-p="full" title="Full screen">${ico('full')}</button>${o.standalone?'':'<button data-p="exit" title="Exit (Esc)">✕</button>'}</div>
 <div class="pinfo"><div class="lab" id="lc">Current</div><div class="lab" id="ln">Next</div><div class="nx"><div class="pwrap" style="position:absolute;inset:0"></div></div><div class="lab" id="lnt">Notes</div><div class="nt nw-no-tr"></div><div class="tm" id="ptm">00:00</div></div>`;
 p.classList.add('open');p.classList.remove('presenter','nocur');PL.t0=Date.now();clearInterval(PL.timer);PL.timer=setInterval(()=>{const s=Math.floor((Date.now()-PL.t0)/1000),t=$('#ptm');if(t)t.textContent=String(Math.floor(s/60)).padStart(2,'0')+':'+String(s%60).padStart(2,'0')},500);
 PL.i=-1;layoutPres();enterSlide(start,{first:true});
 if(!o.noFull){const r=p.requestFullscreen||p.webkitRequestFullscreen;if(r)try{const pr=r.call(p);pr&&pr.catch&&pr.catch(()=>{})}catch(e){}}
 p.focus&&p.focus()}
function closePres(){if(PL.standalone)return;const p=$('#pres');if(!PL.open)return;PL.open=false;clearInterval(PL.timer);p.classList.remove('open');p.innerHTML='';if(document.fullscreenElement){try{document.exitFullscreen()}catch(e){}}if(typeof S!=='undefined'&&deck){S.cur=clamp(PL.i,0,deck.slides.length-1);refreshAll()}}
document.addEventListener('fullscreenchange',()=>{if(!document.fullscreenElement&&PL.open&&!PL.standalone&&!PL.keepOpen)closePres()});
function layoutPres(){const p=$('#pres'),W=innerWidth,H=innerHeight,st=$('.pstage',p);let x,y,w,h;
 if(PL.presenter){const aw=W*.62-30,ah=H-100,k=Math.min(aw/deck.w,ah/deck.h);w=deck.w*k;h=deck.h*k;x=20;y=60;st.style.setProperty('--k',k);
  const nw=W*.34,nk=Math.min(nw/deck.w,(H*.34)/deck.h),nx=$('.nx',p),pi=$('.pinfo',p);nx.style.cssText=`left:${W*.64}px;top:60px;width:${deck.w*nk}px;height:${deck.h*nk}px`;nx.style.setProperty('--k',nk);
  const nt=$('.nt',p);nt.style.cssText=`left:${W*.64}px;top:${60+deck.h*nk+40}px;width:${W*.34}px;bottom:20px`;
  $('#lc',p).style.cssText=`left:20px;top:34px`;$('#ln',p).style.cssText=`left:${W*.64}px;top:34px`;$('#lnt',p).style.cssText=`left:${W*.64}px;top:${60+deck.h*nk+14}px`;$('#ptm',p).style.cssText=`left:20px;bottom:14px`}
 else{const k=Math.min(W/deck.w,H/deck.h);w=deck.w*k;h=deck.h*k;x=(W-w)/2;y=(H-h)/2;st.style.setProperty('--k',k)}
 st.style.cssText+=`;left:${x}px;top:${y}px;width:${w}px;height:${h}px`;$('.blank',p).style.cssText='';}
addEventListener('resize',()=>{if(PL.open)layoutPres()});
function playSlideEl(i,done){const sl=deck.slides[i],el=renderSlide(sl,{live:true}),bs=buildSteps(sl);el.style.transform='scale(var(--k))';el.style.transformOrigin='0 0';el.style.position='absolute';el.style.left=el.style.top='0';
 const inIds=new Set((sl.anims||[]).filter(a=>a.k==='in'&&a.trig!=='obj'||a.k==='in'&&a.trig==='obj').map(a=>a.o));
 sl.objs.forEach(o=>{const ob=$(`.ob[data-id="${o.id}"]`,el);if(ob&&(o.hidden||inIds.has(o.id)))ob.style.visibility='hidden'});
 const wrap=document.createElement('div');wrap.className='pwrap';wrap.style.cssText='position:absolute;inset:0;overflow:hidden';wrap.append(el);
 bs.steps.slice(0,done||0).forEach(st=>st.list.forEach(a=>finalizeAnim(el,a)));return{wrap,el,bs}}
function enterSlide(i,o){o=o||{};i=clamp(i,0,deck.slides.length-1);const st=$('#pres .pstage');if(!st)return;const prev=PL.wrap,sl=deck.slides[i],fwd=o.first||i>PL.i,done=o.done||0;
 const{wrap,el,bs}=playSlideEl(i,done);const old={wrap:PL.wrap};PL.i=i;PL.wrap=wrap;PL.el=el;PL.steps=bs.steps;PL.by=bs.byObj;PL.si=done;PL.fired=new Set();st.append(wrap);fitAll(el);
 $('#pno').textContent=`${i+1} / ${deck.slides.length}`;presenterInfo();
 const tr=(fwd&&!o.first&&!o.instant&&sl.tr&&sl.tr.type!=='none')?sl.tr:null;
 const after=()=>{if(prev&&prev.parentNode)prev.remove();PL.busy=false;if(PL.steps[0]&&!PL.steps[0].click&&PL.si===0&&!o.noauto){PL.si=1;playStep(PL.el,deck.slides[PL.i],PL.steps[0])}};
 if(tr&&prev){PL.busy=true;transition(prev,wrap,tr).then(after)}else after()}
function transition(O,N,tr){const dur=tr.dur||500,d=DIRV[tr.dir||'left'],ez='cubic-bezier(.4,0,.2,1)',op={duration:dur,easing:ez,fill:'both'};let as=[];const T=(x,y)=>`translate(${x}%,${y}%)`;
 switch(tr.type){
  case'fade':as=[N.animate([{opacity:0},{opacity:1}],op)];break;
  case'push':as=[N.animate([{transform:T(d[0],d[1])},{transform:T(0,0)}],op),O.animate([{transform:T(0,0)},{transform:T(-d[0],-d[1])}],op)];break;
  case'cover':as=[N.animate([{transform:T(d[0],d[1])},{transform:T(0,0)}],op)];break;
  case'uncover':N.parentNode.insertBefore(N,O);as=[O.animate([{transform:T(0,0)},{transform:T(d[0],d[1])}],op)];break;
  case'wipe':{const c={left:'inset(0 100% 0 0)',right:'inset(0 0 0 100%)',top:'inset(0 0 100% 0)',bottom:'inset(100% 0 0 0)'}[tr.dir||'left'];as=[N.animate([{clipPath:c},{clipPath:'inset(0 0 0 0)'}],{duration:dur,easing:'linear',fill:'both'})];break}
  case'zoom':as=[N.animate([{transform:'scale(.6)',opacity:0},{transform:'scale(1)',opacity:1}],op),O.animate([{opacity:1},{opacity:0}],op)];break;
  case'flip':{N.style.backfaceVisibility=O.style.backfaceVisibility='hidden';const h=dur/2;as=[O.animate([{transform:'perspective(1400px) rotateY(0)'},{transform:'perspective(1400px) rotateY(-90deg)'}],{duration:h,easing:'ease-in',fill:'both'}),N.animate([{transform:'perspective(1400px) rotateY(90deg)'},{transform:'perspective(1400px) rotateY(0)'}],{duration:h,delay:h,easing:'ease-out',fill:'both'})];break}
  default:return Promise.resolve()}
 return Promise.all(as.map(a=>a.finished.catch(()=>{}))).then(()=>{as.forEach(a=>{try{a.cancel()}catch(e){}})})}
function presenterInfo(){const p=$('#pres');if(!PL.presenter)return;const nx=$('.nx .pwrap',p),n=nextShown(PL.i);nx.innerHTML='';if(n>=0){const{el}=playSlideEl(n,0);el.querySelectorAll('.ob').forEach(o=>o.style.visibility='visible');nx.append(el);$('#ln',p).textContent=TR('Next · {n}',{n:n+1})}else $('#ln',p).textContent='End of show';$('.nt',p).textContent=deck.slides[PL.i].notes||'(no notes for this slide)'}
const nextShown=i=>{for(let j=i+1;j<deck.slides.length;j++)if(!deck.slides[j].skip)return j;return -1};
const prevShown=i=>{for(let j=i-1;j>=0;j--)if(!deck.slides[j].skip)return j;return -1};
function pNext(){if(!PL.open||PL.busy)return;if(PL.si<PL.steps.length){const st=PL.steps[PL.si++];playStep(PL.el,deck.slides[PL.i],st);return}const n=nextShown(PL.i);if(n>=0)enterSlide(n);else if(!PL.standalone)closePres()}
function pPrev(){if(!PL.open||PL.busy)return;if(PL.si>0&&PL.steps.length){const target=PL.si-1;enterSlide(PL.i,{done:target,instant:true,noauto:true,first:false});PL.i=PL.i;return}const p=prevShown(PL.i);if(p>=0){const bs=buildSteps(deck.slides[p]);enterSlide(p,{done:bs.steps.length,instant:true,noauto:true})}}
function pGoto(n){if(n>=0&&n<deck.slides.length)enterSlide(n,{instant:false})}
function doAction(o){const a=o.act;if(!a||a.type==='none')return false;const el=PL.el;switch(a.type){
  case'next':pNext();break;case'prev':pPrev();break;case'first':enterSlide(firstShown());break;case'last':enterSlide(deck.slides.length-1);break;case'slide':pGoto((+a.n||1)-1);break;
  case'show':case'hide':case'toggle':setVis(el,a.obj,a.type);break;case'url':if(/^(https?:|mailto:)/i.test(a.url||'')){let w=null;try{w=window.open(a.url,'_blank','noopener')}catch(e){}if(!w&&!/^mailto:/i.test(a.url))toast('This window cannot open web pages: {url}',{url:a.url})}break;case'end':if(PL.standalone)enterSlide(firstShown(),{instant:true});else closePres();break}return true}
function pClick(e){if(e.target.closest('.pctl'))return;const ob=e.target.closest('.ob');let handled=false;
 if(ob){const id=ob.dataset.id,o=getObj(id,deck.slides[PL.i]);if(o&&ob.style.visibility!=='hidden'){if(o.act&&o.act.type&&o.act.type!=='none'){doAction(o);handled=true}
   (PL.by[id]||[]).forEach(a=>{const key=a.o+a.k+a.eff+a.tobj;if(a.k!=='emph'&&PL.fired.has(key))return;PL.fired.add(key);runAnim(PL.el,deck.slides[PL.i],a);handled=true})}}
 if(!handled){const a=e.target.closest('a[href]');if(a)return;pNext()}}
document.addEventListener('click',e=>{if(!PL.open||!$('#pres').contains(e.target))return;const b=e.target.closest('[data-p]');if(b){const k=b.dataset.p;if(k==='next')pNext();if(k==='prev')pPrev();if(k==='exit')closePres();if(k==='pv')togglePresenter();if(k==='full'){const p=$('#pres');if(document.fullscreenElement)document.exitFullscreen();else (p.requestFullscreen||p.webkitRequestFullscreen||(()=>{})).call(p)}e.stopPropagation();return}pClick(e)});
$('#pres').addEventListener('contextmenu',e=>{if(PL.open){e.preventDefault();pPrev()}});
function togglePresenter(){PL.presenter=!PL.presenter;const p=$('#pres');p.classList.toggle('presenter',PL.presenter);layoutPres();presenterInfo()}
document.addEventListener('keydown',e=>{if(!PL.open)return;const k=e.key;const stop=()=>{e.preventDefault();e.stopPropagation()};
 if(k==='Escape'){stop();if(PL.standalone){if(document.fullscreenElement)document.exitFullscreen()}else closePres();return}
 if(['ArrowRight','ArrowDown','PageDown',' ','Enter','n','N'].includes(k)){stop();if(k==='Enter'&&PL.num){pGoto(+PL.num-1);PL.num='';return}pNext();return}
 if(['ArrowLeft','ArrowUp','PageUp','Backspace','p','P'].includes(k)){stop();if(k==='p'||k==='P'){togglePresenter();return}pPrev();return}
 if(k==='Home'){stop();enterSlide(firstShown(),{instant:true});return}if(k==='End'){stop();enterSlide(deck.slides.length-1,{instant:true});return}
 if(k==='b'||k==='B'||k==='.'){stop();const b=$('#pres .blank');b.classList.remove('w');b.classList.toggle('on');return}if(k==='w'||k==='W'||k===','){stop();const b=$('#pres .blank');b.classList.add('w');b.classList.toggle('on');return}
 if(k==='l'||k==='L'){stop();PL.laser=!PL.laser;$('#pres .laser').style.display=PL.laser?'block':'none';return}
 if(/^\d$/.test(k)){PL.num=(PL.num+k).slice(0,3);toast('Go to slide {n} (Enter)',{n:PL.num});return}},true);
let curT;$('#pres').addEventListener('mousemove',e=>{const p=$('#pres');p.classList.remove('nocur');clearTimeout(curT);curT=setTimeout(()=>p.classList.add('nocur'),2500);if(PL.laser){const l=$('#pres .laser');l.style.left=e.clientX+'px';l.style.top=e.clientY+'px'}});
let tx0=null;$('#pres').addEventListener('touchstart',e=>{tx0=e.touches[0].clientX},{passive:true});$('#pres').addEventListener('touchend',e=>{if(tx0==null)return;const dx=e.changedTouches[0].clientX-tx0;tx0=null;if(Math.abs(dx)>50){dx<0?pNext():pPrev()}},{passive:true});
