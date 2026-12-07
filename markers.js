'use strict';
// V35 smart location markers. The existing labels keep their world anchors, text and click-to-focus behaviour;
// this module gives them a category, an SVG icon, a stem to the building, distance-based detail and filters.
const markerIcons={
 hospital:'<rect x="3.5" y="3.5" width="17" height="17" rx="4"/><path d="M12 7.5v9M7.5 12h9"/>',
 fire:'<path d="M12 3c.8 3 4.5 4.6 4.5 9.2a4.5 4.5 0 0 1-9 0c0-2.2 1.1-3.4 2.2-4.4.1 1.9 1 3 2.3 3.2-.4-3.1.2-5.7 0-8z"/>',
 police:'<path d="M12 3l7 2.8v5.4c0 4.4-2.9 7.9-7 9.8-4.1-1.9-7-5.4-7-9.8V5.8z"/><path d="M9.2 12l2 2 3.6-3.8"/>',
 rescue:'<path d="M7 18v-5.5a5 5 0 0 1 10 0V18"/><path d="M5 21h14M5 18h14M12 3v2M4.6 7l1.5 1.3M19.4 7l-1.5 1.3"/>',
 school:'<path d="M2.5 9.5L12 5l9.5 4.5L12 14z"/><path d="M6.5 11.8v4.4c0 1.3 2.5 2.8 5.5 2.8s5.5-1.5 5.5-2.8v-4.4M21.5 9.5v5"/>',
 power:'<path d="M13.5 2.5L5 13.5h6.2l-1 8 8.3-11h-6.2z"/>',
 transport:'<rect x="5" y="3" width="14" height="14.5" rx="3"/><path d="M5 10.5h14M8.5 20.5v-3M15.5 20.5v-3"/><circle cx="8.6" cy="14" r=".9"/><circle cx="15.4" cy="14" r=".9"/>',
 freight:'<path d="M2.5 6h11v10h-11zM13.5 9.5h4l3 3.4V16h-7"/><circle cx="6.5" cy="17.5" r="1.8"/><circle cx="16.5" cy="17.5" r="1.8"/>',
 shopping:'<path d="M5 8h14l-1.1 12.5H6.1z"/><path d="M9 10V6.5a3 3 0 0 1 6 0V10"/>',
 park:'<path d="M12 2.8a5 5 0 0 1 4.9 6 3.9 3.9 0 0 1-1.4 7.2H8.5a3.9 3.9 0 0 1-1.4-7.2A5 5 0 0 1 12 2.8z"/><path d="M12 16v5.2M9.5 21.2h5"/>',
 residential:'<rect x="5" y="3" width="14" height="18" rx="1.5"/><path d="M9 7h1.5M13.5 7H15M9 11h1.5M13.5 11H15M10 21v-4h4v4"/>',
 landmark:'<path d="M4 21V9l8-5.5L20 9v12"/><path d="M9 21v-6h6v6M3 21h18"/>',
 district:'<path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11z"/><circle cx="12" cy="10" r="2.3"/>',
 junction:'<rect x="8" y="2" width="8" height="15.5" rx="2.5"/><circle cx="12" cy="6" r="1.3"/><circle cx="12" cy="9.8" r="1.3"/><circle cx="12" cy="13.6" r="1.3"/><path d="M12 17.5V22"/>',
 road:'<path d="M8 3L5.5 21M16 3l2.5 18M12 4.5v2.5M12 10.5v3M12 17v3"/>',
 incident:'<path d="M12 3.2l9.3 16.3H2.7z"/><path d="M12 9.5v4.6M12 16.8v.4"/>'
};
// Category → colour, filter group, priority (higher wins overlaps), max distance, full-name distance.
const markerCategories={
 hospital:{label:'Hospital',color:'#ef4444',group:'emergency',p:10,max:4400,full:950},
 fire:{label:'Fire station',color:'#f97316',group:'emergency',p:9,max:4400,full:950},
 rescue:{label:'Rescue 1122',color:'#e11d74',group:'emergency',p:9,max:4400,full:950},
 police:{label:'Police',color:'#3b82f6',group:'emergency',p:8,max:4400,full:950},
 power:{label:'Power',color:'#eab308',group:'power',p:7,max:3400,full:800},
 school:{label:'School',color:'#8b5cf6',group:'education',p:7,max:3400,full:800},
 transport:{label:'Bus stop',color:'#06b6d4',group:'transport',p:6,max:1500,full:420},
 freight:{label:'Freight',color:'#0891b2',group:'transport',p:5,max:3000,full:700},
 shopping:{label:'Commerce',color:'#14b8a6',group:'places',p:5,max:3200,full:750},
 park:{label:'Park',color:'#22c55e',group:'places',p:5,max:3200,full:750},
 landmark:{label:'Landmark',color:'#c084fc',group:'places',p:5,max:3200,full:750},
 residential:{label:'Residential',color:'#94a3b8',group:'places',p:4,max:2600,full:600},
 district:{label:'District',color:'#84cc16',group:'places',p:4,max:4800,full:2200},
 junction:{label:'Signal junction',color:'#10b981',group:'traffic',p:3,max:1700,full:520},
 incident:{label:'Incident',color:'#dc2626',group:'emergency',p:12,max:9000,full:4000},
 road:{label:'Road corridor',color:'#78716c',group:'traffic',p:2,max:1200,full:420}
};
const markerGroups={emergency:'Emergency',education:'Schools',power:'Power',transport:'Transport',places:'Places',traffic:'Junctions & roads'};
const markerFilter={emergency:true,education:true,power:true,transport:true,places:true,traffic:true};
let markerOrder=[];
function markerCategory(a){
 const text=a.text||'',fac=facilities.find(f=>text.startsWith(f.name+' · '+f.id));
 if(fac)return fac.type in markerCategories?fac.type:'landmark';
 if(a.category)return a.category;
 if(a.kind==='junction'||/^J-\d\d/.test(text))return 'junction';
 if(a.kind==='road'||/bypass/i.test(text))return 'road';
 if(/freight/i.test(text))return 'freight';
 if(typeof quarters!=='undefined'&&quarters.some(q=>q.name===text))return /mandi|market/i.test(text)?'shopping':'district';
 // Housing first: names like 'Garden Lane Flats' are homes, not parks.
 if(/flats|terrace|homes|villa/i.test(text))return 'residential';
 if(/garden|park/i.test(text))return 'park';
 if(/mandi|bazaar|market|mall|exchange|chowk/i.test(text))return 'shopping';
 return 'landmark';
}
function markerBaseY(a,cat){
 if(cat==='junction'||cat==='road')return .5;
 if(facilities.some(f=>(a.text||'').startsWith(f.name+' · '+f.id)))return Math.max(0,a.y-8);
 if(cat==='district')return 2;
 return Math.max(0,(a.y||9)-9);
}
function decorateMarker(a){
 const cat=markerCategory(a),info=markerCategories[cat],parts=(a.text||'').split(' · ');
 const code=parts.find(p=>/^[A-Z]{1,2}-\d{2}$/.test(p)),name=parts.filter(p=>p!==code&&!/^P-\d\d$/.test(p)).join(' · ')||a.text;
 a.mk={cat,info,base:markerBaseY(a,cat),w:0,hover:false};
 const el=a.el;if(!el)return;
 el.className=(el.className||'tag')+' marker';
 el.style?.setProperty?.('--c',info.color);el.style.borderColor='';
 el.innerHTML='<span class="mk-icon"><svg viewBox="0 0 24 24" aria-hidden="true">'+(markerIcons[cat]||markerIcons.landmark)+'</svg></span><span class="mk-text"><span class="mk-name"></span>'+(code&&code!==name?'<span class="mk-id"></span>':'')+'</span>';
 el.querySelector?.('.mk-name')&&(el.querySelector('.mk-name').textContent=name);
 if(code&&code!==name&&el.querySelector?.('.mk-id'))el.querySelector('.mk-id').textContent=code;
 el.setAttribute?.('aria-label',info.label+': '+(a.text||''));
 el.addEventListener?.('mouseenter',()=>{a.mk.hover=true;});el.addEventListener?.('mouseleave',()=>{a.mk.hover=false;});
}
// Create DOM tags for labels added after the page built its label layer (for example bus stops).
function addMarkerLabel(a){
 labels.push(a);const layer=document.getElementById('labels');if(!layer)return a;
 const e=document.createElement('div');e.className='tag';e.textContent=a.text;layer.appendChild(e);a.el=e;return a;
}
function installMarkers(){
 const style=document.createElement('style');
 style.textContent=
 '#labels .tag.marker{display:flex;align-items:center;gap:6px;padding:3px 10px 3px 3px;border-radius:999px;border:1px solid rgba(255,255,255,.24);background:rgba(12,24,21,.58);-webkit-backdrop-filter:blur(10px) saturate(1.4);backdrop-filter:blur(10px) saturate(1.4);box-shadow:0 6px 18px rgba(0,0,0,.28),inset 0 1px 0 rgba(255,255,255,.14);color:#f5f8f6;font:600 11.5px/1.15 system-ui,sans-serif;transform:translate(-50%,calc(-100% - var(--stem,10px)));transition:transform .18s ease,background-color .18s ease,padding .18s ease,box-shadow .18s ease;will-change:transform}'+
 '#labels .tag.marker::after{content:"";position:absolute;left:50%;top:100%;width:1.5px;height:var(--stem,10px);transform:translateX(-50%);background:linear-gradient(var(--c),rgba(255,255,255,.35));pointer-events:none}'+
 '#labels .tag.marker::before{content:"";position:absolute;left:50%;top:calc(100% + var(--stem,10px) - 3px);width:6px;height:6px;border-radius:50%;transform:translateX(-50%);background:var(--c);box-shadow:0 0 0 2px rgba(255,255,255,.35);pointer-events:none}'+
 '#labels .mk-icon{flex:none;display:grid;place-items:center;width:22px;height:22px;border-radius:50%;background:var(--c);box-shadow:inset 0 -2px 0 rgba(0,0,0,.18)}'+
 '#labels .mk-icon svg{width:14px;height:14px;fill:none;stroke:#fff;stroke-width:2.1;stroke-linecap:round;stroke-linejoin:round}'+
 '#labels .mk-text{display:flex;gap:6px;align-items:baseline;max-width:260px;overflow:hidden;white-space:nowrap;transition:max-width .2s ease,opacity .2s ease}'+
 '#labels .mk-id{font-weight:500;font-size:10px;opacity:.72}'+
 '#labels .tag.marker.compact{padding:3px;gap:0}#labels .tag.marker.compact .mk-text{max-width:0;opacity:0}'+
 '#labels .tag.marker:hover,#labels .tag.marker:focus-visible{transform:translate(-50%,calc(-100% - var(--stem,10px))) scale(1.07);background:rgba(18,38,33,.84);box-shadow:0 8px 22px rgba(0,0,0,.36),0 0 0 2px var(--c);z-index:6;outline:none}'+
 '#labels .tag.marker:hover .mk-text{max-width:260px;opacity:1}#labels .tag.marker:hover{padding:3px 10px 3px 3px;gap:6px}'+
 '#labels .tag.marker.selected{background:rgba(20,44,38,.9);box-shadow:0 0 0 2px #fff,0 0 18px var(--c);z-index:5}'+
 '#labels .tag.marker.selected .mk-text{max-width:260px;opacity:1}#labels .tag.marker.selected{padding:3px 10px 3px 3px;gap:6px}';
 document.head?.appendChild(style);
 dropDuplicateCodes();
 for(const a of labels)decorateMarker(a);
 sortMarkers();
}
// A bare code label (e.g. J-03) beside a fuller label for the same place (J-03 · Bazaar Chowk) shows once, as the fuller one.
function dropDuplicateCodes(){
 for(const a of labels){
  if(!a.el||!/^[A-Z]{1,2}-\d{2}$/.test(a.text||''))continue;
  const twin=labels.find(b=>b!==a&&b.el&&(b.text||'').startsWith(a.text+' · ')&&Math.hypot(b.x-a.x,b.z-a.z)<80);
  if(twin){if(a.el.remove)a.el.remove();else if(a.el.style)a.el.style.display='none';a.el=null;}
 }
}
function sortMarkers(){markerOrder=labels.filter(a=>a.mk).sort((a,b)=>b.mk.info.p-a.mk.info.p);}
function setMarkerFilter(group,on){markerFilter[group]=on;}
const markerScratch=[];
// Replaces the plain label pass: priority first, then distance, then a screen-space overlap test.
function drawMarkers(){
 const m=mul(perspective((viewAngle())*Math.PI/180,innerWidth/innerHeight,.5,9000),lookAt(eye,target)),W=innerWidth,H=innerHeight;
 let n=0;
 for(const a of markerOrder){
  const k=a.mk,el=a.el;if(!el)continue;
  const project=y=>{const cw=m[3]*a.x+m[7]*y+m[11]*a.z+m[15];return [((m[0]*a.x+m[4]*y+m[8]*a.z+m[12])/cw+1)*W/2,(1-(m[1]*a.x+m[5]*y+m[9]*a.z+m[13])/cw)*H/2,cw];};
  const [X,Y,cw]=project(k.base);
  const selected=typeof focusState!=='undefined'&&focusState.selected?.label===a;
  let on=showLabels&&!cam.street&&markerFilter[k.info.group]!==false&&cw>0&&(cw<k.info.max||selected)&&X>-40&&X<W+40&&Y>0&&Y<H+20;
  let stem=0,compact=false,w=30;
  if(on){
   stem=Math.max(10,Math.min(70,Y-project(k.base+14)[1]));
   compact=cw>k.info.full&&!k.hover&&!selected;
   if(!compact&&!k.w&&el.offsetWidth)k.w=el.offsetWidth;
   w=compact?30:(k.w||(a.text||'').length*6.4+44);
   const top=Y-stem-28,left=X-w/2;
   for(let i=0;i<n;i++){const r=markerScratch[i];if(left<r[2]&&left+w>r[0]&&top<r[3]&&top+28>r[1]){on=selected||k.hover;break;}}
   if(on){markerScratch[n++]=[left-4,top-3,left+w+4,top+31];}
  }
  el.style.display=on?'flex':'none';
  if(on){el.style.left=X+'px';el.style.top=Y+'px';el.style.setProperty?.('--stem',stem.toFixed(1)+'px');if(el.classList?.contains('compact')!==compact)el.classList?.toggle('compact',compact);}
 }
}
