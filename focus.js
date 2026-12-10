'use strict';
// V33 click-to-focus navigation. Every on-screen location label becomes a place that the camera can fly to.
// Places are derived from the existing labels, facilities, junctions, footprints and power zones.
// The same entry point, focusPlace(), accepts any {x,z} target so later incident tools can reuse it.
const focusSettings={duration:2,minDuration:1.5,maxDuration:2.5};
const focusState={selected:null,places:[],panel:null,changed:0};
const PLACE_TYPES={hospital:'Hospital',fire:'Fire station',police:'Police station',rescue:'Rescue 1122 station',school:'School',power:'Power substation'};

function placeFromLabel(a){
 const text=a.text||'',fac=facilities.find(f=>text.startsWith(f.name+' · '+f.id));
 if(fac){
  const site=footprints.find(b=>b.type==='heritage'&&Math.abs(b.x-fac.x)<.01&&Math.abs(b.z-fac.z)<.01);
  const w=site?site.w:40;
  return {key:fac.id,id:fac.id,name:fac.name,type:PLACE_TYPES[fac.type]||fac.type,kind:'facility',zone:fac.zone,x:fac.x,z:fac.z,w,d:site?site.d:w,h:Math.max(8,(a.y||20)-8),color:a.color};
 }
 const code=(text.match(/\b[A-Z]{1,2}-\d{2}\b/)||[])[0];
 const junction=a.kind==='junction'?junctions.find(j=>j.id===text):null;
 const quarter=typeof quarters!=='undefined'?quarters.find(q=>q.name===text):null;
 const name=text.replace(/^[A-Z]{1,2}-\d{2}\s*·\s*/,'')||text;
 const kind=junction||code&&code.startsWith('J-')?'junction':a.kind==='road'?'road':quarter?'district':'landmark';
 const type=a.category==='transport'?'Bus stop':{junction:'Signal junction',road:'Road corridor',district:'Neighbourhood quarter',landmark:'Landmark'}[kind];
 const size={junction:30,road:24,district:260,landmark:70}[kind];
 return {key:code||text,id:code||'—',name:kind==='road'||kind==='junction'&&name===code?type+' '+code:name,type,kind,zone:null,x:junction?junction.x:a.x,z:junction?junction.z:a.z,w:size,d:size,h:kind==='landmark'?Math.max(10,(a.y||20)-9):kind==='district'?8:4,color:a.color};
}
// Power zone of the nearest substation, for places that are not facilities themselves.
function zoneNear(x,z){
 let best=null,d=Infinity;for(const f of facilities){if(f.type!=='power')continue;const k=Math.hypot(f.x-x,f.z-z);if(k<d){d=k;best=f;}}
 return best?{zone:best.zone,via:best.id}:null;
}
function powerStatus(place){
 const zone=place.zone||zoneNear(place.x,place.z)?.zone,record=powerZones.find(z=>z.id===zone);
 const out=typeof darkAt==='function'&&darkAt(place.x,place.z);
 return {zone:zone||'—',state:!record?'':out||record.powered===false?'Outage':'Powered'};
}

// Choose a viewing direction with a clear line of sight, preferring the current heading.
function focusPose(place){
 const radius=Math.max(place.w,place.d)/2,h=place.h;
 const dist=clamp(Math.hypot(radius*2.3,h*1.6)+25,55,place.kind==='district'?560:340);
 const pitch=place.kind==='district'?.82:clamp(.42+h/400,.42,.62);
 const ty=Math.min(h*.4,30),start=cam.street?cam.yaw+Math.PI:cam.yaw;
 let best=null;
 for(let k=0;k<12;k++){
  const yaw=start+(k%2?1:-1)*Math.ceil(k/2)*Math.PI/6;let blocked=0;
  for(let f=.25;f<=1.001;f+=.125){
   const r=dist*f,x=place.x+r*Math.sin(yaw)*Math.cos(pitch),y=ty+r*Math.sin(pitch),z=place.z+r*Math.cos(yaw)*Math.cos(pitch);
   const s=solidAt(x,y,z);if(s&&!(Math.abs(s.x-place.x)<1&&Math.abs(s.z-place.z)<1))blocked++;
  }
  if(!best||blocked<best.blocked)best={yaw,blocked};if(!blocked)break;
 }
 return {target:[place.x,ty,place.z],yaw:best.yaw,pitch,dist};
}

