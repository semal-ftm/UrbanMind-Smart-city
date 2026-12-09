// Look up solid building footprints close to a route or an inspection ray.
const navigation={drone:false,tour:false,speed:1,cells:new Map(),ease:null,pad:new Set(),vel:{f:0,s:0,turn:0,tilt:0},zoom:null};
// Movement intent from W/A/S/D, the arrow keys and the on-screen arrows. Q/E turn, R/F tilt, Shift moves faster.
// In drone view Q/E keep their altitude role, handled in move().
function navAxes(){
 const k=typeof keys!=='undefined'?keys:new Set(),p=navigation.pad,has=x=>k.has(x);
 return {f:(has('w')||has('arrowup')||p.has('fwd')?1:0)-(has('s')||has('arrowdown')||p.has('back')?1:0),
  s:(has('d')||has('arrowright')||p.has('right')?1:0)-(has('a')||has('arrowleft')||p.has('left')?1:0),
  turn:navigation.drone?0:(has('q')||p.has('turnL')?1:0)-(has('e')||p.has('turnR')?1:0),tilt:(has('r')?1:0)-(has('f')?1:0),boost:has('shift')?2.5:1};
}
function smoothZoom(factor,px=innerWidth/2,py=innerHeight/2){
 if(cam.street)return zoomAt(factor,px,py);
 navigation.ease=null;navigation.tour=false;
 const z=navigation.zoom||(navigation.zoom={log:0});z.log=clamp(z.log+Math.log(factor),-3,3);z.px=px;z.py=py;
}
function indexBuildings(){
 for(const b of footprints){
  if(!b.h)continue;
  const r=Math.hypot(b.w,b.d)/2;
  for(let i=Math.floor((b.x-r)/60);i<=Math.floor((b.x+r)/60);i++)
   for(let j=Math.floor((b.z-r)/60);j<=Math.floor((b.z+r)/60);j++){
    const key=i+','+j;
    if(!navigation.cells.has(key))navigation.cells.set(key,[]);
    navigation.cells.get(key).push(b);
   }
 }
}
function solidAt(x,y,z){
 const items=navigation.cells.get(Math.floor(x/60)+','+Math.floor(z/60))||[];
 return items.find(b=>{
  const dx=x-b.x,dz=z-b.z,c=Math.cos(b.rot||0),s=Math.sin(b.rot||0);
  const u=dx*c-dz*s,v=dx*s+dz*c;
  if(b.parts)return b.parts.some(p=>y>=p.base-.35&&y<p.h+.45&&Math.abs(u-p.u)<p.w/2+.32&&Math.abs(v-p.v)<p.d/2+.32);
  return y<b.h+.45&&y>-.3&&Math.abs(dx*c-dz*s)<b.w/2+.32&&Math.abs(dx*s+dz*c)<b.d/2+.32;
 });
}
function advanceCamera(dx,dz){
 const steps=Math.max(1,Math.ceil(Math.hypot(dx,dz)));
 for(let i=0;i<steps;i++){
  const [x,y,z]=cam.pos,a=clamp(x+dx/steps,-W,W),b=clamp(z+dz/steps,-W,W);
  if(!solidAt(a,y,z))cam.pos[0]=a;
  if(!solidAt(cam.pos[0],y,b))cam.pos[2]=b;
 }
}
function pose(){return {yaw:cam.yaw,pitch:cam.pitch,dist:cam.dist,target:cam.target.slice()};}
function visitCity(name){
 const before=pose(),animate=!cam.street&&!mapMode;
 navigation.tour=navigation.drone=false;navigation.ease=null;preset(name);
 if(animate&&!cam.street){
  navigation.ease=cameraFlight(before,pose());Object.assign(cam,before);
 }
}
// V32: longer trips take a little longer and rise in a gentle arc, so the city stays readable in transit.
function cameraFlight(a,b,duration){
 const travel=Math.hypot(b.target[0]-a.target[0],b.target[2]-a.target[2]),span=Math.max(a.dist,b.dist);
 return {a,b,t:0,duration:duration||Math.min(2.6,Math.max(.9,.75+.55*Math.log10(1+travel/30))),arc:Math.min(.6,travel/(span*2.4+1))};
}
// Rotate around the current focus point, or turn on the spot when walking. 180° shows the opposite side.
function orbitBy(angle){
 if(mapMode)return;navigation.tour=false;navigation.inertia=null;
 const duration=Math.abs(angle)>2?1.3:.6;
 if(cam.street){navigation.turn={from:cam.yaw,by:angle,t:0,duration};return;}
 const a=pose(),b={...pose(),yaw:a.yaw+angle};
 // Ease toward the true end yaw so a half turn always goes the same way.
 navigation.ease={...cameraFlight(a,b,duration),arc:0};navigation.ease.b.yaw=a.yaw+angle;navigation.ease.spin=angle;
}
// A slow descent from above the city into the opening viewpoint (Three.js view only).
// V39: the camera waits at the high start view until the Three.js view has built and compiled what the
// flight will show (index.html prepareIntro), so the descent runs without shader-compile hitches.
function introFlight(){
 if(cam.street||mapMode)return;
 const b=pose();Object.assign(cam,{dist:Math.min(4200,b.dist*7),pitch:Math.min(1.25,b.pitch+.45),yaw:b.yaw-1.05});
 navigation.intro={opening:b,start:pose()};
 // The board's site must be known before the Three.js view is built, which creates the board there.
 if(typeof billboardSite==='function'&&typeof footprints!=='undefined')billboardSite(b);
}
function beginIntro(){
 const held=navigation.intro;if(!held)return;navigation.intro=null;
 Object.assign(cam,held.start,{target:held.start.target.slice()});
 // V36: when the rooftop billboard is available, the descent stops at it first (billboard.js).
 if(typeof startBillboardIntro==='function'&&startBillboardIntro(held.opening))return;
 navigation.ease=cameraFlight(pose(),held.opening,4.6);navigation.ease.arc=0;
}
// Without the Three.js view there is no intro: go straight to the opening view.
function cancelIntro(){
 const held=navigation.intro;if(!held)return;navigation.intro=null;
 Object.assign(cam,held.opening,{target:held.opening.target.slice()});
 document.getElementById('introVeil')?.remove();
}
function updateNavigation(dt){
 const n=navigation,flight=n.ease;
 // Flights step on a lightly smoothed clock, so one slow frame does not make the camera lurch.
 n.dt=n.dt?n.dt+(Math.min(dt,.1)-n.dt)*.25:Math.min(dt,.1);
 if(flight){
  flight.t=Math.min(1,flight.t+n.dt/(flight.duration||.625));
  const x=flight.t,t=x<.5?4*x*x*x:1-(-2*x+2)**3/2,a=flight.a,b=flight.b;
  cam.target=a.target.map((v,i)=>v+(b.target[i]-v)*t);cam.pitch=a.pitch+(b.pitch-a.pitch)*t;
  cam.yaw=a.yaw+(flight.spin??Math.atan2(Math.sin(b.yaw-a.yaw),Math.cos(b.yaw-a.yaw)))*t;
  cam.dist=Math.exp(Math.log(a.dist)*(1-t)+Math.log(b.dist)*t)*(1+(flight.arc||0)*Math.sin(Math.PI*t));
  if(flight.t===1)n.ease=null;
 }
 // V34 orbit feel: momentum after a drag, keyboard orbit, and smooth turns for the rotate buttons.
 if(n.inertia&&!flight){
  const k=n.inertia;cam.yaw+=k.yaw*dt;cam.pitch=clamp(cam.pitch+k.pitch*dt,.06,1.52);
  const fade=Math.exp(-dt*5.5);k.yaw*=fade;k.pitch*=fade;if(Math.abs(k.yaw)+Math.abs(k.pitch)<.01||cam.street||mapMode)n.inertia=null;
 }
 if(n.turn){
  n.turn.t=Math.min(1,n.turn.t+dt/n.turn.duration);const x=n.turn.t,e=x<.5?4*x*x*x:1-(-2*x+2)**3/2;
  cam.yaw=n.turn.from+n.turn.by*e;if(x===1||!cam.street)n.turn=null;
 }
 // V39: keys and the on-screen arrows feed one damped velocity, so moves ease in and glide to a stop.
 const ax=n.intro||mapMode?{f:0,s:0,turn:0,tilt:0,boost:1}:navAxes(),v=n.vel;
 const blend=(cur,goal)=>cur+(goal-cur)*(1-Math.exp(-dt*(goal?7:5))),len=Math.max(1,Math.hypot(ax.f,ax.s));
 v.f=blend(v.f,ax.f/len*ax.boost);v.s=blend(v.s,ax.s/len*ax.boost);v.turn=blend(v.turn,ax.turn);v.tilt=blend(v.tilt,ax.tilt);
 for(const key in v)if(Math.abs(v[key])<.003)v[key]=0;
 if(ax.f||ax.s||ax.turn||ax.tilt){n.ease=null;n.inertia=null;n.tour=false;n.zoom=null;}
 if(!mapMode&&!cam.street&&(v.f||v.s||v.turn||v.tilt)){
  // Forward is the way the camera looks, kept level with the ground.
  cam.yaw+=v.turn*dt*1.5;cam.pitch=clamp(cam.pitch+v.tilt*dt*.8,.06,1.52);
  if(v.f||v.s){const pace=dt*Math.max(40,cam.dist*.9)*n.speed,sy=Math.sin(cam.yaw),cy=Math.cos(cam.yaw);focusAt(cam.target[0]-(sy*v.f-cy*v.s)*pace,cam.target[2]-(cy*v.f+sy*v.s)*pace);}
 }
 if(!mapMode&&cam.street&&(v.turn||v.tilt)){
  if(!n.drone)cam.yaw-=v.turn*dt*1.5;cam.pitch=clamp(cam.pitch+v.tilt*dt*.8,-1.1,1.1);
 }
 // Wheel and +/− zoom glide over a few frames towards the requested level.
 if(n.zoom){
  if(cam.street)n.zoom=null;
  else{const k=1-Math.exp(-dt*13),step=n.zoom.log*k;zoomAt(Math.exp(step),n.zoom.px,n.zoom.py);n.zoom.log-=step;if(Math.abs(n.zoom.log)<.002)n.zoom=null;}
 }
 // The orbit tour eases in instead of starting abruptly. It stops at once so it never fights a drag.
 n.spin=n.tour&&!mapMode&&!cam.street?(n.spin||0)+(1-(n.spin||0))*Math.min(1,dt*1.2):0;
 if(n.spin)cam.yaw+=dt*.085*n.speed*n.spin;
 document.getElementById('compass').textContent='↑ '+(mapMode?'N':Math.round(((cam.street?Math.PI-cam.yaw:-cam.yaw)*180/Math.PI+360)%360)+'°');
}
function inspectAt(px,py){
 camera();const forward=norm(sub(target,eye)),right=norm(cross(forward,[0,1,0])),up=cross(right,forward);
 const f=Math.tan((viewAngle())*Math.PI/360),u=(2*px-innerWidth)/innerHeight*f,v=(1-2*py/innerHeight)*f;
 const d=norm(forward.map((a,i)=>a+right[i]*u+up[i]*v));
 const p=mapMode?planPoint(px,py):null;
 const o=p?[p[0],1000,p[1]]:eye,dir=p?[0,-1,0]:d;
 let best=Infinity,hit;
 for(const b of footprints){
  if(!b.h)continue;
  const c=Math.cos(b.rot||0),s=Math.sin(b.rot||0),x=o[0]-b.x,z=o[2]-b.z;
  const pt=[x*c-z*s,o[1],x*s+z*c],ray=[dir[0]*c-dir[2]*s,dir[1],dir[0]*s+dir[2]*c];
  for(const part of b.parts||[{u:0,v:0,w:b.w,d:b.d,base:0,h:b.h}]){
  let lo=0,hi=best;
  for(let j=0;j<3;j++){
   const min=[part.u-part.w/2,part.base,part.v-part.d/2][j],max=[part.u+part.w/2,part.h,part.v+part.d/2][j];
   if(Math.abs(ray[j])<1e-7){if(pt[j]<min||pt[j]>max){hi=-1;break;}continue;}
   const a=(min-pt[j])/ray[j],e=(max-pt[j])/ray[j];lo=Math.max(lo,Math.min(a,e));hi=Math.min(hi,Math.max(a,e));
  }
  if(hi>=lo&&lo<best){best=lo;hit=b;}}
 }
 document.getElementById('buildingInfo').textContent=hit?(hit.style||hit.type)+' · '+Math.round(hit.h)+' m tall · '+Math.round(hit.w)+' × '+Math.round(hit.d)+' m footprint'+(hit.floors?' · '+hit.floors+' floors':''):'No indexed building at this point.';
}
function installNavigation(){
 indexBuildings();
 const el=id=>document.getElementById(id);
 const buttons=Array.from(document.querySelectorAll('[data-view]'));
 const search=el('districtSearch');search.oninput=()=>{for(const b of buttons)b.hidden=!b.textContent.toLowerCase().includes(search.value.trim().toLowerCase());};
 search.onkeydown=e=>{if(e.key==='Enter'){const b=buttons.find(b=>!b.hidden);if(b)visitCity(b.dataset.view);}};
 el('fly').onclick=()=>{
  if(navigation.drone){setExplorer(false);navigation.drone=false;return;}
  if(mapMode)setExplorer(false);camera();navigation.tour=false;navigation.ease=null;
  if(!cam.street){cam.pos=eye.slice();cam.yaw+=Math.PI;cam.pitch=-cam.pitch;}
  cam.street=true;navigation.drone=true;cam.pos[1]=Math.max(cam.pos[1],groundLevel(cam.pos[0],cam.pos[2])+3);
 };
 el('cinema').onclick=()=>{if(mapMode||cam.street)setExplorer(false);navigation.ease=null;navigation.drone=false;navigation.tour=!navigation.tour;};
 el('compass').onclick=()=>{navigation.tour=false;navigation.ease=null;cam.yaw=cam.street?Math.PI:0;};
 el('travelSpeed').oninput=e=>{navigation.speed=+e.target.value;const p=el('padSpeed');if(p)p.value=e.target.value;};
 installMovePad();
 el('orbitLeft').onclick=()=>orbitBy(Math.PI/4);el('orbitRight').onclick=()=>orbitBy(-Math.PI/4);el('orbitBack').onclick=()=>orbitBy(Math.PI);
 window.addEventListener('keydown',e=>{if(e.target.tagName!=='INPUT'&&!e.repeat&&e.key.toLowerCase()==='b')orbitBy(Math.PI);});
 for(const surface of [canvas,planCanvas]){
  surface.addEventListener('pointerdown',e=>{navigation.ease=null;navigation.tour=false;if(el('inspect').checked)inspectAt(e.clientX,e.clientY);});
  surface.addEventListener('wheel',()=>{navigation.ease=null;navigation.tour=false;});
 }
}

