const movement={tick:0,locks:new Map(),lanes:new Map(),byRoad:new Map(),region:null};
// Display scale: vehicles and people are drawn larger than life so they read clearly from the city camera.
// Lengths used for spacing scale with the vehicles, so queues and stop lines stay clear of each other.
const vehicleScale=2,peopleScale=2.2,spacingScale=1.5;
const baseLengths={car:4.3,bus:10,truck:9.2,van:5.3,bike:1.9,rickshaw:2.9};
const bodyLengths=Object.fromEntries(Object.entries(baseLengths).map(([k,v])=>[k,v*spacingScale]));
// Following distance uses the drawn size, so queued vehicles keep a visible gap however large they are shown.
const shownLengths=Object.fromEntries(Object.entries(baseLengths).map(([k,v])=>[k,v*Math.max(vehicleScale,spacingScale)]));
function laneKey(r,s,l){return r.index*4+(s===1?2:0)+l;}
function laneOffset(r,side,lane){
 if(r.oneWay)return 0;
 return r.w*(r.w>=20?(.13+.23*lane):.25)*side;
}
function roadSample(r,side,t,lane){
 const dx=(r.x2-r.x1)/r.len,dz=(r.z2-r.z1)/r.len,f=side===1?t:1-t,o=laneOffset(r,side,lane);
 return [r.x1+dx*r.len*f+dz*o,(r.y1||0)+((r.y2||0)-(r.y1||0))*f,r.z1+dz*r.len*f-dx*o];
}
function useLane(v){
 const k=laneKey(v.road,v.sign,v.lane);if(!movement.lanes.has(k))movement.lanes.set(k,[]);
 movement.lanes.get(k).push(v);
}
function available(r,side,lane,pos,own,gap){
 return !(movement.lanes.get(laneKey(r,side,lane))||[]).some(o=>o!==own&&!o.stored&&o.lane===lane&&o.road===r&&o.sign===side&&Math.abs(o.t*r.len-pos)<gap+bodyLengths[o.kind]/2);
}
function pickTurn(v){
 // An emergency unit on an approved mission follows its route (response.js).
 if(v.mission&&typeof missionTurn==='function'){const m=missionTurn(v);if(m)return m;}
 const r=v.road,k=v.sign===1?r.b:r.a,opts=(nodes.get(k)||[]).filter(e=>e.r!==r&&(!marketWorks.closed||e.r!==marketWorks.road)&&!(typeof responseClosed==='function'&&responseClosed(e.r,v))&&e.r.w>=8&&(e.r.kind!=='parkingBay'||(!e.r.parkedBy&&v.kind==='car')));
 if(!opts.length){
  if((marketWorks.closed&&r===marketWorks.road)||r.oneWay)return null;
  return {r,s:-v.sign};
 }
 const dx=(r.x2-r.x1)*v.sign/r.len,dz=(r.z2-r.z1)*v.sign/r.len;
 const weights=opts.map(e=>1+Math.max(0,(dx*(e.r.x2-e.r.x1)+dz*(e.r.z2-e.r.z1))*e.s/e.r.len)*3+(v.kind==='truck'&&e.r.quarter==='freight'?4:0));
 let roll=rnd()*weights.reduce((a,b)=>a+b,0);return opts.find((e,i)=>(roll-=weights[i])<=0)||opts.at(-1);
}
function curveAt(v){
 const r=v.road,t=v.t,dist=t*r.len,left=(1-t)*r.len,lane=v.laneBlend;
 const forward=[(r.x2-r.x1)*v.sign/r.len,(r.z2-r.z1)*v.sign/r.len];
 const base=roadSample(r,v.sign,t,lane);
 let entry,exit,mid,f;
 if(v.prev&&dist<v.prev.radius){
  ({entry,exit,mid}=v.prev);f=.5+.5*dist/v.prev.radius;
 }else if(v.turn){
  const n=v.turn.r,rad=Math.min(6.5,r.len*.23,n.len*.23);
  if(left>rad)return {p:base,a:Math.atan2(...forward)};
  entry=roadSample(r,v.sign,1-rad/r.len,lane);exit=roadSample(n,v.turn.s,rad/n.len,n.w>=20?v.lane:0);
  const end=roadSample(r,v.sign,1,lane),begin=roadSample(n,v.turn.s,0,n.w>=20?v.lane:0);
  mid=end.map((a,i)=>(a+begin[i])/2);f=.5-.5*left/rad;
 }else return {p:base,a:Math.atan2(...forward)};
 const u=1-f,p=entry.map((v,i)=>v*u*u+2*u*f*mid[i]+f*f*exit[i]);
 return {p,a:Math.atan2(u*(mid[0]-entry[0])+f*(exit[0]-mid[0]),u*(mid[2]-entry[2])+f*(exit[2]-mid[2]))};
}
function transition(v){
 const r=v.road,n=v.turn.r,side=v.turn.s,rad=Math.min(6.5,r.len*.23,n.len*.23),l=n.w>=20?v.lane:0;
 const end=roadSample(r,v.sign,1,v.laneBlend),begin=roadSample(n,side,0,l);
 if(r.kind==='parkingBay'&&r.parkedBy===v&&n!==r)delete r.parkedBy;
 if(n.kind==='parkingBay')n.parkedBy=v;
 v.prev={entry:roadSample(r,v.sign,1-rad/r.len,v.laneBlend),mid:end.map((a,i)=>(a+begin[i])/2),exit:roadSample(n,side,rad/n.len,l),radius:rad};
 v.t=Math.max(0,(v.t-1)*r.len/n.len);v.road=n;v.sign=side;v.lane=l;v.laneBlend=l;v.turn=null;useLane(v);
}
function trafficStep(dt){
 movement.tick+=dt;movement.lanes.clear();updateDarkHeads();
 const fleet=typeof trafficFleet==='function'?trafficFleet():cars;
 if(typeof updateSignalClearance==='function')updateSignalClearance(fleet,movement.tick);
 for(const v of fleet)if(!v.stored)useLane(v);
 for(const [key,until] of movement.locks)if(until<movement.tick)movement.locks.delete(key);
 for(const v of fleet){
  const r=v.road,side=v.sign,pos=v.t*r.len,left=r.len-pos;
  if(marketWorks.closed&&v.turn?.r===marketWorks.road)v.turn=null;
  if(!v.turn&&left<19)v.turn=pickTurn(v);
  const t=side===1?v.t:1-v.t,dx=(r.x2-r.x1)*side/r.len,dz=(r.z2-r.z1)*side/r.len;
  const x=r.x1+(r.x2-r.x1)*t,z=r.z1+(r.z2-r.z1)*t;
  let goal=v.speed*(env.weather==='rain'?.75:env.weather==='fog'?.65:1)*(r.major?1:.79);
  if(v.mission&&!v.mission.arrived)goal=Math.max(goal,13)*1.3;   // lights and siren
  if(typeof incidentSpeedCap==='function')goal=Math.min(goal,incidentSpeedCap(v,x,z));   // stop-and-go at a traffic jam
  const limit=bodyLengths[v.kind]/2+1.2,follow=shownLengths[v.kind]/2+1.2;
  const lead=(movement.lanes.get(laneKey(r,side,v.lane))||[]).reduce((a,b)=>b!==v&&!b.stored&&b.lane===v.lane&&b.road===r&&b.sign===side&&b.t>v.t&&(!a||b.t<a.t)&&!(v.mission&&typeof missionPasses==='function'&&missionPasses(v,b))?b:a,null);
  if(lead){
   const gap=(lead.t-v.t)*r.len-follow-shownLengths[lead.kind]/2;goal=Math.min(goal,Math.max(0,gap*.9));
   if(r.w>=20&&left>23&&pos>9&&gap<9&&movement.tick>v.cooldown&&available(r,side,1-v.lane,pos,v,12)){
    v.lane=1-v.lane;v.cooldown=movement.tick+12;useLane(v);
   }
  }
  let stopGap=signalGap(v,dt);
  if(typeof activityGap==='function')stopGap=Math.min(stopGap,activityGap(v,dt));
  if(typeof incidentGap==='function')stopGap=Math.min(stopGap,incidentGap(v));
  if(highStreet&&highStreet.phase!=='traffic'&&Math.abs(x-highStreet.roadCenter[0])+Math.abs(z-highStreet.roadCenter[1])<75){
   const [lateral,longitudinal]=crossingDistance(x,z),dot=dx*Math.sin(highStreet.angle)+dz*Math.cos(highStreet.angle);
   const crossingGap=-longitudinal/dot-8-bodyLengths[v.kind]/2;
   if(Math.abs(lateral)<14&&Math.abs(dot)>.8&&crossingGap>=-.001)stopGap=Math.min(stopGap,Math.max(0,crossingGap));
  }
  const nkey=side===1?r.b:r.a,lock=movement.locks.has(nkey)&&v.claim!==nkey;
  if(v.turn&&left<12){
   const n=v.turn.r,blocked=!(typeof missionFinalStretch==='function'&&missionFinalStretch(v))&&!available(n,v.turn.s,n.w>=20?v.lane:0,0,v,limit+1);
   if(blocked||lock)stopGap=Math.min(stopGap,Math.max(0,left-limit-1));
   else if(left<8&&v.claim!==nkey&&(nodes.get(nkey)?.length||0)>2){
    movement.locks.set(nkey,movement.tick+3.5);v.claim=nkey;
   }
  }
  if(v.turn?.r.kind==='parkingBay'&&v.turn.r.parkedBy&&v.turn.r.parkedBy!==v)v.turn=null;
  if(r.kind==='parkingBay'&&side===1&&left<1.4){
   if(!v.departAt)v.departAt=movement.tick+12+v.speed;
   if(movement.tick<v.departAt){v.velocity=0;continue;}
   v.departAt=0;v.sign=-1;v.t=1-v.t;v.turn=null;v.prev=null;continue;
  }
  if(!v.turn&&left<19)stopGap=Math.min(stopGap,Math.max(0,left-limit-1));
  goal=Math.min(goal,Math.sqrt(2*4.5*stopGap));
  v.braking=goal<v.velocity-.2;v.velocity=Math.max(0,Math.min(v.velocity+2.2*dt,Math.max(goal,v.velocity-6*dt)));
  let advance=Math.min(v.velocity*dt,stopGap);
  if(lead&&lead.road===r&&lead.lane===v.lane)advance=Math.min(advance,Math.max(0,(lead.t-v.t)*r.len-follow-shownLengths[lead.kind]/2));
  if(dt>0)v.velocity=Math.min(v.velocity,advance/dt);
  v.laneBlend+=Math.sign(v.lane-v.laneBlend)*Math.min(Math.abs(v.lane-v.laneBlend),dt*.65);
  v.t+=advance/r.len;
  if(v.t>=1){if(!v.turn)v.turn=pickTurn(v);if(v.turn){transition(v);v.claim=null;}else{v.t=1;v.velocity=0;}}
  if(v.prev&&v.t*v.road.len>=v.prev.radius)v.prev=null;
 }
}
