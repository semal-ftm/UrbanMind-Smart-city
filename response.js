'use strict';
// V38 Phase B, browser side of the executor. The backend's executor sends only actions that passed the policy
// gate and were approved; this module applies them to the browser simulation (which stays the only traffic
// model) and acknowledges each one:
//   dispatch / update_route: the unit follows the Routing Agent's road-by-road route (lights and siren on)
//   signal_priority:         the junction turns green for the unit's direction as it approaches, then resumes
//   close_road:              new traffic is kept off the road (barriers at both ends)
//   release:                 everything belonging to the incident is undone
// The browser reports back what really happened: arrival on scene, or a unit that left its route.
const response={missions:new Map(),closures:new Map(),holds:[],offRoute:new Map(),last:0};
const RESPONSE_COL={hospital:'#ff3b3b',police:'#3b82f6',fire:'#ff8a1f'};

function responseVehicle(id){const fleet=typeof trafficFleet==='function'?trafficFleet():cars;return fleet.find(v=>v.id===id)||null;}
function responseRoadById(id){return typeof agentRoad==='function'?agentRoad(id):roads.find(r=>r.index===id);}
function responseExecute(a){
 try{
  if(a.type==='dispatch')return responseDispatch(a);
  if(a.type==='update_route')return responseUpdateRoute(a);
  if(a.type==='signal_priority')return responseHold(a);
  if(a.type==='close_road')return responseClose(a);
  if(a.type==='release')return responseRelease(a.incident);
  return {ok:false,detail:'unknown action type '+a.type};
 }catch(err){return {ok:false,detail:err.message};}
}

// ---------- units ----------
function responseDispatch(a){
 const v=responseVehicle(a.unit);
 if(!v||v.stored)return {ok:false,detail:'unit '+a.unit+' is not in the simulation'};
 const m={incident:a.incident,unit:a.unit,service:a.service,steps:a.steps.map(s=>({road:+s.road,sign:+s.sign})),idx:0,dest:a.dest,
  eta:a.eta_s,t0:performance.now()/1000,arrived:false};
 if(v.mission&&v.mission.incident!==a.incident)return {ok:false,detail:a.unit+' is already on '+v.mission.incident};
 response.missions.set(a.unit,m);v.mission=m;
 const on=responseSync(v,m);
 if(v.turn&&(1-v.t)*v.road.len>8)v.turn=null;   // re-choose the next turn from the route
 if(!on)responseOffRoute(v,m,true);
 return {ok:true,detail:on?'following the route ('+m.steps.length+' road segments)':'accepted; the unit had moved on, re-route requested'};
}
function responseUpdateRoute(a){
 const m=response.missions.get(a.unit),v=responseVehicle(a.unit);
 if(!m||!v)return {ok:false,detail:'no active mission for '+a.unit};
 m.steps=a.steps.map(s=>({road:+s.road,sign:+s.sign}));m.idx=0;m.dest=a.dest||m.dest;
 const on=responseSync(v,m);if(v.turn&&(1-v.t)*v.road.len>8)v.turn=null;
 return {ok:true,detail:on?'new route applied':'new route applied; unit already left its first road'};
}
// Index of the route step the unit is on (same road and direction), searching forward.
function responseSync(v,m){
 const r=v.road.index;
 for(let i=m.idx;i<m.steps.length;i++)if(m.steps[i].road===r&&m.steps[i].sign===v.sign){m.idx=i;return true;}
 return false;
}
function responseOffRoute(v,m,now){
 const t=performance.now();if(!now&&t-(response.offRoute.get(m.unit)||0)<5000)return;
 response.offRoute.set(m.unit,t);
 agentSend('unit.event',{unit:m.unit,incident:m.incident,event:'off_route',road:v.road.index,sign:v.sign,t:+v.t.toFixed(4)});
}
// Called by pickTurn: the next road of the route, if the unit is on it.
function missionTurn(v){
 const m=v.mission;if(!m||m.arrived||!responseSync(v,m))return null;
 const next=m.steps[m.idx+1];if(!next)return null;
 const k=v.sign===1?v.road.b:v.road.a,e=(nodes.get(k)||[]).find(e=>e.r.index===next.road&&e.s===next.sign);
 return e?{r:e.r,s:e.s}:null;
}
function missionDestPos(m){const r=responseRoadById(m.dest.road);return r?(m.dest.sign===1?m.dest.s:r.len-m.dest.s):0;}
// Called through incidentGap: a unit stops at the incident and stays there.
function missionGap(v){
 const m=v.mission;if(!m)return Infinity;if(m.arrived)return 0;
 const last=m.steps[m.steps.length-1];
 if(v.road.index!==last.road||v.sign!==last.sign)return Infinity;
 return Math.max(0,missionDestPos(m)-v.t*v.road.len-4);
}
function responseClosed(r,v){return response.closures.has(r.index)&&!(v&&v.mission&&v.mission.steps.some(s=>s.road===r.index));}

