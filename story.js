'use strict';
// V41 "How the agents solved it". For one incident, this builds a step-by-step story in plain English: who
// found the problem, who planned, what each agent suggested and why, what the safety check said, what you
// approved, what the city did, and how it ended. It uses only the events the backend recorded for that
// incident (GET /api/incidents/{id}, plus live events), never invented ones. "Play on map" replays the
// story: the camera visits each step, a light marks the place, and a caption says what happened.
const story={incident:'',events:[],pending:[],loaded:'',loading:false,error:'',steps:[],
 playing:false,paused:false,idx:-1,timer:0,spot:null,caption:null,marker:null};

const STORY_TYPE={road_accident:'road accident',building_fire:'building fire',power_outage:'power cut',traffic_congestion:'traffic jam',compound:'big emergency'};
const STORY_COL={vision:'#38bdf8',coordinator:'#a78bfa',knowledge:'#f472b6',energy:'#facc15',emergency:'#f87171',routing:'#60a5fa',
 traffic:'#4ade80',evaluator:'#2dd4bf',policy_gate:'#cbd5e1',operator:'#fb923c',city:'#14b8a6'};
const STORY_WHO={policy_gate:'Safety check',operator:'You',city:'The city'};
const STORY_ICON={policy_gate:'<path d="M12 3l7 3v5c0 4.5-3 8.3-7 10-4-1.7-7-5.5-7-10V6z"/><path d="M9 12l2 2 4-4"/>',
 operator:'<circle cx="12" cy="8" r="3.5"/><path d="M5 20c.8-3.8 3.6-6 7-6s6.2 2.2 7 6"/>',
 city:'<path d="M3 21V10l5-3v14M8 21V4l7 3v14M15 21v-9l6 2v7M2 21h20"/>'};
// The safety rules of the knowledge graph, in plain words.
const STORY_RULE={R1:'switch off a burning building\'s power before using water',R2:'a hospital without power gets its backup generator',
 R3:'start a hospital\'s generator before switching off its power',R4:'bring power back from a nearby area that still has it',
 R5:'traffic lights without power work as all-way stops',R6:'never close a bridge',R7:'send medical help to road accidents',
 R8:'send fire engines to fires',R9:'never switch off a power station',R10:'a big emergency follows the rules of all its parts'};

function storyWho(n){return STORY_WHO[n]||(typeof agentTitle==='function'?agentTitle(n):n);}
function storyIcon(n){
 if(STORY_ICON[n])return STORY_ICON[n];
 const a=typeof agentHub!=='undefined'&&agentHub.agents.get(n);
 return a&&typeof AGENT_ICONS!=='undefined'?AGENT_ICONS[a.category]||'':'';
}
function storyEsc(s){return typeof agentEsc==='function'?agentEsc(s):String(s??'');}
function storySecs(s){s=Math.round(+s||0);return s<90?s+' s':Math.floor(s/60)+' min '+(s%60?s%60+' s':'');}
function storyMetres(m){m=+m||0;return m>=1000?(m/1000).toFixed(1)+' km':Math.round(m)+' m';}
function storyList(a){a=a.filter(Boolean);return a.length<2?a.join(''):a.slice(0,-1).join(', ')+' and '+a[a.length-1];}

// ---------- Where on the map a step happened ----------
function storyFacility(id){return typeof facilities!=='undefined'?facilities.find(f=>f.id===id):null;}
function storySubstation(zone){return typeof facilities!=='undefined'?facilities.find(f=>f.type==='power'&&f.zone===zone):null;}
function storyIncPlace(inc){return inc&&inc.location?{x:inc.location.x,z:inc.location.z,size:70}:null;}
function storyActionPlace(a,inc){
 const p=a.params||{};
 if(a.type==='backup_power'){const f=storyFacility(p.facility);if(f)return {x:f.x,z:f.z,size:50};}
 if(a.type==='isolate_power'){
  if(Number.isFinite(p.x))return {x:p.x,z:p.z,size:50};
  const f=storyFacility(p.target);if(f)return {x:f.x,z:f.z,size:50};
 }
 if(a.type==='backfeed_zone'){
  const s=storySubstation(p.from_zone),t=storySubstation(p.zone);
  if(s&&t)return {x:(s.x+t.x)/2,z:(s.z+t.z)/2,size:Math.min(500,Math.hypot(s.x-t.x,s.z-t.z)*.7)};
 }
 if(a.type==='signal_priority'&&typeof junctions!=='undefined'){const j=junctions.find(j=>j.id===p.junction);if(j)return {x:j.x,z:j.z,size:40};}
 if(a.type==='close_road'&&typeof agentRoad==='function'){const r=agentRoad(p.road);if(r)return {x:(r.x1+r.x2)/2,z:(r.z1+r.z2)/2,size:50};}
 if(a.type==='dispatch_unit'||a.type==='set_route'){
  // The unit's home station: the nearest station of its service to the incident is a good stand-in.
  const s=p.service||{ambulance:'hospital','fire engine':'fire','police car':'police'}[p.label];
  const v=typeof responseVehicle==='function'?responseVehicle(p.unit):null;
  if(v&&v.road&&typeof curveAt==='function'){const q=curveAt(v).p;return {x:q[0],z:q[2],size:60};}
  if(s&&typeof facilities!=='undefined'&&inc){let best=null,d=Infinity;for(const f of facilities)if(f.type===s){const k=Math.hypot(f.x-inc.location.x,f.z-inc.location.z);if(k<d){d=k;best=f;}}if(best)return {x:best.x,z:best.z,size:60};}
 }
 return storyIncPlace(inc);
}

