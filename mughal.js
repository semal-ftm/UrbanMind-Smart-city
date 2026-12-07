// Architectural ornament for the existing western heritage precinct.
const heritagePanels=[];
const stoneRed='#a65c46',stoneLight='#e6d5af',waterGreen='#527e77';
function panel(x,y,z,w,h,rot,style){
 heritagePanels.push({x,y,z,w,h,rot,style});
}
function chhatri(x,y,z,r){
 cyl(world,x,y+.14,z,r*1.13,r*1.10,.28,stoneLight,12);
 for(let i=0;i<8;i++){
  const a=i*Math.PI/4,X=x+Math.cos(a)*r*.78,Z=z+Math.sin(a)*r*.78;
  cyl(world,X,y+r*.64,Z,r*.075,r*.067,r*1.12,stoneRed,8);
  cyl(world,X,y+r*1.18,Z,r*.13,r*.15,r*.15,stoneLight,8);
 }
 cyl(world,x,y+r*1.33,z,r*1.17,r*1.07,r*.19,stoneLight,12);
 onion(x,y+r*1.42,z,r*.91,r*.90,'#e2d2af');
 cyl(world,x,y+r*2.49,z,r*.055,r*.025,r*.34,'#a7844d',8);
}
function courtPavilion(x,z,w,d,h){
 box(world,x,.82,z,w+2.5,1.65,d+2.5,'#b28264');
 for(const side of [-1,1]){
  for(let i=0;i<=4;i++){
   const X=x+(i/4-.5)*w,Z=z+side*d*.5;
   cyl(world,X,1.65+h*.5,Z,.55,.44,h,'#d8c49e',8);
   cyl(world,X,1.65+h-.34,Z,.61,.81,.63,stoneLight,8);
   if(i<4)panel(X+w/8,1.65+h*.52,Z+side*.03,w/4,h,0,'open');
  }
 }
 box(world,x,h+1.9,z,w+2.2,.54,d+2.2,stoneLight);
 box(world,x,h+2.45,z,w+.6,.57,d+.6,stoneRed);
 for(const side of [-1,1])box(world,x,h+3,z+side*d*.49,w,.62,.38,'#dbbf9a');
 chhatri(x,h+2.78,z,Math.min(d*.32,3.6));
}
function fortCourt(x,z){
 newPlaces.fortcourt=[x,z];
 // A four-part garden fits the empty ground inside the original defensive walls.
 box(world,x,.53,z,96,.10,78,'#bd9e79');
 for(const sx of [-1,1])for(const sz of [-1,1]){
  box(world,x+sx*25,.62,z+sz*20,43,.10,33,'#71845b');
  for(const q of [-1,1]){
   box(world,x+sx*25+q*20.7,.84,z+sz*20,.76,.42,32,'#60734f');
   box(world,x+sx*25,.84,z+sz*20+q*15.7,41,.42,.76,'#60734f');
  }
  for(const dz of [-8,8]){
   const X=x+sx*36,Z=z+sz*20+dz;
   cyl(world,X,1.45,Z,.26,.18,1.7,'#76604c',7);
   cyl(world,X,3.1,Z,1.18,.95,3.1,'#4d674e',9);
   cyl(world,X,5.55,Z,1.02,.10,2.1,'#59765a',9);
  }
  for(let j=-1;j<=1;j++)box(world,x+sx*25+j*10,.73,z+sz*20,2.3,.18,24,'#929367');
 }
 for(const [w,d] of [[99,3.1],[3.1,81]]){
  box(world,x,.64,z,w,.12,d,'#e3caaa');
  box(world,x,.72,z,w-1,.08,d-1,waterGreen);
 }
 cyl(world,x,.75,z,7,7,.24,stoneLight,12);cyl(world,x,.90,z,5.9,5.9,.12,waterGreen,12);
 for(const side of [-1,1]){
  courtPavilion(x+side*54,z,12,26,6.1);
  courtPavilion(x,z+side*53,36,12,7.4);
  for(const s of [-1,1])chhatri(x+side*73,13.52,z+s*72,3.8);
 }
}
function mosqueCourt(x,z){
 newPlaces.mosquecourt=[x,z];
 for(const side of [-1,1]){
  const Z=z+side*66;
  box(world,x+17,5.95,Z,112,.65,7.5,stoneRed);
  box(world,x+17,6.42,Z,113,.30,7.9,stoneLight);
  for(let i=0;i<14;i++){
   const X=x-35+i*8;
   box(world,X,3.05,Z-side*2.75,.71,5.35,.82,stoneRed);
   panel(X+4,3.12,Z-side*2.78,8,5.65,0,'open');
  }
  for(const X of [-71,-36])chhatri(x+X,16.14,z+side*54,2.5);
 }
 // Border courses around the existing courtyard and its central basin.
 for(const side of [-1,1]){
  box(world,x+15,.607,z+side*59,93,.04,.68,stoneLight);
  box(world,x+15+side*46.5,.607,z,.68,.04,118,stoneLight);
 }
 for(let i=-4;i<=4;i++){
  const X=x+15+i*10.2;
  box(world,X,.599,z,.15,.024,117,'#d3ab8a');
 }
 for(let j=-5;j<=5;j++)box(world,x+15,.600,z+j*10.6,92,.024,.15,'#d3ab8a');
 for(let j=-5;j<=5;j++){
  const center=j===0;
  panel(x-34.65,center?9.2:7.35,z+j*9.8,center?9.7:8.8,center?16.4:12.9,Math.PI/2,center?'portal':'niche');
 }
 for(const s of [-1,1]){
  box(world,x-35.1,12.5,z+s*6.15,2.6,24,1.25,stoneRed);
  box(world,x-34.9,24.23,z+s*6.15,3.05,.54,1.65,stoneLight);
 }
 box(world,x-35,22.22,z,2.6,4.15,12.6,stoneRed);
 panel(x-33.65,12.05,z,11.2,22.5,Math.PI/2,'portal');
}
function paintedArch(style){
 const c=document.createElement('canvas');c.width=384;c.height=512;
 const g=c.getContext('2d'),open=style==='open',portal=style==='portal';
 g.fillStyle=portal?'#a0523c':'#ad6c50';g.fillRect(0,0,384,512);
 // Symmetric cusped intrados with a pointed crown and narrowing upper lobes.
 function archPath(){
  g.beginPath();g.moveTo(34,513);g.lineTo(34,253);
  g.bezierCurveTo(34,212,42,191,68,185);g.quadraticCurveTo(55,147,99,137);
  g.quadraticCurveTo(93,105,138,94);g.quadraticCurveTo(168,86,192,45);
  g.quadraticCurveTo(216,86,246,94);g.quadraticCurveTo(291,105,285,137);
  g.quadraticCurveTo(329,147,316,185);g.bezierCurveTo(342,191,350,212,350,253);
  g.lineTo(350,513);g.closePath();
 }
 g.strokeStyle='#ead6ad';g.lineWidth=5;g.strokeRect(7,6,370,503);
 g.strokeStyle='#633f32';g.lineWidth=3;g.strokeRect(17,16,350,488);
 for(const cx of [65,319]){
  g.save();g.translate(cx,66);
  for(let i=0;i<8;i++){g.rotate(Math.PI/4);g.fillStyle='#e1c8a0';
   g.beginPath();g.ellipse(0,-10,4.5,9,0,0,Math.PI*2);g.fill();}
  g.fillStyle='#486b64';g.beginPath();g.arc(0,0,6,0,Math.PI*2);g.fill();g.restore();
 }
 archPath();g.strokeStyle='#ead4af';g.lineWidth=18;g.stroke();
 g.lineWidth=3;g.strokeStyle='#614032';g.stroke();
 if(open){g.globalCompositeOperation='destination-out';g.fill();return c;}
 g.save();g.clip();
 const grad=g.createLinearGradient(0,95,0,512);grad.addColorStop(0,'#302c27');grad.addColorStop(1,'#755942');g.fillStyle=grad;g.fillRect(0,0,384,512);
 g.fillStyle='#725641';g.fillRect(80,241,224,271);
 g.strokeStyle='#b29972';g.lineWidth=2;
 for(let i=-400;i<720;i+=17){g.beginPath();g.moveTo(i,241);g.lineTo(i+272,512);g.moveTo(i,241);g.lineTo(i-272,512);g.stroke();}
 g.restore();return c;
}
function mountHeritagePanels(T,scene){
 for(const style of ['open','portal','niche']){
  const records=heritagePanels.filter(p=>p.style===style);if(!records.length)continue;
  const tex=new T.CanvasTexture(paintedArch(style));tex.colorSpace=T.SRGBColorSpace;tex.anisotropy=4;
  const mat=new T.MeshStandardMaterial({map:tex,alphaTest:.45,side:T.DoubleSide,roughness:.89});
  const mesh=new T.InstancedMesh(new T.PlaneGeometry(1,1),mat,records.length),d=new T.Object3D();
  records.forEach((p,i)=>{d.position.set(p.x,p.y,p.z);d.rotation.y=p.rot;d.scale.set(p.w,p.h,1);d.updateMatrix();mesh.setMatrixAt(i,d.matrix);});
  mesh.receiveShadow=true;mesh.castShadow=style==='open';scene.add(mesh);
 }
}
