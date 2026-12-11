'use strict';
// V44 Phase E monitor tabs: Reasoning, Beliefs, Knowledge (KEA + knowledge graph + ontology inference + RAG + MCP calls)
// and Swarm. Like agents.js it only shows what the backend really published (reasoning.trace, belief.updated,
// mcp.call, kea.answer, swarm.tick events and REST snapshots); nothing here is generated for display.
const insight={traces:[],mcp:[],kea:null,keaBusy:false,swarm:null,kg:null,kgAt:0,kgBusy:false,beliefAgent:'energy',beliefs:null,beliefAt:0,
 beliefBusy:false,beliefDirty:true,symptom:null,openTrace:new Set(),system:null};
const INSIGHT_TABS=[['reasoning','Reasoning'],['beliefs','Beliefs'],['knowledge','Knowledge'],['swarm','Swarm']];
const INSIGHT_KIND_COL={deductive:'#38bdf8',inductive:'#22c55e',abductive:'#f59e0b',utility:'#a78bfa',goal:'#f472b6',reflex:'#94a3b8'};
const INSIGHT_PERF_COL={INFORM:'#94a3b8',REQUEST:'#a78bfa',ALERT:'#f87171',QUERY:'#c084fc',PROPOSE:'#22c55e',ACCEPT_PROPOSAL:'#4ade80',
 REJECT_PROPOSAL:'#fb923c',CONFIRM:'#38bdf8',FAILURE:'#ef4444'};
const INSIGHT_PROV={'curated-synthetic':'project guidance (synthetic)','live-simulation':'live simulation','external':'external source',
 'ontology-inference':'ontology inference','ontology':'ontology','knowledge-graph':'knowledge graph'};
const INSIGHT_NODE_COL={Incident:'#ef4444',RoadAccident:'#f97316',BuildingFire:'#ef4444',PowerOutage:'#eab308',TrafficCongestion:'#f59e0b',
 CompoundEmergency:'#dc2626',Road:'#94a3b8',Intersection:'#64748b',PowerZone:'#facc15',Hospital:'#f472b6',FireStation:'#fb7185',
 Substation:'#fde047',Ambulance:'#e2e8f0',FireTruck:'#fca5a5',Building:'#a3a3a3',Requirement:'#38bdf8'};
const INSIGHT_CUES=[['smoke','smoke'],['heat','heat'],['collision_sound','crash sound'],['stopped_traffic','stopped traffic'],['slow_traffic','slow traffic'],
 ['dark_signals','dark signals'],['dark_buildings','dark buildings']];