// ---------- Plain-English action text ----------
function storyUnit(p){return (p.label||'vehicle')+' '+(p.unit||'');}
function storyDo(a){
 const p=a.params||{};
 switch(a.type){
  case 'dispatch_unit':return 'Send '+storyUnit(p)+(p.eta_s!=null?' (about '+storySecs(p.eta_s)+' away)':'');
  case 'set_route':return 'Drive '+p.unit+' on the fastest roads: '+storyMetres(p.length_m)+(p.eta_s!=null?', about '+storySecs(p.eta_s):'');
  case 'signal_priority':return 'Turn the traffic light at '+p.junction+' green'+(p.unit?' for '+p.unit:'')+' ('+p.hold_s+' s)';
  case 'close_road':return 'Close road '+p.road+' to other cars';
  case 'backup_power':return 'Start the backup generator at '+(p.name||p.facility);
  case 'backfeed_zone':return 'Send power to area '+p.zone+' from area '+p.from_zone+' through cable '+(p.tie||'')+(p.tie_m?' ('+storyMetres(p.tie_m)+')':'');
  case 'isolate_power':return 'Switch off the power to '+(p.name||p.target);
 }
 return a.type;
}
function storyDone(a){
 const p=a.params||{};
 switch(a.type){
  case 'dispatch_unit':return storyUnit(p)+' is on its way';
  case 'set_route':return p.unit+' follows the planned roads';
  case 'signal_priority':return 'traffic light '+p.junction+' turns green when '+(p.unit||'the vehicle')+' comes';
  case 'close_road':return 'road '+p.road+' is closed, with barriers at both ends';
  case 'backup_power':return 'the generator at '+(p.name||p.facility)+' is running';
  case 'backfeed_zone':return 'area '+p.zone+' has power again, from area '+p.from_zone;
  case 'isolate_power':return 'the power to '+(p.name||p.target)+' is off';
 }
 return a.type;
}
function storyWhy(a,inc){
 const p=a.params||{};
 switch(a.type){
  case 'dispatch_unit':return 'it is the closest free '+(p.label||'vehicle');
  case 'set_route':return 'it is the quickest way to the place';
  case 'signal_priority':return 'so '+(p.unit||'the vehicle')+' does not wait at a red light';
  case 'close_road':return 'the crash blocks this road, so other cars go around it';
  case 'backup_power':return p.reason==='fire'?'its power must be switched off for the firefighters, so the generator must run first':'area '+(p.zone||'')+' has no power and patients need electricity';
  case 'backfeed_zone':return 'area '+p.zone+' is dark, area '+p.from_zone+' still has power, and a cable joins them';
  case 'isolate_power':return 'firefighters must not spray water on live electricity';
 }
 return a.rationale||'';
}
// Each policy check, as the thing that must be true.
const STORY_CHECK={parameters:'the request is complete',fresh_state:'the city data is up to date',incident_active:'the problem is still open',
 unit_exists:'the vehicle exists',unit_service:'it is the right kind of vehicle',unit_free:'the vehicle is free',route_valid:'the route uses open roads',
 route_length:'the route is not too long',route_start:'the route starts where the vehicle is',junction_exists:'the traffic light exists',
 axis_allowed:'the direction is allowed',hold_limits:'the green time is within limits',signal_not_held:'no other problem holds this light',
 signal_count:'not too many lights are held',road_exists:'the road exists',not_bridge:'it is not a bridge',not_closed:'the road is not already closed',
 detour_exists:'cars can go around it',closure_count:'not too many roads are closed',energy_available:'the power agents are running',
 facility_exists:'the place exists',is_hospital:'it is a hospital',not_on_backup:'its generator is not already on',zones_exist:'both areas exist',
 zone_dark:'the area really has no power',source_healthy:'the other area has its own power',source_free:'the other area is not already helping',
 tie_line:'a cable joins the two areas',target_exists:'the building exists',not_substation:'it is not a power station',
 not_isolated:'its power is not already off',hospital_backup_first:'the hospital generator runs first'};
