// Normalised profiles are shared by the instanced renderer. Local +Z faces forward.
const figureProfiles={
 head:[[-.50,.15,.22,.02],[-.43,.31,.37,.08],[-.24,.44,.45,.02],[.02,.49,.49,0],[.23,.46,.47,-.02],[.40,.38,.41,-.04],[.50,.12,.21,-.03]],
 tunic:[[-.5,.49,.43,0],[-.45,.50,.48,0],[-.12,.41,.43,0],[.12,.42,.48,0],[.35,.5,.5,0],[.43,.48,.43,0],[.50,.22,.33,0]],
 limb:[[-.50,.22,.24,0],[-.42,.37,.39,0],[-.16,.44,.45,0],[.17,.50,.5,0],[.39,.43,.43,0],[.5,.23,.25,0]],
 oval:[[-.5,.02,.02,0],[-.42,.26,.27,0],[-.22,.44,.45,0],[0,.5,.5,0],[.22,.44,.45,0],[.42,.26,.27,0],[.5,.02,.02,0]]
};
const motorProfiles={
 saloon:[[-.50,.34,-.26,.18],[-.46,.46,-.40,.32],[-.40,.49,-.42,.38],[-.37,.49,-.05,.42],[-.345,.496,.11,.44],[-.31,.50,.16,.46],[-.275,.50,.11,.47],[-.25,.50,-.05,.49],[-.22,.5,-.46,.5],[.21,.5,-.46,.48],[.245,.50,-.05,.46],[.275,.50,.12,.44],[.305,.50,.16,.43],[.335,.50,.12,.42],[.362,.49,-.05,.41],[.39,.48,-.42,.39],[.46,.44,-.38,.30],[.50,.36,-.22,.18]],
 hull:[[-.50,.34,-.28,.19],[-.46,.47,-.43,.34],[-.34,.50,-.49,.42],[.16,.50,-.5,.50],[.40,.475,-.43,.36],[.50,.36,-.26,.17]],
 cabin:[[-.50,.46,-.5,-.39],[-.33,.45,-.5,.26],[-.19,.42,-.5,.48],[.14,.415,-.5,.50],[.26,.43,-.5,.32],[.50,.49,-.5,-.43]],
 tallCab:[[-.5,.47,-.5,.30],[-.43,.47,-.5,.47],[-.32,.44,-.5,.5],[.15,.44,-.5,.5],[.3,.45,-.5,.34],[.5,.48,-.5,-.35]],
 coach:[[-.50,.41,-.43,.36],[-.46,.49,-.5,.48],[-.32,.50,-.5,.50],[.35,.50,-.5,.50],[.46,.49,-.5,.46],[.5,.43,-.43,.32]]
};
function streetGeometry(T,key){
 if(key==='charpaiWeave'){
  const g=new T.PlaneGeometry(1,1,16,10);g.rotateX(-Math.PI/2);
  const p=g.attributes.position;
  for(let i=0;i<p.count;i++)p.setY(i,-.9*(1-4*p.getX(i)**2)*(1-4*p.getZ(i)**2));
  g.computeVertexNormals();return g;
 }
 if(key==='windscreen')return new T.BoxGeometry(1,1,1);
 if(key==='shadow'){const p=new T.PlaneGeometry(1,1);p.rotateX(-Math.PI/2);return p;}
 const portrait=key.startsWith('face'),fig=portrait?figureProfiles.head:figureProfiles[key],motor=motorProfiles[key];
 const points=[],indices=[];
 if(fig||motor){
  const rows=fig||motor,n=fig?16:8;
  for(const [axis,a,b,c] of rows){
   for(let i=0;i<n;i++){
    if(fig){const angle=i/n*Math.PI*2;points.push(Math.sin(angle)*a,axis,Math.cos(angle)*b+c);}
    else{
     const cross=[[-a,b+.09],[-a*.88,b],[a*.88,b],[a,b+.09],[a,c-.10],[a*.84,c],[-a*.84,c],[-a,c-.10]];
     points.push(cross[i][0],cross[i][1],axis);
    }
   }
  }
  for(let j=0;j<rows.length-1;j++)for(let i=0;i<n;i++){
   const a=j*n+i,b=j*n+(i+1)%n;
   indices.push(a,b,b+n,a,b+n,a+n);
  }
  for(let i=1;i<n-1;i++){indices.push(0,i+1,i);const k=(rows.length-1)*n;indices.push(k,k+i,k+i+1);}
  const geo=new T.BufferGeometry();geo.setAttribute('position',new T.Float32BufferAttribute(points,3));geo.setIndex(indices);geo.computeVertexNormals();
  if(portrait){
   const uv=[],tile=Number(key.slice(4));
   for(let j=0;j<points.length;j+=3){
    const [x,y,z]=points.slice(j,j+3),u=Math.max(.012,Math.min(.988,.5+x*1.04)),v=Math.max(.012,Math.min(.988,.49-y*1.19));
    uv.push((tile%2+u)/2,(Math.floor(tile/2)+v)/2,Math.max(0,Math.min(1,(z-.12)*4.3)));
   }
   geo.setAttribute('portraitUV',new T.Float32BufferAttribute(uv,3));
  }
  return geo;
 }
 if(key==='rim'||key==='tire'){
  const geo=new T.CylinderGeometry(.5,.5,1,key==='rim'?12:16);geo.rotateZ(Math.PI/2);return geo;
 }
 return null;
}
function modelFrame(out,x,y,z,heading,scale=1){
 const c=Math.cos(heading),s=Math.sin(heading);
 return (u,v,f,w,h,d,col,profile,pitch=0)=>{
  out.push({k:'b',x:x+(u*c+f*s)*scale,y:y+v*scale,z:z+(f*c-u*s)*scale,w:w*scale,h:h*scale,d:d*scale,col,profile,rot:heading,pitch});
 };
}
function drawCitizen(out,x,y,z,rot,role,t,index,override){
 const i=Math.abs(index)|0,child=role==='child',sit=role==='seated',rider=role==='rider';
 // Riders match their vehicle; seated passengers and stall vendors keep life size to fit benches and stalls.
 const display=rider?(typeof vehicleScale==='number'?vehicleScale:1):sit||role==='passenger'||role==='vendor'?1:(typeof peopleScale==='number'?peopleScale:1);
 const scale=(child?.66:role==='elder'?.94:1)*(.96+.015*(i%6))*display;
 const put=modelFrame(out,x,y,z,rot,scale);
 const skin=['#b17c59','#946547','#bc8866','#a77555','#c39372'][i%5],hair=['#352d27','#42352c','#39302c'][i%3];
 const cloth=override||({builder:'#bb975f',student:'#d4cfb8',vendor:'#a6a48e',runner:'#567a77',elder:'#c0b6a2'})[role]||
 ['#70878c','#997168','#c3b69c','#75816c','#77758e','#ba926f'][i%6];
 const pants=['#5e6868','#817669','#575f62','#8d877b'][i%4],shoe='#493d33';
 const stride=t&& !sit&&!rider?Math.sin(t):0,drop=sit||rider?.31:0;
 const bob=Math.abs(stride)*.022-drop;
 const part=(u,v,f,w,h,d,color,shape,pitch=0)=>put(u,v+bob,f,w,h,d,color,shape,pitch);
 const link=(u,Y,Z,y2,z2,w,d,color)=>{
  const dy=Y-y2,dz=Z-z2;
  part(u,(Y+y2)/2,(Z+z2)/2,w,Math.hypot(dy,dz)+.035,d,color,'limb',Math.atan2(dz,dy));
 };
 for(const side of [-1,1]){
  const step=stride*side;
  const kneeY=sit||rider?.88:.51+.035*Math.max(0,step);
  const kneeZ=sit||rider?.37:.035+step*.15;
  const ankleY=sit||rider?.41:.13+.085*Math.max(0,-step);
  const ankleZ=sit||rider?.31:step*.28;
  link(side*.105,.90,0,kneeY,kneeZ,.20,.21,pants);
  link(side*.105,kneeY,kneeZ,ankleY,ankleZ,.15,.16,pants);
  part(side*.105,ankleY-.044,ankleZ+.055,.143,.13,.275,shoe,'oval');
 }
 const long=role!=='runner'&&role!=='student'&&role!=='builder'&&!rider;
 part(0,long?1.055:1.15,0,.445,long?.79:.60,.29,cloth,'tunic');
 part(0,1.43,.01,.126,.13,.12,skin,'oval');
 part(0,1.60,.014,.225,.295,.223,skin,child?'head':'face'+(role==='elder'?2:i%4));
 part(0,1.709,-.011,.229,.123,.225,role==='builder'?'#d8a24a':hair,'oval');
 if(role!=='builder'){
  part(0,1.645,-.062,.223,.195,.132,hair,'head');
  if(!child&&(i%4===1||i%4===3))part(0,1.58,-.115,.149,.15,.13,hair,'oval');
 }
 part(0,1.598,.122,.048,.064,.051,skin,'oval');
 for(const side of [-1,1]){
  part(side*.108,1.60,.002,.035,.069,.04,skin,'oval');
  if(child)part(side*.044,1.63,.112,.032,.011,.012,'#4d362b','oval');
  const elbowZ=rider?.13:-stride*side*.09;
  const handZ=rider?.35:elbowZ+.05-stride*side*.09;
  link(side*.223,1.355,0,1.10,elbowZ,.145,.15,cloth);
  link(side*.237,1.10,elbowZ,rider?1.13:.89,handZ,.106,.11,long?cloth:skin);
  part(side*.237,rider?1.12:.85,handZ,.085,.13,.085,skin,'oval');
 }
 if(long){
  for(const side of [-1,1])part(side*.050,1.408,.097,.065,.067,.042,cloth,'limb',side*.10);
  part(0,1.29,.143,.029,.20,.018,'#9e927c');
  for(let j=0;j<3;j++)part(0,1.345-j*.056,.156,.013,.013,.009,'#6c6053','oval');
 }
 if(!sit&&!rider&&role!=='runner'&&i%3===0)part(-.1,1.26,.123,.086,.065,.015,cloth);
 if(role==='shopper'||role==='delivery')part(.25,.66,.07,.20,.25,.15,'#aa8152','tunic');
 if(role==='elder')part(.27,.46,.14,.037,.82,.038,'#735d43');
 if(role==='student')part(0,1.17,-.175,.31,.37,.17,'#596269','tunic');
 if((i%5===2)&&!rider&&!child&&role!=='builder'){
  part(0,1.65,-.057,.25,.30,.20,cloth,'head');
  part(-.155,1.23,-.045,.13,.54,.20,cloth,'limb',-.12);
 }
}
function drawStreetVehicle(out,v,x,y,z,heading,detail=true){
 const night=typeof air!=='undefined'&&!!air&&air.dark>.35;
 const S=typeof vehicleScale=='number'?vehicleScale:1,put=modelFrame(out,x,y,z,heading,S),kind=v.kind,model=v.model;
 const taxi=model==='city taxi',passengerTrike=model==='motorcycle rickshaw';
 const fire=model==='fire engine',medical=model==='ambulance',police=model==='police';
 const car=kind==='car',bus=kind==='bus',truck=kind==='truck',van=kind==='van',auto=kind==='rickshaw',bike=kind==='bike';
 const d=(typeof baseLengths!=='undefined'?baseLengths:bodyLengths)[kind],w=bus?2.55:truck?2.43:van?2.02:auto?1.43:bike?.61:model==='SUV'?1.86:1.74;
 const paint=taxi?'#cfb656':fire?'#a84836':medical?'#e0ddcf':police?'#d8dbd4':auto?'#367550':bus?'#527e71':v.color||'#89948e';
 put(0,.244,0,w*1.26,.012,d*1.08,'#ffffff','shadow');
 const metal='#b7b8ae',rubber='#292c2b',glass='#47606a',brass='#ccae65',light='#e8dbaf';
 const wheel=(u,f,r)=>{
  put(u,r+.07,f,bike?.13:.22,r*2,r*2,rubber,'tire');
  if(detail){const side=u===0?1:Math.sign(u);
   put(u+side*(bike?.06:.10),r+.07,f,.040,r*1.18,r*1.18,'#a6a7a2','rim');
   put(u+side*(bike?.075:.12),r+.07,f,.035,r*.82,r*.82,'#4c5250','rim');
   for(let j=0;j<(car?5:3);j++){
    const angle=j*Math.PI/(car?5:3);
    put(u+side*(bike?.083:.14),r+.07,f,.023,r*.98,.035,metal,undefined,angle);
   }
   put(u+side*(bike?.085:.15),r+.07,f,.025,r*.28,r*.28,metal,'rim');
  }
 };
 if(car){
  const tall=model==='SUV',hatch=model==='hatchback',belt=tall?1.04:.91;
  put(0,.66,0,w,tall?.80:.68,d,paint,'saloon');
  put(0,.52,0,w*.80,.29,d*.85,'#343a39','coach');
  put(0,.51,d*.455,w*.89,.19,d*.081,paint,'coach');
  put(0,.49,-d*.454,w*.88,.20,d*.083,paint,'coach');
  put(0,belt+.28,hatch||tall?-.22:-.08,w*.91,tall?.76:.65,d*(hatch||tall?.69:.60),glass,hatch||tall?'tallCab':'cabin');
  put(0,belt+(tall?.64:.585),-.16,w*.75,.09,d*(hatch||tall?.36:.23),paint,'hull');
  if(taxi){put(0,belt+.69,-.17,.43,.16,.22,'#ead6a4','coach');put(0,belt+.69,-.045,.28,.065,.018,'#494c44');}
  for(const side of [-1,1]){
   put(side*w*.442,belt+.26,-.08,.06,.50,.085,'#343c3d');
   put(side*w*.51,belt+.20,d*.16,.19,.12,.24,paint,'oval');
   wheel(side*w*.46,d*.305,.315);wheel(side*w*.46,-d*.305,.315);
   if(detail){
    for(const f of [-.22,.15])put(side*w*.491,belt-.10,f*d,.032,.038,.17,metal);
    put(side*w*.480,.53,0,.037,.045,d*.44,'#626766');
    put(side*w*.411,.75,d*.452,.20,.095,.13,light,'coach');
   }
  }
 }else if(bike||auto){
  const rear=-d*.30,front=d*.34,r=bike?.29:.28;
  wheel(0,front,r);
  if(bike)wheel(0,rear,r);else for(const side of [-1,1])wheel(side*w*.43,rear,r);
  put(0,.50,-.04,bike?.22:w*.87,.25,d*.74,auto?paint:'#46494a','hull');
  for(const side of [-1,1])put(side*.096,.62,front-.055,.045,.71,.055,metal,'limb',-.23);
  put(0,.91,front-.16,bike?.62:.60,.05,.065,metal);
  if(bike){
   put(0,.79,.12,.36,.30,.57,paint,'oval');put(0,.79,-.27,.36,.15,.58,rubber,'oval');
   put(0,.92,front,.17,.17,.14,light,'oval');
   drawCitizen(out,x,y+.26*S,z,heading,'rider',0,3,'#79888b');
  }else{
   put(0,.69,-.42,w*.96,.45,d*.56,paint,'coach');
   put(0,1.06,-.66,1.13,.19,.48,'#715545','oval');
   put(0,1.29,-.91,1.19,.49,.13,'#705648','coach');
   for(const side of [-1,1]){
    put(side*.62,1.46,-.97,.076,.98,.07,brass);
    put(side*.59,1.50,.51,.065,.91,.07,brass,undefined,-.12);
    put(side*.70,.83,-.32,.045,.055,1.49,'#d4bb74');
   }
   put(0,1.94,-.20,1.49,.23,2.21,'#b69a56','coach');
   for(const side of [-1,1]){
    put(side*.72,1.845,-.20,.055,.075,2.0,'#8c6742');
    put(side*.68,.74,-.27,.065,.08,1.44,'#e0aa59');
    put(side*.70,.66,-.27,.046,.056,1.36,'#a94e46');
    put(side*.65,.88,-.89,.12,.15,.10,'#a44a36','coach');
   }
   put(0,.70,front,.27,.12,.57,paint,'hull');
   if(!passengerTrike)put(0,1.47,.57,1.1,.40,.045,'#a9c2c6','windscreen',-.13);
   else{
    put(0,.84,.59,.40,.28,.58,paint,'oval');
    for(const side of [-1,1])put(side*.64,1.15,-.66,.07,.67,.08,brass);
    put(0,1.13,-.30,1.21,.32,.12,'#956c4c','coach');
   }
   if(detail){drawCitizen(out,x+Math.sin(heading)*.14*S,y+.19*S,z+Math.cos(heading)*.14*S,heading,'rider',0,4,'#a8a58b');}
   put(0,.83,.83,.54,.31,.56,paint,'hull');put(0,.92,1.03,.22,.16,.10,light,'oval');
  }
  return;
 }else{
  const top=bus?3.04:truck?3.12:2.38;
  put(0,.49,0,w*.88,.43,d*.96,'#4a5050','hull');
  if(bus||van){
   put(0,(top+.45)/2,0,w,top-.45,d,paint,'coach');
   const glassY=bus?2.10:1.75,glassH=bus?.92:.70;
   put(0,glassY,d*.482,w*.84,glassH,.075,glass,undefined,-.05);
   const count=bus?8:medical?1:3,spacing=bus?d*.102:d*.20;
   for(const side of [-1,1])for(let j=0;j<count;j++)put(side*w*.501,glassY,d*.36-j*spacing,.038,glassH,spacing*.87,glass);
   if(bus)put(0,2.80,d*.48,w*.62,.19,.07,'#333d37');
  }else{
   put(0,1.37,d*.34,w,1.90,d*.27,fire?paint:'#547d84','coach');
   put(0,1.85,d*.47,w*.81,.66,.09,glass);
   put(0,1.76,-d*.15,w,2.40,d*.66,fire?paint:'#a68b66','coach');
   for(const side of [-1,1])for(let j=0;j<6;j++)
    put(side*w*.501,1.78,-d*.405+j*d*.097,.045,1.83,.084,fire?metal:'#726a57');
  }
  for(const side of [-1,1]){
   wheel(side*w*.46,d*.32,bus||truck?.44:.35);wheel(side*w*.46,-d*.31,bus||truck?.44:.35);
   if(truck)wheel(side*w*.46,-d*.18,.44);
   put(side*w*.54,2.04,d*.36,.16,.29,.14,'#475052','coach');
  }
 }
 if(medical||police||fire||bus){
  const stripe=medical?'#a54e44':police?'#566e86':fire?'#d7ba73':'#c9ba82';
  for(const side of [-1,1])put(side*w*.501,car?.80:1.13,0,.042,.13,d*.77,stripe);
  if(detail){
   if(fire){
    for(const side of [-1,1])put(side*.42,3.04,-d*.15,.075,.12,d*.6,metal);
    for(let rung=0;rung<10;rung++)put(0,3.05,-d*.42+rung*d*.06,.85,.075,.065,metal);
   }
   for(const side of [-1,1]){
    if(medical){
     put(side*w*.51,1.73,-d*.19,.05,.66,.22,'#247756');
     put(side*w*.51,1.73,-d*.19,.052,.22,.66,'#247756');
    }
    if(police)for(let tile=0;tile<8;tile++)
     put(side*w*.512,.82+(tile%2)*.10,(tile-3.5)*d*.082,.05,.105,d*.08,'#234762');
    if(bus){
     put(side*w*.504,1.51,-d*.12,.04,.065,d*.65,'#f3e4b8');
     for(const f of [.27,.36])put(side*w*.515,1.24,d*f,.04,1.67,.06,'#354943');
    }
   }
  }
  if(!bus){const yy=car?1.60:medical?2.44:2.38,siren=!!v.mission,ph=Math.floor((typeof movement!=='undefined'?movement.tick:0)*6)%2;
   for(const side of [-1,1]){const lit=siren&&(side<0)===(ph===0);
    put(side*.19,yy,truck?d*.34:0,.37,.15,.28,side<0?(lit?'#ff2418':'#aa493e'):(lit?'#2a7bff':'#496f91'),'coach');if(lit)out.at(-1).emits=true;}}
 }
 for(const side of [-1,1]){
  put(side*w*.33,.69,d*.473,w*.20,.14,.11,night?'#fff4cf':light,'coach');if(night)out.at(-1).emits=true;
  put(side*w*.33,.68,-d*.474,w*.18,.16,.11,v.braking?'#ff3b2a':night?'#b8352c':'#964b42','coach');if(v.braking||night)out.at(-1).emits=true;
 }
 if(v.turn&&Math.floor(movement.tick*2)%2===0){
  const dx=(v.road.x2-v.road.x1)*v.sign,dz=(v.road.z2-v.road.z1)*v.sign;
  const cross=dx*(v.turn.r.z2-v.turn.r.z1)*v.turn.s-dz*(v.turn.r.x2-v.turn.r.x1)*v.turn.s;
  if(Math.abs(cross)>.15*v.road.len*v.turn.r.len)put(Math.sign(cross)*w*.423,.70,d*.473,.12,.14,.12,'#ffad33');out.at(-1).emits=true;put(Math.sign(cross)*w*.423,.70,-d*.473,.12,.14,.12,'#ffad33');out.at(-1).emits=true;
 }
 if(detail){
  put(0,.56,d*.486,w*.42,.13,.08,'#383e3d');
  put(0,.59,-d*.49,.39,.13,.06,'#d7caaa');
 }
}

