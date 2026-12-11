'use strict';
// V37/V38/V40 AI agent bridge (Phases A, B and C). Phase C adds the power state to telemetry, the Energy Agent's
// actions, and the Evaluator's verdicts (Evaluations tab). The browser simulation stays authoritative for vehicle movement and signal
// phases; this module mirrors that state to the Python backend, sends operator-triggered incidents, and shows
// what the backend's agents actually report. It never invents agent activity: everything in the monitor comes
// from backend events. Off in ?preview and when WebSocket is unavailable.
const AGENTS_ON=typeof WebSocket!=='undefined'&&typeof location!=='undefined'&&!/[?&]preview\b/.test(location.search||'');
const agentHub={
 url:'',ws:null,status:'offline',everConnected:false,retryTimer:0,retries:0,telemetryTimer:0,ref:0,
 agents:new Map(),incidents:new Map(),messages:[],tools:new Map(),timeline:[],state:null,llm:null,
 scenario:'road_accident',target:null,picking:false,selectedIncident:'',tab:'report',memAgent:'coordinator',
 markers:new Map(),panel:null,dirty:false,notice:'',actions:new Map(),approvalMode:'operator',approvalChime:0,
 evaluations:new Map(),knowledge:null,etaCalibration:1,
 plans:new Map(),plannerMode:'rcca',bench:null
};
const AGENT_SCENARIOS={
 road_accident:{label:'Road accident',accepts:['road','junction'],hint:'Click a road on the map, or pick a traffic light from the list.'},
 building_fire:{label:'Building fire',accepts:['building'],hint:'Click a building on the map, or pick a place from the list.'},
 power_outage:{label:'Power cut',accepts:['power_zone'],hint:'Pick a power area from the list, or click any building in it.'},
 traffic_congestion:{label:'Traffic jam',accepts:['road','junction'],hint:'Click a road on the map, or pick a traffic light from the list.'},
 compound:{label:'Big emergency',accepts:['building'],hint:'Click a building: it catches fire, its road is blocked and its area loses power.'}
};
const AGENT_ICONS={
 perception:'<circle cx="12" cy="12" r="3"/><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/>',
 orchestration:'<circle cx="12" cy="5" r="2.2"/><circle cx="5" cy="18" r="2.2"/><circle cx="19" cy="18" r="2.2"/><path d="M12 7.2v4.3M12 11.5l-6 4.6M12 11.5l6 4.6"/>',
 traffic:'<rect x="8" y="2.5" width="8" height="19" rx="2.5"/><circle cx="12" cy="7" r="1.3"/><circle cx="12" cy="12" r="1.3"/><circle cx="12" cy="17" r="1.3"/>',
 routing:'<circle cx="6" cy="18" r="2.2"/><circle cx="18" cy="6" r="2.2"/><path d="M8 17h5a3 3 0 0 0 0-6h-2a3 3 0 0 1 0-6h5"/>',
 response:'<path d="M3 16V9h10v7M13 11h4l3 3v2h-7"/><circle cx="7" cy="17.5" r="1.7"/><circle cx="16.5" cy="17.5" r="1.7"/><path d="M8 10.5v3M6.5 12h3"/>',
 energy:'<path d="M13.5 2.5L5 13.5h6.2l-1 8 8.3-11h-6.2z"/>',
 knowledge:'<path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v15H6.5A2.5 2.5 0 0 0 4 20.5z"/><path d="M4 20.5A2.5 2.5 0 0 1 6.5 18H20v3H6.5"/>',
 evaluation:'<path d="M4 20V10M10 20V4M16 20v-7M21 20H3"/>'
};
const AGENT_STATUS_COL={idle:'#94a3b8',active:'#3b82f6',processing:'#f59e0b',completed:'#22c55e',failed:'#ef4444',unavailable:'#64748b'};