function storyCheckText(c){return STORY_CHECK[c.rule]||String(c.rule||'').replace(/_/g,' ');}
// Phase D: one plan from the plan check, in plain words.
function storyPlanFacts(p){
 const k=p.kpis||{},out=[];
 if(!p.tested)return ['not tested (no time left)'];
 if(k.response_s!=null&&k.units_sent)out.push('help in '+storySecs(k.response_s));
 if(k.hospital_s)out.push('hospital without power '+storySecs(k.hospital_s));
 if(k.power_restored_s!=null)out.push('power back in '+storySecs(k.power_restored_s));
 if(k.trip_chance>0)out.push(Math.round(k.trip_chance*100)+'% chance a substation trips');
 else if((k.cascade||0)>=0.5)out.push('some risk elsewhere');
 return out;
}
function storyPlanLine(p){
 if(p.tested&&!p.admissible)return p.label+': not allowed, '+(p.reasons||[])[0];
 const f=storyPlanFacts(p);return p.label+(f.length?': '+f.join(', '):'');
}

// ---------- Building the story from recorded events ----------
function storyBuild(inc,events){
 const steps=[],acts=new Map(),t0=events.length?events[0].ts:(inc.created_at||0);
 const add=(who,text,ev,place,lines)=>{
  if(done){const g=done;done=null;add('city',g.list.length===1?'Done: '+storyDone(g.list[0])+'.':'Done in the city:',g.ev,storyActionPlace(g.list[0],inc),g.list.length===1?[]:g.list.map(x=>storyDone(x)));}
  steps.push({who,text,lines:lines||[],ts:ev?ev.ts:t0,t:Math.max(0,(ev?ev.ts:t0)-t0),place:place||storyIncPlace(inc)});return steps[steps.length-1];
 };
 let proposed=null,done=null,released=[],dropped=[],closed=false;
 // Closing: everything the agents changed is undone, then the Evaluator gives its verdict.
 const closeStep=ev=>{
  if(closed)return;closed=true;
  add('operator','You closed the problem.'+(released.length?' Everything the agents changed is set back to normal:':''),ev,null,
   released.map(a=>'undone: '+storyDo(a).replace(/^./,c=>c.toLowerCase())).concat(dropped.map(a=>'not done (closed before you approved): '+storyDo(a).replace(/^./,c=>c.toLowerCase()))));
 };
 for(const e of events){
  const d=e.data||{};
  if(e.type.startsWith('action.')&&d.action)acts.set(d.action.id,d.action);
  if(e.type==='incident.created'){
   const i=d.incident||inc,parts=(i.components||[]).map(c=>STORY_TYPE[c.type]).filter(Boolean);
   add('vision','Found a '+(STORY_TYPE[i.type]||i.type)+' at '+i.location.name+'.'+(parts.length>1?' It is really '+storyList(parts)+'.':'')+' Level '+(i.severity||3)+' of 5.',e);
  }
  else if(e.type==='agent.message'){
   const s=d.sender,r=d.recipient,k=d.kind,x=d.data||{};
   if(s==='coordinator'&&r==='all'&&Array.isArray(x.required)){
    add('coordinator','Looked at the problem and chose who should help: '+(storyList(x.required.map(storyWho))||'nobody')+'.',e,null,
     x.required.map(a=>storyWho(a)+': '+(typeof AGENT_ROLE!=='undefined'&&AGENT_ROLE[a]||'helps').replace(/^./,c=>c.toLowerCase())));
   }
   else if(s==='knowledge'&&r==='coordinator'&&Array.isArray(x.rules)){
    const rules=[...new Set(x.rules.map(q=>(String(q).match(/R\d+/)||[])[0]).filter(Boolean))],lines=rules.map(q=>STORY_RULE[q]||q);
    const crit=Object.values(x.zones||{}).flatMap(z=>z.critical||[]).map(id=>storyFacility(id)?.name||id);
    add('knowledge','Checked the city map and the safety rules.'+(lines.length?' Rules to follow:':' No special rule applies.'),e,null,
     lines.concat(crit.length?['Important places in the area: '+storyList([...new Set(crit)])]:[]));
   }
   else if(s==='knowledge'&&r==='energy'&&Array.isArray(x.ties)){
    add('knowledge',x.ties.length?'Told the Energy Agent which nearby areas are joined by a cable:':'Told the Energy Agent that no cable joins this area to another one.',e,null,
     x.ties.map(t=>'area '+t.neighbour+', cable '+(t.tie||'')+' ('+storyMetres(t.length)+')'));
   }
   else if(s==='routing'&&r==='emergency'&&Array.isArray(x.etas)){
    const ok=x.etas.filter(t=>t.eta_s!=null).sort((a,b)=>a.eta_s-b.eta_s);
    add('routing',ok.length?'Worked out how long each free vehicle needs to get there:':'None of the free vehicles can reach the place.',e,null,ok.slice(0,4).map(t=>t.unit+': '+storySecs(t.eta_s)+' ('+storyMetres(t.length_m)+')'));
   }
   else if(s==='policy_gate'){
    const pass=(x.passed||[]).length,stop=(x.rejected||[]).length;
    add('policy_gate','Checked every suggestion against the safety rules: '+pass+' safe'+(stop?', '+stop+' stopped':'')+'.'+(pass&&r==='operator'?' The safe ones now wait for you.':''),e,null,
     (x.rejected||[]).map(id=>{const a=acts.get(id);if(!a)return id;const bad=(a.checks||[]).filter(c=>!c.ok);return 'Stopped: '+storyDo(a)+(bad.length?' (needs: '+storyCheckText(bad[0])+')':'');}));
   }
   else if(k==='inform'&&x.decision&&Array.isArray(x.actions)){
    const list=x.actions.map(id=>acts.get(id)).filter(Boolean),yes=x.decision==='approve';
    const who=x.by==='operator'?'operator':'policy_gate';
    add(who,(x.by==='operator'?'You ':'Approved automatically: ')+(x.by==='operator'?(yes?'approved ':'said no to ')+list.length+' step'+(list.length===1?'':'s')+'.':list.length+' step'+(list.length===1?'':'s')+'.'),e,
     list.length?storyActionPlace(list[0],inc):null,list.map(storyDo));
   }
   else if(s==='emergency'&&r==='coordinator'&&x.actual_s!=null){
    add('emergency',x.unit+' reached the place in '+storySecs(x.actual_s)+'. It was expected in '+storySecs(x.predicted_s)+'.',e);
   }
   else if(s==='evaluator'&&r==='routing'&&x.factor){
    add('evaluator','Learned from the real trips: future travel times are now multiplied by '+(+x.factor).toFixed(2)+'.',e);
   }
   else if(s==='executor'&&/^Incident closed/.test(d.content||''))closeStep(e);
   else if(k==='notice'&&!/^Not executed/.test(d.content||'')){
    add(s==='executor'?'city':s,'Note: '+d.content,e);
   }
  }
  else if(e.type==='action.proposed'&&d.action){
   const a=d.action;
   if(proposed&&proposed.who===a.agent&&proposed.step===steps[steps.length-1]&&!done){proposed.step.lines.push(storyDo(a)+'. Why: '+storyWhy(a,inc)+'.');proposed.step.text='Suggested '+proposed.step.lines.length+' steps:';}
   else proposed={who:a.agent,step:add(a.agent,'Suggested:',e,storyActionPlace(a,inc),[storyDo(a)+'. Why: '+storyWhy(a,inc)+'.'])};
  }
  else if(e.type==='action.executed'&&d.action){
   if(!done)done={ev:e,list:[]};done.list.push(d.action);
  }
  else if(e.type==='action.failed'&&d.action){
   const a=d.action,r=a.result&&typeof a.result==='object'?a.result.detail:a.result;
   add('city','Could not do: '+storyDo(a)+(r?' ('+r+')':'')+'.',e,storyActionPlace(a,inc));
  }
  else if(e.type==='plan.compared'&&Array.isArray(d.plans)){
   const n=d.plans.length;
   add('coordinator','Before asking you, tested '+n+' possible plan'+(n===1?'':'s')+' in a copy of the city and chose "'+(d.chosen_label||'')+'".'+
    (d.needs_review?' It is the safe choice, so check it carefully.':''),e,null,d.plans.map(p=>(p.id===d.chosen?'✓ ':'')+storyPlanLine(p)));
  }
  else if(e.type==='action.released'&&d.action)released.push(d.action);
  else if(e.type==='action.rejected'&&d.action&&d.action.decided_by==='incident closed')dropped.push(d.action);
  else if(e.type==='incident.updated'&&d.incident?.status==='closed')closeStep(e);
  else if(e.type==='evaluation.created'&&d.evaluation){
   if(d.evaluation.trigger==='close')closeStep(e);
   const v=d.evaluation,m=v.metrics||{},word={good:'Good',acceptable:'OK',poor:'Poor',failed:'Failed',info:'Noted'}[v.verdict]||v.verdict;
   if(v.trigger==='arrival')add('evaluator','Checked the trip of '+v.subject+': '+storySecs(m.actual_s)+' instead of '+storySecs(m.predicted_s)+'. Result: '+word+'.',e);
   else if(v.trigger==='timeout')add('evaluator',v.subject+' has not arrived after '+storySecs(m.waited_s)+' (expected '+storySecs(m.predicted_s)+'). Result: '+word+'.',e);
   else if(v.trigger==='failure')add('evaluator','Noted a step that failed: '+v.subject+'.',e);
   else add('evaluator','Final check. Result: '+word+'.',e,null,[
    (m.executed??0)+' of '+(m.proposed??0)+' suggested steps were done',
    m.policy_rejected?m.policy_rejected+' stopped by the safety check':'',m.operator_rejected?m.operator_rejected+' you said no to':'',m.failed?m.failed+' failed':'',
    m.arrivals?m.arrivals+' vehicle(s) reached the place':'',m.power_restored_s!=null?'power came back after '+storySecs(m.power_restored_s):'',
    m.duration_s!=null?'the whole problem took '+storySecs(m.duration_s):''].filter(Boolean));
  }
 }
 if(done)add(null);
 if(steps.length&&steps[steps.length-1].who===null)steps.pop();
 return steps;
}
// One-line summary for the top of the story.
function storySummary(inc,steps){
 const helpers=[...new Set(steps.map(s=>s.who).filter(w=>typeof agentHub!=='undefined'&&agentHub.agents.has(w)))];
 const fin=steps.filter(s=>s.who==='evaluator'&&/^Final check/.test(s.text)).pop();
 return helpers.length+' agent'+(helpers.length===1?'':'s')+' worked on this: '+storyList(helpers.map(storyWho))+'.'+
  (fin?' '+fin.text.replace('Final check. ',''):inc.status==='closed'?'':' The problem is still open, so the story is still growing.');
}