// Draw each crossing in weaving order. The open end leaves the lashings visible.
function charpaiFabric(T){
 const canvas=document.createElement('canvas');canvas.width=768;canvas.height=384;
 const ctx=canvas.getContext('2d'),pitch=12;
 function cord(x,y,X,Y,col,width){
  ctx.strokeStyle=col;ctx.lineWidth=width;ctx.beginPath();ctx.moveTo(x,y);ctx.lineTo(X,Y);ctx.stroke();
 }
 for(let row=0;row<32;row++){
  const y=row*pitch+6;
  cord(0,y,768,y,'#a88552',7.8);
  cord(0,y-2,768,y-2,'#d1b586',1.3);
 }
 for(let column=0;column<55;column++){
  const x=column*pitch+6;
  for(let row=0;row<32;row++){
   const y=row*pitch,fold=Math.abs(column%24-12);
   const over=(row+fold)%4<2;
   const accent=(row+fold)%16<4;
   cord(x,y,x,y+pitch,accent?'#306e66':'#e5cb98',8.3);
   cord(x-2,y,x-2,y+pitch,accent?'#599187':'#f2deb1',1.3);
   if(!over){
    cord(x-6,y+6,x+6,y+6,'#ac8954',7.7);
    cord(x-6,y+4,x+6,y+4,'#d8bb89',1.4);
   }
  }
 }
 const tex=new T.CanvasTexture(canvas);tex.colorSpace=T.SRGBColorSpace;tex.anisotropy=4;
 return new T.MeshStandardMaterial({map:tex,alphaTest:.42,side:T.DoubleSide,roughness:.98});
}
function streetMaterials23(T){
 const faceMap=new T.TextureLoader().load('assets/faces.jpg');faceMap.colorSpace=T.SRGBColorSpace;faceMap.flipY=false;
 const windowMat=new T.MeshStandardMaterial({color:0xffffff,transparent:true,opacity:.31,depthWrite:false,roughness:.14,metalness:.20,side:T.DoubleSide});
 const face=new T.MeshStandardMaterial({roughness:.93,side:T.DoubleSide});
 face.onBeforeCompile=shader=>{
  shader.uniforms.portraits={value:faceMap};
  shader.vertexShader=shader.vertexShader.replace('#include <common>','#include <common>\nattribute vec3 portraitUV;varying vec3 streetFaceUV;')
    .replace('#include <begin_vertex>','#include <begin_vertex>\nstreetFaceUV=portraitUV;');
  shader.fragmentShader=shader.fragmentShader.replace('#include <common>','#include <common>\nuniform sampler2D portraits;varying vec3 streetFaceUV;')
    .replace('#include <color_fragment>','#include <color_fragment>\nvec3 photo=texture2D(portraits,streetFaceUV.xy).rgb;diffuseColor.rgb=mix(diffuseColor.rgb,photo,streetFaceUV.z*.91);');
 };
 const canvas=document.createElement('canvas');canvas.width=canvas.height=64;
 const g=canvas.getContext('2d'),grad=g.createRadialGradient(32,32,0,32,32,32);
 grad.addColorStop(0,'rgba(32,29,24,.44)');grad.addColorStop(.55,'rgba(39,34,29,.29)');grad.addColorStop(1,'rgba(41,37,30,0)');
 g.fillStyle=grad;g.fillRect(0,0,64,64);
 const shade=new T.MeshBasicMaterial({map:new T.CanvasTexture(canvas),transparent:true,depthWrite:false,polygonOffset:true,polygonOffsetFactor:-1});
 const glazing=new T.MeshStandardMaterial({roughness:.17,metalness:.46,envMapIntensity:1.4,side:T.DoubleSide});
 const body=new T.MeshStandardMaterial({roughness:.42,metalness:.18,side:T.DoubleSide});
 const fabric=new T.MeshStandardMaterial({roughness:.94,side:T.DoubleSide});
 const weave=charpaiFabric(T);
 return {forKey(key,base){if(key==='charpaiWeave')return weave;if(key==='windscreen')return windowMat;if(key==='cabin'||key==='tallCab')return glazing;if(key.startsWith('face'))return face;if(key==='shadow')return shade;
  if(figureProfiles[key])return fabric;if(motorProfiles[key]||key==='rim'||key==='tire')return body;return base;},faceMap};
}
