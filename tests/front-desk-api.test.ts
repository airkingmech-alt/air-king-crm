import {test} from "node:test";
import assert from "node:assert/strict";
import express from "express";
import {once} from "node:events";
import {registerFrontDesk} from "../server/crm/front-desk";
import {db} from "../server/crm/core";

test("public gate, ticket binding, edit revocation and a simulated RPC conflict",async t=>{
  delete process.env.AIR_KING_ONLINE_BOOKING;
  delete process.env.AIR_KING_LIVE_VOICE;
  process.env.SUPABASE_URL="https://front-desk-test.supabase.invalid";
  process.env.SUPABASE_SERVICE_ROLE_KEY="test-only";
  const calls:any[]=[];
  const details={service:"Heating repair",issue:"Rattling furnace",street:"123 Sample Lane",city:"Kearney",zip:"64060",name:"Jamie Sample",phone:"8165550134",email:"",date:"2027-01-05",time:"08:00"};
  let conflict=false;
  const client=db() as any;
  client.rpc=async (name:string,args:any)=>{
    calls.push({name,args});
    if(name==="crm_front_desk_slots")return {data:[{date:details.date,time:details.time,technician:"private"}]};
    assert.equal(name,"crm_front_desk_book");
    if(conflict)return {error:{code:"P0001",message:"sensitive diagnostic"}};
    return {data:{date:details.date,time:details.time,reference:"AK-TEST",private:"secret"}};
  };
  const app=express();app.use(express.json());registerFrontDesk(app);
  const server=app.listen(0,"127.0.0.1");await once(server,"listening");
  t.after(()=>{server.close();server.closeAllConnections();delete process.env.AIR_KING_ONLINE_BOOKING});
  const root="http://127.0.0.1:"+(server.address() as any).port+"/api/";
  async function request(path="",body?:any,origin="https://air-king-crm.onrender.com"){
    const res=await fetch(root+"public/front-desk"+path,{method:body?"POST":"GET",headers:{"Content-Type":"application/json",Origin:origin},body:body?JSON.stringify(body):undefined});
    const data=await res.json();return {status:res.status,data};
  }
  assert.deepEqual((await request()).data,{enabled:false});
  for(const name of ["review","confirm","live","discard"])assert.equal((await request("/"+name,{})).status,403);
  assert.notEqual((await fetch(root+"front-desk/preview")).status,200);
  assert.equal(calls.length,0);
  process.env.AIR_KING_ONLINE_BOOKING="approved"; // this test process uses a fake DB only
  assert.deepEqual((await request()).data,{enabled:true,live:false,slots:[{date:details.date,time:details.time}]});
  const body={details,website:""};
  assert.equal((await request("/review",body,"https://untrusted.invalid")).status,403);
  assert.equal((await request("/review",{...body,website:"honeypot"})).status,400);
  assert.equal((await request("/review",{...body,details:{...details,issue:"gas leak"}})).status,400);
  assert.equal((await request("/review",{...body,details:{...details,technicianId:"wrong"}})).status,400);
  const a=(await request("/review",body)).data;
  assert.ok(a.ticket);assert.equal(calls.filter(c=>c.name==="crm_front_desk_book").length,0);
  assert.equal((await request("/confirm",{ticket:a.ticket,confirm:false})).status,400);
  assert.equal((await request("/confirm",{ticket:a.ticket,confirm:true,details})).status,400);
  await request("/discard",{ticket:a.ticket});
  assert.equal((await request("/confirm",{ticket:a.ticket,confirm:true})).status,409);
  const b=(await request("/review",body)).data;
  conflict=true;
  const denied=await request("/confirm",{ticket:b.ticket,confirm:true});
  assert.equal(denied.status,409);assert.doesNotMatch(JSON.stringify(denied),/sensitive/);
  conflict=false;
  const ok=await request("/confirm",{ticket:b.ticket,confirm:true});
  assert.equal(ok.status,201);
  assert.deepEqual(ok.data,{confirmed:true,date:details.date,time:details.time,reference:"AK-TEST"});
  assert.deepEqual(calls.at(-1).args,{p_request:b.ticket,p_details:details});
});
