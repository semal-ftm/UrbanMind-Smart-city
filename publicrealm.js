// Block edges follow the same deformed grid as the carriageways.
function blockFootways(l,r,t,b){
 const inset=1.35;
 const edges=[
  [[l,t-inset],[r,t-inset]],[[l,b+inset],[r,b+inset]],
  [[l-inset,t],[l-inset,b]],[[r+inset,t],[r+inset,b]]
 ];
 for(const [a,b] of edges){
  const length=Math.hypot(b[0]-a[0],b[1]-a[1]),count=Math.ceil(length/14);
  let prev=P(...a);
  for(let i=1;i<=count;i++){
   const f=i/count, next=P(a[0]+(b[0]-a[0])*f,a[1]+(b[1]-a[1])*f);
   const mid=[(prev[0]+next[0])/2,(prev[1]+next[1])/2];
   if(buildable(...mid,2.55,Math.hypot(next[0]-prev[0],next[1]-prev[1]),Math.atan2(next[0]-prev[0],next[1]-prev[1]),.10)){
    line(world,...prev,...next,2.55,.19,i%3===0?'#b3a38e':'#b9aa95',.14);
   }
   prev=next;
  }
 }
}
function exchangeCourts(x,z,w,d){
 // The central axis is the existing tower entrance walk. Put the arcades to either side.
 const end=d/2-12;
 if(end<57 || w<105)return;
 const length=end-38,center=z+38+length/2,offset=Math.min(26,w*.18);
 for(const side of [-1,1]){
  const X=x+side*offset;
  box(world,X,.15,center,13,.30,length,'#b89576');
  box(world,X,.32,center,10,.06,length-1,'#d7c4a2');
  line(world,x,z+end-2,X,z+end-2,3.4,.18,'#c7b599',.15);
  for(let along=3;along<length-2;along+=6){
   const Z=z+38+along;
   for(const edge of [-1,1]){
    box(world,X+edge*4.4,2.26,Z,.46,3.9,.46,'#996849');
    box(world,X+edge*4.4,.60,Z,.82,.58,.82,'#b89370');
   }
   box(world,X,4.25,Z,9.8,.33,.34,'#78553c');
  }
  for(const edge of [-1,1])box(world,X+edge*4.4,4.16,center,.26,.38,length,'#78553c');
  for(let along=1;along<length-1;along+=.78)box(world,X,4.5,z+38+along,10,.14,.27,'#94714d');
  for(let along=7;along<length-5;along+=13)bench(X+side*2.7,z+38+along,-side*Math.PI/2);
 }
 newPlaces.arcadewalk=[x-offset,center];
}
function plantedSquares(){
 // Four parterres frame each garden's existing crosswalks. Heritage monument grounds
 // and small landscaped sites keep their authored designs.
 for(const p of parks){
  if(!p.neighborhood || p.w<47 || p.d<45)continue;
  const bedW=Math.min(p.w*.26,20),bedD=Math.min(p.d*.21,14);
  for(const side of [-1,1])for(const end of [-1,1]){
   const x=p.x+side*p.w*.28,z=p.z+end*p.d*.28;
   box(world,x,.55,z,bedW,.12,bedD,'#aa8c69');
   box(world,x,.635,z,bedW-.55,.07,bedD-.55,'#786a4c');
   for(const u of [-1,1])box(world,x+u*(bedW/2-.45),.80,z,.62,.32,bedD-.5,'#687551');
   for(const v of [-1,1])box(world,x,.80,z+v*(bedD/2-.45),bedW-.5,.32,.62,'#728056');
   for(let j=-1;j<=1;j++){
    const Z=z+j*bedD*.22;
    box(world,x,.74,Z,bedW-2,.22,.84,j===0?'#a4775f':'#88925e');
    for(let i=0;i<10;i++){
     const X=x+(i/9-.5)*(bedW-2.8);
     dome(world,X,.83,Z+.12*Math.sin(i+j),.28,.24,j===0?'#c68b78':'#baaa72',3,6);
    }
   }
  }
  if(!newPlaces.parterre)newPlaces.parterre=[p.x,p.z];
 }
}
