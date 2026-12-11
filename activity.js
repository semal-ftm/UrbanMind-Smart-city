'use strict';
// V35 city activity: ambient traffic, sidewalk pedestrians, bus stops and the City activity panel.
// Ambient vehicles use the existing traffic engine (lanes, left-hand driving, signals, turns, junction locks,
// road closures and queues). They are kept apart from the 40-vehicle research fleet: getFleet() is unchanged.
// Everything here is off in the ?preview regression harness so research fingerprints stay identical.
const ACTIVITY_ON=!(typeof location!=='undefined'&&/[?&]preview\b/.test(location.search||''));
const activity={traffic:true,pedestrians:true,mode:'medium',trafficTarget:460,pedTarget:380,list:[],all:null,walkers:[],
 stops:[],stopsByRoad:new Map(),crossings:new Map(),zebras:[],seed:4211,serial:0,clock:0,frame:0,lastAdjust:0,streets:[],walkways:[]};
const trafficModes={low:380,medium:460,high:530,rush:600};
function arand(){let t=activity.seed=(activity.seed+0x6D2B79F5)>>>0;t=Math.imul(t^t>>>15,t|1);t^=t+Math.imul(t^t>>>7,t|61);return ((t^t>>>14)>>>0)/4294967296;}
const apick=list=>list[Math.floor(arand()*list.length)];

// ---------- Hooks used by the existing engine ----------
function trafficFleet(){if(!activity.list.length)return cars;if(!activity.all)activity.all=cars.concat(activity.list);return activity.all;}
function trafficInterval(){return !ACTIVITY_ON?100:env.quality==='low'?100:env.quality==='medium'?50:33;}
// Extra stopping distance: people on a crossing ahead, and buses serving a stop.
function activityGap(v,dt){
 if(!ACTIVITY_ON)return Infinity;
 const r=v.road,pos=v.t*r.len,half=bodyLengths[v.kind]/2;let gap=Infinity;
 const here=activity.crossings.get(r.index);
 if(here)for(const c of here){const at=v.sign===1?c.s:r.len-c.s,d=at-pos-half-2.2;if(d>-1.2)gap=Math.min(gap,Math.max(0,d));}
 const next=v.turn&&activity.crossings.get(v.turn.r.index);
 if(next){const n=v.turn.r,left=r.len-pos;for(const c of next){const at=v.turn.s===1?c.s:n.len-c.s;if(at<12)gap=Math.min(gap,Math.max(0,left-half-1.5));}}
 if(v.ambient&&v.kind==='bus'){
  const stop=activity.stopsByRoad.get(r.index);
  if(stop&&stop.sign===v.sign&&v.served!==stop){
   const d=stop.pos-pos;
   if(d>-.6&&d<70){gap=Math.min(gap,Math.max(0,d));if(d<1.5&&v.velocity<.4){v.dwell=(v.dwell||0)+dt;if(v.dwell>7){v.served=stop;v.dwell=0;}}}
  }
 }
 return gap;
}

// ---------- Ambient traffic ----------
const ambientMix=[['car','sedan',21],['car','hatchback',15],['car','SUV',7],['car','city taxi',5],['bike','motorcycle',20],['bike','bicycle',4],
 ['rickshaw','rickshaw',9],['rickshaw','motorcycle rickshaw',5],['van','delivery van',5],['bus','city bus',4],['truck','truck',3]];
