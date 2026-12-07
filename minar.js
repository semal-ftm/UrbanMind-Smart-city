// Local metres measured from the monument garden. The shared triangle surfaces
// appear in both the WebGL scene and the offline Canvas renderer.
function minar(x,z){
 const surfaceStart=landscape.length;
 const start=life.treeGroups.length;
 garden(x,z,150,155,.0019);
 for(const tree of life.treeGroups.slice(start)){
  const dx=tree.x-x,dz=tree.z-z,r=Math.hypot(dx,dz);
  if(r>=51)continue;
  const scale=(53+8*stable(tree.x,tree.z))/r-1;
  tree.x+=dx*scale;tree.z+=dz*scale;
  for(const part of tree.parts){part.x+=dx*scale;part.z+=dz*scale;}
 }
 newPlaces.minar=[x,z];
 placeBoard(x+5,z+63,'Minar-e-Pakistan','مینارِ پاکستان',0,'#694338');
 const polar=(angle,r,y)=>[x+Math.sin(angle)*r,y,z+Math.cos(angle)*r];
 function quad(a,b,c,d,color){face3(a,b,c,color);face3(a,c,d,color);}
 function ring(y,h,lower,upper,color){
  const n=40;
  for(let i=0;i<n;i++){
   const a=i*TAU/n,b=(i+1)*TAU/n;
   quad(polar(a,lower,y),polar(b,lower,y),polar(b,upper,y+h),polar(a,upper,y+h),color);
   face3([x,y+h,z],polar(a,upper,y+h),polar(b,upper,y+h),color);
  }
 }
 // Opposing crescent pools narrow to a point at each end.
 for(const side of [0,Math.PI]){
  const edge=(t,u,y)=>polar(side+(t-.5)*2.56,43+(u-.5)*7.2*Math.sin(Math.PI*t),y);
  for(let j=0;j<48;j++)for(const [lo,hi,col] of [[0,.075,side?'#75645d':'#698477'],[.075,.925,'#76a49e'],[.925,1,side?'#75645d':'#698477']]){
   const a=j/48,b=(j+1)/48;
   quad(edge(a,lo,.61),edge(b,lo,.61),edge(b,hi,.61),edge(a,hi,.61),col);
  }
 }
 // Four stepped platforms with increasingly pale stone towards the tower.
 const stone=['#9d9587','#b7ada0','#d0c7b9','#e3ddd0'];
 for(let tier=0;tier<4;tier++){
  const top=.62+(tier+1)*1.8;
  for(let step=0;step<8;step++){
   const radius=40-tier*4.6-step*.36,y=top-(7-step)*.225;
   const corner=(i,h)=>polar(i*TAU/10,radius*(i%2?.74:1),h);
   for(let i=0;i<10;i++){
    const a=corner(i,y),b=corner(i+1,y);
    quad(corner(i,y-.225),corner(i+1,y-.225),b,a,stone[tier]);
    face3([x,y,z],a,b,stone[tier]);
   }
  }
 }
 // Ten folded concrete shells. The central span rises clear of the terrace
 // while the two springing points meet the stone on either side.
 for(let bay=0;bay<10;bay++){
  const center=bay*TAU/10;
  const shell=(u,v,drop=0)=>{
   const arch=Math.sin(Math.PI*u),a=center+(u-.5)*TAU/10;
   const toe=15.6+4*arch;
   return polar(a,5+(toe-5)*v,17.0+(7.82+8.9*arch-17)*v-1.9*Math.sin(Math.PI*v)-drop);
  };
  for(let i=0;i<12;i++){
   const u=i/12,w=(i+1)/12;
   for(let j=0;j<5;j++){
    const a=j/5,b=(j+1)/5;
    quad(shell(u,a),shell(w,a),shell(w,b),shell(u,b),'#e4dfd3');
   }
   quad(shell(u,1),shell(w,1),shell(w,1,.40),shell(u,1,.40),'#b9b4a8');
  }
 }
 ring(7.82,9.2,5.1,4.15,'#afa99d');
 // Recessed glazing between continuous pale structural ribs.
 const levels=[[16.9,4.3],[25,3.95],[38,3.35],[49.5,2.95],[57.8,2.57],[63.2,2.20]];
 for(let j=1;j<levels.length;j++){
  const [y,r]=levels[j-1],[h,s]=levels[j];
  ring(y,h-y,r-.29,s-.29,'#596668');
  for(let i=0;i<12;i++){
   const a=i*TAU/12;
   for(const [l,u,depth,col] of [[-.095,.095,0,'#e4dfd4'],[-.125,-.095,-.1,'#c4beb0'],[.095,.125,-.1,'#c4beb0']]){
    quad(polar(a+l,r+depth,y),polar(a+u,r+depth,y),polar(a+u,s+depth,h),polar(a+l,s+depth,h),col);
   }
  }
 }
 for(const [y,r] of [[24.5,5.1],[39,4.65],[50,4.8],[58.1,3.85],[63.0,3.35]]){
  ring(y,.72,r-.85,r,'#ccc6b8');ring(y+.72,.26,r,r,'#ebe6db');
  for(let i=0;i<24;i++){
   const a=i*TAU/24,b=(i+1)*TAU/24,A=polar(a,r-.12,0),B=polar(b,r-.12,0);
   cyl(world,A[0],y+1.30,A[2],.064,.064,.70,'#7b807c',6);
   line(world,A[0],A[2],B[0],B[2],.10,y+1.64,'#989d98',.09);
  }
 }
 for(let i=0;i<10;i++){
  const a=i*TAU/10,p=polar(a,1.98,0);
  cyl(world,p[0],64.87,p[2],.17,.15,2.48,'#d9d7cc',8);
 }
 ring(65.98,.33,2.53,2.64,'#bfc4be');
 dome(world,x,66.31,z,2.55,2.12,'#c2cac9',8,24);
 cyl(world,x,69.22,z,.17,.04,1.58,'#89928e',10);
 for(let i=surfaceStart;i<landscape.length;i++)landscape[i].monument=true;
 buildCount++;
}