// ---------- Loading ----------
function storyOpen(id){
 if(typeof agentHub==='undefined')return;
 const p=agentHub.panel;if(p&&p.hidden)document.getElementById('agentToggle')?.click();
 agentHub.tab='story';if(story.incident!==id)storyStop();story.incident=id;storyLoad(id);
 if(typeof agentRender==='function'){document.getElementById('agBody')&&(document.getElementById('agBody').innerHTML='');agentRender();}
}
async function storyLoad(id){
 if(!id||typeof agentHub==='undefined')return;
 story.loading=true;story.error='';story.pending=[];story.events=[];story.loaded='';
 try{
  const r=await fetch(agentHub.url+'/api/incidents/'+encodeURIComponent(id));
  if(!r.ok)throw new Error(r.status===404?'the backend does not know this problem any more':'HTTP '+r.status);
  const j=await r.json();if(story.incident!==id)return;
  const last=j.timeline.length?j.timeline[j.timeline.length-1].ts:0;
  story.events=j.timeline.concat(story.pending.filter(e=>e.ts>last));
  if(j.incident)agentHub.incidents.set(id,{...agentHub.incidents.get(id),...j.incident});
 }catch(err){
  // Offline or restarted backend: fall back to the events this page saw.
  story.events=agentHub.timeline.filter(e=>(e.incident_id||e.data?.incident_id)===id);
  if(!story.events.length)story.error='Could not load the story: '+err.message+'.';
 }
 story.loaded=id;story.loading=false;story.pending=[];agentRender();
}
// Called by agents.js for each live event, so an open story keeps growing.
function storyLive(ev){
 const id=ev.incident_id||ev.data?.incident_id;if(!id||id!==story.incident)return;
 if(story.loading)story.pending.push(ev);else if(story.loaded===id)story.events.push(ev);
}