function agentEsc(s){return String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
function agentTime(ts){const d=new Date((ts||0)*1000);return d.toLocaleTimeString([], {hour:'2-digit',minute:'2-digit',second:'2-digit'});}
function agentBackendUrl(){
 const q=new URLSearchParams(location.search).get('backend');
 let saved='';try{saved=localStorage.getItem('urbanmind.backend')||'';}catch{}
 return (q||saved||'http://127.0.0.1:8000').replace(/\/$/,'');
}

// ---------- City state sent to the backend (the browser simulation is authoritative) ----------
function agentCityStatic(){
 return {source:'threejs',
  roads:roads.map(r=>({id:r.index,x1:r.x1,z1:r.z1,x2:r.x2,z2:r.z2,w:r.w,len:r.len,major:!!r.major,one_way:Number(r.oneWay)||0,a:String(r.a),b:String(r.b),kind:r.kind||null,bridge:!!r.bridge})),
  junctions:junctions.map(j=>({id:j.id,x:j.x,z:j.z,phase:j.phase||'',mode:j.mode||'auto'})),
  facilities:facilities.map(f=>({id:f.id,type:f.type,name:f.name,zone:f.zone||null,x:f.x,z:f.z})),
  power_zones:powerZones.map(p=>({id:p.id,substation:p.substation,powered:p.powered!==false,supplies:p.supplies||[]})),
  buildings:footprints.map((b,i)=>({id:'B-'+i,x:b.x,z:b.z,w:b.w,d:b.d,h:b.h||0,rot:b.rot||0,type:b.type||''}))};
}
function agentTelemetry(){
 const fleet=typeof trafficFleet==='function'?trafficFleet():cars,vehicles=[];
 for(const v of fleet){
  if(!v.road)continue;
  let x,z;if(typeof curveAt==='function'){const p=curveAt(v).p;x=p[0];z=p[2];}else{x=(v.road.x1+v.road.x2)/2;z=(v.road.z1+v.road.z2)/2;}
  vehicles.push({id:v.id,kind:v.kind,road:v.road.index,t:+v.t.toFixed(4),sign:v.sign||1,x:+x.toFixed(1),z:+z.toFixed(1),speed:+(v.velocity||0).toFixed(2),service:v.service||null,ambient:!!v.ambient});
 }
 const closures=typeof marketWorks!=='undefined'&&marketWorks?.closed&&marketWorks.road?[marketWorks.road.index]:[];
 if(typeof responseClosureList==='function')for(const k of responseClosureList())if(!closures.includes(k))closures.push(k);
 const power=typeof responsePowerState==='function'?responsePowerState():undefined;
 return {sim_time:+(typeof signalClock!=='undefined'?signalClock:0).toFixed(2),vehicles,signals:junctions.map(j=>({id:j.id,phase:j.phase||'',mode:j.mode||'auto',split:j.split||18})),closures,power};
}

// ---------- Connection ----------
function agentSend(type,data){
 const ws=agentHub.ws;if(!ws||ws.readyState!==1)return 0;
 const ref=++agentHub.ref;ws.send(JSON.stringify({type,data,ref}));return ref;
}
function agentConnect(){
 if(!AGENTS_ON||agentHub.ws&&agentHub.ws.readyState<2)return;
 clearTimeout(agentHub.retryTimer);
 agentHub.url=agentBackendUrl();agentHub.status='connecting';agentRender();
 let ws;try{ws=new WebSocket(agentHub.url.replace(/^http/,'ws')+'/ws');}catch{agentHub.status='offline';agentScheduleRetry();return;}
 agentHub.ws=ws;
 ws.onopen=()=>{
  agentHub.status='online';agentHub.everConnected=true;agentHub.retries=0;
  try{localStorage.setItem('urbanmind.agents','on');}catch{}
  agentSend('city.static',agentCityStatic());
  clearInterval(agentHub.telemetryTimer);
  agentHub.telemetryTimer=setInterval(()=>{if(!(typeof paused!=='undefined'&&paused))agentSend('city.telemetry',agentTelemetry());},1000);
  agentRender();
 };
 ws.onmessage=e=>{let m;try{m=JSON.parse(e.data);}catch{return;}agentHandle(m);};
 ws.onclose=()=>{clearInterval(agentHub.telemetryTimer);agentHub.ws=null;agentHub.status='offline';agentRender();agentScheduleRetry();};
 ws.onerror=()=>{};
}
// Retry while the monitor is open, or a few times after a dropped connection.
function agentScheduleRetry(){
 const open=agentHub.panel&&!agentHub.panel.hidden;
 if(!open&&(!agentHub.everConnected||agentHub.retries>=3))return;
 agentHub.retries++;agentHub.retryTimer=setTimeout(agentConnect,open?4000:8000);
}

// ---------- Backend events ----------
function agentHandle(m){
 const d=m.data||{};
 switch(m.type){
  case 'hello':
   agentHub.agents=new Map(d.agents.map(a=>[a.name,a]));agentHub.state=d.state;agentHub.llm=d.llm;
   agentHub.incidents=new Map((d.incidents||[]).map(i=>[i.id,i]));
   agentHub.messages=[];agentHub.tools=new Map();agentHub.timeline=[];
   agentHub.actions=new Map((d.actions||[]).map(a=>[a.id,a]));agentHub.approvalMode=d.approval_mode||'operator';
   agentHub.evaluations=new Map((d.evaluations||[]).map(e=>[e.id,e]));agentHub.knowledge=d.knowledge||null;agentHub.etaCalibration=d.eta_calibration||1;
   agentHub.plans=new Map((d.plans||[]).map(r=>[r.incident_id,r]));agentHub.plannerMode=d.planner_mode||'rcca';agentHub.bench=d.benchmark||null;
   if(typeof insightHello==='function')insightHello(d);
   for(const ev of d.recent||[])agentRecord(ev,false);
   incidentScenes.clear();
   for(const inc of agentHub.incidents.values()){agentSyncMarker(inc,false);if(inc.status!=='closed')agentAddScene(inc,false);}
   break;
  case 'city.ack':case 'state.summary':agentHub.state=d;if(d.knowledge)agentHub.knowledge=d.knowledge;break;
  case 'telemetry.ack':if(agentHub.state)agentHub.state.version=d.version;return;
  case 'incident.result':agentHub.notice=d.status==='duplicate'?'This problem is already open as '+d.incident.id+'.':'Problem '+d.incident.id+' started. The agents are working on it.';break;
  case 'error':agentHub.notice='Problem: '+(d.message||'something went wrong');break;
  case 'pong':return;
  // An approved action from the backend's executor: apply it to this simulation and acknowledge.
  case 'action.execute':{const r=typeof responseExecute==='function'?responseExecute(d):{ok:false,detail:'executor module missing'};agentSend('action.ack',{action_id:d.action_id,ok:r.ok,detail:r.detail});break;}
  case 'incident.closed':break;
  default:agentRecord(m,true);
 }
 agentRender();
}
function agentRecord(ev,live){
 const d=ev.data||{};
 if(typeof storyLive==='function')storyLive(ev);
 if(typeof insightRecord==='function'&&insightRecord(ev))return;
 if(ev.incident_id||d.incident_id)agentHub.timeline.push(ev);
 if(agentHub.timeline.length>600)agentHub.timeline.splice(0,agentHub.timeline.length-600);
 if(ev.type==='agent.status')agentHub.agents.set(d.name,d);
 else if(ev.type==='agent.message'){agentHub.messages.push(d);if(d.sender==='evaluator'&&d.recipient==='routing'&&d.data?.factor)agentHub.etaCalibration=d.data.factor;if(agentHub.messages.length>120)agentHub.messages.shift();}
 else if(ev.type==='tool.call'){agentHub.tools.set(d.id,d);if(agentHub.tools.size>80)agentHub.tools.delete(agentHub.tools.keys().next().value);}
 else if(ev.type==='approval.mode')agentHub.approvalMode=d.mode;
 else if(ev.type==='plan.compared'&&d.incident_id)agentHub.plans.set(d.incident_id,d);
 else if(ev.type==='planner.mode')agentHub.plannerMode=d.mode;
 else if(ev.type==='benchmark.status'){agentHub.bench=d;if(live&&!d.running&&d.latest&&!d.error)agentHub.notice='The test is finished. See the results under Results.';}
 else if(ev.type==='evaluation.created'&&d.evaluation){
  agentHub.evaluations.set(d.evaluation.id,d.evaluation);if(agentHub.evaluations.size>200)agentHub.evaluations.delete(agentHub.evaluations.keys().next().value);
 }
 else if(ev.type.startsWith('action.')&&d.action){
  agentHub.actions.set(d.action.id,d.action);
  if(live&&ev.type==='action.proposed'&&agentHub.approvalMode==='operator'&&performance.now()-agentHub.approvalChime>2500){
   agentHub.approvalChime=performance.now();agentAlertSound('approval');
   agentHub.notice=d.action.incident_id+': the agents suggest some steps. Approve or reject them under Problems.';
  }
  if(live&&ev.type==='action.executed'&&d.action.type==='dispatch_unit')agentAlertSound('dispatch');
 }
 else if(ev.type==='incident.created'||ev.type==='incident.updated'||ev.type==='incident.duplicate'){
  const inc=d.incident,was=agentHub.incidents.get(inc.id)?.status;agentHub.incidents.set(inc.id,inc);
  agentSyncMarker(inc,live&&ev.type==='incident.created');
  if(live&&inc.status==='closed'&&was&&was!=='closed')agentHub.notice=inc.id+' is closed. Open How solved to see how the agents solved it.';
  if(inc.status==='closed'){agentRemoveScene(inc.id);if(typeof responseRelease==='function')responseRelease(inc.id);}else agentAddScene(inc,live&&ev.type==='incident.created');
  if(live&&ev.type==='incident.created'){agentHub.selectedIncident=inc.id;agentHub.tab='problems';agentAlertSound(inc.type);agentAlertBanner(inc,false);}
  if(live&&ev.type==='incident.duplicate'){agentAlertSound('duplicate');agentAlertBanner(inc,true);}
 }
}

// ---------- Incident markers and camera ----------
const AGENT_TYPE_LABEL={road_accident:'Road accident',building_fire:'Building fire',power_outage:'Power cut',traffic_congestion:'Traffic jam',compound:'Big emergency'};
function agentSyncMarker(inc,fly){
 const have=agentHub.markers.get(inc.id);
 if(inc.status==='closed'){
  if(have){have.el?.remove();const i=labels.indexOf(have);if(i>=0)labels.splice(i,1);agentHub.markers.delete(inc.id);if(typeof sortMarkers==='function')sortMarkers();}
  return;
 }
 if(!have&&typeof addMarkerLabel==='function'){
  const roof=inc.type==='building_fire'||inc.type==='compound'?(agentSceneParts(inc).find(p=>p.h)?.h||10):0;
  const a=addMarkerLabel({x:inc.location.x,y:16+roof,z:inc.location.z,text:(AGENT_TYPE_LABEL[inc.type]||inc.type)+' · '+inc.id,color:'#dc2626',kind:'incident',category:'incident'});
  if(typeof decorateMarker==='function')decorateMarker(a);
  a.el?.classList.add('mk-incident');
  a.el?.addEventListener('click',()=>agentFly(inc.id));
  agentHub.markers.set(inc.id,a);if(typeof sortMarkers==='function')sortMarkers();
 }
 if(fly)agentFly(inc.id);
}
function agentFly(id){
 const inc=agentHub.incidents.get(id);if(!inc||typeof focusPlace!=='function')return;
 focusPlace({x:inc.location.x,z:inc.location.z,name:(AGENT_TYPE_LABEL[inc.type]||inc.type)+' · '+inc.location.name,type:'Incident (simulated)',id:inc.id,kind:'landmark',zone:inc.location.zone||null,w:70,d:70,h:16},{duration:2.2});
}

// ---------- Picking a target on the map ----------
function agentPointInFootprint(b,x,z){
 const c=Math.cos(-(b.rot||0)),s=Math.sin(-(b.rot||0)),dx=x-b.x,dz=z-b.z,u=dx*c-dz*s,v=dx*s+dz*c;
 return Math.abs(u)<=b.w/2&&Math.abs(v)<=b.d/2;
}
// tol: how far (in metres) a click may miss; it grows with zoom so thin roads stay clickable.
function agentPickAt(x,z,tol=8){
 tol=Math.max(8,Math.min(150,tol));
 const accepts=AGENT_SCENARIOS[agentHub.scenario].accepts;
 if(accepts.includes('building')||accepts.includes('power_zone')){
  let best=-1,area=Infinity;
  for(let i=0;i<footprints.length;i++){const b=footprints[i];if(agentPointInFootprint(b,x,z)&&b.w*b.d<area){area=b.w*b.d;best=i;}}
  if(best<0)for(let i=0;i<footprints.length;i++){const b=footprints[i],d=Math.hypot(x-b.x,z-b.z)-Math.max(b.w,b.d)/2;if(d<tol&&d<area){area=d;best=i;}}
  if(best>=0){
   const b=footprints[best],fac=facilities.find(f=>Math.abs(f.x-b.x)<1&&Math.abs(f.z-b.z)<1);
   if(accepts.includes('power_zone')){
    const zone=fac?.zone||(typeof zoneNear==='function'?zoneNear(b.x,b.z)?.zone:null);
    return zone?{kind:'power_zone',id:zone,name:'Power area '+zone+' (around '+(fac?fac.name:'building B-'+best)+')'}:null;
   }
   return fac?{kind:'building',id:fac.id,name:fac.name+' ('+fac.id+')'}:{kind:'building',id:'B-'+best,name:(b.type?b.type[0].toUpperCase()+b.type.slice(1):'Building')+' B-'+best};
  }
  return null;
 }
 let best=null,dist=Infinity;
 for(const r of roads){
  if(r.bridge)continue;const dx=r.x2-r.x1,dz=r.z2-r.z1,l2=dx*dx+dz*dz||1,t=Math.max(0,Math.min(1,((x-r.x1)*dx+(z-r.z1)*dz)/l2));
  const d=Math.hypot(x-(r.x1+t*dx),z-(r.z1+t*dz))-r.w/2;if(d<dist){dist=d;best=r;}
 }
 return best&&dist<tol?{kind:'road',id:String(best.index),name:(best.major?'Main road ':'Street ')+best.index,x:+x.toFixed(1),z:+z.toFixed(1)}:null;
}
// A click on a map label picks the place the label names (junction, facility), not the ground behind it.
function agentPickLabel(a){
 const accepts=AGENT_SCENARIOS[agentHub.scenario].accepts,text=a.text||'';
 const j=junctions.find(j=>text===j.id||text.startsWith(j.id+' '));
 if(j&&accepts.includes('junction'))return {kind:'junction',id:j.id,name:'Traffic light '+j.id};
 const fac=facilities.find(f=>text.startsWith(f.name+' · '+f.id));
 if(fac&&accepts.includes('building'))return {kind:'building',id:fac.id,name:fac.name+' ('+fac.id+')'};
 if(fac&&accepts.includes('power_zone')&&fac.zone)return {kind:'power_zone',id:fac.zone,name:'Power area '+fac.zone+' (around '+fac.name+')'};
 return agentPickAt(j?j.x:a.x,j?j.z:a.z);
}
function agentInstallPicking(){
 let down=null;
 addEventListener('pointerdown',e=>{down=agentHub.picking&&e.button===0?[e.clientX,e.clientY]:null;},true);
 addEventListener('pointerup',e=>{
  if(!agentHub.picking||!down)return;
  const moved=Math.hypot(e.clientX-down[0],e.clientY-down[1]);down=null;
  if(e.target.closest?.('#agentPanel,.panel,.tools,#navigator,#activityPanel,#focusPanel'))return;
  if(moved>10){agentHub.notice='The map moved instead. Click once on a road or building without dragging the mouse.';agentRender();return;}
  const label=labels.find(a=>a.el&&a.el.contains&&a.el.contains(e.target));
  let t=null;
  if(label)t=agentPickLabel(label);
  else{const g=typeof groundPoint==='function'?groundPoint(e.clientX,e.clientY):null;const g2=g&&groundPoint(e.clientX+24,e.clientY);t=g&&agentPickAt(g[0],g[1],g2?Math.hypot(g2[0]-g[0],g2[1]-g[1]):8);}
  agentHub.justPicked=performance.now();
  agentHub.notice=t?'Chosen: '+t.name+'.':'Nothing to choose there. Click closer to a road or building, or press Esc.';
  if(t){agentHub.target=t;agentHub.picking=false;document.body.classList.remove('agent-picking');}
  agentRender();
 },true);
 addEventListener('keydown',e=>{if(e.key==='Escape'&&agentHub.picking){agentHub.picking=false;document.body.classList.remove('agent-picking');agentHub.notice='';agentRender();}});
}

// ---------- Monitor panel ----------
function agentTargetOptions(){
 const accepts=AGENT_SCENARIOS[agentHub.scenario].accepts,opts=[];
 if(accepts.includes('building'))for(const f of facilities)opts.push(['building',f.id,f.name+' ('+f.id+')']);
 if(accepts.includes('power_zone'))for(const p of powerZones)opts.push(['power_zone',p.id,'Power area '+p.id+' (substation '+p.substation+')']);
 if(accepts.includes('junction'))for(const j of junctions)opts.push(['junction',j.id,'Traffic light '+j.id]);
 return opts;
}
function agentTrigger(){
 const t=agentHub.target;if(!t)return;
 const sev=+(document.getElementById('agSeverity')?.value||3);
 if(!agentSend('incident.create',{type:agentHub.scenario,target:{kind:t.kind,id:t.id,name:t.name,x:t.x??null,z:t.z??null},severity:sev})){agentHub.notice='Not connected. Start the backend first.';agentRender();return;}
 agentHub.notice='Sent. The Vision Agent is looking at it...';agentRender();
}
function agentRender(){if(agentHub.dirty)return;agentHub.dirty=true;requestAnimationFrame(()=>{agentHub.dirty=false;agentDraw();});}
// Sections at the top of the monitor: one is shown at a time, so the panel stays short.
const AGENT_TABS=[['report','New problem'],['problems','Problems'],['story','How solved'],['agents','Agents'],['evaluations','Results'],
 ['messages','Messages'],['reasoning','Reasoning'],['beliefs','Beliefs'],['knowledge','Knowledge'],['swarm','Swarm'],['timeline','Log'],['tools','Tools'],['memory','Memory']];
const AGENT_ROLE={vision:'Spots problems in the city',coordinator:'Leads the team and shares out the work',emergency:'Sends ambulances, fire engines and police',
 routing:'Finds the fastest roads',traffic:'Controls traffic lights and closes roads',knowledge:'Knows the city and the safety rules',
 energy:'Handles electricity: generators and power from nearby areas',evaluator:'Checks how well it went, and learns from it'};
const AGENT_STATE_WORD={idle:'waiting',active:'working',processing:'thinking',completed:'done',failed:'failed',unavailable:'off'};
const AGENT_INC_STATUS={detected:'just found',coordinating:'agents are planning',awaiting_specialists:'agents are planning',awaiting_approval:'waiting for you',
 responding:'help is on the way',on_scene:'help has arrived',stabilised:'under control',closed:'closed',failed:'failed'};
function agentSetHtml(el,html){if(el._html!==html){el.innerHTML=html;el._html=html;}}
function agentDraw(){
 const p=agentHub.panel;if(!p||p.hidden)return;
 const st=agentHub.status,s=agentHub.state;
 const $=id=>document.getElementById(id);
 $('agSound').textContent=agentAudio.on?'Sound: on':'Sound: off';
 $('agMode').textContent=agentHub.approvalMode==='auto'?'Auto-approve is ON':'You approve each step';$('agMode').classList.toggle('auto',agentHub.approvalMode==='auto');$('agMode').disabled=st!=='online';$('agSound').classList.toggle('off',!agentAudio.on);
 $('agConn').className='ag-pill '+st;$('agConn').textContent=st==='online'?'Connected':st==='connecting'?'Connecting...':'Not connected';
 $('agMeta').textContent=st==='online'&&s?('Watching '+s.roads+' roads and '+s.vehicles+' vehicles.'):
  st==='offline'?'Start the backend first: double-click backend/START-BACKEND.bat. It connects by itself.':'';
 $('agNotice').textContent=agentHub.notice;$('agNotice').hidden=!agentHub.notice;
 // section buttons
 const active=[...agentHub.incidents.values()].filter(i=>i.status!=='closed'),waiting=[...agentHub.actions.values()].filter(a=>a.status==='awaiting_operator').length;
 for(const b of p.querySelectorAll('[data-tab]')){
  const t=b.dataset.tab;b.classList.toggle('on',t===agentHub.tab);
  if(t==='problems'){b.innerHTML='Problems'+(waiting?' <span class="ag-badge wait">'+waiting+'</span>':active.length?' <span class="ag-badge">'+active.length+'</span>':'');}
 }
 const tab=agentHub.tab;
 $('agSecReport').hidden=tab!=='report';$('agSecProblems').hidden=tab!=='problems';$('agBody').hidden=tab==='report'||tab==='problems';
 // new problem
 for(const b of p.querySelectorAll('[data-sc]'))b.classList.toggle('on',b.dataset.sc===agentHub.scenario);
 const sc=AGENT_SCENARIOS[agentHub.scenario],t=agentHub.target,ok=t&&sc.accepts.includes(t.kind);
 $('agHint').textContent=sc.hint;
 $('agTarget').textContent=ok?t.name:'No place chosen yet';$('agTarget').classList.toggle('none',!ok);
 $('agPick').textContent=agentHub.picking?'Click the map... (Esc)':'Choose on map';$('agPick').classList.toggle('on',agentHub.picking);
 const sel=$('agChoose'),opts=agentTargetOptions(),sig=agentHub.scenario;
 if(sel.dataset.sig!==sig){sel.dataset.sig=sig;sel.innerHTML='<option value="">Or pick from this list...</option>'+opts.map(o=>'<option value="'+agentEsc(o[0]+'|'+o[1])+'">'+agentEsc(o[2])+'</option>').join('');}
 sel.hidden=!opts.length;
 $('agGo').disabled=!(ok&&st==='online');
 // problems: open ones with the agents' suggestions, then closed ones
 if(tab==='problems'){
  const list=active.sort((a,b)=>b.created_at-a.created_at),closed=[...agentHub.incidents.values()].filter(i=>i.status==='closed').sort((a,b)=>(b.updated_at||0)-(a.updated_at||0));
  agentSetHtml($('agIncidents'),(list.length?list.map(i=>'<div class="ag-incw"><div class="ag-inc"><div><b>'+agentEsc(i.id)+'</b> '+agentEsc(AGENT_TYPE_LABEL[i.type])+' <span class="ag-chip">'+agentEsc(AGENT_INC_STATUS[i.status]||i.status)+'</span><div class="ag-sub">'+agentEsc(i.location.name)+'</div></div><div class="ag-incb"><button data-fly="'+agentEsc(i.id)+'">Show on map</button><button data-close="'+agentEsc(i.id)+'">Close</button></div></div>'+
   '<button class="ag-how" data-story="'+agentEsc(i.id)+'">How the agents are solving it ›</button>'+agentPlanHtml(i)+agentActionsHtml(i)+'</div>').join(''):'<div class="ag-empty">No open problems. Start one under <b>New problem</b>.</div>')+
   (closed.length?'<div class="ag-closed"><h3>Closed problems</h3>'+closed.slice(0,8).map(i=>'<div class="ag-crow"><span><b>'+agentEsc(i.id)+'</b> '+agentEsc(AGENT_TYPE_LABEL[i.type])+' · '+agentEsc(i.location.name)+'</span><button class="ag-how" data-story="'+agentEsc(i.id)+'">How solved ›</button></div>').join('')+'</div>':''));
 }
 const body=$('agBody');
 if(tab==='agents')agentSetHtml(body,[...agentHub.agents.values()].map(a=>'<div class="ag-agent"><span class="ag-ico" style="--c:'+(AGENT_STATUS_COL[a.status]||'#94a3b8')+'"><svg viewBox="0 0 24 24">'+(AGENT_ICONS[a.category]||'')+'</svg></span><div class="ag-main"><div class="ag-row"><b>'+agentEsc(a.title)+'</b><span class="ag-st '+agentEsc(a.status)+'">'+agentEsc(AGENT_STATE_WORD[a.status]||a.status)+'</span></div><div class="ag-sub">'+agentEsc(AGENT_ROLE[a.name]||a.agent_type)+'<span class="ag-type">'+agentEsc(a.agent_type)+'</span></div>'+(a.task&&a.status!=='idle'?'<div class="ag-sum">Now: '+agentEsc(a.task)+(a.incident_id?' ('+agentEsc(a.incident_id)+')':'')+'</div>':'')+'</div></div>').join(''));
else if(typeof insightHtml==='function'&&insightHtml(tab,body)){}
 else if(tab==='story')agentSetHtml(body,typeof storyHtml==='function'?storyHtml():'<div class="ag-empty">story.js is missing.</div>');
 else if(tab==='messages')agentSetHtml(body,agentMessagesHtml());
 else if(tab==='timeline'){
  const ids=[...agentHub.incidents.keys()];if(!agentHub.selectedIncident&&ids.length)agentHub.selectedIncident=ids.at(-1);
  const evs=agentHub.timeline.filter(e=>(e.incident_id||e.data?.incident_id)===agentHub.selectedIncident&&e.type!=='tool.call');
  agentSetHtml(body,'<div class="ag-sub" style="margin-bottom:4px">Everything that happened, in order. For a simpler version, open <b>How solved</b>.</div><select id="agIncSel">'+ids.map(i=>'<option'+(i===agentHub.selectedIncident?' selected':'')+'>'+agentEsc(i)+'</option>').join('')+'</select>'+
   (evs.map(e=>'<div class="ag-ev"><span class="ag-t">'+agentTime(e.ts)+'</span> '+agentEsc(agentEventText(e))+'</div>').join('')||'<div class="ag-empty">Nothing yet for this problem.</div>'));
 }
 else if(tab==='tools')agentSetHtml(body,'<div class="ag-sub" style="margin-bottom:4px">The tools each agent used, with their inputs and results (for experts).</div>'+([...agentHub.tools.values()].reverse().map(c=>'<div class="ag-msg"><div class="ag-row"><b>'+agentEsc(agentTitle(c.agent))+' · '+agentEsc(c.tool)+'</b><span class="ag-st '+(c.status==='ok'?'completed':c.status==='error'?'failed':'processing')+'">'+agentEsc(c.status==='ok'?'done':c.status==='error'?'error':'running')+'</span></div><div class="ag-sub">'+agentEsc(JSON.stringify(c.args)).slice(0,160)+'</div>'+(c.result!=null?'<div class="ag-code">'+agentEsc(JSON.stringify(c.result)).slice(0,420)+'</div>':'')+'</div>').join('')||'<div class="ag-empty">No tools used yet.</div>'));
 else if(tab==='evaluations')agentSetHtml(body,agentEvaluationsHtml());
 else if(tab==='memory'){
  if(!$('agMemAgent')){
   body._html='';body.innerHTML='<div class="ag-sub" style="margin-bottom:6px">What an agent remembers: the current problem, past problems, facts, and what it has learned.</div><div class="ag-memctl"><select id="agMemAgent">'+[...agentHub.agents.values()].map(a=>'<option value="'+agentEsc(a.name)+'"'+(a.name===agentHub.memAgent?' selected':'')+'>'+agentEsc(a.title)+'</option>').join('')+'</select><select id="agMemInc"><option value="">All problems</option>'+[...agentHub.incidents.keys()].map(i=>'<option'+(i===agentHub.selectedIncident?' selected':'')+'>'+agentEsc(i)+'</option>').join('')+'</select><button id="agMemLoad">Show</button></div><div id="agMemOut" class="ag-empty">Choose an agent and press Show.</div>';
  }
 }
}
// Messages are shown as the packets the agents actually exchanged: sender, recipient, kind, content and data,
// exactly as the backend published them. The strip on top animates the latest hand-over.
const AGENT_KIND_COL={report:'#38bdf8',delegate:'#f59e0b',request:'#a78bfa',inform:'#94a3b8',notice:'#f87171',propose:'#22c55e'};
const AGENT_KIND_WORD={report:'report',delegate:'job',request:'question',inform:'info',notice:'warning',propose:'suggestion'};
function agentMsgPacket(m){
 const pad=k=>(k+':').padEnd(11,' '),open=agentHub.openMsgs&&agentHub.openMsgs.has(m.id);
 const keys=m.data&&typeof m.data==='object'?Object.keys(m.data):[];
 const data=keys.length?JSON.stringify(m.data,null,2):'{}';
 const line=(k,v,cls)=>'<span class="ag-pk">'+pad(k)+'</span>'+(cls?'<span class="'+cls+'">'+v+'</span>':v)+'\n';
 return '<div class="ag-packet" style="--k:'+(AGENT_KIND_COL[m.kind]||'#94a3b8')+'"><div class="ag-row"><span class="ag-kind">'+agentEsc(m.performative||AGENT_KIND_WORD[m.kind]||m.kind)+'</span><span class="ag-t">'+agentTime(m.ts)+'</span></div>'+
  '<pre class="ag-pkt">'+line('from',agentEsc(agentTitle(m.sender)),'ag-pv')+line('to',agentEsc(agentTitle(m.recipient)),'ag-pv')+line('type',agentEsc(AGENT_KIND_WORD[m.kind]||m.kind),'ag-pkind')+
  (m.performative?line('act',agentEsc(m.performative),'ag-pkind')+line('via',agentEsc((m.mechanism||'').replace(/_/g,' '))+(m.topic?' (topic '+agentEsc(m.topic)+')':''))+line('priority',agentEsc(m.priority))+line('version','v'+agentEsc(m.state_version))+(m.evidence&&m.evidence.length?line('evidence',agentEsc(m.evidence.join(', '))):'')+(m.in_reply_to?line('reply to',agentEsc(m.in_reply_to)):''):'')+
  (m.incident_id?line('problem',agentEsc(m.incident_id)):'')+line('message','"'+agentEsc(m.content)+'"','ag-pc')+
  '<span class="ag-pk">'+pad('details')+'</span>'+(keys.length?'<details data-msg="'+agentEsc(m.id)+'"'+(open?' open':'')+'><summary>{ '+agentEsc(keys.join(', '))+' }</summary>'+agentEsc(data)+'</details>':'{ }')+'</pre></div>';
}
// Keep a packet's data open across re-renders while new messages arrive.
if(typeof document!=='undefined'&&document.addEventListener)document.addEventListener('toggle',e=>{const d=e.target;if(!d.dataset||!d.dataset.msg)return;agentHub.openMsgs=agentHub.openMsgs||new Set();
 if(d.open)agentHub.openMsgs.add(d.dataset.msg);else agentHub.openMsgs.delete(d.dataset.msg);},true);
function agentMessagesHtml(){
 const list=agentHub.messages;if(!list.length)return '<div class="ag-empty">No messages yet. Start a problem to see the agents talk to each other.</div>';
 const m=list[list.length-1];
 const flow='<div class="ag-flow" style="--k:'+(AGENT_KIND_COL[m.kind]||'#94a3b8')+'"><div class="ag-flow-h">Last message</div><div class="ag-flow-row"><span class="ag-node">'+agentEsc(agentTitle(m.sender))+
  '</span><span class="ag-wire"><i></i><em>'+agentEsc(m.kind)+'</em></span><span class="ag-node">'+agentEsc(agentTitle(m.recipient))+'</span></div></div>';
 return flow+list.slice().reverse().map(agentMsgPacket).join('');
}
function agentTitle(n){return agentHub.agents.get(n)?.title||({all:'All agents',operator:'You',executor:'The city',policy_gate:'Safety check','auto-approval':'Auto-approve'})[n]||n;}
// ---------- Phase B: proposed actions, policy checks and operator approval ----------
const AGENT_ACTION_ORDER={dispatch_unit:0,set_route:1,backup_power:2,isolate_power:3,close_road:4,backfeed_zone:5,signal_priority:6};
const AGENT_ACTION_STATUS={awaiting_operator:'waiting for you',policy_rejected:'stopped by safety check',approved:'approved',rejected:'you said no',executing:'doing it',executed:'done',failed:'failed',released:'undone',proposed:'suggested'};
function agentActionLabel(a){
 if(typeof storyDo==='function')return storyDo(a);
 const p=a.params||{};
 if(a.type==='dispatch_unit')return 'Dispatch '+(p.label||'unit')+' '+p.unit+(p.eta_s!=null?' · ETA '+Math.round(p.eta_s)+' s':'');
 if(a.type==='set_route')return 'Route for '+p.unit+' · '+Math.round(p.length_m||0)+' m, '+(p.steps||[]).length+' road segments'+(p.eta_s!=null?' · '+Math.round(p.eta_s)+' s':'');
 if(a.type==='signal_priority')return 'Green '+p.axis+' at '+p.junction+(p.unit?' for '+p.unit:'')+' · '+p.hold_s+' s';
 if(a.type==='close_road')return 'Close road '+p.road+' to new traffic';
 if(a.type==='backup_power')return 'Start backup generator at '+(p.name||p.facility);
 if(a.type==='backfeed_zone')return 'Back-feed zone '+p.zone+' from '+p.from_zone+' · tie '+(p.tie||'')+(p.tie_m?' ('+Math.round(p.tie_m)+' m)':'');
 if(a.type==='isolate_power')return 'Isolate power to '+(p.name||p.target)+(p.hospital?' (hospital)':'');
 return a.type;
}
function agentActionsHtml(inc){
 const acts=[...agentHub.actions.values()].filter(a=>a.incident_id===inc.id).sort((a,b)=>AGENT_ACTION_ORDER[a.type]-AGENT_ACTION_ORDER[b.type]||a.created_at-b.created_at);
 if(!acts.length)return '';
 const waiting=acts.filter(a=>a.status==='awaiting_operator'),id=agentEsc(inc.id);
 const rows=acts.map(a=>{
  const checks=a.checks||[],bad=checks.filter(c=>!c.ok),res=a.result&&typeof a.result==='object'?a.result.detail:a.result;
  return '<div class="ag-act s-'+agentEsc(a.status)+'"><div class="ag-row"><b>'+agentEsc(agentActionLabel(a))+'</b><span class="ag-ast">'+agentEsc(AGENT_ACTION_STATUS[a.status]||a.status)+'</span></div>'+
   '<div class="ag-sub" title="'+agentEsc(a.rationale)+'">'+agentEsc(agentTitle(a.agent))+' · why: '+agentEsc(typeof storyWhy==='function'?storyWhy(a):a.rationale)+'</div>'+
   '<div class="ag-chk'+(bad.length?' bad':'')+'" title="'+agentEsc(checks.map(c=>(c.ok?'✓ ':'✗ ')+c.rule+': '+c.detail).join('\n'))+'">Safety check: '+(checks.length?(bad.length?'stopped. Needs: '+agentEsc(bad.map(c=>typeof storyCheckText==='function'?storyCheckText(c):c.rule).join('; ')):'passed ('+checks.length+' of '+checks.length+')'):'not checked yet')+
   (a.decided_by?' · '+agentEsc((a.status==='rejected'?'rejected':'approved')+' by '+(a.decided_by==='operator'?'you':'auto-approve')):'')+(res&&a.status!=='awaiting_operator'?' · '+agentEsc(res):'')+'</div>'+
   (a.status==='awaiting_operator'?'<div class="ag-actb"><button data-approve="'+id+'|'+agentEsc(a.id)+'">Approve</button><button data-reject="'+id+'|'+agentEsc(a.id)+'">Reject</button></div>':'')+'</div>';
 }).join('');
 return '<div class="ag-acts"><div class="ag-acth"><span>What the agents suggest</span>'+(waiting.length?'<span class="ag-wait">'+waiting.length+' waiting for you</span>':'')+'</div>'+rows+
  (waiting.length>1?'<div class="ag-actall"><button data-approveall="'+id+'">Approve all ('+waiting.length+')</button><button data-rejectall="'+id+'">Reject all</button></div>':'')+'</div>';
}
// ---------- Phase D: the plan check (RCCA) and the test results ----------
function agentPlanHtml(inc){
 const r=agentHub.plans.get(inc.id);if(!r||!Array.isArray(r.plans))return '';
 const key='plan-'+inc.id,open=agentHub.openMsgs&&agentHub.openMsgs.has(key),max=Math.max(0.001,...r.plans.map(p=>+p.loss||0));
 const facts=p=>typeof storyPlanFacts==='function'?storyPlanFacts(p).join(' · '):'';
 const rows=r.plans.map(p=>{
  const ch=p.id===r.chosen,ok=p.tested&&p.admissible;
  return '<div class="ag-plan'+(ch?' on':'')+(ok?'':' no')+'"><div class="ag-row"><b>'+(ch?'✓ ':'')+agentEsc(p.label)+'</b><span class="ag-t">'+(ok?'score '+(+p.loss).toFixed(2):'not allowed')+'</span></div>'+
   (ok?'<div class="ag-bar"><i style="width:'+Math.max(4,Math.round(100*(+p.loss||0)/max))+'%"></i></div>':'')+
   '<div class="ag-sub">'+agentEsc(ok?(facts(p)||p.idea):((p.reasons||[])[0]||''))+'</div></div>';
 }).join('');
 return '<details class="ag-pc" data-msg="'+agentEsc(key)+'"'+(open?' open':'')+'><summary>Plan check: tested '+r.plans.length+' plan'+(r.plans.length===1?'':'s')+', chose <b>'+agentEsc(r.chosen_label)+'</b>'+
  (r.needs_review?' <span class="ag-wait">check carefully</span>':'')+'</summary><div class="ag-sub" style="margin:4px 0 2px">Before asking you, the agents tried each plan in a copy of the city ('+((r.plans.find(p=>p.runs)||{}).runs||0)+' runs each). A lower score is better.</div>'+rows+'</details>';
}
const AGENT_BENCH_NAME={A_fixed_rules:'Fixed rules',B_independent:'Agents alone',C_adaptive:'Agents together',D_rcca:'Agents + plan check'};
function agentPlannerHtml(){
 const on=agentHub.plannerMode==='rcca',b=agentHub.bench||{},L=b.latest,num=(v,d=0)=>v==null?'-':(+v).toFixed(d);
 let h='<div class="ag-acts"><div class="ag-acth"><span>Test plans before acting</span><button id="agPlanner" class="ag-snd'+(on?'':' off')+'" title="Turn the plan check on or off">'+(on?'ON':'OFF')+'</button></div>'+
  '<div class="ag-sub">'+(on?'Before asking you, the agents try up to 3 plans in a copy of the city and pick the one with the best result and the lowest risk.':'Off: the agents\' plan goes to you without being tried first.')+'</div>'+
  '<div class="ag-acth" style="margin-top:9px"><span>Test results</span><button id="agBench" class="ag-snd"'+(b.running?' disabled':'')+'>'+(b.running?'Running '+(b.done||0)+' of '+(b.total||'?')+'...':'Run test')+'</button></div>';
 if(b.error)h+='<div class="ag-chk bad">The test failed: '+agentEsc(b.error)+'</div>';
 if(L&&L.summary){
  h+='<table class="ag-tbl"><tr><th>Way of working</th><th>Score</th><th>Help (s)</th><th>Risk</th></tr>'+Object.entries(AGENT_BENCH_NAME).map(([k,n])=>{const s=L.summary[k]||{};
   return '<tr'+(k==='D_rcca'?' class="on"':'')+'><td>'+agentEsc(n)+'</td><td>'+num(s.loss?.mean,2)+'</td><td>'+num(s.response_s?.mean)+'</td><td>'+num(s.cascade?.mean,1)+'</td></tr>';}).join('')+'</table>';
  const pl=L.paired?.loss,pr=L.paired?.response_s;
  if(pl&&pl.n)h+='<div class="ag-sub" style="margin-top:4px">With the plan check, the score was better in <b>'+pl.d_better+'</b> of '+pl.n+' tests, the same in '+pl.same+', worse in '+pl.d_worse+'.'+
   (pr&&pr.n?' Help arrived on average <b>'+Math.abs(pr.mean).toFixed(1)+' s '+(pr.mean>0?'later':'sooner')+'</b>.':'')+'</div>';
  h+='<div class="ag-sub">'+agentEsc(L.instances)+' tests, '+agentEsc(L.finished)+'. Lower is better. Measured in the simple test model, not in the real world.</div>';
 }else if(!b.running)h+='<div class="ag-empty" style="padding:4px 0">No test yet. Press Run test (about 2 minutes).</div>';
 return h+'</div>';
}
async function agentRunBench(){
 try{const r=await fetch(agentHub.url+'/api/benchmarks/run',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({seeds:3})});
  const d=await r.json();if(r.ok){agentHub.bench=d;agentHub.notice='The test is running. It takes about 2 minutes.';}else agentHub.notice='Could not start the test: '+(d.detail||r.status);
 }catch(err){agentHub.notice='Could not start the test: '+err.message;}
 agentRender();
}
// ---------- Phase C: the Evaluator's verdicts ----------
const AGENT_VERDICT_COL={good:'#22c55e',acceptable:'#eab308',poor:'#f97316',failed:'#ef4444',info:'#94a3b8'};
const AGENT_METRIC_LABEL={proposed:'suggested',executed:'done',policy_rejected:'stopped by safety check',operator_rejected:'you said no',failed:'failed',arrivals:'vehicles arrived',
 mean_proposal_to_execution_s:'average time to do a step (s)',shadow_predicted_s:'plan check expected (s)',shadow_error_pct:'plan check difference %',power_restored_s:'power back after (s)',duration_s:'total time (s)',predicted_s:'expected (s)',actual_s:'real (s)',error_pct:'difference %',waited_s:'waited (s)'};
