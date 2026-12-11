// Headless regression tests of the shipped generation, navigation and simulation code.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const read=name=>fs.readFileSync(path.join(__dirname,name),'utf8');
const html=read('index.html');
const src=[...html.matchAll(/<script(?: src="([^"]+)")?>([\s\S]*?)<\/script>/g)].map(m=>m[1]?read(m[1]):m[2]).join('\n');
const el=()=>({style:{},classList:{toggle(){},add(){},remove(){}},appendChild(){},addEventListener(){},insertBefore(){},setAttribute(){},getContext:()=>ctx,value:'1'});
let count=0,paths=[],points=[],capture=false;
const ctx=new Proxy({globalAlpha:1,createLinearGradient(){return {addColorStop(){}}},beginPath(){points=[]},moveTo(x,y){points.push([x,y])},lineTo(x,y){points.push([x,y])},fill(){count++;if(capture&&points.length>=3)paths.push([this.fillStyle,this.globalAlpha,points])}},{get:(a,k)=>k in a?a[k]:()=>{}});
const elements=new Map(),document={createElement:el,body:el(),querySelector:el,querySelectorAll:()=>[],getElementById(k){if(!elements.has(k))elements.set(k,el());return elements.get(k)}};
const fingerprint=value=>require('node:crypto').createHash('sha256').update(JSON.stringify(value)).digest('hex');
const tests=`
if(typeof residentialSites!=='undefined'){
assert(newPlaces.arcadewalk && newPlaces.parterre,'Both public-space viewpoints exist');
assert(parks.filter(p=>p.neighborhood).length>=4,'Neighborhood garden coverage');
const snapshot={roads:roads.map(r=>[r.index,r.a,r.b,r.w,!!r.major,r.oneWay||0,r.kind||'',r.y1||0,r.y2||0]),junctions:junctions.map(j=>[j.id,j.x,j.z]),facilities,powerZones};
assert.equal(fingerprint(snapshot),'bc5212a4d257e02989a7c6ddcb53e7bb88b8bdfc1dc81fea51e3a7279ee6bdf6','V14 research network fingerprint');
const control=window.city.environment,original=control.state();
const networkBefore=fingerprint(window.city.getState()),fleetBefore=fingerprint(window.city.getFleet());
for(const quality of ['low','medium','high','ultra']){
 document.getElementById('quality').onchange({target:{value:quality}});
 assert.equal(env.quality,quality);camera();renderer.render();
 assert.equal(fingerprint(window.city.getState()),networkBefore);assert.equal(fingerprint(window.city.getFleet()),fleetBefore);
}
document.getElementById('quality').onchange({target:{value:'medium'}});
const viewBefore=JSON.stringify(cam);document.getElementById('benchmark17').onclick();
for(let i=0;i<405;i++)sampleGraphics(16+i%3);
assert.equal(graphicsRun,null);assert.equal(window.__cityBenchmark.length,3);
assert.equal(JSON.stringify(cam),viewBefore);assert.deepEqual(control.state(),original);
assert.equal(fingerprint(window.city.getFleet()),fleetBefore);
console.log('Four presentation presets and benchmark state restoration passed.');

assert.equal(soundscape.ctx,null,'Audio starts muted');
control.configure({hour:23.99,seconds:0,playing:true,rate:3600,mode:'live',weather:'clear'});
stepClimate(.02);assert(climateState.hour<.02,'Clock crosses midnight');
selectWeather('rain',10);stepClimate(5);assert(Math.abs(climateState.weather.rain-.5)<1e-8);
const middle=control.state(),middleSky=air.sky;stepClimate(5);assert.equal(climateState.weather.rain,1);
control.configure(middle);assert.equal(air.sky,middleSky);assert(Math.abs(climateState.weather.rain-.5)<1e-8);
control.configure({mode:'fixed'});const before=env.clock;stepClimate(30);assert.equal(env.clock,before);
control.setEffects([{id:'substation-test',type:'outage',x:10,z:12,radius:20,start:3,end:8}]);
control.seek(6,22);assert(darkAt(10,12));control.seek(8,22);assert(!darkAt(10,12));
control.upsert({id:'substation-test',end:12});assert(darkAt(10,12));
assert.throws(()=>control.upsert({id:'bad',type:'bogus'}));assert.equal(control.state().events.length,1);
control.remove('substation-test');assert(!darkAt(10,12));control.reset();
const park=life.park;assert(park&&life.pond.length>0&&life.puddles.length>0);
assert(life.zones.some(z=>z.role==='builder')&&life.zones.some(z=>z.role==='passenger'));
for(const z of life.zones.filter(z=>z.len>0)){
 const steps=Math.ceil(z.len)+1;
 for(let i=0;i<=steps;i++){const f=i/steps;assert(!occupiedSite(z.a[0]+(z.b[0]-z.a[0])*f,z.a[1]+(z.b[1]-z.a[1])*f),'Invalid walkway');}
}
cam.street=true;cam.pos=[park.x,2,park.z];camera();
control.configure({hour:9,seconds:25,seed:7,mode:'fixed',weather:'clear',playing:false});
const live=JSON.stringify(ambientShapes());assert(live.length>100);
control.seek(27,9);control.seek(25,9);assert.equal(JSON.stringify(ambientShapes()),live);
control.configure({mode:'off'});assert.equal(ambientShapes().length,0);
control.configure(original);assert.deepEqual(control.state(),original);
assert.equal(window.city.getState().junctions.length,6);
console.log('Clock rollover, weather interpolation, replay, event lifecycle, muted startup and '+life.zones.length+' activity zones passed.');
const fleet=window.city.getFleet();assert.equal(new Set(fleet.map(v=>v.id)).size,40);
for(const name of ['city taxi','motorcycle rickshaw','sedan','SUV','hatchback','motorcycle','rickshaw','city bus','delivery van','truck','ambulance','police','fire engine'])assert(fleet.some(v=>v.model===name),name);
assert.equal(fleet.filter(v=>v.service).length,18);
for(const [model,count] of [['ambulance',2],['fire engine',2],['police',2],['city bus',3]])assert.equal(fleet.filter(v=>v.model===model).length,count*2);
assert.equal(fleet.length,40);
for(const [kind,model,count] of fleetGroups)assert.equal(fleet.filter(v=>v.kind===kind&&v.model===model).length,count*2);
const boards=signs.filter(s=>s.urdu);
for(const name of ['Minar-e-Pakistan','Lahore Fort','Badshahi Mosque','Bazaar Chowk',...residentialSites.map(s=>s.name),...facilities.filter(f=>f.access).map(f=>f.name)])
 assert.equal(boards.filter(s=>s.label===name).length,2,name);
assert(districtBoards.length>100);
for(const east of [true,false])for(const south of [true,false])
 assert(districtBoards.filter(b=>(b.x>0)===east&&(b.z>0)===south).length>=20);
console.log('Roadside place boards:',districtBoards.length,'covering',new Set(districtBoards.map(b=>b.name)).size,'destinations');
const infill=footprints.filter(b=>b.parts);
for(const b of infill)for(const part of b.parts){
 assert(part.h>part.base&&part.w>0&&part.d>0);
 assert(Math.abs(part.u)+part.w*.5<=b.w*.5+.01&&Math.abs(part.v)+part.d*.5<=b.d*.5+.01,'Mass escaped buildable envelope');
}
assert(boundedParcels.length>1000);assert(boundedParcels.some(p=>p.cell.length>=5));
for(const parcel of boundedParcels){assert(parcel.cell.length>=3&&parcel.cell.flat().every(Number.isFinite));}
const villa=infill.find(b=>b.style==='garden villa'),wing=villa.parts[0];
const position=(u,v)=>[villa.x+u*Math.cos(villa.rot)+v*Math.sin(villa.rot),villa.z-u*Math.sin(villa.rot)+v*Math.cos(villa.rot)];
const inside=position(wing.u,wing.v),court=position(0,villa.d*.32);
assert.equal(solidAt(inside[0],2,inside[1]),villa);assert(!solidAt(court[0],2,court[1]),'Courtyard should be open');
for(const style of ['garden villa','courtyard haveli','shop house']){preset(style);camera();assert(eye.every(Number.isFinite));}
cam.street=true;cam.pos=[inside[0],2,inside[1]];camera();const near=closeFacades();assert(near.length>0&&near===closeFacades());
cam.pos[1]=2000;camera();assert.equal(closeFacades().length,0);
console.log('Infill buildings / bounded parcels / base shapes:',infill.length,boundedParcels.length,shapes.length);
for(const v of cars.filter((v,i,list)=>list.findIndex(w=>w.model===v.model)===i)){
 const parts=[];drawStreetVehicle(parts,v,0,0,0,.3,true);
 assert(parts.every(p=>[p.x,p.y,p.z,p.w,p.h,p.d].every(Number.isFinite)&&p.w>0&&p.h>0&&p.d>0));
 const wheels=parts.filter(p=>p.profile==='tire').length;
 assert.equal(wheels,v.kind==='bike'?2:v.kind==='rickshaw'?3:v.kind==='truck'?6:4,v.model);
}
console.log('Research network digest, fleet identities, parcel containment, courtyard access and detail cache passed.');

assert.equal(residentialSites.length,5);
const apartments=footprints.filter(f=>f.type==='apartment');
assert.equal(apartments.length,20);assert.equal(apartments.filter(f=>f.floors>=12).length,8);
const seen=new Set([key(-520,-100)]),stack=[...seen];
while(stack.length){const n=stack.pop();for(const {r,s} of nodes.get(n)||[]){if(r.w<8)continue;const t=s===1?r.b:r.a;if(!seen.has(t)){seen.add(t);stack.push(t);}}}
for(const site of residentialSites)assert(seen.has(key(...site.drop)),site.name);
for(const f of facilities)if(f.access)assert(seen.has(key(...f.access.gate)),f.id);
for(const a of apartments){
 for(const r of roads){const dx=r.x2-r.x1,dz=r.z2-r.z1,t=Math.min(1,Math.max(0,((a.x-r.x1)*dx+(a.z-r.z1)*dz)/r.len**2));
 assert(Math.hypot(r.x1+t*dx-a.x,r.z1+t*dz-a.z)>Math.hypot(a.w,a.d)/2+r.w/2,'Road clearance');}
}
assert.equal(cars.length,40);assert.equal(facilities.length,18);assert.equal(junctions.length,6);

for(const r of roads.filter(r=>r.quarter==='freight'||r.kind?.startsWith('parking')))assert(seen.has(r.a)||seen.has(r.b),'Disconnected freight or parking road');
for(const id of ['freight','exchange','wetland','construction','villa','mall'])assert(newPlaces[id],id);
assert.equal(roads.filter(r=>r.kind==='parkingBay').length,7);
assert.equal(new Set(cars.map(v=>v.kind)).size,6);
const elapsed=[];for(let i=0;i<650;i++){const start=performance.now();trafficStep(.1);if(i>=50)elapsed.push(performance.now()-start);}
elapsed.sort((a,b)=>a-b);console.log('Traffic logic in milliseconds, median / p95',elapsed[300].toFixed(2),elapsed[570].toFixed(2));
assert(cars.every(v=>Number.isFinite(curveAt(v).p[1])&&v.t>=0));
const bay=roads.find(r=>r.kind==='parkingBay'),car=cars.find(v=>v.kind==='car');
const backup=cars.splice(0);cars.push(car);Object.assign(car,{road:bay,sign:1,t:.9,stored:false,turn:null,prev:null});
trafficStep(.1);assert(car.departAt>movement.tick&&car.velocity===0);
for(let i=0;i<450&&car.road===bay;i++)trafficStep(.1);assert(car.road!==bay,'Parked car must exit the bay');
cars.splice(0,cars.length,...backup);
for(const name of ['aerial','exchange','freight','wetland','squarewalk','terracewalk','skyline']){preset(name);camera();assert(eye.every(Number.isFinite));}
const tower=footprints.find(f=>f.h>=95&&f.type==='office');
assert(solidAt(tower.x,2,tower.z));assert(!solidAt(tower.x,tower.h+3,tower.z));
for(const stage of Object.keys(sunStages))for(const weather of Object.keys(weatherKinds)){changeLight(stage,weather);assert(air.direct>0&&air.range>0);}
setExplorer(true);renderPlan();setExplorer(false);
console.log(buildCount+' buildings, '+roadCount+' road segments, '+treeCount+' trees.');
}

{
 const toggle=document.getElementById('worksToggle'), closed=marketWorks.road;
 assert(closed && !marketWorks.closed);
 toggle.onclick();assert(marketWorks.closed);
 const markers=[];drawMarketBarriers((...p)=>markers.push(p));assert.equal(markers.length,18);
 for(const endpoint of [closed.a,closed.b]){
  const approach=nodes.get(endpoint).find(e=>e.r!==closed && !e.r.oneWay && e.r.w>=8);
  assert(approach);
  const driver={...cars[0],road:approach.r,sign:-approach.s,t:.9999,lane:0,laneBlend:0,stored:false,velocity:3,turn:{r:closed,s:endpoint===closed.a?1:-1}};
  for(let i=0;i<20;i++)assert.notEqual(pickTurn(driver)?.r,closed);
  const saved=cars.splice(0,cars.length,driver);
  trafficStep(.1);
  assert.notEqual(driver.road,closed);assert.notEqual(driver.turn?.r,closed);
  cars.splice(0,cars.length,...saved);
 }
 toggle.onclick();assert(!marketWorks.closed);
 const after=[];drawMarketBarriers((...p)=>after.push(p));assert.equal(after.length,0);
 const incoming=nodes.get(closed.a).find(e=>e.r!==closed && !e.r.oneWay && e.r.w>=8);
 const driver={road:incoming.r,sign:-incoming.s,kind:'car'};
 assert(Array.from({length:1000},()=>pickTurn(driver)?.r).includes(closed),'Reopened road accepts traffic');
 console.log('Market road closure, queued turns, barriers and reopening passed.');
}
const h=highStreet;
console.log('Length',h.walk.reduce((n,p,i)=>i?n+Math.hypot(p[0]-h.walk[i-1][0],p[1]-h.walk[i-1][1]):0,0));
const obstacles=shapes.filter(o=>o.k==='c'&&o.col==='#8a6944');
let worst=Infinity,loc;
for(let i=1;i<h.walk.length;i++)for(let j=0;j<=30;j++){
 const a=h.walk[i-1],b=h.walk[i],t=j/30,x=a[0]+(b[0]-a[0])*t,z=a[1]+(b[1]-a[1])*t;
 for(const o of obstacles){const d=Math.hypot(x-o.x,z-o.z);if(d<worst){worst=d;loc=[i,j,o.x,o.z]}}
 for(const f of footprints.filter(f=>f.h)){
 let dx=x-f.x,dz=z-f.z,c=Math.cos(f.rot||0),s=Math.sin(f.rot||0);
 assert(!(Math.abs(dx*c-dz*s)<f.w/2+.28&&Math.abs(dx*s+dz*c)<f.d/2+.28),'Building intrusion '+i);
 }
}
console.log('Tree clearance',worst,loc);
const oldCars=cars.splice(0);const r=roads.find(r=>r.w===25&&Math.hypot(r.x1-h.roadCenter[0],r.z1-h.roadCenter[1])<50&&Math.hypot(r.x2-h.roadCenter[0],r.z2-h.roadCenter[1])<50);
assert(r);const dx=r.x2-r.x1,dz=r.z2-r.z1;
const f=Math.max(0,Math.min(1,((h.roadCenter[0]-r.x1)*dx+(h.roadCenter[1]-r.z1)*dz)/r.len**2));
cars.push({road:r,sign:1,t:f,speed:8,kind:'car',color:'#fff'});if(!crossingOccupied()){cars.length=0;cars.push({road:{x1:h.roadCenter[0],z1:h.roadCenter[1],x2:h.roadCenter[0]+1,z2:h.roadCenter[1]},sign:1,t:0});}
h.phase='clear';h.elapsed=4;updateWalkers(.1);assert.equal(h.phase,'clear');cars.length=0;updateWalkers(.1);assert.equal(h.phase,'walk');
let completed=[false,false,false],started=[false,false,false],crossed=false;
for(let i=0;i<2000;i++){movingShapes.length=0;updateWalkers(.1);
 h.people.forEach((p,j)=>{if(p.offset>0)started[j]=true;if(p.i===p.points.length-1)completed[j]=true;
 if(crossingLeg(p.points[p.i],p.points[p.i+p.step],h)&&p.offset>0){assert.equal(h.phase,'walk');crossed=true;}});
 const p=h.at(0,-14);assert.equal(stopAtCrossing(...p,Math.sin(h.angle),Math.cos(h.angle)),h.phase!=='traffic');
}
{
const siteCounts=junctions.map(j=>signalHeads.filter(head=>head.j===j).length);
console.log('Signal heads per research junction',siteCounts,'active sites',new Set(signalHeads.map(h=>h.j)).size);
assert(siteCounts.every(n=>n===4));
assert.deepEqual([0,18,21,23,41,44,46].map(signalPhaseAt),['NS','NS_Y','ALL_RED','EW','EW_Y','ALL_RED','NS']);
const head=signalHeads.find(h=>h.j===junctions[0]&&h.road.len>30);
const road=head.road, entry=approachesByRoad.get(road.index*2+Number(head.side===1)).find(e=>e.head===head);
const limit=entry.distance-bodyLengths.bus/2-.35;
assert(limit>8);
const makeDriver=(kind,pos)=>({...oldCars[0],kind,road,sign:head.side,lane:0,laneBlend:0,t:pos/road.len,speed:14,velocity:14,
 turn:null,prev:null,stored:false,signalPass:null,claim:null,cooldown:Infinity});
const leadBus=makeDriver('bus',limit-5), tailCar=makeDriver('car',Math.max(0,limit-16));
cars.splice(0,cars.length,leadBus,tailCar);movement.locks.clear();head.j.mode='manual';head.j.phase=head.axis==='NS'?'EW':'NS';
for(let i=0;i<65;i++){
 trafficStep(.1);assert.equal(leadBus.road,road);assert(leadBus.t*road.len<=limit+.0001);
 assert((leadBus.t-tailCar.t)*road.len>=bodyLengths.bus/2+bodyLengths.car/2-.001);
}
assert(Math.abs(leadBus.t*road.len-limit)<.01);assert.equal(leadBus.velocity,0);
head.j.phase=head.axis;for(let i=0;i<18;i++)trafficStep(.1);
assert(leadBus.road!==road||leadBus.t*road.len>limit+1);assert(tailCar.velocity>0);
const amber=makeDriver('bus',limit-1);head.j.phase=head.axis+'_Y';
assert.equal(signalGap(amber,.1),Infinity);head.j.phase='ALL_RED';assert.equal(signalGap(amber,.1),Infinity);
const waiting=makeDriver('bus',limit);waiting.velocity=0;head.dark=true;
for(let i=0;i<9;i++)assert(signalGap(waiting,.1)<.001);
signalGap(waiting,.1);assert.equal(signalGap(waiting,.1),Infinity);head.dark=false;
assert(signalHeads.every(h=>h.road.kind!=='underpass'));
// A green approach waits while cross traffic is still clearing the box, but only briefly.
waiting.signalPass=null;head.j.phase=head.axis;updateSignalClearance([],movement.tick);
head.j[head.axis==='NS'?'busyEW':'busyNS']=1;assert(signalGap(waiting,.1)<.001);
head.j.phaseAt=movement.tick-signalClearHold-1;assert.equal(signalGap(waiting,.1),Infinity);
updateSignalClearance([],movement.tick);assert.equal(head.j.busyNS+head.j.busyEW,0);
// Every leg that ends at a signalised junction, skewed or diagonal, is signalled.
for(const j of signalSites)for(const r of [...streetsNear(j.x,j.z,30)]){
 if(r.w<8||(r.kind&&r.kind!=='service')||r.bridge||r.len<12)continue;
 const da=Math.hypot(r.x1-j.x,r.z1-j.z),db=Math.hypot(r.x2-j.x,r.z2-j.z),s=db<da?1:-1;
 if(Math.min(da,db)>8||(r.oneWay&&r.oneWay!==s))continue;
 assert(approachesByRoad.get(r.index*2+Number(s===1))?.some(e=>e.head.j===j),'unsignalled leg '+r.index+' at '+j.id);
}
// Lit lamps are emissive so signals read at night.
movingShapes.length=0;drawSignals();
assert(movingShapes.filter(o=>['#ff482e','#ffc346','#3ae478'].includes(o.col)).every(o=>o.emits));movingShapes.length=0;
console.log('Bus stop line, queued car, green release, amber clearance and dark-signal dwell passed.');
}
console.log('Pedestrian arrivals',completed);assert(completed.every(Boolean)&&crossed);

`;
const run=(win,code)=>new Function('document','window','location','requestAnimationFrame','innerWidth','innerHeight','assert','fingerprint',src+code)(document,win,{search:'?preview'},()=>{},900,576,assert,fingerprint);
run({addEventListener(){},devicePixelRatio:1},tests);
const osm={elements:[{tags:{highway:'primary'},geometry:[{lat:31.577,lon:74.320},{lat:31.577,lon:74.328}]},{tags:{building:'yes'},geometry:[{lat:31.576,lon:74.323},{lat:31.576,lon:74.3232},{lat:31.5762,lon:74.3232},{lat:31.5762,lon:74.323},{lat:31.576,lon:74.323}]}]};
run({addEventListener(){},devicePixelRatio:1,__OSM__:osm},"assert(roads.length&&footprints.length);preset('city');camera();renderer.render();console.log('OSM fixture passed');");
// Every local script that index.html loads must be served by server.mjs (it only serves a fixed list of files).
{const server=read('server.mjs'),served=new Set([...server.matchAll(/'([a-z]+)'/g)].map(m=>m[1]));
 for(const m of html.matchAll(/<script src="([a-z]+)\.js"><\/script>/g))assert.ok(served.has(m[1]),'server.mjs does not serve '+m[1]+'.js');}
console.log('Lahore city regression checks passed.');
