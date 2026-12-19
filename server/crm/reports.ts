import { timingSafeEqual } from "node:crypto";
import {createHmac as dashboardMetaHmac, createHash as dashboardMetaHash} from 'node:crypto';
import type { Express } from "express";
import { caller,db,result } from "./core";
import { receiptsThisMonth } from "../../shared/dashboard";
export function registerReports(app:Express){
  registerDashboardRead(app);
  app.get('/api/crm/reports/receipts',async(req,res)=>{
    res.set('Cache-Control','no-store');
    try{
      const user=await caller(req);const payments:any[]=[];
      for(let start=0;;start+=500){const page=await result(db().from('payments').select('amount_cents,paid_at,method').eq('company_id',user.company).order('id').range(start,start+499));payments.push(...page);if(page.length<500)break;}
      res.json({monthToDateCents:receiptsThisMonth(payments),timezone:'America/Chicago',historicalExcluded:true});
    }catch(e:any){res.status(e.status || 400).json({error:e.message});}
  });
}


class DashboardPageError extends Error {}
async function dashboardFacebook(month:string) {
  const token=process.env.META_PAGE_ACCESS_TOKEN?.trim();
  const secret=process.env.META_APP_SECRET?.trim();
  if(!token) throw new Error("A Facebook Page connection is required.");
  if(!/^20\d\d-(0[1-9]|1[012])$/.test(month)) throw new Error("Choose a valid month.");
  const proof=secret?dashboardMetaHmac('sha256',secret).update(token).digest('hex'):'';
  const deadline=AbortSignal.timeout(12500);
  const warnings:string[]=[];
  const localDay=new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Chicago',year:'numeric',month:'2-digit',day:'2-digit'});
  const clean=(x:unknown,n:number)=>typeof x==='string'&&!x.includes(token)&&(!secret||!x.includes(secret))&&(!proof||!x.includes(proof))?x.trim().slice(0,n):'';
  let pageError='Facebook did not return a Page. Check the CRM Page connection.';
  async function graph(path:string, params:Record<string,string>) {
    const url=new URL('https://graph.facebook.com/v27.0/'+path);
    for(const [k,v] of Object.entries(params))url.searchParams.set(k,v);
    if(proof)url.searchParams.set('appsecret_proof',proof);
    try{
      const resp=await fetch(url,{headers:{Authorization:'Bearer '+token},redirect:'error',signal:deadline});
      const out:any=await resp.json();
      if (!resp.ok||out.error) {
        const code=Number(out?.error?.code)||resp.status;
        const subcode=Number(out?.error?.error_subcode)||0;
        pageError=(code===190?'Renew the Facebook Page token.':code===10||code===200||code===100?'Check the Page identity and pages_read_engagement permission.':'Facebook could not verify the Page.')+' Meta code '+code+(subcode?' / '+subcode:'')+'.';
        return null;
      }
      return out&&!out.error?out:null;
    }catch{return null}
  }
  // A Business system user token can read its assigned Page even though
  // /me identifies the system user. Limit lookups to the configured Page.
  const assigned='108032565086510';
  let me=await graph(assigned,{fields:'id,name'});
  if(!me||me.id!==assigned)me=await graph('me',{fields:'id,name,category'});
  if(!me)throw new DashboardPageError(pageError);
  const page=clean(me?.name,130);
  if(!me||!page||!/^\d+$/.test(me.id)||
     (me.id!=='108032565086510'&&!(me.category&&/\bair[\s-]*king\s+mechanical\b/i.test(page))))
    throw new DashboardPageError('Confirm that the authorized Page is Air King Mechanical Services.');
  const [year,num]=month.split('-').map(Number);
  // Find local midnight independently on both sides of any DST transition.
  function midnight(index:number){
    const utc=Date.UTC(year,index,1);
    const target=new Date(utc).toISOString().slice(0,10);
    return (utc+(localDay.format(utc+5*3600000)===target?5:6)*3600000)/1000;
  }
  const since=midnight(num-1),until=midnight(num);
  const windowParams={since:String(since),until:String(until)};
  async function readEdge<T extends {id:string,date:string}>(edge:string,fields:string,convert:(raw:any,date:string)=>T|null):Promise<T[]|null>{
    const rows=new Map<string,T>();
    let after='';
    for(let i=0;i<4;i++){
      const args={...windowParams,fields,limit:'100',...(after?{after}:{})};
      const result=await graph(me.id+'/'+edge,args);
      if(!Array.isArray(result?.data)){
        if(!i)return null;
        warnings.push('Facebook returned only part of the '+(edge==='ratings'?'recommendations.':'post history.'));
        break;
      }
      for(const r of result.data){
        const stamp=Date.parse(r?.created_time);
        if(!Number.isFinite(stamp)||stamp<since*1000||stamp>=until*1000)continue;
        const value=convert(r,localDay.format(stamp));
        if(value)rows.set(value.id,value);
      }
      if(!result.paging?.next)break;
      const next=result.paging?.cursors?.after;
      if(!next||next===after||i===3){
        warnings.push('Facebook '+(edge==='ratings'?'recommendations':'posts')+' may be incomplete for this month.');
        break;
      }
      after=next;
    }
    return Array.from(rows.values()).sort((a,b)=>b.date.localeCompare(a.date));
  }
  async function insight(metric:string):Promise<number|null>{
    const resp=await graph(me.id+'/insights',{metric,period:'day',...windowParams});
    const values=Array.isArray(resp?.data)?resp.data.find((r:any)=>r?.name===metric)?.values:null;
    if(!Array.isArray(values))return null;
    const byDay=new Map<string,number>();
    for(const point of values){
      if(typeof point?.value!=='number'||!Number.isFinite(point.value))continue;
      const end=Date.parse(point.end_time);
      if(!Number.isFinite(end))continue;
      // Daily insights end at the next reporting boundary. Use the interval's midpoint.
      const date=localDay.format(end-12*3600000);
      if(date.startsWith(month))byDay.set(date,point.value);
    }
    return byDay.size?[...byDay.values()].reduce((sum,v)=>sum+v,0):null;
  }
  const [posts,reviews,views,engagements,visits]=await Promise.all([
    readEdge('published_posts','id,created_time,message,permalink_url',(r,date)=>{
      const id=clean(r.id,90);
      if(!/^\d+(?:_\d+)?$/.test(id))return null;
      const link=clean(r.permalink_url,1500);
      const url=/^https:\/\/(?:[a-z0-9-]+\.)*facebook\.com\//i.test(link)?link.split(/[?#]/)[0]:'';
      return {id,date,title:clean(r.message,2000)||'Facebook post',url};
    }),
    readEdge('ratings','created_time,review_text,recommendation_type,rating,reviewer,open_graph_story',(r,date)=>{
      const name=clean(r.reviewer?.name,120)||'Facebook customer';
      const body=clean(r.review_text,5000);
      const recommendation=clean(r.recommendation_type,20);
      const rating=Number.isInteger(r.rating)&&r.rating>=1&&r.rating<=5?r.rating:null;
      const story=clean(r.open_graph_story?.id,90);
      const id=/^\d+(?:_\d+)?$/.test(story)?story:dashboardMetaHash('sha256').update(JSON.stringify([me.id,r.created_time,name])).digest('hex').slice(0,24);
      return {id,name,body,rating,recommendation,date};
    }),
    insight('page_media_view'),insight('page_post_engagements'),insight('page_views_total')
  ]);
  if(posts===null)warnings.push('Facebook published posts unavailable. Check pages_read_engagement.');
  if(reviews===null)warnings.push('Facebook recommendations unavailable. Check pages_read_user_content and your Page role.');
  if([views,engagements,visits].includes(null))warnings.push('Some Page insights are unavailable. Check read_insights, Page eligibility, and reporting delays.');
  return {page,posts,metrics:{views,engagements,visits},reviews,warnings};
}