const AGENT_TRIGGER_WORD={arrival:'vehicle arrived',timeout:'vehicle late',failure:'step failed',close:'final check'};
const AGENT_VERDICT_WORD={good:'good',acceptable:'ok',poor:'poor',failed:'failed',info:'noted'};
function agentEvaluationsHtml(){
 const list=[...agentHub.evaluations.values()].sort((a,b)=>b.ts-a.ts);
 const head='<div class="ag-sub" style="margin:2px 0 8px">The Evaluator Agent checks what the agents expected against what really happened in the city. Travel-time correction it learned: <b>×'+(+agentHub.etaCalibration||1).toFixed(2)+'</b>'+
  (agentHub.knowledge?' · the Knowledge Agent knows '+agentEsc(agentHub.knowledge.triples??'?')+' facts':'')+'</div>';
 const top=agentPlannerHtml();
 if(!list.length)return top+head+'<div class="ag-empty">No results yet. They appear when a vehicle arrives, a step fails, or a problem is closed.</div>';
 return top+head+list.map(e=>{
  const m=e.metrics||{},rows=Object.keys(m).filter(k=>AGENT_METRIC_LABEL[k]&&m[k]!=null).map(k=>agentEsc(AGENT_METRIC_LABEL[k])+': <b>'+agentEsc(typeof m[k]==='number'?Math.round(m[k]*10)/10:m[k])+'</b>').join(' · ');
  return '<div class="ag-msg"><div class="ag-row"><b>'+agentEsc(e.incident_id)+' · '+agentEsc(AGENT_TRIGGER_WORD[e.trigger]||e.trigger)+' · '+agentEsc(e.subject)+'</b><span class="ag-st" style="background:'+(AGENT_VERDICT_COL[e.verdict]||'#94a3b8')+'33;color:'+(AGENT_VERDICT_COL[e.verdict]||'#94a3b8')+'">'+agentEsc(AGENT_VERDICT_WORD[e.verdict]||e.verdict)+(e.verified?' ✓':'')+'</span></div>'+
   (rows?'<div class="ag-sub">'+rows+'</div>':'')+((e.notes||[]).length?'<div class="ag-sum">'+agentEsc(e.notes.join(' '))+'</div>':'')+'</div>';
 }).join('');
}
function agentDecide(incident,ids,decision){
 if(!agentSend('action.decide',{incident_id:incident,action_ids:ids,decision})){agentHub.notice='Not connected. Start the backend first.';return;}
 agentHub.notice=(decision==='approve'?'Approved ':'Rejected ')+(ids.length===1?'1 step':ids.length?ids.length+' steps':'all waiting steps')+' for '+incident+'.';
}
const AGENT_EVENT_WORD={'incident.created':'Problem found','incident.updated':'Problem update','incident.duplicate':'Reported again','action.proposed':'Suggested',
 'action.approved':'Approved','action.rejected':'Rejected','action.executing':'Doing','action.executed':'Done','action.failed':'Failed','action.updated':'Update',
 'action.released':'Undone','evaluation.created':'Result','approval.mode':'Approval changed','plan.compared':'Plan check'};