const ambientPaint=['#e9e7e1','#e9e7e1','#c7c9c8','#b5b9bb','#8d9295','#2c2f31','#1d2124','#8a2a2b','#6b1f24','#2f4f7a','#5a6b5c','#c8b28a','#7d4a2e','#dcd4c0'];
const kindSpeed={car:[8,14],bike:[7,12.5],rickshaw:[6,9.2],van:[7,11],bus:[7,10],truck:[6,9]};
function ambientStreets(){
 if(!activity.streets.length)activity.streets=roads.filter(r=>r.w>=8&&r.len>=14&&!r.kind?.startsWith('parking'));
 return activity.streets;
}
function pickStreet(near){
 const list=near?.pool||ambientStreets(),major=activity.mode==='rush'?6:3;
 for(let i=0;i<40;i++){
  const r=apick(list);if(!r.major&&arand()>1/major)continue;
  if(near){const d=Math.hypot((r.x1+r.x2)/2-near[0],(r.z1+r.z2)/2-near[1]);if(d<near[2]||d>near[3])continue;
   if(near[4]){const fx=target[0]-eye[0],fz=target[2]-eye[2],dx=(r.x1+r.x2)/2-eye[0],dz=(r.z1+r.z2)/2-eye[2];if(fx*dx+fz*dz>0&&Math.hypot(dx,dz)<360)continue;}}
  return r;
 }
 return null;
}
function placeVehicle(v,near){
 for(let attempt=0;attempt<30;attempt++){
  const r=pickStreet(near);if(!r)continue;
  const sign=r.oneWay||(arand()<.5?1:-1),lane=r.w>=20&&arand()<.45?1:0,t=.12+.76*arand();
  if(marketWorks?.closed&&r===marketWorks.road)continue;
  if(!available(r,sign,lane,t*r.len,v,10))continue;
  if(v.road?.parkedBy===v)delete v.road.parkedBy;
  Object.assign(v,{road:r,sign,lane,laneBlend:lane,t,turn:null,prev:null,claim:null,velocity:v.speed*.5,served:null,dwell:0,departAt:0});
  useLane(v);return true;
 }
 return false;
}
function streetRing(near){
 if(!near||near.pool)return near;
 const pool=ambientStreets().filter(r=>{const d=Math.hypot((r.x1+r.x2)/2-near[0],(r.z1+r.z2)/2-near[1]);return d>=near[2]&&d<=near[3];});
 if(!pool.length)return null;near.pool=pool;return near;
}
function spawnAmbient(count,near){
 // Narrow the street pool to the requested ring once, so random picks land near the camera.
 near=streetRing(near);
 let total=ambientMix.reduce((a,m)=>a+m[2],0),made=0;
 for(let i=0;i<count;i++){
  let roll=arand()*total,m=ambientMix.find(x=>(roll-=x[2])<=0)||ambientMix[0];
  const [kind,model]=m,[lo,hi]=kindSpeed[kind],bicycle=model==='bicycle';
  const speed=(bicycle?3.6+arand()*1.8:lo+(hi-lo)*arand())*(activity.mode==='rush'?.82:1);
  const v={id:'AMB-'+String(++activity.serial).padStart(4,'0'),kind,model,service:null,speed,velocity:0,cooldown:0,ambient:true,local:arand()<(activity.mode==='rush'?.75:.6),
   color:apick(ambientPaint),road:null,t:0,sign:1,lane:0,laneBlend:0};
  if(placeVehicle(v,near)){activity.list.push(v);made++;}
 }
 activity.all=null;return made;
}
function removeAmbient(count){
 const eyeX=eye[0],eyeZ=eye[2];
 activity.list.sort((a,b)=>Math.hypot(a.road.x1-eyeX,a.road.z1-eyeZ)-Math.hypot(b.road.x1-eyeX,b.road.z1-eyeZ));
 for(let i=0;i<count&&activity.list.length;i++){const v=activity.list.pop();if(v.road?.parkedBy===v)delete v.road.parkedBy;if(v.turn?.r?.parkedBy===v)delete v.turn.r.parkedBy;}
 activity.all=null;
}
// Keep the requested count, and recycle "local" vehicles that drift far from the view to streets nearby (out of sight).
function adjustTraffic(){
 const want=activity.traffic?activity.trafficTarget:0,have=activity.list.length,focus=cam.street?eye:target;
 if(have<want)spawnAmbient(Math.min(24,want-have),have?[focus[0],focus[2],140,900,true]:null);
 else if(have>want)removeAmbient(Math.min(40,have-want));
 let moved=0,ring=null;
 for(const v of activity.list){
  if(moved>=20)break;if(!v.local)continue;
  const x=(v.road.x1+v.road.x2)/2,z=(v.road.z1+v.road.z2)/2;
  if(Math.hypot(x-focus[0],z-focus[2])>900){ring=ring||streetRing([focus[0],focus[2],150,700,true]);if(ring&&placeVehicle(v,ring))moved++;}
 }
}

