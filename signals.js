// The six research controllers and the other authored signalised intersections use
// the same approach records for road markings, driver decisions and visible lamps.
const signalSites=[], approachesByRoad=new Map(), signalHeads=[];
const darkReservations=new Map();
let signalRevision=0, signalClock=0;
function signalPhaseAt(t){
 const f=((t%46)+46)%46;
 return f<18?'NS':f<21?'NS_Y':f<23?'ALL_RED':f<41?'EW':f<44?'EW_Y':'ALL_RED';
}
function stepSignals(dt){
 signalClock+=dt;
 for(const [i,j] of signalSites.entries()){
  if(j.mode!=='auto')continue;
  j.timer=(signalClock+i*5)%46;j.phase=signalPhaseAt(j.timer);
 }
}
function buildSignals(){
 const sites=[...junctions];
 for(const p of drawnJunctions)if(!sites.some(j=>Math.hypot(j.x-p.x,j.z-p.z)<3))
  sites.push({...p,id:'local-'+sites.length,mode:'auto'});
 signalSites.push(...sites);
 for(const j of sites){
  const near=[...streetsNear(j.x,j.z,77)].filter(r=>r.w>=8&&(!r.kind||r.kind==='service')&&!r.bridge);
  for(const [axis,X,Z] of [['NS',0,1],['NS',0,-1],['EW',1,0],['EW',-1,0]]){
   // At Bazaar Chowk the surface lanes split on either side of the underpass.
   const setback=j.id==='J-03'&&axis==='EW'?26:18;
   const tx=j.x-X*setback,tz=j.z-Z*setback;
   let best=null,score=Infinity;
   for(const r of near){
    const ux=(r.x2-r.x1)/r.len,uz=(r.z2-r.z1)/r.len,dot=ux*X+uz*Z,side=Math.sign(dot);
    if(Math.abs(dot)<.82||(r.oneWay&&r.oneWay!==side))continue;
    const dist=(tx-r.x1)*ux+(tz-r.z1)*uz;
    if(dist<-.2||dist>r.len+.2)continue;
    const x=r.x1+ux*dist,z=r.z1+uz*dist,error=Math.hypot(x-tx,z-tz);
    if(error<score&&error<(j.id==='J-03'?14:6)){
     best={j,axis,x,z,dx:ux*side,dz:uz*side,road:r,side};score=error;
    }
   }
   if(!best)continue;
   const h=best,r=h.road,laneWidth=r.oneWay?r.w:r.w/2;
   const offset=r.oneWay?0:r.w/4;
   const at=o=>[h.x+h.dz*o,h.z-h.dx*o];
   const [bx,bz]=at(offset);
   box(world,bx,.259,bz,laneWidth-.45,.035,.42,'#ede8d5',Math.atan2(h.dx,h.dz));
   [h.px,h.pz]=at(r.w/2+1.0);
   cyl(world,h.px,2.17,h.pz,.12,.10,4.34,'#686e65',8);
   box(world,h.px,4.36,h.pz,.79,1.97,.61,'#293330',Math.atan2(h.dx,h.dz));
   signalHeads.push(h);
   for(const e of near){
    const ex=(e.x2-e.x1)/e.len,ez=(e.z2-e.z1)/e.len,dot=ex*h.dx+ez*h.dz,s=Math.sign(dot);
    if(Math.abs(dot)<.90||(e.oneWay&&e.oneWay!==s))continue;
    const start=s===1?[e.x1,e.z1]:[e.x2,e.z2];
    const distance=(h.x-start[0])*ex*s+(h.z-start[1])*ez*s;
    const offset=Math.abs((h.x-start[0])*ez-(h.z-start[1])*ex);
    if(offset>Math.min(5,e.w*.4)||distance<-.01||distance-e.len>65)continue;
    const k=e.index*2+Number(s===1);
    if(!approachesByRoad.has(k))approachesByRoad.set(k,[]);
    approachesByRoad.get(k).push({head:h,distance});
   }
  }
 }
 stepSignals(0);
}
function updateDarkHeads(){
 const events=liveEffects('signal');
 for(const [j,v] of darkReservations){
  const [x,,z]=roadSample(v.road,v.sign,v.t,v.lane);
  if(v.stored||Math.hypot(x-j.x,z-j.z)>34)darkReservations.delete(j);
 }
 for(const h of signalHeads)h.dark=darkAt(h.px,h.pz)||events.some(e=>e.junction===h.j.id||Math.hypot(e.x-h.j.x,e.z-h.j.z)<e.radius);
}
function drawSignals(){
 updateDarkHeads();
 for(const h of signalHeads){
  const active=h.j.phase===h.axis?2:h.j.phase===h.axis+'_Y'?1:0;
  for(let i=0;i<3;i++){
   const lit=!h.dark&&i===active;
   box(moving,h.px-h.dx*.33,4.94-i*.58,h.pz-h.dz*.33,.45,.44,.085,
    lit?['#ff482e','#ffc346','#3ae478'][i]:'#424841',Math.atan2(h.dx,h.dz));
  }
 }
}
function signalGap(v,dt){
 // Units on an emergency mission proceed through red (signal priority clears the cross traffic for them).
 if(v.mission&&!v.mission.arrived)return Infinity;
 const entries=approachesByRoad.get(v.road.index*2+Number(v.sign===1));
 let gap=Infinity;
 for(const e of entries||[]){
  const h=e.head,d=e.distance-v.t*v.road.len-bodyLengths[v.kind]/2-.35;
  if(d<-.001||d>65)continue; // A vehicle beyond the line must clear the intersection.
  if(!h.dark&&h.j.phase===h.axis){if(v.signalPass===h)v.signalPass=null;continue;}
  if(v.signalPass===h)continue;
  if(h.dark){
   if(d<.35&&v.velocity<.25){v.darkWait=(v.darkWait||0)+dt;if(v.darkWait>=1&&(!darkReservations.has(h.j)||darkReservations.get(h.j)===v)){darkReservations.set(h.j,v);v.signalPass=h;v.darkWait=0;continue;}}
  }else if(h.j.phase===h.axis+'_Y'&&v.velocity>1&&d<v.velocity*v.velocity/10){
   v.signalPass=h;continue;
  }
  gap=Math.min(gap,Math.max(0,d));
 }
 if(v.signalPass&&!entries?.some(e=>e.head===v.signalPass&&e.distance-v.t*v.road.len>=-1)){v.signalPass=null;v.darkWait=0;}
 return gap;
}