function agentEventText(e){
 const d=e.data||{};
 if(e.type==='agent.status')return agentTitle(d.name)+' is '+(AGENT_STATE_WORD[d.status]||d.status)+(d.task?': '+d.task:'');
 if(e.type==='agent.message')return agentTitle(d.sender)+' → '+agentTitle(d.recipient)+': '+d.content;
 if(e.type==='tool.call')return agentTitle(d.agent)+' used '+d.tool+' ('+(d.status==='ok'?'done':d.status)+')';
 if(d.action)return (AGENT_EVENT_WORD[e.type]||'Step')+': '+agentActionLabel(d.action)+' ('+(AGENT_ACTION_STATUS[d.action.status]||d.action.status)+')';
 if(e.type==='approval.mode')return 'Approval: '+(d.mode==='auto'?'automatic':'you approve each step');
 if(e.type==='plan.compared')return 'Plan check: tested '+(d.plans||[]).length+' plans, chose "'+(d.chosen_label||'')+'"'+(d.needs_review?' (check carefully)':'');
 if(e.type==='evaluation.created'&&d.evaluation)return 'Result: '+(AGENT_TRIGGER_WORD[d.evaluation.trigger]||d.evaluation.trigger)+', '+(AGENT_VERDICT_WORD[d.evaluation.verdict]||d.evaluation.verdict);
 if(d.incident)return (AGENT_EVENT_WORD[e.type]||'Problem')+': '+(AGENT_INC_STATUS[d.incident.status]||d.incident.status);
 return AGENT_EVENT_WORD[e.type]||e.type;
}
async function agentLoadMemory(){
 const out=document.getElementById('agMemOut'),agent=document.getElementById('agMemAgent').value,inc=document.getElementById('agMemInc').value;
 agentHub.memAgent=agent;out.textContent='Loading...';
 try{
  const r=await fetch(agentHub.url+'/api/memory/'+encodeURIComponent(agent)+(inc?'?incident_id='+encodeURIComponent(inc):''));
  const m=await r.json(),block=(k,v)=>'<details'+(k==='working'?' open':'')+'><summary>'+({working:'Now (this problem) - short-term',short_term:'Recent observations - short-term',episodic:'Past problems - long-term (episodic)',semantic:'Facts - long-term (semantic)',procedural:'What it learned - long-term (procedural)'}[k]||k)+(Array.isArray(v)?' ('+v.length+')':'')+'</summary><pre>'+agentEsc(JSON.stringify(v,null,1)).slice(0,5000)+'</pre></details>';
  out.className='';out.innerHTML=block('working',m.working)+block('short_term',m.short_term||[])+block('episodic',m.episodic)+block('semantic',m.semantic)+block('procedural',m.procedural);
 }catch(err){out.textContent='Could not load the memory: '+err.message;}
}
function agentBuildPanel(){
 const css=document.createElement('style');
 css.textContent=
 '#agentPanel{position:absolute;right:17px;top:118px;width:392px;max-height:calc(100vh - 135px);overflow-y:auto;overscroll-behavior:contain;border-radius:14px;background:rgba(14,26,30,.88);border:1px solid rgba(255,255,255,.14);-webkit-backdrop-filter:blur(14px);backdrop-filter:blur(14px);box-shadow:0 12px 32px rgba(0,0,0,.35);z-index:5;color:#e6eef0;font:12px/1.4 system-ui,"Segoe UI",sans-serif}'+
 '#agentPanel[hidden]{display:none}#agentPanel h3{margin:0;font-size:11px;letter-spacing:.14em;text-transform:uppercase;color:#a9c7c9}'+
 '.ag-head{padding:12px 14px 8px;border-bottom:1px solid rgba(255,255,255,.08)}.ag-top{display:flex;align-items:center;justify-content:space-between;gap:8px}'+
 '.ag-pill{padding:2px 9px;border-radius:999px;font-size:11px;font-weight:600;background:#3a2a2a;color:#fecaca}.ag-pill.online{background:#173a2a;color:#bbf7d0}.ag-pill.connecting{background:#3a3217;color:#fde68a}'+
 '#agMeta{margin-top:5px;color:#9fb4b6;font-size:11px}.ag-sec{padding:10px 14px;border-bottom:1px solid rgba(255,255,255,.08)}'+
 '.ag-scen{display:grid;grid-template-columns:repeat(3,1fr);gap:5px}.ag-scen button,.ag-tabs button,.ag-incb button,#agPick,#agGo,#agMemLoad{border:1px solid rgba(255,255,255,.16);background:rgba(255,255,255,.06);color:#e6eef0;border-radius:8px;padding:5px 6px;font:inherit;cursor:pointer}'+
 '.ag-scen button.on{background:#7f1d1d;border-color:#ef4444;color:#fff}.ag-scen button:hover,.ag-tabs button:hover{background:rgba(255,255,255,.12)}'+
 '.ag-tgt{display:flex;gap:6px;align-items:center;margin-top:8px}#agTarget{flex:1;padding:5px 8px;border-radius:8px;background:rgba(255,255,255,.08);font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}#agTarget.none{color:#8aa0a3;font-weight:400}'+
 '#agPick.on{background:#1e3a8a;border-color:#3b82f6}#agHint{margin-top:6px;color:#8aa0a3;font-size:11px}#agChoose,#agSeverity,#agIncSel,.ag-memctl select{width:100%;margin-top:6px;background:#1b2b2f;color:#e6eef0;border:1px solid rgba(255,255,255,.16);border-radius:8px;padding:4px}'+
 '.ag-go{display:flex;gap:6px;margin-top:6px}.ag-go select{flex:0 0 120px;margin:0}#agGo{flex:1;background:#b91c1c;border-color:#ef4444;font-weight:700}#agGo:disabled{opacity:.4;cursor:default}#agNotice{margin-top:6px;color:#fcd34d;min-height:14px}'+
 '#agIncidents{margin-top:6px;max-height:min(460px,52vh);overflow:auto}.ag-incw{border-top:1px solid rgba(255,255,255,.06)}.ag-incw .ag-inc{border-top:0}'+
 '.ag-acts{margin:2px 0 8px;padding:7px;border-radius:10px;background:rgba(0,0,0,.22);border:1px solid rgba(255,255,255,.07)}.ag-acth{display:flex;justify-content:space-between;font:700 10px system-ui;letter-spacing:.08em;text-transform:uppercase;color:#8fb3b5;margin-bottom:4px}'+
 '.ag-wait{color:#fde68a;animation:agBlink2 1.2s ease-in-out infinite}@keyframes agBlink2{50%{opacity:.45}}'+
 '.ag-act{padding:5px 6px;margin-top:4px;border-radius:8px;border-left:3px solid #64748b;background:rgba(255,255,255,.03)}.ag-act b{font-size:11.5px}.ag-ast{font:700 9.5px system-ui;text-transform:uppercase;letter-spacing:.05em;white-space:nowrap;color:#cbd5e1}'+
 '.ag-act.s-awaiting_operator{border-color:#f59e0b}.ag-act.s-awaiting_operator .ag-ast{color:#fde68a}.ag-act.s-executed{border-color:#22c55e}.ag-act.s-executed .ag-ast{color:#86efac}.ag-act.s-executing,.ag-act.s-approved{border-color:#3b82f6}'+
 '.ag-act.s-rejected,.ag-act.s-policy_rejected,.ag-act.s-failed{border-color:#ef4444;opacity:.8}.ag-act.s-rejected .ag-ast,.ag-act.s-policy_rejected .ag-ast,.ag-act.s-failed .ag-ast{color:#fca5a5}.ag-act.s-released{opacity:.55}'+
 '.ag-chk{margin-top:2px;font-size:10.5px;color:#86efac}.ag-chk.bad{color:#fca5a5}.ag-actb,.ag-actall{display:flex;gap:5px;margin-top:5px}.ag-actb button,.ag-actall button{flex:1;border-radius:7px;padding:3px 6px;font:600 11px system-ui;cursor:pointer;border:1px solid rgba(255,255,255,.18);color:#fff}'+
 '[data-approve],[data-approveall]{background:#166534;border-color:#22c55e!important}[data-reject],[data-rejectall]{background:rgba(127,29,29,.75);border-color:#ef4444!important}[data-approve]:hover,[data-approveall]:hover{background:#15803d}'+
 '.ag-mode{background:rgba(59,130,246,.18);color:#bfdbfe}.ag-mode.auto{background:rgba(245,158,11,.22);color:#fde68a}.ag-mode:disabled{opacity:.5}'+
 '.ag-inc .ag-sub{display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}.ag-inc{display:flex;justify-content:space-between;gap:6px;padding:6px 0;border-top:1px solid rgba(255,255,255,.06)}.ag-incb{display:flex;flex-direction:column;gap:3px}.ag-incb button{padding:2px 7px}'+
 '.ag-chip{padding:0 6px;border-radius:6px;background:rgba(239,68,68,.18);color:#fecaca;font-size:10px}.ag-tabs{position:sticky;top:0;z-index:1;display:flex;gap:4px;padding:8px 14px 6px;background:rgba(14,26,30,.97)}.ag-tabs button{flex:1;padding:4px 2px}.ag-tabs button.on{background:#155e63;border-color:#2dd4bf}'+
 '#agBody{padding:8px 14px 12px;min-height:160px}.ag-agent{display:flex;gap:9px;padding:7px 0;border-bottom:1px solid rgba(255,255,255,.06)}'+
 '.ag-ico{flex:none;width:28px;height:28px;border-radius:50%;display:grid;place-items:center;background:color-mix(in srgb,var(--c) 22%,transparent);border:2px solid var(--c)}.ag-ico svg{width:15px;height:15px;fill:none;stroke:#e6eef0;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}'+
 '.ag-main{flex:1;min-width:0}.ag-row{display:flex;justify-content:space-between;gap:6px;align-items:baseline}.ag-sub{color:#8aa0a3;font-size:11px}.ag-sum{margin-top:2px;color:#d3e0e2}.ag-t{color:#7f9597;font-size:10px;white-space:nowrap}'+
 '.ag-st{font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.05em;padding:1px 6px;border-radius:6px;background:rgba(148,163,184,.18);color:#cbd5e1}'+
 '.ag-st.active{background:rgba(59,130,246,.2);color:#bfdbfe}.ag-st.processing{background:rgba(245,158,11,.2);color:#fde68a}.ag-st.completed{background:rgba(34,197,94,.2);color:#bbf7d0}.ag-st.failed{background:rgba(239,68,68,.22);color:#fecaca}.ag-st.unavailable{background:transparent;border:1px dashed #64748b;color:#94a3b8}'+
 '.ag-packet{margin:6px 0;padding:6px 7px;border-radius:8px;background:rgba(255,255,255,.03);border-left:3px solid var(--k)}'+
 '.ag-kind{font:700 10px system-ui;letter-spacing:.06em;text-transform:uppercase;color:var(--k)}'+
 '#agentPanel pre.ag-pkt{margin:4px 0 0;max-height:none}.ag-pk{color:#7fa3a6}.ag-pv{color:#e6f1f2;font-weight:600}.ag-pkind{color:var(--k);font-weight:700}.ag-pc{color:#f3e7c2}'+
 '.ag-pkt details{display:inline}.ag-pkt details[open]{display:block;margin-left:11ch;white-space:pre}.ag-pkt summary{display:inline;cursor:pointer;color:#9fd3d6;list-style:none}.ag-pkt summary::-webkit-details-marker{display:none}'+
 '.ag-flow{margin:4px 0 8px;padding:8px;border-radius:10px;background:rgba(0,0,0,.25);border:1px solid rgba(255,255,255,.07)}.ag-flow-h{font:700 10px system-ui;letter-spacing:.08em;text-transform:uppercase;color:#8fb3b5;margin-bottom:6px}'+
 '.ag-flow-row{display:flex;align-items:center;gap:6px}.ag-node{flex:0 0 auto;max-width:38%;padding:5px 8px;border-radius:8px;background:rgba(255,255,255,.07);border:1px solid var(--k);color:#eef6f6;font:600 11px system-ui;text-align:center}'+
 '.ag-wire{position:relative;flex:1;height:2px;background:linear-gradient(90deg,rgba(255,255,255,.15),var(--k))}.ag-wire:after{content:"";position:absolute;right:-1px;top:-4px;border:5px solid transparent;border-left:7px solid var(--k);border-right:0}'+
 '.ag-wire i{position:absolute;top:-4px;left:0;width:10px;height:10px;border-radius:50%;background:var(--k);box-shadow:0 0 8px var(--k);animation:agPkt 1.6s linear infinite}'+
 '.ag-wire em{position:absolute;top:-17px;left:50%;transform:translateX(-50%);font:700 9px system-ui;font-style:normal;letter-spacing:.06em;text-transform:uppercase;color:var(--k)}'+
 '@keyframes agPkt{0%{left:0;opacity:0}10%{opacity:1}90%{opacity:1}100%{left:calc(100% - 10px);opacity:0}}'+
 '.ag-msg{padding:6px 0;border-bottom:1px solid rgba(255,255,255,.06)}.ag-ev{padding:3px 0;border-bottom:1px solid rgba(255,255,255,.04);color:#d3e0e2}.ag-code,#agentPanel pre{margin:3px 0 0;padding:5px;border-radius:6px;background:rgba(0,0,0,.28);color:#b6d4d6;font:10.5px/1.35 ui-monospace,Consolas,monospace;white-space:pre-wrap;word-break:break-word;max-height:220px;overflow:auto}'+
 '.ag-empty{color:#8aa0a3;padding:8px 0}.ag-memctl{display:grid;grid-template-columns:1fr 1fr auto;gap:5px;align-items:end}.ag-memctl select{margin:0}#agentPanel details{margin-top:6px}#agentPanel summary{cursor:pointer;font-weight:600;color:#a9c7c9}'+
 'body.agents-open #activityPanel,body.agents-open #mapPanel{display:none!important}body.agents-open #focusPanel{right:420px}body.agent-picking canvas{cursor:crosshair!important}'+
 '#labels .tag.marker.mk-incident .mk-icon{animation:agPulse 1.4s ease-out infinite}@keyframes agPulse{0%{box-shadow:0 0 0 0 rgba(220,38,38,.7)}100%{box-shadow:0 0 0 12px rgba(220,38,38,0)}}'+
 '.ag-snd{border:1px solid rgba(255,255,255,.16);background:rgba(34,197,94,.16);color:#bbf7d0;border-radius:999px;padding:1px 8px;font:600 10.5px system-ui;cursor:pointer}.ag-snd.off{background:rgba(148,163,184,.12);color:#94a3b8}'+
 '#agAlert{position:fixed;left:50%;top:14px;transform:translate(-50%,-140%);z-index:30;display:flex;align-items:center;gap:12px;padding:10px 20px 10px 12px;border-radius:14px;background:linear-gradient(135deg,#7f1d1d,#dc2626);color:#fff;border:1px solid #fca5a5;box-shadow:0 10px 34px rgba(220,38,38,.55);cursor:pointer;transition:transform .45s cubic-bezier(.2,1.3,.4,1);font:13px system-ui,sans-serif}'+
 '#agAlert.show{transform:translate(-50%,0);animation:agBlink 1s ease-in-out 4}#agAlert.dup{background:linear-gradient(135deg,#334155,#475569);border-color:#94a3b8;box-shadow:0 8px 24px rgba(0,0,0,.4)}'+
 '#agAlert b{display:block;font-size:15px;letter-spacing:.08em}#agAlert small{opacity:.9}.aa-ico{width:34px;height:34px;border-radius:50%;background:#fff;display:grid;place-items:center}.aa-ico svg{width:20px;height:20px;fill:none;stroke:#dc2626;stroke-width:2.2;stroke-linecap:round;stroke-linejoin:round}'+
 '@keyframes agBlink{50%{box-shadow:0 0 0 6px rgba(252,165,165,.35),0 10px 34px rgba(220,38,38,.8)}}'+
 'body.ag-flash::after{content:"";position:fixed;inset:0;pointer-events:none;z-index:29;animation:agFlash 2.4s ease-out}@keyframes agFlash{0%,40%,80%{box-shadow:inset 0 0 120px 20px rgba(220,38,38,.55)}20%,60%,100%{box-shadow:inset 0 0 0 0 rgba(220,38,38,0)}}'+
 '.ag-opts{display:flex;gap:6px;margin-top:7px}.ag-opts .ag-snd{padding:3px 10px}#agNotice{margin-top:7px;padding:6px 8px;border-radius:8px;background:rgba(252,211,77,.1);color:#fcd34d}'+
 '.ag-tabs{display:grid!important;grid-template-columns:repeat(5,1fr);gap:4px!important}.ag-tabs button{padding:5px 2px!important;font-weight:600}.ag-tabs button.ag-more{font-weight:400;font-size:11px;color:#a9c0c2;padding:3px 2px!important}'+
 '.ag-badge{display:inline-block;min-width:15px;padding:0 4px;border-radius:999px;background:#475569;color:#fff;font:700 10px/15px system-ui}.ag-badge.wait{background:#d97706;animation:agBlink2 1.2s ease-in-out infinite}'+
 '.ag-how{display:block;width:100%;margin:2px 0 6px;padding:5px 8px;text-align:left;border:1px solid rgba(45,212,191,.45);background:rgba(45,212,191,.1);color:#99f6e4;border-radius:8px;font:600 11.5px system-ui;cursor:pointer}.ag-how:hover{background:rgba(45,212,191,.2)}'+
 '.ag-closed{margin-top:10px}.ag-crow{display:flex;align-items:center;justify-content:space-between;gap:6px;padding:4px 0;border-top:1px solid rgba(255,255,255,.06)}.ag-crow .ag-how{width:auto;margin:0;flex:none}'+
 '#agIncidents{max-height:none!important}#agSecReport h3,.ag-closed h3{color:#e6eef0!important;letter-spacing:.06em!important}'+
 '.ag-pc{margin:2px 0 6px;padding:6px 8px;border-radius:10px;background:rgba(167,139,250,.08);border:1px solid rgba(167,139,250,.3)}#agentPanel .ag-pc summary{color:#ddd6fe;font-weight:600}#agentPanel .ag-pc summary b{color:#fff}'+
 '.ag-plan{margin-top:5px;padding:5px 6px;border-radius:8px;background:rgba(255,255,255,.03);border-left:3px solid #64748b}.ag-plan.on{border-color:#a78bfa;background:rgba(167,139,250,.12)}.ag-plan.no{opacity:.75;border-color:#ef4444}'+
 '.ag-bar{height:5px;margin:3px 0;border-radius:3px;background:rgba(255,255,255,.08);overflow:hidden}.ag-bar i{display:block;height:100%;background:linear-gradient(90deg,#22c55e,#eab308,#ef4444);background-size:300px 100%;border-radius:3px}.ag-plan.on .ag-bar i{background:#a78bfa}'+
 '.ag-tbl{width:100%;margin-top:5px;border-collapse:collapse;font-size:11px}.ag-tbl th{text-align:left;color:#8fb3b5;font-weight:600;padding:2px 3px}.ag-tbl td{padding:3px;border-top:1px solid rgba(255,255,255,.06)}.ag-tbl tr.on td{color:#ddd6fe;font-weight:700}'+
 '#agBench:disabled{opacity:.7;cursor:default}'+
 '@media(max-width:900px){#agentPanel{top:auto;bottom:70px;right:8px;width:calc(100vw - 16px);max-height:55vh}}';
 document.head.appendChild(css);
 const p=document.createElement('section');p.id='agentPanel';p.hidden=true;p.setAttribute('aria-label','AI Agent Monitor');
 p.innerHTML='<div class="ag-head"><div class="ag-top"><h3>AI Agents</h3><span id="agConn" class="ag-pill">Not connected</span></div><div id="agMeta"></div>'+
  '<div class="ag-opts"><button id="agMode" class="ag-snd ag-mode" title="Who approves the agents\' steps"></button><button id="agSound" class="ag-snd" title="Alert sound"></button></div><div id="agNotice" hidden></div></div>'+
  '<div class="ag-tabs" role="tablist">'+AGENT_TABS.map(([k,v],i)=>'<button data-tab="'+k+'" class="'+(i>4?'ag-more':'')+'">'+v+'</button>').join('')+'</div>'+
  '<div class="ag-sec" id="agSecReport"><div class="ag-sub" style="margin-bottom:7px">Start a practice problem in the city. The agents will find it, plan what to do, and ask you before they act.</div>'+
  '<h3>1. What happened?</h3><div class="ag-scen" style="margin-top:7px">'+Object.entries(AGENT_SCENARIOS).map(([k,v])=>'<button data-sc="'+k+'">'+v.label+'</button>').join('')+'</div>'+
  '<h3 style="margin-top:10px">2. Where?</h3><div class="ag-tgt"><span id="agTarget" class="none">No place chosen yet</span><button id="agPick">Choose on map</button></div><div id="agHint"></div><select id="agChoose"></select>'+
  '<h3 style="margin-top:10px">3. How serious?</h3><div class="ag-go"><select id="agSeverity" title="How serious"><option value="1">1 - very small</option><option value="2">2 - small</option><option value="3" selected>3 - medium</option><option value="4">4 - serious</option><option value="5">5 - very serious</option></select><button id="agGo" disabled>Start the problem</button></div></div>'+
  '<div class="ag-sec" id="agSecProblems" hidden><div id="agIncidents"></div></div>'+
  '<div id="agBody" hidden></div>';
 document.body.appendChild(p);agentHub.panel=p;
 p.addEventListener('pointerdown',agentUnlockAudio);
 p.addEventListener('click',e=>{
  const step=e.target.closest('[data-step]');if(step&&!e.target.closest('button')&&typeof storyGo==='function'){storyGo(+step.dataset.step);return;}
  const b=e.target.closest('button');if(!b)return;
  if(b.dataset.sc){agentHub.scenario=b.dataset.sc;if(agentHub.target&&!AGENT_SCENARIOS[b.dataset.sc].accepts.includes(agentHub.target.kind))agentHub.target=null;agentHub.notice='';}
  else if(b.id==='agPick'){agentHub.picking=!agentHub.picking;document.body.classList.toggle('agent-picking',agentHub.picking);agentHub.notice=agentHub.picking?'Now click on the city map (the pointer turns into a +). '+AGENT_SCENARIOS[agentHub.scenario].hint+' Press Esc to cancel.':'';}
  else if(b.id==='agGo')agentTrigger();
  else if(b.dataset.tab){agentHub.tab=b.dataset.tab;const body=document.getElementById('agBody');body.innerHTML='';body._html='';}
  else if(b.dataset.story){if(typeof storyOpen==='function')storyOpen(b.dataset.story);return;}
  else if(typeof storyClick==='function'&&storyClick(b))return;
  else if(b.dataset.fly)agentFly(b.dataset.fly);
  else if(b.dataset.close)agentSend('incident.close',{id:b.dataset.close});
  else if(b.dataset.approve||b.dataset.reject){const [inc,aid]=(b.dataset.approve||b.dataset.reject).split('|');agentDecide(inc,[aid],b.dataset.approve?'approve':'reject');}
  else if(b.dataset.approveall)agentDecide(b.dataset.approveall,[],'approve');
  else if(b.dataset.rejectall)agentDecide(b.dataset.rejectall,[],'reject');
  else if(b.id==='agMode'){const mode=agentHub.approvalMode==='auto'?'operator':'auto';
   if(mode==='auto'&&!confirm('Auto-approve: steps that pass the safety check will run without asking you. Turn it on?'))return;
   agentSend('approval.mode',{mode});}
  else if(b.id==='agMemLoad'){agentLoadMemory();return;}
  else if(b.id==='agPlanner'){if(!agentSend('planner.mode',{mode:agentHub.plannerMode==='rcca'?'off':'rcca'}))agentHub.notice='Not connected. Start the backend first.';}
  else if(b.id==='agBench'){agentRunBench();return;}
  else if(b.id==='agSound'){agentAudio.on=!agentAudio.on;try{localStorage.setItem('urbanmind.alertSound',agentAudio.on?'on':'off');}catch{}if(agentAudio.on)agentAlertSound('duplicate');}
  agentRender();
 });
 p.addEventListener('change',e=>{
  if(e.target.id==='agChoose'&&e.target.value){const [kind,id]=e.target.value.split('|'),o=agentTargetOptions().find(o=>o[0]===kind&&o[1]===id);agentHub.target={kind,id,name:o?o[2]:id};e.target.value='';agentRender();}
  if(e.target.id==='agIncSel'){agentHub.selectedIncident=e.target.value;agentRender();}
  if(e.target.id==='stInc'&&typeof storyOpen==='function')storyOpen(e.target.value);
 });
 const tools=document.querySelector('.tools');
 if(tools){
  const b=document.createElement('button');b.id='agentToggle';b.textContent='AI Agents';b.setAttribute('aria-pressed','false');
  b.onclick=()=>{
   p.hidden=!p.hidden;b.setAttribute('aria-pressed',String(!p.hidden));document.body.classList.toggle('agents-open',!p.hidden);
   if(!p.hidden){agentConnect();agentRender();}
  };
  tools.insertBefore(b,tools.children[1]||null);
 }
}
// ---------- Incident scenes in the city ----------
// What the operator injected is shown where it happened: a collision with debris, a fallen pedestrian and
// onlookers; flames and smoke on a building; sparks at a substation; a pulsing congested road. The crash also
// blocks its lane in the browser simulation (the authoritative traffic model), so traffic queues behind it.
const incidentScenes=new Map();
function agentRoad(id){const r=roads[id];return r&&r.index===id?r:roads.find(q=>q.index===id);}
function agentFootprintAt(x,z){
 let best=null,area=Infinity;
 for(const b of footprints)if(agentPointInFootprint(b,x,z)&&b.w*b.d<area){area=b.w*b.d;best=b;}
 if(best)return best;
 let d=Infinity;for(const b of footprints){const k=Math.hypot(b.x-x,b.z-z);if(k<d){d=k;best=b;}}
 return d<40?best:null;
}
function agentSceneParts(inc){
 const parts=inc.components&&inc.components.length?inc.components:[{type:inc.type,location:inc.location}];
 return parts.map(p=>{
  const loc=p.location,part={type:p.type,x:loc.x,z:loc.z};
  if(p.type==='road_accident'||p.type==='traffic_congestion'){
   const r=loc.road_id!=null?agentRoad(loc.road_id):null;if(!r)return part;
   const dx=(r.x2-r.x1)/r.len,dz=(r.z2-r.z1)/r.len,s=Math.max(0,Math.min(r.len,(loc.x-r.x1)*dx+(loc.z-r.z1)*dz));
   const side=r.oneWay?(r.oneWay>0?1:-1):1,o=typeof laneOffset==='function'?laneOffset(r,side,0):0;
   Object.assign(part,{road:r,s,side,heading:side===1?Math.atan2(dx,dz):Math.atan2(-dx,-dz),dx,dz,cx:r.x1+dx*s+dz*o,cz:r.z1+dz*s-dx*o});
  }else if(p.type==='building_fire'){
   const b=agentFootprintAt(loc.x,loc.z),fac=facilities.find(f=>Math.abs(f.x-loc.x)<1&&Math.abs(f.z-loc.z)<1);
   const lab=fac&&labels.find(a=>a.kind==='facility'&&(a.text||'').startsWith(fac.name+' · '+fac.id));
   Object.assign(part,{bx:b?b.x:loc.x,bz:b?b.z:loc.z,w:b?b.w:30,d:b?b.d:30,rot:b?.rot||0,h:lab?Math.max(10,lab.y-8):b&&b.h?b.h:18,
    fit:!!b&&agentPointInFootprint(b,loc.x,loc.z)&&b.w<50&&b.d<50&&Math.hypot(b.x-loc.x,b.z-loc.z)<6});
  }
  return part;
 });
}
function agentAddScene(inc,live){
 agentPowerFaults(inc);
 if(incidentScenes.has(inc.id))return;
 const now=performance.now()/1000,parts=agentSceneParts(inc);
 const scene={id:inc.id,type:inc.type,sev:inc.severity||3,t0:live?now:now-60,parts,ignore:new Set()};
 // Vehicles already at the crash when it happens drive on instead of freezing inside it.
 for(const p of parts)if(p.road&&p.type==='road_accident')for(const v of (typeof trafficFleet==='function'?trafficFleet():cars)){
  if(v.road!==p.road)continue;const prog=v.sign===1?p.s:p.road.len-p.s;if(Math.abs(prog-v.t*p.road.len)<14)scene.ignore.add(v);
 }
 incidentScenes.set(inc.id,scene);
 agentQueueStart(scene);
}
function agentRemoveScene(id){const sc=incidentScenes.get(id);if(sc)agentQueueRelease(sc);incidentScenes.delete(id);}

