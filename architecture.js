// All dimensions are metres. These generators consume a lot's existing envelope and
// use coordinate noise, keeping the research generator's random sequence untouched.
const architectureSites=new Map(),streetMaterials=['#c6b9a1','#bbaa90','#bfad95','#b6a891'];
function buildInfill(x,z,w,d,originalHeight,type,rot){
 // Rotate a frontage toward its nearest local kerb, retaining the original safe envelope.
 let nearest=52,angle=rot;
 for(const road of streetsNear(x,z,52)){
  if(road.kind||road.w<7.5)continue;
  const dx=road.x2-road.x1,dz=road.z2-road.z1,t=((x-road.x1)*dx+(z-road.z1)*dz)/road.len**2;
  if(t<0||t>1)continue;
  const rx=road.x1+t*dx-x,rz=road.z1+t*dz-z,distance=Math.hypot(rx,rz);
  if(distance<nearest){nearest=distance;angle=Math.atan2(rx,rz);}
 }
 const diff=Math.atan2(Math.sin(angle-rot),Math.cos(angle-rot));
 if(Math.abs(diff)<.44){
  const turn=Math.max(-.14,Math.min(.14,diff)),cs=Math.abs(Math.cos(turn)),sn=Math.abs(Math.sin(turn));
  const scale=Math.min(w/(w*cs+d*sn),d/(w*sn+d*cs));
  w*=scale;d*=scale;rot+=turn;
 }
 const salt=stable(x,z),age=stable(z+51,x),c=Math.cos(rot),s=Math.sin(rot);
 const shop=type==='shop'||type==='bazaar',old=type==='old'||type==='bazaar',office=type==='modern';
 const distance=Math.hypot(x-750,z+420),central=Math.exp(-distance*distance/680000);
 const style=office?'setback office':shop?(old?'brick bazaar':'shop house'):old?'courtyard haveli':w>16&&d>15&&salt>.48?'garden villa':salt<.35?'terrace house':'courtyard house';
 const trim=age>.58?'#c7bda8':'#dfd2b9',glass=office?'#527e8d':'#607b81';
 const wall=old?['#a87961','#b59678','#a9876c','#c59c82'][Math.floor(age*4)]:
 ['#d0c5b2','#c7b09a','#baab93','#d3cbbc'][Math.floor(age*4)];
 const h=office?Math.max(10,originalHeight*(.58+.73*central)):shop?originalHeight*(.99+.25*central):originalHeight;
 const point=(u,v)=>[x+c*u+s*v,z-s*u+c*v];
 const put=(u,y,v,W,H,D,col)=>{const p=point(u,v);box(world,p[0],y,p[1],W,H,D,col,rot);};
 const disk=(u,y,v,r,top,height,col,n=8)=>{const p=point(u,v);cyl(world,p[0],y,p[1],r,top,height,col,n);};
 const parts=[];
 const mass=(u,v,W,D,base,top,col)=>{
  put(u,(base+top)/2,v,W,top-base,D,col);
  if(!office)shapes.at(-1).family=old?1:shop?3:0;
  const roofs=old?['#ad836c','#b38d72','#9e755e','#bc9780']:
    office?['#93a09e','#a5ada5','#969a92','#aaa99e']:['#b5a691','#afa18f','#bcad98','#a99b89'];
  put(u,top+.105,v,W,.21,D,roofs[Math.floor(age*4)]);
  if(top===h && W>6 && D>5){
   for(const side of [-1,1]){
    put(u+side*(W*.5-.10),top+.41,v,.20,.45,D,trim);
    put(u,top+.41,v+side*(D*.5-.10),W-.40,.45,.20,trim);
   }
  }
  parts.push({u,v,w:W,d:D,base,h:top});
 };
 const partWindow=(u,y,v,W,H)=>{
  put(u,y,v,W,H,.16,'#514e47');put(u,y+.03,v+.09,W*.89,H*.83,.09,glass);
 };
 const surface=streetMaterials[Math.floor(age*4)];
 const cut=Math.min(3.2,w*.12),front=d*.5,back=-front;
 const plot=[[-w/2,back],[w/2,back],[w/2,front-cut],[w/2-cut,front],[-w/2,front]];
 if(salt<.22){const vs=plot.map(p=>{const q=point(...p);return [q[0],.12,q[1]];});
  for(let i=1;i<vs.length-1;i++)face3(vs[0],vs[i+1],vs[i],surface);
 }else put(0,.056,0,w,.11,d,surface);
 let roofX=0,roofZ=0,roofW=w,roofD=d;
 if(office){
  const base=Math.min(5,h*.33),tw=w*(.65+.15*salt),td=d*.71;
  mass(0,-d*.04,w*.96,d*.88,0,base,trim);
  mass(-w*.045,-d*.07,tw,td,base,h*.77,'#527e8d');
  mass(-w*.09,-d*.12,tw*.79,td*.87,h*.77,h,'#427486');
  const n=Math.max(2,Math.floor((h-base)/3.35));
  for(let j=1;j<n;j++){const y=base+j*(h-base)/n,upper=y>h*.77;put(upper?-w*.09:-w*.045,y,upper?-d*.12:-d*.07,tw*(upper?.80:1.01),.18,td*(upper?.88:1.01),'#aeb5ac');}
  for(let j=-1;j<=1;j++)put(j*tw*.25-w*.045,(base+h*.77)/2,-d*.07+td/2+.07,.19,h*.77-base,.17,'#bac1b6');
  partWindow(0,base*.48,d*.4,w*.73,base*.76);
  put(-w*.18,base*.76,d*.43,w*.41,.2,d*.09,'#817d70');
  roofX=-w*.09;roofZ=-d*.12;roofW=tw*.79;roofD=td*.87;
 }else if(shop){
  const signHeight=2.92,awning=['#826b53','#7c6b5d','#486d65','#865d49'][Math.floor(salt*4)];
  const arcade=d*.30;mass(0,-d*.10,w*.96,d*.80,0,h*.58,wall);
  mass(-w*.06,-d*.13,w*.83,d*.72,h*.58,h,wall);
  const bays=Math.max(2,Math.min(4,Math.floor(w/4))),bay=w*.91/bays;
  for(let i=0;i<bays;i++){
   const u=bay*(i+.5-bays/2);partWindow(u,1.38,arcade+.02,bay*.89,2.4);
   put(u,signHeight,arcade+.24,bay*.98,.56,.26,awning);
   put(u,2.50,arcade+.77,bay*.94,.14,1.42,'#ae9980');
   const upperZ=d*.23;partWindow(u*.85,h*.74,upperZ+.04,bay*.65,Math.min(1.55,h*.19));
  }
  if(salt>.975){const p=point(0,arcade+.40);signs.push({x:p[0],z:p[1],y:signHeight,w:w*.8,h:.48,rot,color:awning,label:['کتب · Books','چائے · Chai','درزی · Tailor','بیکری · Bakery'][Math.floor(age*4)]});}
  roofX=-w*.06;roofZ=-d*.13;roofW=w*.83;roofD=d*.72;
 }else{
  const rear=d*(style==='terrace house'?.68:.49),rz=back+rear/2;
  mass(0,rz,w*.94,rear,0,h,wall);
  const wingW=w*(.23+.13*salt),wingD=(d-rear)*.84,side=salt>.48?1:-1;
  const u=side*(w*.47-wingW/2),v=back+rear+wingD/2;
  mass(u,v,wingW,wingD,0,h*.69,wall);
  if(style==='courtyard haveli'){mass(-u,v,wingW*.76,wingD,0,h*.79,wall);}
  const facade=back+rear+.04;
  for(let j=-1;j<=1;j++){
   const U=j*w*.29;partWindow(U,h*.73,facade,w*.19,Math.min(1.6,h*.26));
   if(j!==side){put(U,h*.73+Math.min(.8,h*.13)+.09,facade+.32,w*.23,.14,.78,trim);}
  }
  const door=-side*w*.13;put(door,1.24,facade+.03,w*.14,2.48,.14,'#5e5245');
  put(door,.17,facade+.49,w*.19,.34,.87,trim);
  const top=h*.5;put(-side*w*.14,top,facade+.7,w*.44,.22,1.48,trim);
  put(-side*w*.14,top+.82,facade+1.36,w*.44,.09,.09,'#5a5950');
  for(const offset of [-.2,0,.2])put((-side*.14+offset)*w,top+.42,facade+1.36,.07,.82,.07,'#635e53');
  if(old&&age>.54){
   const screenZ=facade+1.40;
   for(let n=-3;n<=3;n++)put(-side*w*.14+n*w*.052,top+.5,screenZ,.075,.81,.09,'#8d684f');
   put(-side*w*.14,top+1.94,facade+.75,w*.50,.18,1.62,'#b99675');
  }
  const gate=w*(.22+salt*.12),boundary=1.25+age*.5;
  put(-w*.5+(w-gate)*.23,boundary/2,front-.22,(w-gate)*.46,boundary,.25,wall);
  put(w*.5-(w-gate)*.27,boundary/2,front-.22,(w-gate)*.54,boundary,.25,wall);
  // Slide the gate halfway back and pave the entrance up to the front door.
  const gateX=-.04*(w-gate),pathEnd=front-.15;
  put(gateX+gate*.25,boundary*.45,front-.21,gate*.47,boundary*.9,.13,'#68665a');
  for(let slat=0;slat<5;slat++)put(gateX+gate*(.055+slat*.09),boundary*.45,front-.11,.045,boundary*.78,.045,'#8a877b');
  const entry=point(gateX-gate*.19,pathEnd),landing=point(door,facade+.50);
  line(world,...entry,...landing,Math.min(1.55,gate*.40),.17,'#ac9982',.085);
  if(style==='garden villa'){disk(-u,.32,v,Math.min(1.75,w*.10),Math.min(1.45,w*.08),.58,'#82926a');}
  roofZ=rz;roofW=w*.94;roofD=rear;
 }
 // Rooftop servicing sits on the occupied rear wing, including on L-shaped plots.
 if(old){
  if(salt>.35&&roofW>2.65&&roofD>1.7){
   const [cx,cz]=point(roofX,roofZ);
   const y=h+.21,wood=age>.5?'#835134':'#73503a';
   for(const u of [-.96,.96])for(const v of [-.47,.47]){
    disk(roofX+u,y+.11,roofZ+v,.047,.069,.22,wood);
    disk(roofX+u,y+.29,roofZ+v,.069,.043,.14,wood);
    disk(roofX+u,y+.405,roofZ+v,.057,.068,.125,wood);
    disk(roofX+u,y+.474,roofZ+v,.072,.056,.035,'#b58955');
   }
   for(const v of [-.47,.47])put(roofX,y+.403,roofZ+v,1.92,.084,.068,wood);
   for(const u of [-.96,.96])put(roofX+u,y+.403,roofZ,.074,.084,.94,wood);
   put(roofX,y+.435,roofZ,1.92,.055,.94,'#ffffff');
   shapes.at(-1).profile='charpaiWeave';
   if(!newPlaces.charpai)newPlaces.charpai=[cx,cz,y,rot];
  }
 }else if(age>.67){disk(roofX-roofW*.25,h+.72,roofZ,Math.min(1.1,roofW*.13),Math.min(1.05,roofW*.12),1.4,'#696b61',10);}
 else if(age>.30){put(roofX,h+.43,roofZ,roofW*.39,.16,roofD*.46,'#44596a');shapes.at(-1).pitch=-.15;}
 else {put(roofX,h+.83,roofZ,roofW*.27,1.66,roofD*.35,trim);}
 const building={x,z,w,d,h,type,rot,style,parts,plot};footprints.push(building);buildCount++;
 if(!architectureSites.has(style)&&w>13&&d>13)architectureSites.set(style,building);
}