// ---------- signals ----------
function responseHold(a){
 const j=junctions.find(j=>j.id===a.junction);
 if(!j)return {ok:false,detail:'junction '+a.junction+' is not in the simulation'};
 if(typeof signalHeads!=='undefined'&&!signalHeads.some(h=>h.j===j&&h.axis===a.axis))return {ok:false,detail:'no '+a.axis+' approach at '+a.junction};
 response.holds.push({id:a.action_id,incident:a.incident,j,axis:a.axis,unit:a.unit,hold:a.hold_s,state:'waiting',t0:performance.now()/1000,minD:Infinity});
 return {ok:true,detail:a.unit?'green on '+a.axis+' when '+a.unit+' approaches':'green on '+a.axis+' for '+a.hold_s+' s'};
}
function responseRestore(h){if(h.state!=='done'&&h.j.mode==='priority'){h.j.mode=h.prevMode||'auto';}h.state='done';}
function responseStepHolds(now){
 for(const h of response.holds){
  if(h.state==='done')continue;
  const v=h.unit?responseVehicle(h.unit):null;
  if(h.unit&&(!v||!v.mission||v.mission.arrived)){responseRestore(h);continue;}
  const d=v?Math.hypot(curveAt(v).p[0]-h.j.x,curveAt(v).p[2]-h.j.z):0;
  if(h.state==='waiting'){
   if(now-h.t0>300){responseRestore(h);continue;}
   if(!h.unit||d<160){
    h.prevMode=h.j.mode;h.j.mode='priority';
    const other=h.axis==='NS'?'EW':'NS';
    if(h.j.phase===h.axis){h.state='green';h.greenAt=now;}
    else{h.state='clearing';h.clearAt=now;if(h.j.phase===other)h.j.phase=other+'_Y';}
   }
  }else if(h.state==='clearing'){
   const e=now-h.clearAt;h.j.phase=e<2.5&&h.j.phase.endsWith('_Y')?h.j.phase:'ALL_RED';
   if(e>3.5){h.j.phase=h.axis;h.state='green';h.greenAt=now;}
  }else if(h.state==='green'){
   h.j.phase=h.axis;h.minD=Math.min(h.minD,d);
   const passed=h.unit&&h.minD<30&&d>h.minD+18;
   if(passed||now-h.greenAt>h.hold)responseRestore(h);
  }
 }
 response.holds=response.holds.filter(h=>h.state!=='done'||now-h.t0<2);
}

// ---------- closures and release ----------
function responseClose(a){
 const r=responseRoadById(+a.road);if(!r)return {ok:false,detail:'road '+a.road+' is not in the simulation'};
 response.closures.set(r.index,{road:r,incident:a.incident});
 for(const v of (typeof trafficFleet==='function'?trafficFleet():cars))if(v.turn&&v.turn.r===r&&!(v.mission&&v.mission.steps.some(s=>s.road===r.index))&&(1-v.t)*v.road.len>8)v.turn=null;
 return {ok:true,detail:'road '+r.index+' closed to new traffic'};
}
function responseRelease(incident){
 let units=0;
 for(const [id,m] of response.missions)if(m.incident===incident){const v=responseVehicle(id);if(v&&v.mission===m){v.mission=null;v.turn=null;}response.missions.delete(id);units++;}
 for(const h of response.holds)if(h.incident===incident)responseRestore(h);
 let closed=0;for(const [k,c] of response.closures)if(c.incident===incident){response.closures.delete(k);closed++;}
 return {ok:true,detail:'released '+units+' unit(s), '+closed+' closure(s)'};
}
function responseClosureList(){return [...response.closures.keys()];}