// ---------- Queues of real vehicles at a traffic jam or behind a crash ----------
// A jam injected by the operator must look like one: vehicles are added to the simulation (they are real fleet
// members, so the backend sees them in telemetry and the Traffic Agent measures the density), queued on every road
// leading into the jam, and traffic near the jam moves stop-and-go. Behind a crash, a shorter queue waits in the
// blocked lane. When the problem is closed the queue drives away and the extra vehicles leave the simulation.
const AGENT_QUEUE_MODELS=[['car','sedan'],['car','hatchback'],['car','SUV'],['car','city taxi'],['rickshaw','rickshaw'],['bike','motorcycle'],
 ['van','delivery van'],['bus','city bus'],['truck','truck'],['car','sedan'],['rickshaw','motorcycle rickshaw'],['bike','motorcycle']];
const AGENT_QUEUE_COLORS=['#e5ddc9','#9eafbd','#ac5145','#59899c','#bc9955','#4c605c','#d2c6b4','#2f3a45','#c9c2b0'];
let agentQueueSerial=0;
function agentQueueRng(seed){let t=seed>>>0;return ()=>{t=(t+0x6D2B79F5)>>>0;let x=Math.imul(t^t>>>15,t|1);x^=x+Math.imul(x^x>>>7,x|61);return ((x^x>>>14)>>>0)/4294967296;};}
// Lanes leading into a point: [road, sign, stop position along the travel direction].
function agentQueueApproaches(cx,cz,own,ownS){
 const out=[],usable=r=>r&&r.w>=8&&r.len>=12&&!r.bridge&&!(r.kind||'').startsWith('parking');
 if(usable(own)){
  const travel1=ownS,travel2=own.len-ownS;
  if(travel1>20&&travel2>20){                       // the point is inside the road: queue from both sides
   if(!own.oneWay||own.oneWay===1)out.push([own,1,travel1-8]);
   if(!own.oneWay||own.oneWay===-1)out.push([own,-1,travel2-8]);
  }
 }
 for(const r of roads){
  if(!usable(r))continue;
  for(const [ex,ez,sign] of [[r.x2,r.z2,1],[r.x1,r.z1,-1]]){
   if(Math.hypot(ex-cx,ez-cz)>38||(r.oneWay&&r.oneWay!==sign))continue;
   if(out.some(q=>q[0]===r&&q[1]===sign))continue;
   out.push([r,sign,r.len-7]);
  }
 }
 return out.slice(0,6);
}
function agentQueueFill(scene,lanes,count,seed){
 const rng=agentQueueRng(seed),made=[];let i=0;
 const fill=lanes.map(([r,sign,stop])=>({r,sign,pos:[stop,stop],lanes:r.w>=20?2:1}));
 for(let guard=0;made.length<count&&guard<count*6&&fill.length;guard++){
  const q=fill[i++%fill.length],lane=q.lanes===2&&rng()<.5?1:0,[kind,model]=AGENT_QUEUE_MODELS[Math.floor(rng()*AGENT_QUEUE_MODELS.length)];
  const len=shownLengths[kind]||8,pos=q.pos[lane]-len/2;
  if(pos<len/2+2)continue;
  q.pos[lane]=pos-len/2-2.2-rng()*1.6;
  if(!available(q.r,q.sign,lane,pos,null,len/2+1.5))continue;
  const speed=(7+rng()*6)*(kind==='truck'?.74:kind==='bike'?1.08:1);
  const v={id:'Q-'+String(++agentQueueSerial).padStart(4,'0'),kind,model,service:null,road:q.r,t:pos/q.r.len,sign:q.sign,lane,laneBlend:lane,
   speed,velocity:0,cooldown:0,color:AGENT_QUEUE_COLORS[Math.floor(rng()*AGENT_QUEUE_COLORS.length)],queueOf:scene.id};
  cars.push(v);useLane(v);made.push(v);
 }
 if(made.length&&typeof activity!=='undefined')activity.all=null;
 return made;
}
function agentQueueStart(scene){
 if(typeof cars==='undefined'||typeof roads==='undefined'||typeof available!=='function')return;
 scene.queue=scene.queue||[];
 for(const [n,p] of scene.parts.entries()){
  if(!p.road)continue;
  const seed=[...scene.id].reduce((a,c)=>a*31+c.charCodeAt(0),7)+n;
  if(p.type==='traffic_congestion'){
   p.jam={x:p.x??p.cx,z:p.z??p.cz};
   p.lanes=agentQueueApproaches(p.jam.x,p.jam.z,p.road,p.s);
   p.target=Math.min(48,14+scene.sev*7);
   scene.queue.push(...agentQueueFill(scene,p.lanes,p.target,seed));
  }else if(p.type==='road_accident'){
   const stop=(p.side===1?p.s:p.road.len-p.s)-9;
   if(stop>15)scene.queue.push(...agentQueueFill(scene,[[p.road,p.side,stop]],4+scene.sev*2,seed));
  }
 }
}
// Keeps a jam dense while it is open (vehicles that got through are replaced at the back of the queue) and
// removes queue vehicles once the problem is closed and they have driven well away.
function agentQueueTick(){
 const now=performance.now();if(now-(agentQueueTick.at||0)<1500)return;agentQueueTick.at=now;
 for(const scene of incidentScenes.values())for(const [n,p] of scene.parts.entries()){
  if(p.type!=='traffic_congestion'||!p.jam||!p.lanes)continue;
  const near=scene.queue.filter(v=>Math.hypot(curveAt(v).p[0]-p.jam.x,curveAt(v).p[2]-p.jam.z)<130).length;
  if(near<p.target*.7){
   const back=p.lanes.map(([r,sign])=>{const lane=(movement.lanes.get(laneKey(r,sign,0))||[]).filter(v=>v.road===r&&v.sign===sign);
    const last=lane.reduce((m,v)=>Math.min(m,v.t*r.len),r.len-7);return [r,sign,last-4];}).filter(q=>q[2]>14);
   scene.queue.push(...agentQueueFill(scene,back,Math.min(8,p.target-near),Date.now()+n));
  }
 }
 const gone=agentQueueTick.leaving||[];if(!gone.length)return;
 const drop=new Set(gone.filter(v=>{const p=curveAt(v).p;return Math.hypot(p[0]-v.leaveFrom[0],p[2]-v.leaveFrom[1])>140||now-v.leaveAt>90000;}));
 if(!drop.size)return;
 for(let i=cars.length-1;i>=0;i--)if(drop.has(cars[i]))cars.splice(i,1);
 agentQueueTick.leaving=gone.filter(v=>!drop.has(v));
 if(typeof activity!=='undefined')activity.all=null;
}
function agentQueueRelease(scene){
 if(!scene.queue||!scene.queue.length)return;
 const now=performance.now();
 for(const v of scene.queue){const p=curveAt(v).p;v.leaveFrom=[p[0],p[2]];v.leaveAt=now;v.queueOf=null;}
 agentQueueTick.leaving=(agentQueueTick.leaving||[]).concat(scene.queue);scene.queue=[];
}
// Called by trafficStep: near an open jam traffic moves stop-and-go at walking pace; emergency units on a
// mission push through slowly.
function incidentSpeedCap(v,x,z){
 if(!incidentScenes.size)return Infinity;
 let cap=Infinity;
 for(const scene of incidentScenes.values())for(const p of scene.parts){
  if(p.type!=='traffic_congestion'||!p.jam)continue;
  const d=Math.hypot(x-p.jam.x,z-p.jam.z);if(d>85)continue;
  if(v.mission&&!v.mission.arrived){cap=Math.min(cap,6);continue;}
  const wave=.55+.45*Math.sin(movement.tick*.9-d*.12);           // stop-and-go waves travelling back through the queue
  cap=Math.min(cap,Math.max(0,(.4+d*.045)*wave*(1.15-scene.sev*.07)));
 }
 return cap;
}
// Phase C: an outage incident (alone or inside a compound emergency) takes its zone's supply down in this simulation.
function agentPowerFaults(inc){
 if(typeof responsePowerFault!=='function')return;
 const parts=inc.components&&inc.components.length?inc.components:[{type:inc.type,location:inc.location}];
 for(const p of parts)if(p.type==='power_outage'){const l=p.location||{};responsePowerFault(inc.id,l.zone||(l.kind==='power_zone'?l.id:null));}
}
// Called by trafficStep for every vehicle: distance it may still travel before the crash ahead of it.
function incidentGap(v){
 let gap=v.mission&&typeof missionGap==='function'?missionGap(v):Infinity;
 if(!incidentScenes.size)return gap;
 for(const scene of incidentScenes.values())for(const p of scene.parts){
  if(p.type!=='road_accident'||p.road!==v.road||scene.ignore.has(v)||(v.mission&&v.mission.incident===scene.id))continue;
  const r=p.road,prog=v.sign===1?p.s:r.len-p.s,d=prog-v.t*r.len;
  if(d<-6)continue;
  const half=(typeof shownLengths!=='undefined'?shownLengths[v.kind]:8)/2;
  if(v.sign===p.side||r.w<14)gap=Math.min(gap,Math.max(0,d-half-9));   // blocked lane: stop and queue
  else if(d<35)gap=Math.min(gap,1);                                    // opposite lane: crawl past
 }
 return gap;
}
function agentLyingPerson(out,x,y,z,rot,cloth,skin){
 const S=typeof peopleScale==='number'?peopleScale:1,put=modelFrame(out,x,y,z,rot,S);
 put(0,0,.78,.22,.22,.24,skin);put(0,0,.28,.42,.24,.62,cloth);put(.3,0,.3,.12,.14,.55,cloth);put(-.3,0,.22,.12,.14,.55,cloth);
 put(.11,0,-.42,.15,.17,.82,'#3a3f4a');put(-.13,0,-.38,.15,.17,.82,'#3a3f4a');
}
function drawIncidents(out){
 if(typeof responseDraw==='function')responseDraw(out);
 if(typeof storyDraw==='function')storyDraw(out);
 agentQueueTick();
 if(!incidentScenes.size)return;
 const T=performance.now()/1000,VS=typeof vehicleScale==='number'?vehicleScale:1,PS=typeof peopleScale==='number'?peopleScale:1;
 const ease=x=>x<=0?0:x>=1?1:1-(1-x)**3;
 for(const scene of incidentScenes.values()){
  const t=T-scene.t0;
  for(const p of scene.parts){
   if(p.type==='road_accident'&&p.road){
    const a=p.heading,fx=Math.sin(a),fz=Math.cos(a),rx=Math.cos(a),rz=-Math.sin(a),carLen=4.3*VS,impact=1.4,k=ease((t-impact)/.7);
    const bx=p.cx+fx*carLen*.55,bz=p.cz+fz*carLen*.55;
    // Struck car: pushed forward and turned by the impact.
    const B={x:bx+fx*1.6*VS*k+rx*.6*VS*k,z:bz+fz*1.6*VS*k+rz*.6*VS*k,a:a-.38*k};
    drawStreetVehicle(out,{kind:'car',model:'SUV',color:'#d8d2c4'},B.x,.14,B.z,B.a,true);
    // Striking car: drives in fast, hits the rear of the first car, then spins.
    const before=t<impact,ax=bx-fx*carLen*1.02,az=bz-fz*carLen*1.02;
    const run=before?(1-t/impact)*30:0,A={x:ax-fx*run-rx*.9*VS*k,z:az-fz*run-rz*.9*VS*k,a:a+.62*k};
    drawStreetVehicle(out,{kind:'car',model:'sedan',color:'#a8322d'},A.x,.14,A.z,A.a,true);
    if(t>impact){
     const hit=[bx-fx*carLen*.5,bz-fz*carLen*.5],spread=ease((t-impact)/.5);
     for(let i=0;i<14;i++){const ang=i*2.39996+a,r=(1.2+(i*37%10)*.45)*VS*spread;out.push({k:'b',x:hit[0]+Math.sin(ang)*r,y:.25,z:hit[1]+Math.cos(ang)*r,w:.22*VS,h:.05,d:.16*VS,col:i%3?'#bcd7e0':'#2e3236',rot:ang});}
     // Hazard lights blink on both cars.
     if(T*1.6%1<.5)for(const c of [A,B]){const cf=[Math.sin(c.a),Math.cos(c.a)],cr=[Math.cos(c.a),-Math.sin(c.a)];
      for(const [u,f] of [[.8,1.9],[-.8,1.9],[.8,-1.9],[-.8,-1.9]])out.push({k:'b',x:c.x+(cr[0]*u+cf[0]*f)*VS,y:.62*VS,z:c.z+(cr[1]*u+cf[1]*f)*VS,w:.32*VS,h:.18*VS,d:.2*VS,col:'#ffa21a',rot:c.a,emits:true});}
     // Steam from the crumpled bonnet is drawn by the particle system (cityIncidentFx).
     p.steam={x:A.x+fx*1.6*VS,z:A.z+fz*1.6*VS,y:1.1*VS};
     // Warning cones behind the crash.
     for(let i=0;i<3;i++){const cx=ax-fx*(carLen+4+i*3.5)+rx*(i-1)*1.4,cz=az-fz*(carLen+4+i*3.5)+rz*(i-1)*1.4;
      out.push({k:'b',x:cx,y:.24,z:cz,w:.5*VS,h:.12,d:.5*VS,col:'#262626',rot:a});out.push({k:'b',x:cx,y:.36,z:cz,w:.3*VS,h:.75*VS,d:.3*VS,col:'#ff6a00',rot:a});}
    }
    // A pedestrian crossing in front is knocked down at the moment of impact.
    const px=bx+rx*2.6*VS+fx*1.5*VS,pz=bz+rz*2.6*VS+fz*1.5*VS;
    if(t<impact)drawCitizen(out,px+rx*(1-t/impact)*4,.2,pz+rz*(1-t/impact)*4,a-Math.PI/2,undefined,T*4,11,'#3d6fa8');
    else agentLyingPerson(out,px+rx*1.2*VS*k,.2,pz+rz*1.2*VS*k,a+1.9,'#3d6fa8','#a77555');
    if(t>impact)agentLyingPerson(out,A.x-rx*2.4*VS,.2,A.z-rz*2.4*VS,a-2.4,'#8f6a3a','#946547');
    // Onlookers walk in and gather around.
    if(t>impact+1)for(let i=0;i<7;i++){
     const ang=a+1.2+i*.62,g=ease((t-impact-1-i*.35)/4.5),rad=(7+(i%3)*1.6)*PS*(1+(1-g)*2.4),gx=bx+Math.sin(ang)*rad,gz=bz+Math.cos(ang)*rad;
     if(g>0)drawCitizen(out,gx,.2,gz,Math.atan2(bx-gx,bz-gz),undefined,g<1?T*4:0,20+i);
    }
   }else if(p.type==='traffic_congestion'&&p.road){
    const r=p.road,glow=.5+.5*Math.sin(T*4),len=Math.min(r.len,90),s0=Math.max(0,p.s-len/2);
    for(const side of [-1,1]){const o=side*(r.w/2-.4);for(let s=s0;s<Math.min(r.len,s0+len);s+=6)
     if((s/6+T*3)%2<1.2)out.push({k:'b',x:r.x1+p.dx*s+p.dz*o,y:.27,z:r.z1+p.dz*s-p.dx*o,w:.5,h:.06,d:4.2,col:glow>.5?'#ff3b30':'#b91c1c',rot:Math.atan2(p.dx,p.dz),emits:true});}
   }else if(p.type==='building_fire'){
    // Flames and smoke are particles (cityIncidentFx); here only windows lit by the fire inside, on all four
    // faces of the upper floors, each flickering on its own.
    const c=Math.cos(p.rot),s=Math.sin(p.rot),grow=ease(t/3);
    if(p.fit)for(const [nu,nv,span] of [[0,1,p.w],[0,-1,p.w],[1,0,p.d],[-1,0,p.d]]){
     const cols=Math.max(2,Math.min(6,Math.floor(span/7)));
     for(let f=0;f<2;f++)for(let k=0;k<cols;k++){
      const i=f*7+k+nu*3+nv*5,fl=Math.sin(T*(5+i%4)+i*2.3)*.5+.5;if(fl<.25||((i*7919)%5)===0)continue;
      const along=(k+.5)/cols-.5,u=nu?nu*(p.w/2+.15):along*p.w,v=nv?nv*(p.d/2+.15):along*p.d,y=p.h-2.4-f*3.4;if(y<2)continue;
      out.push({k:'b',x:p.bx+u*c+v*s,y,z:p.bz-u*s+v*c,w:nu?.2:1.9,h:1.5,d:nu?1.9:.2,col:fl>.7?'#ffc46b':'#ff7a22',rot:p.rot,emits:grow>.3});
     }
    }
   }else if(p.type==='power_outage'){
    // Sparks and smoke are particles (cityIncidentFx).
   }
  }
 }
}

