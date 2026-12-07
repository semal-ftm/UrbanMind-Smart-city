// Each entry owns one persistent simulation identity.
const fleetGroups=[
 ['van','ambulance',2,'hospital'],['truck','fire engine',2,'fire'],
 ['car','police',2,'police'],['bus','city bus',3,'transit'],
 ['car','city taxi',2],['bike','motorcycle',2],['rickshaw','rickshaw',1],
 ['rickshaw','motorcycle rickshaw',1],['car','sedan',1],['car','SUV',1],
 ['car','hatchback',1],['truck','truck',1],['van','delivery van',1]
];
function spawnCityFleet(){
 const streets=roads.filter(r=>r.w>=8&&r.len>=14&&!r.kind?.startsWith('parking'));
 const main=streets.filter(r=>r.major);
 const manifest=[...fleetGroups,...fleetGroups];
 for(const [kind,model,count,service] of manifest){
  const stations=facilities.filter(f=>f.type===service);
  for(let unit=0;unit<count;unit++){
   const station=stations[unit%stations.length];
   const anchor=station||junctions[(cars.length+unit)%junctions.length];
   const suitable=main.length?main:streets;
   const nearest=anchor?suitable.slice().sort((a,b)=>midDistance(a)-midDistance(b)).slice(0,10):suitable;
   function midDistance(r){return Math.hypot((r.x1+r.x2)/2-anchor.x,(r.z1+r.z2)/2-anchor.z);}
   for(let attempt=0;attempt<160&&streets.length;attempt++){
    const r=pick(attempt<40?nearest:streets),sign=r.oneWay||(rnd()<.5?1:-1),t=rr(.12,.82);
    const lane=r.w>=20&&rnd()<.4?1:0;
    if(!available(r,sign,lane,t*r.len,null,10))continue;
    const speed=rr(7,15)*(kind==='truck'?.74:kind==='bike'?1.08:1);
    const v={id:'LHR-'+String(cars.length+1).padStart(4,'0'),kind,model,service:service||null,
     road:r,t,sign,lane,laneBlend:lane,speed,velocity:speed*.6,cooldown:0,
     color:pick(['#e5ddc9','#9eafbd','#ac5145','#59899c','#bc9955','#4c605c','#d2c6b4'])};
    cars.push(v);useLane(v);break;
   }
  }
 }
}