// Assemble the active facade detail set only when a camera crosses a 12 m cell.
const facadeView={key:'',items:[]};
function closeFacades(){
 const radius=75*budgets[env.quality].lod+30;
 const visible=eye[1]<radius,ix=Math.floor(eye[0]/12),iz=Math.floor(eye[2]/12);
 const key=visible?[ix,iz,env.quality].join('/'):'distant';
 if(key===facadeView.key)return facadeView.items;
 facadeView.key=key;const out=[];facadeView.items=out;if(!visible)return out;
 const x=ix*12+6,z=iz*12+6,seen=new Set();
 for(let i=Math.floor((x-radius)/60);i<=Math.floor((x+radius)/60);i++)
 for(let j=Math.floor((z-radius)/60);j<=Math.floor((z+radius)/60);j++)
 for(const b of navigation.cells.get(i+','+j)||[]){
  if(seen.has(b)||!b.parts||Math.hypot(b.x-x,b.z-z)>radius)continue;
  seen.add(b);const c=Math.cos(b.rot),s=Math.sin(b.rot);
  const put=(u,y,v,w,h,d,col,pitch=0)=>out.push({k:'b',x:b.x+c*u+s*v,z:b.z-s*u+c*v,y,w,h,d,col,rot:b.rot,pitch});
  const roof=b.parts.reduce((a,p)=>p.h>a.h?p:a),salt=stable(b.x,b.z);
  const wall=b.parts[0],front=wall.v+wall.d/2,side=wall.u+wall.w/2;
  // End walls and side elevations face courtyards and adjoining streets.
  for(const p of b.parts){
   const finish=p.h-p.base,levels=Math.max(1,Math.round(finish/3.4)),old=b.style==='courtyard haveli';
   if(b.type==='modern')continue;
   for(let floor=0;floor<levels;floor++){
    const y=p.base+(floor+.53)*finish/levels,height=Math.min(1.55,finish/levels*.51);
    for(const side of [-1,1]){
     const X=p.u+side*p.w*.5;
     for(const f of [-.23,.23]){
      const Z=p.v+p.d*f,width=Math.min(2.1,p.d*.26);
      put(X+side*.028,y,Z,.09,height+.21,width+.2,'#8e806d');
      put(X+side*.087,y,Z,.06,height,width,'#52696e');
      put(X+side*.132,y,Z,.075,height+.1,.095,'#b2a690');
      put(X+side*.21,y+height*.52+.12,Z,.48,.13,width+.43,'#baac96');
     }
    }
    if(p!==wall&&p.base===0){
     const Z=p.v+p.d/2;
     put(p.u,y,Z+.055,p.w*.64,height+.25,.13,'#726657');
     put(p.u,y,Z+.143,p.w*.55,height,.08,'#536c70');
     put(p.u,y+height*.58,Z+.27,p.w*.73,.14,.62,'#c3b297');
     if(old){for(let j=-2;j<=2;j++)put(p.u+j*p.w*.095,y,Z+.26,.075,height,.095,'#92735c');}
    }
   }
   for(const side of [-1,1])put(p.u+side*(p.w*.5-.09),p.h+.32,p.v,.17,.46,p.d,'#c2b39c');
   put(p.u,p.h+.33,p.v-p.d*.5+.09,p.w,.46,.17,'#b9a990');
  }
  if(b.type==='home'&&salt>.35){
   const z=front+.68,y=b.h*.56+.85;
   put(-b.w*.14,y,z,b.w*.36,.033,.033,'#837b68');
   for(let j=0;j<3;j++)put(b.w*(-.27+j*.10),y-.27,z,.54,.54,.05,['#ac8e81','#c3baa5','#859b9b'][j],.06*j);
   put(side+.15,wall.h*.56,wall.v-wall.d*.23,.07,.65,.65,'#afa695');
  }
  if(salt>.72){for(let j=0;j<3;j++)put(side+.10,wall.h*(.19+j*.12),wall.v+wall.d*.38,.028,.58+j*.22,.19+.08*j,'#a4947c');}
  if(b.style==='garden villa'){
   const wing=b.parts[1],v=wing.v+wing.d*.50;
   const patio=-Math.sign(wing.u)*b.w*.27;
   put(patio,.72,b.d*.20,1.22,.12,.76,'#9e866d');put(patio,.39,b.d*.20,.15,.58,.15,'#76685a');
   for(const side of [-1,1]){put(patio+side*1.03,.50,b.d*.20,.54,.12,.55,'#a28b70');put(patio+side*1.03,.26,b.d*.20,.18,.42,.27,'#81725f');}

   put(wing.u,1.22,v+.13,wing.w*.78,2.4,.12,'#776951');
   for(let j=0;j<5;j++)put(wing.u,.43+j*.36,v+.22,wing.w*.74,.045,.08,'#a79981');
   put(wing.u,.15,v+.55,wing.w*.88,.28,1.05,'#b8ac9a');
  }
  if(b.style==='courtyard haveli'){
   const p=b.parts[1],Z=p.v+p.d/2+.41,Y=p.h*.67;
   put(p.u,Y-.91,Z,p.w*.76,.19,.83,'#997957');
   for(const side of [-1,1])put(p.u+side*p.w*.32,Y,Z,.18,1.76,.51,'#9e846a');
   put(p.u,Y+.90,Z,p.w*.8,.21,.9,'#ae9275');
  }

  put(side+.22,wall.h*.67,wall.v,.44,.65,1.1,'#a7a393');
  for(let i=-2;i<=2;i++)put(side+.45,wall.h*.67+i*.085,wall.v,.035,.035,.85,'#6d726c');
  put(side+.06,wall.h*.32,wall.v+.62,.12,wall.h*.64,.12,'#8e887b');
  if(salt>.62){
   const u=roof.u+roof.w*.28,v=roof.v-roof.d*.17;
   put(u,roof.h+.42,v,.11,.84,.12,'#787971');
   put(u,roof.h+.93,v,.86,.12,.89,'#c8c5b7',-.67);
   put(u,roof.h+1.12,v+.3,.065,.46,.06,'#817f72',-.5);
  }
  if(b.style==='courtyard haveli'||b.style==='terrace house'){
   const u=-b.w*.30;
   for(let i=0;i<9;i++)put(u,b.h*.24*(i+1)/9,front+.65+(8-i)*.24,b.w*.13,b.h*.48*(i+1)/9,.25,'#a69a85');
  }
  if(b.style==='garden villa'){
   for(let i=-1;i<=1;i++)put(roof.u+i*.72,roof.h+.30,roof.v+roof.d*.30,.61,.6,.62,'#889073');
  }
 }
 return out;
}
function architectureView(style){
 const b=architectureSites.get(style);if(!b)return;
 cam.street=false;cam.target=[b.x,b.h*.37,b.z];cam.yaw=b.rot+.54;cam.pitch=.39;cam.dist=Math.max(33,b.w*2.1);
}

