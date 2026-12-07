// Presentation-only controls and linear HDR composite, for Three r160.
const graphics = {visibility:1,shadow:0,filter:2,resolution:1,reach:1,fov:0,particles:1,leaves:1,reflect:true,aa:true,decoration:true,adaptive:true,exposure:1, occlusion:true, bloom:true, cinematic:false};
function createComposite(T, renderer) {
 const gl=renderer.getContext();
 if(!renderer.capabilities.isWebGL2 || !gl.getExtension('EXT_color_buffer_float'))
  return {draw:(scene,camera)=>renderer.render(scene,camera),resize(){},dispose(){},active:false};
 const buffer=new T.WebGLRenderTarget(1,1,{type:T.HalfFloatType,depthBuffer:true});
 buffer.depthTexture=new T.DepthTexture(1,1,T.UnsignedIntType);
 const scene=new T.Scene(), camera=new T.Camera();
 const geometry=new T.BufferGeometry();
 geometry.setAttribute('position',new T.Float32BufferAttribute([-1,-1,0,3,-1,0,-1,3,0],3));
 const uniforms={picture:{value:buffer.texture},depthImage:{value:buffer.depthTexture},
  pixel:{value:new T.Vector2()},clip:{value:new T.Vector2()},ao:{value:0},glow:{value:0},lens:{value:0},edgeFilter:{value:1},rainMirror:{value:0},projection:{value:new T.Matrix4()},unproject:{value:new T.Matrix4()},worldFromView:{value:new T.Matrix4()}};
 const material=new T.ShaderMaterial({uniforms,depthTest:false,depthWrite:false,
  vertexShader:'varying vec2 coord; void main(){coord=position.xy*.5+.5;gl_Position=vec4(position.xy,0.,1.);}',
  fragmentShader:`
   varying vec2 coord;
   uniform sampler2D picture,depthImage;
   uniform vec2 pixel,clip;
   uniform float ao,glow,lens,edgeFilter,rainMirror;
   uniform mat4 projection,unproject,worldFromView;
   vec3 eyePoint(vec2 p){
    vec4 v=unproject*vec4(p*2.-1.,texture2D(depthImage,p).r*2.-1.,1.);
    return v.xyz/v.w;
   }
   float distanceAt(vec2 p){
    float z=texture2D(depthImage,p).r;
    return clip.x*clip.y/(clip.y-z*(clip.y-clip.x));
   }
   float luminance(vec3 c){return dot(c,vec3(.2126,.7152,.0722));}
   void main(){
    vec3 center=texture2D(picture,coord).rgb;
    float d=distanceAt(coord), shade=0., contrast=0.;
    vec3 halo=vec3(0.),smoothColor=vec3(0.);
    for(int i=0;i<8;i++){
     float a=(float(i)+.5)*.7853982;
     vec2 dir=vec2(cos(a),sin(a))*pixel;
     if(ao>0.){
      float delta=d-distanceAt(coord+dir*clamp(270./max(d,1.),2.,15.));
      shade+=smoothstep(.04,.45,delta)*(1.-smoothstep(.5,3.,delta));
     }
     if(glow>0.){
      vec3 tap=texture2D(picture,coord+dir*(4.+mod(float(i),2.)*4.)).rgb;
      halo+=tap*max(0.,luminance(tap)-1.15)/max(luminance(tap),1.);
     }
     vec3 edge=texture2D(picture,coord+dir).rgb;
     contrast=max(contrast,abs(luminance(center-edge)));smoothColor+=edge;
    }
    vec3 col=mix(center,smoothColor*.125,edgeFilter*.22*smoothstep(.08,.48,contrast));
    col*=1.-ao*shade*.042*(1.-smoothstep(80.,300.,d));
    col+=halo*glow*.022;
    if(rainMirror>.05 && d<80.){
     vec3 v=eyePoint(coord);
     vec3 n=normalize(cross(eyePoint(coord+vec2(pixel.x,0.))-v,eyePoint(coord+vec2(0.,pixel.y))-v));
     vec3 worldN=mat3(worldFromView)*n;
     float y=(worldFromView*vec4(v,1.)).y;
     float gray=max(center.r,max(center.g,center.b))-min(center.r,min(center.g,center.b));
     if(worldN.y>.91 && abs(y)<1. && gray<.16 && luminance(center)<.42){
      vec3 ray=reflect(normalize(v),n);
      for(int j=1;j<=16;j++){
       float t=float(j);vec3 probe=v+n*.16+ray*(.16*t*t);
       vec4 projected=projection*vec4(probe,1.);
       if(projected.w<.1)break;
       vec2 hit=projected.xy/projected.w*.5+.5;
       if(any(lessThan(hit,vec2(.01)))||any(greaterThan(hit,vec2(.99))))break;
       float gap=-probe.z-distanceAt(hit);
       if(gap>0. && gap<.2+.07*t){
        float border=min(min(hit.x,1.-hit.x),min(hit.y,1.-hit.y));
        float strength=rainMirror*.32*smoothstep(.01,.13,border)*pow(1.-abs(dot(normalize(v),n)),2.);
        col=mix(col,texture2D(picture,hit).rgb,strength);break;
       }
      }
     }
    }
    col*=1.-lens*.15*smoothstep(.35,.72,length(coord-.5));
    gl_FragColor=vec4(col,1.);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
   }`});
 const quad=new T.Mesh(geometry,material);quad.frustumCulled=false;scene.add(quad);
 return {active:false,resize(w,h){buffer.setSize(w,h);uniforms.pixel.value.set(1/w,1/h);},
  draw(world,view){
   this.active=env.quality!=='low';
   if(!this.active){renderer.render(world,view);return;}
   uniforms.clip.value.set(view.near,view.far);
   uniforms.ao.value=Number(graphics.occlusion);
   uniforms.glow.value=Number(graphics.bloom && env.quality!=='medium');
   uniforms.edgeFilter.value=Number(graphics.aa);uniforms.lens.value=Number(graphics.cinematic);
   renderer.setRenderTarget(buffer);
   try{renderer.render(world,view);}finally{renderer.setRenderTarget(null);}
   uniforms.rainMirror.value=env.quality==='ultra'&&graphics.reflect?climateState.weather.rain:0;
   uniforms.projection.value.copy(view.projectionMatrix);
   uniforms.unproject.value.copy(view.projectionMatrixInverse);
   uniforms.worldFromView.value.copy(view.matrixWorld);
   renderer.render(scene,camera);
  },dispose(){buffer.dispose();geometry.dispose();material.dispose();}};
}
let graphicsRun=null;
const graphicsViews=['aerial','exchange','shopwalk'];
function fixedView(name){
 preset(name);
 navigation.ease=null;navigation.tour=false;navigation.drone=false;
 climateAPI().configure({hour:14,weather:'clear',seconds:25,playing:false,mode:'fixed'});
}
function viewAngle(){return (cam.street?67:46)+graphics.fov;}
function storeGraphics(){try{window.localStorage.setItem('lahore.graphics.v17',JSON.stringify({values:graphics,quality:env.quality}));}catch{}}
function setupGraphicsPanel(resize){
 const get=id=>document.getElementById(id);
 let stored={};try{stored=JSON.parse(window.localStorage.getItem('lahore.graphics.v17'))||{};}catch{}
 if(Object.hasOwn(budgets,stored.quality)){env.quality=stored.quality;get('quality').value=env.quality;}
 for(const key of Object.keys(graphics)){
  const input=get(key+'17');
  const number=typeof graphics[key]==='number',v=stored.values?.[key];
  if(number && Number.isFinite(v))graphics[key]=Math.max(+input.min,Math.min(+input.max,v));
  if(!number && typeof v==='boolean')graphics[key]=v;
  if(number)input.value=graphics[key];else input.checked=graphics[key];
  input.oninput=()=>{graphics[key]=number?Number(input.value):input.checked;env.revision++;storeGraphics();if(key==='resolution')resize();};
 }
 const report=t=>get('report17').textContent=t;
 get('screen17').onclick=async()=>{try{if(document.fullscreenElement)await document.exitFullscreen();else await document.documentElement.requestFullscreen();}catch{report('Fullscreen unavailable in this window.');}};
 get('save17').onclick=()=>{try{window.localStorage.setItem('lahore.camera.v17',JSON.stringify({cam,mapMode,fov:graphics.fov,osm:!!window.__OSM__}));report('Viewpoint saved.');}catch{report('Viewpoint storage unavailable.');}};
 get('recall17').onclick=()=>{try{const saved=JSON.parse(window.localStorage.getItem('lahore.camera.v17'));if(!saved||saved.osm!==!!window.__OSM__)return report('Save a viewpoint in this map first.');setExplorer(saved.mapMode);Object.assign(cam,saved.cam);graphics.fov=saved.fov;get('fov17').value=graphics.fov;env.revision++;}catch{report('Saved viewpoint unavailable.');}};
 get('capture17').onclick=()=>{if(mapMode)return report('Switch to a 3D view to export a photograph.');
  const w=canvas.width,h=canvas.height,scale=Math.min(2,3840/Math.max(w,h)),cw=Math.max(1,Math.round(w*scale)),ch=Math.max(1,Math.round(h*scale));
  try{canvas.width=cw;canvas.height=ch;renderer.resize(cw,ch);camera();renderer.render();
   const shot=document.createElement('canvas');shot.width=cw;shot.height=ch;const ctx=shot.getContext('2d');ctx.drawImage(renderer.gpuCanvas||canvas,0,0);
   const rain=get('rainFx');if(rain.style.display==='block')ctx.drawImage(rain,0,0,cw,ch);
   shot.toBlob(blob=>{if(!blob)return report('Image encoding unavailable.');const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download='lahore-city.png';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);},'image/png');
  }finally{resize();env.revision++;}};
 get('reference17').onclick=()=>{if(!graphicsRun){graphics.decoration=false;get('decoration17').checked=false;fixedView('exchange');}};
 get('benchmark17').onclick=()=>{
  if(graphicsRun)return;
  const api=climateAPI();
  graphicsRun={savedCam:structuredClone(cam),savedClimate:api.state(),savedNav:{tour:navigation.tour,drone:navigation.drone,ease:structuredClone(navigation.ease)},
   plan:mapMode,paused,step:0,index:0,frames:[],results:[]};
  paused=true;get('benchmark17').disabled=true;fixedView(graphicsViews[0]);
 };
}
function sampleGraphics(ms){
 const run=graphicsRun;if(!run)return;
 if(++run.index>45)run.frames.push(ms);
 if(run.frames.length<90)return;
 const ordered=run.frames.sort((a,b)=>a-b);
 run.results.push({view:graphicsViews[run.step],renderer:window.__rendererMode,preset:env.quality,
  resolution:[canvas.width,canvas.height],medianMs:ordered[45],p95Ms:ordered[85]});
 if(++run.step<graphicsViews.length){run.index=0;run.frames=[];fixedView(graphicsViews[run.step]);return;}
 setExplorer(run.plan);Object.assign(cam,run.savedCam);Object.assign(navigation,run.savedNav);
 climateAPI().configure(run.savedClimate);paused=run.paused;window.__cityBenchmark=run.results;
 document.getElementById('report17').textContent=run.results.map(v=>v.view+' '+v.medianMs.toFixed(1)+' / '+v.p95Ms.toFixed(1)+' ms').join(' · ')+' (median / p95)';
 document.getElementById('benchmark17').disabled=false;graphicsRun=null;
}
function updateGraphicsPanel(ms){
 const g=window.__rendererMode==='three'?window.__cityGPU:null;
 for(const key of ['reflect','leaves','reach','shadow','filter'])document.getElementById(key+'17').disabled=!g;
 for(const key of ['occlusion','bloom','cinematic','aa'])document.getElementById(key+'17').disabled=!g?.hdr || key==='bloom'&&env.quality==='medium';
 document.getElementById('diag17').textContent=[
  window.__rendererMode+' · '+env.quality,ms.toFixed(1)+' ms frame interval',
  g?g.drawCalls+' draws · '+g.triangles.toLocaleString()+' triangles':'GPU counters unavailable',
  g?g.geometries+' geometries · '+g.textures+' textures':'',
  g?g.visibleBatches+' enabled static batches · '+g.shadowMap+' px shadow map':'',
  g?'CPU render submission '+g.submissionMs.toFixed(1)+' ms':'',g?.gpuMs!=null?'GPU draw '+g.gpuMs.toFixed(1)+' ms':'GPU elapsed time unavailable'].filter(Boolean).join('\n');
}

