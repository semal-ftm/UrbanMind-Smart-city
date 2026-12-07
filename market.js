// Street furniture follows the local facade, leaving the centre of the footway clear.
function furnishBazaarShop(x, z, angle, index) {
  const c = Math.cos(angle), s = Math.sin(angle);
  function part(u, y, v, w, h, d, color) {
    box(world, x + u*c + v*s, y, z - u*s + v*c, w, h, d, color, angle);
  }
  const paper = '#e8d9ae', timber = '#886044';
  if (index % 3 === 0) {
    // Fruit crates with raised sides and separate rows of citrus and guavas.
    for (let crate = 0; crate < 3; crate++) {
      const u = -3.8 + crate * .84;
      part(u, .49, 1.95, .8, .41, .64, timber);
      for (const edge of [-1, 1]) part(u, .77, 1.95 + edge*.30, .8, .12, .06, timber);
      for (let col = 0; col < 4; col++) for (const row of [-1, 1]) {
        const a = u + (col-1.5)*.17, b = 1.95 + row*.13;
        dome(world,x+a*c+b*s,.73,z-a*s+b*c,.103,.14,['#d28b36','#96a555','#d9ae4f'][crate],3,6);
      }
    }
  } else if (index % 3 === 1) {
    // A bookseller's trestle and uneven stacks of cloth-bound books.
    for (const u of [-3.7,-2.1]) part(u,.64,1.94,.11,.78,.62,timber);
    part(-2.9,1.05,1.94,2.04,.12,.75,timber);
    for (let stack=0;stack<4;stack++) for (let n=0;n<2+stack%3;n++) {
      const u=-3.6+stack*.46, y=1.15+n*.10;
      part(u,y,1.94,.35,.09,.48,paper);
      part(u,y+.045,1.94,.37,.02,.50,['#5c7771','#a75746','#50677d'][(stack+n)%3]);
    }
  } else {
    for (let bolt=0;bolt<7;bolt++) {
      const u=-4+bolt*.42;
      part(u,.83,1.48,.36,.13*(1+bolt%3),.9,['#835169','#c39350','#547c76','#7a8296'][bolt%4]);
    }
  }
  // Recessed iron drain grille at the pavement edge.
  part(3.8,.355,6.75,1.15,.035,.52,'#504e44');
  for (let bar=0;bar<8;bar++) part(3.32+bar*.137,.38,6.75,.05,.025,.48,'#898579');
}

const marketWorks = {road:null, closed:false};
function installMarketWorks() {
  const panel=document.getElementById('marketWorks');
  const button=document.getElementById('worksToggle');
  if (window.__OSM__) {panel.hidden=true;return;}
  const [x,z]=P(-620,120);
  // Choose a two-way street with a genuine onward turn at both ends.
  const alternatives=(r,k)=>(nodes.get(k)||[]).some(e=>e.r!==r && e.r.w>=8 && !e.r.kind);
  const distance=r=>Math.hypot((r.x1+r.x2)/2-x,(r.z1+r.z2)/2-z);
  marketWorks.road=roads.filter(r=>!r.oneWay && !r.kind && !r.bridge && r.w>=8 && r.len>=12 &&
    alternatives(r,r.a) && alternatives(r,r.b)).sort((a,b)=>distance(a)-distance(b))[0];
  if (!marketWorks.road) {panel.hidden=true;return;}
  button.onclick=()=>{
    marketWorks.closed=!marketWorks.closed;
    env.revision++;
    button.textContent=marketWorks.closed?'Reopen road':'Close road';
    button.setAttribute('aria-pressed',String(marketWorks.closed));
    document.getElementById('worksState').textContent=marketWorks.closed?
      'Closed to new traffic. Vehicles already inside may leave.':'Open to traffic.';
    visitCity('marketworks');
  };
}
function drawMarketBarriers(dot) {
  if (!marketWorks.closed) return;
  const r=marketWorks.road, angle=Math.atan2(r.x2-r.x1,r.z2-r.z1);
  // Guard the incoming lane at each end, allowing outbound vehicles to clear.
  for (const side of [-1,1]) {
    const [x,y,z]=roadSample(r,side,1.8/r.len,0);
    const c=Math.cos(angle),s=Math.sin(angle);
    for (const offset of [-.78,.78]) {
      dot(x+offset*c,y+.41,z-offset*s,.12,.8,.14,'#565c56',angle);
      dot(x+offset*c,y+.16,z-offset*s,.35,.16,.52,'#4e534f',angle);
    }
    for (let i=-2;i<=2;i++) dot(x+i*.43*c,y+.85,z-i*.43*s,.43,.34,.12,i%2?'#e2d9bb':'#b95335',angle);
  }
}
