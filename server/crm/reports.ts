import { timingSafeEqual } from "node:crypto";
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


// Owner-only dashboard bridge. This token grants read access only to the CRM
// projection below. It cannot be used with CRM user or worker methods.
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
    // Never use the app's messaging and lead-management credentials for reports.
    if(req.query.source==='facebook'){
      res.status(409).json({error:'Facebook requires a separate read-only Page token. The CRM’s shared token is disabled for marketing reports.'});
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