// Fly to a place record or any {x,z} target. Options: {duration, select, label}.
function focusPlace(place,options={}){
 if(!place||!Number.isFinite(place.x)||!Number.isFinite(place.z))return false;
 // Registry places keep their identity; ad-hoc targets (for example a future incident) get defaults.
 if(!focusState.places.includes(place))place={w:40,d:40,h:10,name:'Selected location',type:'Location',id:'—',kind:'landmark',...place};
 if(mapMode||cam.street)setExplorer(false);
 navigation.tour=navigation.drone=false;
 const before=pose(),after=focusPose(place),duration=clamp(options.duration??focusSettings.duration,focusSettings.minDuration,focusSettings.maxDuration);
 navigation.ease=cameraFlight(before,after,duration);
 if(options.select!==false)selectPlace(place,options.label);
 return true;
}
function selectPlace(place,label){
 for(const p of focusState.places)p.label?.el?.classList?.remove('selected');
 focusState.selected=place;focusState.changed++;
 if(label?.el)label.el.classList.add('selected');
 renderFocusPanel();
}
function clearFocus(){
 for(const p of focusState.places)p.label?.el?.classList?.remove('selected');
 focusState.selected=null;focusState.changed++;renderFocusPanel();
}
function renderFocusPanel(){
 const panel=focusState.panel,p=focusState.selected;if(!panel)return;
 if(!p){panel.hidden=true;return;}
 const power=powerStatus(p),near=!p.zone&&power.zone!=='—'?' (nearest substation)':'';
 const esc=s=>String(s).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'})[c]);
 panel.innerHTML='<button class="focus-close" aria-label="Clear selection">×</button><div class="focus-name">'+esc(p.name)+'</div>'+
  '<dl><dt>Type</dt><dd>'+esc(p.type)+'</dd><dt>ID</dt><dd>'+esc(p.id)+'</dd><dt>Power zone</dt><dd><span class="focus-dot" style="background:'+esc(ZONE_COL[power.zone]||'#888')+'"></span>'+esc(power.zone)+esc(near)+(power.state?' · '+power.state:'')+'</dd></dl>';
 panel.style.borderColor=p.color||'#ffffff26';panel.hidden=false;
 panel.querySelector('.focus-close').onclick=clearFocus;
 if(typeof storyFocusHook==='function')storyFocusHook(panel,p);
}
function installFocus(){
 const style=document.createElement('style');
 style.textContent='.tag.clickable{pointer-events:auto;cursor:pointer;transition:transform .16s ease,background-color .16s ease,box-shadow .16s ease}'+
  '.tag.clickable:hover,.tag.clickable:focus-visible{transform:translate(-50%,-100%) scale(1.08);background:#1d3a32f5;box-shadow:0 0 0 3px #ffffff22,0 4px 14px #0006;outline:none;z-index:3}'+
  '.tag.selected{background:#24473df7;box-shadow:0 0 0 2px #fff8,0 0 16px currentColor}'+
  '#focusPanel{position:absolute;right:17px;top:118px;width:250px;padding:12px 14px;border:2px solid;border-radius:12px;background:#142523ed;backdrop-filter:blur(12px);box-shadow:0 8px 30px #0004;z-index:4;font-size:12px}'+
  '#focusPanel[hidden]{display:none}.focus-name{font-weight:650;font-size:14px;margin:0 22px 8px 0;line-height:1.3}'+
  '#focusPanel dl{display:grid;grid-template-columns:auto 1fr;gap:4px 12px;margin:0}#focusPanel dt{color:#a9bdb3}#focusPanel dd{margin:0}'+
  '.focus-dot{display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:6px}'+
  '.focus-close{position:absolute;top:6px;right:8px;border:0;background:none;color:#cfe0d6;font-size:18px;cursor:pointer;padding:2px 6px}'+
  '.plan-mode #focusPanel{right:17px}';
 document.head?.appendChild(style);
 const panel=document.createElement('div');panel.id='focusPanel';panel.hidden=true;panel.setAttribute('role','status');document.body.appendChild(panel);focusState.panel=panel;
 for(const a of labels){
  if(!a.el)continue;const place=placeFromLabel(a);place.label=a;a.place=place;focusState.places.push(place);
  a.el.classList.add('clickable');a.el.tabIndex=0;a.el.setAttribute('role','button');a.el.title='Fly to '+place.name;
  const go=e=>{e.preventDefault?.();e.stopPropagation?.();focusPlace(place,{label:a});};
  a.el.addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' ')go(e);});
  // A press that moves is a drag of the city view; a press that stays put is a click on the label.
  a.el.addEventListener('pointerdown',e=>{
   if(e.button!==0&&e.pointerType==='mouse')return;const start=[e.clientX,e.clientY];
   navigation.ease=null;navigation.tour=false;if(typeof canvas.onpointerdown==='function')canvas.onpointerdown(e);
   const up=u=>{if(u.pointerId!==e.pointerId)return;window.removeEventListener('pointerup',up,true);if(Math.hypot(u.clientX-start[0],u.clientY-start[1])<6&&!(typeof agentHub!=='undefined'&&(agentHub.picking||performance.now()-(agentHub.justPicked||0)<400)))go(u);};
   window.addEventListener('pointerup',up,true);
  });
  // Wheel zoom over a label still reaches the city view.
  a.el.addEventListener('wheel',e=>{if(typeof WheelEvent==='function'){e.preventDefault();canvas.dispatchEvent(new WheelEvent('wheel',e));}},{passive:false});
 }
 // Reset camera and Fit city keep their behaviour and also clear the selection.
 for(const id of ['reset','extent'])document.getElementById(id)?.addEventListener('click',clearFocus);
 window.addEventListener('keydown',e=>{if(e.key==='Escape'&&focusState.selected)clearFocus();});
 if(window.city)Object.assign(window.city,{focusPlace:(idOrPlace,options)=>focusPlace(typeof idOrPlace==='string'?focusState.places.find(p=>p.key===idOrPlace||p.id===idOrPlace):idOrPlace,options),clearFocus,places:()=>focusState.places.map(({label,...p})=>p),focusSettings});
}