// ---------- Pedestrians on footways ----------
const walkerCloth=['#e8e1d2','#c8b99a','#5d7c8a','#7b4b3a','#2f5d50','#a33b3b','#d9b44a','#3d4a6b','#b77a9b','#f0e6cc','#6f6a5f','#1f6f8b'];
function walkable(r){return r.w>=8&&r.len>=18&&!r.y1&&!r.y2&&!r.bridge&&r.kind!=='underpass'&&r.kind!=='bypass'&&!r.kind?.startsWith('parking');}
function roadFrame(r){const ux=(r.x2-r.x1)/r.len,uz=(r.z2-r.z1)/r.len;return [ux,uz,uz,-ux];}
function sideOffset(r){return r.w/2+.95;}
function crossingDistance2(r,node){
 let widest=8;for(const e of nodes.get(node)||[])if(e.r!==r)widest=Math.max(widest,e.r.w);
 return Math.min(r.len*.32,widest/2+3);
}
function nodeEdges(r,node){return (nodes.get(node)||[]).filter(e=>e.r!==r&&walkable(e.r));}
function pickWalkway(near){
 const list=activity.walkways;
 for(let i=0;i<50;i++){
  const w=apick(list);
  if(near){const d=Math.hypot(w.x-near[0],w.z-near[1]);if(d<near[2]||d>near[3])continue;
   if(near[4]&&i<40){const fx=target[0]-eye[0],fz=target[2]-eye[2],dx=w.x-eye[0],dz=w.z-eye[2];if(fx*dx+fz*dz>0&&Math.hypot(dx,dz)<200)continue;}}
  if(arand()>w.weight)continue;
  return w.r;
 }
 return null;
}
function placeWalker(p,near){
 const r=pickWalkway(near);if(!r)return false;
 Object.assign(p,{road:r,dir:arand()<.5?1:-1,side:arand()<.5?1:-1,s:4+(r.len-8)*arand(),state:'walk',timer:0,glide:null,cross:null});
 return true;
}
function spawnWalkers(count,near){
 let made=0;
 while(made<count){
  const size=arand()<.64?1:arand()<.72?2:3;
  const p={id:'PED-'+String(++activity.serial).padStart(4,'0'),speed:1.05+arand()*.45,phase:arand()*6,look:Math.floor(arand()*997),
   cloth:apick(walkerCloth),role:arand()<.08?'elder':arand()<.1?'student':'walker',members:size,group:[]};
  for(let i=1;i<size;i++)p.group.push({look:Math.floor(arand()*997),cloth:apick(walkerCloth),back:.95*i,lat:i%2?.6:-.6,child:arand()<.25});
  if(!placeWalker(p,near))break;activity.walkers.push(p);made+=size;
 }
 return made;
}
function walkerCount(){let n=0;for(const p of activity.walkers)n+=p.members;return n;}
function adjustWalkers(){
 const want=activity.pedestrians?activity.pedTarget:0,focus=cam.street?eye:target;
 let have=walkerCount();
 if(have<want)spawnWalkers(Math.min(18,want-have),[focus[0],focus[2],have?110:0,420,have>0]);
 while(have>want&&activity.walkers.length){const p=activity.walkers.pop();have-=p.members;}
 // People who wander far from the view walk back into the neighbourhood around it, never inside the view.
 let moved=0;
 for(const p of activity.walkers){if(moved>=6)break;const [x,z]=walkerPoint(p);if(Math.hypot(x-focus[0],z-focus[2])>520&&p.state!=='cross'&&placeWalker(p,[focus[0],focus[2],120,420,true]))moved++;}
}
function walkerPoint(p){
 if(p.glide){const g=p.glide,f=Math.min(1,g.t/g.len);return [g.a[0]+(g.b[0]-g.a[0])*f,g.a[1]+(g.b[1]-g.a[1])*f];}
 const r=p.road,[ux,uz,nx,nz]=roadFrame(r);let off=p.side*sideOffset(r);
 if(p.cross){const f=Math.min(1,p.cross.t/p.cross.len);off=off*(1-2*f);}
 return [r.x1+ux*p.s+nx*off,r.z1+uz*p.s+nz*off];
}
function walkerHeading(p){
 if(p.glide)return Math.atan2(p.glide.b[0]-p.glide.a[0],p.glide.b[1]-p.glide.a[1]);
 const [ux,uz,nx,nz]=roadFrame(p.road);
 if(p.cross)return Math.atan2(-nx*p.side,-nz*p.side);
 if(p.state==='wait')return Math.atan2(-nx*p.side,-nz*p.side);
 return Math.atan2(ux*p.dir,uz*p.dir);
}
// A crossing starts only when no vehicle is on it or approaching within 32 m.
function crossingClear(r,s){
 for(const side of [1,-1])for(const lane of [0,1])for(const v of movement.lanes.get(laneKey(r,side,lane))||[]){
  if(v.stored||v.road!==r)continue;const pos=v.t*r.len,at=side===1?s:r.len-s,d=at-pos;if(d>-5&&d<32)return false;
 }
 return true;
}
function registerCrossing(p){const k=p.road.index;if(!activity.crossings.has(k))activity.crossings.set(k,[]);activity.crossings.get(k).push({s:p.s,p});}
function stepWalker(p,dt){
 p.timer-=dt;
 if(p.glide){p.glide.t+=p.speed*dt;p.phase+=dt*p.speed*5.4;if(p.glide.t>=p.glide.len)p.glide=null;return;}
 const r=p.road;
 if(p.state==='idle'){if(p.timer<=0)p.state='walk';return;}
 if(p.state==='wait'){
  if(p.timer<=0&&crossingClear(r,p.s)){p.state='cross';p.cross={t:0,len:2*sideOffset(r)};}
  else p.timer=Math.max(p.timer,.4);
  return;
 }
 if(p.state==='cross'){
  registerCrossing(p);p.cross.t+=p.speed*1.08*dt;p.phase+=dt*p.speed*5.8;
  if(p.cross.t>=p.cross.len){p.cross=null;p.side=-p.side;p.dir=-p.dir;p.state='walk';p.s+=p.dir*.6;}
  return;
 }
 if(arand()<dt/45){p.state='idle';p.timer=2.5+arand()*5;return;}
 p.s+=p.dir*p.speed*dt;p.phase+=dt*p.speed*5.4;
 const node=p.dir===1?r.b:r.a,edges=nodeEdges(r,node);
 const margin=edges.length>=2?crossingDistance2(r,node):edges.length===1?.2:2;
 const atEnd=p.dir===1?p.s>=r.len-margin:p.s<=margin;
 if(!atEnd)return;
 p.s=Math.max(0,Math.min(r.len,p.s));
 if(edges.length===0){p.dir=-p.dir;return;}
 const [ux,uz,nx,nz]=roadFrame(r),tx=ux*p.dir,tz=uz*p.dir,ox=nx*p.side,oz=nz*p.side;
 const corner=edges.filter(e=>{const [a,b]=roadFrame(e.r);return (a*e.s)*ox+(b*e.s)*oz>.35;});
 let next=null;
 if(edges.length===1)next=edges[0];
 else if(corner.length&&arand()<.55)next=apick(corner);
 if(!next){p.state='wait';p.timer=.6+arand()*1.5;return;}
 // Walk around the corner or along the continuation onto the next footway.
 const from=walkerPoint(p),n=next.r,[mx,mz,qx,qz]=roadFrame(n);
 const side=edges.length===1?Math.sign(qx*ox+qz*oz)||1:Math.sign(-(tx*qx+tz*qz))||1;
 const start=edges.length===1?0:Math.min(n.len*.32,crossingDistance2(n,node)),s=next.s===1?start:n.len-start;
 Object.assign(p,{road:n,dir:next.s,side,s});
 const to=walkerPoint(p),len=Math.hypot(to[0]-from[0],to[1]-from[1]);
 if(len>.05)p.glide={a:from,b:to,t:0,len};
}
function stepWalkers(dt){
 activity.crossings.clear();
 const ex=eye[0],ez=eye[2];activity.frame++;
 for(const p of activity.walkers){
  // People far from the camera update every third step with a larger time step.
  let step=dt;if(p.state!=='cross'&&p.state!=='wait'){const [x,z]=walkerPoint(p);if(Math.hypot(x-ex,z-ez)>420){if((activity.frame+p.look)%3)continue;step=dt*3;}}
  stepWalker(p,step);
 }
}
function stepActivity(dt){
 if(!ACTIVITY_ON||!activity.ready)return;
 activity.clock+=dt;stepWalkers(dt);
}

