// Static furnishings and environmental actors never write to the operational road graph.
const life={treeGroups:[],seats:[],zones:[],pond:[],puddles:[],cacheKey:'',cache:[],park:null,blockers:new Map()};
function occupiedSite(x,z){
 if(solidAt(x,1.1,z))return true;
 for(const r of streetsNear(x,z,2))if(!r.y1&&!r.y2&&distanceToEdge(x,z,[r.x1,r.z1],[r.x2,r.z2])<r.w*.5+.45)return true;
 for(const s of waterSegments)if(Math.abs(x-(s.a[0]+s.b[0])/2)<s.w+25&&distanceToEdge(x,z,s.a,s.b)<s.w/2+.8)return true;
 const list=life.blockers.get(Math.floor(x/12)+','+Math.floor(z/12))||[];
 return list.some(o=>{const dx=x-o.x,dz=z-o.z,c=Math.cos(o.rot||0),s=Math.sin(o.rot||0);return Math.abs(dx*c-dz*s)<o.hw+.23&&Math.abs(dx*s+dz*c)<o.hd+.23;});
}
function zone(kind,a,b,role,n,y=0){
 const len=Math.hypot(a[0]-b[0],a[1]-b[1]);
 for(let i=0;i<=Math.ceil(len)+1;i++){const f=i/(Math.ceil(len)+1);if(occupiedSite(a[0]+(b[0]-a[0])*f,a[1]+(b[1]-a[1])*f))return false;}
 life.zones.push({kind,a,b,role,n,y,len});return true;
}
function addFieldDetail(a,b,c,d,i,j){
 const stripes=3+Math.floor(stable(i+6,j)*5);
 const mix=(p,q,t)=>p.map((v,k)=>v+(q[k]-v)*t);
 for(let k=0;k<stripes;k++){
  const t=(k+.18)/stripes,end=t+.24/stripes;
  const l=mix(a,d,t),r=mix(b,c,t),e=mix(a,d,end),f=mix(b,c,end);
  for(const p of [l,r,e,f])p[1]+=.05;
  const col=ruralColors[(Math.abs(i*3+j+k)%ruralColors.length)];
  face3(l,e,f,col);face3(l,f,r,col);
 }
 if((i+2*j)%9===0){
  const p=a.map((v,k)=>(v+b[k])/2);line(world,a[0],a[2],p[0],p[2]+1.7,2.7,.15,'#83826b',.06);
  line(world,p[0],p[2]+1.7,b[0],b[2],1.65,.14,'#78837a',.05);
 }
}
function prepareLife(){
 if(window.__OSM__)return;
 auditTrunks();document.getElementById('trees') && (document.getElementById('trees').textContent=treeCount.toLocaleString());
 // Index obstacles between foot and shoulder height, excluding terrain and walking surfaces.
 for(const o of shapes){
  const hw=(o.w??(o.r1||o.r||0)*2)/2,hd=(o.d??(o.r1||o.r||0)*2)/2;
  if(o.y-o.h/2>1.9||o.y+o.h/2<.72||o.h<.27||Math.max(hw,hd)>26)continue;
  const rad=Math.hypot(hw,hd)+.3;
  for(let i=Math.floor((o.x-rad)/12);i<=Math.floor((o.x+rad)/12);i++)
  for(let j=Math.floor((o.z-rad)/12);j<=Math.floor((o.z+rad)/12);j++){
   const k=i+','+j;if(!life.blockers.has(k))life.blockers.set(k,[]);
   life.blockers.get(k).push({x:o.x,z:o.z,rot:o.rot,hw,hd});
  }
 }
 furnishEnvironment();teaStand();
 if(newPlaces.arcadewalk){
  const [x,z]=newPlaces.arcadewalk;
  zone('market',[x,z-6],[x,z+6],'shopper',3,.35);
 }
 const paths=parks.filter(p=>p.w>=45&&p.d>=45);
 for(const [i,p] of paths.entries()){
  const span=Math.min(p.w*.38,29);
  if(zone('park',[p.x-span,p.z-.6],[p.x+span,p.z-.6],i%2?'elder':'family',3,.59)){
   if(!life.park){
    life.park=p;const corners=[[-.32,-.30],[.30,-.30],[.33,.28],[-.31,.32]].map(([u,v])=>[p.x+u*p.w,p.z+v*p.d]);
    for(let j=0;j<4;j++){const a=corners[j],b=corners[(j+1)%4];
     if(zone('park',a,b,'runner',2,.63))line(world,...a,...b,2.15,.58,'#c7b399',.09);}
    for(const side of [-1,1]){
     const x=p.x+side*10,z=p.z+p.d*.16;
     if(!occupiedSite(x,z)){cyl(world,x,1.76,z,.10,.10,2.6,'#687a70',7);box(world,x,2.9,z,2.1,.12,.12,'#878570');}
    }
   }
   zone('park',[p.x+.8,p.z-14],[p.x+.8,p.z+14],'runner',2,.59);
  }
  for(const side of [-1,1]){
   const x=p.x+side*p.w*.23,z=p.z+p.d*.22;
   if(occupiedSite(x,z))continue;
   if(i%3===0){box(world,x,.55,z,9,.09,6,'#ae9a7e');
    for(const u of [-3,3]){cyl(world,x+u,1.99,z,.10,.10,2.9,'#7c7970',7);}
    box(world,x,3.42,z,6.25,.18,.19,'#92765f');
    for(const u of [-1.4,1.4]){for(const v of [-.27,.27])box(world,x+u+v,2.18,z,.04,2.32,.04,'#666961');box(world,x+u,1.01,z,.75,.12,.45,'#886f57');}
   }else{for(let k=-2;k<=2;k++)dome(world,x+k*.82,.64,z,.56,.54,k%2?'#84916d':'#8d9b72',4,8);}
  }
 }
 const h=highStreet;
 if(h){for(let i=1;i<h.stops.length;i++)zone('market',h.stops[i-1],h.stops[i],i%2?'shopper':'worker',2,.34);
  zone('market',h.at(-20,17),h.at(-20,19),'passenger',1,.4);
 }
 const site=newPlaces.construction;
 if(site)zone('construction',[site[0]-18,site[1]-10],[site[0]-18,site[1]+12],'builder',2,.15);
 for(const p of residentialSites){const a=p.gate,b=p.center;
  const dx=b[0]-a[0],dz=b[1]-a[1],l=Math.hypot(dx,dz);
  for(const side of [-1,1]){const x=a[0]+side*dz/l*6,z=a[1]-side*dx/l*6;zone('school',[x,z],[x+dx/l*7,z+dz/l*7],'student',2,.20);}
 }
 for(const p of terraceSites){const c=Math.cos(p.rot),s=Math.sin(p.rot);
  const at=v=>[p.p[0]+s*v+c*1.5,p.p[1]+c*v-s*1.5];zone('canal',at(-7),at(7),'walker',2,.4);
 }
 for(const [i,s] of life.seats.entries()){if(i%4===0)life.zones.push({kind:'park',role:'seated',a:[s.x,s.z],b:[s.x,s.z],rot:s.rot,n:1,len:0,y:.16});}
 for(const r of roads){if(r.kind||r.bridge||r.len<25||r.w<9||stable(r.x1,r.z1)>.07)continue;
  const dx=(r.x2-r.x1)/r.len,dz=(r.z2-r.z1)/r.len;
  life.puddles.push({x:(r.x1+r.x2)/2+dz*(r.w*.5-.8),z:(r.z1+r.z2)/2-dx*(r.w*.5-.8),rot:Math.atan2(dx,dz)});
 }
}
function ambientShapes(){
 const off=!graphics.decoration||climateState.mode==='off',q=budgets[env.quality],tick=Math.floor(env.clock*10),key=[tick,env.revision,off,climateState.seed,Math.floor(eye[0]/10),Math.floor(eye[1]/10),Math.floor(eye[2]/10),env.quality].join('/');
 if(key===life.cacheKey)return life.cache;life.cacheKey=key;
 const out=[],t=tick/10,radius=170*q.lod;
 const near=(x,z,r=radius)=>Math.hypot(x-eye[0],z-eye[2],eye[1])<r;
 if(!off)for(const [i,p] of life.zones.entries()){
  if(!near(...p.a))continue;
  const count=Math.ceil(p.n*q.lod);
  for(let j=0;j<count;j++){
   const rnd=stable(i*37+j,climateState.seed);
   if(rnd>activityAt(p.kind))continue;
   const speed=p.role==='elder'?.75:p.role==='runner'?1.9:1.14,period=p.len/speed+3.8;
   const f=(t+rnd*90)%(2*period),reverse=f>=period,u=Math.min(1,(f%period)*speed/Math.max(.01,p.len));
   const v=reverse?1-u:u,x=p.a[0]+(p.b[0]-p.a[0])*v,z=p.a[1]+(p.b[1]-p.a[1])*v;
   const rot=p.rot??(Math.atan2(p.b[0]-p.a[0],p.b[1]-p.a[1])+(reverse?Math.PI:0));
   drawCitizen(out,x,p.y,z,rot,p.role==='family'&&j%2?'child':p.role,u===1?0:t*4.8,i+j);
  }
 }
 const dot=(x,y,z,w,h,d,col,rot=0,pitch=0)=>out.push({k:'b',x,y,z,w,h,d,col,rot,pitch});
 drawMarketBarriers(dot);
 if(!window.__OSM__)canalRipples(out,eye[0],eye[2],t);
 if(!off&&!window.__OSM__&&air.dark<.7)for(const [i,p] of terraceSites.entries()){
  if(!near(...p.p,360*q.lod))continue;
  for(let j=0;j<4;j++){const a=t*.14+j*.45+i,x=p.p[0]+Math.cos(a)*14,z=p.p[1]+Math.sin(a)*10,y=8+j*.85+Math.sin(a)*1.6;
   for(const side of [-1,1])dot(x+side*.23,y,z,.48,.055,.18,'#605f55',a,Math.sin(t*5+j)*.56);}
 }
 for(const p of life.puddles){if(climateState.weather.rain>.09&&near(p.x,p.z))dot(p.x,.246,p.z,.62*climateState.weather.rain,.012,2.8,'#687e81',p.rot);}
 if(highStreet&&near(...highStreet.stops[1])){
  const closed=climateState.hour<7||climateState.hour>21;
  for(const [i,u] of [607,591,575,559].entries()){const p=P(u,-127),q=P(u+1,-127),rot=Math.atan2(p[1]-q[1],q[0]-p[0]);
   if(closed&&i!==2){for(let j=0;j<9;j++)dot(p[0]+Math.sin(rot)*4.28,.49+j*.24,p[1]+Math.cos(rot)*4.28,12,.238,.14,j%2?'#858780':'#767a77',rot);}
   else if(!off&&activityAt('market')>.45)drawCitizen(out,p[0]+Math.sin(rot)*5.12,.33,p[1]+Math.cos(rot)*5.12,rot,'vendor',0,i);
  }
 }
 if(life.tea&&near(life.tea.x,life.tea.z)){
  const {x,z}=life.tea;if(!off&&activityAt('market')>.4)drawCitizen(out,x,.28,z-.76,0,'vendor',0,2);
  if(air.dark>.12&&activityAt('market')>.18&&!darkAt(x,z)){dot(x,2.79,z+.42,1.65,.075,.10,'#ffe2ac');out.at(-1).emits=true;}
 }
 if(!off&&life.park&&near(life.park.x,life.park.z)&&air.dark<.57){
  for(let i=0;i<4;i++){const x=life.park.x+3+i*.48+Math.sin(t*.35+i)*.16,z=life.park.z+Math.cos(i*5+t*.16)*.8;
   out.push({k:'d',x,y:.70,z,r:.16,h:.22,col:'#777b75',n:7});dot(x+.09,.91,z,.12,.12,.12,'#666b68');}
 }
 for(const e of liveEffects()){
  if(!near(e.x,e.z,Math.max(1900,e.radius*4)))continue;
  const x=e.x,z=e.z,y=e.y,a=e.intensity,phase=t-e.start;
  if(e.type==='fire'||e.type==='smoke')for(let i=0;i<10;i++){const f=(phase*.23+i/10)%1,r=(.7+f*2.7)*a;
   out.push({k:'d',x:x+f*f*4+Math.sin(i*7+f*2)*r,y:y+f*15*a,z:z+Math.cos(i*8)*r,r,h:r*1.4,col:e.type==='fire'&&f<.32?'#d58942':f>.65?'#99978c':'#706f66',n:8});}
  if(e.type==='closure'||e.type==='collision'){
   for(let j=-1;j<=1;j++){dot(x+j*2.2,y+.65,z,2,.56,.4,'#bc8057');dot(x+j*2.2,y+.72,z+.22,.68,.25,.05,'#d5d0bd');}
   if(e.type==='collision'){dot(x+2,y+.68,z+4,1.9,1.2,3.5,'#8b7060',.6,.13);dot(x+2,y+1.45,z+4,1.52,.55,1.5,'#666f72',.6,.13);}
  }
  if(e.type==='warning'||e.type==='siren'){dot(x,y+1.6,z,.4,.4,.4,Math.floor(phase*4)%2?'#e76c5a':'#7599ca');out.at(-1).emits=true;}
  if(e.type==='area')for(let i=0;i<32;i++){const a=i*Math.PI/16;dot(x+Math.sin(a)*e.radius,.30,z+Math.cos(a)*e.radius,e.radius*.16,.035,.5,'#c79d59',a);}
 }
 life.cache=out;return out;
}
function furnishEnvironment(){
 if(window.__OSM__)return;
 const site=newPlaces.construction;
 if(site){
  const [x,z]=site;
  // Store materials and machinery within the fenced yard, clear of its access road.
  for(const u of [-12,-6,0,6,12]){
   cyl(world,x+u,6.1,z+12,.095,.095,12.2,'#827e6e',6);
   for(let k=1;k<5;k++)box(world,x+u,2.7*k,z+12,5.95,.13,1.35,'#9a8b75');
  }
  for(let i=0;i<5;i++)for(let j=0;j<3;j++)box(world,x-14+i*.88,.47+j*.46,z-18,1.1,.42,3.2,'#af9a82');
  box(world,x+13,.42,z+18,4,.75,2.3,'#5f6158');box(world,x+13,1.3,z+18,3,1.15,2.1,'#b59656');
  box(world,x+12.2,2.15,z+18,1.1,1.05,1.6,'#687e7b');
  rampSlab([x+14,z+18,1.75],[x+16.9,z+18,4.3],.43,.42,'#bc994f');
  rampSlab([x+16.9,z+18,4.3],[x+18.4,z+18,1.05],.32,.36,'#b59350');box(world,x+18.6,.68,z+18,1.25,.8,1.15,'#837c63');
  box(world,x-4,.43,z+18,2.7,.28,1.4,'#897d67');
  cyl(world,x-4,1.34,z+18,.63,.45,1.45,'#ab9b77',12);shapes.at(-1).pitch=.7;
  for(const i of [-1,1])box(world,x-4+i*.8,.46,z+18,.36,.67,.7,'#59605c');
 }
 for(const [i,p] of terraceSites.entries()){
  const s=Math.sin(p.rot),c=Math.cos(p.rot);
  for(let j=0;j<18;j++){
   const v=(j-9)*2.3,u=p.side*(-9.4-stable(i,j)*2.6),x=p.p[0]+c*u+s*v,z=p.p[1]-s*u+c*v;
   const bank=waterSegments.some(seg=>Math.abs(x-seg.a[0])+Math.abs(z-seg.a[1])<65&&Math.abs(distanceToEdge(x,z,seg.a,seg.b)-seg.w/2)<2);
   if(!bank||solidAt(x,1,z)||[...streetsNear(x,z,2)].some(r=>distanceToEdge(x,z,[r.x1,r.z1],[r.x2,r.z2])<r.w*.5+1))continue;
   for(let k=0;k<5;k++){const h=.5+.7*stable(j,k);cyl(world,x+k*.14,h/2,z+Math.sin(k)*.25,.09,.025,h,'#818965',5);}
  }
 }
 for(const [i,p] of parks.entries()){
  if(p.w<60||p.d<50||i%3!==1)continue;
  const x=p.x-p.w*.23,z=p.z-p.d*.23;
  if([-6,0,6].some(u=>[-4,0,4].some(v=>occupiedSite(x+u,z+v))))continue;
  box(world,x,.55,z,13,.09,8,'#9caa83');
  for(const side of [-1,1]){
   box(world,x,.609,z+side*3.2,11,.012,.09,'#e1dcc4');
   box(world,x+side*5.5,.609,z,.09,.012,6.4,'#e1dcc4');
   for(const j of [-1,1])box(world,x+side*5.5,1.32,z+j*1.15,.1,1.45,.1,'#dadac6');
   box(world,x+side*5.5,2.02,z,.11,.1,2.4,'#dadac6');
  }
 }
 if(highStreet){
  const [x,z]=P(591,-112);
  for(let i=0;i<3;i++){
   const X=x+i*1.05;
   for(const s of [-1,1]){cyl(world,X,.49,z+s*.61,.32,.32,.135,'#444944',9);shapes.at(-1).pitch=Math.PI/2;shapes.at(-1).rot=Math.PI/2;}
   box(world,X,.72,z,.34,.44,1.35,'#687973');box(world,X,1.0,z-.16,.41,.12,.68,'#524d43');box(world,X,1.1,z+.52,.65,.07,.08,'#8c9085');
  }
 }
}
function canalRipples(out,x,z,t){
 if(eye[1]>125||climateState.mode==='off')return;
 for(const [i,seg] of waterSegments.entries()){
  if(Math.hypot(x-seg.a[0],z-seg.a[1])>90)continue;
  const dx=seg.b[0]-seg.a[0],dz=seg.b[1]-seg.a[1],l=Math.hypot(dx,dz),rot=Math.atan2(dx,dz);
  for(let j=0;j<5;j++){
   const f=(stable(i,j)+t*.025)%1,w=(stable(j,i+14)-.5)*(seg.w-3);
   const X=seg.a[0]+dx*f+dz/l*w,Z=seg.a[1]+dz*f-dx/l*w;
   if([...streetsNear(X,Z,2)].some(r=>r.bridge&&distanceToEdge(X,Z,[r.x1,r.z1],[r.x2,r.z2])<r.w/2+1))continue;
   out.push({k:'b',x:X,y:.083,z:Z,w:1.3+2*stable(j,i),h:.012,d:.065+.09*climateState.weather.wind,col:seasonColor('#789388',air.horizon,.18),rot});
  }
 }
}
function teaStand(){
 const h=highStreet;if(!h)return;
 // Search the market frontage for a clear recess away from both the pedestrian route and road.
 const [ox,oz]=h.stops[2];
 const clear=(x,z)=>!occupiedSite(x,z)&&h.walk.every((p,i)=>i===0||distanceToEdge(x,z,h.walk[i-1],p)>2.1);
 for(let ring=5;ring<=30&&!life.tea;ring+=2)for(let i=0;i<16&&!life.tea;i++){
  const a=i*Math.PI/8,x=ox+ring*Math.cos(a),z=oz+ring*Math.sin(a);
  if([-2,0,2].some(u=>[-1.5,0,1.5].some(v=>!clear(x+u,z+v))))continue;
  life.tea={x,z};
  const to=h.stops.reduce((p,q)=>Math.hypot(x-p[0],z-p[1])<Math.hypot(x-q[0],z-q[1])?p:q);
  if(Array.from({length:9},(_,j)=>occupiedSite(x+(to[0]-x)*j/8,z+(to[1]-z)*j/8)).every(v=>!v))line(world,x,z,...to,1.85,.16,'#bfae93',.14);
  box(world,x,.14,z,4.6,.28,3.5,'#b7a487');
  box(world,x,1.02,z,3.0,1.38,.90,'#89755a');box(world,x,1.76,z,3.3,.11,1.14,'#c0bca9');
  for(const u of [-1.65,1.65])for(const v of [-.66,.80])cyl(world,x+u,1.66,z+v,.065,.065,2.88,'#797767',6);
  box(world,x,3.10,z,3.65,.16,2,'#8a6150');box(world,x,2.90,z+.97,3.67,.31,.12,'#986c54');
  signs.push({x,y:2.89,z:z+1.041,w:3.42,h:.28,rot:0,color:'#765341',label:'چائے خانہ · CHAI'});
  for(let k=0;k<4;k++)cyl(world,x-.9+k*.42,1.91,z+.09,.11,.13,.23,'#cabda5',8);
  cyl(world,x+1,2.04,z,.25,.18,.46,'#9d9d8f',10);
  zone('market',[x-1.6,z+1.38],[x+1.2,z+1.38],'delivery',1,.28);
 }
}
function auditTrunks(){
 const poles=new Map();
 for(const o of shapes){
  if(o.k!=='c'||o.h<5||!['#77705e','#77766b','#777767','#888b80'].includes(o.col))continue;
  const key=Math.floor(o.x/10)+','+Math.floor(o.z/10);
  if(!poles.has(key))poles.set(key,[]);poles.get(key).push(o);
 }
 const present=new Set(shapes),cut=new Set();let removed=0;
 for(const g of life.treeGroups){
  if(!present.has(g.parts[0]))continue;
  const {x,z}=g;
  const street=[...streetsNear(x,z,2)].some(r=>!(r.y1>2&&r.y2>2)&&r.kind!=='underpass'&&distanceToEdge(x,z,[r.x1,r.z1],[r.x2,r.z2])<r.w/2+.26);
  let wires=false;for(let i=Math.floor((x-1.8)/10);i<=Math.floor((x+1.8)/10);i++)for(let j=Math.floor((z-1.8)/10);j<=Math.floor((z+1.8)/10);j++)
   if((poles.get(i+','+j)||[]).some(p=>Math.hypot(p.x-x,p.z-z)<1.8))wires=true;
  if(street||wires||solidAt(x,1.7,z)){for(const part of g.parts)cut.add(part);removed++;}
 }
 let n=0;for(const o of shapes)if(!cut.has(o))shapes[n++]=o;shapes.length=n;
 treeCount-=removed;life.removedTrees=removed;life.treeGroups.length=0;
}