// Owner-only dashboard bridge. This token grants read access only to the two
// fixed projections below. It cannot be used with CRM user or worker methods.
function registerDashboardRead(app:Express) {
  app.get('/api/reports/marketing-dashboard',async(req,res)=>{
    res.set('Cache-Control','private, no-store');
    const secret = process.env.MARKETING_REPORT_TOKEN || '';
    const supplied = Buffer.from(req.get('Authorization') || '');
    const expected = Buffer.from('Bearer '+secret);
    if (secret.length < 40 || supplied.length !== expected.length || !timingSafeEqual(supplied,expected)) {
      res.status(401).json({error:'Report access required.'});
      return;
    }
    if (req.query.source==='facebook') {
      const month=String(req.query.month||'');
      if(!/^20\d{2}-(0[1-9]|1[0-2])$/.test(month)){res.status(400).json({error:'Month required.'});return}
      try {res.json(await dashboardFacebook(month))}
      catch(err) {res.status(502).json({error:err instanceof DashboardPageError?err.message:'Check the Facebook Page token and its Page permissions.'})}
      return;
    }
    if(req.query.source!=='crm'){res.status(400).json({error:'Choose a report.'});return}
    try {res.json(await airKingMarketingRows())}
    catch {res.status(503).json({error:'The CRM report is temporarily unavailable.'})}
  });
}

