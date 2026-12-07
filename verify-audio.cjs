// Exercise audio routing without requiring a speaker or a browser device.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
let sources=0,closed=false,release;
function param(){return {value:0,setTargetAtTime(v){assert(Number.isFinite(v));this.value=v;}};}
function node(extra={}){return {connect(){},disconnect(){},...extra};}
class TestAudio {
 constructor(){this.sampleRate=8000;this.currentTime=1;this.destination=node();}
 createGain(){return node({gain:param()});}createStereoPanner(){return node({pan:param()});}
 createBiquadFilter(){return node({frequency:param()});}
 createBuffer(ch,len){return {getChannelData:()=>new Float32Array(len)};}
 createBufferSource(){return node({playbackRate:param(),start(){sources++;},stop(){sources--;}});}
 createOscillator(){return node({frequency:param(),start(){sources++;},stop(){sources--;}});}
 async resume(){}close(){closed=true;}
}
const win={AudioContext:TestAudio,addEventListener(k,fn){if(k==='pagehide')release=fn;}};
const code=fs.readFileSync(path.join(__dirname,'sound.js'),'utf8');
const run=new Function('window','assert','sourceCount','releaseAudio',`
const climateState={seed:7,mode:'live',weather:{rain:.7,wind:.5}},env={clock:25},air={dark:.45};
const eye=[0,2,0],cam={yaw:.4,street:true},life={tea:{x:2,z:0}},newPlaces={construction:[3,1]},highStreet=null,waterSegments=[{a:[0,3]}];
const parks=[{x:1,z:2}],quarters=[],cars=[{kind:'bus',velocity:8},{kind:'bike',velocity:4},{kind:'car',velocity:3},{kind:'rickshaw',velocity:6}],curveAt=()=>({p:[1,0,2]}),activityAt=()=>1,liveEffects=()=>[{x:1,z:2}];
const document={getElementById:()=>({value:'.5'})};
`+code+`
return (async()=>{
 assert.equal(soundscape.ctx,null);assert(await enableSound());assert.equal(sourceCount(),20);
 updateSound();assert(soundscape.master.gain.value>0);
 assert(soundscape.voices.every(v=>Number.isFinite(v.gain.gain.value)&&Math.abs(v.pan.pan.value)<=1));
 const voice=name=>soundscape.voices.find(v=>v.name===name);
 assert(voice('rickshaw').gain.gain.value>0&&voice('rickshaw').src.playbackRate.value>1);
 for(const k of ['rickshaw','teacups','diesel','crickets'])assert(voice(k).gain.gain.value>0);
 const cruisePitch=voice('bus').src.frequency.value;
 assert(voice('tyres').gain.gain.value>0);
 cars.forEach(v=>v.velocity=0);soundscape.ctx.currentTime+=.2;updateSound();
 assert(voice('bus').src.frequency.value<cruisePitch);
 assert(voice('brakes').gain.gain.value>0);assert.equal(voice('tyres').gain.gain.value,0);
 soundscape.ctx.currentTime+=1;updateSound();assert.equal(voice('brakes').gain.gain.value,0);
 assert(!(await enableSound()));assert.equal(soundscape.master.gain.value,0);
 assert(await enableSound());assert.equal(sourceCount(),20);releaseAudio();assert.equal(sourceCount(),0);
})();`);
run(win,assert,()=>sources,()=>release()).then(()=>{assert(closed);console.log('Audio routing, mute, source reuse and disposal passed in a test audio context.');}).catch(e=>{console.error(e);process.exitCode=1;});
