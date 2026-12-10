// Shared scene state. Linear RGB is used by Three.js; UI and Canvas palettes are sRGB.
const sunStages={
 dawn:{sky:'#7086a2',horizon:'#e6b998',sun:'#ffb47f',direction:[-.93,.20,-.29],strength:1.4,ambient:.78,light:.71,dark:.25},
 morning:{sky:'#8ab0cf',horizon:'#dcd9c9',sun:'#ffe1b7',direction:[-.73,.60,-.33],strength:2.8,ambient:1.25,light:.94,dark:0},
 day:{sky:'#6593bc',horizon:'#d5c9b6',sun:'#ffe0ad',direction:[-.70,.63,.34],strength:2.65,ambient:.94,light:1,dark:0},
 late:{sky:'#919ea9',horizon:'#e6bf94',sun:'#ffc18a',direction:[-.84,.43,.40],strength:2.55,ambient:1.0,light:.87,dark:.04},
 sunset:{sky:'#687a98',horizon:'#dd9a85',sun:'#ffae78',direction:[-.79,.17,.61],strength:1.35,ambient:.70,light:.61,dark:.43},
 night:{sky:'#14275a',horizon:'#53608c',sun:'#b7caf2',direction:[-.30,.45,.84],strength:.6,ambient:.6,light:.46,dark:1}
};
const weatherKinds={
 clear:{tint:'#ced9da',mix:0,range:6000,direct:1,cloud:.14},
 cloudy:{tint:'#a3acb0',mix:.52,range:3600,direct:.48,cloud:.82},
 rain:{tint:'#818f98',mix:.62,range:2100,direct:.32,cloud:.94},
 fog:{tint:'#c1c9c6',mix:.78,range:610,direct:.26,cloud:.78},
 smog:{tint:'#c6b8a2',mix:.70,range:1150,direct:.52,cloud:.32}
};
const budgets={
 low:{scale:.66,lod:.47,shadow:512,far:3400,steps:2},medium:{scale:.88,lod:.75,shadow:1024,far:4500,steps:4},
 high:{scale:1.1,lod:1,shadow:2048,far:6200,steps:8},ultra:{scale:1.5,lod:1.28,shadow:4096,far:8500,steps:14}
};
const env={time:'day',weather:'clear',quality:'medium',auto:false,clock:0,adaptive:1,revision:0};
const lampLocations=[];
const glassTones=new Set(['#217da7','#4389a2','#278ab1','#32728b','#267aa1','#2988ab','#245567','#607b81']);
const wetTones=new Set(['#515453','#505c69','#536069','#606967','#6f7879']);
function seasonColor(a,b,t){const A=rgb(a),B=rgb(b);return '#'+A.map((v,i)=>Math.round(255*(v*(1-t)+B[i]*t))).map(v=>v.toString(16).padStart(2,'0')).join('');}
function atmosphere(){
 const t=sunStages[env.time],w=weatherKinds[env.weather];
 const haze=seasonColor(w.tint,'#283244',t.dark*.86);
 return {...t,sky:seasonColor(t.sky,haze,w.mix),horizon:seasonColor(t.horizon,haze,w.mix),haze:seasonColor(t.horizon,haze,.68),range:w.range,direct:t.strength*w.direct};
}
let air;
function setAtmosphere(time,weather){
 if(!sunStages[time]||!weatherKinds[weather])return;
 env.time=time;env.weather=weather;air=atmosphere();env.revision++;
}
function gpuClimate(T,scene,renderer,hemi,sun,glass,water,walls){
 const sky=document.createElement('canvas');sky.width=512;sky.height=256;
 const paint=sky.getContext('2d'),tex=new T.CanvasTexture(sky);
 tex.mapping=T.EquirectangularReflectionMapping;tex.colorSpace=T.SRGBColorSpace;
 const gen=new T.PMREMGenerator(renderer);let probe=null,last=-1,lastCloud=-1,probeKey="";
 const clouds=new Image();clouds.onload=()=>{lastCloud=-1;};clouds.src='assets/clouds.png';
 const night={value:0},wet={value:0},time={value:0};
 const cuts={value:Array.from({length:8},()=>new T.Vector3(0,0,-1))};
 const cutShader='uniform vec3 outage[8];float powerAt(vec2 pos){float power=1.;for(int i=0;i<8;i++){if(distance(pos,outage[i].xy)<outage[i].z)power=0.;}return power;}';
 const useCuts=sh=>{sh.uniforms.outage=cuts;sh.fragmentShader=sh.fragmentShader.replace('#include <common>','#include <common>\n'+cutShader);};
 const hour={value:14},breeze={value:0};
 glass.onBeforeCompile=sh=>{useCuts(sh);sh.uniforms.cityHour=hour;
  sh.uniforms.uNight=night;
  sh.vertexShader=sh.vertexShader.replace('#include <common>','#include <common>\nvarying vec3 panePos;')
   .replace('#include <project_vertex>','#include <project_vertex>\npanePos=(modelMatrix*instanceMatrix*vec4(transformed,1.)).xyz;');
  sh.fragmentShader=sh.fragmentShader.replace('#include <common>','#include <common>\nvarying vec3 panePos;uniform float uNight;uniform float cityHour;')
   .replace('#include <emissivemap_fragment>','#include <emissivemap_fragment>\nvec3 paneN=normalize(cross(dFdx(panePos),dFdy(panePos)));bool alongZ=abs(paneN.x)>abs(paneN.z);vec2 cell=vec2((alongZ?panePos.z:panePos.x)/3.8,panePos.y/3.05);vec3 room=vec3(floor(cell),floor((alongZ?panePos.x:panePos.z)/4.4));float pick=fract(sin(dot(room,vec3(12.1,17.7,41.3)))*4385.1),tone=fract(sin(dot(room,vec3(39.3,11.9,7.7)))*7919.3);float late=1.-smoothstep(1.,5.,cityHour);float office=step(12.,panePos.y);float share=mix(.58,.36,office)*(1.-.55*late);float lit=step(1.-share,pick);vec2 inPane=fract(cell);float pane=smoothstep(.07,.12,inPane.x)*(1.-smoothstep(.88,.93,inPane.x))*smoothstep(.15,.22,inPane.y)*(1.-smoothstep(.84,.9,inPane.y));pane=mix(.62,pane,clamp(1.-length(fwidth(cell))*1.6,0.,1.));vec3 roomLight=tone<.5?vec3(1.,.56,.24):tone<.82?vec3(1.,.76,.47):vec3(.70,.82,1.);roomLight=mix(roomLight,vec3(.86,.93,1.),office*.45);float level=(.32+.5*fract(tone*7.31))*(.82+.3*inPane.y);totalEmissiveRadiance+=powerAt(panePos.xz)*uNight*pane*(lit*roomLight*level+(1.-lit)*vec3(.012,.016,.03));');
 };
 water.onBeforeCompile=sh=>{
  sh.uniforms.uFlow=time;sh.uniforms.uWind=breeze;sh.uniforms.uRain=wet;
  sh.vertexShader=sh.vertexShader.replace('#include <common>','#include <common>\nvarying vec3 waterP;')
   .replace('#include <project_vertex>','#include <project_vertex>\nwaterP=(modelMatrix*vec4(transformed,1.)).xyz;');
  sh.fragmentShader=sh.fragmentShader.replace('#include <common>','#include <common>\nvarying vec3 waterP;uniform float uFlow;uniform float uRain;uniform float uWind;')
   .replace('#include <normal_fragment_maps>','#include <normal_fragment_maps>\nvec2 uv=waterP.xz;float dx=.025*cos(uv.x*.65+uv.y*.21+uFlow), dz=.036*sin(uv.y*.82+uv.x*.29-uFlow*.81);float gust=.48+uWind*1.3;float phase=fract(sin(dot(floor(uv*.64),vec2(13.1,47.7)))*137.8);float radius=length(fract(uv*.64)-.5);float rainWave=.025*uRain*sin(radius*37.-uFlow*6.+phase*6.28)*(1.-smoothstep(.28,.49,radius));float resolutionFade=1.-smoothstep(.08,.75,length(fwidth(uv)));normal=normalize(normal+mat3(viewMatrix)*vec3(dx*gust+rainWave,0.,dz*gust-rainWave)*resolutionFade);');
 };
 // Ordinary buildings get small lit windows after dark (glass towers have their own rooms above).
 if(walls){const prior=walls.onBeforeCompile,priorKey=walls.customProgramCacheKey?.bind(walls);
  walls.onBeforeCompile=(sh,r)=>{prior?.call(walls,sh,r);useCuts(sh);sh.uniforms.uNight=night;sh.uniforms.cityHour=hour;
   sh.vertexShader=sh.vertexShader.replace('#include <common>','#include <common>\nvarying vec3 nwPos;')
    .replace('#include <project_vertex>','#include <project_vertex>\n#ifdef USE_INSTANCING\nnwPos=(modelMatrix*instanceMatrix*vec4(transformed,1.)).xyz;\n#else\nnwPos=(modelMatrix*vec4(transformed,1.)).xyz;\n#endif');
   sh.fragmentShader=sh.fragmentShader.replace('#include <common>','#include <common>\nvarying vec3 nwPos;uniform float uNight;uniform float cityHour;')
    .replace('#include <emissivemap_fragment>','#include <emissivemap_fragment>\nvec3 wallN=normalize(cross(dFdx(nwPos),dFdy(nwPos)));if(abs(wallN.y)<.3&&nwPos.y>1.6){bool wz=abs(wallN.x)>abs(wallN.z);vec2 wc=vec2((wz?nwPos.z:nwPos.x)/3.1,(nwPos.y-.4)/3.05);vec3 wr=vec3(floor(wc),floor((wz?nwPos.x:nwPos.z)/6.));float wp=fract(sin(dot(wr,vec3(27.1,61.7,12.9)))*5813.7),wt=fract(sin(dot(wr,vec3(9.7,33.1,71.3)))*3127.9);float wlate=1.-smoothstep(1.,5.,cityHour);float wshare=.34*(1.-.6*wlate);vec2 wf=fract(wc);float wpane=smoothstep(.22,.27,wf.x)*(1.-smoothstep(.73,.78,wf.x))*smoothstep(.26,.32,wf.y)*(1.-smoothstep(.78,.84,wf.y));wpane*=clamp(1.-length(fwidth(wc))*2.,0.,1.);vec3 wl=wt<.62?vec3(1.,.55,.22):wt<.9?vec3(1.,.74,.44):vec3(.66,.78,1.);totalEmissiveRadiance+=powerAt(nwPos.xz)*uNight*wpane*step(1.-wshare,wp)*wl*(.3+.45*fract(wt*5.7));}');};
  walls.customProgramCacheKey=()=>(priorKey?priorKey():'')+'-night-windows';}
 const glow=new T.Group();scene.add(glow);
 const haloCanvas=document.createElement('canvas');haloCanvas.width=haloCanvas.height=48;
 const hc=haloCanvas.getContext('2d'),rad=hc.createRadialGradient(24,24,0,24,24,24);
 rad.addColorStop(0,'rgba(255,234,185,1)');rad.addColorStop(.12,'rgba(255,216,153,.78)');rad.addColorStop(.4,'rgba(255,201,137,.16)');rad.addColorStop(1,'rgba(255,201,137,0)');
 hc.fillStyle=rad;hc.fillRect(0,0,48,48);const halo=new T.CanvasTexture(haloCanvas);
 const gp=new T.BufferGeometry();gp.setAttribute('position',new T.Float32BufferAttribute(lampLocations.flatMap(p=>[p[0],6.87,p[1]]),3));
 const pm=new T.PointsMaterial({size:4.1,map:halo,transparent:true,depthWrite:false,blending:T.AdditiveBlending});glow.add(new T.Points(gp,pm));
 pm.onBeforeCompile=sh=>{useCuts(sh);sh.vertexShader=sh.vertexShader.replace('#include <common>','#include <common>\nvarying vec2 lampPos;').replace('#include <begin_vertex>','#include <begin_vertex>\nlampPos=position.xz;');sh.fragmentShader=sh.fragmentShader.replace('#include <common>','#include <common>\nvarying vec2 lampPos;').replace('#include <map_particle_fragment>','#include <map_particle_fragment>\nif(powerAt(lampPos)<.5)discard;');};
  // Warm pools of light on the street under every lamp; they switch off inside a power cut.
 const poolCanvas=document.createElement('canvas');poolCanvas.width=poolCanvas.height=64;
 {const p=poolCanvas.getContext('2d'),g=p.createRadialGradient(32,32,0,32,32,32);g.addColorStop(0,'rgba(255,205,140,.9)');g.addColorStop(.35,'rgba(255,190,120,.42)');g.addColorStop(1,'rgba(255,180,110,0)');p.fillStyle=g;p.fillRect(0,0,64,64);}
 const poolTex=new T.CanvasTexture(poolCanvas),poolGeo=new T.PlaneGeometry(1,1).rotateX(-Math.PI/2);
 const poolMat=new T.MeshBasicMaterial({map:poolTex,transparent:true,depthWrite:false,blending:T.AdditiveBlending,opacity:0});
 poolMat.onBeforeCompile=sh=>{useCuts(sh);sh.vertexShader=sh.vertexShader.replace('#include <common>','#include <common>\nvarying vec2 poolAt;').replace('#include <begin_vertex>','#include <begin_vertex>\npoolAt=(modelMatrix*instanceMatrix*vec4(0.,0.,0.,1.)).xz;');sh.fragmentShader=sh.fragmentShader.replace('#include <common>','#include <common>\nvarying vec2 poolAt;').replace('#include <map_fragment>','#include <map_fragment>\nif(powerAt(poolAt)<.5)discard;');};
 const pools=new T.InstancedMesh(poolGeo,poolMat,Math.max(1,lampLocations.length)),pose=new T.Matrix4();
 lampLocations.forEach((p,i)=>{pose.makeScale(14,1,14);pose.setPosition(p[0],.33,p[1]);pools.setMatrixAt(i,pose);});
 pools.count=lampLocations.length;pools.renderOrder=1;scene.add(pools);
 // Headlights, tail lights and signal lamps get a soft glow after dark.
 const glowMax=4096,glowPos=new Float32Array(glowMax*3),glowCol=new Float32Array(glowMax*3),glowGeo=new T.BufferGeometry(),tint=new T.Color();
 glowGeo.setAttribute('position',new T.BufferAttribute(glowPos,3));glowGeo.setAttribute('color',new T.BufferAttribute(glowCol,3));glowGeo.setDrawRange(0,0);
 const glowMat=new T.PointsMaterial({size:2.6,map:halo,vertexColors:true,transparent:true,depthWrite:false,blending:T.AdditiveBlending});
 const carGlow=new T.Points(glowGeo,glowMat);carGlow.frustumCulled=false;scene.add(carGlow);
 const lamps=Array.from({length:4},()=>{const p=new T.PointLight(0xffcd8e,0,26,2);scene.add(p);return p;});
 const teaLight=new T.PointLight(0xffd19b,0,16,2);scene.add(teaLight);let lampKey='';
  return {wet,time,dispose(){probe?.dispose();gen.dispose();tex.dispose();halo.dispose();poolTex.dispose();},
  lightGlow(list){
   const n=air.dark>.15?Math.min(glowMax,list.length):0;
   for(let i=0;i<n;i++){const o=list[i];glowPos[i*3]=o.x;glowPos[i*3+1]=o.y;glowPos[i*3+2]=o.z;tint.set(o.col);glowCol[i*3]=tint.r;glowCol[i*3+1]=tint.g;glowCol[i*3+2]=tint.b;}
   glowGeo.setDrawRange(0,n);if(n){glowGeo.attributes.position.needsUpdate=true;glowGeo.attributes.color.needsUpdate=true;}glowMat.opacity=Math.min(1,air.dark*1.1);
  },
  update(focus){
   const nightNow=air.dark;
   poolMat.opacity=nightNow*.42;pools.visible=nightNow>.1;
  const changed=last!==env.revision,cloudTick=Math.floor((climateState.mode==='off'?0:env.clock)/4);
  if(changed||lastCloud!==cloudTick){
   const g=paint.createLinearGradient(0,0,0,256);g.addColorStop(0,air.sky);g.addColorStop(.49,air.horizon);g.addColorStop(.52,air.haze);g.addColorStop(1,seasonColor('#727568','#172333',air.dark));paint.fillStyle=g;paint.fillRect(0,0,512,256);
   paint.save();
   if(clouds.complete&&clouds.naturalWidth){
    const shift=cloudTick*(.2+climateState.weather.wind*.6)%512;
    paint.globalAlpha=(.24+.7*climateState.weather.cloud)*(1-.93*air.dark);
    paint.drawImage(clouds,shift-512,0,512,127);paint.drawImage(clouds,shift,0,512,127);
   }
   // three.js caches the cube map made from an equirect background; dispose drops that cache so the new sky shows.
   paint.restore();tex.dispose();tex.needsUpdate=true;scene.background=tex;lastCloud=cloudTick;
  }
  if(changed){
   const pk=[Math.floor(climateState.hour*2),Math.round(climateState.weather.mix*5),env.quality].join('/');
   if(pk!==probeKey){probeKey=pk;if(probe)probe.dispose();const hdr=daylightProbe(T);probe=gen.fromEquirectangular(hdr);hdr.dispose();scene.environment=probe.texture;}
   hemi.intensity=air.ambient;hemi.color.set(seasonColor(air.sky,air.horizon,.42));hemi.groundColor.set(seasonColor(air.dark>.7?'#62666e':'#b6aa92',air.haze,.14));
   sun.intensity=air.direct;sun.color.set(air.sun);scene.fog.color.set(air.haze);scene.fog.near=air.range*.13;scene.fog.far=air.range;
   night.value=air.dark;wet.value=climateState.weather.rain;breeze.value=climateState.weather.wind;hour.value=climateState.hour;pm.opacity=air.dark;glow.visible=air.dark>.1;
   water.roughness=.26+.12*breeze.value+.09*wet.value;water.color.set(seasonColor('#526e64',air.haze,.12));last=env.revision;lampKey='';
  }
  if(life.tea){const {x,z}=life.tea;teaLight.position.set(x,2.68,z+.35);teaLight.intensity=!darkAt(x,z)&&activityAt('market')>.18?air.dark*48:0;}
  const areas=liveEffects('outage');for(let i=0;i<8;i++){const e=areas[i];cuts.value[i].set(e?.x||0,e?.z||0,e?e.radius:-1);}
  time.value=climateState.mode==='off'?0:env.clock;const k=areas.map(e=>e.id).join(',')+Math.round(focus[0]/22)+','+Math.round(focus[2]/22);
  if(k!==lampKey){lampKey=k;const nearest=air.dark>.1?lampLocations.filter(p=>!darkAt(p[0],p[1])&&Math.abs(p[0]-focus[0])+Math.abs(p[1]-focus[2])<115).sort((a,b)=>Math.hypot(a[0]-focus[0],a[1]-focus[2])-Math.hypot(b[0]-focus[0],b[1]-focus[2])).slice(0,4):[];
   lamps.forEach((l,i)=>{l.intensity=nearest[i]?air.dark*105:0;if(nearest[i])l.position.set(nearest[i][0],6.9,nearest[i][1]);});}
 }};
}
function drawRain(canvas,dt){
 if(!graphics.decoration||climateState.weather.rain<.015||mapMode||climateState.mode==='off'){canvas.style.display='none';return;}
 canvas.style.display='block';
 const w=Math.round(innerWidth*.55),h=Math.round(innerHeight*.55);
 if(canvas.width!==w||canvas.height!==h){canvas.width=w;canvas.height=h;}
 const ctx=canvas.getContext('2d');ctx.clearRect(0,0,w,h);ctx.strokeStyle=air.dark>.8?'rgba(176,195,213,.28)':'rgba(172,193,203,.42)';ctx.lineWidth=.72;ctx.beginPath();
 const t=env.clock;for(let i=0;i<graphics.particles*(cam.street?130:65)*climateState.weather.rain*budgets[env.quality].lod;i++){const x=(stable(i,11)*w+t*(19+i%6))%w,y=(stable(i,23)*h+t*(180+i%55))%h;ctx.moveTo(x,y);ctx.lineTo(x+1.2,y+7+i%4);}ctx.stroke();
}
// Four repeatable surface samples share a single upload. All coordinates are metres.
function surfaceAtlas(T){
 const size=256,canvas=document.createElement('canvas');canvas.width=canvas.height=size*2;
 const ctx=canvas.getContext('2d'),img=ctx.createImageData(canvas.width,canvas.height);
 for(let y=0;y<size*2;y++)for(let x=0;x<size*2;x++){
  const u=x%size,v=y%size,tile=(x>=size?1:0)+(y>=size?2:0),noise=stable(u,v);
  let intensity=222+noise*26;
  if(tile===0)intensity=198+noise*47+(noise>.974?10:0); // aggregate
  if(tile===1)intensity=218+noise*24+5*Math.sin(u*.15)*Math.sin(v*.1); // cast concrete
  if(tile===2){const row=Math.floor(v/32),joint=(u+(row%2)*32)%64<2||v%32<2;
   intensity=joint?253:203+stable(Math.floor((u+(row%2)*32)/64),row)*26+noise*16;}
  if(tile===3)intensity=221+noise*8+stable(u,12)*18; // brushed metal
  const k=(y*canvas.width+x)*4;
  img.data[k]=img.data[k+1]=img.data[k+2]=Math.round(intensity);img.data[k+3]=255;
 }
 const albedo=new Uint8ClampedArray(img.data);
 for(let y=0;y<size*2;y++)for(let x=0;x<size*2;x++){
  const baseX=x-x%size,baseY=y-y%size,px=x%size,py=y%size;
  const height=(dx,dy)=>albedo[((baseY+(py+dy+size)%size)*canvas.width+baseX+(px+dx+size)%size)*4]/255;
  const k=(y*canvas.width+x)*4;
  img.data[k+1]=Math.round(127.5+90*(height(-1,0)-height(1,0)));
  img.data[k+2]=Math.round(127.5+90*(height(0,-1)-height(0,1)));
 }
 ctx.putImageData(img,0,0);const tex=new T.CanvasTexture(canvas);tex.anisotropy=2;return tex;
}
function bindSurface(T,material,atlas,road=false){
 const previous=material.onBeforeCompile.bind(material);
 material.onBeforeCompile=shader=>{
  previous(shader);shader.uniforms.uSurface={value:atlas};
  if(road){
   shader.vertexShader=shader.vertexShader.replace('#include <common>','#include <common>\nvarying vec3 vW;')
    .replace('#include <project_vertex>','#include <project_vertex>\nvW=(modelMatrix*instanceMatrix*vec4(transformed,1.)).xyz;');
   shader.fragmentShader=shader.fragmentShader.replace('#include <common>','#include <common>\nvarying vec3 vW;');
  }
  const sample=road?'vec2 tile=vec2(0.);':'vec2 tile=abs(faceN.y)<.2 && diffuseColor.r>diffuseColor.b*1.45?vec2(0.,1.):(diffuseColor.b>diffuseColor.r*1.05?vec2(1.):vec2(1.,0.));';
  shader.fragmentShader=shader.fragmentShader.replace('#include <common>','#include <common>\nuniform sampler2D uSurface;')
   .replace('#include <roughnessmap_fragment>','#include <roughnessmap_fragment>\nvec3 faceN=normalize(cross(dFdx(vW),dFdy(vW)));vec2 pUV=abs(faceN.y)>.6?vW.xz:vec2(dot(vW.xz,normalize(vec2(-faceN.z,faceN.x)+vec2(.00001))),vW.y);'+sample+
   'vec3 grain=texture2D(uSurface,(tile+.012+.976*fract(pUV*.72))*.5).rgb;float surf=grain.r;float fadeDetail=1.-smoothstep(.015,.2,length(fwidth(pUV)));diffuseColor.rgb*=mix(1.,.32+surf*.76,fadeDetail);roughnessFactor=clamp(roughnessFactor+(surf-.88)*fadeDetail*.25,.08,1.);').replace('#include <normal_fragment_maps>','#include <normal_fragment_maps>\nvec3 tangentW=abs(faceN.y)>.6?vec3(1.,0.,0.):normalize(vec3(-faceN.z,0.,faceN.x));vec3 bitangentW=normalize(cross(faceN,tangentW));normal=normalize(normal+mat3(viewMatrix)*(tangentW*(grain.g-.5)+bitangentW*(grain.b-.5))*fadeDetail*.46);');
 };
 const atlasCompile=material.onBeforeCompile;
 material.onBeforeCompile=shader=>{
  atlasCompile(shader);
  const variation=road?
   'float surfaceVariation=sin(vW.x*.51+sin(vW.z*.32))*sin(vW.z*.64+vW.x*.12);float wet=clamp((.92-roughness)*1.5,0.,1.);roughnessFactor=mix(roughnessFactor,clamp(.21+surfaceVariation*.19,.055,.49),wet);diffuseColor.rgb*=1.-wet*(.11+.09*surfaceVariation);':
   'float runoff=sin(pUV.x*2.8+sin(pUV.y*.29))*.5+.5;float skirt=(1.-smoothstep(.1,2.8,vW.y))*step(.2,vW.y)*(1.-abs(faceN.y));diffuseColor.rgb*=1.-skirt*(.08+.19*runoff);';
  shader.fragmentShader=shader.fragmentShader.replace('#include <metalnessmap_fragment>',variation+'\n#include <metalnessmap_fragment>');
 };
 material.customProgramCacheKey=()=>road?'asphalt-atlas':'facade-atlas';
}