type MarketingRow=Record<string,any>;
async function airKingMarketingRows() {
  const company='air-king';
  async function rows(table:string, fields:string){
    const data:MarketingRow[]=[];
    for(let page=0;page<60;page++){
      const batch:MarketingRow[]=await result(db().from(table).select(fields)
        .eq('company_id',company).order('id').range(page*300,page*300+299));
      data.push(...batch);
      if(batch.length<300)return data;
    }
    throw new Error('Report limit reached');
  }
  const [leads,jobs,quotes,invoices,customers]=await Promise.all([
    rows('leads','id,customer_id,status,source,name,city,service_type,last_contact_at,converted_at,created_at,metadata'),
    rows('work_orders','id,customer_id,created_at,data'),
    rows('quotes','id,customer_id,created_at,data'),
    rows('invoices','id,customer_id,created_at,data'),
    rows('customers','id,data')
  ]);
  const people=new Map(customers.map(c=>[String(c.id),c.data||{}]));
  const clean=(v:any,n=90)=>typeof v==='string'?v.trim().slice(0,n):'';
  function abbreviated(v:any) {
    const parts=clean(v).split(/\s+/);
    return parts[0]+(parts.length>1?' '+parts.at(-1)?.slice(0,1)+'.':'');
  }
  const valid=(r:MarketingRow)=>r.data&&!r.data.deletedAt&&!/^(void|cancel|delet|refund|declin|replac|archiv)/i.test(r.data.status||'');
  const common=(r:MarketingRow)=>{
    const d=r.data||{};
    const c=people.get(String(r.customer_id||d.customerId))||{};
    const address=Array.isArray(c.properties)&&c.properties.length===1?c.properties[0]:null;
    return {id:String(r.id),customer:String(r.customer_id||d.customerId||''),created:r.created_at,
      name:abbreviated(d.customerName||c.name),town:clean(d.property?.city||address?.city),
      source:clean(c.leadSource),state:clean(d.status),quote:clean(d.quoteId)};
  };
  return {
    generatedAt:new Date().toISOString(),
    leads:leads.filter(r=>!/^(spam|duplicate|deleted|test)$/i.test(r.status)).map(r=>{
      const a=r.metadata?.attribution||{};
      return {id:String(r.id),customer:String(r.customer_id||''),created:r.created_at,
        name:abbreviated(r.name),town:clean(r.city),state:clean(r.status),type:clean(r.service_type),
        source:clean(r.source),provider:clean(r.metadata?.provider),urgent:r.metadata?.is_emergency===true,
        missed:r.metadata?.missed_call===true,contacted:!!r.last_contact_at,converted:!!r.converted_at,
        utm:clean(a.utm_source),medium:clean(a.utm_medium),googleAd:!!a.gclid,facebook:!!a.fbclid};
    }),
    jobs:jobs.filter(valid).map(r=>({...common(r),scheduled:clean(r.data.scheduledDate),type:clean(r.data.type),
      selected:clean(r.data.selectedOption)})),
    quotes:quotes.filter(r=>valid(r)&&!r.data.revisedBy&&r.data.status!=='Draft').map(r=>{
      const d=r.data, options=Array.isArray(d.options)?d.options:[];
      const picked=options.find((o:any)=>d.selectedOption&&(o?.tier===d.selectedOption||o?.label===d.selectedOption))||(options.length===1?options[0]:null);
      return {...common(r),type:clean(d.jobType),job:clean(d.convertedWorkOrderId),accepted:clean(d.acceptedAt||d.staffAcceptedAt),
        price:picked?Number(picked.customerPriceOverride??picked.customerPrice)||0:0};
    }),
    invoices:invoices.filter(r=>valid(r)&&r.data.status!=='Draft').map(r=>({
      ...common(r),job:clean(r.data.workOrderId),amount:Math.max(0,Number(r.data.amount)||0),
      paid:Math.max(0,Number(r.data.paidAmount)||0),sent:clean(r.data.sentAt||r.data.sentDate)
    }))
  };
}

