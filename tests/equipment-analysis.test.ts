import test from "node:test";
import assert from "node:assert/strict";
import { confirmedEquipment, analysisSchema, equipmentFields } from "../shared/equipment-analysis";
import { analyzeNameplate } from "../server/crm/equipment-analysis";
test("AI unavailable never returns fabricated equipment",async()=>{
  const original=process.env.OPENAI_API_KEY;
  delete process.env.OPENAI_API_KEY;
  try {await assert.rejects(analyzeNameplate("data:image/jpeg;base64,AAAA"),/not connected/);} finally {if(original)process.env.OPENAI_API_KEY=original;}
});
test("equipment confirmation rejects invalid years and unknown types",()=>{
  const data={brand:"Champion",model:"",serial:"",type:"AC",capacity:"3 tons",efficiency:"",refrigerant:"R22",manufactureYear:2000,notes:""};
  assert.equal(confirmedEquipment.safeParse(data).success,true);
  assert.equal(confirmedEquipment.safeParse({...data,manufactureYear:3000}).success,false);
  assert.equal(confirmedEquipment.safeParse({...data,type:"Unknown"}).success,false);
  assert.equal(analysisSchema.safeParse({note:"looks old"}).success,false);
});

test("mini receives only the image and produces a verified review draft",async()=>{
 const before=process.env.OPENAI_API_KEY;
 process.env.OPENAI_API_KEY="mock";
 const image="data:image/jpeg;base64,AAAA";
 const fields=Object.fromEntries(equipmentFields.map(key=>[key,{value:null,confidence:"unknown",evidence:""}]));
 fields.serial={value:"001-A",confidence:"high",evidence:"SER 001-A"};
 fields.refrigerant={value:"R22",confidence:"unknown",evidence:"unreadable"};
 const fake=(draft:unknown,status="completed"):typeof fetch=>async()=>Response.json({
  status,output:[{type:"message",role:"assistant",content:[{type:"output_text",text:JSON.stringify(draft)}]}],
 });
 try{
  let payload:any;
  const draft=await analyzeNameplate(image,async(url,options)=>{
   payload=JSON.parse(String(options?.body));
   return fake({fields,note:"Verify serial"})(url,options);
  });
  assert.equal(payload.model,"gpt-4.1-mini");
  assert.equal(payload.store,false);
  assert.deepEqual(payload.input,[{role:"user",content:[{type:"input_image",image_url:image,detail:"high"}]}]);
  assert.equal(payload.text.format.strict,true);
  assert.equal(draft.fields.serial.value,"001-A");
  assert.equal(draft.fields.refrigerant.value,null);
  await assert.rejects(analyzeNameplate(image,fake({fields,note:""},"incomplete")),/verified/);
  await assert.rejects(analyzeNameplate(image,fake({})),/verified/);
  fields.serial={value:null,confidence:"unknown",evidence:""};
  await assert.rejects(analyzeNameplate(image,fake({fields,note:""})),/No readable/);
  await assert.rejects(analyzeNameplate(image,async()=>new Response(null,{status:429})),/usage limit/);
  for(const code of ["project_spend_limit_exceeded","api_key_spend_limit_exceeded","organization_spend_limit_exceeded","credit_balance_exhausted","rate_limit_exceeded"]){
    const fail=async()=>Response.json({error:{code,type:"insufficient_quota",message:"private"}},{status:429});
    await assert.rejects(analyzeNameplate(image,fail),(e:any)=>e.status===429&&e.message.includes(code)&&!e.message.includes("private"));
  }
  const limited=async()=>Response.json({error:{code:"private",type:"tokens"}},{status:429,headers:{"retry-after":"21"}});
  await assert.rejects(analyzeNameplate(image,limited),(e:any)=>e.message.includes("token rate")&&e.message.includes("21 seconds")&&!e.message.includes("private"));
  await assert.rejects(analyzeNameplate("https://example.invalid",async()=>{throw Error()}),/Choose a JPG/);
 }finally{
  if(before===undefined)delete process.env.OPENAI_API_KEY;
  else process.env.OPENAI_API_KEY=before;
 }
});

import {ageLabel,displaySize,equipmentSummary,retainEquipmentDetails} from "../shared/nameplate-details";
test("age rolls forward without assuming a specific installation date",()=>{
  assert.equal(ageLabel(2019,2026),"About 7 years old · 2019");
  assert.equal(ageLabel(2025,2026),"About 1 year old · 2025");
  assert.equal(ageLabel(2026,2026),"Built this year");
  assert.equal(ageLabel(2027,2026),"Year unknown");
  assert.equal(ageLabel(null,2026),"Year unknown");
});
test("explicit cooling capacities display tons without converting heating or mixed ratings",()=>{
  assert.equal(displaySize("AC","30,000 BTU/h"),"2.5 tons · 30,000 BTU/h cooling");
  assert.equal(displaySize("Heat Pump","Cooling: 48000 BTUH"),"4 tons · 48,000 BTU/h cooling");
  assert.equal(displaySize("Furnace","96000 BTU/h"),"96000 BTU/h");
  assert.equal(displaySize("Heat Pump","Heating: 48000 BTU/h"),"Heating: 48000 BTU/h");
  assert.equal(displaySize("AC","3 tons"),"3 tons");
});
test("a partial scan retains confirmed specs and shows all six details",()=>{
  const before={brand:"Test",type:"Furnace",model:"001-X",serial:"00001",capacity:"Input 80000 BTU/h · Output 76000 BTU/h",manufactureYear:2018,efficiency:"95% AFUE",notes:"Upstairs"};
  const merged=retainEquipmentDetails(before,{brand:"",serial:"",capacity:"",manufactureYear:null,efficiency:"",notes:"Label worn"});
  assert.deepEqual(merged,{...before,notes:"Upstairs\nLabel worn"});
  assert.equal(equipmentSummary(merged).length,6);
  assert.equal(equipmentSummary(merged)[5].value,"95% AFUE");
  assert.equal(equipmentSummary({})[5].value,"Not recorded");
});
test("nameplate response populates size and identity without inventing an efficiency",async()=>{
 const previous=process.env.OPENAI_API_KEY;
 process.env.OPENAI_API_KEY="mock";
 try{
  const values:Record<string,string>={manufacturer:"Example",model:"AC-030",serial:"000-22",equipmentType:"AC",capacity:"Cooling: 30000 BTU/h",manufactureYear:"2019"};
  const fields=Object.fromEntries(equipmentFields.map(k=>[k,{value:values[k]||null,confidence:values[k]?"high":"unknown",evidence:""}]));
  const result=await analyzeNameplate("data:image/jpeg;base64,AAAA",async()=>Response.json({status:"completed",output:[{type:"message",role:"assistant",content:[{type:"output_text",text:JSON.stringify({fields,note:""})}]}]}));
  assert.equal(result.fields.capacity.value,"2.5 tons · 30,000 BTU/h cooling");
  assert.equal(result.fields.manufactureYear.value,"2019");
  assert.equal(result.fields.efficiency.value,null);
  assert.equal(result.fields.serial.value,"000-22");
 }finally{if(previous===undefined)delete process.env.OPENAI_API_KEY;else process.env.OPENAI_API_KEY=previous}
});