// ---------- Fire, smoke, steam and sparks as GPU particles ----------
// Soft round sprites instead of boxes: additive flames that flicker, rise and cool from yellow-white to deep red,
// and a rolling smoke plume that widens and drifts downwind. Particle positions are a pure function of time and a
// per-particle random seed, so nothing accumulates between frames.
function cityIncidentFx(T,scene){
 const FIRE=2400,SMOKE=1600,owned=[],own=x=>{owned.push(x);return x;};
 const rnd=new Float32Array(Math.max(FIRE,SMOKE)*8);for(let i=0;i<rnd.length;i++){const x=Math.sin(i*127.1+311.7)*43758.5453;rnd[i]=x-Math.floor(x);}
 const h=(i,k)=>rnd[i*8+k];
 function layer(n,additive){
  const g=own(new T.BufferGeometry()),pos=new Float32Array(n*3),col=new Float32Array(n*4),size=new Float32Array(n),seed=new Float32Array(n);
  for(let i=0;i<n;i++)seed[i]=h(i,7);
  g.setAttribute('position',new T.BufferAttribute(pos,3).setUsage(T.DynamicDrawUsage));
  g.setAttribute('aColor',new T.BufferAttribute(col,4).setUsage(T.DynamicDrawUsage));
  g.setAttribute('aSize',new T.BufferAttribute(size,1).setUsage(T.DynamicDrawUsage));
  g.setAttribute('aSeed',new T.BufferAttribute(seed,1));
  const uniforms={uHeight:{value:800},uTime:{value:0}};
  const m=own(new T.ShaderMaterial({uniforms,transparent:true,depthWrite:false,blending:additive?T.AdditiveBlending:T.NormalBlending,
   vertexShader:'attribute vec4 aColor;attribute float aSize,aSeed;uniform float uHeight;varying vec4 vColor;varying float vSeed;\n'+
   'void main(){vec4 mv=modelViewMatrix*vec4(position,1.);gl_Position=projectionMatrix*mv;\n'+
   'gl_PointSize=min(900.,aSize*projectionMatrix[1][1]*uHeight*.5/max(.5,-mv.z));vColor=aColor;vSeed=aSeed;}',
   fragmentShader:'uniform float uTime;varying vec4 vColor;varying float vSeed;\n'+
   'float hs(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}\n'+
   'float vn(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(hs(i),hs(i+vec2(1,0)),f.x),mix(hs(i+vec2(0,1)),hs(i+1.),f.x),f.y);}\n'+
   'void main(){vec2 c=gl_PointCoord*2.-1.;float a=vSeed*6.2831;c=mat2(cos(a),-sin(a),sin(a),cos(a))*c;float d=length(c);if(d>1.)discard;\n'+
   'vec2 q=c*2.2+vSeed*17.;float n=vn(q+vec2(0.,uTime*'+(additive?'1.6':'.25')+'))*.6+vn(q*2.1-uTime*.3)*.4;\n'+
   (additive
    ?'float body=smoothstep(1.,.05,d+(n-.5)*.55);vec3 hot=mix(vColor.rgb,vec3(1.,.82,.45),pow(1.-d,3.)*.5);gl_FragColor=vec4(hot*.62,body*body*vColor.a);'
    :'float body=smoothstep(1.,.25,d+(n-.5)*.8);float shade=.78+.32*(1.-c.y*.5)*n;gl_FragColor=vec4(vColor.rgb*shade,body*vColor.a);')+
   '\n#include <colorspace_fragment>\n}'}));
  const pts=new T.Points(g,m);pts.frustumCulled=false;pts.renderOrder=additive?11:10;
  const v2=new T.Vector2();pts.onBeforeRender=r=>{r.getDrawingBufferSize(v2);uniforms.uHeight.value=v2.y;};
  scene.add(pts);return {g,pos,col,size,uniforms,pts,n:0,max:n};
 }
 const smoke=layer(SMOKE,false),fire=layer(FIRE,true);
 const put=(L,x,y,z,s,r,g,b,a)=>{if(L.n>=L.max||a<=.003)return;const i=L.n++;L.pos[i*3]=x;L.pos[i*3+1]=y;L.pos[i*3+2]=z;L.size[i]=s;L.col[i*4]=r;L.col[i*4+1]=g;L.col[i*4+2]=b;L.col[i*4+3]=a;};
 const sm=(a,b,x)=>{const t=Math.max(0,Math.min(1,(x-a)/(b-a)));return t*t*(3-2*t);};
 // Flame colour as it rises and cools: white-yellow core, orange, red, dark red.
 const flame=ph=>ph<.2?[1,.62-ph*.8,.16-ph*.5]:ph<.55?[1,.46-(ph-.2)*.75,.04]:[1-(ph-.55)*1.3,.2-(ph-.55)*.35,.02];
 const wind=[.82,.32];
 function burn(id,x0,y0,z0,rad,height,count,grow,T0,base){   // one flame tongue made of `count` particles
  for(let j=0;j<count;j++){
   const i=base+j,life=.55+.6*h(i,2),ph=(T0/life+h(i,1))%1,ang=h(i,3)*6.283,r=Math.sqrt(h(i,4))*rad*(1-ph*.65);
   const sway=Math.sin(T0*3.1+i*.7)*ph*rad*.35,lift=Math.pow(ph,.85)*height*(.75+.5*h(i,5));
   const [cr,cg,cb]=flame(ph),a=sm(0,.08,ph)*Math.pow(1-ph,1.3)*.6*grow;
   put(fire,x0+Math.cos(ang)*r+(wind[0]*ph*.25*height)+sway,y0+lift,z0+Math.sin(ang)*r+wind[1]*ph*.25*height,
    (rad*1.15+1.2)*(1-ph*.5)*(.7+.6*h(i,6))*grow,cr,cg,cb,a);
  }
 }
 function plume(x0,y0,z0,spread,rise,count,grow,T0,base,dark,big=1){
  for(let j=0;j<count;j++){
   const i=base+j,life=8+6*h(i,2),ph=(T0/life+h(i,1))%1,ang=h(i,3)*6.283,r=Math.sqrt(h(i,4))*spread*(.35+ph*1.6);
   const drift=Math.pow(ph,1.35)*rise*.75,curl=Math.sin(T0*.35+i*1.3)*ph*spread*.6;
   const g=dark+(1-dark)*Math.pow(ph,.7)*.5,warm=1-sm(0,.18,ph);   // bottom of the plume lit by the flames
   put(smoke,x0+Math.cos(ang)*r+wind[0]*drift+curl,y0+ph*rise*(.8+.4*h(i,5))*grow,z0+Math.sin(ang)*r+wind[1]*drift,
    (spread*.9+ph*spread*3.4)*(.7+.6*h(i,6))*big*(.5+.5*grow),g+warm*.28,g+warm*.12,g+warm*.04,sm(0,.07,ph)*Math.pow(1-ph,1.6)*.82*grow);
  }
 }
 return {update(){
  fire.n=smoke.n=0;
  if(typeof incidentScenes!=='undefined'&&incidentScenes.size){
   const now=performance.now()/1000;
   for(const sc of incidentScenes.values()){
    const t=now-sc.t0,sev=.6+.2*(sc.sev||3);let k=0;
    for(const p of sc.parts){
     k++;const salt=(sc.id.length*131+k*977)%400;
     if(p.type==='building_fire'&&p.bx!=null){
      const grow=sm(0,3,t),c=Math.cos(p.rot),s=Math.sin(p.rot),W=Math.min(p.w,32),D=Math.min(p.d,32),at=(u,v)=>[p.x+u*c+v*s,p.z-u*s+v*c];
      const R=Math.max(3,Math.min(7,Math.min(W,D)*.16))*sev;
      // Roof fires: one big blaze and a few smaller ones across the roof.
      const roof=[[0,0,1],[.28,.25,.7],[-.27,.22,.65],[.25,-.28,.6],[-.25,-.26,.7],[0,.36,.5],[0,-.36,.55]];
      roof.forEach(([u,v,m],q)=>{const [x,z]=at(u*W,v*D);burn(0,x,p.h,z,R*m,R*m*2.8,q?40:90,grow,now,salt+q*97);});
      // Flames licking out of top-floor windows, up the facade (only when the footprint is this building).
      if(p.fit)[[0,1],[.3,-1],[-.3,1]].forEach(([u,side],q)=>{const [x,z]=at(u*W,side*(D/2+.8));burn(0,x,p.h-3,z,1.6*sev,6*sev,22,sm(1,4,t),now,salt+900+q*41);});
      // A thick plume rising from the whole roof.
      const [sx,sz]=at(0,0);plume(sx,p.h+R*1.5,sz,R*1.3,90*sev,Math.round(160*sev),grow,now,salt,.12,1);
     }else if(p.type==='power_outage'){
      // Arcing sparks at the substation, then a thin column of smoke.
      for(let j=0;j<60;j++){const i=salt+j,life=.35+.3*h(i,2),ph=(now/life+h(i,1))%1,burst=Math.sin(now*7+Math.floor(now/life+h(i,1))*3.1)>.1;if(!burst)continue;
       const ang=h(i,3)*6.283,sp=4+5*h(i,4);put(fire,p.x+Math.cos(ang)*sp*ph,4+5*h(i,5)+ph*3-ph*ph*9,p.z+Math.sin(ang)*sp*ph,.55*(1-ph)+.15,.7,.85,1,(1-ph)*.9);}
      plume(p.x,6,p.z,2.5,35,70,sm(0,2,t),now,salt,.22,.6);
     }else if(p.type==='road_accident'&&p.steam){
      plume(p.steam.x,p.steam.y,p.steam.z,1.1,12,40,sm(1.2,2.5,t),now*1.8,salt,.8,.75);
     }
    }
   }
  }
  for(const L of [fire,smoke]){
   L.g.setDrawRange(0,L.n);L.uniforms.uTime.value=performance.now()/1000;L.pts.visible=L.n>0;
   if(L.n){for(const a of ['position','aColor','aSize'])L.g.attributes[a].needsUpdate=true;}
  }
 },dispose(){for(const L of [fire,smoke])scene.remove(L.pts);for(const x of owned)x.dispose?.();}};
}