// ---------- Drawing (runs with every traffic update; both renderers) ----------
function drawBicycle(out,v,x,y,z,a){
 const S=vehicleScale,put=modelFrame(out,x,y,z,a,S),frame=v.color==='#e9e7e1'?'#2f5d50':v.color;
 for(const f of [-.52,.52]){put(0,.34,f,.05,.66,.66,'#262626','tyre');}
 put(0,.55,0,.05,.05,1.0,frame,'coach');put(0,.72,-.18,.05,.42,.05,frame,'coach');put(0,.9,.42,.42,.04,.04,'#3a3a3a','coach');
 drawCitizen(out,x-Math.sin(a)*.15*S,y+.12*S,z-Math.cos(a)*.15*S,a,'rider',0,parseInt(v.id.slice(4),10)||7);
}
function drawActivity(){
 if(!ACTIVITY_ON||!activity.ready)return;
 if(!activity.traffic)movingShapes.length=0;
 const ex=eye[0],ez=eye[2],region=movement.region;
 if(activity.traffic)for(const v of activity.list){
  const pose=curveAt(v),[x,y,z]=pose.p,d=Math.hypot(x-ex,z-ez);
  if(region&&Math.hypot(x-region[0],z-region[1])>region[2])continue;
  if(d>900){const len=shownLengths[v.kind];movingShapes.push({k:'b',x,y:y+.9*vehicleScale,z,w:(v.kind==='bus'?2.5:v.kind==='bike'?.7:1.75)*vehicleScale,h:(v.kind==='bus'?2.8:1.4)*vehicleScale,d:len,col:v.color,rot:pose.a});continue;}
  if(v.model==='bicycle')drawBicycle(movingShapes,v,x,y+.14,z,pose.a);
  else drawStreetVehicle(movingShapes,v,x,y+.14,z,pose.a,d<130);
 }
 if(activity.pedestrians)for(const p of activity.walkers){
  const [x,z]=walkerPoint(p),d=Math.hypot(x-ex,z-ez);if(d>260)continue;
  const a=walkerHeading(p),moving=p.glide||p.cross||p.state==='walk',t=moving?p.phase:0,y=.16;
  drawCitizen(movingShapes,x,y,z,a,p.role==='walker'?undefined:p.role,t,p.look,p.cloth);
  if(d<160)for(const g of p.group){const c=Math.cos(a),s=Math.sin(a);drawCitizen(movingShapes,x-s*g.back*peopleScale+c*g.lat*Math.min(peopleScale,1.4),y,z-c*g.back*peopleScale-s*g.lat*Math.min(peopleScale,1.4),a,g.child?'child':undefined,moving?t+g.back*2:0,g.look,g.cloth);}
 }
}

