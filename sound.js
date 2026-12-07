// Original synthesized ambience. Start/resume is invoked only by the sound button.
const soundscape={ctx:null,on:false,master:null,buses:{},voices:[],last:-1};
// Repeating mechanical pulses and struck-object decays run on the audio clock,
// so their rhythm remains steady when rendering a dense street takes longer.
function streetLoop(context,name){
 const seconds={rickshaw:.4,diesel:.5,teacups:3.2,crickets:1.6}[name];
 const buffer=context.createBuffer(1,Math.round(seconds*context.sampleRate),context.sampleRate);
 const data=buffer.getChannelData(0),tau=2*Math.PI;
 for(let i=0;i<data.length;i++){
  const t=i/data.length*seconds;
  if(name==='teacups'){
   let sample=0;
   for(const [at,f] of [[.07,1860],[.26,2310],[1.86,2030]]){
    const age=t-at;
    if(age>=0)sample+=(1-Math.exp(-age*800))*Math.exp(-age*19)*
     (.64*Math.sin(tau*f*age)+.24*Math.sin(tau*f*1.63*age));
   }
   data[i]=sample;
  }else if(name==='crickets'){
   const beat=t% .2,phrase=t%.8;
   data[i]=phrase<.58?Math.sin(tau*3650*t)*Math.sin(Math.PI*beat/.2)**6*
    (.5+.5*Math.cos(tau*40*t)):0;
  }else{
   const trike=name==='rickshaw',rate=trike?25:16,base=trike?115:68;
   const beat=(t*rate)%1;
   data[i]=Math.exp(-beat*(trike?5:3))*(.66*Math.sin(tau*base*t)+.29*Math.sin(tau*base*2*t));
  }
 }
 return buffer;
}
async function enableSound(){
 const a=soundscape;
 if(!a.ctx){
  const C=window.AudioContext||window.webkitAudioContext;if(!C)throw Error('Web Audio unavailable');
  a.ctx=new C();const c=a.ctx;a.master=c.createGain();a.master.gain.value=0;a.master.connect(c.destination);
  for(const id of ['ambient','traffic']){const bus=c.createGain();bus.connect(a.master);a.buses[id]=bus;}
  const noise=c.createBuffer(1,c.sampleRate*3,c.sampleRate),samples=noise.getChannelData(0);
  let rng=climateState.seed|0;for(let i=0;i<samples.length;i++){rng=(Math.imul(rng,1664525)+1013904223)|0;samples[i]=(rng>>>0)/2147483648-1;}
  const specs=[['wind','noise',320],['rain','noise',2600],['water','noise',990],['market','noise',650],['bird','sine',2300],['works','sawtooth',66],['engine','triangle',58],['bike','sawtooth',88],['bus','triangle',44],['horn','sine',310],['siren','sine',710],['tyres','noise',1040],['brakes','noise',2100],['crowd','noise',420],['birdReply','sine',2950],['city','noise',185],['rickshaw','loop',1800],['diesel','loop',750],['teacups','loop',5400],['crickets','loop',5400]];
  for(const [name,type,freq] of specs){
   const src=type==='noise'||type==='loop'?c.createBufferSource():c.createOscillator(),filter=c.createBiquadFilter();
   if(type==='noise'||type==='loop'){src.buffer=type==='noise'?noise:streetLoop(c,name);src.loop=true;}else{src.type=type;src.frequency.value=freq;}
   filter.type=type==='noise'?'bandpass':'lowpass';filter.frequency.value=type==='noise'?freq:Math.max(700,freq*2.5);
   const gain=c.createGain(),pan=c.createStereoPanner();gain.gain.value=0;src.connect(filter);filter.connect(gain);gain.connect(pan);pan.connect(a.buses[['engine','bus','bike','horn','siren','tyres','brakes','rickshaw','diesel'].includes(name)?'traffic':'ambient']);src.start();
   a.voices.push({name,src,gain,pan,freq});
  }
 }
 await a.ctx.resume();a.on=!a.on;a.last=-1;
 if(a.on)updateSound();else a.master.gain.setTargetAtTime(0,a.ctx.currentTime,.06);
 return a.on;
}
function updateSound(){
 const a=soundscape;if(!a.on||!a.ctx)return;const c=a.ctx,now=c.currentTime;if(now-a.last<.045)return;a.last=now;
 const value=id=>Number(document.getElementById(id).value);
 a.master.gain.setTargetAtTime(value('masterVol')*.90,now,.035);for(const k of ['ambient','traffic'])a.buses[k].gain.setTargetAtTime(value(k+'Vol'),now,.045);
 const t=now;
 const distance=p=>Math.hypot(p[0]-eye[0],p[1]-eye[2],(p[2]||0)-eye[1]);
 const nearest=arr=>arr.reduce((best,p)=>!best||distance(p)<distance(best)?p:best,null);
 const lanes={};
 for(const vehicle of (typeof trafficFleet==='function'?trafficFleet():cars)){
  if(vehicle.stored)continue;
  const [x,y,z]=curveAt(vehicle).p,point=[x,z,y];
  if(distance(point)>210)continue;
  const key=vehicle.kind==='bus'?'bus':vehicle.kind==='bike'?'bike':vehicle.kind==='rickshaw'?'rickshaw':'engine';
  if(!lanes[key]||distance(point)<distance(lanes[key].point))lanes[key]={vehicle,point};
 }
 const moving=Object.values(lanes).filter(unit=>unit.vehicle.velocity>1);
 const rolling=moving.reduce((best,unit)=>!best||distance(unit.point)<distance(best.point)?unit:best,null);
 const bus=lanes.bus?.vehicle;
 if(bus!==a.lastBus){a.lastBus=bus;a.busRolling=false;a.hissUntil=0;}
 if(bus?.velocity>2.4)a.busRolling=true;
 if(bus&&bus.velocity<.6&&a.busRolling){a.hissUntil=t+.85;a.busRolling=false;}
 const canal=nearest(waterSegments.filter(s=>Math.abs(s.a[0]-eye[0])+Math.abs(s.a[1]-eye[2])<400).map(s=>s.a));
 const markets=[life.tea&&[life.tea.x,life.tea.z],highStreet?.stops[1],quarters.find(q=>q.id==='mandi')?.center].filter(Boolean);
 const market=nearest(markets),garden=nearest(parks.map(p=>[p.x,p.z]));
 const bird=garden&&(!canal||distance(garden)<distance(canal))?garden:canal;
 const pulse=(period,phase,width)=>{const u=((t+phase)%period)/width;return u<1?Math.sin(Math.PI*u)**2:0;};
 const tea=life.tea&&[life.tea.x,life.tea.z];
 const locations={rickshaw:lanes.rickshaw?.point,diesel:lanes.bus?.point,teacups:tea,crickets:bird,water:canal,market,crowd:market,bird,birdReply:bird,works:newPlaces.construction,
  engine:lanes.engine?.point,bus:lanes.bus?.point,bike:lanes.bike?.point,horn:lanes.engine?.point,
  tyres:rolling?.point,brakes:lanes.bus?.point,siren:nearest(liveEffects('siren').map(e=>[e.x,e.z]))};
 const marketActivity=activityAt('market'),daylight=1-air.dark;
 const levels={rickshaw:.27,diesel:.18,teacups:.17*marketActivity,crickets:.085*air.dark,
  city:.045/(1+Math.max(0,eye[1])/175),wind:.13*climateState.weather.wind,
  rain:.32*climateState.weather.rain,water:.17,market:.14*marketActivity,crowd:.13*marketActivity*(.55+.45*Math.sin(t*2.1)**2),
  bird:.07*daylight*(pulse(3.6,0,.42)+pulse(3.6,.52,.24)),birdReply:.048*daylight*pulse(3.6,2.3,.45),
  works:.028*activityAt('construction'),engine:.13,bike:.065,bus:.17,
  tyres:.11*Math.min(1,(rolling?.vehicle.velocity||0)/11)*(1+climateState.weather.rain*.55),
  brakes:Math.max(0,(a.hissUntil||0)-t)*.34,
  horn:lanes.engine?.vehicle.velocity<1?.07*(pulse(10.8,1,.27)+.66*pulse(10.8,.6,.20)):0,siren:.13};
 for(const voice of a.voices){
  const k=voice.name,p=locations[k],dx=p?p[0]-eye[0]:0,dz=p?p[1]-eye[2]:0;
  const range=p?distance(p):0;
  let level=levels[k];
  if(!p&&!['wind','rain','city'].includes(k))level=0;
  if(p)level/=1+(range/(k==='siren'?90:k==='bird'||k==='birdReply'?48:30))**2;
  if(climateState.mode==='off'&&k!=='siren')level=0;
  voice.pan.pan.setTargetAtTime(Math.max(-1,Math.min(1,(dx*Math.cos(cam.yaw)-dz*Math.sin(cam.yaw))/Math.max(5,range)))*(cam.street?-1:1),now,.045);
  voice.gain.gain.setTargetAtTime(level,now,.04);
  if((k==='rickshaw'||k==='diesel')&&voice.src.playbackRate){
   const vehicle=k==='diesel'?bus:lanes.rickshaw?.vehicle;
   voice.src.playbackRate.setTargetAtTime(.92+.055*Math.min(22,vehicle?.velocity||0),now,.055);
  }
  if(voice.src.frequency){
   const speed=lanes[k]?.vehicle.velocity||0;
   const pitch=lanes[k]?1+.055*Math.min(22,speed):1;
   const wobble=k==='siren'?.36*Math.sin(t*2):k.startsWith('bird')?.13*Math.sin(t*17):.022*Math.sin(t*4.1);
   voice.src.frequency.setTargetAtTime(voice.freq*(pitch+wobble),now,.08);
  }
 }
}

window.addEventListener('pagehide',()=>{if(!soundscape.ctx)return;for(const v of soundscape.voices){v.src.stop();v.src.disconnect();v.pan.disconnect();}soundscape.ctx.close();Object.assign(soundscape,{ctx:null,on:false,master:null,buses:{},voices:[],last:-1});});
