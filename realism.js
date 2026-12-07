// Coordinates are metres. All imagery ships with the city and shares two GPU textures.
function cityMaterials(T) {
  const loader=new T.TextureLoader(),contact=groundContactTexture(T);
  const surfaces=loader.load('assets/surfaces.jpg'), facades=loader.load('assets/facades.jpg');
  for (const texture of [surfaces,facades]) {
    texture.anisotropy=4;
    texture.flipY=false;
  }
  // Atlas samples use explicit derivatives so filtering is stable across tiled UV seams.
  const atlasCode=`
    vec3 citySample(sampler2D tex,vec2 cell,vec2 uv){
      vec2 scale=vec2(.4921875);
      #if __VERSION__ >= 300
      return textureGrad(tex,cell*.5+.00390625+fract(uv)*scale,dFdx(uv)*scale,dFdy(uv)*scale).rgb;
      #else
      return texture2D(tex,cell*.5+.00390625+fract(uv)*scale).rgb;
      #endif
    }`;
  function bind(mat,kind) {
    const prior=mat.onBeforeCompile.bind(mat), cache=mat.customProgramCacheKey();
    mat.onBeforeCompile=sh=>{
      prior(sh);
      sh.uniforms.cityContact={value:contact};sh.uniforms.citySurfaces={value:surfaces};sh.uniforms.cityFacades={value:facades};
      const inst=kind!=='terrain';
      sh.vertexShader=sh.vertexShader.replace('#include <common>','#include <common>\nvarying vec3 cityW,cityLocal,cityFace;varying float cityFamily;varying float streetWidth;')
        .replace('#include <project_vertex>',`#include <project_vertex>
          cityFace=normal;
          cityFamily=-1.;streetWidth=0.;
          ${inst?`vec3 cityDims=vec3(length(instanceMatrix[0].xyz),length(instanceMatrix[1].xyz),length(instanceMatrix[2].xyz));
            cityLocal=(position+vec3(.5))*cityDims;streetWidth=cityDims.x;
            cityW=(modelMatrix*instanceMatrix*vec4(transformed,1.)).xyz;
            ${kind==='building'?'cityFamily=cityFamilyIndex;':''}`:'cityW=(modelMatrix*vec4(transformed,1.)).xyz;cityLocal=cityW;'}`);
      if(kind==='building')sh.vertexShader=sh.vertexShader.replace('#include <common>','#include <common>\nattribute float cityFamilyIndex;');
      sh.fragmentShader=sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 cityW,cityLocal,cityFace;varying float cityFamily;varying float streetWidth;uniform sampler2D citySurfaces,cityFacades,cityContact;\n'+atlasCode);
      const pavement=`vec3 agg=citySample(citySurfaces,vec2(0,1),cityW.xz*.48);
        diffuseColor.rgb*=clamp(agg*3.5,.38,1.55);
        float repair=.5+.5*sin(cityW.x*.24+sin(cityW.z*.31))*cos(cityW.z*.16);
        float fromEdge=min(cityLocal.x,streetWidth-cityLocal.x);
        float dusty=(1.-smoothstep(0.,1.05,fromEdge))*(.72+.22*repair);
        float lanes=streetWidth>=20.?4.:2.;
        float laneWidth=streetWidth/lanes;
        float wheelTrack=abs(abs(mod(cityLocal.x,max(laneWidth,1.))-laneWidth*.5)-.68);
        float worn=(1.-smoothstep(.13,.60,wheelTrack))*(1.-smoothstep(.22,.88,length(fwidth(cityLocal.x))));
        diffuseColor.rgb*=.87+.14*repair-.075*worn;
        diffuseColor.rgb=mix(diffuseColor.rgb,vec3(.255,.215,.155),dusty*.27);`;
      const planting=`vec3 grass=citySample(citySurfaces,vec2(1),cityW.xz*.33);
        float earth=sin(cityW.x*.087+sin(cityW.z*.055)*2.)*cos(cityW.z*.065);
        diffuseColor.rgb*=clamp(grass*vec3(2.05,2.16,1.94),.32,1.35)*(.86+.14*earth);`;
      const plaster=`vec2 plane=abs(cityFace.x)>.5?vec2(cityLocal.z,-cityLocal.y):vec2(cityLocal.x,-cityLocal.y);
        bool clay=diffuseColor.r>1.45*diffuseColor.b && diffuseColor.r>1.23*diffuseColor.g;
        vec3 wall=citySample(citySurfaces,vec2(float(clay),0),plane*(clay?.41:.23));
        diffuseColor.rgb*=clay?mix(vec3(1.),clamp(wall*vec3(2.0,2.8,3.1),.48,1.32),.62):clamp(wall*1.53,.65,1.25);`;
      const elevations=`if(cityFamily>=0. && abs(cityFace.y)<.25 && cityFace.z<.5){
        vec2 bay=vec2(abs(cityFace.x)>.5?cityLocal.z:cityLocal.x,-cityLocal.y);
        vec2 tile=vec2(mod(cityFamily,2.),floor(cityFamily*.5));
        vec3 image=citySample(cityFacades,tile,bay/vec2(10.,6.2));
        diffuseColor.rgb=mix(diffuseColor.rgb,pow(image,vec3(2.2)),.93);
      }`;
      let code;
      if(kind==='road')code=pavement;
      else if(kind==='terrain')code=`if(diffuseColor.g>diffuseColor.r*1.025){${planting}}
        else{vec3 paving=citySample(citySurfaces,vec2(0),cityW.xz*.32);diffuseColor.rgb*=clamp(paving*1.5,.65,1.20);}`;
      else if(kind==='foliage')code=`float cluster=sin(cityW.x*4.+cityW.z*3.)*cos(cityW.y*6.-cityW.z*2.);
        float fade=1.-smoothstep(.06,.42,length(fwidth(cityW)));
        diffuseColor.rgb*=vec3(.84,.92,.77)*(.84+.12*cityFace.y+.13*cluster*fade);`;
      else if(kind==='glass')code=`vec2 bay=vec2(abs(cityFace.x)>.5?cityLocal.z:cityLocal.x,-cityLocal.y);
        if(abs(cityFace.y)<.25){vec3 windows=citySample(cityFacades,vec2(0,1),bay/vec2(10.,6.2));
        diffuseColor.rgb=mix(diffuseColor.rgb,pow(windows,vec3(2.2)),.49);}`;
      else code=`if(abs(cityFace.y)<.25){${plaster}}else if(cityFace.y>.65 && diffuseColor.g>diffuseColor.r*1.04 && diffuseColor.g>diffuseColor.b*1.3){${planting}}`+(kind==='building'?elevations:'');
      if(kind==='terrain'||kind==='solid'||kind==='road')code+=`
        if(cityW.y<1. && abs(cityFace.y)>.65){
         float occlusion=texture2D(cityContact,cityW.xz/5600.+.5).r;
         diffuseColor.rgb*=mix(vec3(.60,.67,.73),vec3(1.),occlusion*occlusion);
        }`;
      sh.fragmentShader=sh.fragmentShader.replace('#include <roughnessmap_fragment>',code+'\n#include <roughnessmap_fragment>');
    };
    mat.customProgramCacheKey=()=>cache+'-city19-'+kind;
  }
  return {bind,dispose(){surfaces.dispose();facades.dispose();contact.dispose();}};
}