// V39 on-screen arrows: hold to move forward, back and sideways along the view; the slider sets camera speed.
function installMovePad(){
 if(document.getElementById('movePad'))return;
 const pad=document.createElement('div');pad.id='movePad';pad.setAttribute('role','group');pad.setAttribute('aria-label','Move camera');
 const b=(dir,label,txt)=>'<button type="button" data-dir="'+dir+'" aria-label="'+label+'" title="'+label+'">'+txt+'</button>';
 pad.innerHTML='<div class="mp-grid">'+b('turnL','Turn left (Q)','↺')+b('fwd','Forward (W or ↑)','▲')+b('turnR','Turn right (E)','↻')+
  b('left','Left (A or ←)','◀')+b('back','Back (S or ↓)','▼')+b('right','Right (D or →)','▶')+'</div>'+
  '<label class="mp-speed" title="Camera speed">Speed <input id="padSpeed" type="range" min=".5" max="5" step=".5" value="'+navigation.speed+'"></label>';
 document.body.appendChild(pad);
 for(const btn of pad.querySelectorAll('button')){
  const dir=btn.dataset.dir,on=e=>{e.preventDefault();btn.setPointerCapture?.(e.pointerId);navigation.pad.add(dir);btn.classList.add('on');},
   off=()=>{navigation.pad.delete(dir);btn.classList.remove('on');};
  btn.addEventListener('pointerdown',on);for(const n of ['pointerup','pointercancel','lostpointercapture'])btn.addEventListener(n,off);
  btn.addEventListener('contextmenu',e=>e.preventDefault());
 }
 addEventListener('blur',()=>{navigation.pad.clear();for(const x of pad.querySelectorAll('.on'))x.classList.remove('on');});
 const speed=pad.querySelector('#padSpeed');speed.oninput=()=>{navigation.speed=+speed.value;const t=document.getElementById('travelSpeed');if(t)t.value=speed.value;};
 const css=document.createElement('style');
 css.textContent='#movePad{position:absolute;left:282px;bottom:60px;z-index:3;display:grid;gap:6px;justify-items:center;padding:8px;border-radius:12px;background:#142923e8;border:1px solid #879c8d;user-select:none;-webkit-user-select:none;touch-action:none}'+
 '#movePad .mp-grid{display:grid;grid-template-columns:repeat(3,34px);gap:4px}'+
 '#movePad button{width:34px;height:30px;padding:0;border:1px solid #5d7465;border-radius:8px;background:#1d3a31;color:#e8f2ea;font-size:14px;line-height:1;cursor:pointer;touch-action:none}'+
 '#movePad button:hover{background:#2b5144}#movePad button.on{background:#cee6cf;color:#173525}'+
 '#movePad .mp-speed{display:flex;align-items:center;gap:6px;font-size:11px;color:#cfdcd2}#movePad .mp-speed input{width:70px}'+
 '@media (max-width:900px){#movePad{left:17px}}body.bb-intro #movePad,.plan-mode #movePad{opacity:0;pointer-events:none}#movePad{transition:opacity .6s}';
 document.head.appendChild(css);
}