// ---------- every frame: progress, arrival, and what is drawn ----------
function responseDraw(out){
 if(!response.missions.size&&!response.closures.size&&!response.holds.length)return;
 const now=performance.now()/1000,T=now;
 responseStepHolds(now);
 for(const m of response.missions.values()){
  const v=responseVehicle(m.unit);if(!v)continue;
  const on=responseSync(v,m);
  if(!m.arrived){
   if(!on&&!v.prev)responseOffRoute(v,m,false);
   const last=m.steps[m.steps.length-1];
   if(on&&m.idx===m.steps.length-1&&v.road.index===last.road){
    const gap=missionDestPos(m)-v.t*v.road.len;
    if(gap<12||(gap<45&&v.velocity<.6)){m.arrived=true;m.arrivedAt=now;
     agentSend('unit.event',{unit:m.unit,incident:m.incident,event:'arrived',road:v.road.index,t:+v.t.toFixed(4)});}
   }
   if(on)responseRouteLine(out,v,m,T);
  }
 }
 for(const {road:r} of response.closures.values())responseBarriers(out,r,T);
 for(const h of response.holds)if(h.state==='green'||h.state==='clearing'){
  const g=h.state==='green',pulse=.6+.4*Math.sin(T*6);
  for(let i=0;i<10;i++){const a=i/10*Math.PI*2;out.push({k:'b',x:h.j.x+Math.sin(a)*9,y:.32,z:h.j.z+Math.cos(a)*9,w:1.2,h:.08,d:3.4,col:g?(pulse>.8?'#6dff9b':'#22c55e'):'#f59e0b',rot:a,emits:true});}
 }
}
// A dashed, glowing line along the rest of the unit's route, moving towards the incident.
function responseRouteLine(out,v,m,T){
 const col=RESPONSE_COL[m.service]||'#ffffff';let budget=260;
 for(let i=m.idx;i<m.steps.length&&budget>0;i++){
  const st=m.steps[i],r=responseRoadById(st.road);if(!r)break;
  const from=i===m.idx?v.t*r.len:0,to=i===m.steps.length-1?missionDestPos(m):r.len;
  const phase=(T*14)%9;
  for(let s=from+phase;s<to-1&&budget>0;s+=9,budget--){
   const a=roadSample(r,st.sign,s/r.len,0),b=roadSample(r,st.sign,Math.min(to,s+5)/r.len,0);
   out.push({k:'b',x:(a[0]+b[0])/2,y:(a[1]+b[1])/2+.33,z:(a[2]+b[2])/2,w:.9,h:.06,d:Math.hypot(b[0]-a[0],b[2]-a[2]),col,rot:Math.atan2(b[0]-a[0],b[2]-a[2]),emits:true});
  }
 }
 // A beacon at the destination.
 const r=responseRoadById(m.dest.road);if(!r)return;
 const p=roadSample(r,m.dest.sign,missionDestPos(m)/r.len,0),k=(T*1.2)%1;
 for(let i=0;i<8;i++){const a=i/8*Math.PI*2,rad=3+k*7;out.push({k:'b',x:p[0]+Math.sin(a)*rad,y:p[1]+.34,z:p[2]+Math.cos(a)*rad,w:.7,h:.05,d:2.2,col,rot:a,emits:true});}
}
function responseBarriers(out,r,T){
 const ux=(r.x2-r.x1)/r.len,uz=(r.z2-r.z1)/r.len;
 for(const s of [4,r.len-4]){
  const cx=r.x1+ux*s,cz=r.z1+uz*s,n=Math.max(3,Math.round(r.w*.8/1.4));
  for(let i=0;i<n;i++){const o=(i-(n-1)/2)*1.4,x=cx+uz*o,z=cz-ux*o;
   out.push({k:'b',x,y:.95,z,w:1.3,h:.32,d:.18,col:i%2?'#f5f5f4':'#dc2626',rot:Math.atan2(ux,uz)+Math.PI/2});
   if(i===0||i===n-1){out.push({k:'b',x,y:.5,z,w:.14,h:.9,d:.14,col:'#3f3f46',rot:0});
    if(Math.sin(T*7+i)>0)out.push({k:'b',x,y:1.25,z,w:.26,h:.22,d:.26,col:'#ffb020',rot:0,emits:true});}
  }
 }
}