// ---------- Bus stops and crossings (data for markers, ambience and walkers) ----------
function planStops(){
 const picked=[];let id=0;
 const candidates=roads.filter(r=>r.major&&!r.oneWay&&r.w>=20&&r.len>=32&&!r.bridge&&!r.y1&&!r.y2&&r.kind!=='underpass'&&r.kind!=='bypass');
 candidates.sort((a,b)=>stable(a.x1*.11,a.z1*.07)-stable(b.x1*.11,b.z1*.07));
 for(const r of candidates){
  if(picked.length>=18)break;
  const sign=stable(r.x2,r.z2)<.5?1:-1,f=.5,[ux,uz,nx,nz]=roadFrame(r),off=sign*(r.w/2+2.7),s=r.len*f;
  const x=r.x1+ux*s+nx*off,z=r.z1+uz*s+nz*off;
  if(picked.some(p=>Math.hypot(p.x-x,p.z-z)<380))continue;
  if(typeof occupiedSite==='function'&&occupiedSite(x,z))continue;
  if(lampLocations.some(l=>Math.hypot(l[0]-x,l[1]-z)<4))continue;
  let near=null,best=Infinity;for(const a of labels){if(a.kind!=='facility')continue;const d=Math.hypot(a.x-x,a.z-z);if(d<best){best=d;near=a;}}
  const place=near&&best<700?(near.text.split(' · ')[0]):'the boulevard';
  const stop={id:'BS-'+String(++id).padStart(2,'0'),name:'Bus stop near '+place,road:r,sign,pos:sign===1?s:r.len-s,x,z,rot:Math.atan2(ux,uz)};
  picked.push(stop);activity.stopsByRoad.set(r.index,stop);
 }
 activity.stops=picked;
 for(const s of picked)addMarkerLabel({x:s.x,y:4,z:s.z,text:s.id+' · '+s.name,kind:'facility',category:'transport',color:markerCategories.transport.color});
}
function planCrossings(){
 const near=(x,z)=>drawnJunctions.some(j=>Math.hypot(j.x-x,j.z-z)<26);
 for(const r of roads){
  if(!walkable(r))continue;
  for(const [node,from] of [[r.a,0],[r.b,1]]){
   if(nodeEdges(r,node).length<2)continue;
   const d=crossingDistance2(r,node),s=from?r.len-d:d,[ux,uz]=roadFrame(r),x=r.x1+ux*s,z=r.z1+uz*s;
   if(!near(x,z))activity.zebras.push({x,z,rot:Math.atan2(ux,uz),w:r.w});
  }
 }
}
function buildWalkways(){
 const busy=new Map();for(const b of footprints)if(b.type==='bazaar'||b.type==='shop'){const k=Math.floor(b.x/80)+','+Math.floor(b.z/80);busy.set(k,(busy.get(k)||0)+1);}
 for(const r of roads){
  if(!walkable(r))continue;const x=(r.x1+r.x2)/2,z=(r.z1+r.z2)/2;
  let weight=.25+Math.min(.5,(busy.get(Math.floor(x/80)+','+Math.floor(z/80))||0)*.05);
  if(facilities.some(f=>(f.type==='hospital'||f.type==='school')&&Math.hypot(f.x-x,f.z-z)<170))weight+=.35;
  if(parks.some(p=>Math.abs(p.x-x)<p.w/2+30&&Math.abs(p.z-z)<p.d/2+30))weight+=.25;
  if(activity.stops.some(s=>Math.hypot(s.x-x,s.z-z)<90))weight+=.3;
  activity.walkways.push({r,x,z,weight:Math.min(1,weight)});
 }
}

