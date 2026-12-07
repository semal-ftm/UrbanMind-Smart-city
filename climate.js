// The environmental clock is independent of traffic steps. All decorative poses can
// be sampled directly at a time, including when a research client seeks backwards.
const hours={midnight:0,dawn:5,sunrise:6,morning:8,noon:12,day:14,late:17.4,sunset:18.6,blue:19.2,night:21.5};
Object.assign(sunStages,{
 midnight:{...sunStages.night,sky:'#0a1322',horizon:'#273243',light:.30,ambient:.34},
 sunrise:{...sunStages.dawn,sky:'#97a0b1',horizon:'#efc49e',light:.81,dark:.14,strength:1.75},
 noon:{...sunStages.day,direction:[-.14,.97,-.16],sky:'#819fb9',strength:3.35},
 blue:{...sunStages.night,sky:'#394866',horizon:'#897f89',light:.47,ambient:.62,dark:.75}
});
Object.assign(weatherKinds,{
 partly:{tint:'#d1d6cf',mix:.20,range:5300,direct:.85,cloud:.48},
 drizzle:{tint:'#a3aaa8',mix:.45,range:2800,direct:.55,cloud:.75},
 haze:{tint:'#ccc5af',mix:.40,range:2500,direct:.75,cloud:.22},
 windy:{tint:'#becac7',mix:.17,range:5500,direct:.86,cloud:.52}
});
const climateState={hour:14,rate:30,mode:'live',seed:913037,transition:null,imprint:'',weather:null,events:[]};
function weatherProfile(id){
 return {...weatherKinds[id],rain:id==='rain'?1:id==='drizzle'?.3:0,wind:({windy:1,rain:.74,drizzle:.42,cloudy:.33,fog:.06,smog:.07})[id]??.19};
}
function blendProfile(a,b,f){
 const out={};for(const k of Object.keys(a)){
  out[k]=typeof a[k]==='string'?seasonColor(a[k],b[k],f):Array.isArray(a[k])?a[k].map((v,i)=>v+(b[k][i]-v)*f):a[k]+(b[k]-a[k])*f;
 }return out;
}
function sampleClimate(){
 const h=climateState.hour,entries=Object.entries(hours);
 let i=entries.findLastIndex(e=>e[1]<=h);if(i<0)i=0;
 const [name,start]=entries[i],[next,end]=entries[(i+1)%entries.length];
 const t=(h-start)/((end||24)-start),sun=blendProfile(sunStages[name],sunStages[next],t*t*(3-2*t));
 env.time=name;const tr=climateState.transition;
 let w=weatherProfile(env.weather);
 if(tr){const f=Math.max(0,Math.min(1,(env.clock-tr.start)/tr.duration));w=blendProfile(tr.from,w,f*f*(3-2*f));}
 climateState.weather=w;const haze=seasonColor(w.tint,'#283244',sun.dark*.86);
 air={...sun,sky:seasonColor(sun.sky,haze,w.mix),horizon:seasonColor(sun.horizon,haze,w.mix),haze:seasonColor(sun.horizon,haze,.68),range:w.range,direct:sun.strength*w.direct};
 const key=[Math.round(h*24),env.weather,Math.round(w.range/50),Math.round(w.rain*15)].join('/');
 if(key!==climateState.imprint){climateState.imprint=key;env.revision++;}
}
function setClock(hour){
 if(!Number.isFinite(hour))throw TypeError('Expected a finite city hour');
 climateState.hour=((hour%24)+24)%24;sampleClimate();
}
function selectWeather(id,duration=8){
 if(!Object.hasOwn(weatherKinds,id)||!Number.isFinite(duration)||duration<0)throw RangeError('Invalid weather or transition duration');
 climateState.transition=duration?{from:climateState.weather||weatherProfile(env.weather),start:env.clock,duration}:null;
 env.weather=id;sampleClimate();
}
function stepClimate(dt){
 if(climateState.mode==='fixed')return;
 env.clock+=dt;
 if(env.auto)climateState.hour=(climateState.hour+dt*climateState.rate/3600)%24;
 if(env.auto||climateState.transition)sampleClimate();
}
function activityAt(district){
 const h=climateState.hour;
 if(district==='construction')return h>=7&&h<18?1:.05;
 if(district==='market')return h<6?.08:h<10?.5:h<17?.8:h<23?1:.22;
 if(district==='school')return h>=7&&h<9||h>=13&&h<15?1:.15;
 return h<5?.03:h<7?.43:h<19?.85:h<22?.50:.14;
}
const visualKinds=new Set(['fire','smoke','collision','closure','warning','siren','outage','signal','area']);
function setEffects(events){
 if(!Array.isArray(events)||events.length>64)throw RangeError('Expected up to 64 events');
 const ids=new Set(),next=events.map(e=>{
  if(!e||!visualKinds.has(e.type)||typeof e.id!=='string'||!e.id||ids.has(e.id))throw TypeError('Invalid or duplicate effect ID');
  ids.add(e.id);const j=e.junction?junctions.find(j=>j.id===e.junction):null;
  if(e.junction&&!j)throw RangeError('Unknown junction');
  const v={id:e.id,type:e.type,x:j?j.x:e.x,z:j?j.z:e.z,y:e.y??0,radius:e.radius??25,start:e.start??0,end:e.end??null,intensity:e.intensity??1,junction:e.junction??null};
  if(![v.x,v.z,v.y,v.start,v.radius,v.intensity].every(Number.isFinite)||v.radius<=0||v.intensity<0||v.intensity>1||(v.end!==null&&(!Number.isFinite(v.end)||v.end<=v.start)))throw RangeError('Invalid effect extent or time');
  return v;
 });
 if(next.filter(e=>e.type==='outage').length>8)throw RangeError('Maximum eight outage areas');
 climateState.events=next;env.revision++;
}
function liveEffects(type){return climateState.events.filter(e=>e.intensity>0&&(!type||e.type===type)&&e.start<=env.clock&&(e.end===null||env.clock<e.end));}
function darkAt(x,z){return climateState.events.some(e=>e.type==='outage'&&e.intensity>0&&e.start<=env.clock&&(e.end===null||env.clock<e.end)&&Math.hypot(e.x-x,e.z-z)<e.radius);}
function climateAPI(){
 return {
  metrics:()=>({renderer:window.__rendererMode,frameMs:window.__cityFrameMs??null,gpu:window.__rendererMode==='three'?window.__cityGPU:null,jsHeapBytes:performance.memory?.usedJSHeapSize??null}),
  state:()=>structuredClone({hour:climateState.hour,seconds:env.clock,rate:climateState.rate,mode:climateState.mode,seed:climateState.seed,weather:env.weather,playing:env.auto,transition:climateState.transition,events:climateState.events}),
  configure(o){
   if(o.mode!==undefined&&!['live','fixed','off'].includes(o.mode))throw RangeError('Invalid activity mode');
   if(o.seed!==undefined&&!Number.isInteger(o.seed))throw TypeError('Integer seed required');
   if(o.rate!==undefined&&(!Number.isFinite(o.rate)||o.rate<0||o.rate>3600))throw RangeError('Invalid time rate');
   if(o.seconds!==undefined&&(!Number.isFinite(o.seconds)||o.seconds<0))throw RangeError('Invalid replay time');
   if(o.hour!==undefined&&!Number.isFinite(o.hour))throw RangeError('Invalid city hour');
   if(o.weather!==undefined&&!Object.hasOwn(weatherKinds,o.weather))throw RangeError('Unknown weather');
   if(o.duration!==undefined&&(!Number.isFinite(o.duration)||o.duration<0))throw RangeError('Invalid weather duration');
   if(o.transition!=null){const tr=o.transition,model=weatherProfile('clear');if(!tr.from||!Number.isFinite(tr.start)||!Number.isFinite(tr.duration)||tr.duration<=0||Object.keys(model).some(k=>k==='tint'?!/^#[0-9a-f]{6}$/i.test(tr.from[k]):!Number.isFinite(tr.from[k])))throw RangeError('Invalid transition state');}
   if(o.events)setEffects(o.events);
   for(const k of ['mode','seed','rate'])if(o[k]!==undefined)climateState[k]=o[k];
   if(o.seconds!==undefined)env.clock=o.seconds;
   if(o.playing!==undefined)env.auto=!!o.playing;
   if(o.hour!==undefined)setClock(o.hour);
   if(o.weather!==undefined)selectWeather(o.weather,o.duration??0);
   if(o.transition&&Number.isFinite(o.transition.start)&&o.transition.duration>0&&o.transition.from)climateState.transition=structuredClone(o.transition);
   sampleClimate();env.revision++;
  },
  setEffects,upsert(e){setEffects([...climateState.events.filter(x=>x.id!==e.id),{...climateState.events.find(x=>x.id===e.id),...e}]);},
  remove(id){setEffects(climateState.events.filter(e=>e.id!==id));},reset(){setEffects([]);},
  seek(seconds,hour){if(!Number.isFinite(seconds)||seconds<0)throw RangeError('Invalid replay time');env.clock=seconds;setClock(hour??climateState.hour);env.revision++;}
 };
}
