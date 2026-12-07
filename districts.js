// All coordinates are local metres. The same surfaces feed the GPU and Canvas views.
const landscape=[], landParcels=[], terrainTiles=[], newPlaces={}, roadCells=new Map();
let indexedRoads=0;
function stable(x,z){const n=Math.sin(x*12.9898+z*78.233)*43758.5453;return n-Math.floor(n);}
function cellsFor(x,z,rx,rz,fn){
 for(let i=Math.floor((x-rx)/100);i<=Math.floor((x+rx)/100);i++)
  for(let j=Math.floor((z-rz)/100);j<=Math.floor((z+rz)/100);j++)fn(i+','+j);
}
function streetsNear(x,z,radius){
 while(indexedRoads<roads.length){
  const r=roads[indexedRoads++],gap=r.w/2+2;
  cellsFor((r.x1+r.x2)/2,(r.z1+r.z2)/2,Math.abs(r.x2-r.x1)/2+gap,Math.abs(r.z2-r.z1)/2+gap,k=>{
   if(!roadCells.has(k))roadCells.set(k,[]);roadCells.get(k).push(r);
  });
 }
 const result=new Set();cellsFor(x,z,radius,radius,k=>{for(const r of roadCells.get(k)||[])result.add(r);});return result;
}
function buildable(x,z,w,d,angle,margin=1.2){
 const c=Math.cos(angle),s=Math.sin(angle);
 for(const r of streetsNear(x,z,Math.hypot(w,d)/2+margin)){
  const ax=(r.x2-r.x1)/r.len,az=(r.z2-r.z1)/r.len;
  const dx=x-(r.x1+r.x2)/2,dz=z-(r.z1+r.z2)/2;
  const outside=(u,v)=>Math.abs(dx*u+dz*v)>(w*Math.abs(c*u-s*v)+d*Math.abs(s*u+c*v)+r.len*Math.abs(ax*u+az*v)+r.w*Math.abs(az*u-ax*v))/2+margin;
  if(!outside(c,-s)&&!outside(s,c)&&!outside(ax,az)&&!outside(az,-ax))return false;
 }
 return true;
}
function terrainHeight(tile,x,z){
 const u=(x-tile.x)/tile.rx,v=(z-tile.z)/tile.rz;
 if(Math.abs(u)>=1||Math.abs(v)>=1)return 0;
 return tile.amplitude*(1-u*u)**2*(1-v*v)**2*(.74+.26*Math.sin(u*3+v*4));
}
function groundLevel(x,z){for(const tile of terrainTiles){const y=terrainHeight(tile,x,z);if(y)return y;}return 0;}
function face3(a,b,c,col){landscape.push({a,b,c,col});}
function ruralParcel(x,z,w,d,pond){
 const tile={x,z,rx:w*.37,rz:d*.37,amplitude:pond?1.05:2.35};
 terrainTiles.push(tile);const n=12;
 const node=(i,j)=>{const X=x+tile.rx*(2*i/n-1),Z=z+tile.rz*(2*j/n-1);return [X,.04+terrainHeight(tile,X,Z),Z];};
 const palette=pond?['#9baf79','#99aa78','#a6b47e']:['#838f55','#aa9d69','#8d9a66','#bbaa76'];
 for(let i=0;i<n;i++)for(let j=0;j<n;j++){
  const a=node(i,j),b=node(i+1,j),c=node(i+1,j+1),e=node(i,j+1);
  const col=palette[pond?Math.floor(stable(i+x,j+z)*3):Math.floor(i/3)%4];
  face3(a,e,c,col);face3(a,c,b,col);
 }
 if(pond){
  // The shallow basin has an irregular, horizontal waterline set into a low earth bank.
  const h=tile.amplitude+0.11,points=[];
  for(let i=0;i<28;i++){const a=i*Math.PI/14,r=.46+.085*Math.sin(3*a+.8)+.035*Math.sin(7*a);
   points.push([x+tile.rx*r*Math.cos(a),h,z+tile.rz*r*Math.sin(a)]);}
  for(let i=0;i<points.length;i++){
   const p=points[i],q=points[(i+1)%points.length];face3([x,h,z],q,p,'#678c85');life.pond.push([[x,h+.018,z],[q[0],q[1]+.018,q[2]],[p[0],p[1]+.018,p[2]]]);
   const outer=v=>[x+(v[0]-x)*1.15,h+.05,z+(v[2]-z)*1.15];
   const a=outer(p),b=outer(q);face3(p,q,b,'#9d9e72');face3(p,b,a,'#9d9e72');
   const foot=v=>[x+(v[0]-x)*1.28,0,z+(v[2]-z)*1.28];
   face3(a,b,foot(q),'#9caa7b');face3(a,foot(q),foot(p),'#9caa7b');
  }
 }else{
  for(let i=-5;i<=5;i++){const X=x+i*tile.rx*.15;for(let k=-4;k<4;k++){
   const Z=z+k*tile.rz*.18,E=Z+tile.rz*.18;
   rampSlab([X,Z,terrainHeight(tile,X,Z)+.09],[X,E,terrainHeight(tile,X,E)+.09],.6,.14,'#697b4d');
  }}
 }
 landParcels.push({x,z,w:tile.rx*2,d:tile.rz*2,pond});
 for(const t of [-.7,-.24,.30,.76])tree(x+t*tile.rx,z+tile.rz+2,.68+stable(x,t)*.55);
}
function warehouse(x,z,w,d,angle,variant){
 const cs=Math.cos(angle),sn=Math.sin(angle),height=7+variant*1.1;
 const at=(u,v)=>[x+cs*u+sn*v,z-sn*u+cs*v];
 const put=(u,y,v,W,H,D,col)=>{const p=at(u,v);box(world,p[0],y,p[1],W,H,D,col,angle);};
 const pad=at(0,3);box(world,pad[0],.07,pad[1],w+7,.14,d+13,'#939087',angle);
 for(let bay=-1;bay<=1;bay++){put(bay*w*.28,.16,d/2+4,.12,.035,7,'#e0d5a5');}
 const wall=['#a88970','#aca597','#999d90'][variant];
 put(0,height/2,0,w,height,d,wall);
 for(const side of [-1,1]){
  const a=at(0,side*d/2),b=at(0,0);
  rampSlab([...a,height],[...b,height+2.8],w+.75,.26,variant===2?'#849698':'#828780');
 }
 for(let u=-w*.36;u<=w*.37;u+=w*.24){
  put(u,2.5,d/2+.08,w*.17,4.9,.19,'#515e60');
  put(u,5.3,d/2+.62,w*.20,.18,1.4,'#bcb9a6');
 }
 for(let v=-d*.35;v<d*.45;v+=8)put(w/2+.1,height*.74,v,.21,1.4,4.8,'#607b81');
 // Loading infrastructure sits on the existing forecourt. Leave the middle bay clear.
 const dockZ=d/2+1.15;
 for(const side of [-1,1]){
  const u=side*w*.29;
  put(u,.52,dockZ,4.2,.88,2.05,'#888379');
  for(const edge of [-1,1]){
   put(u+edge*1.55,.62,dockZ+1.07,.29,.65,.14,'#3d4140');
   put(u+edge*2.02,.96,dockZ+.98,.13,1.52,.13,'#b49850');
  }
  for(let rib=0;rib<8;rib++)put(u,1.36+rib*.43,d/2+.19,w*.16,.046,.04,'#74807d');
  const pallet=u+side*.38;
  put(pallet,1.05,dockZ,1.45,.18,.94,'#746048');
  for(let k=0;k<3;k++)put(pallet+(k-1)*.45,1.39,dockZ,.42,.51,.78,'#ac9167');
  put(pallet,1.76,dockZ,.85,.25,.75,'#ab835b');
 }
 const p=at(-w*.27,-d*.24);cyl(world,p[0],height+4.3,p[1],.76,.59,5.8,'#826f63',10);
 footprints.push({x,z,w,d,rot:angle,h:height+2.8,type:'warehouse'});buildCount++;
}
function freightDistrict(q){
 const x0=xs[q.i],x1=xs[q.i+q.nx],z0=zs[q.j],z1=zs[q.j+q.nz];
 const at=(u,v)=>P(x0+(x1-x0)*u,z0+(z1-z0)*v);
 // Endpoints use exact perimeter intersections; all interior attachments share sampled vertices.
 const A=P(x0,zs[q.j+1]),B=P(x1,zs[q.j+2]),C=P(xs[q.i+1],z0),D=P(xs[q.i+2],z1);
 function corridor(a,b,bend,width,raised=false){
  const pts=[],dx=b[0]-a[0],dz=b[1]-a[1];
  for(let i=0;i<=24;i++){
   const t=i/24,f=Math.sin(t*Math.PI)*bend;
   const p=i===0?a:i===24?b:[a[0]+dx*t+dz*f,a[1]+dz*t-dx*f];
   const h=raised?8*Math.min(1,t*3.1,(1-t)*3.1):0;pts.push([...p,h]);
   if(!i)continue;const prev=pts[i-1],next=pts[i];
   if(raised){
    roadEdge(prev,next,width,'flyover');rampSlab(prev,next,width,.52,'#536069',0,-.07);
    for(const s of [-1,1]){rampSlab(prev,next,.48,.85,'#b8b5a6',s*width*.5,.45);rampSlab(prev,next,.14,.025,'#dcd2ba',s*width*.24,.21);}
   }else road(prev[0],prev[1],p[0],p[1],width,width>14);
   roads.at(-1).quarter=q.id;
  }return pts;
 }
 const main=corridor(A,B,.085,19),deck=corridor(C,D,-.07,16,true);
 function ramp(a,b,bend){
  const dx=b[0]-a[0],dz=b[1]-a[1];let prev=a;
  for(let i=1;i<=12;i++){
   const t=i/12,f=Math.sin(t*Math.PI)*bend;
   const next=i===12?b:[a[0]+dx*t+dz*f,a[1]+dz*t-dx*f,a[2]+(b[2]-a[2])*t];
   roadEdge(prev,next,8.4,'ramp');roads.at(-1).quarter=q.id;rampSlab(prev,next,8.4,.36,'#606967',0,.02);
   rampSlab(prev,next,.35,.65,'#b8b5a6',4.2,.39);prev=next;
  }
 }
 ramp(main[5],deck[9],.23);ramp(main[19],deck[16],-.24);
 for(let i=5;i<21;i+=3){
  const [x,z,h]=deck[i];if(buildablePier(x,z))box(world,x,h/2-.2,z,1.25,h-.4,2.1,'#aaa99d');
 }
 function buildablePier(x,z){return main.every((a,i)=>!i||distanceToEdge(x,z,main[i-1],a)>12);}
 const access=corridor(main[3],at(.29,.77),-.11,9);
 corridor(access[24],main[16],.16,9);
 for(let i=1;i<=7;i++)for(let j=1;j<=7;j++){
  const p=at(i/8+(stable(i,j)-.5)*.021,j/8),rot=.14*Math.sin(i)+.22;
  const w=24+stable(j,i)*18,d=22+stable(i+2,j)*14;
  if(buildable(...p,w,d,rot,6))warehouse(...p,w,d,rot,(i+j)%3);
 }
 // Freight loading areas, curb drains, and a separated cycle strip on the surface collector.
 for(let i=1;i<main.length;i++){
  const a=main[i-1],b=main[i];
  rampSlab(a,b,1.65,.045,'#79887c',7.85,.25);
  rampSlab(a,b,.12,.025,'#dedbc5',6.92,.29);
  if(i%3===0){const dx=b[0]-a[0],dz=b[1]-a[1],len=Math.hypot(dx,dz),angle=Math.atan2(dx,dz);
   const x=b[0]-dz/len*8.7,z=b[1]+dx/len*8.7;
   box(world,x,.239,z,.66,.025,.92,'#5d6260',angle);
   for(let j=-2;j<=2;j++)box(world,x+j*.11*Math.cos(angle),.255,z-j*.11*Math.sin(angle),.043,.012,.81,'#383e3e',angle);
  }
 }
 q.center=at(.49,.49);newPlaces.freight=q.center;labels.push({x:q.center[0],z:q.center[1],y:16,text:'Freight interchange',kind:'facility',color:'#8a7564'});
}
function distanceToEdge(x,z,a,b){const dx=b[0]-a[0],dz=b[1]-a[1],t=Math.max(0,Math.min(1,((x-a[0])*dx+(z-a[1])*dz)/(dx*dx+dz*dz)));return Math.hypot(x-a[0]-t*dx,z-a[1]-t*dz);}
function signatureParcel(x,z,kind){
 const add=(dx,dz,w,d,h,col)=>{box(world,x+dx,h/2,z+dz,w,h,d,col);footprints.push({x:x+dx,z:z+dz,w,d,h,type:kind,rot:0});buildCount++;};
 if(kind==='mall'){
  add(-18,0,36,54,13,'#d2c6ad');add(17,-14,34,26,11,'#bdb5a3');
  for(const side of [-1,1])for(let i=-2;i<=2;i++)box(world,x-18+i*6,6,z+side*27.12,5.7,8,.25,'#5b8895');
  cyl(world,x-18,15.2,z,12,10,4.4,'#83a2a3',24);
  for(let i=-3;i<=3;i++)box(world,x+i*7,4.5,z+34,.4,9,.4,'#ada997');
  box(world,x,9.1,z+32,51,.44,6,'#9d8977');guide(x+27,z+28,'بازار  ·  Canal Arcade');
 }else if(kind==='construction'){
  for(let i=0;i<6;i++){box(world,x,i*3.2+.4,z,26,.64,22,'#aaa89c');
   for(let u=-1;u<=1;u++)for(let v of [-1,1])box(world,x+u*11,i*3.2+1.7,z+v*9,.75,3.3,.75,'#ada99c');}
  footprints.push({x,z,w:26,d:22,h:20,type:kind,rot:0});buildCount++;
  for(let side of [-1,1]){box(world,x+side*25,1.1,z,.22,2.2,54,'#8e9c98');box(world,x,1.1,z+side*27,50,2.2,.22,'#8e9c98');}
  box(world,x+19,15,z-14,1.5,30,1.5,'#b58b3f');box(world,x+8,30,z-14,38,1.35,1.45,'#bc9147');
  box(world,x+24,29,z-14,5,2,2,'#7e817a');cyl(world,x-8,24,z-14,.065,.065,11,'#515750',6);
 }else{
  add(-12,0,18,32,8,'#d8c4b0');add(7,-10,20,12,6,'#dccfba');
  for(let i=0;i<4;i++)box(world,x-11,3.8,z+16.15,3,.15+i*.6,.3,'#57757c');
  box(world,x+8,.23,z+8,13,.45,8,'#6c9c9b');garden(x+22,z+15,11,12,.012);
 }
 newPlaces[kind]=[x,z];
}
function exchangeTowers(x,z,w,d){
 // Smaller perimeter buildings bring shop entrances up to the pavement around the tower plaza.
 for(const side of [-1,1]){
  const X=x+side*(w*.5-16),rot=side*Math.PI/2;
  for(let offset=-d*.38;offset<=d*.39;offset+=24){
   const Z=z+offset;
   if(Math.abs(X-x)<54||!buildable(X,Z,18,16,rot))continue;
   house(X,Z,18,16,9+stable(X,Z)*7,'shop',rot,true);
  }
 }
 for(let X=x-w*.32;X<=x+w*.32;X+=29){
  const Z=z-d*.5+18;
  if(Z<z-49&&buildable(X,Z,21,19,Math.PI))house(X,Z,21,19,15+stable(X,Z)*9,'modern',Math.PI,true);
 }
 exchangeCourts(x,z,w,d);
 const forecourt=z+d*.5-9;
 if(forecourt>z+38){
  line(world,x,z+37,x,forecourt,5,.125,'#bda993',.19);
  for(let Z=z+44;Z<forecourt-3;Z+=12){
   for(const side of [-1,1]){const X=x+side*11;
    box(world,X,.12,Z,11,.24,7,'#88996c');tree(X,Z,.78);}
  }
 }

 box(world,x,.095,z,87,.19,76,'#c4baaa');
 for(let u=-40;u<=40;u+=5)box(world,x+u,.204,z,.065,.014,76,'#a59e94');
 for(let v=-35;v<=35;v+=5)box(world,x,.203,z+v,87,.014,.065,'#ada69b');
 // A shaded pedestrian forecourt meets the main entrance at the low end of the podium.
 for(const u of [-32,-16,0,16,32]){
  box(world,x+u,.36,z+31,6.2,.68,4.8,'#988f7e');
  box(world,x+u,.73,z+31,5.8,.07,4.4,'#92956d');
  tree(x+u,z+31,.82);bench(x+u,z+27.5,Math.PI);
 }
 for(const u of [-36,-2,34])lamp(x+u,z+23,.4);
 guide(x+4,z+24,'کینال ایکسچینج · Canal Exchange');
 
 for(const [u,v,w,d,h] of [[-19,0,25,33,97],[16,12,22,24,59],[18,-18,24,20,36]]){
  for(let level=0;level<3;level++){
   const width=w*(1-.12*level),depth=d*(1-.13*level),base=level*h/3,top=base+h/3;
   if(h>90&&level===2){
    // A glazed upper court between two fins gives the crown a legible notch.
    for(const side of [-1,1])box(world,x+u+side*width*.31,(base+top)/2,z+v,width*.38,h/3,depth,'#527e8d');
    box(world,x+u,base+h*.13,z+v-depth*.12,width*.25,h*.26,depth*.70,'#476d78');
   }else box(world,x+u,(base+top)/2,z+v,width,h/3,depth,h<40?'#718381':level===1?'#527e8d':'#427486');
   for(let k=-2;k<=2;k++)for(const side of [-1,1]){
    if(h>90&&level===2&&k===0)continue;
    box(world,x+u+k*width*.17,(base+top)/2,z+v+side*depth*.50,.15,h/3,.24,'#82989b');
   }
   for(let f=base+1;f<top;f+=3.45){
    if(h>90&&level===2){for(const side of [-1,1])box(world,x+u+side*width*.31,f,z+v,width*.38+.18,.18,depth+.22,'#9eada8');}
    else box(world,x+u,f,z+v,width+.28,h<40?.45:.21,depth+.28,'#a5b3ad');
   }
   for(const side of [-1,1])box(world,x+u+side*width*.41,base+h/6,z+v,1.05,h/3,depth+.55,'#b3b3a7');
   if(!(h>90&&level===2))box(world,x+u,top+.16,z+v,width+.4,.32,depth+.4,'#c4c4b5');
   else for(const side of [-1,1])box(world,x+u+side*width*.31,top+.16,z+v,width*.38+.4,.32,depth+.4,'#c4c4b5');
  }
  garden(x+u+w*.22,z+v+d*.64,10,5,.002);
  for(let xx=-w*.39;xx<=w*.39;xx+=2.75){
   for(const side of [-1,1]){const y=h/6;
    box(world,x+u+xx,y,z+v+side*(d/2+.12),.16,h/3,.21,'#80979b');}
  }
  box(world,x+u,3.7,z+v+d/2+1.5,w*.62,.38,4.3,'#899e9d');
  for(let j of [-1,1])box(world,x+u+j*w*.25,1.85,z+v+d/2+3,.24,3.7,.24,'#9eaaa6');
  box(world,x+u+(h>90?w*.22:0),h+1.5,z+v,w*(h>90?.19:.35),3,d*.28,'#8d9694');
  footprints.push({x:x+u,z:z+v,w,d,h:h+3,type:'office',rot:0});buildCount++;
 }
 newPlaces.exchange=[x,z];labels.push({x,y:103,z,text:'Canal Exchange',kind:'facility',color:'#4b716e'});
}
function motorCourt(x,z,streetX,streetZ){
 const spur=(a,b,kind)=>{road(...a,...b,8.2,false,false,false);const r=roads.at(-1);r.kind=kind;return r;};
 const target=P(streetX,streetZ);
 let entry=null,dist=Infinity;
 for(const r of streetsNear(...target,58)){
  if(r.kind||r.w<8)continue;
  for(const p of [[r.x1,r.z1],[r.x2,r.z2]]){const d=Math.hypot(p[0]-target[0],p[1]-target[1]);if(d<dist){dist=d;entry=p;}}
 }
 if(!entry)return;box(world,x,.055,z,56,.11,22,'#827f70');
 let prev=[x+24,z];spur(entry,prev,'parkingAccess');
 for(let i=3;i>=-3;i--){
  const a=[x+i*5.8,z];spur(prev,a,'parkingAisle');const bay=spur(a,[a[0],z-7.8],'parkingBay');bay.capacity=1;
  box(world,a[0]-2.4,.23,z-6,.14,.03,5.6,'#e3ddc9');prev=a;
 }
 guide(x+24,z-10,'پارکنگ · Parking');
 box(world,x+26,1.0,z-8,.55,1.9,.4,'#67716f');
}