// ---------- City activity panel ----------
const activityIcons={car:'<path d="M5 16V11l2-5h10l2 5v5M3.5 16h17M7 19.5v-3.5M17 19.5v-3.5"/><circle cx="8" cy="13.2" r=".8"/><circle cx="16" cy="13.2" r=".8"/>',
 walk:'<circle cx="13" cy="4.5" r="2"/><path d="M10 21l2-6 3 3v3M8 11l3-3.5 3 1.5 2 3M12 15l-1-5"/>'};
function setTrafficMode(mode){activity.mode=mode;activity.trafficTarget=trafficModes[mode];syncPanel();}
function installActivity(){
 if(!ACTIVITY_ON||typeof roads==='undefined'||!roads.length)return;
 if(typeof isOSM!=='undefined'&&isOSM)return;
 planStops();planCrossings();buildWalkways();
 if(env.quality==='low'){activity.trafficTarget=400;activity.pedTarget=350;}
 activity.ready=true;
 // Most vehicles start around the opening view so the streets in front of the camera are busy.
 {const f=cam.street?eye:cam.target,nearCount=Math.round(activity.trafficTarget*.6);spawnAmbient(nearCount,[f[0],f[2],0,700,false]);spawnAmbient(activity.trafficTarget-activity.list.length,null);}
 // Half of the people start around the opening view; the rest are spread over busy streets citywide.
 const focus=cam.street?eye:cam.target;spawnWalkers(Math.round(activity.pedTarget*.6),[focus[0],focus[2],0,380,false]);spawnWalkers(activity.pedTarget-walkerCount(),null);
 buildPanel();
 setInterval(()=>{if(!document.hidden){adjustTraffic();adjustWalkers();syncCounters();}},1000);
 if(window.city)window.city.activity={
  state:()=>({traffic:activity.traffic,pedestrians:activity.pedestrians,mode:activity.mode,trafficTarget:activity.trafficTarget,pedTarget:activity.pedTarget,vehicles:activity.list.length,people:walkerCount(),busStops:activity.stops.map(({road,...s})=>({...s,road:road.index}))}),
  vehicles:()=>activity.list.map(v=>({id:v.id,kind:v.kind,model:v.model,road:v.road.index,direction:v.sign,progress:v.t,speed:v.velocity})),
  pedestrians:()=>activity.walkers.map(p=>{const [x,z]=walkerPoint(p);return {id:p.id,x,z,state:p.state,members:p.members};}),
  setTraffic:n=>{activity.trafficTarget=Math.max(0,Math.min(800,n|0));syncPanel();},setPedestrians:n=>{activity.pedTarget=Math.max(0,Math.min(600,n|0));syncPanel();},setMode:setTrafficMode
 };
}
function buildPanel(){
 const css=document.createElement('style');
 css.textContent='#activityPanel{position:absolute;right:17px;top:118px;width:268px;max-height:max(260px,calc(100vh - 380px));overflow:auto;padding:12px 14px;border-radius:14px;background:rgba(16,32,28,.86);border:1px solid rgba(255,255,255,.16);-webkit-backdrop-filter:blur(14px);backdrop-filter:blur(14px);box-shadow:0 10px 30px rgba(0,0,0,.3);z-index:4;font-size:12px;color:#e9f0ec}'+
 '#activityPanel[hidden]{display:none}#activityPanel h3{margin:0 0 8px;font-size:11px;letter-spacing:.14em;text-transform:uppercase;color:#a9c3b8}'+
 '#activityPanel .ap-stats{display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-bottom:10px}#activityPanel .ap-stat{display:flex;align-items:center;gap:7px;padding:7px 8px;border-radius:10px;background:rgba(255,255,255,.06)}'+
 '#activityPanel .ap-stat svg{width:18px;height:18px;fill:none;stroke:#bfe7d6;stroke-width:1.9;stroke-linecap:round;stroke-linejoin:round}#activityPanel .ap-stat b{font-size:16px;display:block;line-height:1}#activityPanel .ap-stat small{color:#a9c3b8;font-size:10px}'+
 '#activityPanel label.ap-row{display:grid;grid-template-columns:1fr auto;gap:2px 8px;margin:7px 0;align-items:center}#activityPanel label.ap-row input{grid-column:1/3;width:100%}#activityPanel output{color:#cfe8dc;font-variant-numeric:tabular-nums}'+
 '#activityPanel .ap-seg{display:flex;gap:3px;margin:4px 0 8px}#activityPanel .ap-seg button{flex:1;padding:5px 0;border-radius:7px;font-size:11px;border:1px solid rgba(255,255,255,.14);background:rgba(255,255,255,.05);color:#e9f0ec;cursor:pointer}#activityPanel .ap-seg button[aria-pressed=true]{background:#cee6cf;color:#173525;border-color:#cee6cf}'+
 '#activityPanel .ap-toggles{display:grid;grid-template-columns:1fr 1fr 1fr;gap:4px;margin:8px 0}#activityPanel .ap-toggles label{display:flex;gap:5px;align-items:center;cursor:pointer}'+
 '#activityPanel .ap-chips{display:flex;flex-wrap:wrap;gap:4px}#activityPanel .ap-chips label{display:flex;align-items:center;gap:5px;padding:3px 8px;border-radius:999px;border:1px solid rgba(255,255,255,.16);cursor:pointer;font-size:11px}#activityPanel .ap-chips input{display:none}#activityPanel .ap-chips label:has(input:not(:checked)){opacity:.42}#activityPanel .ap-chips i{width:8px;height:8px;border-radius:50%;display:inline-block}'+
 '#activityPanel .ap-pause{width:100%;padding:7px;border-radius:8px;margin:2px 0 4px;cursor:pointer}#activityPanel .ap-sub{margin-top:10px;font-size:10.5px;letter-spacing:.1em;text-transform:uppercase;color:#a9c3b8}'+
 'body.activity-open #focusPanel{right:298px}@media(max-width:900px){#activityPanel{top:auto;bottom:70px;right:8px;max-height:45vh}body.activity-open #focusPanel{right:17px}}';
 document.head.appendChild(css);
 const svg=k=>'<svg viewBox="0 0 24 24">'+activityIcons[k]+'</svg>';
 const groupColor={emergency:'#ef4444',education:'#8b5cf6',power:'#eab308',transport:'#06b6d4',places:'#22c55e',traffic:'#10b981'};
 const p=document.createElement('section');p.id='activityPanel';p.setAttribute('aria-label','City activity');
 p.innerHTML='<h3>City activity</h3><div class="ap-stats"><div class="ap-stat">'+svg('car')+'<div><b id="apVehicles">0</b><small>vehicles</small></div></div><div class="ap-stat">'+svg('walk')+'<div><b id="apPeople">0</b><small>pedestrians</small></div></div></div>'+
 '<div class="ap-sub">Traffic</div><div class="ap-seg" id="apMode">'+Object.keys(trafficModes).map(m=>'<button data-mode="'+m+'">'+(m==='rush'?'Rush hour':m[0].toUpperCase()+m.slice(1))+'</button>').join('')+'</div>'+
 '<label class="ap-row">Ambient vehicles <output id="apTrafficOut"></output><input id="apTraffic" type="range" min="0" max="700" step="10"></label>'+
 '<label class="ap-row">Pedestrians <output id="apPedOut"></output><input id="apPed" type="range" min="0" max="500" step="5"></label>'+
 '<label class="ap-row">Simulation speed <output id="apSpeedOut"></output><input id="apSpeed" type="range" min="0.25" max="4" step="0.25"></label>'+
 '<button class="ap-pause" id="apPause"></button>'+
 '<div class="ap-toggles"><label><input type="checkbox" id="apShowTraffic">Traffic</label><label><input type="checkbox" id="apShowPeople">People</label><label><input type="checkbox" id="apShowMarkers">Markers</label></div>'+
 '<div class="ap-sub">Graphics</div><div class="ap-seg" id="apQuality"><button data-q="low">Low</button><button data-q="medium">Medium</button><button data-q="high">High</button></div>'+
 '<div class="ap-sub">Locations</div><div class="ap-chips">'+Object.entries(markerGroups).map(([k,v])=>'<label><input type="checkbox" data-group="'+k+'" checked><i style="background:'+groupColor[k]+'"></i>'+v+'</label>').join('')+'</div>';
 document.body.appendChild(p);document.body.classList.add('activity-open');
 const $=id=>document.getElementById(id);
 const tools=document.querySelector('.tools');
 if(tools){const b=document.createElement('button');b.id='activityToggle';b.textContent='City activity';b.setAttribute('aria-pressed','true');b.onclick=()=>{p.hidden=!p.hidden;b.setAttribute('aria-pressed',String(!p.hidden));document.body.classList.toggle('activity-open',!p.hidden);};tools.insertBefore(b,tools.children[1]||null);}
 $('apMode').onclick=e=>{const m=e.target.closest('button')?.dataset.mode;if(m)setTrafficMode(m);};
 $('apTraffic').oninput=e=>{activity.trafficTarget=+e.target.value;activity.mode=Object.entries(trafficModes).find(([,n])=>n===activity.trafficTarget)?.[0]||'custom';syncPanel();};
 $('apPed').oninput=e=>{activity.pedTarget=+e.target.value;syncPanel();};
 $('apSpeed').oninput=e=>{$('speed').value=e.target.value;syncPanel();if(typeof syncSimSpeed==='function')syncSimSpeed();};
 $('apPause').onclick=()=>{$('pause').click();syncPanel();};
 $('apShowTraffic').onchange=e=>{activity.traffic=e.target.checked;if(!activity.traffic)removeAmbient(activity.list.length);else adjustTraffic();updateCars(0,0);renderer?.dynamic?.();syncCounters();};
 $('apShowPeople').onchange=e=>{activity.pedestrians=e.target.checked;updateCars(0,0);renderer?.dynamic?.();syncCounters();};
 $('apShowMarkers').onchange=e=>{if(e.target.checked!==showLabels)$('labelToggle').click();};
 $('apQuality').onclick=e=>{const q=e.target.closest('button')?.dataset.q;if(!q)return;const sel=$('quality');sel.value=q;sel.onchange({target:sel});syncPanel();};
 for(const c of p.querySelectorAll('.ap-chips input'))c.onchange=()=>setMarkerFilter(c.dataset.group,c.checked);
 $('labelToggle').addEventListener('click',()=>setTimeout(syncPanel));$('pause').addEventListener('click',()=>setTimeout(syncPanel));
 $('quality').addEventListener('change',()=>setTimeout(syncPanel));
 syncPanel();syncCounters();
}
function syncPanel(){
 const $=id=>document.getElementById(id);if(!$('activityPanel'))return;
 for(const b of $('apMode').children)b.setAttribute('aria-pressed',String(b.dataset.mode===activity.mode));
 $('apTraffic').value=activity.trafficTarget;$('apTrafficOut').textContent=activity.traffic?activity.trafficTarget:'off';
 $('apPed').value=activity.pedTarget;$('apPedOut').textContent=activity.pedestrians?activity.pedTarget:'off';
 $('apSpeed').value=$('speed').value;$('apSpeedOut').textContent='×'+(+$('speed').value).toFixed(2).replace(/0$/,'');
 $('apPause').textContent=paused?'▶ Resume simulation':'❚❚ Pause simulation';
 $('apShowTraffic').checked=activity.traffic;$('apShowPeople').checked=activity.pedestrians;$('apShowMarkers').checked=showLabels;
 for(const b of $('apQuality').children)b.setAttribute('aria-pressed',String(b.dataset.q===env.quality||(b.dataset.q==='high'&&env.quality==='ultra')));
}
function syncCounters(){
 const $=id=>document.getElementById(id);if(!$('apVehicles'))return;
 const fleet=activity.traffic?cars.filter(v=>!v.stored).length+activity.list.length:0;
 $('apVehicles').textContent=fleet;$('apPeople').textContent=activity.pedestrians?walkerCount():0;
 const t=$('traffic');if(t)t.textContent=fleet.toLocaleString();
}