// Scene-linear sunlight and sky radiance for specular reflections on glass and wet asphalt.
function daylightProbe(T){
 const w=env.quality==='low'?128:env.quality==='ultra'?512:256,h=w/2,data=new Uint16Array(w*h*4),sun=norm(air.direction);
 const sky=rgb(air.sky).map(k=>k**2.2),horizon=rgb(air.horizon).map(k=>k**2.2);
 const solar=rgb(air.sun).map(k=>k**2.2),half=T.DataUtils.toHalfFloat;
 for(let j=0;j<h;j++){
  const latitude=((j+.5)/h-.5)*Math.PI,y=Math.sin(latitude),ring=Math.cos(latitude);
  for(let i=0;i<w;i++){
   const longitude=((i+.5)/w-.5)*Math.PI*2;
   const facing=Math.max(0,ring*Math.cos(longitude)*sun[0]+y*sun[1]+ring*Math.sin(longitude)*sun[2]);
   const halo=air.direct*(1.5*facing**30+14*facing**750),t=Math.max(0,y)**.42;
   for(let k=0;k<3;k++)data[(j*w+i)*4+k]=half(y<0?horizon[k]*(.17+.15*(1+y)):(sky[k]*t+horizon[k]*(1-t))*(.80+.16*air.direct)+solar[k]*halo);
   data[(j*w+i)*4+3]=half(1);
  }
 }
 const tex=new T.DataTexture(data,w,h,T.RGBAFormat,T.HalfFloatType);
 tex.mapping=T.EquirectangularReflectionMapping;tex.minFilter=tex.magFilter=T.LinearFilter;tex.needsUpdate=true;return tex;
}
