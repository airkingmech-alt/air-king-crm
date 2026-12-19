import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import { LockKeyhole, RefreshCw } from "lucide-react";
import { useData } from "@/context/data-context";
import { supabase } from "@/lib/supabase";
import { ownerReview, type Lead } from "../../../shared/owner-review";
import { campaignReport } from "../../../shared/campaign-report";
import Materials, {Copy} from "./review-materials";
import "./personal-review.css";

const money=(v:number)=>v.toLocaleString("en-US",{style:"currency",currency:"USD"});
const clock=(v:number)=>new Date(v).toLocaleTimeString("en-US",{timeZone:"America/Chicago",hour:"numeric",minute:"2-digit"});
type Choice={label:string;cost:number;price:number;id:string};
type Tab="First calls"|"Margins"|"Marketing"|"Results";
const tabs:Tab[]=["First calls","Margins","Marketing","Results"];

export default function PersonalReview({account}:{account:string}){
  const {quotes,invoices,workOrders}=useData();
  const [tab,setTab]=useState<Tab>("First calls");
  const [filter,setFilter]=useState("All");
  const feed=useQuery({queryKey:["private-review-feed",account],gcTime:0,retry:1,
    refetchInterval:15000,refetchOnWindowFocus:"always",refetchOnReconnect:"always",
    queryFn:async()=>{
      const {data,error}=await supabase.rpc("ak_review_feed");
      if(error||data?.account!==account||!Array.isArray(data?.items))throw new Error("Review unavailable");
      return {leads:data.items as Lead[],now:Date.parse(data.stamp)};
    }});
  const refresh=()=>{void feed.refetch();window.dispatchEvent(new Event("crm-refresh"))};
  if(!feed.data||feed.error)return <div className="p-6" role="status">{feed.isPending?"Checking leads…":"Could not verify private data. "}{!feed.isPending&&<button className="underline" onClick={refresh}>Retry</button>}</div>;
  const {leads,now}=feed.data;
  const queue=ownerReview(leads,quotes,workOrders,invoices,now);
  const report=campaignReport(leads,now);
  const choices:Choice[]=quotes.filter(q=>["Quote Sent","Draft"].includes(q.status)).flatMap(q=>
    (q.options||[]).map((opt,i)=>({id:q.id+"-"+i,label:"#"+(q.documentNumber||q.id)+" · "+q.customerName+" · "+(opt.label||opt.tier),cost:opt.totalCost,price:opt.customerPrice})))
    .filter(o=>Number.isFinite(o.price)&&Number.isFinite(o.cost));
  const balance=invoices.filter(i=>["Sent","Partial","Overdue"].includes(i.status)).reduce((s,i)=>s+Math.max(0,i.amount-(i.paidAmount||0)),0);
  const filtered=queue.filter(r=>filter==="All"||(filter==="Urgent"?r.rank===0:filter==="Leads"?r.key.startsWith("lead-"):r.key.startsWith("quote-")));
  return <div className="akr">
    <div className="ar-top"><div className="ar-flex"><span className="ar-tag"><LockKeyhole size={14}/> Private · Only you</span>
    <button className="ar-reload" onClick={refresh}><RefreshCw size={14}/> {feed.isFetching?"Updating…":"Refresh"}</button></div>
    <h1>Air King Review</h1><p>Leads checked at {clock(feed.dataUpdatedAt)} CT · Auto-refresh every 15 seconds while open</p>
    <div className="ar-stats">{[["Urgent checks",queue.filter(i=>i.rank===0).length],["New leads",leads.filter(i=>i.status==="new").length],["Sent quotes",quotes.filter(q=>q.status==="Quote Sent").length],["Open balances",money(balance)]].map(([title,num])=><div key={title}><small>{title}</small><b>{num}</b></div>)}</div></div>
    <div className="ar-tabs">{tabs.map(t=><button key={t} aria-pressed={t===tab} onClick={()=>setTab(t)}>{t}</button>)}</div>
    <section hidden={tab!=="First calls"}>
    <div className="ar-flex"><h2>Follow-up queue</h2><select aria-label="Filter queue" value={filter} onChange={e=>setFilter(e.target.value)}>{["All","Urgent","Leads","Quotes"].map(i=><option key={i}>{i}</option>)}</select></div>
    <p>Check for tests, repeat requests and prior callbacks. Update status in the original record. Verify open balances before reminders.</p>
    {filtered.length===0&&<p className="ar-card">No matching items right now.</p>}
    {filtered.map(r=>{
      const lead=leads.find(l=>"lead-"+l.id===r.key);
      const script=lead?r.rank===0?"Hi, it’s Air King returning your call. Do you still need urgent help with your system?":/duct clean/i.test(lead.service_type||"")?"Hi, it’s Air King following up about duct cleaning. How many systems are there, and is there room to work around each unit? I can confirm the scope and check dates.":"Hi, this is Air King following up on your service request. What’s going on with the system, and when would a visit work best?":"Hi, this is Air King. Have you had a chance to look over your estimate? I can walk you through the equipment, labor and what’s included.";
      return <article className={"ar-card "+(r.rank===0?"ar-hot":"")} key={r.key}>
       <div className="ar-flex"><h3>{r.title}</h3><Link href={r.href}>Open {lead?"lead":"quote"} →</Link></div><p>{r.note}</p>
       {r.rank!==5&&r.rank!==3&&<details><summary>Suggested call</summary><p>{script}</p><Copy value={script}/></details>}</article>})}
    <Link href="/leads">All leads and statuses →</Link></section>
    <section hidden={tab!=="Margins"}><Margins choices={choices}/></section>
    <section hidden={tab!=="Marketing"}><Materials account={account}/></section>
    <section hidden={tab!=="Results"}><h2>Website leads · 28 days</h2><p>{report.forms} submissions grouped into {report.contacts} phone groups. The first form per phone gets credit. Missing numbers count separately. Won takes priority over qualified.</p>
    <div className="ar-card">{report.rows.map(r=><div className="ar-line" key={r.label}><b>{r.label}</b><span>{r.groups} groups · {r.qualified} qualified · {r.won} won</span></div>)}{!report.rows.length&&"No website leads in this period."}</div>
    <p>Based on CRM lead status. Check test entries and shared numbers. Direct calls and job revenue are separate.</p>
    <a href="https://search.google.com/search-console" target="_blank" rel="noreferrer">Open Google Search Console ↗</a></section>
  </div>;
}

