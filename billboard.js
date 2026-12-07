// V36 rooftop LED billboard and opening sequence (Three.js view only).
// The opening flight glides to a billboard on the tallest tower near the opening view, the board powers on
// with an LED wipe and live city figures, then the camera eases back to the usual opening view.
// The board stays in the city afterwards. Nothing here runs in the compatibility view or in ?preview.
const billboard={ready:false,phase:'off',x:0,y:0,z:0,yaw:0,w:24,h:8,roof:0,power:0,reveal:0,count:0,clock:0,
 flight:null,opening:null,hold:0,stats:null,shown:'',dirty:true,skipEl:null};

// The tallest building within 500 m of the opening view carries the board; it faces the tower side nearest the camera.
function billboardSite(opening){
 const t=opening.target;let best=null;
 for(const f of footprints){if(!f.h||f.h<40)continue;if(Math.hypot(f.x-t[0],f.z-t[2])>500)continue;if(!best||f.h>best.h)best=f;}
 if(!best)return false;
 const rot=best.rot||0;let yaw=rot,gap=Infinity;
 for(let k=0;k<4;k++){const a=rot+k*Math.PI/2,d=Math.abs(Math.atan2(Math.sin(a-opening.yaw),Math.cos(a-opening.yaw)));if(d<gap){gap=d;yaw=a;}}
 // Width across the face the board stands on, a little inside the roof edge.
 const across=Math.abs(Math.cos(yaw-rot))>.5?best.w:best.d;
 Object.assign(billboard,{x:best.x,z:best.z,roof:best.h,yaw,w:Math.max(16,Math.min(26,across*.92))});
 billboard.h=billboard.w/3;billboard.y=billboard.roof+4.2+billboard.h/2;billboard.ready=true;
 return true;
}
function billboardPose(){
 const b=billboard,fov=(typeof viewAngle==='function'?viewAngle():50)*Math.PI/180,aspect=innerWidth/Math.max(1,innerHeight);
 // Frame the board to about 64% of the screen width.
 const dist=Math.max(18,(b.w/.64)/2/Math.tan(fov/2)/aspect);
 return {yaw:b.yaw,pitch:.07,dist,target:[b.x,b.y,b.z]};
}
function billboardStats(){
 const fleet=typeof trafficFleet==='function'?trafficFleet().length:cars.length;
 const people=typeof walkerCount==='function'&&typeof activity!=='undefined'&&activity.ready?walkerCount():0;
 const stops=typeof activity!=='undefined'&&activity.stops?activity.stops.length:0;
 return [[fleet,'VEHICLES'],[people,'PEDESTRIANS'],[junctions.length,'JUNCTIONS'],[stops,'BUS STOPS']];
}