// Keep a skyline across the full map while detailed district meshes stream in.
function cityOverviewMesh(T,geometry) {
  const masses=[];
  for(const b of footprints){
    if(!b.parts)continue;
    const c=Math.cos(b.rot||0),s=Math.sin(b.rot||0);
    for(const p of b.parts){
      masses.push({x:b.x+c*p.u+s*p.v,z:b.z-s*p.u+c*p.v,rot:b.rot||0,
        w:p.w,d:p.d,top:p.h,base:p.base,type:b.type});
    }
  }
  const material=new T.MeshStandardMaterial({roughness:.95});
  const overview=new T.InstancedMesh(geometry,material,masses.length);
  const dummy=new T.Object3D(),color=new T.Color();
  masses.forEach((p,i)=>{
    const h=p.top-p.base;
    dummy.position.set(p.x,p.base+h*.485,p.z);dummy.rotation.y=p.rot;
    dummy.scale.set(p.w*.96,h*.97,p.d*.96);dummy.updateMatrix();overview.setMatrixAt(i,dummy.matrix);
    color.set(p.type==='modern'?'#72858a':p.type==='old'||p.type==='bazaar'?'#ad8d74':'#b1a48f');
    color.multiplyScalar(.86+.18*stable(p.x,p.z));overview.setColorAt(i,color);
  });
  overview.computeBoundingSphere();overview.receiveShadow=true;return overview;
}

// Each original crown keeps its location and dimensions. Tilted leaf sprays give
// the existing silhouette gaps and coverage from above as well as from the street.
function leafSprayGeometry(T){
 const positions=[],uvs=[],normals=[];
 function spray(angle,y,span,height,tilt,offset){
  const ca=Math.cos(angle),sa=Math.sin(angle);
  for(const [u,v] of [[0,0],[1,0],[1,1],[0,0],[1,1],[0,1]]){
   const along=(u-.5)*span, across=offset+(v-.5)*tilt;
   positions.push(along*ca+across*sa,y+(v-.5)*height,-along*sa+across*ca);
   uvs.push(u,v);normals.push(sa*.36,.93,ca*.36);
  }
 }
 for(let j=0;j<5;j++)spray(j*2.4,.43,1.68,.94,.55,.22);
 spray(.6,.72,1.36,.32,1.28,0);
 const g=new T.BufferGeometry();
 g.setAttribute('position',new T.Float32BufferAttribute(positions,3));
 g.setAttribute('uv',new T.Float32BufferAttribute(uvs,2));
 g.setAttribute('normal',new T.Float32BufferAttribute(normals,3));
 return g;
}

// Bake low-frequency ground contact from the existing footprints once per scene.
function groundContactTexture(T){
 const canvas=document.createElement('canvas'),n=2048,span=5600;
 canvas.width=canvas.height=n;
 const ctx=canvas.getContext('2d');ctx.fillStyle='white';ctx.fillRect(0,0,n,n);
 ctx.translate(n/2,n/2);ctx.scale(n/span,n/span);
 for(const b of footprints){
  if(!(b.w>1&&b.d>1))continue;
  ctx.save();ctx.translate(b.x,b.z);ctx.rotate(-(b.rot||0));
  const rect=(u,v,w,d)=>{
   for(const [margin,alpha] of [[4,.055],[2.4,.085],[1,.18]]){
    ctx.fillStyle='rgba(22,28,33,'+alpha+')';
    ctx.fillRect(u-w/2-margin,v-d/2-margin,w+2*margin,d+2*margin);
   }
  };
  if(b.parts?.length){for(const p of b.parts)if(p.base<1)rect(p.u,p.v,p.w,p.d);}
  else rect(0,0,b.w,b.d);
  ctx.restore();
 }
 const tex=new T.CanvasTexture(canvas);tex.flipY=false;return tex;
}
