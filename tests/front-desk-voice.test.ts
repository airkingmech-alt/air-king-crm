// @ts-nocheck -- deterministic browser speech fixtures
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

function setup(){
  const data = {voices:[], lines:[], starts:0, cancels:0, aborts:0};
  const callbacks = new Set();
  const script = readFileSync(new URL('../client/public/book/demo.js',import.meta.url),'utf8').replace(/^export /gm,'');
  const ctx={
    setTimeout,clearTimeout,Option:class{}, SpeechSynthesisUtterance:class{constructor(text){this.text=text}},
    speechSynthesis:{
      getVoices(){return data.voices},speak(line){data.lines.push(line)}, cancel(){data.cancels++},
      addEventListener(_,f){callbacks.add(f)}, removeEventListener(_,f){callbacks.delete(f)}
    },
    SpeechRecognition:class{start(){ data.starts++;this.onstart() }abort(){ data.aborts++ }}
  };
  const api=runInNewContext(script+'\n;({luciVoices,installVoiceSelector,createDemo})',ctx);
  return {...api,data,refresh(){for(const fn of [...callbacks])fn()}};
}
const voices=['Microsoft David','Microsoft Zira','Google US English','Microsoft Jenny Online (Natural) - English (United States)','Unknown'].map((name,i)=>({name,lang:'en-US',voiceURI:String(i)}));
test('Luci prefers natural female speech and never silently switches to a male system default',()=>{
  const {luciVoices}=setup();
  assert.equal(luciVoices(voices)[0].name,voices[3].name);
  assert.equal(luciVoices(voices.slice(0,3))[0].name,'Google US English');
  assert.equal(luciVoices([{name:'Samantha',lang:'en_US'}])[0].name,'Samantha');
  assert.equal(luciVoices([voices[0],voices[4],{name:'Microsoft Jenny',lang:'fr-FR'}]).length,0);
});
test('a user can preview, stop and select another voice without starting the microphone',async()=>{
  const {data,refresh,installVoiceSelector,createDemo}=setup();
  const play={},select={replaceChildren(){},add(){}},msg={};
  const stop=installVoiceSelector({select,play,message:msg,greeting:()=>"Hi, I'm Luci."});
  assert.equal(play.disabled,true);
  data.voices=voices;refresh();assert.equal(play.disabled,false);
  play.onclick();
  assert.equal(data.lines[0].voice,voices[3]);
  assert.match(data.lines[0].text,/Lucy/);assert.equal(data.starts,0);
  stop();assert.equal(data.cancels,1);
  select.value='2';select.onchange();
  const session=createDemo({});
  await session.start();session.say('How can I help?');
  assert.equal(data.lines[1].voice,voices[2]);
  await session.close();assert.equal(data.cancels,2);assert.equal(data.aborts,1);
});
test('delayed voices load safely and never play after the caller hangs up',async()=>{
  const {data,refresh,createDemo}=setup();
  const s=createDemo({}); await s.start();
  s.say('Hi');assert.equal(data.lines.length,0);
  data.voices=voices;refresh();
  assert.equal(data.lines.length,1);
  data.voices=[]; s.say('Another question');
  await s.close();data.voices=voices;refresh();
  assert.equal(data.lines.length,1);
});