// One local probe serves nearby glazing and water, updated only after camera or lighting changes.
function createReflectionProbe(T,renderer,scene,materials){
 let cube=null,camera=null,filter=null,result=null,last='',updated=-Infinity;
 function clear(){
  if(result){for(const m of materials){m.envMap=null;m.needsUpdate=true;}result.dispose();result=null;}
  cube?.dispose();filter?.dispose();cube=camera=filter=null;last='';
 }
 return {dispose:clear,update(focus,streaming){
  const enabled=graphics.reflect&&renderer.capabilities.isWebGL2 && (env.quality==='ultra'||env.quality==='high')&&(cam.street||cam.dist<450);
  if(!enabled){if(cube)clear();return;}
  const key=[Math.round(focus[0]/50),Math.round(focus[2]/50),env.weather,Math.floor(climateState.hour*2)].join(',');
  const now=performance.now();
  if((key===last||now-updated<4000)&&result)return;
  if(streaming)return;
  if(!cube){cube=new T.WebGLCubeRenderTarget(64);camera=new T.CubeCamera(.75,650,cube);filter=new T.PMREMGenerator(renderer);}
  const visibility=materials.map(m=>m.visible);
  camera.position.set(focus[0],Math.max(4,Math.min(32,focus[1]+4)),focus[2]);
  try{
   for(const m of materials)m.visible=false;
   camera.update(renderer,scene);
   const previous=result;result=filter.fromCubemap(cube.texture);
   for(const m of materials){m.envMap=result.texture;if(!previous)m.needsUpdate=true;}
   previous?.dispose();updated=now;last=key;
  }finally{materials.forEach((m,i)=>m.visible=visibility[i]);}
 }};
}

function createGpuTimer(renderer){
 const gl=renderer.getContext(),ext=renderer.capabilities.isWebGL2&&gl.getExtension('EXT_disjoint_timer_query_webgl2');
 let pending=null,active=false,elapsed=null;
 return {begin(){
  if(!ext)return;
  if(pending){
   if(gl.getParameter(ext.GPU_DISJOINT_EXT)){gl.deleteQuery(pending);pending=null;elapsed=null;}
   else if(gl.getQueryParameter(pending,gl.QUERY_RESULT_AVAILABLE)){
    elapsed=gl.getQueryParameter(pending,gl.QUERY_RESULT)/1e6;gl.deleteQuery(pending);pending=null;
   }
  }
  if(!pending){pending=gl.createQuery();if(pending){gl.beginQuery(ext.TIME_ELAPSED_EXT,pending);active=true;}}
 },end(){if(active){gl.endQuery(ext.TIME_ELAPSED_EXT);active=false;}return elapsed;},
 dispose(){if(active)gl.endQuery(ext.TIME_ELAPSED_EXT);if(pending)gl.deleteQuery(pending);}};
}