const boundedParcels=[];
function clipParcel(poly,nx,nz,limit){
 const result=[];
 for(let i=0;i<poly.length;i++){
  const a=poly[i],b=poly[(i+1)%poly.length],da=a[0]*nx+a[1]*nz-limit,db=b[0]*nx+b[1]*nz-limit;
  if(da<=0)result.push(a);
  if((da<0)!==(db<0)){const t=da/(da-db);result.push([a[0]+(b[0]-a[0])*t,a[1]+(b[1]-a[1])*t]);}
 }
 return result;
}
function subdivideBlock(l,r,t,b,first){
 const lots=footprints.slice(first);if(!lots.length)return;
 const block=[P(l+1,t+1),P(r-1,t+1),P(r-1,b-1),P(l+1,b-1)];
 for(const site of lots){
  let cell=block;
  for(const other of lots){
   if(site===other)continue;
   const nx=other.x-site.x,nz=other.z-site.z;
   cell=clipParcel(cell,nx,nz,nx*(site.x+other.x)/2+nz*(site.z+other.z)/2);
  }
  if(cell.length<3)continue;
  const y=.103,color=site.type==='home'?(stable(site.z,site.x)>.5?'#a2a488':'#b6ab94'):'#b7aa96';
  const ground=cell.map(p=>[p[0]+(site.x-p[0])*.015,y,p[1]+(site.z-p[1])*.015]);
  for(let j=1;j<ground.length-1;j++)face3(ground[0],ground[j+1],ground[j],color);
  boundedParcels.push({x:site.x,z:site.z,cell,color});
 }
}
