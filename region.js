// The outer landscape is scenery. It owns no research edges, traffic agents or services.
const ruralColors=['#92926c','#a59b79','#9d9c73','#909577','#b2a487','#a4a380'];
const foliageColors=['#728263','#66785b','#798a69','#869074','#637956','#788461'];
function regionalLandscape(){
 // The outer apron extends past the camera far plane while leaving the underpass open.
 for(const side of [-1,1]){box(world,side*15750,-1.05,0,19500,.5,51000,'#a29e85');box(world,0,-1.05,side*15750,12000,.5,19500,'#a29e85');}
 const spacing=230,half=27,edge=10;
 const node=(i,j)=>[(i-.5)*spacing+(stable(i,j)-.5)*65,.035,(j-.5)*spacing+(stable(j+7,i)-.5)*70];
 for(let i=-half;i<=half;i++)for(let j=-half;j<=half;j++){
  if(Math.abs(i)<edge&&Math.abs(j)<edge)continue;
  const a=node(i,j),b=node(i+1,j),c=node(i+1,j+1),d=node(i,j+1);
  const color=ruralColors[Math.floor(stable(i+43,j)*ruralColors.length)];
  face3(a,d,c,color);face3(a,c,b,color);
  const far=Math.max(Math.abs(i),Math.abs(j));
  if(far<20)addFieldDetail(a,b,c,d,i,j);if(far>21)continue;
  if(stable(i,j+8)>.72){
   const angle=Math.atan2(b[2]-a[2],b[0]-a[0]);
   for(let k=1;k<=5;k++){
    const t=k/6,X=a[0]+(b[0]-a[0])*t,Z=a[2]+(b[2]-a[2])*t+12;
    if(Math.abs(X)<2320&&Math.abs(Z)<2320)continue;
    const h=3.1+stable(i+k,j)*5,w=9+stable(i,j+k)*10;
    box(world,X,h/2,Z,w,h,11,'#b5a58d',-angle);
    box(world,X,h+.18,Z,w+.6,.36,11.5,'#948b7e',-angle);
    if(k%2===0)dome(world,X+w*.6,3.6,Z+8,4,3.8,'#768367',4,8);
   }
  }
  // Field furrows and dirt paths stop short of the experimental network.
  if(far>11&&far<18&&stable(i+14,j)>.57){
   line(world,a[0],a[2],b[0],b[2],3.4,.085,'#b7aa8d',.08);
   for(let k=1;k<=3;k++){const f=k/4;
    line(world,a[0]*(1-f)+d[0]*f,a[2]*(1-f)+d[2]*f,b[0]*(1-f)+c[0]*f,b[2]*(1-f)+c[2]*f,1.5,.08,'#a2a17b',.05);}
  }
 }
 // Continue the existing peripheral arterials visually from their terminal junctions.
 for(const [u,v,du,dv] of [[-1820,-2170,-.06,-1],[1645,2170,.11,1],[2170,1220,1,.16],[-2170,-520,-1,-.07]]){
  const start=P(u,v);let prev=start;
  for(let k=1;k<=14;k++){
   const t=k*245,offset=58*Math.sin(k*.38),next=[start[0]+du*t+dv*offset,start[1]+dv*t-du*offset];
   line(world,...prev,...next,17,.145,'#77796e',.15);
   line(world,...prev,...next,.38,.235,'#c7bda6',.02);prev=next;
  }
 }
}
function streetSurface(r){
 if(r.kind||r.bridge||r.len<18||r.w<7||r.w>35)return;
 // Concrete gutter strips and transverse joints on both sides of arterial streets.
 if(r.major && r.len>20){
  const dx=(r.x2-r.x1)/r.len,dz=(r.z2-r.z1)/r.len,ang=Math.atan2(dx,dz);
  for(const side of [-1,1]){
   const edge=side*(r.w*.5-.18);
   const place=(along,y,width,depth,color)=>box(world,r.x1+dx*along+dz*edge,y,r.z1+dz*along-dx*edge,width,.022,depth,color,ang);
   place(r.len*.5,.226,.31,r.len-3,'#8c8779');
   for(let at=4;at<r.len-2;at+=6)place(at,.24,.30,.045,'#554f45');
  }
 }
 const n=stable(r.x1+55,r.z1);if(n>.32)return;
 const u=(r.x2-r.x1)/r.len,v=(r.z2-r.z1)/r.len,rot=Math.atan2(u,v);
 const t=.3+stable(r.z2,r.x2)*.4,side=n<.16?1:-1;
 const X=r.x1+u*t*r.len,Z=r.z1+v*t*r.len;
 const put=(off,along,w,d,y,col)=>box(world,X+v*off+u*along,y,Z-u*off+v*along,w,.014,d,col,rot);
 const offset=side*r.w*.25;
 if(n<.11){put(offset,0,1.9+2*n,3.8,.229,'#596063');
  put(offset-.58,0,.11,3.65,.239,'#616566');}
 else if(n<.20){cyl(world,X+v*offset,.235,Z-u*offset,.36,.36,.025,'#67665e',12);}
 else{put(side*(r.w/2-.42),0,.48,.95,.236,'#5e615b');
  for(let i=-2;i<=2;i++)put(side*(r.w/2-.42),i*.15,.38,.044,.248,'#383e3c');}
}
function broadleafTree(x,z,h,tone,roll){
 const eucalyptus=roll<.20,banyan=roll>.70;
 const flowering=roll>.36&&roll<.41,peepal=roll>=.41&&roll<.55;
 const crown=eucalyptus?.20:banyan?.43:peepal?.38:.32,tiers=eucalyptus?4:banyan?5:4;
 const lean=stable(x+1,z)*Math.PI*2;
 for(let i=0;i<tiers;i++){
  const a=lean+i*2.39996,r=(i===0?.05:eucalyptus?.11:.21)*h;
  const X=x+Math.cos(a)*r,Z=z+Math.sin(a)*r;
  const Y=h*(eucalyptus?.47+i*.095:.57+(i%2)*.09);
  rampSlab([x,z,h*.39],[X,Z,Y],.17,.20,'#867967');
  const size=h*crown*(.76+stable(x+i,z)*.34);
  dome(world,X,Y-.17*size,Z,size,size*(eucalyptus?1.53:.86),foliageColors[(tone+i)%foliageColors.length],5,9);
  shapes.at(-1).crown=true;shapes.at(-1).rot=a;
  // Offset smaller branches break the continuous dome silhouette.
  if(size>1.75){
   for(const side of [-1,1]){
    const theta=a+side*1.12,frac=.62+.12*stable(i+side,x);
    dome(world,X+Math.cos(theta)*size*frac,Y-size*.09,Z+Math.sin(theta)*size*frac,
      size*.46,size*(eucalyptus?.68:.42),foliageColors[(tone+i+(side>0?1:0))%foliageColors.length],4,8);
    shapes.at(-1).crown=true;shapes.at(-1).rot=theta;
   }
  }
  if(flowering&&i%2===0){dome(world,X+.37*size,Y+.45*size,Z,.61*size,.37*size,'#b69a9c',4,8);}
  if(peepal&&i===2){dome(world,X,Y-.29*size,Z+.52*size,.66*size,.64*size,'#78865c',4,8);}
  if(banyan&&i%2) cyl(world,X,h*.31,Z,.07,.05,h*.55,'#827565',6);
 }
}
function shadeFrontage(){
 const h=highStreet;if(!h)return;
 const labels=['نان بائی · BAKERY','دوا خانہ · PHARMACY','چائے · TEA ROOM','کریانہ · GROCER'];
 [607,591,575,559].forEach((u,i)=>{
  const p=P(u,-127),next=P(u+1,-127),rot=Math.atan2(p[1]-next[1],next[0]-p[0]),cs=Math.cos(rot),sn=Math.sin(rot);
  const at=(U,V)=>[p[0]+cs*U+sn*V,p[1]-sn*U+cs*V];
  const put=(U,Y,V,w,h,d,col)=>{const q=at(U,V);box(world,q[0],Y,q[1],w,h,d,col,rot);};
  // The timber screen is above the shop fascia and clear of the public path.
  for(let j=-2;j<=2;j++){put(j*2.24,5.68,3.87,1.64,1.79,.22,'#5c625b');
   for(let k=-1;k<=1;k++)put(j*2.24+k*.52,5.64,4.04,.12,1.82,.17,'#886b51');}
  put(0,4.62,4.05,12.4,.23,1.4,'#b5a085');
  const sign=at(0,4.56);signs.push({x:sign[0],y:3.18,z:sign[1],rot,w:11,h:.7,color:['#735a40','#416756','#825b44','#52646a'][i],label:labels[i]});
 });
}
function marketPavement(){
 const colors=['#92765e','#6d735c','#ae8664','#6c7b78'];
 [607,591,575,559].forEach((u,i)=>{
  const q=P(u,-127),t=P(u+1,-127),rot=Math.atan2(q[1]-t[1],t[0]-q[0]),c=Math.cos(rot),s=Math.sin(rot);
  const at=(a,b)=>[q[0]+a*c+b*s,q[1]-a*s+b*c];
  const put=(a,y,b,w,h,d,col,r=rot)=>{const p=at(a,b);box(world,p[0],y,p[1],w,h,d,col,r);};
  for(let j=0;j<=12;j++)put(j*1.2-7.2,.356,6.46,.026,.018,4.7,'#a99c88');
  put(0,.355,7.95,15.8,.014,.026,'#a89985');
  put(0,.354,5.75,15.8,.017,.027,'#b0a18a');
  // A blade sign reads from along the footway, with lettering on both faces.
  const a=-5.7,b=4.91,p=at(a,b);
  put(a,3.95,b,.18,1.24,1.34,colors[i]);put(a,4.68,b,.09,.11,1.52,'#615f55');
  for(const side of [-1,1]){
   signs.push({x:p[0]+side*c*.103,z:p[1]-side*s*.103,y:3.96,w:1.27,h:1.14,rot:rot+side*Math.PI/2,color:colors[i],label:['نان','دوا','چائے','دکان'][i]});
  }
  // Keep the 2.8 m pedestrian route clear. Furniture occupies the shop-side recess.
  if(i===0||i===3){
   for(let j=0;j<3;j++){const a=1.1+j*1.04;put(a,.62,4.77,.94,.52,.77,'#967a59');
    for(let k=-1;k<=1;k++){const p=at(a+k*.24,4.77);dome(world,p[0],.94,p[1],.15,.13,['#b89b59','#889058','#b38159'][j],3,7);}}
  }else if(i===2){
   for(const a of [-1.3,1.5]){const p=at(a,4.9);
    cyl(world,p[0],.98,p[1],.55,.55,.095,'#987b60',10);
    cyl(world,p[0],.66,p[1],.07,.09,.66,'#696459',7);
    for(const d of [-1,1])put(a+d*.77,.61,4.92,.48,.49,.49,'#817260');}
  }
  for(const a of [-4,4]){put(a,5.23,3.91,.89,.57,.53,'#b2ab99');
   for(let j=-1;j<=1;j++)put(a,5.24+j*.10,4.185,.67,.035,.04,'#716f64');}
 });
}