// Three.js selection marker: a pulsing ground ring, an expanding ping and a faint footprint outline.
function cityFocusMarker(T,scene){
 const group=new T.Group();group.visible=false;scene.add(group);
 const ringGeo=new T.RingGeometry(.9,1,96);ringGeo.rotateX(-Math.PI/2);
 const ring=new T.Mesh(ringGeo,new T.MeshBasicMaterial({transparent:true,depthWrite:false,blending:T.AdditiveBlending,side:T.DoubleSide,fog:false}));
 const ping=new T.Mesh(ringGeo,new T.MeshBasicMaterial({transparent:true,depthWrite:false,blending:T.AdditiveBlending,side:T.DoubleSide,fog:false}));
 const edges=new T.EdgesGeometry(new T.BoxGeometry(1,1,1));edges.translate(0,.5,0);
 const outline=new T.LineSegments(edges,new T.LineBasicMaterial({transparent:true,depthWrite:false,opacity:.55,fog:false}));
 for(const m of [ring,ping])m.renderOrder=3;group.add(ring,ping,outline);
 let seen=-1,base=0;
 return {update(){
  const p=focusState.selected;
  if(seen!==focusState.changed){seen=focusState.changed;group.visible=!!p;base=performance.now();
   if(p){const col=new T.Color(p.color||'#ffd27a').lerp(new T.Color('#ffffff'),.15);for(const m of [ring,ping,outline])m.material.color.copy(col);
    const r=Math.max(p.w,p.d)*.62+4,y=(typeof groundLevel==='function'?groundLevel(p.x,p.z):0)+.32;
    group.position.set(p.x,y,p.z);ring.scale.setScalar(r);outline.visible=p.kind==='facility'||p.kind==='landmark';outline.scale.set(p.w+2,p.h+1.5,p.d+2);group.userData.r=r;}}
  if(!group.visible)return;
  const t=(performance.now()-base)/1000,r=group.userData.r,k=(t%2.2)/2.2;
  ring.material.opacity=.8+.2*Math.sin(t*3);
  ping.scale.setScalar(r*(1+.35*k));ping.material.opacity=.5*(1-k)*Math.min(1,t);
  outline.material.opacity=.35+.2*Math.sin(t*3);
 },dispose(){group.traverse(o=>{o.geometry?.dispose();o.material?.dispose();});scene.remove(group);}};
}
