import {useState,useRef} from "react";
import {useQuery} from "@tanstack/react-query";
import {supabase} from "@/lib/supabase";

type Material={id?:string;revision?:string;title:string;channel:string;planned:string|null;stage:string;link:string;body:string;photo:string};
const channels=["Google","Facebook","Instagram","Email","Other"];
const stages=["Draft","Ready","Used","Archived"];
const empty:Material={title:"",channel:"Google",planned:null,stage:"Draft",link:"",body:"",photo:""};
const table="ak_review_material";
export function Copy({value,label="Copy text"}:{value:string;label?:string}){
 const [note,set]=useState("");
 return <button type="button" className="ar-alt" onClick={async()=>{try{await navigator.clipboard.writeText(value);set("Copied")}catch{set("Select text to copy")} setTimeout(()=>set(""),2000)}}>{note||label}</button>
}
async function jpeg(file:File){
 if(!/image\/(jpeg|png|webp)$/i.test(file.type)||file.size>20000000)throw Error();
 const src=await createImageBitmap(file);
 try{
 const canvas=document.createElement("canvas");
 const scale=Math.min(1,1440/Math.max(src.width,src.height));
 canvas.width=Math.round(src.width*scale);canvas.height=Math.round(src.height*scale);
 const ctx=canvas.getContext("2d");if(!ctx||!canvas.width||!canvas.height)throw Error();
 ctx.fillStyle="#fff";ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(src,0,0,canvas.width,canvas.height);
 for(const q of [.87,.72,.55]){const out=canvas.toDataURL("image/jpeg",q);if(out.length<1200000&&out.startsWith("data:image/jpeg;"))return out;}
 throw Error();
 }finally{src.close()}
}
export default function Materials({account}:{account:string}){
 const [draft,set]=useState<Material|null>(null),[busy,lock]=useState(false),[notice,say]=useState("");
 const [search,find]=useState(""),[filter,show]=useState("Active");
 const top=useRef<HTMLDivElement>(null);
 const list=useQuery({queryKey:["private-materials",account],retry:false,gcTime:0,refetchOnWindowFocus:true,
 queryFn:async()=>{
 const {data,error,count}=await supabase.from(table).select("id,revision,title,planned,stage,body,link,channel",{count:"exact"}).eq("user_id",account).order("planned",{ascending:true,nullsFirst:true}).order("created_at",{ascending:false});
 if(error||!data||count!==data.length)throw Error("Check library");
 return data;
 }});
 const focus=()=>requestAnimationFrame(()=>top.current?.scrollIntoView({block:"start"}));
 const change=(patch:Partial<Material>)=>{set(d=>d?{...d,...patch}:d);say("")};
 async function edit(id:string,duplicate=false){
  lock(true);say("");
  try{const {data,error}=await supabase.from(table).select("id,revision,title,planned,stage,body,link,channel,photo").eq("user_id",account).eq("id",id).single();
  if(error||!data)throw Error();
  set(duplicate?{...data,id:undefined,revision:undefined,planned:null,stage:"Draft"}:data);focus();
  }catch{say("Could not open this item. Refresh the list and try again.");focus()}finally{lock(false)}
 }
 async function save(){
  if(!draft||busy)return;
  const {id,revision,...info}=draft;
  info.title=info.title.trim();info.body=info.body.trim();info.link=info.link.trim();
  if(!info.title||!info.body){say("Add a title and post text.");return}
  if(info.link){try{const u=new URL(info.link);if(u.protocol!=="https:"||u.username||u.password)throw Error()}catch{say("Use an HTTPS link without credentials.");return}}
  lock(true);say("");
  try{
   const item={...info,revision:crypto.randomUUID()};
   const request=id?supabase.from(table).update(item).eq("id",id).eq("user_id",account).eq("revision",revision!):supabase.from(table).insert({...item,user_id:account});
   const {data,error}=await request.select("id").maybeSingle();
   if(error)throw error;
   if(!data){say("This version changed. Copy your edits before reopening the latest version.");return}
   set(null);show(info.stage==="Archived"?"Archived":"Active");find("");say("Saved privately. Nothing was posted.");await list.refetch();focus();
  }catch{say("Save could not be confirmed. Keep your text and check your connection before retrying.")}finally{lock(false)}
 }
 const rows=(list.data??[]).filter(m=>(filter==="Active"?m.stage!=="Archived":m.stage===filter)&&[m.title,m.channel,m.body].join(" ").toLowerCase().includes(search.toLowerCase()));
 function track(){
  if(!draft)return;
  try{const u=new URL(draft.link||"https://airkingmechs.com/");
   if(!["airkingmechs.com","www.airkingmechs.com"].includes(u.hostname)||u.protocol!=="https:")throw Error();
   const name=draft.title.toLowerCase().replace(/[^a-z0-9]+/g,"_").replace(/^_|_$/g,"").slice(0,48);
   if(!name){say("Add a public campaign title first.");return}
   u.searchParams.set("utm_source",draft.channel.toLowerCase());u.searchParams.set("utm_medium",draft.channel==="Google"?"organic":draft.channel==="Email"?"email":"social");u.searchParams.set("utm_campaign","ak_"+name);change({link:u.href});
  }catch{say("Use a link on airkingmechs.com to track this campaign.")}
 }
 return <div ref={top} style={{scrollMarginTop:"5rem"}}>
  <div className="ar-flex"><h2>Private marketing library</h2>{!draft&&<button className="ar-btn" disabled={busy} onClick={()=>{set({...empty});say("");focus()}}>+ Add material</button>}</div>
  <p>Dates are for planning only. Nothing here posts or sends automatically.</p>
  {notice&&<div className="ar-notice" role="status">{notice}</div>}
  {draft?<form className="ar-card" onSubmit={e=>{e.preventDefault();void save()}}>
   <fieldset disabled={busy}>
    <label>Title<input required maxLength={130} placeholder="Winter tune-ups" value={draft.title} onChange={e=>change({title:e.target.value})}/></label>
    <div className="ar-grid"><label>Channel<select value={draft.channel} onChange={e=>change({channel:e.target.value})}>{channels.map(x=><option key={x}>{x}</option>)}</select></label>
    <label>Planned date<input type="date" value={draft.planned||""} onChange={e=>change({planned:e.target.value||null})}/></label></div>
    <label>Post text<textarea required rows={6} maxLength={6000} value={draft.body} onChange={e=>change({body:e.target.value})}/></label>
    <label>Destination link (optional)<input type="url" placeholder="https://airkingmechs.com/" maxLength={1800} value={draft.link} onChange={e=>change({link:e.target.value})}/></label>
    <button type="button" className="ar-alt" onClick={track}>Build tracking link</button><p>Uses the channel and title in a public URL. Keep private details out. Rebuild after changing channels.</p>
    <label>Photo (optional)<input type="file" accept="image/jpeg,image/png,image/webp" onChange={async e=>{const f=e.target.files?.[0];e.target.value="";if(!f)return;lock(true);try{change({photo:await jpeg(f)})}catch{say("Choose a smaller JPG, PNG or WebP image under 20 MB.")}finally{lock(false)}}}/></label>
    {draft.photo&&<><img className="ar-photo" src={draft.photo} alt="Marketing preview" referrerPolicy="no-referrer"/><div className="ar-actions"><a href={draft.photo} download="air-king-photo.jpg" target="_blank" rel="noreferrer">Open or save photo</a><button type="button" className="ar-alt" onClick={()=>change({photo:""})}>Remove photo</button></div></>}
    <label>Status<select value={draft.stage} onChange={e=>change({stage:e.target.value})}>{stages.map(x=><option key={x}>{x}</option>)}</select></label>
    <div className="ar-actions"><button className="ar-btn" type="submit">{busy?"Working…":"Save privately"}</button><button type="button" className="ar-alt" onClick={()=>{set(null);say("")}}>Cancel</button><Copy value={draft.body}/></div>
    {notice&&<p role="status">{notice}</p>}
   </fieldset>
  </form>:<>
  <div className="ar-grid"><input aria-label="Search materials" placeholder="Find a post or channel" value={search} onChange={e=>find(e.target.value)}/><select aria-label="Filter materials" value={filter} onChange={e=>show(e.target.value)}>{["Active",...stages].map(x=><option key={x}>{x}</option>)}</select></div>
  {list.isError?<button className="ar-alt" onClick={()=>list.refetch()}>Could not load library · Retry</button>:list.isPending?<p>Loading drafts…</p>:!rows.length?<p>No matching drafts.</p>:rows.map(m=><article className="ar-card" key={m.id}>
  <div className="ar-flex"><b>{m.channel} · {m.title}</b><small>{m.planned||"Undated"} · {m.stage}</small></div>
  <p style={{whiteSpace:"pre-wrap"}}>{m.body}</p>
  {m.link&&<a href={m.link} rel="noreferrer" target="_blank">Preview destination ↗</a>}
  <div className="ar-actions"><button className="ar-btn" disabled={busy} onClick={()=>edit(m.id)}>Edit / photo</button><button className="ar-alt" disabled={busy} onClick={()=>edit(m.id,true)}>Duplicate</button><Copy value={m.body+(m.channel==="Google"||!m.link?"":"\n\n"+m.link)}/>{m.link&&<Copy value={m.link} label="Copy link"/>}</div>
  </article>)}</>}
 </div>;
}
