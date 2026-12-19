import {campaignReport} from "../shared/campaign-report.ts";
import {test} from "node:test";
import assert from "node:assert/strict";
import {ownerReview} from "../shared/owner-review.ts";
const now=Date.parse("2026-12-18T04:00Z");
const lead={id:"one",name:"Fixture",source:"phone",status:"new",phone:"8165550100",created_at:"2026-12-17T20:00Z"};
const q={id:"Q1",customerName:"Fixture",customerId:"C",status:"Quote Sent",sentAt:"2026-12-10",options:[{customerPrice:1200,totalCost:1010.31}]};
const run=(ls=[],qs=[],ws=[],is=[])=>ownerReview(ls,qs,ws,is,now);
test("urgent visible even if older, repeated phones are marked, closed leads ignored",()=>{
 const rows=run([lead,{...lead,id:"a b",phone:"+1 816 555 0100",created_at:"2026-09-01",metadata:{is_emergency:true}},{...lead,status:"spam"}],[q]);
 assert.deepEqual(rows.map(r=>r.rank),[0,1,2]);assert.match(rows[0].href,/a%20b/);assert.match(rows[1].note,/duplicate/);
});
test("check missed costs and cent rounding",()=>{
 assert.match(run([],[q])[0].note,/below/);
 assert.doesNotMatch(run([],[{...q,options:[{customerPrice:113.81,totalCost:91.05}]}])[0].note,/below/);
 assert.match(run([],[{...q,options:[]}])[0].note,/Check costs/);
});
test("never recommends a quote for a customer with related work, another win or invoice",()=>{
 for (const r of [run([],[q],[{customerId:"C"}]),run([],[q],[],[{customerId:"C"}]),run([],[q,{...q,id:"Q2",status:"Won"}])])assert.equal(r[0].rank,5);
 assert.equal(run([],[q],[],[{customerId:"C",deletedAt:"2026-12-11"}])[0].rank,2);
});
test("exclude fresh, closed, declined and deleted quotes, hold missing dates",()=>{
 assert.equal(run([],[{...q,sentAt:"2026-12-17"},{...q,status:"Won"},{...q,deletedAt:"x"},{...q,declinedAt:"x"}]).length,0);
 assert.equal(run([],[{...q,sentAt:null}])[0].rank,5);
});
test("older quotes and multiple open quotes require review",()=>{
 assert.equal(run([],[{...q,sentAt:"2026-10-30"}])[0].rank,4);
 assert.deepEqual(run([],[q,{...q,id:"Q2"}]).map(x=>x.rank),[5,5]);
});
test("compare gross dollars even if both options clear 20%, skip equal prices",()=>{
 const options=[{customerPrice:1100,totalCost:800},{customerPrice:1000,totalCost:650}];
 const note=run([],[{...q,options}])[0].note;
 assert.match(note,/reduces estimated gross by \$50\.00/);
 assert.doesNotMatch(note,/below/);
 assert.doesNotMatch(run([],[{...q,options:[{...options[0],customerPrice:1000},options[1]]}])[0].note,/reduces/);
});
test("only show drafts with pricing issues and keep them out of customer follow-up",()=>{
 const draft={...q,status:"Draft",sentAt:undefined};
 assert.equal(run([],[{...draft,options:[{customerPrice:1000,totalCost:750}]}]).length,0);
 assert.equal(run([],[{...draft,deletedAt:"2026-12-17"}]).length,0);
 const row=run([],[draft])[0];
 assert.equal(row.rank,3);
 assert.match(row.title,/before sending/);
 assert.match(row.note,/below/);
});
test("first web form owns the group, duplicate won is counted once and outranks qualified",()=>{
 const first={...lead,source:"website",status:"qualified",metadata:{attribution:{utm_source:"google",utm_campaign:"winter27_ducts"}}};
 const won={...first,phone:"+1 816 555 0100",id:"2",created_at:"2026-12-17T20:05Z",status:"won",metadata:{attribution:{utm_source:"facebook"}}};
 assert.deepEqual(campaignReport([won,first,{...won,id:"3"}],now),{
  forms:3,contacts:1,rows:[{label:"Google · ducts",groups:1,qualified:0,won:1}]});
});
test("28 days of web forms only, skip spam and future rows, missing phones stay separate, hide arbitrary tags",()=>{
 const a={...lead,source:"website",phone:null,status:"qualified"};
 const b={...a,id:"two",metadata:{attribution:{utm_source:"not-listed",utm_campaign:"private-data"}}};
 const result=campaignReport([a,b,lead,{...a,status:"spam"},{...a,created_at:"2026-11-01"},{...a,created_at:"2027-01-01"}],now);
 assert.deepEqual([result.forms,result.contacts],[2,2]);
 assert.deepEqual(result.rows.map(x=>x.label),["Other tagged","Untagged"]);
 assert.equal(result.rows[1].qualified,1);
});
