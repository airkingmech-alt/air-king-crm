// Pure, read-only triage. No contact, enrollment, price or status writes.
export type Lead = { id:string; name:string; source:string; status:string; created_at:string;
  city?:string|null; service_type?:string|null; phone?:string|null;
  metadata?:{is_emergency?:unknown;attribution?:{utm_campaign?:unknown;utm_source?:unknown}}|null };
type Option = {customerPrice:number;totalCost:number};
type Doc = {id:string;customerId:string;status:string;deletedAt?:string|null};
type Quote = Doc & {documentNumber?:string;customerName:string;options:Option[];
  createdAt?:string;sentAt?:string;firstViewedAt?:string;acceptedAt?:string;declinedAt?:string;expiresAt?:string};
type Related = {customerId:string;status:string;deletedAt?:string|null};
type Item = {key:string;rank:number;ts:number;title:string;note:string;href:string};
function financialFlag(options:Option[]){
  if (!options.length || options.some(o => !Number.isFinite(o.customerPrice) || !Number.isFinite(o.totalCost) || o.totalCost<=0 || o.customerPrice<=0))
    return "Check costs";
  const below=options.filter(o=>Math.round(o.customerPrice*100)<Math.round(o.totalCost*125));
  const base=options.map(o=>({price:Math.round(o.customerPrice*100),cost:Math.round(o.totalCost*100)}));
  let drop=0;
  for (const hi of base) for (const lo of base) {
    if (hi.price>lo.price) drop=Math.max(drop,(lo.price-lo.cost)-(hi.price-hi.cost));
  }
  return [below.length ? below.length+" below 20% margin" : "",
    drop ? "Upgrade reduces estimated gross by $"+(drop/100).toFixed(2)+" · Compare scope" : ""].filter(Boolean).join(" · ");
}
export function ownerReview(leads:Lead[], quotes:Quote[], jobs:Related[], invoices:Related[], now=Date.now()):Item[]{
  const queue:Item[]=[];
  const active = leads.filter(l=>!["won","lost","spam"].includes(l.status));
  const phone=(l:Lead)=>String(l.phone??"").replace(/\D/g,"").slice(-10);
  const counts=new Map<string,number>();
  for (const l of active) if (phone(l).length===10) counts.set(phone(l),(counts.get(phone(l))||0)+1);
  for (const l of active){
    const urgent=String(l.metadata?.is_emergency)==="true" || /^URGENT\b/i.test(l.service_type||"");
    if(l.status!=="new" && !(urgent && ["contacted","qualified"].includes(l.status)))continue;
    const time=Date.parse(l.created_at);
    const campaign=l.metadata?.attribution?.utm_campaign;
    const details=[l.service_type||l.source,l.city,(counts.get(phone(l))||0)>1?"Check duplicate":"",
      typeof campaign==="string" ? campaign.slice(0,48):"",Number.isFinite(time)?new Date(time).toLocaleString("en-US",{month:"short",day:"numeric",hour:"numeric",minute:"2-digit",timeZone:"America/Chicago"}):""];
    queue.push({key:"lead-"+l.id,rank:urgent?0:now-time<48*36e5?1:4,ts:time||0,
      title:(urgent?"Verify urgent · ":"Check lead · ")+l.name,note:details.filter(Boolean).join(" · "),href:"/leads?lead="+encodeURIComponent(l.id)});
  }
  const activeIds = new Set([...jobs,...invoices,...quotes.filter(q=>q.status==="Won")]
    .filter(x=>x.customerId&&!x.deletedAt&&!["Cancelled","Canceled","Void","Voided"].includes(x.status)).map(x=>x.customerId));
  for(const q of quotes){
    if(q.deletedAt||q.acceptedAt||q.declinedAt)continue;
    if(q.status==="Draft"){
      const warning=financialFlag(q.options||[]);
      if(warning)queue.push({key:"quote-"+q.id,rank:3,ts:Date.parse(q.createdAt||"")||0,
        title:"Check before sending #"+(q.documentNumber||q.id)+" · "+q.customerName,
        note:warning,href:"/proposals/"+encodeURIComponent(q.id)});
      continue;
    }
    if(q.status!=="Quote Sent")continue;
    const time=Date.parse(q.sentAt||"");
    const age=Math.floor((now-time)/86400000);
    if(Number.isFinite(age)&&age<2)continue;
    const hold=!q.customerId||!Number.isFinite(time)||activeIds.has(q.customerId)||
      !!(q.expiresAt&&(!Number.isFinite(Date.parse(q.expiresAt))||Date.parse(q.expiresAt)<=now))||
      quotes.some(other=>other.id!==q.id&&!other.deletedAt&&other.customerId===q.customerId&&other.status==="Quote Sent");
    const label=hold?"Reconcile first":age>30?"Check old quote":"Review quote";
    queue.push({key:"quote-"+q.id,rank:hold?5:age>30?4:2,ts:time||0,title:label+" #"+(q.documentNumber||q.id)+" · "+q.customerName,
      note:[Number.isFinite(age)?age+"d since sent":"Sent date missing",q.firstViewedAt?"View recorded":"No view recorded",financialFlag(q.options||[])].filter(Boolean).join(" · "),
      href:"/proposals/"+encodeURIComponent(q.id)});
  }
  return queue.sort((a,b)=>a.rank-b.rank||b.ts-a.ts||a.key.localeCompare(b.key));
}