// ---------- Alerts: sound and banner ----------
const agentAudio={ctx:null,on:true};
try{agentAudio.on=localStorage.getItem('urbanmind.alertSound')!=='off';}catch{}
function agentUnlockAudio(){
 if(agentAudio.ctx)return agentAudio.ctx.state==='suspended'&&agentAudio.ctx.resume();
 const C=window.AudioContext||window.webkitAudioContext;if(C)agentAudio.ctx=new C();
}
function agentTone(c,out,{type='square',f0,f1=f0,t,dur,vol=.22}){
 const o=c.createOscillator(),g=c.createGain();o.type=type;o.frequency.setValueAtTime(f0,t);if(f1!==f0)o.frequency.exponentialRampToValueAtTime(f1,t+dur);
 g.gain.setValueAtTime(0,t);g.gain.linearRampToValueAtTime(vol,t+.015);g.gain.setValueAtTime(vol,t+dur-.04);g.gain.linearRampToValueAtTime(0,t+dur);
 o.connect(g).connect(out);o.start(t);o.stop(t+dur+.02);
}
function agentCrash(c,out,t){
 const len=c.sampleRate*.5,buf=c.createBuffer(1,len,c.sampleRate),d=buf.getChannelData(0);
 for(let i=0;i<len;i++)d[i]=(Math.random()*2-1)*Math.pow(1-i/len,2.2);
 const src=c.createBufferSource(),f=c.createBiquadFilter(),g=c.createGain();f.type='lowpass';f.frequency.value=1800;g.gain.value=.9;
 src.buffer=buf;src.connect(f).connect(g).connect(out);src.start(t);
}
function agentAlertSound(kind){
 if(!agentAudio.on)return;agentUnlockAudio();const c=agentAudio.ctx;if(!c)return;
 const out=c.createGain(),lp=c.createBiquadFilter();lp.type='lowpass';lp.frequency.value=3200;out.gain.value=.55;out.connect(lp).connect(c.destination);
 let t=c.currentTime+.05;
 if(kind==='road_accident'||kind==='compound'){agentCrash(c,out,t);t+=.45;for(let i=0;i<4;i++){agentTone(c,out,{f0:960,t,dur:.28});agentTone(c,out,{f0:720,t:t+.3,dur:.28});t+=.6;}}
 else if(kind==='building_fire')for(let i=0;i<10;i++){agentTone(c,out,{f0:1050,t,dur:.12,vol:.2});t+=.2;}
 else if(kind==='power_outage'){agentTone(c,out,{type:'sawtooth',f0:320,f1:45,t,dur:.9,vol:.25});t+=1;for(let i=0;i<2;i++){agentTone(c,out,{f0:440,t,dur:.18});t+=.3;}}
 else if(kind==='approval'){for(const [f,dt] of [[784,0],[988,.16],[1175,.32]])agentTone(c,out,{type:'sine',f0:f,t:t+dt,dur:.22,vol:.2});}
 else if(kind==='dispatch'){for(let i=0;i<3;i++){agentTone(c,out,{type:'triangle',f0:650,f1:1250,t,dur:.42,vol:.2});agentTone(c,out,{type:'triangle',f0:1250,f1:650,t:t+.42,dur:.42,vol:.2});t+=.84;}}
 else if(kind==='traffic_congestion'){for(let i=0;i<2;i++){agentTone(c,out,{type:'sawtooth',f0:415,t,dur:.32,vol:.18});agentTone(c,out,{type:'sawtooth',f0:523,t,dur:.32,vol:.12});t+=.45;}}
 else agentTone(c,out,{type:'sine',f0:660,t,dur:.18,vol:.18});
}
function agentAlertBanner(inc,duplicate){
 let el=document.getElementById('agAlert');
 if(!el){el=document.createElement('div');el.id='agAlert';el.setAttribute('role','alert');document.body.appendChild(el);el.onclick=()=>{agentFly(el.dataset.id);el.classList.remove('show');};}
 const title=duplicate?'Already reported':(AGENT_TYPE_LABEL[inc.type]||inc.type).toUpperCase();
 el.dataset.id=inc.id;el.className=duplicate?'dup':'';
 el.innerHTML='<span class="aa-ico"><svg viewBox="0 0 24 24"><path d="M12 3.2l9.3 16.3H2.7z"/><path d="M12 9.5v4.6M12 16.8v.4"/></svg></span><span><b></b><small></small></span>';
 el.querySelector('b').textContent=title;
 el.querySelector('small').textContent=inc.location.name+' · '+inc.id+' · practice'+(duplicate?' (already open)':'')+' · click to see it';
 void el.offsetWidth;el.classList.add('show');
 if(!duplicate){document.body.classList.remove('ag-flash');void document.body.offsetWidth;document.body.classList.add('ag-flash');}
 clearTimeout(agentAlertBanner.timer);agentAlertBanner.timer=setTimeout(()=>el.classList.remove('show'),7000);
}

function installAgents(){
 if(!AGENTS_ON||typeof roads==='undefined'||!roads.length)return;
 if(typeof isOSM!=='undefined'&&isOSM)return;
 agentBuildPanel();agentInstallPicking();
 // Connect at start only if this browser has reached the backend before; otherwise when the monitor opens.
 let remembered=false;try{remembered=localStorage.getItem('urbanmind.agents')==='on';}catch{}
 if(remembered)agentConnect();
 window.city=window.city||{};
 window.city.agents={hub:agentHub,connect:agentConnect,send:agentSend,pickAt:agentPickAt,cityStatic:agentCityStatic,telemetry:agentTelemetry};
}