// Each occupied street-map cell gets a roadside board for a real city destination.
const districtBoards=[];
function buildDistrictBoards(){
 const places=[];
 const add=(pt,name,urdu)=>{if(pt)places.push({x:pt[0],z:pt[1],name,urdu});};
 const quarterUrdu={freight:'مغربی مال گودام',gardens:'گارڈن کریسنٹ',mandi:'مشرقی منڈی',common:'ساؤتھ کامن'};
 for(const q of quarters)add(q.center,q.name,quarterUrdu[q.id]);
 for(const [id,name,urdu] of [
  ['exchange','Canal Exchange','کینال ایکسچینج'],['mall','Canal Arcade','کینال آرکیڈ'],
  ['wetland','Eastern Wetland','مشرقی آبی علاقہ'],['construction','Construction Yard','تعمیراتی احاطہ']
 ])add(newPlaces[id],name,urdu);
 for(const s of signs){
  if(s.urdu&&!places.some(p=>p.name===s.label))add([s.x,s.z],s.label,s.urdu);
 }
 if(!places.length)return;
 const cells=new Map();
 for(const r of roads){
  if(r.bridge||r.kind||r.w<8||r.len<18||Math.min(r.y1||0,r.y2||0)<-.2)continue;
  const x=(r.x1+r.x2)/2,z=(r.z1+r.z2)/2,key=Math.floor(x/300)+','+Math.floor(z/300);
  if(!cells.has(key))cells.set(key,[]);
  cells.get(key).push(r);
 }
 for(const segments of cells.values()){
  segments.sort((a,b)=>Number(!!b.major)-Number(!!a.major)||b.len-a.len);
  let placed=false;
  for(const r of segments){
   const dx=(r.x2-r.x1)/r.len,dz=(r.z2-r.z1)/r.len,angle=Math.atan2(-dz,dx);
   for(const t of [.5,.3,.7])for(const side of [1,-1]){
    if(placed)continue;
    const x=r.x1+dx*t*r.len+side*dz*(r.w/2+2.4),z=r.z1+dz*t*r.len-side*dx*(r.w/2+2.4);
    if(!buildable(x,z,5.6,.45,angle,.25)||[-2.8,0,2.8].some(u=>solidAt(x+u*dx,2,z+u*dz)))continue;
    if(districtBoards.some(b=>Math.hypot(b.x-x,b.z-z)<85))continue;
    const dist=p=>Math.hypot(p.x-x,p.z-z);
    const place=places.reduce((a,b)=>dist(a)<dist(b)?a:b);
    const bearing=(Math.round(Math.atan2(place.x-x,z-place.z)*4/Math.PI)+8)%8;
    const direction=['N','NE','E','SE','S','SW','W','NW'][bearing];
    const label=place.name+' · '+direction;
    placeBoard(x,z,label,place.urdu,angle,'#194f4d');
    districtBoards.push({x,z,angle,name:place.name,label,distance:dist(place),side});placed=true;
   }
   if(placed)break;
  }
 }
}