// ---------- Opening sequence ----------
function startBillboardIntro(opening){
 if(typeof footprints==='undefined'||!billboardSite(opening))return false;
 billboard.opening=opening;billboard.phase='arrive';billboard.power=0;billboard.reveal=0;billboard.count=0;billboard.hold=0;
 // Aim the high starting view at board height so the board stays in frame all the way down.
 const from=pose();from.target=[from.target[0],billboard.y,from.target[2]];
 billboard.flight=cameraFlight(from,billboardPose(),4.6);billboard.flight.arc=0;navigation.ease=billboard.flight;
 document.body.classList.add('bb-intro');
 const skip=document.createElement('button');skip.id='bbSkip';skip.type='button';skip.textContent='Skip intro';
 skip.onclick=e=>{e.stopPropagation();endBillboardIntro(true);};document.body.appendChild(skip);billboard.skipEl=skip;
 // Any drag, wheel or key hands the camera back to the user straight away.
 const stop=e=>{if(e.target===skip)return;endBillboardIntro(false);};
 billboard.listeners=[['pointerdown',stop],['wheel',stop],['keydown',stop]];
 for(const [n,f] of billboard.listeners)addEventListener(n,f,{capture:true,passive:true});
 return true;
}
function endBillboardIntro(flyHome){
 if(billboard.phase==='off'||billboard.phase==='done')return;
 const wasLeaving=billboard.phase==='leave';billboard.phase='done';billboard.power=1;billboard.reveal=1;billboard.count=1;billboard.dirty=true;
 for(const [n,f] of billboard.listeners||[])removeEventListener(n,f,{capture:true});billboard.listeners=null;
 billboard.skipEl?.remove();billboard.skipEl=null;document.body.classList.remove('bb-intro');
 if(flyHome&&!wasLeaving&&billboard.opening){navigation.ease=cameraFlight(pose(),billboard.opening,1.5);navigation.ease.arc=0;}
}
function stepBillboardIntro(dt){
 const b=billboard;b.clock+=dt;
 if(b.phase==='arrive'){
  if(b.flight.t>=1){b.phase='show';b.hold=0;}
  else if(navigation.ease!==b.flight)endBillboardIntro(false);
 }else if(b.phase==='show'){
  b.hold+=dt;const t=b.hold;
  // Power-on flicker, then the LED wipe, then the figures count up.
  b.power=t<.9?(Math.sin(t*47)>.15||t>.7?Math.min(1,.35+t):.08):1;
  b.reveal=Math.min(1,Math.max(0,(t-.6)/1.5));
  b.count=Math.min(1,Math.max(0,(t-1.7)/1.6));
  // Pull back with the board still framed, then settle into the usual opening view.
  if(t>5.2){b.phase='leave';b.leg=1;b.flight=cameraFlight(pose(),{target:[b.x,b.y,b.z],dist:150,pitch:.3,yaw:b.opening.yaw},2.4);b.flight.arc=0;navigation.ease=b.flight;}
 }else if(b.phase==='leave'){
  if(b.flight.t>=1&&b.leg===1){b.leg=2;b.flight=cameraFlight(pose(),b.opening,2.4);b.flight.arc=0;navigation.ease=b.flight;}
  else if(b.flight.t>=1||navigation.ease!==b.flight)endBillboardIntro(false);
 }
}

// ---------- Board drawing ----------
function paintBillboard(q,W,H,stats,count,clock){
 const g=q.createLinearGradient(0,0,W,H);g.addColorStop(0,'#03131b');g.addColorStop(.6,'#052a2f');g.addColorStop(1,'#0a3a35');
 q.fillStyle=g;q.fillRect(0,0,W,H);
 q.strokeStyle='rgba(80,220,200,.08)';q.lineWidth=2;for(let x=0;x<W;x+=60){q.beginPath();q.moveTo(x,0);q.lineTo(x-140,H);q.stroke();}
 // Logo badge
 const bx=60,by=105,bs=290,lg=q.createLinearGradient(bx,by,bx+bs,by+bs);lg.addColorStop(0,'#1ec8b0');lg.addColorStop(1,'#0b6f73');
 q.fillStyle=lg;q.beginPath();q.roundRect(bx,by,bs,bs,46);q.fill();
 q.strokeStyle='rgba(255,255,255,.55)';q.lineWidth=6;q.stroke();
 q.fillStyle='#ffffff';q.font='900 168px "Segoe UI",Arial,sans-serif';q.textAlign='center';q.textBaseline='middle';q.fillText('U×',bx+bs/2,by+bs/2+8);
 // Top strip: live tag and Urdu line
 q.textAlign='left';q.textBaseline='alphabetic';
 const live=Math.sin(clock*4)>-.2;q.fillStyle=live?'#ff4d4d':'#5a1d1d';q.beginPath();q.arc(420,64,13,0,Math.PI*2);q.fill();
 q.fillStyle='#ffd0c8';q.font='700 38px "Segoe UI",Arial,sans-serif';q.fillText('LIVE  ·  LAHORE, PAKISTAN',446,78);
 q.textAlign='right';q.direction='rtl';q.fillStyle='#ffe08a';q.font='700 58px "Jameel Noori Nastaleeq","Noto Nastaliq Urdu","Urdu Typesetting","Segoe UI",Arial,sans-serif';
 q.fillText('سمارٹ سٹی لاہور',W-56,84);q.direction='ltr';q.textAlign='left';
 // Title
 const tg=q.createLinearGradient(0,120,0,260);tg.addColorStop(0,'#ffffff');tg.addColorStop(1,'#7ff5e2');
 q.fillStyle=tg;q.font='900 150px "Segoe UI",Arial,sans-serif';if('letterSpacing' in q)q.letterSpacing='6px';
 q.fillText('URBANMIND X',408,250,W-408-56);if('letterSpacing' in q)q.letterSpacing='0px';
 q.fillStyle='#9fe9dc';q.font='600 46px "Segoe UI",Arial,sans-serif';q.fillText('SMART CITY  ·  LIVE DIGITAL TWIN',412,318,W-412-56);
 // Accent bar
 const ag=q.createLinearGradient(412,0,W-56,0);ag.addColorStop(0,'#ff9f1c');ag.addColorStop(.5,'#ffd23f');ag.addColorStop(1,'#1ec8b0');q.fillStyle=ag;q.fillRect(412,342,W-468,8);
 // Live figures
 const cw=(W-412-56)/stats.length,e=1-(1-count)**3;
 stats.forEach(([n,label],i)=>{const x=412+i*cw;
  q.fillStyle='#ffffff';q.font='800 74px "Segoe UI",Arial,sans-serif';q.fillText(String(Math.round(n*e)),x,428);
  q.fillStyle='#8fd3c8';q.font='700 30px "Segoe UI",Arial,sans-serif';q.fillText(label,x+2,468);});
}