function Margins({choices}:{choices:Choice[]}){
 const [id,select]=useState(""),[price,P]=useState(""),[cost,C]=useState(""),[extra,E]=useState("0"),[rate,R]=useState("20");
 const [jobs,J]=useState("3"),[lift,L]=useState("250"),[lost,K]=useState("0");
 function choose(v:string){
  const o=choices.find(c=>c.id===v);
  select(v); P(o?String(o.price):""); C(o?String(o.cost):""); E("0");R("20");
 }
 const total=+cost + +extra,gross=+price-total,target=total/(1-Number(rate)/100);
 const impact=(+jobs-Number(lost))*Number(lift)-Number(lost)*gross;
 const valid=+price>0&&cost!==""&&+cost>=0&&+extra>=0&&rate!==""&&+rate>=0&&+rate<100;
 const field=(s:string,v:string,fn:(n:string)=>void)=><label>{s}<input type="number" inputMode="decimal" min="0" step="any" value={v} onChange={e=>fn(e.target.value)}/></label>;
 return <><h2>Job margin calculator</h2><p>Use a draft or sent base option, or enter your own numbers. Nothing changes on the quote.</p>
 <div className="ar-card"><label>Base option<select value={id} onChange={e=>choose(e.target.value)}><option value="">Custom scenario</option>{choices.map(o=><option key={o.id} value={o.id}>{o.label}</option>)}</select></label>
 <div className="ar-grid">{field("Sell price ($)",price,P)}{field("Job cost ($)",cost,C)}{field("Extra costs ($)",extra,E)}{field("Target margin (%)",rate,R)}</div>
 <button className="ar-alt" onClick={()=>choose(id)}>Reset pricing</button>
 {valid?<><div className="ar-line">Gross profit <b>{money(gross)} · {(100*gross/+price).toFixed(1)}%</b></div>
 <div className="ar-line">Target sell price <b>{money(target)}</b></div><div className="ar-line">{target>+price?"Below target":"At or above target"} <b>{money(Math.abs(target-Number(price)))}</b></div></>:<p>Enter a positive price, costs and a margin under 100%.</p>}</div>
 <div className="ar-card"><h3>What if prices change?</h3><div className="ar-grid">{field("Jobs per month",jobs,J)}{field("Increase per job ($)",lift,L)}{field("Jobs lost per month",lost,K)}</div>
 {valid&&[jobs,lost].every(x=>x!==""&&+x>=0&&Number.isInteger(+x))&&+jobs>=+lost&&+lift>=0?<div className="ar-line">Change in gross profit <b>{money(impact)}/mo · {money(impact*12)}/yr</b></div>:<p>Check pricing and job counts.</p>}<p>Assumes the same cost per job and no replacement work for lost jobs.</p></div></>;
}
