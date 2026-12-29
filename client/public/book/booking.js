import {parseRequest} from "./intent.js";
import {createDemo,installVoiceSelector} from "./demo.js";
import {createLive} from "./live.js";

const $=id=>document.getElementById(id);
const offline=window.AIR_KING_REVIEW||null;
const owner=!offline&&new URLSearchParams(location.search).get("preview")==="owner";
const preview=!!offline||owner;
const base="/api/public/front-desk";
const towns=["Lathrop","Plattsburg","Cameron","Gower","Kearney","Smithville","Lawson","Polo","Braymer","Turney","Trimble","Holt"];
const inputs=["issue","name","phone","street","city","zip","email"];
const order=["service","issue","date","time","street","city","zip","name","phone","email"];
const questions={service:"Is it your heating or cooling that’s giving you trouble?",issue:"What’s been going on with it?",date:"What day works best for you?",time:"Which time works best?",name:"What’s your first and last name?",street:"What’s the street address, including any unit number?",city:"Which town is that in?",zip:"What’s the five-digit ZIP code?",phone:"What’s the best number to reach you?",email:"Check the email address or leave it blank."};
const panes=["visit","details","reviewPane","result"];
const blank=()=>Object.fromEntries(order.map(k=>[k,""]));
let form=blank(),slots=[],period="morning",stage=0,week=0,review=null,serial=0,saving=false,working=false;
let live=false,voice=null,muted=false,idle,speech="",heard="",spokeAt=0,reading=false,spoke=false,fieldOverride="";
const today=()=>offline?.today||new Intl.DateTimeFormat("sv-SE",{timeZone:"America/Chicago"}).format(new Date());
const dates=()=>[...new Set(slots.map(s=>s.date))];
const matches=(t,p)=>!p||p==="any"||(p==="morning"?t<"12:00":t>="12:00");
const times=(date=form.date,p="any")=>slots.filter(s=>s.date===date&&matches(s.time,p)).map(s=>s.time);
const stamp=(d,opts={weekday:"long",month:"long",day:"numeric",year:"numeric"})=>new Date(d+"T12:00:00Z").toLocaleDateString("en-US",{...opts,timeZone:"UTC"});
const clock=t=>(Number(t.slice(0,2))%12||12)+t.slice(2)+(t<"12:00"?" AM":" PM");
const formatted=v=>"("+v.slice(0,3)+") "+v.slice(3,6)+"-"+v.slice(-4);
const issueAction=t=>parseRequest(t,{today:today(),date:form.date}).action;
const supports=(v,k)=>({
  service:["Heating repair","Cooling repair"].includes(v),issue:v.length>=3&&v.length<=500&&!/[<>]/.test(v),
  date:dates().includes(v),time:times().includes(v),name:/\p{L}.*\s+\p{L}/u.test(v)&&v.length<=90,
  street:/[a-z]/i.test(v)&&/\d/.test(v)&&v.length>=5&&v.length<=140,city:towns.includes(v),zip:/^6[3-5]\d{3}$/.test(v),
  phone:/^[2-9]\d{2}[2-9]\d{6}$/.test(v),email:!v||(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)&&v.length<=150)
})[k];
function needed(){return order.find(k=>!supports(form[k],k))||""}
const scrollForm=()=>{if(matchMedia("(max-width:800px)").matches&&!voice)$("steps").scrollIntoView({block:"start"})};
function notice(message=""){
  $("error").textContent=message;$("error").hidden=!message;
}
function say(message){
  $("reply").textContent=message;
  if(!live)voice?.say(message);
}
function blocked(text,title="Request a visit",kind=""){
  stop();clearReview();$("loading").hidden=$("flow").hidden=true;$("closed").hidden=false;
  $("closedTitle").textContent=title;$("reason").textContent=text;
  $("retry").textContent=kind?"Return to service form":"Try again";
  $("callback").hidden=kind==="emergency"||kind==="urgent";
  $("closed").querySelector(".primary").hidden=kind==="emergency";
}
function redirect(action){
  if(action==="emergency")blocked("If you suspect a gas leak, carbon monoxide, fire or another immediate danger, leave the area and call 911 from a safe location. Do not wait for an online appointment.","Get to safety first",action);
  else if(action==="urgent")blocked("Call Air King now for 24/7 assistance. Online bookings require at least 24 hours’ notice.","Need service right away?",action);
  else if(action==="manual")blocked("This calendar is for residential heating and cooling repairs. For other services, call or request a callback so we can set aside enough time.","Let’s find the right visit",action);
  else return false;
  return true;
}
async function api(path="",body,signal){
  if(preview)throw Error("The owner preview cannot submit a public booking.");
  const timeout=AbortSignal.timeout(16000);
  const init={cache:"no-store",signal:signal?AbortSignal.any([signal,timeout]):timeout};
  if(body)Object.assign(init,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
  let result,r;
  try{r=await fetch(base+path,init);result=await r.json()}
  catch{throw Error("Connection interrupted. Please call Air King to verify the appointment before trying again.")}
  if(!r.ok)throw Error(result.error||"Please call the office to schedule this visit.");
  return result;
}
function ownerSlots(){
  return new Promise((resolve,reject)=>{
    const finish=(values)=>{clearTimeout(timer);window.removeEventListener("message",receive);if(Array.isArray(values))resolve(values);else reject(Error("Open the preview from your signed-in Air King owner account."))};
    const receive=e=>{if(e.source===parent&&e.origin===location.origin&&e.data?.type==="front-desk:availability")finish(e.data.slots)};
    const timer=setTimeout(()=>finish(null),10000);
    if(parent===window){finish(null);return}
    window.addEventListener("message",receive);
    parent.postMessage({type:"front-desk:read-availability"},location.origin);
  });
}
let callbackOnly=false,contactOrigin="",askingTown=false;
const greeting=()=>callbackOnly
  ?"Hi, thanks for reaching out to Air King! I’m Luci, your AI assistant. What can I help you with?"
  :"Hi, I’m Luci, Air King’s AI assistant. Is it your heating or cooling that’s giving you trouble?";
const cancelSample=typeof installVoiceSelector==="function"
  ?installVoiceSelector({select:$("speaker"),play:$("listen"),message:$("speechStatus"),greeting})
  :()=>{};
function checkContactFrame(){
  if(parent===window||new URLSearchParams(location.search).get("embed")!=="contact")return "";
  try {
    const origin=new URL(document.referrer).origin;
    return ["https://airkingmechs.com","https://airkingmech.com","https://www.airkingmechs.com","https://www.airkingmech.com"].includes(origin)?origin:"";
  }catch{return ""}
}
function clearNote(){
  $("serviceNote").value="";$("notePanel").hidden=true;$("noteHelp").textContent="";
}
const noteHint=()=>contactOrigin?"You can review and edit the form before sending it.":"Copy this into “How can we help?” on the callback form. Nothing has been sent.";
function contactMode(){
  callbackOnly=true;live=false;contactOrigin=checkContactFrame();
  stop();clearReview();clearNote();askingTown=false;
  $("said").hidden=true;$("prompt").value="";
  $("headline").textContent="Request service with Air King";
  $("hoursHeading").textContent="Need help now?";
  $("hoursText").textContent="Call our 24-hour line for urgent repairs. For other visits, our team will call to confirm a time.";
  $("loading").hidden=$("steps").hidden=true;
  $("flow").hidden=$("serviceHelp").hidden=$("closed").hidden=false;
  $("closedTitle").textContent="Get in touch";
  $("reason").textContent="Direct booking is not open yet. Call us or send a service request for a callback.";
  $("retry").hidden=true;
  $("callback").hidden=!!contactOrigin;
  $("useNote").textContent=contactOrigin?"Use note on service form":"Copy my note";
  $("contactBlock").append($("closed"));
  $("reply").textContent="Hi, I’m Luci, Air King’s AI assistant. Tell me what’s happening, or ask about our service area and fees.";
  $("voiceNote").textContent="Your browser handles speech. Leave personal details for the service request form.";
  $("pricing").onclick=()=>input("What does a visit cost?");
  $("coverage").onclick=()=>input("Do you serve my town?");
  $("timing").onclick=()=>input("When can I get service?");
  $("clearNote").onclick=()=>{clearNote();$("said").textContent="";$("said").hidden=true;say("I cleared your note. What can I help with?")};
  $("serviceNote").oninput=()=>{$("noteHelp").textContent=noteHint()};
  $("useNote").onclick=async()=>{
    const note=$("serviceNote").value.trim().slice(0,650);
    if(!note){$("noteHelp").textContent="Tell us what’s happening first.";return}
    const check=issueAction(note);
    if(check==="emergency"||check==="urgent"){help(note);return}
    stop();
    if(contactOrigin){
      parent.postMessage({type:"airking:service-note",note},contactOrigin);
      $("noteHelp").textContent="Check the service form before sending it.";
      return;
    }
    try{
      await navigator.clipboard.writeText(note);
      $("noteHelp").textContent="Copied. Choose Request a callback and paste the note into the form.";
    }catch{
      $("serviceNote").focus();$("serviceNote").select();
      $("noteHelp").textContent="Select Copy on your device, then paste the note into the service form.";
    }
  };
}
function help(text){
  const request=parseRequest(text);
  if(request.action==="end"){stop();$("reply").textContent="Thanks for reaching out to Air King. Take care!";return}
  const danger=request.action==="emergency",urgent=request.action==="urgent";
  $("topics").hidden=danger||urgent;
  $("contactBlock").hidden=danger;
  $("callback").hidden=!!contactOrigin||urgent;
  if(danger||urgent){
    clearNote();askingTown=false;
    $("reason").textContent="For urgent service, please call Air King now.";
    const line=danger?"If you’re in immediate danger or suspect a gas leak or carbon monoxide, leave the area and call 911 from a safe place.":"For urgent help, please call Air King now at 8 1 6, 5 1 9, 6 0 6 7.";
    say(line);return;
  }
  $("reason").textContent="Direct booking is not open yet. Call us or send a service request for a callback.";
  if(request.action==="cancel"){ $("clearNote").onclick();return }
  const town=towns.find(t=>new RegExp("\\b"+t+"\\b","i").test(text));
  const coverage=town ? "We serve "+town+". " : "";
  if(/\b(price|pricing|cost|fee|charge|how much|rate|dollars)\b/i.test(text)){
    say(coverage+"A standard residential heating or cooling service call is 99 dollars. Labor and parts are extra.");return;
  }
  if(request.issue||request.service){
    const note=$("serviceNote");
    note.value=text.trim().slice(0,650);
    $("notePanel").hidden=false;$("noteHelp").textContent=noteHint();
    askingTown=false;
    say(coverage+"I’ve drafted a note for you. "+(contactOrigin?"Choose Use note on service form, then check the details before you send it.":"Copy your note, then choose Request a callback. Our team will call to set a time."));return;
  }
  if(askingTown||/\b(serve|service area|town|coverage|area|travel|cover)\b/i.test(text)||town){
    askingTown=/\b(my town|my area|service area|where|cities|towns)\b/i.test(text)&&!town;
    say(askingTown?"What town are you in?":town?coverage+"What’s going on with your system?":"Let’s check your address with the office. You can call us or request a callback.");return;
  }
  if(request.action==="manual"){say("We can help you find the right visit. Call our office or use the service form so we can go over the details with you.");return}
  if(/\b(appointment|visit|schedule|open|available|when|today|tomorrow|time|hours?|book|next|week|morning|afternoon|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i.test(text)){
    say("Send your preferred time with your service request. Our team will call to confirm what’s open. For urgent help, please call us now.");return;
  }
  say("What’s going on with your heating or cooling? I can also answer questions about our service area and visit fee.");
}

async function init(){
  $("loading").hidden=false;$("closed").hidden=true;$("preview").hidden=!preview;$("example").hidden=!preview;
  if(offline){$("backToCRM").hidden=true;$("previewNote").textContent="Calendar snapshot · "+offline.asOf+" · No customer, booking or message will be created."}
  try{
    if(preview)slots=offline?offline.slots:await ownerSlots();
    else{
      const result=await api();
      if(!result.enabled){contactMode();return}
      slots=result.slots;live=!!result.live;
    }
    if(!Array.isArray(slots)||!slots.length){blocked("No online times are open in the next three weeks. Call us so we can help.");return}
    $("soundCheck").hidden=live;
    if(live)$("voiceNote").textContent="Luci is an AI assistant. Voice uses OpenAI. You can also use the form.";
    $("loading").hidden=$("closed").hidden=true;$("flow").hidden=false;reset();
  }catch(e){blocked(e.message,"Calendar unavailable")}
}
function clearReview(){
  ++serial;
  const old=review;review=null;working=false;
  if(old&&!preview&&!saving)void api("/discard",{ticket:old.ticket}).catch(()=>{});
  $("review").disabled=false;$("review").textContent="Review visit";
  speech=heard="";reading=false;
}
function reset(){
  clearReview();stop();form=blank();form.date=dates()[0];week=0;
  period=times(form.date,"morning").length?"morning":"afternoon";
  for(const id of ["receipt","summary","said","picked","outcome"])$(id).textContent="";
  $("said").hidden=true;$("prompt").value="";fieldOverride="";
  $("reply").textContent="Try “My furnace is making a noise in Kearney. What’s the first available time?”";
  $("issue").value="";show(0);render();
}
function show(n){
  stage=n;notice();
  $("soundCheck").hidden=!!voice||live||n===3;$("voicebuttons").hidden=n===3;$("text").hidden=n===3||!!(voice&&live);
  panes.forEach((p,i)=>$(p).hidden=i!==n);
  $("progress").hidden=n===3;
  [...$("progress").children].forEach((item,i)=>{item.className=i===n?"active":i<n?"past":"";item.setAttribute("aria-current",i===n?"step":"false")});
  if(n===1)$("picked").textContent=form.service+" · "+stamp(form.date)+" · "+clock(form.time)+" Central · $99 plus labor and parts";
}
function button(label,active,click){
  const b=document.createElement("button");b.type="button";b.textContent=label;b.setAttribute("aria-pressed",String(active));b.onclick=click;return b;
}
function render(){
  for(const k of inputs)if(document.activeElement!==$(k))$(k).value=form[k];
  for(const b of document.querySelectorAll("[data-service]"))b.setAttribute("aria-pressed",String(b.dataset.service===form.service));
  const list=dates(),selected=list.indexOf(form.date);
  if(selected>=0)week=Math.floor(selected/5);
  const days=list.slice(week*5,week*5+5);
  const month=d=>stamp(d,{month:"short",year:"numeric"});
  $("month").textContent=month(days[0])===month(days.at(-1))?stamp(days[0],{month:"long",year:"numeric"}):month(days[0])+" – "+month(days.at(-1));
  $("prev").disabled=!week;$("next").disabled=(week+1)*5>=list.length;
  $("days").replaceChildren(...days.map(d=>{
    const b=button(stamp(d,{weekday:"short"}),form.date===d,()=>patch({date:d}));
    const n=document.createElement("b");n.textContent=Number(d.slice(-2));b.setAttribute("aria-label",stamp(d));b.append(n);return b;
  }));
  for(const b of document.querySelectorAll("[data-period]")){
    b.setAttribute("aria-pressed",String(period===b.dataset.period));b.disabled=!times(form.date,b.dataset.period).length;
  }
  const open=times(form.date,period);
  $("slots").replaceChildren(...open.map(t=>button(clock(t),form.time===t,()=>patch({time:t}))));
  $("timeChoice").textContent=form.time?stamp(form.date)+" at "+clock(form.time)+" Central · 60 minutes":"Select a start time for a 60-minute visit.";
}
function patch(data,fromVoice=false){
  if(saving||stage===3)return;
  clearReview();notice();
  if(stage===2)show(0);
  if(data.date&&data.date!==form.date||data.period)form.time="";
  for(const k of order)if(typeof data[k]==="string"){
    let value=data[k].trim().replace(/\s+/g," ");
    if(k==="phone")value=value.replace(/\D/g,"").replace(/^1(?=\d{10}$)/,"");
    if(k==="city")value=towns.find(c=>c.toLowerCase()===value.toLowerCase())||"";
    form[k]=value;
  }
  if(data.period&&data.period!=="any")period=data.period;
  if(form.time)period=form.time<"12:00"?"morning":"afternoon";
  if(!times(form.date,period).length)period=times(form.date,"morning").length?"morning":"afternoon";
  if(!times().includes(form.time))form.time="";
  if(!fromVoice&&live&&voice)voice.context("User has edited the appointment on screen. The old review is void. Current date and time: "+form.date+" "+form.time);
  render();
}
function entries(target,info,reference=""){
  const rows=[["Service",info.service+" · $99 plus labor and parts"],["Date and time",stamp(info.date)+" at "+clock(info.time)+" Central\n60-minute visit"],["Service address",info.street+", "+info.city+", MO "+info.zip],["Contact",info.name+" · "+formatted(info.phone)+(info.email?"\n"+info.email:"")],["What’s happening",info.issue]];
  if(reference)rows.unshift(["Booking reference",reference]);
  $(target).replaceChildren();
  for(const [key,value] of rows){
    const label=document.createElement("dt"),text=document.createElement("dd");label.textContent=key;text.textContent=value;$(target).append(label,text);
  }
}
function check(firstOnly=false){
  if(redirect(issueAction(form.issue)))return false;
  const k=needed();if(!k||firstOnly&&order.indexOf(k)>3)return true;
  show(order.indexOf(k)<4?0:1);notice(questions[k]);say(questions[k]);
  if(!voice&&inputs.includes(k))$(k).focus();
  return false;
}
function reviewText(f){
  return "Let’s double-check that. "+f.service+" for "+f.name+", on "+stamp(f.date)+" at "+clock(f.time)+" Central. The address is "+f.street+", "+f.city+", Missouri, "+f.zip.split("").join(" ")+". Your number is "+f.phone.slice(0,3).split("").join(" ")+", "+f.phone.slice(3,6).split("").join(" ")+", "+f.phone.slice(6).split("").join(" ")+". You mentioned "+f.issue+". The visit is 99 dollars, plus labor and parts. "+(preview?"Should I finish this practice booking?":"Would you like me to confirm that visit?");
}
async function prepare(signal){
  if(saving||stage===3||working)return {status:"busy"};
  if(!check())return {required:needed()};
  clearReview();const generation=serial;working=true;
  $("review").disabled=true;$("review").textContent="Checking…";
  try{
    const details={...form};
    const r=preview?{details,ticket:crypto.randomUUID()}:await api("/review",{details,website:$("website").value},signal);
    if(signal?.aborted||generation!==serial){
      if(!preview)void api("/discard",{ticket:r.ticket}).catch(()=>{});
      return {status:"superseded"};
    }
    review=r;entries("summary",r.details);show(2);
    $("confirm").textContent=preview?"Simulate booking":"Confirm booking";
    const line=reviewText(r.details);
    say(line);scrollForm();
    return {review_id:r.ticket,details:line,confirmed:false};
  }catch(e){notice(e.message);say(e.message);return {error:e.message}}
  finally{if(generation===serial){working=false;$("review").disabled=false;$("review").textContent="Review visit"}}
}
async function save(id){
  if(saving||!review||review.ticket!==id||stage!==2)return {confirmed:false};
  const current=review;saving=true;notice();
  for(const el of document.querySelectorAll("#reviewPane button,#text button"))el.disabled=true;
  try{
    const saved=preview?{simulated:true}:await api("/confirm",{ticket:id,confirm:true});
    if(!preview&&(!saved.confirmed||!saved.reference))throw Error("Please call us to check the booking.");
    review=null;show(3);
    $("resultTitle").textContent=preview?"Booking preview complete":"Your visit is booked";
    $("outcome").textContent=preview?"Nothing was scheduled. No customer record, work order or message was created.":"Keep this reference. To change your visit, call (816) 519-6067.";
    entries("receipt",current.details,saved.reference);
    const message=preview?"That’s the end of the preview. No appointment was booked.":"Your visit is confirmed. Thank you for choosing Air King.";
    if(voice){
      const v=voice;v.mute(true);muted=true;
      if(live)v.context(message);
      setTimeout(()=>{if(v===voice)stop()},4700);
    }
    say(message);scrollForm();return saved;
  }catch(e){notice(e.message);say(e.message);return {error:e.message}}
  finally{saving=false;for(const e of document.querySelectorAll("#reviewPane button,#text button"))e.disabled=false}
}
const summarize=()=>times(form.date,period).slice(0,3).map(clock).join(", ");
async function accept(raw,viaLive=false,signal){
  if(saving||stage===3)return {status:"finished"};
  const data={...raw};const action=data.action;
  if(redirect(action)||data.issue&&redirect(issueAction(data.issue)))return {status:"call_required"};
  if(action==="end"){stop();return {status:"ended"}}
  if(action==="cancel"){clearReview();form.time="";show(0);render();say("I cleared that time. No booking was made. What would you like to change?");return {discarded:true}}
  if(action==="confirm"&&review)return save(review.ticket);
  if(!Object.keys(data).length){say(review?"Say “Yes, confirm” or tell me what to change.":questions[needed()]||"Use Review visit to check everything.");return {required:needed()}}
  if(data.date&&!dates().includes(data.date)){
    clearReview();form.time="";show(0);
    const requested=data.date;delete data.time;
    data.date=dates().find(d=>d>requested)||dates()[0];
    patch(data,true);
    const msg="That date isn’t available. I can offer "+stamp(data.date)+" at "+summarize()+". Which time works?";
    say(msg);return {error:msg};
  }
  if(action==="first"){
    const first=slots.find(s=>(!data.date||data.date===s.date)&&matches(s.time,data.period));
    if(first){data.date=first.date;data.time=first.time}
  }
  patch(data,true);
  const missing=needed();
  if(!missing)return prepare(signal);
  show(order.indexOf(missing)<4?0:1);
  let message=questions[missing];
  if(missing==="time"||data.date&&!data.time){
    message=(data.time&&!form.time?"That time isn’t available. ":"")+"On "+stamp(form.date)+" I have "+summarize()+" Central. Which time works?";
  }else if(data.time&&form.time)message=clock(form.time)+" on "+stamp(form.date)+". "+message;
  if(!viaLive)say(message);
  return {required:missing,date:form.date,times:times(),message};
}
async function input(text){
  if(!text.trim()||saving||stage===3)return;
  touch();$("said").hidden=false;$("said").textContent=text;
  if(callbackOnly)return help(text);
  const request=parseRequest(text,{today:today(),date:form.date,times:times(form.date,period),field:fieldOverride||needed(),reviewing:!!review});
  fieldOverride="";
  if(review&&request.action!=="confirm"&&!Object.keys(request).length){
    clearReview();show(1);say("I paused that review. Edit your details or tell me what to change.");return;
  }
  return accept(request);
}
function touch(){
  clearTimeout(idle);
  if(voice)idle=setTimeout(()=>{stop();say("Voice chat ended after two quiet minutes. You can start again whenever you’re ready.")},120000);
}
function stop(){
  cancelSample();$("soundCheck").hidden=live||stage===3;
  const last=voice;voice=null;clearTimeout(idle);
  $("wave").classList.remove("active");$("status").textContent="Voice assistant";
  $("start").hidden=false;$("mute").hidden=$("stop").hidden=true;$("text").hidden=stage===3;
  $("mute").textContent="Mute";muted=false;
  if(last)void last.close();
}
async function tool(name,args,signal){
  if(!voice||signal.aborted||stage===3)return {status:"ended"};
  touch();
  if(name==="end_call"){const before=voice;setTimeout(()=>{if(voice===before)stop()},700);return {status:"ending"}}
  if(name==="discard_booking")return accept({action:"cancel"},true);
  if(name==="check_availability"){
    const generation=serial;
    const next=await api("",null,signal);
    if(signal.aborted||generation!==serial)return {status:"superseded"};
    if(!next.enabled||!next.slots?.length)return {status:"no_openings"};
    slots=next.slots;
    const target=args.date||dates()[0];
    clearReview();show(0);patch({date:dates().includes(target)?target:dates()[0],time:""},true);
    return {requested_date:target,times:times(target),next_available_dates:dates(),timezone:"America/Chicago"};
  }
  if(name==="prepare_booking")return accept(Object.fromEntries(Object.entries(args).filter(([k,v])=>order.includes(k)&&typeof v==="string"&&v.trim())),true,signal);
  if(name==="confirm_booking"){
    const turn=spokeAt;
    await new Promise(done=>setTimeout(done,650));
    if(signal.aborted||!voice||turn!==spokeAt||!reading||!review||parseRequest(heard,{reviewing:true}).action!=="confirm")return {error:"Read back the appointment, ask for explicit confirmation and wait for the answer."};
    return save(args.review_id);
  }
  return {error:"Unknown action"};
}
async function start(){
  if(voice||stage===3)return;
  cancelSample();$("soundCheck").hidden=true;
  $("start").hidden=true;$("stop").hidden=false;$("status").textContent="Connecting…";
  const handlers={
    onReady(){
      if(v!==voice)return;
      $("mute").hidden=false;$("wave").classList.add("active");
      $("status").textContent="Listening";$("text").hidden=live;
      if(!live)say(review?reviewText(review.details):callbackOnly||!form.service?greeting():"Hi, I’m Luci, Air King’s AI assistant. "+(questions[needed()]||"Let’s check the details."));
    },
    onVoiceError(message){if(voice===v)$("speechStatus").textContent=message},
    onEnd(message){if(voice===v){stop();if(message)say(message)}},
    onText(value){if(voice===v)void input(value)},
    onSpeaking(value){if(voice===v)$("status").textContent=muted?"Muted":value?"Speaking":"Listening"},
    onBusy(value){if(voice===v)$("status").textContent=muted?"Muted":value?"Checking…":"Listening"},
    onTool:tool,
    onTranscript(role,delta){
      if(voice!==v||stage===3)return;
      if(role==="user"){
        if(!spoke){heard="";reading=speech.length>40&&/confirm|shall I|book (this|that|it)|is that (right|correct)/i.test(speech)}
        spoke=true;spokeAt=Date.now();heard+=delta;touch();
        $("said").hidden=false;$("said").textContent=heard;
        const flag=issueAction(heard);if(flag==="emergency"||flag==="urgent")redirect(flag);
      }else{
        if(spoke)speech="";
        spoke=false;speech+=delta;$("reply").textContent=speech;
      }
    }
  };
  const v=live?createLive(handlers):createDemo(handlers);voice=v;touch();heard=speech="";reading=spoke=false;
  try{await v.start({service:form.service,date:form.date,time:form.time})}
  catch(e){if(voice===v){stop();say(e.message)}}
}
for(const n of [5,10,17,27,15,8,21,37,28,13,7,17,31,21,12,22,17,9,5]){
  const el=document.createElement("i");el.style.setProperty("--height",n+"px");el.style.setProperty("--delay",(-n/10)+"s");$("wave").append(el);
}
for(const city of towns)$("city").add(new Option(city,city));
for(const key of inputs){
  $(key).oninput=e=>{patch({[key]:e.target.value});fieldOverride=""};
  $(key).onchange=()=>{if(key==="issue")redirect(issueAction(form.issue))};
}
for(const b of document.querySelectorAll("[data-service]"))b.onclick=()=>patch({service:b.dataset.service});
for(const b of document.querySelectorAll("[data-period]"))b.onclick=()=>patch({period:b.dataset.period});
$("prev").onclick=()=>patch({date:dates()[(week-1)*5]});
$("next").onclick=()=>patch({date:dates()[(week+1)*5]});
$("continue").onclick=()=>{if(check(true)){show(1);scrollForm();if(voice&&!live)say(questions[needed()]||"Let’s review your visit.")}};
$("example").onclick=()=>{if(preview)patch({name:"Jamie Sample",street:"123 Sample Lane",city:"Kearney",zip:"64060",phone:"8165550134",email:""})};
$("review").onclick=()=>prepare();
$("change").onclick=()=>{clearReview();show(0);render();scrollForm()};
$("edit").onclick=()=>{clearReview();show(1);render();scrollForm();if(live)voice?.context("The user has voided the earlier review to make changes.")};
$("confirm").onclick=()=>save(review?.ticket);
$("retry").onclick=()=>init();
$("callback").onclick=()=>stop();
$("resetDraft").onclick=()=>{reset();scrollForm()};
$("newVisit").onclick=()=>{stop();init();scrollForm()};
$("text").onsubmit=e=>{e.preventDefault();const t=$("prompt").value;$("prompt").value="";void input(t)};
$("start").onclick=start;$("stop").onclick=stop;
$("mute").onclick=()=>{muted=!muted;voice?.mute(muted);$("mute").textContent=muted?"Unmute":"Mute";$("status").textContent=muted?"Muted":"Listening";touch()};
window.addEventListener("pagehide",()=>{stop();if(!saving)clearReview()});
window.addEventListener("pageshow",e=>{if(e.persisted)init()});
document.addEventListener("visibilitychange",()=>{if(document.hidden)stop()});
init();