function insightEsc(s){return String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
function insightAgo(ts){const s=Math.max(0,Date.now()/1000-(ts||0));return s<60?Math.round(s)+' s ago':Math.round(s/60)+' min ago';}

// ---------- events ----------
function insightHello(d){
 insight.system=d.system||null;insight.swarm=d.swarm&&d.swarm.round?d.swarm:(d.swarm?{enabled:d.swarm.enabled}:null);
 if(d.kea_history&&d.kea_history.length)insight.kea=d.kea_history.at(-1);
 insight.traces=[];insight.mcp=[];insight.beliefDirty=true;insight.kgAt=0;
}
function insightRecord(ev){
 const d=ev.data||{};
 switch(ev.type){
  case 'reasoning.trace':insight.traces.push({...d,incident_id:ev.incident_id});if(insight.traces.length>60)insight.traces.shift();return true;
  case 'belief.updated':if(d.agent===insight.beliefAgent)insight.beliefDirty=true;return true;
  case 'mcp.call':insight.mcp.push(d);if(insight.mcp.length>80)insight.mcp.shift();return true;
  case 'kea.answer':insight.kea=d;insight.keaBusy=false;return true;
  case 'kea.result':insight.kea=d;insight.keaBusy=false;return true;
  case 'swarm.tick':insight.swarm=d;return true;
  case 'swarm.mode':insight.swarm={...(insight.swarm||{}),enabled:d.enabled};return true;
  case 'symptoms.result':{
   const best=d.abduction&&d.abduction.best;insight.symptom=d;
   agentHub.notice=d.status==='confirmed'?'Symptoms explained as '+(best?best.hypothesis.replace(/_/g,' '):'?')+' ('+Math.round((best?.posterior||0)*100)+'%) and verified: problem '+(d.incident?.id||'')+' started.':
    'Not enough evidence ('+(best?best.hypothesis.replace(/_/g,' ')+' '+Math.round(best.posterior*100)+'%':'no explanation')+'). The Vision Agent asks you to check: '+((d.abduction?.ask_for||[]).join(', ').replace(/_/g,' ')||'a camera view')+'.';
   return true;}
 }
 return false;
}

// ---------- tabs ----------
function insightHtml(tab,body){
 if(tab==='reasoning'){insightReasoning(body);return true;}
 if(tab==='beliefs'){insightBeliefs(body);return true;}
 if(tab==='knowledge'){insightKnowledge(body);return true;}
 if(tab==='swarm'){insightSwarm(body);return true;}
 return false;
}
function insightSkeleton(body,key,html){
 if(body.dataset.insight!==key||!body.firstChild){body.dataset.insight=key;body._html='';body.innerHTML=html;}
}

// Reasoning: the traces the agents published, plus the abductive symptom check.
function insightReasoning(body){
 insightSkeleton(body,'reasoning','<div class="ag-sub" style="margin-bottom:6px">How each agent reasoned: <b style="color:#38bdf8">deductive</b> rules, '+
  '<b style="color:#22c55e">inductive</b> learning and <b style="color:#f59e0b">abductive</b> explanations. Newest first.</div>'+
  '<details class="in-box" id="inSymBox"><summary>Explain symptoms (abduction)</summary><div class="ag-sub">Tick what was seen. The Vision Agent ranks the possible incidents, checks the cues the simulation can verify, and only then starts a problem.</div>'+
  '<div class="in-cues">'+INSIGHT_CUES.map(([k,v])=>'<label><input type="checkbox" value="'+k+'"> '+v+'</label>').join('')+'</div>'+
  '<select id="inSymPlace"></select><button id="inSymGo" class="in-btn">Explain</button><div id="inSymOut"></div></details><div id="inTraces"></div>');
 const sel=document.getElementById('inSymPlace');
 if(sel&&!sel.options.length){
  const opts=[];for(const j of (typeof junctions!=='undefined'?junctions:[]))opts.push(['junction',j.id,'Traffic light '+j.id]);
  for(const f of (typeof facilities!=='undefined'?facilities:[]))opts.push(['building',f.id,f.name+' ('+f.id+')']);
  for(const p of (typeof powerZones!=='undefined'?powerZones:[]))opts.push(['power_zone',p.id,'Power area '+p.id]);
  sel.innerHTML='<option value="">Place: the one chosen under New problem</option>'+opts.map(o=>'<option value="'+insightEsc(o[0]+'|'+o[1])+'">'+insightEsc(o[2])+'</option>').join('');
 }
 const s=insight.symptom;
 agentSetHtml(document.getElementById('inSymOut'),s&&s.abduction?'<table class="ag-tbl"><tr><th>Explanation</th><th>before</th><th>after check</th></tr>'+
  s.abduction.ranked.map(r=>{const b=s.abduction.ranked_before_verification.find(x=>x.hypothesis===r.hypothesis);return '<tr'+(r===s.abduction.ranked[0]?' class="on"':'')+'><td>'+insightEsc(r.hypothesis.replace(/_/g,' '))+'</td><td>'+Math.round((b?.posterior||0)*100)+'%</td><td>'+Math.round(r.posterior*100)+'%</td></tr>';}).join('')+
  '</table><div class="ag-sub">Simulator checks: '+Object.entries(s.abduction.checks).map(([c,v])=>insightEsc(c.replace(/_/g,' '))+' '+(v===true?'✔ confirmed':v===false?'✘ contradicted':'? cannot check')).join(', ')+
  '. Decision: <b>'+(s.status==='confirmed'?'confirmed, problem started':'ask for more information')+'</b>.</div>':'');
 agentSetHtml(document.getElementById('inTraces'),insight.traces.length?insight.traces.slice().reverse().map((t,i)=>{
  const id=(t.ts||0)+t.agent,open=insight.openTrace.has(id),col=INSIGHT_KIND_COL[t.kind]||'#94a3b8';
  return '<details class="in-trace" data-trace="'+insightEsc(id)+'"'+(open?' open':'')+' style="--k:'+col+'"><summary><span class="in-kind">'+insightEsc(t.kind)+'</span> <b>'+insightEsc(agentTitle(t.agent))+'</b>: '+insightEsc(t.title)+
   (t.incident_id?' <span class="ag-t">'+insightEsc(t.incident_id)+'</span>':'')+'</summary>'+
   (t.steps||[]).map(st=>st.rule?'<div class="in-step"><b>'+insightEsc(st.rule)+'</b> IF '+insightEsc(st.if)+' THEN '+insightEsc(st.then)+
     (st.conclusion?' <span class="in-concl">⇒ '+insightEsc(st.conclusion.join(' '))+'</span>':'')+(st.kind&&st.kind!=='deductive'?' <i>('+insightEsc(st.kind)+')</i>':'')+'</div>':
     '<div class="in-step">'+insightEsc(st.step||'')+' '+insightEsc(JSON.stringify(st.ranked?st.ranked.map(r=>r.hypothesis+' '+Math.round(r.posterior*100)+'%'):st.checks||st))+'</div>').join('')+
   (t.conclusion!=null?'<pre class="in-pre">'+insightEsc(JSON.stringify(t.conclusion,null,1))+'</pre>':'')+'<div class="ag-sub">state version '+insightEsc(t.state_version)+' · '+insightAgo(t.ts)+'</div></details>';}).join('')
  :'<div class="ag-empty">No reasoning yet. Start a problem or explain some symptoms.</div>');
}

// Beliefs: facts, beliefs, rules and revision history of one agent (REST snapshot, refreshed on belief.updated).
function insightLoadBeliefs(){
 if(insight.beliefBusy||!agentHub.url)return;insight.beliefBusy=true;insight.beliefDirty=false;
 fetch(agentHub.url+'/api/beliefs/'+encodeURIComponent(insight.beliefAgent)).then(r=>r.json()).then(b=>{insight.beliefs=b;insight.beliefAt=performance.now();})
  .catch(()=>{}).finally(()=>{insight.beliefBusy=false;agentRender();});
}
function insightBeliefRow(b){
 return '<tr><td>'+insightEsc(b.subject)+'</td><td>'+insightEsc(b.predicate)+'</td><td><b>'+insightEsc(JSON.stringify(b.value))+'</b></td><td>'+Math.round(b.confidence*100)+'%</td><td><span class="in-st '+insightEsc(b.status)+'">'+insightEsc(b.status)+'</span></td><td title="'+insightEsc(b.source)+'">'+insightEsc(String(b.source).slice(0,22))+'</td><td>v'+insightEsc(b.state_version)+'</td></tr>';
}
function insightBeliefs(body){
 insightSkeleton(body,'beliefs','<div class="ag-sub" style="margin-bottom:6px">Each agent keeps <b>facts</b> (read from the simulation, verified), <b>beliefs</b> (told, learned or guessed - not yet verified) and IF-THEN <b>rules</b>. Every change is kept with its reason.</div>'+
  '<select id="inBelAgent">'+[...agentHub.agents.values()].map(a=>'<option value="'+insightEsc(a.name)+'"'+(a.name===insight.beliefAgent?' selected':'')+'>'+insightEsc(a.title)+'</option>').join('')+'</select><div id="inBelOut"></div>');
 if(insight.beliefDirty&&performance.now()-insight.beliefAt>900)insightLoadBeliefs();
 const b=insight.beliefs;if(!b||b.agent!==insight.beliefAgent){agentSetHtml(document.getElementById('inBelOut'),'<div class="ag-empty">Loading...</div>');return;}
 const head='<tr><th>subject</th><th>predicate</th><th>value</th><th>conf.</th><th>status</th><th>source</th><th>ver.</th></tr>';
 agentSetHtml(document.getElementById('inBelOut'),
  '<h4 class="in-h">Facts ('+b.facts.length+')</h4>'+(b.facts.length?'<table class="ag-tbl in-tbl">'+head+b.facts.map(insightBeliefRow).join('')+'</table>':'<div class="ag-empty">None yet.</div>')+
  '<h4 class="in-h">Beliefs ('+b.beliefs.length+')</h4>'+(b.beliefs.length?'<table class="ag-tbl in-tbl">'+head+b.beliefs.map(insightBeliefRow).join('')+'</table>':'<div class="ag-empty">None yet.</div>')+
  '<h4 class="in-h">Rules ('+(b.rules||[]).length+')</h4>'+(b.rules||[]).map(r=>'<div class="in-step"><b>'+insightEsc(r.id)+'</b> '+(r.if?'IF '+insightEsc(r.if)+' THEN '+insightEsc(r.then)+' <i>('+insightEsc(r.kind)+')</i>':insightEsc(r.text||''))+'</div>').join('')+
  '<h4 class="in-h">Revision history</h4>'+(b.history.length?b.history.slice().reverse().slice(0,25).map(h=>'<div class="in-rev"><b>'+insightEsc(h.key)+'</b>: '+
   insightEsc(h.previous?JSON.stringify(h.previous.value)+' ('+h.previous.status+')':'new')+' → '+insightEsc(h.updated?JSON.stringify(h.updated.value)+' ('+h.updated.status+')':'-')+
   '<div class="ag-sub">'+insightEsc(h.reason)+' · '+insightAgo(h.ts)+'</div></div>').join(''):'<div class="ag-empty">No changes yet.</div>'));
}

// Knowledge: ask the KEA, see the sources it chose and the MCP calls, the knowledge graph and the inferences.
function insightLoadKg(){
 if(insight.kgBusy||!agentHub.url)return;insight.kgBusy=true;
 fetch(agentHub.url+'/api/kg/view').then(r=>r.json()).then(v=>{insight.kg=v;insight.kgAt=performance.now();insightLayout(v);})
  .catch(()=>{}).finally(()=>{insight.kgBusy=false;agentRender();});
}
function insightLayout(v){
 // Small force layout, deterministic start positions (by index) so the picture is stable between refreshes.
 const old=insight.pos||new Map(),pos=new Map(),W=360,H=250;
 v.nodes.forEach((n,i)=>{const o=old.get(n.id);pos.set(n.id,o?{...o}:{x:W/2+Math.cos(i*2.4)*(60+i*3%90),y:H/2+Math.sin(i*2.4)*(50+i*5%70)});});
 for(let it=0;it<160;it++){
  for(const a of v.nodes)for(const b of v.nodes){if(a===b)continue;const p=pos.get(a.id),q=pos.get(b.id);let dx=p.x-q.x,dy=p.y-q.y,d=Math.hypot(dx,dy)||1;
   const f=Math.min(6,1800/(d*d));p.x+=dx/d*f;p.y+=dy/d*f;}
  for(const e of v.edges){const p=pos.get(e.from),q=pos.get(e.to);if(!p||!q)continue;const dx=q.x-p.x,dy=q.y-p.y,d=Math.hypot(dx,dy)||1,f=(d-75)*.02;
   p.x+=dx/d*f;p.y+=dy/d*f;q.x-=dx/d*f;q.y-=dy/d*f;}
  for(const p of pos.values()){p.x=Math.max(14,Math.min(W-14,p.x+(W/2-p.x)*.002));p.y=Math.max(12,Math.min(H-12,p.y+(H/2-p.y)*.002));}
 }
 insight.pos=pos;
}
function insightDrawKg(){
 const c=document.getElementById('inKgCanvas'),v=insight.kg;if(!c||!v||!insight.pos)return;
 const g=c.getContext('2d'),pos=insight.pos;g.clearRect(0,0,c.width,c.height);g.font='9px system-ui';
 for(const e of v.edges){const p=pos.get(e.from),q=pos.get(e.to);if(!p||!q)continue;const inf=e.rel.includes('inferred');
  g.strokeStyle=inf?'#ef4444':'rgba(203,213,225,.35)';g.setLineDash(inf?[4,3]:[]);g.lineWidth=inf?1.6:1;g.beginPath();g.moveTo(p.x,p.y);g.lineTo(q.x,q.y);g.stroke();
  g.setLineDash([]);g.fillStyle=inf?'#fca5a5':'#8fb3b5';if(inf||v.edges.length<=22)g.fillText(e.rel.replace(' (inferred)','*'),(p.x+q.x)/2+2,(p.y+q.y)/2-2);}
 for(const n of v.nodes){const p=pos.get(n.id);if(!p)continue;g.fillStyle=INSIGHT_NODE_COL[n.type]||'#cbd5e1';
  g.beginPath();g.arc(p.x,p.y,n.type.includes('Incident')||/Fire|Accident|Outage|Congestion|Compound/.test(n.type)?7:5,0,7);g.fill();
  if(n.at_risk){g.strokeStyle='#ef4444';g.lineWidth=2.5;g.beginPath();g.arc(p.x,p.y,10,0,7);g.stroke();}
  if(n.powered===false){g.strokeStyle='#0f172a';g.lineWidth=3;g.beginPath();g.arc(p.x,p.y,5,0,7);g.stroke();}
  g.fillStyle='#e6eef0';g.fillText(String(n.name||n.id).slice(0,14),p.x+8,p.y+3);}
}
function insightKnowledge(body){
 insightSkeleton(body,'knowledge','<div class="ag-sub" style="margin-bottom:6px">The <b>Knowledge Agent (KEA)</b> picks the best source for a question (live simulation, knowledge graph, ontology, curated repository, past incidents), fetches it through the <b>MCP server</b>, and answers only from what it found.</div>'+
  '<div class="in-ask"><input id="inQ" maxlength="400" placeholder="Ask, e.g. Is any hospital at risk? / What must happen before water is used on a fire?"><button id="inAsk" class="in-btn">Ask</button></div>'+
  '<label class="ag-sub"><input type="checkbox" id="inOnline"> allow online sources (only if configured in backend/.env)</label><div id="inAnswer"></div>'+
  '<h4 class="in-h">Knowledge graph <span class="ag-sub" id="inKgMeta"></span></h4><canvas id="inKgCanvas" width="360" height="250" class="in-kg"></canvas>'+
  '<div class="ag-sub">Red ring = critical facility at risk (inferred by OWL-RL). Dashed red = inferred ENDANGERS link. * = inferred.</div><div id="inInf"></div>'+
  '<h4 class="in-h">MCP tool calls</h4><div id="inMcp"></div>');
 if(performance.now()-insight.kgAt>5000)insightLoadKg();
 const k=insight.kea;
 agentSetHtml(document.getElementById('inAnswer'),insight.keaBusy?'<div class="ag-empty">The KEA is retrieving...</div>':k?'<div class="in-box"><div class="ag-sub">Q: '+insightEsc(k.question)+'</div><div class="in-ans">'+insightEsc(k.answer)+'</div>'+
  '<div class="ag-sub">Answer from: <b>'+insightEsc(k.answer_source)+'</b>'+(k.llm_rejected?' ('+insightEsc(k.llm_rejected)+')':'')+' · intents: '+insightEsc(Object.keys(k.intents||{}).join(', ')||'none')+' · '+insightEsc(k.ms)+' ms</div>'+
  '<details><summary>Sources chosen ('+k.plan.length+') and evidence ('+k.evidence.length+')</summary>'+k.mcp_calls.map(c=>'<div class="in-step">'+(c.ok?'✔':'✘')+' <b>'+insightEsc(c.tool)+'</b> - '+insightEsc(c.why)+(c.error?' <span class="in-err">'+insightEsc(c.error)+'</span>':'')+'</div>').join('')+
  k.evidence.map(e=>'<div class="in-ev"><span class="in-prov">['+e.n+'] '+insightEsc(INSIGHT_PROV[e.provenance]||e.provenance)+'</span> '+insightEsc(String(e.text).slice(0,300))+(e.ref?' <span class="ag-t">'+insightEsc(e.ref)+'</span>':'')+'</div>').join('')+'</details></div>':'');
 const v=insight.kg;
 if(v){document.getElementById('inKgMeta').textContent=v.nodes.length+' nodes, '+v.edges.length+' links, revision '+v.revision;insightDrawKg();
  const inf=v.inference||{};
  agentSetHtml(document.getElementById('inInf'),'<h4 class="in-h">Ontology inferences <span class="ag-sub">'+insightEsc(inf.engine||'')+' · '+insightEsc(inf.ms)+' ms</span></h4>'+
   ((inf.critical_at_risk||[]).length?inf.critical_at_risk.map(r=>'<div class="in-step"><b style="color:#fca5a5">'+insightEsc(r.name)+' at risk</b> because '+insightEsc(r.chain)+'</div>').join(''):'<div class="ag-sub">No critical facility at risk.</div>')+
   '<div class="ag-sub">Blocked roads: '+insightEsc((inf.blocked_roads||[]).join(', ')||'none')+' · dark zones: '+insightEsc((inf.dark_zones||[]).join(', ')||'none')+'</div>'+
   ((v.changes||[]).length?'<details><summary>Recent graph updates ('+v.changes.length+')</summary>'+v.changes.slice().reverse().map(c=>'<div class="in-step">'+insightEsc(c.kind)+': '+insightEsc(c.detail)+' <span class="ag-t">'+insightAgo(c.ts)+'</span></div>').join('')+'</details>':''));}
 agentSetHtml(document.getElementById('inMcp'),insight.mcp.length?insight.mcp.slice().reverse().slice(0,25).map(c=>'<div class="in-mcp'+(c.ok?'':' bad')+'"><b>'+insightEsc(agentTitle(c.client))+'</b> → '+insightEsc(c.tool)+
  ' <span class="ag-t">'+insightEsc(c.ms)+' ms</span><div class="ag-sub">'+insightEsc(JSON.stringify(c.args))+(c.ok?' · '+insightEsc(c.size)+' bytes':' · <span class="in-err">'+insightEsc(c.error)+'</span>')+'</div></div>').join('')
  :'<div class="ag-empty">No MCP calls yet.</div>');
}

// Swarm: decentralised signal controllers and the shared objective.
function insightSwarm(body){
 insightSkeleton(body,'swarm','<div class="ag-sub" style="margin-bottom:6px">Each traffic light has its own small controller. It sees only its own queues, hears its 2 nearest neighbours, and shifts green time (10-26 s) toward the busier direction. No central controller. Lights under emergency priority, manual control or without power are never touched.</div>'+
  '<button id="inSwarm" class="in-btn"></button><div id="inSwarmOut"></div>');
 const s=insight.swarm||{};
 const btn=document.getElementById('inSwarm');btn.textContent=s.enabled===false?'Swarm is OFF - turn on':'Swarm is ON - turn off';btn.classList.toggle('off',s.enabled===false);
 const hist=s.history||[],max=Math.max(1,...hist.map(h=>h.total_queue));
 const spark=hist.length>1?'<svg viewBox="0 0 300 50" class="in-spark"><polyline fill="none" stroke="#22c55e" stroke-width="2" points="'+hist.map((h,i)=>(i/(hist.length-1)*300).toFixed(1)+','+(48-h.total_queue/max*44).toFixed(1)).join(' ')+'"/></svg>':'';
 agentSetHtml(document.getElementById('inSwarmOut'),s.round?'<div class="ag-sub">Round '+s.round+' · shared objective: '+insightEsc(s.objective)+' · now <b>'+s.total_queue+'</b> queued vehicles</div>'+spark+
  '<table class="ag-tbl"><tr><th>light</th><th>queue N-S / E-W</th><th>neighbours</th><th>green N-S</th><th>result</th></tr>'+(s.controllers||[]).map(c=>'<tr><td>'+insightEsc(c.junction)+'</td><td>'+c.queues.NS+' / '+c.queues.EW+
   '</td><td>'+insightEsc(c.neighbours.join(', '))+'</td><td>'+insightEsc(c.current_ns)+' → '+insightEsc(c.proposal_ns)+' s</td><td>'+(c.skipped?'<span class="in-err">skipped: '+insightEsc(c.skipped)+'</span>':c.applied?'applied':c.error?'<span class="in-err">'+insightEsc(c.error)+'</span>':'no change')+'</td></tr>').join('')+'</table>'
  :'<div class="ag-empty">'+(s.enabled===false?'The swarm is off.':'Waiting for the first round (every 6 s while the city is connected).')+'</div>');
}

// ---------- controls ----------
function insightClick(e){
 const b=e.target.closest('button');
 if(e.target.closest('summary')){const d=e.target.closest('[data-trace]');if(d)setTimeout(()=>{d.open?insight.openTrace.add(d.dataset.trace):insight.openTrace.delete(d.dataset.trace);},0);return false;}
 if(!b)return false;
 if(b.id==='inAsk'){const q=document.getElementById('inQ').value.trim();if(q.length<3)return true;
  if(agentSend('kea.ask',{question:q,include_online:document.getElementById('inOnline').checked})){insight.keaBusy=true;agentRender();}else{agentHub.notice='Not connected.';agentRender();}return true;}
 if(b.id==='inSwarm'){agentSend('swarm.mode',{mode:insight.swarm&&insight.swarm.enabled===false?'on':'off'});return true;}
 if(b.id==='inSymGo'){
  const cues=[...document.querySelectorAll('.in-cues input:checked')].map(x=>x.value),v=document.getElementById('inSymPlace').value;
  let t=null;if(v){const [kind,id]=v.split('|');t={kind,id};}else if(agentHub.target)t={kind:agentHub.target.kind,id:agentHub.target.id};
  if(!cues.length||!t){agentHub.notice=!cues.length?'Tick at least one symptom.':'Choose a place first (list, or New problem → Choose on map).';agentRender();return true;}
  agentSend('symptoms.report',{target:t,cues,severity:3});agentHub.notice='Symptoms sent. The Vision Agent is explaining them...';agentRender();return true;}
 return false;
}
function insightChange(e){
 if(e.target&&e.target.id==='inBelAgent'){insight.beliefAgent=e.target.value;insight.beliefs=null;insight.beliefDirty=true;insight.beliefAt=0;agentRender();}
}
function insightKey(e){if(e.target&&e.target.id==='inQ'&&e.key==='Enter'){document.getElementById('inAsk')?.click();}}
if(typeof document!=='undefined'&&document.addEventListener&&typeof AGENTS_ON!=='undefined'&&AGENTS_ON){
 document.addEventListener('click',e=>{if(e.target.closest&&e.target.closest('#agentPanel')&&insightClick(e)){e.stopPropagation();}},true);
 document.addEventListener('change',insightChange,true);
 document.addEventListener('keydown',insightKey,true);
 const css=document.createElement('style');
 css.textContent='.in-box{margin:4px 0 8px;padding:6px 8px;border-radius:10px;background:rgba(255,255,255,.04);border:1px solid rgba(255,255,255,.1)}'+
  '.in-box summary,.in-trace summary{cursor:pointer;font-weight:600;color:#e6eef0}.in-cues{display:grid;grid-template-columns:repeat(2,1fr);gap:2px 8px;margin:5px 0;font-size:11.5px;color:#cfe0e1}'+
  '.in-btn{border:1px solid rgba(45,212,191,.5);background:rgba(45,212,191,.14);color:#ccfbf1;border-radius:8px;padding:4px 10px;font:600 11.5px system-ui;cursor:pointer;margin:3px 0}.in-btn.off{border-color:#64748b;background:rgba(100,116,139,.2);color:#e2e8f0}'+
  '#inSymPlace,#inBelAgent{width:100%;margin:4px 0;background:#0f1d21;color:#e6eef0;border:1px solid rgba(255,255,255,.16);border-radius:7px;padding:4px}'+
  '.in-trace{margin:4px 0;padding:5px 7px;border-left:3px solid var(--k);background:rgba(255,255,255,.03);border-radius:6px;font-size:11.5px}.in-kind{color:var(--k);font-weight:700;text-transform:uppercase;font-size:9.5px;letter-spacing:.06em}'+
  '.in-step{font-size:11px;color:#cbd5e1;margin:2px 0;line-height:1.35}.in-concl{color:#86efac}.in-pre{white-space:pre-wrap;font-size:10px;color:#a5b4b6;max-height:140px;overflow:auto;margin:3px 0}'+
  '.in-h{margin:9px 0 3px;font-size:11px;color:#a9c7c9;letter-spacing:.06em;text-transform:uppercase}.in-tbl td,.in-tbl th{font-size:10.5px}'+
  '.in-st{padding:0 5px;border-radius:6px;font-size:10px;background:#334155}.in-st.verified{background:#14532d;color:#bbf7d0}.in-st.hypothesis{background:#78350f;color:#fde68a}.in-st.unverified{background:#1e3a8a;color:#bfdbfe}.in-st.stale{background:#3f3f46;color:#d4d4d8}.in-st.retracted{background:#7f1d1d}'+
  '.in-rev{font-size:11px;margin:3px 0;padding-top:3px;border-top:1px solid rgba(255,255,255,.05);color:#e2e8f0}'+
  '.in-ask{display:flex;gap:5px}.in-ask input{flex:1;min-width:0;background:#0f1d21;color:#e6eef0;border:1px solid rgba(255,255,255,.18);border-radius:7px;padding:5px}'+
  '.in-ans{margin:4px 0;color:#f1f5f9;font-size:12.5px;line-height:1.45}.in-ev{font-size:11px;color:#cbd5e1;margin:3px 0}.in-prov{color:#7dd3fc;font-weight:600}.in-err{color:#fca5a5}'+
  '.in-kg{width:100%;height:auto;background:rgba(2,6,23,.55);border-radius:10px;border:1px solid rgba(255,255,255,.08)}'+
  '.in-mcp{font-size:11.5px;margin:3px 0;padding:3px 6px;border-left:3px solid #22c55e;background:rgba(255,255,255,.03);border-radius:5px}.in-mcp.bad{border-color:#ef4444}'+
  '.in-spark{width:100%;height:50px;background:rgba(2,6,23,.4);border-radius:8px;margin:4px 0}'+
  '.ag-perf{font:700 9.5px system-ui;letter-spacing:.05em;color:var(--p)}.ag-type{display:inline-block;margin-left:4px;padding:0 6px;border-radius:6px;background:rgba(56,189,248,.14);color:#bae6fd;font-size:10px}';
 document.head.appendChild(css);
}