// ---------- The "How solved" tab ----------
function storyHtml(){
 const incs=[...agentHub.incidents.values()].sort((a,b)=>(b.created_at||0)-(a.created_at||0));
 if(!incs.length)return '<div class="ag-empty">No problems yet. Start one under <b>New problem</b>, then come back here to see how the agents solved it.</div>';
 if(!story.incident||!agentHub.incidents.has(story.incident))story.incident=incs[0].id;
 if(!story.loading&&story.loaded!==story.incident)storyLoad(story.incident);
 const inc=agentHub.incidents.get(story.incident);
 const pick='<select id="stInc">'+incs.map(i=>'<option value="'+storyEsc(i.id)+'"'+(i.id===story.incident?' selected':'')+'>'+storyEsc(i.id+' · '+(AGENT_TYPE_LABEL[i.type]||i.type)+' · '+i.location.name+(i.status==='closed'?' (closed)':''))+'</option>').join('')+'</select>';
 if(story.loading||story.loaded!==story.incident)return pick+'<div class="ag-empty">Loading the story...</div>';
 if(story.error)return pick+'<div class="ag-empty">'+storyEsc(story.error)+'</div>';
 const steps=story.steps=storyBuild(inc,story.events);
 if(!steps.length)return pick+'<div class="ag-empty">Nothing recorded for this problem yet.</div>';
 const play=story.playing?'<button id="stStop" class="st-btn">■ Stop</button>':'<button id="stPlay" class="st-btn st-go">▶ Play on map</button>';
 return pick+'<div class="st-sum">'+storyEsc(storySummary(inc,steps))+'</div><div class="st-ctl">'+play+'<span class="ag-sub">Click a step to see it on the map.</span></div>'+
  '<ol class="st-list">'+steps.map((s,i)=>'<li class="st-step'+(story.playing&&i===story.idx?' on':'')+'" data-step="'+i+'" style="--c:'+(STORY_COL[s.who]||'#94a3b8')+'">'+
   '<span class="st-ico"><svg viewBox="0 0 24 24">'+storyIcon(s.who)+'</svg></span><div class="st-main"><div class="ag-row"><b>'+(i+1)+'. '+storyEsc(storyWho(s.who))+'</b><span class="ag-t">+'+storyEsc(storySecs(s.t))+'</span></div>'+
   '<div class="st-text">'+storyEsc(s.text)+'</div>'+(s.lines.length?'<ul>'+s.lines.map(l=>'<li>'+storyEsc(l)+'</li>').join('')+'</ul>':'')+'</div></li>').join('')+'</ol>';
}
function storyClick(b){
 if(b.id==='stPlay'){storyPlay(0);return true;}
 if(b.id==='stStop'){storyStop();return true;}
 return false;
}