function cityBillboard(T,scene){
 if(!billboard.ready)return null;
 const b=billboard,root=new T.Group(),owned=[],own=x=>{owned.push(x);return x;};
 root.position.set(b.x,0,b.z);root.rotation.y=b.yaw;scene.add(root);
 const canvas=document.createElement('canvas');canvas.width=1500;canvas.height=500;const q=canvas.getContext('2d');
 const tex=own(new T.CanvasTexture(canvas));tex.colorSpace=T.SRGBColorSpace;tex.anisotropy=8;
 const steel=own(new T.MeshStandardMaterial({color:'#2a3134',roughness:.55,metalness:.6})),cabinet=own(new T.MeshStandardMaterial({color:'#15191b',roughness:.7,metalness:.3}));
 const box=own(new T.BoxGeometry(1,1,1));
 const part=(mat,x,y,z,w,h,d,rx=0,rz=0)=>{const m=new T.Mesh(box,mat);m.position.set(x,y,z);m.scale.set(w,h,d);m.rotation.set(rx,0,rz);m.castShadow=true;root.add(m);return m;};
 const base=b.roof,bottom=b.y-b.h/2,top=b.y+b.h/2;
 part(cabinet,0,b.y,-.45,b.w+.7,b.h+.7,.8);
 // Truss legs, braces, catwalk and lamp arms
 for(const u of [-.36,0,.36]){const x=u*b.w;part(steel,x,(base+top)/2,-1.3,.35,top-base,.35);part(steel,x,(base+bottom)/2,1.1,.25,bottom-base,.25);
  const len=Math.hypot(2.4,bottom-base);const brace=part(steel,x,(base+bottom)/2,-.1,.16,len,.16);brace.rotation.x=Math.atan2(2.4,bottom-base);}
 part(steel,0,bottom-.35,.75,b.w+.4,.12,1.5);part(steel,0,bottom+.55,1.45,b.w+.4,.07,.07);
 for(let i=0;i<=8;i++)part(steel,(i/8-.5)*(b.w+.4),bottom+.1,1.45,.06,.9,.06);
 const lampMat=own(new T.MeshBasicMaterial({color:'#fff3d0'}));
 for(const u of [-.375,-.125,.125,.375]){part(steel,u*b.w,top+.55,.6,.1,.1,1.6);const lamp=new T.Mesh(box,lampMat);lamp.position.set(u*b.w,top+.42,1.4);lamp.scale.set(.6,.22,.35);root.add(lamp);}
 // LED face: the canvas sampled per LED cell, round diodes, a bright wipe edge and a slow scan shimmer.
 const uniforms={map:{value:tex},uPower:{value:0},uReveal:{value:0},uTime:{value:0},uGain:{value:1.3},uGrid:{value:new T.Vector2(360,120)}};
 const face=new T.Mesh(own(new T.PlaneGeometry(b.w,b.h)),own(new T.ShaderMaterial({uniforms,
  vertexShader:'varying vec2 vUv;void main(){vUv=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
  fragmentShader:'uniform sampler2D map;uniform float uPower,uReveal,uTime,uGain;uniform vec2 uGrid;varying vec2 vUv;\n'+
  'void main(){vec2 cell=vUv*uGrid;vec2 cuv=(floor(cell)+.5)/uGrid;float aa=fwidth(cell.x);\n'+
  'float diode=mix(smoothstep(.52,.3,length(fract(cell)-.5)),.8,smoothstep(.3,.8,aa));\n'+
  'vec3 c=texture2D(map,cuv).rgb;float edge=uReveal*1.12-cuv.x-.04*(1.-cuv.y);\n'+
  'float on=smoothstep(0.,.03,edge);float lead=exp(-abs(edge-.015)*70.)*step(.001,uReveal)*step(uReveal,.999);\n'+
  'float scan=.93+.07*sin(cuv.y*90.-uTime*5.);\n'+
  'vec3 col=(c*on*scan+vec3(.45,.95,1.)*lead)*diode*uPower*uGain+vec3(.015,.02,.022);\n'+
  'gl_FragColor=vec4(col,1.);\n#include <colorspace_fragment>\n}'})));
 face.position.set(0,b.y,-.04);root.add(face);
 // Soft halo behind the edges so the board reads as lit from across the city.
 const halo=new T.Mesh(own(new T.PlaneGeometry(b.w*1.25,b.h*1.6)),own(new T.MeshBasicMaterial({color:'#3fe0c8',transparent:true,opacity:0,depthWrite:false,blending:T.AdditiveBlending,
  map:own(new T.CanvasTexture((()=>{const c=document.createElement('canvas');c.width=c.height=128;const g=c.getContext('2d'),r=g.createRadialGradient(64,64,10,64,64,64);r.addColorStop(0,'rgba(255,255,255,.9)');r.addColorStop(1,'rgba(255,255,255,0)');g.fillStyle=r;g.fillRect(0,0,128,128);return c;})()))})));
 halo.position.set(0,b.y,-.9);root.add(halo);

 let last=performance.now(),painted=-1,stats=billboardStats(),statsAt=0;
 return {update(){
  const now=performance.now(),dt=Math.min(.1,(now-last)/1000);last=now;
  if(b.phase!=='off'&&b.phase!=='done')stepBillboardIntro(dt);else b.clock+=dt;
  if(b.phase==='off'){b.power=1;b.reveal=1;b.count=1;}
  if(now-statsAt>2000){const s=billboardStats();if(JSON.stringify(s)!==JSON.stringify(stats)){stats=s;b.dirty=true;}statsAt=now;}
  // Repaint while counting, when figures change, and twice a second for the blinking live dot.
  const key=Math.round(b.count*40)+'|'+Math.floor(b.clock*2);
  if(b.dirty||key!==b.shown){paintBillboard(q,1500,500,stats,b.count,b.clock);tex.needsUpdate=true;b.shown=key;b.dirty=false;}
  const dark=typeof air!=='undefined'&&air?air.dark:0;
  uniforms.uPower.value=b.power;uniforms.uReveal.value=b.reveal;uniforms.uTime.value=b.clock;uniforms.uGain.value=1.25+dark*.55;
  halo.material.opacity=b.power*(.12+dark*.28);
  root.visible=typeof cam==='undefined'||!cam.street||Math.hypot(eye[0]-b.x,eye[2]-b.z)<2500;
 },dispose(){for(const x of owned)x.dispose?.();scene.remove(root);}};
}

(function installBillboardStyle(){
 const css=document.createElement('style');
 // Side panels, map and markers step aside during the intro so the board has the screen; they fade back after.
 css.textContent='body.bb-intro :is(#labels,#panel,#activityPanel,#mapPanel,#navigator,#focusPanel){opacity:0!important;pointer-events:none!important}'+
 ':is(#labels,#panel,#activityPanel,#mapPanel,#navigator,#focusPanel){transition:opacity .8s}'+
 '#bbSkip{position:fixed;left:50%;bottom:28px;transform:translateX(-50%);z-index:20;padding:8px 18px;border-radius:999px;border:1px solid rgba(255,255,255,.3);'+
 'background:rgba(10,24,22,.7);color:#e9f0ec;font:600 13px system-ui,sans-serif;letter-spacing:.04em;cursor:pointer;-webkit-backdrop-filter:blur(8px);backdrop-filter:blur(8px)}'+
 '#bbSkip:hover{background:rgba(30,200,176,.35)}';
 document.head?.appendChild(css);
})();
