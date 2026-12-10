'use strict';
// V32 visual polish for the Three.js view only.
// Every mesh here is derived from existing records (footprints, roads, places, air).
// Nothing is added to shapes, roads, traffic, research state or the Canvas renderer.
function cityAmbience(T,scene,renderer,camera){
 const root=new T.Group();root.name='ambience';scene.add(root);
 const owned=[],own=x=>{owned.push(x);return x;};
 const authored=!(typeof isOSM!=='undefined'&&isOSM);
 const uTime={value:0};
 const smooth=(a,b,x)=>{const t=Math.max(0,Math.min(1,(x-a)/(b-a)));return t*t*(3-2*t);};
 const hash=(i,k)=>stable(i*1.731+k*.113,k*2.917+i*.071);
 const lowQuality=()=>env.quality==='low';
 function canvasTexture(w,h,paint){const c=document.createElement('canvas');c.width=w;c.height=h;paint(c.getContext('2d'),w,h);const t=own(new T.CanvasTexture(c));t.colorSpace=T.SRGBColorSpace;return t;}
 function radial(size,stops){return canvasTexture(size,size,(q,w)=>{const g=q.createRadialGradient(w/2,w/2,0,w/2,w/2,w/2);for(const [o,c] of stops)g.addColorStop(o,c);q.fillStyle=g;q.fillRect(0,0,w,w);});}
 const M=(x,y,z,sx=1,sy=1,sz=1,rx=0,ry=0,rz=0)=>new T.Matrix4().compose(new T.Vector3(x,y,z),new T.Quaternion().setFromEuler(new T.Euler(rx,ry,rz)),new T.Vector3(sx,sy,sz));
 // Bake several primitives into one geometry. A grey vertex shade is multiplied by the instance color.
 function merged(parts){
  const pos=[],nor=[],col=[];
  for(const [source,matrix,shade] of parts){
   const g=source.index?source.toNonIndexed():source.clone();g.applyMatrix4(matrix);
   pos.push(...g.attributes.position.array);nor.push(...g.attributes.normal.array);
   for(let i=0;i<g.attributes.position.count;i++)col.push(shade,shade,shade);g.dispose();source.dispose();
  }
  const g=new T.BufferGeometry();g.setAttribute('position',new T.Float32BufferAttribute(pos,3));g.setAttribute('normal',new T.Float32BufferAttribute(nor,3));g.setAttribute('color',new T.Float32BufferAttribute(col,3));return own(g);
 }
 // Shared vertex wind for cloth, flags and wings. 'sway' is 0 where an item is fixed and 1 at its free edge.
 function windy(material,body,key){
  const prior=material.onBeforeCompile;
  material.onBeforeCompile=sh=>{prior?.call(material,sh);sh.uniforms.uTime=uTime;
   sh.vertexShader=sh.vertexShader.replace('#include <common>','#include <common>\nuniform float uTime;').replace('#include <begin_vertex>','#include <begin_vertex>\n'+body);};
  material.customProgramCacheKey=()=>'ambience-'+key;return material;
 }

 // 1. Sun glare, moon and stars. Sprites sit inside the far plane and are occluded by the city.
 const sunMat=own(new T.SpriteMaterial({map:radial(256,[[0,'rgba(255,255,255,1)'],[.06,'rgba(255,252,240,1)'],[.09,'rgba(255,236,200,.75)'],[.2,'rgba(255,214,165,.24)'],[.48,'rgba(255,198,150,.06)'],[1,'rgba(255,190,140,0)']]),transparent:true,depthWrite:false,fog:false,blending:T.AdditiveBlending}));
 const sunSprite=new T.Sprite(sunMat);sunSprite.scale.setScalar(1500);root.add(sunSprite);
 const moonMat=own(new T.SpriteMaterial({map:radial(256,[[0,'rgba(255,253,244,1)'],[.085,'rgba(244,243,236,1)'],[.1,'rgba(214,224,255,.55)'],[.2,'rgba(180,200,245,.2)'],[.5,'rgba(150,175,235,.06)'],[1,'rgba(140,165,225,0)']]),transparent:true,depthWrite:false,fog:false,blending:T.AdditiveBlending}));
 const moonSprite=new T.Sprite(moonMat);moonSprite.scale.setScalar(1500);root.add(moonSprite);
 const starPositions=[],starColors=[];
 for(let i=0;i<1400;i++){const a=hash(i,1)*Math.PI*2,y=.05+.95*hash(i,2),r=Math.sqrt(1-y*y),k=.35+.65*hash(i,3)**3;starPositions.push(Math.cos(a)*r*7600,y*7600,Math.sin(a)*r*7600);starColors.push(k,k*.97,k*(.9+.1*hash(i,4)));}
 const starGeometry=own(new T.BufferGeometry());starGeometry.setAttribute('position',new T.Float32BufferAttribute(starPositions,3));starGeometry.setAttribute('color',new T.Float32BufferAttribute(starColors,3));
 const starMat=own(new T.PointsMaterial({size:1.7,sizeAttenuation:false,vertexColors:true,transparent:true,depthWrite:false,fog:false}));
 const stars=new T.Points(starGeometry,starMat);stars.frustumCulled=false;root.add(stars);

 // 2. Horizon haze band. It is always placed just inside the fog limit, so it only blends what fog already hides.
 const hazeTex=canvasTexture(4,128,(q,w,h)=>{const g=q.createLinearGradient(0,0,0,h);g.addColorStop(0,'rgba(255,255,255,0)');g.addColorStop(.55,'rgba(255,255,255,.35)');g.addColorStop(.86,'rgba(255,255,255,.88)');g.addColorStop(1,'rgba(255,255,255,1)');q.fillStyle=g;q.fillRect(0,0,w,h);});
 const ringGeometry=own(new T.CylinderGeometry(1,1,1,72,1,true));ringGeometry.translate(0,.5,0);
 const hazeMat=own(new T.MeshBasicMaterial({map:hazeTex,transparent:true,depthWrite:false,fog:false,side:T.BackSide}));
 const haze=new T.Mesh(ringGeometry,hazeMat);haze.frustumCulled=false;haze.renderOrder=-1;root.add(haze);

 // 3. Soft bounce light opposite the sun lifts façades that are in shade. It never casts shadows.
 const fill=new T.DirectionalLight(0xffdcb8,0);root.add(fill,fill.target);
 const dayFill=new T.Color('#ffd8b0'),nightFill=new T.Color('#8ea6d6');

 // 4. Painted kerbs on main roads, the yellow and black pattern familiar from Lahore arterials.
 const kerbTex=canvasTexture(64,4,(q)=>{q.fillStyle='#e0b73c';q.fillRect(0,0,32,4);q.fillStyle='#262624';q.fillRect(32,0,32,4);});
 kerbTex.wrapS=T.RepeatWrapping;kerbTex.anisotropy=4;
 let kerbs=null;
 if(authored){
  const pos=[],uv=[];
  for(const r of roads){
   if(!r.major||r.bridge||r.y1||r.y2||r.kind==='underpass'||!(r.len>8))continue;
   const dx=(r.x2-r.x1)/r.len,dz=(r.z2-r.z1)/r.len,nx=dz,nz=-dx,y=.152;
   for(const side of [-1,1]){
    const o1=side*(r.w/2+.08),o2=side*(r.w/2+.42);
    const p=(t,o)=>[r.x1+dx*t+nx*o,y,r.z1+dz*t+nz*o];
    const a=p(-.4,o1),b=p(r.len+.4,o1),c=p(r.len+.4,o2),d=p(-.4,o2),u=(r.len+.8)/2.2;
    pos.push(...a,...b,...c,...a,...c,...d);uv.push(0,0,u,0,u,1,0,0,u,1,0,1);
   }
  }
  if(pos.length){
   const g=own(new T.BufferGeometry());g.setAttribute('position',new T.Float32BufferAttribute(pos,3));g.setAttribute('uv',new T.Float32BufferAttribute(uv,2));g.computeVertexNormals();
   kerbs=new T.Mesh(g,own(new T.MeshStandardMaterial({map:kerbTex,roughness:.82,side:T.DoubleSide,polygonOffset:true,polygonOffsetFactor:-2,polygonOffsetUnits:-2})));
   kerbs.receiveShadow=true;root.add(kerbs);
  }
 }

 // 5. Rooftop life on old-city, bazaar and shop roofs: water tanks, dish antennas and laundry lines.
 const TILE=500,roofTiles=new Map();
 const tankGeometry=merged([
  [new T.BoxGeometry(1.35,.34,1.35),M(0,.17,0),.42],
  [new T.CylinderGeometry(.6,.6,1.12,14),M(0,.9,0),1],
  [new T.CylinderGeometry(.615,.615,.06,14),M(0,.62,0),.82],
  [new T.CylinderGeometry(.615,.615,.06,14),M(0,1.2,0),.82],
  [new T.CylinderGeometry(.24,.28,.12,10),M(0,1.52,0),.7]]);
 const dishGeometry=merged([
  [new T.CylinderGeometry(.03,.035,.8,6),M(0,.4,0),.65],
  [new T.SphereGeometry(1,12,4,0,Math.PI*2,0,.85),M(0,.92,0,.42,.14,.42,1.05),1],
  [new T.BoxGeometry(.025,.025,.42),M(0,1.02,-.2,1,1,1,-.55),.55]]);
 const frameGeometry=merged([
  [new T.CylinderGeometry(.035,.04,1.85,5),M(-1.55,.92,0),1],
  [new T.CylinderGeometry(.035,.04,1.85,5),M(1.55,.92,0),1],
  [new T.BoxGeometry(3.15,.018,.018),M(0,1.78,0),.7]]);
 const clothGeometry=own(new T.PlaneGeometry(.5,.78,1,3));clothGeometry.translate(0,-.39,0);
 const fixtureMat=own(new T.MeshStandardMaterial({vertexColors:true,roughness:.72,metalness:.08}));
 const clothMat=windy(own(new T.MeshStandardMaterial({roughness:.95,side:T.DoubleSide})),'vec3 o=instanceMatrix[3].xyz;float hang=clamp(-position.y/.78,0.,1.);transformed.z+=hang*hang*(.07+.05*sin(o.x*.7))*sin(uTime*2.4+o.x*.9+o.z*.6+position.x*3.);','cloth');
 const tanks=['#2a2b2d','#2a2b2d','#2a2b2d','#33506d','#d7d3c8'],dishes=['#d4d5d0','#b9bbb7','#5b5e60'],cloths=['#c2304b','#e2a31f','#2f7a5e','#3a5fa8','#e8e1d2','#d1603a','#7c3f8f','#f0c7d3','#1f8c97','#efe6a5'];
 if(authored)for(const b of footprints){
  if(!b.h||b.h>24||!['old','bazaar','shop'].includes(b.type))continue;
  const top=(b.parts||[{u:0,v:0,w:b.w,d:b.d,h:b.h}]).reduce((a,p)=>p.h>a.h?p:a);
  if(top.w<3.4||top.d<3.4)continue;
  const s1=stable(b.x*.37,b.z*.53),s2=stable(b.z*.29,b.x*.61),s3=stable(b.x*.17+3,b.z*.23),rot=b.rot||0,c=Math.cos(rot),s=Math.sin(rot);
  const at=(u,v)=>[b.x+(top.u+u)*c+(top.v+v)*s,b.z-(top.u+u)*s+(top.v+v)*c];
  const key=Math.floor(b.x/TILE)+','+Math.floor(b.z/TILE);
  if(!roofTiles.has(key))roofTiles.set(key,{cx:(Math.floor(b.x/TILE)+.5)*TILE,cz:(Math.floor(b.z/TILE)+.5)*TILE,tank:[],dish:[],frame:[],cloth:[],group:null});
  const tile=roofTiles.get(key),y=top.h+.04;
  if(s1<.58){const [x,z]=at((top.w/2-1.4)*(s2<.5?1:-1),-(top.d/2-1.4));tile.tank.push([x,y,z,rot+s3*3,1,tanks[Math.floor(s3*tanks.length)]]);}
  if(s2<.3){const [x,z]=at(-(top.w/2-.85)*(s2<.5?1:-1)*(s1<.58?1:-1),-(top.d/2-.85));tile.dish.push([x,y,z,Math.PI+(s1-.5)*.8,1,dishes[Math.floor(s1*dishes.length)]]);}
  if(b.type!=='shop'&&s3<.38&&top.d>5&&top.w>4.2){
   const v=top.d*.18,span=Math.min(1,(top.w-1.2)/3.3),[x,z]=at(0,v);tile.frame.push([x,y,z,rot,span,'#6f6b63']);
   const n=2+Math.floor(s1*4);for(let i=0;i<n;i++){const u=(-1.2+i*2.4/Math.max(1,n-1))*span,[cx,cz]=at(u,v);tile.cloth.push([cx,y+1.77,cz,rot,.85+.4*hash(i,s2*97),cloths[Math.floor(hash(i,s1*131)*cloths.length)]]);}
  }
 }
 const dummy=new T.Object3D(),color=new T.Color();
 function instanced(geometry,material,list,parent){
  if(!list.length)return;const mesh=new T.InstancedMesh(geometry,material,list.length);
  list.forEach(([x,y,z,yaw,scale,hex],i)=>{dummy.position.set(x,y,z);dummy.rotation.set(0,yaw,0);dummy.scale.set(scale,1,1);if(geometry!==frameGeometry&&geometry!==clothGeometry)dummy.scale.setScalar(scale);dummy.updateMatrix();mesh.setMatrixAt(i,dummy.matrix);mesh.setColorAt(i,color.set(hex));});
  mesh.instanceMatrix.needsUpdate=true;mesh.instanceColor.needsUpdate=true;mesh.computeBoundingSphere();mesh.receiveShadow=true;parent.add(mesh);
 }
 function buildRoofTile(tile){
  tile.group=new T.Group();
  instanced(tankGeometry,fixtureMat,tile.tank,tile.group);instanced(dishGeometry,fixtureMat,tile.dish,tile.group);
  instanced(frameGeometry,fixtureMat,tile.frame,tile.group);instanced(clothGeometry,clothMat,tile.cloth,tile.group);
  root.add(tile.group);
 }

 // 6. Bazaar lanes: festive bunting on bamboo poles plus the tangle of overhead service wires.
 const buntTiles=new Map();
 if(authored){
  const market=new Set();for(const b of footprints)if(b.type==='bazaar')market.add(Math.floor(b.x/40)+','+Math.floor(b.z/40));
  const near=(x,z)=>{const i=Math.floor(x/40),j=Math.floor(z/40);let n=0;for(let a=-1;a<=1;a++)for(let b=-1;b<=1;b++)if(market.has((i+a)+','+(j+b)))n++;return n>=3;};
  const flagColors=['#d8344f','#f2b01e','#2d9a68','#2e66c4','#f06a2a','#9b4bc0','#f4ead2'].map(h=>new T.Color(h));
  let spans=0;
  for(const r of roads){
   if(r.major||r.bridge||r.y1||r.y2||r.w>12||!(r.len>16)||spans>520)continue;
   const dx=(r.x2-r.x1)/r.len,dz=(r.z2-r.z1)/r.len,nx=dz,nz=-dx;
   for(let t=9;t<r.len-6;t+=17){
    const mx=r.x1+dx*t,mz=r.z1+dz*t;if(!near(mx,mz)||stable(mx*.13,mz*.17)>.72)continue;spans++;
    const key=Math.floor(mx/TILE)+','+Math.floor(mz/TILE);
    if(!buntTiles.has(key))buntTiles.set(key,{cx:(Math.floor(mx/TILE)+.5)*TILE,cz:(Math.floor(mz/TILE)+.5)*TILE,pos:[],col:[],sway:[],lines:[],poles:[],group:null});
    const tile=buntTiles.get(key),half=r.w/2+1.25,top=5.6+stable(mx,mz)*.5,sag=.55+.3*stable(mz,mx);
    const at=(f,drop)=>{const o=-half+2*half*f;return [mx+nx*o,top-drop*sag*4*f*(1-f),mz+nz*o];};
    tile.poles.push([mx+nx*half,0,mz+nz*half,0,top+.25,'#b48a52'],[mx-nx*half,0,mz-nz*half,0,top+.25,'#b48a52']);
    const steps=10;for(let i=0;i<steps;i++){tile.lines.push(...at(i/steps,1),...at((i+1)/steps,1));for(const [lift,drop] of [[.55,1.25],[1.05,.8]]){const a=at(i/steps,drop),b=at((i+1)/steps,drop);tile.lines.push(a[0],a[1]+lift,a[2],b[0],b[1]+lift,b[2]);}}
    const flags=Math.floor(2*half/.46);
    for(let i=0;i<flags;i++){
     const f0=(i+.1)/flags,f1=(i+.9)/flags,fm=(i+.5)/flags,a=at(f0,1),b=at(f1,1),m=at(fm,1),tip=[m[0],m[1]-.36,m[2]],k=flagColors[(i+spans)%flagColors.length];
     tile.pos.push(...a,...b,...tip);for(let v=0;v<3;v++)tile.col.push(k.r,k.g,k.b);tile.sway.push(0,0,1);
    }
   }
  }
 }
 const flagMat=windy(own(new T.MeshStandardMaterial({vertexColors:true,roughness:.9,side:T.DoubleSide})),'transformed.x+=sway*.13*sin(uTime*3.3+position.x*.8+position.z*.5);transformed.z+=sway*.13*cos(uTime*2.7+position.z*.9);transformed.y+=sway*.04*sin(uTime*4.1+position.x);','flags');
 const wireMat=own(new T.LineBasicMaterial({color:0x26231f,transparent:true,opacity:.75}));
 const poleGeometry=own(new T.CylinderGeometry(.06,.075,1,6));poleGeometry.translate(0,.5,0);
 const poleMat=own(new T.MeshStandardMaterial({roughness:.85}));
 function buildBuntTile(tile){
  tile.group=new T.Group();
  const g=own(new T.BufferGeometry());g.setAttribute('position',new T.Float32BufferAttribute(tile.pos,3));g.setAttribute('color',new T.Float32BufferAttribute(tile.col,3));g.setAttribute('sway',new T.Float32BufferAttribute(tile.sway,1));g.computeVertexNormals();
  tile.group.add(new T.Mesh(g,flagMat));
  const w=own(new T.BufferGeometry());w.setAttribute('position',new T.Float32BufferAttribute(tile.lines,3));tile.group.add(new T.LineSegments(w,wireMat));
  const poles=new T.InstancedMesh(poleGeometry,poleMat,tile.poles.length);
  tile.poles.forEach(([x,y,z,_,h,hex],i)=>{dummy.position.set(x,y,z);dummy.rotation.set(0,0,0);dummy.scale.set(1,h,1);dummy.updateMatrix();poles.setMatrixAt(i,dummy.matrix);poles.setColorAt(i,color.set(hex));});
  poles.computeBoundingSphere();tile.group.add(poles);root.add(tile.group);tile.pos=tile.col=tile.sway=tile.lines=null;
 }
 // Flags declare their 'sway' attribute through a small shader prefix.
 const flagCompile=flagMat.onBeforeCompile;flagMat.onBeforeCompile=sh=>{flagCompile(sh);sh.vertexShader=sh.vertexShader.replace('uniform float uTime;','uniform float uTime;\nattribute float sway;');};

 // V35 street furniture. Zebra crossings where pedestrians cross, planted medians on divided boulevards,
 // bus shelters at the bus stops and animated fountains in the larger parks. Data comes from activity.js.
 const box1=own(new T.BoxGeometry(1,1,1));box1.translate(0,.5,0);
 const furnitureMat=own(new T.MeshStandardMaterial({roughness:.82,metalness:.05}));
 const zebraTex=canvasTexture(32,4,(q)=>{q.clearRect(0,0,32,4);q.fillStyle='#f1ede2';q.fillRect(0,0,18,4);});zebraTex.wrapS=T.RepeatWrapping;zebraTex.anisotropy=4;
 const zebraGeo=own(new T.PlaneGeometry(1,1));zebraGeo.rotateX(-Math.PI/2);
 const zebraMat=own(new T.MeshStandardMaterial({map:zebraTex,transparent:true,alphaTest:.4,roughness:.7,polygonOffset:true,polygonOffsetFactor:-4,polygonOffsetUnits:-4}));
 // One stripe every 1.1 m, whatever the road width.
 zebraMat.onBeforeCompile=sh=>{sh.vertexShader=sh.vertexShader.replace('#include <uv_vertex>','#include <uv_vertex>\n#ifdef USE_INSTANCING\nvMapUv.x*=length(instanceMatrix[0].xyz)/1.1;\n#endif');};
 zebraMat.customProgramCacheKey=()=>'ambience-zebra';
 const detailTiles=new Map(),detailTile=(x,z)=>{const key=Math.floor(x/TILE)+','+Math.floor(z/TILE);if(!detailTiles.has(key))detailTiles.set(key,{cx:(Math.floor(x/TILE)+.5)*TILE,cz:(Math.floor(z/TILE)+.5)*TILE,zebra:[],boxes:[],shrubs:[],group:null});return detailTiles.get(key);};
 const shrubGeo=own(new T.SphereGeometry(1,8,5));shrubGeo.translate(0,.6,0);
 const shrubMat=own(new T.MeshStandardMaterial({roughness:.95}));
 const streetData=typeof activity!=='undefined'&&activity.ready?activity:null;
 if(authored&&streetData){
  for(const z of streetData.zebras)detailTile(z.x,z.z).zebra.push(z);
  const avoid=[...(typeof drawnJunctions!=='undefined'?drawnJunctions:[]).map(j=>[j.x,j.z,30]),...(typeof highStreet!=='undefined'&&highStreet?[[highStreet.roadCenter[0],highStreet.roadCenter[1],40]]:[])];
  for(const r of roads){
   if(!r.major||r.oneWay||r.w<22||r.bridge||r.y1||r.y2||r.kind==='underpass'||!(r.len>10))continue;
   const ends=[r.a,r.b].map(k=>((nodes.get(k)||[]).filter(e=>e.r!==r).length===1?0:18));
   const s0=ends[0],s1=r.len-ends[1];if(s1-s0<6)continue;
   const ux=(r.x2-r.x1)/r.len,uz=(r.z2-r.z1)/r.len,rot=Math.atan2(ux,uz);
   const mid=(s0+s1)/2,mx=r.x1+ux*mid,mz=r.z1+uz*mid;
   if(avoid.some(([x,z,d])=>Math.hypot(x-mx,z-mz)<d+(s1-s0)/2))continue;
   const tile=detailTile(mx,mz),len=s1-s0+.3;
   tile.boxes.push([mx,.1,mz,rot,1.05,.24,len,'#a7a294'],[mx,.12,mz,rot,.75,.25,len-.2,'#6f8a4e']);
   for(let s=s0+3;s<s1-2;s+=7)tile.shrubs.push([r.x1+ux*s,.3,r.z1+uz*s,0,.42+.12*stable(s,r.x1),'#4f7a3f']);
  }
  for(const st of streetData.stops){
   const tile=detailTile(st.x,st.z),c=Math.cos(st.rot),s=Math.sin(st.rot),at=(u,v)=>[st.x+u*c+v*s,st.z-u*s+v*c];
   const side=Math.sign((st.x-st.road.x1)*(st.road.z2-st.road.z1)/st.road.len-(st.z-st.road.z1)*(st.road.x2-st.road.x1)/st.road.len)||1;
   const back=at(.9*side,0),front=at(-.6*side,0);
   tile.boxes.push([st.x,0,st.z,st.rot,2.2,.16,6.2,'#cfc8b8']);
   tile.boxes.push([back[0],.16,back[1],st.rot,.08,2.3,5.4,'#9fc3c9']);
   tile.boxes.push([st.x,2.46,st.z,st.rot,2.2,.12,6.0,'#2d6f74']);
   for(const v of [-2.7,2.7])for(const u of [.9*side,-.8*side]){const p=at(u,v);tile.boxes.push([p[0],.16,p[1],st.rot,.09,2.32,.09,'#3b4547']);}
   const seat=at(.45*side,0);tile.boxes.push([seat[0],.55,seat[1],st.rot,.42,.08,3.2,'#8a6b48']);
   const pole=at(-.9*side,3.4);tile.boxes.push([pole[0],.16,pole[1],0,.07,2.7,.07,'#3b4547'],[pole[0],2.62,pole[1],st.rot,.06,.5,.5,'#06a3c4']);
   tile.boxes.push([front[0],2.32,front[1],st.rot,.04,.18,5.6,'#06a3c4']);
  }
 }
 const fountains=[];
 if(authored&&typeof parks!=='undefined'){
  for(const p of [...parks].sort((a,b)=>b.w*b.d-a.w*a.d)){
   if(fountains.length>=9||p.w<40||p.d<40)continue;
   for(const [dx,dz] of [[0,0],[.18,0],[-.18,0],[0,.18],[0,-.18]]){
    const x=p.x+dx*p.w,z=p.z+dz*p.d;
    if(fountains.some(f=>Math.hypot(f.x-x,f.z-z)<120))break;
    let clear=true;for(let a=0;a<8&&clear;a++)if(typeof occupiedSite==='function'&&occupiedSite(x+Math.cos(a)*3.6,z+Math.sin(a)*3.6))clear=false;
    if(clear&&!(typeof occupiedSite==='function'&&occupiedSite(x,z))){fountains.push({x,z});break;}
   }
  }
  for(const f of fountains){
   const tile=detailTile(f.x,f.z);
   tile.boxes.push([f.x,0,f.z,0,7.6,.32,7.6,'#d8cdb6']);
   for(let k=0;k<12;k++){const a=k/12*Math.PI*2;tile.boxes.push([f.x+Math.cos(a)*3.05,.3,f.z+Math.sin(a)*3.05,-a,.42,.42,1.65,'#c9bfa8']);}
   tile.boxes.push([f.x,.3,f.z,Math.PI/4,4.9,.12,4.9,'#4d8fa0'],[f.x,.3,f.z,0,4.9,.12,4.9,'#4d8fa0']);
   tile.boxes.push([f.x,.3,f.z,0,.55,1.35,.55,'#d2c7af'],[f.x,1.62,f.z,Math.PI/4,1.5,.14,1.5,'#cdbfa3']);
  }
 }
 function buildDetailTile(tile){
  tile.group=new T.Group();
  if(tile.zebra.length){const m=new T.InstancedMesh(zebraGeo,zebraMat,tile.zebra.length);tile.zebra.forEach((z,i)=>{dummy.position.set(z.x,.248,z.z);dummy.rotation.set(0,z.rot,0);dummy.scale.set(Math.max(4,z.w-1.2),1,3.2);dummy.updateMatrix();m.setMatrixAt(i,dummy.matrix);});m.computeBoundingSphere();m.receiveShadow=true;tile.group.add(m);}
  if(tile.boxes.length){const m=new T.InstancedMesh(box1,furnitureMat,tile.boxes.length);tile.boxes.forEach(([x,y,z,rot,w,h,d,hex],i)=>{dummy.position.set(x,y,z);dummy.rotation.set(0,rot,0);dummy.scale.set(w,h,d);dummy.updateMatrix();m.setMatrixAt(i,dummy.matrix);m.setColorAt(i,color.set(hex));});m.computeBoundingSphere();m.receiveShadow=true;m.castShadow=true;tile.group.add(m);}
  if(tile.shrubs.length){const m=new T.InstancedMesh(shrubGeo,shrubMat,tile.shrubs.length);tile.shrubs.forEach(([x,y,z,_,r,hex],i)=>{dummy.position.set(x,y-.25,z);dummy.rotation.set(0,i,0);dummy.scale.set(r,r*.85,r);dummy.updateMatrix();m.setMatrixAt(i,dummy.matrix);m.setColorAt(i,color.set(hex).offsetHSL(0,0,(stable(x,z)-.5)*.08));});m.computeBoundingSphere();m.receiveShadow=true;tile.group.add(m);}
  root.add(tile.group);
 }
 // Fountain jets: each droplet follows a ballistic arc computed on the GPU from its seed and the clock.
 let jets=null;
 if(fountains.length){
  const per=lowQuality()?120:260,pos=new Float32Array(fountains.length*per*3),seed=new Float32Array(fountains.length*per*3);
  fountains.forEach((f,k)=>{for(let i=0;i<per;i++){const o=(k*per+i)*3,ring=i%3!==0;pos[o]=f.x;pos[o+1]=ring?.55:1.75;pos[o+2]=f.z;seed[o]=ring?(Math.floor(i/3)%8)/8*Math.PI*2+hash(i,k)*.12:hash(i,k+3)*Math.PI*2;seed[o+1]=ring?1:0;seed[o+2]=hash(k,i);}});
  const g=own(new T.BufferGeometry());g.setAttribute('position',new T.BufferAttribute(pos,3));g.setAttribute('seed',new T.BufferAttribute(seed,3));
  const mat=own(new T.PointsMaterial({color:0xdff3f7,size:.16,transparent:true,opacity:.8,depthWrite:false}));
  mat.onBeforeCompile=sh=>{sh.uniforms.uTime=uTime;sh.vertexShader=sh.vertexShader.replace('#include <common>','#include <common>\nuniform float uTime;attribute vec3 seed;').replace('#include <begin_vertex>','#include <begin_vertex>\nfloat life=fract(uTime*.55+seed.z);float t=life*(seed.y>.5?1.05:1.25);vec3 vel=seed.y>.5?vec3(cos(seed.x)*1.6,3.9,sin(seed.x)*1.6):vec3(cos(seed.x)*.35,6.2,sin(seed.x)*.35);transformed+=vel*t+vec3(0.,-4.9*t*t,0.);transformed.y=max(transformed.y,.42);');};
  mat.customProgramCacheKey=()=>'ambience-fountain';
  jets=new T.Points(g,mat);jets.frustumCulled=false;root.add(jets);
 }

 // 7. Sky life: cheel (black kites) riding thermals, pigeon flocks over the heritage precinct and paper kites.
 const wingGeometry=(span,body)=>{const s=span/2,g=new T.BufferGeometry();g.setAttribute('position',new T.Float32BufferAttribute([0,0,body,-s,0,-body*.4,0,0,-body,  0,0,body,0,0,-body,s,0,-body*.4,  0,0,-body*.7,-body*.5,0,-body*1.7,body*.5,0,-body*1.7],3));g.computeVertexNormals();return own(g);};
 const flap=(rate,amp)=>'vec3 bo=instanceMatrix[3].xyz;float ph=fract(sin(dot(bo.xz,vec2(12.9,78.2)))*437.5)*6.283;float glide=smoothstep(-.2,.7,sin(uTime*.31+ph*1.9));transformed.y+=abs(position.x)*sin(uTime*'+rate+'+ph)*'+amp+'*(1.-glide*.85);';
 const cheelMat=windy(own(new T.MeshBasicMaterial({color:0x3a2f27,side:T.DoubleSide})),flap('7.5','.45'),'cheel');
 const pigeonMat=windy(own(new T.MeshBasicMaterial({color:0x6a7079,side:T.DoubleSide})),flap('17.','.6'),'pigeon');
 const thermals=[],flocks=[],kites=[];
 if(authored){
  const centres=[[-805,-650],[480,-210],[-1300,-1500],[1300,700],[-200,900],[900,-1300],[-1900,300]].map(([x,z])=>P(x,z));
  if(newPlaces.minar)centres.push(newPlaces.minar);
  centres.forEach((c,k)=>{for(let i=0;i<6;i++)thermals.push({x:c[0]+(hash(i,k)-.5)*60,z:c[1]+(hash(k,i)-.5)*60,r:28+hash(i,k+9)*55,y:60+hash(i,k+19)*90,w:(.12+hash(i,k+29)*.12)*(hash(k,3)>.5?1:-1),p:hash(i,k+39)*6.283});});
  for(const id of ['mosquecourt','fortcourt','minar']){const c=newPlaces[id];if(c)flocks.push({x:c[0],z:c[1],n:26,seed:flocks.length*7+3});}
  const homes=footprints.filter(b=>b.h&&b.h<15&&(b.type==='old'||b.type==='home'));
  const kiteCentres=[P(-805,-650),P(-541,104),newPlaces.charpai,P(-1300,-1500),P(-200,900),P(1300,700)].filter(Boolean);
  const palette=[['#e0245e','#f6d23a'],['#1fa36b','#f4f0e4'],['#f08a24','#3157c4'],['#7b3fbf','#f6d23a'],['#d62f2f','#f4f0e4'],['#18a3b5','#e0245e'],['#f6d23a','#1fa36b'],['#2a2f8f','#f08a24']];
  kiteCentres.forEach((c,k)=>{
   const pool=homes.filter(b=>Math.abs(b.x-c[0])<380&&Math.abs(b.z-c[1])<380).sort((a,b)=>stable(a.x,a.z)-stable(b.x,b.z)).slice(0,9);
   pool.forEach((b,i)=>{const L=36+hash(i,k)*34,e=.55+hash(k,i)*.32,yaw=-.75+(hash(i+3,k)-.5)*.9,pal=palette[(i+k*3)%palette.length];kites.push({ax:b.x,ay:b.h+1.6,az:b.z,L,e,yaw,p:hash(i,k+50)*6.283,a:pal[0],b:pal[1]});});
  });
 }
 const cheels=thermals.length?new T.InstancedMesh(wingGeometry(1.55,.3),cheelMat,thermals.length):null;
 const pigeonCount=flocks.reduce((n,f)=>n+f.n,0),pigeons=pigeonCount?new T.InstancedMesh(wingGeometry(.62,.14),pigeonMat,pigeonCount):null;
 for(const m of [cheels,pigeons])if(m){m.frustumCulled=false;m.instanceMatrix.setUsage(T.DynamicDrawUsage);root.add(m);}
 const kiteBody=own(new T.BufferGeometry());kiteBody.setAttribute('position',new T.Float32BufferAttribute([0,.55,0,-.42,.06,0,0,-.42,0,  0,.55,0,0,-.42,0,.42,.06,0,  0,-.42,0,-.13,-.72,0,.13,-.72,0],3));kiteBody.computeVertexNormals();
 const kiteHalf=own(new T.BufferGeometry());kiteHalf.setAttribute('position',new T.Float32BufferAttribute([0,.55,.004,-.42,.06,.004,0,-.42,.004,  0,.55,-.004,0,-.42,-.004,-.42,.06,-.004],3));kiteHalf.computeVertexNormals();
 const kiteMat=own(new T.MeshBasicMaterial({side:T.DoubleSide})),kiteMat2=own(new T.MeshBasicMaterial({side:T.DoubleSide}));
 let kiteA=null,kiteB=null,strings=null;
 if(kites.length){
  kiteA=new T.InstancedMesh(kiteBody,kiteMat,kites.length);kiteB=new T.InstancedMesh(kiteHalf,kiteMat2,kites.length);
  kites.forEach((k,i)=>{kiteA.setColorAt(i,color.set(k.a));kiteB.setColorAt(i,color.set(k.b));});
  for(const m of [kiteA,kiteB]){m.frustumCulled=false;m.instanceMatrix.setUsage(T.DynamicDrawUsage);root.add(m);}
  const sg=own(new T.BufferGeometry());sg.setAttribute('position',new T.BufferAttribute(new Float32Array(kites.length*8*6),3).setUsage(T.DynamicDrawUsage));
  strings=new T.LineSegments(sg,own(new T.LineBasicMaterial({color:0x2d2925,transparent:true,opacity:.42})));strings.frustumCulled=false;root.add(strings);
 }

 // 8. Dust motes drifting through low sun at street level.
 const MOTES=320,motePos=new Float32Array(MOTES*3),moteSeed=Array.from({length:MOTES},(_,i)=>[hash(i,61),hash(i,62),hash(i,63),hash(i,64)]);
 const moteGeometry=own(new T.BufferGeometry());moteGeometry.setAttribute('position',new T.BufferAttribute(motePos,3).setUsage(T.DynamicDrawUsage));
 const moteMat=own(new T.PointsMaterial({map:radial(32,[[0,'rgba(255,240,210,1)'],[.4,'rgba(255,230,190,.35)'],[1,'rgba(255,220,180,0)']]),size:.09,transparent:true,depthWrite:false,blending:T.AdditiveBlending,color:0xffe2b8}));
 const motes=new T.Points(moteGeometry,moteMat);motes.frustumCulled=false;root.add(motes);

 const sunDir=new T.Vector3(),tmp=new T.Vector3(),anchor=new T.Vector3(),q=new T.Quaternion();
 function placeBird(mesh,i,x,y,z,heading,bank,scale=1){dummy.position.set(x,y,z);dummy.rotation.set(0,heading,bank,'YXZ');dummy.scale.setScalar(scale);dummy.updateMatrix();mesh.setMatrixAt(i,dummy.matrix);}

 const api={root,tiles:{roofTiles,buntTiles,detailTiles},fountains,stats(){const sum=(m,k)=>[...m.values()].reduce((n,t)=>n+(t[k]?t[k].length:0),0);return {roofTiles:roofTiles.size,builtRoofTiles:[...roofTiles.values()].filter(t=>t.group).length,tanks:sum(roofTiles,'tank'),dishes:sum(roofTiles,'dish'),laundry:sum(roofTiles,'frame'),buntingTiles:buntTiles.size,builtBuntingTiles:[...buntTiles.values()].filter(t=>t.group).length,kites:kites.length,cheels:thermals.length,pigeons:pigeonCount};},dispose(){
  root.traverse(o=>{if(o.isInstancedMesh)o.dispose();if(o.geometry)o.geometry.dispose();});
  for(const x of owned)x.dispose?.();scene.remove(root);if(window.__cityAmbience===api)delete window.__cityAmbience;
 },update(focus){
  const t=climateState.mode==='off'?0:env.clock,alive=climateState.mode!=='off',w=climateState.weather,dark=air.dark,day=1-dark;
  uTime.value=t;const eyeY=camera.position.y;
  // Sky bodies follow the camera so they stay at a constant apparent size.
  sunDir.set(...norm(air.direction));
  sunSprite.position.copy(camera.position).addScaledVector(sunDir,7000);
  sunSprite.visible=sunDir.y>-.04&&dark<.9;
  sunMat.color.set(air.sun);sunMat.opacity=Math.min(1,air.direct/2.1)*(1-.82*w.cloud)*(1-.6*w.mix)*smooth(-.04,.08,sunDir.y);
  tmp.set(-sunDir.x,Math.max(.32,Math.abs(sunDir.y)*.8),-sunDir.z).normalize();
  moonSprite.position.copy(camera.position).addScaledVector(tmp,7000);moonSprite.visible=dark>.35;moonMat.opacity=smooth(.35,.8,dark)*(1-.75*w.cloud);
  stars.position.copy(camera.position);stars.visible=dark>.45;starMat.opacity=smooth(.45,.92,dark)*(1-.9*w.cloud)*(1-.7*w.mix);
  const far=Math.min(8600,scene.fog.far*.97),R=Math.max(1200,far);
  haze.position.set(camera.position.x,-R*.012,camera.position.z);haze.scale.set(R,R*.075,R);hazeMat.color.set(scene.fog.color);
  fill.position.set(focus[0]-sunDir.x*500,focus[1]+240,focus[2]-sunDir.z*500);fill.target.position.set(focus[0],focus[1],focus[2]);
  fill.color.copy(dayFill).lerp(nightFill,dark);fill.intensity=.17*Math.min(3.4,air.direct)*day+.12*dark;
  if(kerbs)kerbs.visible=eyeY<1100;
  if(jets)jets.visible=climateState.mode!=='off'&&eyeY<700;
  // Rooftop and bazaar detail stream in near the camera within a 4 ms budget per frame.
  const reach=(lowQuality()?380:env.quality==='medium'?560:720)*(graphics.reach||1),cx=camera.position.x,cz=camera.position.z,budget=performance.now()+4;
  for(const tiles of [roofTiles,buntTiles,detailTiles])for(const tile of tiles.values()){
   const near=eyeY<reach*1.3&&Math.hypot(tile.cx-cx,tile.cz-cz)<reach+TILE*.71;
   if(near&&!tile.group&&performance.now()<budget){(tiles===roofTiles?buildRoofTile:tiles===buntTiles?buildBuntTile:buildDetailTile)(tile);}
   if(tile.group)tile.group.visible=near;
  }
  // Birds rest at night and in heavy rain. Decorative time drives their pose, so Fixed replay freezes them.
  const flying=alive&&dark<.62;
  if(cheels){cheels.visible=flying&&w.rain<.6;if(cheels.visible){thermals.forEach((b,i)=>{const a=b.p+t*b.w,lift=Math.sin(t*.07+b.p)*12;placeBird(cheels,i,b.x+Math.cos(a)*b.r,b.y+lift,b.z+Math.sin(a)*b.r,-a+(b.w>0?0:Math.PI),-.32*Math.sign(b.w));});cheels.instanceMatrix.needsUpdate=true;}}
  if(pigeons){pigeons.visible=flying&&w.rain<.3;if(pigeons.visible){let i=0;for(const f of flocks){const phase=t*.21+f.seed,cx=f.x+Math.cos(phase)*70+Math.sin(phase*2.3)*18,cz=f.z+Math.sin(phase*1.3)*55,cy=26+Math.sin(phase*1.7)*9,heading=Math.atan2(-Math.sin(phase)*70+Math.cos(phase*2.3)*41,Math.cos(phase*1.3)*71.5);
   for(let k=0;k<f.n;k++){const o=hash(k,f.seed),p=hash(f.seed,k),r=hash(k+5,f.seed);placeBird(pigeons,i++,cx+(o-.5)*14+Math.sin(t*.9+k)*1.5,cy+(p-.5)*5+Math.sin(t*1.3+k*2)*.8,cz+(r-.5)*14,heading+(o-.5)*.3,.25*Math.sin(phase*3));}}
   pigeons.instanceMatrix.needsUpdate=true;}}
  if(kiteA){const show=alive&&dark<.45&&w.rain<.25&&eyeY<1500;kiteA.visible=kiteB.visible=strings.visible=show;
   if(show){const light=.45+.55*day*(1-.35*w.mix);kiteMat.color.setScalar(light);kiteMat2.color.setScalar(light);
    const arr=strings.geometry.attributes.position.array,gust=1+.6*w.wind;
    kites.forEach((k,i)=>{
     const sway=Math.sin(t*.55*gust+k.p)*5,bob=Math.sin(t*.9*gust+k.p*2)*2.4,yaw=k.yaw+Math.sin(t*.13+k.p)*.18,h=Math.cos(k.e)*k.L;
     const x=k.ax+Math.sin(yaw)*h+Math.cos(yaw)*sway,y=k.ay+Math.sin(k.e)*k.L+bob,z=k.az+Math.cos(yaw)*h-Math.sin(yaw)*sway;
     dummy.position.set(x,y,z);anchor.set(k.ax,k.ay,k.az);dummy.up.set(0,1,0);dummy.lookAt(anchor);dummy.rotateX(-.35);dummy.rotateZ(Math.sin(t*1.7*gust+k.p*3)*.4);dummy.scale.setScalar(1.7);dummy.updateMatrix();
     kiteA.setMatrixAt(i,dummy.matrix);kiteB.setMatrixAt(i,dummy.matrix);
     for(let s=0;s<8;s++){const f0=s/8,f1=(s+1)/8,sag=L=>(k.L*.07)*4*L*(1-L);
      const o=(i*8+s)*6;arr[o]=k.ax+(x-k.ax)*f0;arr[o+1]=k.ay+(y-k.ay)*f0-sag(f0);arr[o+2]=k.az+(z-k.az)*f0;arr[o+3]=k.ax+(x-k.ax)*f1;arr[o+4]=k.ay+(y-k.ay)*f1-sag(f1);arr[o+5]=k.az+(z-k.az)*f1;}
    });
    kiteA.instanceMatrix.needsUpdate=kiteB.instanceMatrix.needsUpdate=true;strings.geometry.attributes.position.needsUpdate=true;}}
  // Motes wrap inside a 36 m box around the walker and catch the low sun.
  const golden=Math.max(smooth(5.4,7.2,climateState.hour)*(1-smooth(7.2,10,climateState.hour)),smooth(15.5,17.6,climateState.hour)*(1-smooth(18.4,19.2,climateState.hour)));
  motes.visible=alive&&cam.street&&!lowQuality()&&day>.3&&w.rain<.1;
  if(motes.visible){moteMat.opacity=(.18+.55*golden+.25*w.mix)*day;const B=36,ox=camera.position.x,oy=camera.position.y,oz=camera.position.z;
   for(let i=0;i<MOTES;i++){const [a,b,c,d]=moteSeed[i],x=a*B+t*(.25+d*.3)*(.5+w.wind),y=b*9+Math.sin(t*.4+d*6)*.6,z=c*B+Math.sin(t*.23+a*9)*1.2;
    motePos[i*3]=ox-B/2+(((x-ox)%B)+B)%B;motePos[i*3+1]=Math.max(.2,oy-2+y);motePos[i*3+2]=oz-B/2+(((z-oz)%B)+B)%B;}
   moteGeometry.attributes.position.needsUpdate=true;}
 }};
 window.__cityAmbience=api;return api;
}