// ---------- Replay on the map ----------
function storyShow(i,fly){
 const s=story.steps[i];if(!s)return;
 story.idx=i;const col=STORY_COL[s.who]||'#2dd4bf';
 const prev=story.spot,pl=s.place;
 story.spot=pl?{x:pl.x,z:pl.z,size:pl.size||60,col,t0:performance.now()/1000}:prev;
 if(fly!==false&&pl&&typeof focusPlace==='function'&&(!prev||Math.hypot(prev.x-pl.x,prev.z-pl.z)>25||!story.flown)){
  focusPlace({x:pl.x,z:pl.z,w:Math.max(130,pl.size||0),d:Math.max(130,pl.size||0),h:20,name:storyWho(s.who),type:'Step '+(i+1),id:story.incident,kind:'landmark'},{duration:1.8,select:false});story.flown=true;
 }
 storyMarker(s,i);storyCaption();
 if(typeof agentRender==='function')agentRender();
 document.querySelector('.st-step.on')?.scrollIntoView?.({block:'nearest',behavior:'smooth'});
}
function storyMarker(s,i){
 storyMarkerRemove();
 if(!s.place||typeof addMarkerLabel!=='function')return;
 const a=addMarkerLabel({x:s.place.x,y:22,z:s.place.z,text:'Step '+(i+1)+' · '+storyWho(s.who),color:STORY_COL[s.who],kind:'incident',category:'incident'});
 if(typeof decorateMarker==='function')decorateMarker(a);
 a.el?.classList.add('mk-story');a.el?.style?.setProperty?.('--c',STORY_COL[s.who]||'#2dd4bf');
 if(typeof sortMarkers==='function')sortMarkers();story.marker=a;
}
function storyMarkerRemove(){
 const a=story.marker;if(!a)return;story.marker=null;
 a.el?.remove();const k=labels.indexOf(a);if(k>=0)labels.splice(k,1);if(typeof sortMarkers==='function')sortMarkers();
}
function storyCaption(){
 let el=story.caption;
 if(!el){
  el=document.createElement('div');el.id='storyCaption';el.setAttribute('role','status');document.body.appendChild(el);story.caption=el;
  el.addEventListener('click',e=>{const b=e.target.closest('button');if(!b)return;
   if(b.dataset.st==='back')storyGo(story.idx-1);else if(b.dataset.st==='next')storyGo(story.idx+1);
   else if(b.dataset.st==='pause'){story.paused=!story.paused;if(!story.paused)storyNext();else clearTimeout(story.timer);storyCaption();}
   else if(b.dataset.st==='stop')storyStop();});
 }
 const s=story.steps[story.idx];if(!s){el.hidden=true;document.body.classList.remove('story-on');return;}
 const who=[...new Set(story.steps.map(x=>x.who))],col=STORY_COL[s.who]||'#2dd4bf';
 el.hidden=false;document.body.classList.add('story-on');el.style.setProperty('--c',col);
 el.innerHTML='<div class="sc-chain">'+who.map(w=>'<span class="'+(w===s.who?'on':story.steps.slice(0,story.idx).some(x=>x.who===w)?'was':'')+'" style="--c:'+(STORY_COL[w]||'#94a3b8')+'">'+storyEsc(storyWho(w))+'</span>').join('<i>›</i>')+'</div>'+
  '<div class="sc-body"><span class="st-ico"><svg viewBox="0 0 24 24">'+storyIcon(s.who)+'</svg></span><div><div class="sc-head">Step '+(story.idx+1)+' of '+story.steps.length+' · <b>'+storyEsc(storyWho(s.who))+'</b></div>'+
  '<div class="sc-text">'+storyEsc(s.text)+'</div>'+(s.lines.length?'<ul>'+s.lines.slice(0,5).map(l=>'<li>'+storyEsc(l)+'</li>').join('')+(s.lines.length>5?'<li>and '+(s.lines.length-5)+' more</li>':'')+'</ul>':'')+'</div></div>'+
  '<div class="sc-bar"><i style="width:'+((story.idx+1)/story.steps.length*100).toFixed(1)+'%"></i></div>'+
  '<div class="sc-btns"><button data-st="back"'+(story.idx<=0?' disabled':'')+'>◀ Back</button><button data-st="pause">'+(story.paused?'▶ Play':'❚❚ Pause')+'</button><button data-st="next"'+(story.idx>=story.steps.length-1?' disabled':'')+'>Next ▶</button><button data-st="stop">✕ Close</button></div>';
}
function storyPlay(i){
 if(!story.steps.length)return;
 story.playing=true;story.paused=false;story.flown=false;clearTimeout(story.timer);
 storyShow(i||0);storyNext();
}
function storyNext(){
 clearTimeout(story.timer);if(!story.playing||story.paused)return;
 const s=story.steps[story.idx],wait=3200+Math.min(4,s?.lines.length||0)*700;
 story.timer=setTimeout(()=>{if(story.idx>=story.steps.length-1){story.paused=true;storyCaption();return;}storyShow(story.idx+1);storyNext();},wait);
}
function storyGo(i){
 if(i<0||i>=story.steps.length)return;
 if(!story.playing){story.playing=true;story.paused=true;}
 storyShow(i);storyNext();
}
function storyStop(){
 clearTimeout(story.timer);story.playing=false;story.paused=false;story.idx=-1;story.spot=null;
 storyMarkerRemove();if(story.caption)story.caption.hidden=true;document.body.classList.remove('story-on');
 if(typeof agentRender==='function')agentRender();
}
// A light on the map where the current step happens: a turning ring and a soft beam in the actor's colour.
function storyDraw(out){
 const s=story.spot;if(!s||!story.playing)return;
 const T=performance.now()/1000,age=T-s.t0,grow=Math.min(1,age/.6),R=Math.max(14,Math.min(60,s.size*.45))*(.6+.4*grow),n=24,spin=T*.8;
 for(let i=0;i<n;i++){const a=spin+i/n*Math.PI*2,on=i%2===0;
  out.push({k:'b',x:s.x+Math.sin(a)*R,y:.4,z:s.z+Math.cos(a)*R,w:1.2,h:.1,d:R*Math.PI*2/n*.7,col:on?s.col:'#ffffff',rot:a+Math.PI/2,emits:true});}
 const pulse=.5+.5*Math.sin(T*3);
 out.push({k:'b',x:s.x,y:20,z:s.z,w:.7+pulse*.3,h:40,d:.7+pulse*.3,col:s.col,rot:0,emits:true});
}
// The place panel of a clicked incident marker gets a "How the agents solved it" button.
function storyFocusHook(panel,place){
 const id=((place&&(place.id+' '+place.name))||'').match(/\bINC-\d+\b/);
 if(!id||typeof agentHub==='undefined'||!agentHub.incidents.has(id[0])||place.type?.startsWith?.('Step '))return;
 const b=document.createElement('button');b.className='focus-story';b.textContent='How the agents solved it';
 b.onclick=()=>storyOpen(id[0]);panel.appendChild(b);
}
function installStory(){
 const css=document.createElement('style');
 css.textContent=
 '#stInc{width:100%;margin:0 0 8px;background:#1b2b2f;color:#e6eef0;border:1px solid rgba(255,255,255,.16);border-radius:8px;padding:5px}'+
 '.st-sum{padding:8px 10px;border-radius:10px;background:rgba(45,212,191,.1);border:1px solid rgba(45,212,191,.3);color:#d7f5ef;font-size:12px}'+
 '.st-ctl{display:flex;align-items:center;gap:8px;margin:8px 0 4px}.st-btn{border:1px solid rgba(255,255,255,.2);background:rgba(255,255,255,.08);color:#fff;border-radius:8px;padding:5px 12px;font:700 12px system-ui;cursor:pointer}'+
 '.st-btn.st-go{background:#0f766e;border-color:#2dd4bf}.st-btn.st-go:hover{background:#0d9488}'+
 '.st-list{list-style:none;margin:0;padding:0}.st-step{display:flex;gap:9px;padding:8px 6px;border-bottom:1px solid rgba(255,255,255,.06);border-left:3px solid transparent;cursor:pointer;border-radius:6px}'+
 '.st-step:hover{background:rgba(255,255,255,.05)}.st-step.on{background:color-mix(in srgb,var(--c) 16%,transparent);border-left-color:var(--c)}'+
 '.st-ico{flex:none;width:28px;height:28px;border-radius:50%;display:grid;place-items:center;background:color-mix(in srgb,var(--c) 24%,transparent);border:2px solid var(--c)}'+
 '.st-ico svg{width:15px;height:15px;fill:none;stroke:#fff;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}.st-main{flex:1;min-width:0}.st-main b{color:var(--c)}'+
 '.st-text{color:#e6eef0;margin-top:1px}.st-main ul,#storyCaption ul{margin:3px 0 0;padding-left:16px;color:#c3d4d6;font-size:11.5px}'+
 '#storyCaption{position:fixed;left:14px;top:104px;width:min(340px,calc(100vw - 24px));max-height:calc(100vh - 190px);overflow:auto;z-index:12;padding:10px 14px 10px;border-radius:14px;background:rgba(12,22,26,.93);border:1px solid var(--c);box-shadow:0 10px 32px rgba(0,0,0,.45),0 0 0 1px rgba(255,255,255,.05);color:#e6eef0;font:13px/1.4 system-ui,"Segoe UI",sans-serif;-webkit-backdrop-filter:blur(12px);backdrop-filter:blur(12px)}'+
 '#storyCaption[hidden]{display:none}body.story-on #panel{display:none!important}#storyCaption .sc-btns{flex-wrap:wrap}#storyCaption .sc-btns button{flex:1 1 40%}.sc-chain{display:flex;flex-wrap:wrap;align-items:center;gap:3px 4px;margin-bottom:8px;font:600 10.5px system-ui}'+
 '.sc-chain span{padding:2px 7px;border-radius:999px;border:1px solid rgba(255,255,255,.14);color:#8aa0a3}.sc-chain span.was{color:#cfe0e2;border-color:color-mix(in srgb,var(--c) 45%,transparent)}'+
 '.sc-chain span.on{color:#0b1416;background:var(--c);border-color:var(--c);box-shadow:0 0 12px var(--c)}.sc-chain i{color:#5d7376;font-style:normal}'+
 '.sc-body{display:flex;gap:10px}.sc-head{font-size:11.5px;color:#9fb4b6}.sc-head b{color:var(--c)}.sc-text{font-size:14px;font-weight:600;margin-top:1px}'+
 '.sc-bar{height:3px;border-radius:3px;background:rgba(255,255,255,.1);margin:9px 0 7px;overflow:hidden}.sc-bar i{display:block;height:100%;background:var(--c);transition:width .4s}'+
 '.sc-btns{display:flex;gap:6px}.sc-btns button{flex:1;border:1px solid rgba(255,255,255,.18);background:rgba(255,255,255,.07);color:#fff;border-radius:8px;padding:4px 6px;font:600 12px system-ui;cursor:pointer}'+
 '.sc-btns button:disabled{opacity:.35;cursor:default}.sc-btns button:hover:not(:disabled){background:rgba(255,255,255,.14)}'+
 '#labels .tag.marker.mk-story{z-index:7}#labels .tag.marker.mk-story .mk-text{max-width:260px;opacity:1}#labels .tag.marker.mk-story{padding:3px 10px 3px 3px;gap:6px;box-shadow:0 0 0 2px var(--c),0 0 18px var(--c)}'+
 '.focus-story{margin-top:10px;width:100%;border:1px solid #2dd4bf;background:#0f766e;color:#fff;border-radius:8px;padding:6px;font:700 12px system-ui;cursor:pointer}.focus-story:hover{background:#0d9488}';
 document.head?.appendChild(css);
 addEventListener('keydown',e=>{if(e.key==='Escape'&&story.playing)storyStop();});
}
if(typeof document!=='undefined'&&document.addEventListener)installStory();
