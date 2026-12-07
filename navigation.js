// Look up solid building footprints close to a route or an inspection ray.
const navigation={drone:false,tour:false,speed:1,cells:new Map(),ease:null};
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
function introFlight(){
 if(cam.street||mapMode)return;
 const b=pose();Object.assign(cam,{dist:Math.min(4200,b.dist*7),pitch:Math.min(1.25,b.pitch+.45),yaw:b.yaw-1.05});
 // V36: when the rooftop billboard is available, the descent stops at it first (billboard.js).
 if(typeof startBillboardIntro==='function'&&startBillboardIntro(b))return;
 navigation.ease=cameraFlight(pose(),b,4.6);navigation.ease.arc=0;
}
function updateNavigation(dt){
 const n=navigation,flight=n.ease;
 if(flight){
  flight.t=Math.min(1,flight.t+dt/(flight.duration||.625));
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
 if(!mapMode&&typeof keys!=='undefined'&&keys.size&&!cam.street){
  const has=k=>keys.has(k),turn=(has('q')||has('arrowleft')?1:0)-(has('e')||has('arrowright')?1:0),tilt=(has('arrowup')||has('r')?1:0)-(has('arrowdown')||has('f')?1:0);
  const fwd=(has('w')?1:0)-(has('s')?1:0),side=(has('d')?1:0)-(has('a')?1:0);
  if(turn||tilt||fwd||side){n.ease=null;n.inertia=null;n.tour=false;
   cam.yaw+=turn*dt*1.5;cam.pitch=clamp(cam.pitch+tilt*dt*.8,.06,1.52);
   if(fwd||side){const pace=dt*Math.max(40,cam.dist*.9),sy=Math.sin(cam.yaw),cy=Math.cos(cam.yaw);focusAt(cam.target[0]-(sy*fwd-cy*side)*pace,cam.target[2]-(cy*fwd+sy*side)*pace);}
  }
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
 el('travelSpeed').oninput=e=>navigation.speed=+e.target.value;
 el('orbitLeft').onclick=()=>orbitBy(Math.PI/4);el('orbitRight').onclick=()=>orbitBy(-Math.PI/4);el('orbitBack').onclick=()=>orbitBy(Math.PI);
 window.addEventListener('keydown',e=>{if(e.target.tagName!=='INPUT'&&!e.repeat&&e.key.toLowerCase()==='b')orbitBy(Math.PI);});
 for(const surface of [canvas,planCanvas]){
  surface.addEventListener('pointerdown',e=>{navigation.ease=null;navigation.tour=false;if(el('inspect').checked)inspectAt(e.clientX,e.clientY);});
  surface.addEventListener('wheel',()=>{navigation.ease=null;navigation.tour=false;});
 }
}
