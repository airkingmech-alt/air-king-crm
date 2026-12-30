"use client";

import { calculateQuotePricing } from "@/lib/quote-pricing";
import { coolingSizes, quoteSizing, selectedCoolingTons } from "@/lib/quote-equipment-size";
import { equipmentLabel, type QuoteSupplier } from "@/lib/supplier-equipment";
import type { Brand, PricebookItem as Equipment } from "@/data/pricebook";

import { useEffect, useMemo, useRef, useState } from "react";
import VoiceFill,{VoiceChange} from "./voice-fill";
import ManualJStep,{calculateManualJ,defaultManualJInputs,ManualJInputs} from "./manual-j-step";

export type BuilderLine={id:number;category:string;description:string;qty:number;unit:string;cost:number;equipmentId?:string};
type BakerCatalog = { items: Equipment[]; loading: boolean; error: string; retry: () => void };
type DuctItem={category:string;sku:string;name:string;cost:number};
export type Project={customer:string;address:string;email:string;phone:string;projectName:string;squareFeet:string;floors:string;foundation:string;notes:string};
type VentType="bvent"|"pvc"|"none";

const money=new Intl.NumberFormat("en-US",{style:"currency",currency:"USD"});
const steps=[
  {id:"project",label:"House & Project"},{id:"load",label:"Quick Manual J"},{id:"equipment",label:"Equipment"},{id:"duct",label:"Ductwork & Airflow"},
  {id:"gas",label:"Gas & Venting"},{id:"electrical",label:"Electrical & Controls"},{id:"registers",label:"Registers & Accessories"},{id:"labor",label:"Labor & Subcontractors"},
] as const;
type StepId=typeof steps[number]["id"]|"review";
const electricalOptions=[
  {id:"disconnect",name:"60A non-fused HVAC disconnect",cost:25},{id:"whip",name:"6 ft HVAC electrical whip",cost:35},
  {id:"thermostat",name:"Basic digital thermostat",cost:55},{id:"lowVoltage",name:"Low-voltage wire and controls allowance",cost:150},
  {id:"surge",name:"HVAC surge protector",cost:110},{id:"electrician",name:"Electrical subcontractor allowance",cost:1200},
] as const;

export default function NewHouseBuilder({equipment: kearney,baker,onSupplierChange,ductItems,onBuildQuote,initialState,initialProject,readOnly=false,busy=false,onStateChange}:{onStateChange?:(state:Record<string,unknown>)=>void;equipment:Equipment[];baker?:BakerCatalog;onSupplierChange?:(supplier:QuoteSupplier)=>void;ductItems:DuctItem[];initialState?:Record<string,unknown>;initialProject?:Partial<Project>;readOnly?:boolean;busy?:boolean;onBuildQuote:(project:Project,lines:BuilderLine[],state:Record<string,unknown>)=>void}){
  function useSavedState<T>(key:string,initial:T|(()=>T)) { return useState<T>(()=>initialState && key in initialState ? initialState[key] as T : typeof initial==='function' ? (initial as ()=>T)() : initial); }

  const nextId=useRef(Math.max(0,...([...(initialState?.equipmentLines as BuilderLine[] || []),...(initialState?.ductLines as BuilderLine[] || [])].map(x=>x.id)))+1);
  const [active,setActive]=useSavedState<StepId>("active","project");
  const [project,setProject]=useSavedState<Project>("project",{customer:"",address:"",email:"",phone:"",projectName:"New House HVAC Installation",squareFeet:"",floors:"1",foundation:"Slab",notes:"",...initialProject});
  const [manualJ,setManualJ]=useSavedState<ManualJInputs>("manualJ",defaultManualJInputs);
  const [equipmentLines,setEquipmentLines]=useSavedState<BuilderLine[]>("equipmentLines",[]),[ductLines,setDuctLines]=useSavedState<BuilderLine[]>("ductLines",[]);
  const [brand,setBrand]=useSavedState<Brand>("brand","Champion"),[equipmentCategory,setEquipmentCategory]=useSavedState("equipmentCategory","Condenser"),[equipmentModel,setEquipmentModel]=useSavedState("equipmentModel","");
  const [ductCategory,setDuctCategory]=useSavedState("ductCategory","Rectangular Trunk Duct"),[ductSku,setDuctSku]=useSavedState("ductSku",""),[ductQty,setDuctQty]=useSavedState("ductQty",1),[supplyRuns,setSupplyRuns]=useSavedState("supplyRuns",0),[returnRuns,setReturnRuns]=useSavedState("returnRuns",0);
  const [ventType,setVentType]=useSavedState<VentType>("ventType","bvent"),[ventFeet,setVentFeet]=useSavedState("ventFeet",0),[ventUnitCost,setVentUnitCost]=useSavedState("ventUnitCost",14),[pvcFeet,setPvcFeet]=useSavedState("pvcFeet",0),[pvcUnitCost,setPvcUnitCost]=useSavedState("pvcUnitCost",5),[pvcFittings,setPvcFittings]=useSavedState("pvcFittings",0),[gasAllowance,setGasAllowance]=useSavedState("gasAllowance",0);
  const [electrical,setElectrical]=useSavedState<Record<string,boolean>>("electrical",{}),[electricalCosts,setElectricalCosts]=useSavedState<Record<string,number>>("electricalCosts",()=>Object.fromEntries(electricalOptions.map(x=>[x.id,x.cost])));
  const [supplyQty,setSupplyQty]=useSavedState("supplyQty",0),[supplyCost,setSupplyCost]=useSavedState("supplyCost",18),[returnQty,setReturnQty]=useSavedState("returnQty",0),[returnCost,setReturnCost]=useSavedState("returnCost",85),[filterQty,setFilterQty]=useSavedState("filterQty",0),[filterCost,setFilterCost]=useSavedState("filterCost",85),[accessoryAllowance,setAccessoryAllowance]=useSavedState("accessoryAllowance",0);
  const [crewDays,setCrewDays]=useSavedState("crewDays",0),[crewDayCost,setCrewDayCost]=useSavedState("crewDayCost",960),[plumberAllowance,setPlumberAllowance]=useSavedState("plumberAllowance",0),[craneAllowance,setCraneAllowance]=useSavedState("craneAllowance",0),[permitAllowance,setPermitAllowance]=useSavedState("permitAllowance",0),[otherLabor,setOtherLabor]=useSavedState("otherLabor",0);

  const [equipmentTons, setEquipmentTons] = useSavedState("equipmentTons", "");
  const isBaker = brand === "Grandaire";
  const equipment = isBaker ? (baker?.items || []) : kearney;
  const changeBrand = (next: Brand) => {
    const supplier = next === "Grandaire" ? "Baker" : "Kearney";
    if (isBaker !== (supplier === "Baker") && equipmentLines.length) {
      if (!window.confirm(`Switch to ${supplier} and remove the equipment already selected? The rest of this takeoff will stay in place.`)) return;
      setEquipmentLines([]);
    }
    onSupplierChange?.(supplier);
    setBrand(next);
    setEquipmentModel("");
  };
  const brandItems = equipment.filter(x => x.brand === brand);
  const equipmentCategories = Array.from(new Set(brandItems.map(x => x.category)));
  const category = equipmentCategories.find(c => c === equipmentCategory) ?? equipmentCategories[0];
  const typeItems = brandItems.filter(x => x.category === category);
  const sizes = coolingSizes(brandItems);
  const inferredTons = selectedCoolingTons(equipmentLines.map(line => equipment.find(x => x.id === line.equipmentId)));
  const sizing = quoteSizing(equipmentTons, inferredTons);
  const blower = category === "Furnace" ? sizing.blower : undefined;
  const matchingEquipment = typeItems.filter(sizing.matches);
  const selectedEquipment = matchingEquipment.find(x => x.model === equipmentModel) ?? matchingEquipment[0];
  const loading = isBaker && !!baker?.loading;
  const catalogError = isBaker && baker?.error;
  const unavailable = readOnly ? [] : equipmentLines.filter(line => !equipment.some(item => item.id === line.equipmentId && item.cost === line.cost));
  const equipmentReady = readOnly || (!loading && !catalogError && !unavailable.length);
  const ductCategories=Array.from(new Set(ductItems.map(x=>x.category))),matchingDuct=ductItems.filter(x=>x.category===ductCategory),selectedDuct=matchingDuct.find(x=>x.sku===ductSku)??matchingDuct[0];
  const loadResult=useMemo(()=>calculateManualJ(manualJ,project),[manualJ,project]);
  const complete:Record<typeof steps[number]["id"],boolean>={
    project:Boolean(project.customer.trim()&&project.address.trim()&&Number(project.squareFeet)>0),load:loadResult.requiredInputsComplete&&loadResult.coolingTotal>0&&loadResult.heating>0,equipment:equipmentReady&&equipmentLines.length>=2,
    duct:ductLines.length>0&&supplyRuns>0&&returnRuns>0,gas:ventType==="none"||(gasAllowance>0&&(ventType==="bvent"?ventFeet>0:pvcFeet>0&&pvcFittings>0)),
    electrical:Object.values(electrical).some(Boolean),registers:supplyQty>0&&returnQty>0&&filterQty>0,labor:crewDays>0&&crewDayCost>0,
  };
  const completedCount=Object.values(complete).filter(Boolean).length,requiredCount=steps.length;
  const finalLines=useMemo(()=>{
    const lines:BuilderLine[]=[...equipmentLines,...ductLines];let id=-1000000;
    if(ventType==="bvent")lines.push({id:id++,category:"Materials",description:"Type B gas vent piping",qty:ventFeet,unit:"FT",cost:ventUnitCost});
    if(ventType==="pvc")lines.push({id:id++,category:"Materials",description:"High-efficiency furnace PVC intake and exhaust piping",qty:pvcFeet,unit:"FT",cost:pvcUnitCost},{id:id++,category:"Materials",description:"PVC vent fittings, termination and supports allowance",qty:1,unit:"LS",cost:pvcFittings});
    if(ventType!=="none")lines.push({id:id++,category:"Materials",description:"Gas piping, fittings and connection allowance",qty:1,unit:"LS",cost:gasAllowance});
    electricalOptions.filter(x=>electrical[x.id]).forEach(x=>lines.push({id:id++,category:x.id==="electrician"?"Other Costs":"Materials",description:x.name,qty:1,unit:"EA",cost:electricalCosts[x.id]??x.cost}));
    lines.push({id:id++,category:"Materials",description:"Supply registers and grilles",qty:supplyQty,unit:"EA",cost:supplyCost},{id:id++,category:"Materials",description:"Return-air grilles",qty:returnQty,unit:"EA",cost:returnCost},{id:id++,category:"Materials",description:"Filter racks / filter drawers",qty:filterQty,unit:"EA",cost:filterCost});
    if(accessoryAllowance>0)lines.push({id:id++,category:"Materials",description:"HVAC accessories allowance",qty:1,unit:"LS",cost:accessoryAllowance});
    lines.push({id:id++,category:"Labor",description:"New construction HVAC installation labor",qty:crewDays,unit:"DAY",cost:crewDayCost});
    [["Plumbing subcontractor allowance",plumberAllowance],["Crane allowance",craneAllowance],["Permit allowance",permitAllowance],["Other labor / subcontractor allowance",otherLabor]].forEach(([description,cost])=>{if(Number(cost)>0)lines.push({id:id++,category:"Other Costs",description:String(description),qty:1,unit:"LS",cost:Number(cost)});});
    return lines;
  },[equipmentLines,ductLines,ventType,ventFeet,ventUnitCost,pvcFeet,pvcUnitCost,pvcFittings,gasAllowance,electrical,electricalCosts,supplyQty,supplyCost,returnQty,returnCost,filterQty,filterCost,accessoryAllowance,crewDays,crewDayCost,plumberAllowance,craneAllowance,permitAllowance,otherLabor]);
  const equipmentSubtotal=finalLines.filter(x=>x.category==="Equipment").reduce((sum,x)=>sum+x.qty*x.cost,0),laborSubtotal=finalLines.filter(x=>x.category==="Labor"||x.category==="Other Costs").reduce((sum,x)=>sum+x.qty*x.cost,0),materialsSubtotal=finalLines.filter(x=>x.category==="Materials").reduce((sum,x)=>sum+x.qty*x.cost,0),validCosts=finalLines.every(x=>Number.isFinite(x.qty)&&Number.isFinite(x.cost)&&x.qty>=0&&x.cost>=0),selling=validCosts?calculateQuotePricing(equipmentSubtotal,laborSubtotal,materialsSubtotal).customerPrice:0;
  const addEquipment=()=>{if(!selectedEquipment)return;setEquipmentLines([...equipmentLines,{id:nextId.current++,category:"Equipment",description:equipmentLabel(selectedEquipment),equipmentId:selectedEquipment.id,qty:1,unit:"EA",cost:selectedEquipment.cost}]);};
  const addDuct=()=>{if(!selectedDuct)return;setDuctLines([...ductLines,{id:nextId.current++,category:"Materials",description:`${selectedDuct.name} - ${selectedDuct.sku}`,qty:ductQty,unit:"EA",cost:selectedDuct.cost}]);};
  const goNext=()=>{const index=steps.findIndex(x=>x.id===active);setActive(index<steps.length-1?steps[index+1].id:"review");};
  const goBack=()=>{if(active==="review"){setActive("labor");return;}const index=steps.findIndex(x=>x.id===active);if(index>0)setActive(steps[index-1].id);};
  const interpretVoice=(spoken:string)=>{
    const text=spoken.toLowerCase().replace(/,/g,"");const changes:VoiceChange[]=[];
    const add=(field:string,label:string,value:string|number|boolean,display=String(value),data?:VoiceChange["data"])=>changes.push({field,label,value,display,data});
    const number=(pattern:RegExp)=>{const match=text.match(pattern);return match?Number(match[1]):null};
    const words=(pattern:RegExp)=>spoken.match(pattern)?.[1]?.trim().replace(/[.,]+$/,"")??"";
    const customerName=words(/customer(?: is| name is| name)?\s+(.+?)(?=,|\s+address|\s+at\s+\d|\s+project|$)/i);if(customerName)add("customer","Customer / builder",customerName);
    const addressValue=words(/address(?: is)?\s+(.+?)(?=,|\s+project|\s+square feet|$)/i);if(addressValue)add("address","Project address",addressValue);
    const sqft=number(/(\d+(?:\.\d+)?)\s*(?:square feet|square foot|sq\.?\s*ft)/);if(sqft)add("squareFeet","Conditioned square feet",sqft,sqft.toLocaleString());
    const floorsValue=number(/(\d+(?:\.5)?)\s*(?:story|stories|floor|floors)/);if(floorsValue)add("floors","Floors",String(floorsValue));
    for(const foundationValue of ["walkout basement","crawlspace","basement","slab"]){if(text.includes(foundationValue)){add("foundation","Foundation",foundationValue.replace(/\b\w/g,x=>x.toUpperCase()));break;}}
    for(const [field,label,pattern] of [
      ["mj:winterOutdoor","Winter outdoor design temperature",/(?:winter|heating) design(?: temperature)?(?: of| is| at)?\s*(-?\d+(?:\.\d+)?)\s*(?:degrees|°|f)?/],
      ["mj:summerOutdoor","Summer outdoor design temperature",/(?:summer|cooling) design(?: temperature)?(?: of| is| at)?\s*(\d+(?:\.\d+)?)\s*(?:degrees|°|f)?/],
      ["mj:wallR","Wall insulation",/r[- ]?(\d+(?:\.\d+)?)\s*(?:walls?|wall insulation)/],
      ["mj:ceilingR","Ceiling insulation",/r[- ]?(\d+(?:\.\d+)?)\s*(?:ceiling|attic|roof)/],
      ["mj:floorR","Floor insulation",/r[- ]?(\d+(?:\.\d+)?)\s*(?:floor|foundation)/],
      ["mj:ach50","Blower door target",/(\d+(?:\.\d+)?)\s*(?:ach50|ach at 50)/],
      ["mj:ductR","Duct insulation",/r[- ]?(\d+(?:\.\d+)?)\s*duct/],
      ["mj:windowU","Window U-factor",/(?:window )?u[- ]?factor(?: of| is)?\s*(\d+(?:\.\d+)?)/],
      ["mj:windowShgc","Window SHGC",/(?:window )?shgc(?: of| is)?\s*(\d+(?:\.\d+)?)/],
    ] as const){const value=number(pattern);if(value!==null)add(field,label,value,String(value));}
    for(const [direction,field] of [["north","northWindow"],["east","eastWindow"],["south","southWindow"],["west","westWindow"]] as const){const value=number(new RegExp(`(\\d+(?:\\.\\d+)?)\\s*(?:square feet|square foot|sq\\.?\\s*ft)\\s+(?:of\\s+)?${direction}(?:[- ]facing)? (?:glass|windows?)`));if(value!==null)add(`mj:${field}`,`${direction[0].toUpperCase()+direction.slice(1)} glass area`,value,`${value} ft²`);}
    const supplies=number(/(\d+)\s*(?:supply runs|supplies|supply vents)/);if(supplies!==null)add("supplyRuns","Supply runs",supplies);
    const returns=number(/(\d+)\s*(?:return runs|returns|return vents)/);if(returns!==null)add("returnRuns","Return runs",returns);
    if(/high[- ]efficiency|9[0-9]%|pvc (?:intake|vent|exhaust)/.test(text))add("ventType","Venting method","pvc","High-efficiency furnace — PVC intake and exhaust");else if(/\bb[- ]?vent|80% furnace/.test(text))add("ventType","Venting method","bvent","80% furnace — Type B vent");else if(/no (?:gas|combustion vent|venting)|all[- ]electric/.test(text))add("ventType","Venting method","none","No combustion venting");
    const bventLength=number(/(\d+(?:\.\d+)?)\s*(?:feet|foot|ft)\s+(?:of\s+)?b[- ]?vent/);if(bventLength)add("ventFeet","B-vent length",bventLength,`${bventLength} FT`);
    const bventCost=number(/b[- ]?vent.{0,35}?(?:at|cost(?:s)?|price)\s*\$?(\d+(?:\.\d+)?)\s*(?:per foot|a foot|\/ft)/);if(bventCost!==null)add("ventUnitCost","B-vent cost per foot",bventCost,money.format(bventCost));
    const pvcLength=number(/(\d+(?:\.\d+)?)\s*(?:feet|foot|ft)\s+(?:of\s+)?pvc/);if(pvcLength)add("pvcFeet","Combined PVC intake/exhaust",pvcLength,`${pvcLength} FT`);
    const pvcCost=number(/pvc.{0,35}?(?:at|cost(?:s)?|price)\s*\$?(\d+(?:\.\d+)?)\s*(?:per foot|a foot|\/ft)/);if(pvcCost!==null)add("pvcUnitCost","PVC cost per foot",pvcCost,money.format(pvcCost));
    const pvcFittingCost=number(/pvc (?:fittings|termination|fitting allowance).{0,20}?\$?(\d+(?:\.\d+)?)/);if(pvcFittingCost!==null)add("pvcFittings","PVC fittings and termination",pvcFittingCost,money.format(pvcFittingCost));
    const gasCost=number(/gas (?:piping|line|allowance).{0,25}?\$?(\d+(?:\.\d+)?)/);if(gasCost!==null)add("gasAllowance","Gas piping allowance",gasCost,money.format(gasCost));
    const supplyRegisterQty=number(/(\d+)\s*(?:supply registers|registers|supply grilles)/);if(supplyRegisterQty!==null)add("supplyQty","Supply registers / grilles",supplyRegisterQty);
    const returnGrilleQty=number(/(\d+)\s*(?:return grilles|return registers)/);if(returnGrilleQty!==null)add("returnQty","Return-air grilles",returnGrilleQty);
    const filterRackQty=number(/(\d+)\s*(?:filter racks|filter drawers)/);if(filterRackQty!==null)add("filterQty","Filter racks / drawers",filterRackQty);
    const crewDayQty=number(/(\d+(?:\.\d+)?)\s*(?:crew days|days of labor|labor days)/);if(crewDayQty!==null)add("crewDays","Crew days",crewDayQty);
    const crewCost=number(/(?:crew days|days of labor|labor).{0,30}?(?:at|cost)\s*\$?(\d+(?:\.\d+)?)\s*(?:per day|a day|\/day)/);if(crewCost!==null)add("crewDayCost","Labor cost per crew day",crewCost,money.format(crewCost));
    for(const [field,label,pattern] of [["plumberAllowance","Plumbing subcontractor",/plumb(?:er|ing).{0,25}?\$?(\d+(?:\.\d+)?)/],["craneAllowance","Crane allowance",/crane.{0,20}?\$?(\d+(?:\.\d+)?)/],["permitAllowance","Permit allowance",/permit.{0,20}?\$?(\d+(?:\.\d+)?)/]] as const){const value=number(pattern);if(value!==null)add(field,label,value,money.format(value));}
    for(const option of electricalOptions){const keyword:Record<string,RegExp>={disconnect:/disconnect/,whip:/electrical whip|hvac whip/,thermostat:/thermostat/,lowVoltage:/low[- ]voltage|control wire/,surge:/surge protector/,electrician:/electrician|electrical subcontractor/};if(keyword[option.id].test(text)){add(`electrical:${option.id}`,option.name,true,"Include");const costMatch=number(new RegExp(`${keyword[option.id].source}.{0,25}?(?:at|cost|allowance)?\\s*\\$?(\\d+(?:\\.\\d+)?)`));if(costMatch!==null)add(`electricalCost:${option.id}`,`${option.name} cost`,costMatch,money.format(costMatch));}}
    const brandName=/grand\s*aire?|baker/.test(text)?"Grandaire":/champion/.test(text)?"Champion":/guardian/.test(text)?"Guardian":brand;const ton=number(/(\d(?:\.5)?)\s*ton/);const capacity=ton?String(Math.round(ton*12)).padStart(2,"0"):"";const categories:[RegExp,string][]=[[/heat pump/,"Heat Pump"],[/air conditioner|\bac\b|condenser/,"Condenser"],[/air handler/,"Air Handler"],[/evaporator coil|\bcoil\b/,"Evaporator Coil"],[/furnace/,"Furnace"]];const added=new Set<string>();
    const named = equipment.filter(item => text.includes(item.model.toLowerCase()));
    const voiceSize = quoteSizing(equipmentTons, ton || selectedCoolingTons(named) || inferredTons);
    const voiceItems = equipment.filter(item => item.category !== "Furnace" || voiceSize.matches(item));
    for(const [keyword,category] of categories){if(!keyword.test(text)||brandName==="Grandaire")continue;let match:Equipment|undefined;if(category==="Furnace"){const btu=number(/(40|60|80|100|120|130)(?:000|k)?\s*(?:btu)?/);const efficiency=/96%|high[- ]efficiency/.test(text)?/Z9|RG19/:/80%/.test(text)?/Z8|RL18/:null;match=voiceItems.find(x=>x.brand===brandName&&x.category===category&&(!btu||x.model.includes(String(btu).padStart(3,"0")))&&(!efficiency||efficiency.test(x.model)));}else match=equipment.find(x=>x.brand===brandName&&x.category===category&&(!capacity||x.model.includes(capacity)));if(match&&!added.has(match.model)){added.add(match.model);add("addEquipment",`${match.brand} ${match.category}`,match.model,`${match.model} • ${money.format(match.cost)}`,{model:match.model,cost:match.cost});}}
    // Grandaire has multiple same-size models. Accept an exact spoken model
    // only, and never reach into the other supplier's catalog.
    for(const item of named){if(voiceItems.includes(item)&&!added.has(item.model)){added.add(item.model);add("addEquipment",`${item.brand} ${item.category}`,item.model,`${item.model} • ${money.format(item.cost)}`,{model:item.model,cost:item.cost});}}
    return changes;
  };
  const applyVoice=(changes:VoiceChange[])=>{
    const requested=changes.filter(x=>x.field==="addEquipment").map(change=>equipment.find(x=>x.model===change.value)).filter((x):x is Equipment=>Boolean(x));
    const currentSize = quoteSizing(equipmentTons, selectedCoolingTons(requested) ?? inferredTons);
    const equipmentToAdd = requested.filter(item => item.category !== "Furnace" || currentSize.matches(item));
    if(equipmentToAdd.length)setEquipmentLines(previous=>[...previous,...equipmentToAdd.map(item=>({id:nextId.current++,category:"Equipment",description:equipmentLabel(item),equipmentId:item.id,qty:1,unit:"EA",cost:Number(changes.find(x=>x.field==="addEquipment"&&x.value===item.model)?.data?.cost??item.cost)}))]);
    for(const change of changes){if(["customer","address"].includes(change.field))continue;const value=change.value;switch(change.field){case"customer":setProject(previous=>({...previous,customer:String(value)}));break;case"address":setProject(previous=>({...previous,address:String(value)}));break;case"squareFeet":setProject(previous=>({...previous,squareFeet:String(value)}));break;case"floors":setProject(previous=>({...previous,floors:String(value)}));break;case"foundation":setProject(previous=>({...previous,foundation:String(value)}));break;case"supplyRuns":setSupplyRuns(Number(value));break;case"returnRuns":setReturnRuns(Number(value));break;case"ventType":setVentType(value as VentType);break;case"ventFeet":setVentFeet(Number(value));break;case"ventUnitCost":setVentUnitCost(Number(value));break;case"pvcFeet":setPvcFeet(Number(value));break;case"pvcUnitCost":setPvcUnitCost(Number(value));break;case"pvcFittings":setPvcFittings(Number(value));break;case"gasAllowance":setGasAllowance(Number(value));break;case"supplyQty":setSupplyQty(Number(value));break;case"returnQty":setReturnQty(Number(value));break;case"filterQty":setFilterQty(Number(value));break;case"crewDays":setCrewDays(Number(value));break;case"crewDayCost":setCrewDayCost(Number(value));break;case"plumberAllowance":setPlumberAllowance(Number(value));break;case"craneAllowance":setCraneAllowance(Number(value));break;case"permitAllowance":setPermitAllowance(Number(value));break;default:if(change.field.startsWith("mj:"))setManualJ(previous=>({...previous,[change.field.split(":")[1]]:Number(value)}));if(change.field.startsWith("electrical:"))setElectrical(previous=>({...previous,[change.field.split(":")[1]]:true}));if(change.field.startsWith("electricalCost:"))setElectricalCosts(previous=>({...previous,[change.field.split(":")[1]]:Number(value)}));}}
  };

  const serializedState=JSON.stringify({active,project,manualJ,equipmentLines,ductLines,brand,equipmentCategory,equipmentModel,equipmentTons,ductCategory,ductSku,ductQty,supplyRuns,returnRuns,ventType,ventFeet,ventUnitCost,pvcFeet,pvcUnitCost,pvcFittings,gasAllowance,electrical,electricalCosts,supplyQty,supplyCost,returnQty,returnCost,filterQty,filterCost,accessoryAllowance,crewDays,crewDayCost,plumberAllowance,craneAllowance,permitAllowance,otherLabor});
  useEffect(()=>{if(!readOnly)onStateChange?.(JSON.parse(serializedState));},[serializedState,readOnly,onStateChange]);
  return <section className="new-house-page">
    <div className="new-house-hero"><div><p className="eyebrow">GUIDED NEW CONSTRUCTION ESTIMATE</p><h1>New House Bid Builder</h1><p>Complete every required section in any order, then save a CRM draft. Saving does not send a customer message.</p></div><div className="new-house-voice-actions">{!readOnly&&<VoiceFill interpret={interpretVoice} onApply={applyVoice}/>}<div className="new-house-score"><b>{completedCount}/{requiredCount}</b><span>required sections complete</span></div></div></div>
    <div className="new-house-progress"><i style={{width:`${completedCount/requiredCount*100}%`}}/></div>
    <div className="new-house-layout">
      <aside className="new-house-steps card"><span>REQUIRED CHECKLIST</span>{steps.map((step,index)=><button key={step.id} className={`${active===step.id?"active":""} ${complete[step.id]?"complete":""}`} onClick={()=>setActive(step.id)}><i>{complete[step.id]?"✓":index+1}</i><b>{step.label}</b><small>{complete[step.id]?"Complete":"Required"}</small></button>)}<button className={active==="review"?"active review-step":"review-step"} onClick={()=>setActive("review")}><i>→</i><b>Review & Build Quote</b><small>{completedCount===requiredCount?"Ready":"Finish checklist"}</small></button></aside>
      <fieldset disabled={readOnly||busy} className="new-house-panel card">
        {active==="project"&&<><Header n="01" title="House and project details" text="Identify the job and the basic house information that drives the estimate."/><div className="nh-grid"><Field label="Customer / builder name" value={project.customer} onChange={v=>setProject({...project,customer:v})}/><Field label="Project address" value={project.address} onChange={v=>setProject({...project,address:v})}/><Field label="Email" value={project.email} type="email" onChange={v=>setProject({...project,email:v})}/><Field label="Phone" value={project.phone} type="tel" onChange={v=>setProject({...project,phone:v})}/><Field label="Project name" value={project.projectName} onChange={v=>setProject({...project,projectName:v})}/><Field label="Conditioned square feet" value={project.squareFeet} type="number" onChange={v=>setProject({...project,squareFeet:v})}/><label>Floors<select value={project.floors} onChange={e=>setProject({...project,floors:e.target.value})}><option>1</option><option>1.5</option><option>2</option><option>3</option></select></label><label>Foundation<select value={project.foundation} onChange={e=>setProject({...project,foundation:e.target.value})}><option>Slab</option><option>Crawlspace</option><option>Basement</option><option>Walkout basement</option></select></label><label className="wide">Plans / job notes<textarea value={project.notes} onChange={e=>setProject({...project,notes:e.target.value})} placeholder="Insulation, equipment locations, zones, special owner requirements…"/></label></div></>}
        {active==="load"&&<><Header n="02" title="Quick Manual J sizing" text="Answer the load questions from the plans to narrow the correct heating and cooling equipment size."/><ManualJStep project={project} input={manualJ} onChange={setManualJ} onSquareFeetChange={squareFeet=>setProject({...project,squareFeet})}/></>}
        {active==="equipment"&&<><Header n="03" title="Heating and cooling equipment" text="Add every major piece of equipment included in the new house."/><div className="nh-load-guide"><div><small>QUICK LOAD RESULT</small><b>{loadResult.recommendedTons||"—"} ton starting point</b><span>{loadResult.coolingTotal.toLocaleString()} BTU/h cooling • {loadResult.heating.toLocaleString()} BTU/h heating</span></div><button onClick={()=>setActive("load")}>Review sizing inputs</button></div>
          {!readOnly && <>
            <div className="nh-grid">
              <label className="min-w-0">Supplier and brand
                <select style={{fontSize:14}} value={brand} onChange={e=>changeBrand(e.target.value as Brand)}>
                  <option value="Champion">Kearney — Champion</option>
                  <option value="Grandaire">Baker — Grandaire</option>
                  <option value="Guardian">Kearney — Guardian</option>
                </select>
              </label>
              <label className="min-w-0">Equipment type
                <select style={{fontSize:14}} value={category || ""} disabled={!equipmentCategories.length} onChange={e=>{setEquipmentCategory(e.target.value);setEquipmentModel("")}}>
                  {equipmentCategories.map(x => <option key={x} value={x}>{x === "Condenser" ? "Air conditioner" : x === "Heat Strip" ? "Electric heat kit" : x}</option>)}
                </select>
              </label>
              {!!sizes.length && <label className="min-w-0">Cooling size
                <select style={{fontSize:14}} value={equipmentTons} onChange={e=>{setEquipmentTons(e.target.value);setEquipmentModel("")}}>
                  <option value="">All sizes</option>
                  {sizes.map(t => <option key={t} value={t}>{t} ton</option>)}
                  {equipmentTons && !sizes.includes(Number(equipmentTons)) && <option value={equipmentTons}>{equipmentTons} ton</option>}
                </select>
              </label>}
              {loading ? <p className="wide" role="status">Loading Baker equipment…</p> :
                catalogError ? <p className="wide" role="alert">{catalogError} <button type="button" className="underline" onClick={baker?.retry}>Retry</button></p> :
                !brandItems.length ? <p className="wide" role="status">No priced {brand} equipment available. Check the Price Book.</p> :
                !matchingEquipment.length ? <p className="wide" role="status">{blower
                  ? "No " + brand + " furnace with a " + blower + "-ton blower is listed."
                  : "No matching models. Check the cooling size or equipment type."}</p> :
                <label className="wide min-w-0">Model and unit cost{blower && " · " + blower + "-ton blower"}
                  <select style={{fontSize:14}} value={selectedEquipment?.model || ""} onChange={e=>setEquipmentModel(e.target.value)}>
                    {matchingEquipment.map(x => <option key={x.id} value={x.model}>{equipmentLabel(x)} · {money.format(x.cost)}</option>)}
                  </select>
                </label>}
            </div>
            {selectedEquipment && !loading && !catalogError && <div className="nh-load-guide mt-3">
              <div style={{minWidth:0,overflowWrap:"anywhere"}}><b>{equipmentLabel(selectedEquipment)}</b><span style={{fontSize:13}}>Unit cost {money.format(selectedEquipment.cost)}</span>{selectedEquipment.reviewNote && <span style={{fontSize:13,color:"var(--gold)"}}>{selectedEquipment.reviewNote}</span>}</div>
              <button type="button" style={{fontSize:13,height:42}} onClick={addEquipment}>＋ Add Equipment</button>
            </div>}
            {unavailable.length>0 && !loading && !catalogError && <p role="alert" className="nh-requirement">A price changed or a model is unavailable. Remove and reselect {unavailable.map(line=>line.description).join(", ")}.</p>}
          </>}
          <LineList lines={equipmentLines} onRemove={id=>setEquipmentLines(equipmentLines.filter(x=>x.id!==id))}/><p className="nh-requirement">Required: add at least two major equipment items. Confirm actual capacity at design conditions before ordering.</p></>}
        {active==="duct"&&<><Header n="04" title="Ductwork and airflow" text="Account for trunk duct, branches, returns and the planned air distribution."/><div className="nh-metrics"><Field label="Supply runs" value={String(supplyRuns||"")} type="number" onChange={v=>setSupplyRuns(Number(v))}/><Field label="Return runs" value={String(returnRuns||"")} type="number" onChange={v=>setReturnRuns(Number(v))}/></div><div className="nh-select-row"><label>Duct category<select value={ductCategory} onChange={e=>{setDuctCategory(e.target.value);setDuctSku("")}}>{ductCategories.map(x=><option key={x}>{x}</option>)}</select></label><label className="grow">Product and size<select value={selectedDuct?.sku??""} onChange={e=>setDuctSku(e.target.value)}>{matchingDuct.map(x=><option key={x.sku} value={x.sku}>{x.name}</option>)}</select></label><label>Quantity<input type="number" min="1" value={ductQty} onChange={e=>setDuctQty(Math.max(1,Number(e.target.value)))}/></label><button onClick={addDuct}>＋ Add Duct</button></div><LineList lines={ductLines} onRemove={id=>setDuctLines(ductLines.filter(x=>x.id!==id))}/><p className="nh-requirement">Required: supply count, return count and at least one duct material line.</p></>}
        {active==="gas"&&<><Header n="05" title="Gas piping and venting" text="Choose the furnace venting method and include the related piping, fittings and gas work."/><div className="nh-vent-options"><button className={ventType==="bvent"?"selected":""} onClick={()=>setVentType("bvent")}><b>80% Furnace</b><span>Type B metal vent</span></button><button className={ventType==="pvc"?"selected":""} onClick={()=>setVentType("pvc")}><b>High-Efficiency Furnace</b><span>PVC intake and exhaust</span></button><button className={ventType==="none"?"selected":""} onClick={()=>setVentType("none")}><b>No Combustion Vent</b><span>Heat pump or all-electric</span></button></div>{ventType==="bvent"&&<div className="nh-grid"><Field label="B-vent length (feet)" value={String(ventFeet||"")} type="number" onChange={v=>setVentFeet(Number(v))}/><Field label="B-vent cost per foot" value={String(ventUnitCost)} type="number" onChange={v=>setVentUnitCost(Number(v))}/><Field label="Gas piping and fittings allowance" value={String(gasAllowance||"")} type="number" onChange={v=>setGasAllowance(Number(v))}/><div className="nh-callout"><b>Included in review</b><span>B-vent: {money.format(ventFeet*ventUnitCost)} • Gas: {money.format(gasAllowance)}</span></div></div>}{ventType==="pvc"&&<div className="nh-grid"><Field label="Combined PVC intake/exhaust length (feet)" value={String(pvcFeet||"")} type="number" onChange={v=>setPvcFeet(Number(v))}/><Field label="PVC piping cost per foot" value={String(pvcUnitCost)} type="number" onChange={v=>setPvcUnitCost(Number(v))}/><Field label="PVC fittings, termination and supports" value={String(pvcFittings||"")} type="number" onChange={v=>setPvcFittings(Number(v))}/><Field label="Gas piping and fittings allowance" value={String(gasAllowance||"")} type="number" onChange={v=>setGasAllowance(Number(v))}/><div className="nh-callout wide"><b>Included in review</b><span>PVC venting: {money.format(pvcFeet*pvcUnitCost+pvcFittings)} • Gas: {money.format(gasAllowance)}</span></div></div>}{ventType==="none"&&<div className="nh-no-vent"><b>No gas piping or combustion venting will be added.</b><span>Use this for a heat-pump or all-electric system.</span></div>}</>}
        {active==="electrical"&&<><Header n="06" title="Electrical and controls" text="Select every electrical, control and subcontracted item included in the bid."/><div className="nh-check-grid">{electricalOptions.map(x=><label key={x.id}><input type="checkbox" checked={Boolean(electrical[x.id])} onChange={e=>setElectrical({...electrical,[x.id]:e.target.checked})}/><span><b>{x.name}</b><small>{money.format(electricalCosts[x.id]??x.cost)}</small></span></label>)}</div><p className="nh-requirement">Required: select at least one item after reviewing the full list.</p></>}
        {active==="registers"&&<><Header n="07" title="Registers, grilles and accessories" text="Count the finished air-distribution pieces and equipment accessories."/><div className="nh-pairs"><QuantityCost label="Supply registers / grilles" qty={supplyQty} cost={supplyCost} setQty={setSupplyQty} setCost={setSupplyCost}/><QuantityCost label="Return-air grilles" qty={returnQty} cost={returnCost} setQty={setReturnQty} setCost={setReturnCost}/><QuantityCost label="Filter racks / drawers" qty={filterQty} cost={filterCost} setQty={setFilterQty} setCost={setFilterCost}/></div><div className="nh-metrics"><Field label="Other HVAC accessories allowance" value={String(accessoryAllowance||"")} type="number" onChange={v=>setAccessoryAllowance(Number(v))}/></div></>}
        {active==="labor"&&<><Header n="08" title="Labor and subcontractors" text="Price the expected installation time and outside trades before reviewing the bid."/><div className="nh-grid"><Field label="Crew days" value={String(crewDays||"")} type="number" onChange={v=>setCrewDays(Number(v))}/><Field label="Labor cost per crew day" value={String(crewDayCost)} type="number" onChange={v=>setCrewDayCost(Number(v))}/><Field label="Plumbing subcontractor" value={String(plumberAllowance||"")} type="number" onChange={v=>setPlumberAllowance(Number(v))}/><Field label="Crane allowance" value={String(craneAllowance||"")} type="number" onChange={v=>setCraneAllowance(Number(v))}/><Field label="Permit allowance" value={String(permitAllowance||"")} type="number" onChange={v=>setPermitAllowance(Number(v))}/><Field label="Other labor / subcontractors" value={String(otherLabor||"")} type="number" onChange={v=>setOtherLabor(Number(v))}/></div></>}
        {active==="review"&&<><Header n="✓" title="Review and build the quote" text="Confirm that every required section is complete before creating the bid."/><div className="nh-review"><div className="nh-review-list">{steps.map(x=><button key={x.id} className={complete[x.id]?"complete":""} onClick={()=>setActive(x.id)}><span>{complete[x.id]?"✓":"!"}</span><b>{x.label}</b><small>{complete[x.id]?"Complete":"Needs attention"}</small></button>)}</div><div className="nh-total"><div className="nh-review-load"><small>QUICK LOAD</small><b>{loadResult.recommendedTons||"—"} ton • {loadResult.coolingTotal.toLocaleString()} cooling BTU/h</b></div><span>ESTIMATED SELLING PRICE</span><strong>{money.format(selling)}</strong><small>{finalLines.length} line items • 9% equipment + materials tax • cost ÷ 0.80</small><button disabled={completedCount<requiredCount||!validCosts} onClick={()=>onBuildQuote(project,finalLines,{active,project,manualJ,equipmentLines,ductLines,brand,equipmentCategory,equipmentModel,equipmentTons,ductCategory,ductSku,ductQty,supplyRuns,returnRuns,ventType,ventFeet,ventUnitCost,pvcFeet,pvcUnitCost,pvcFittings,gasAllowance,electrical,electricalCosts,supplyQty,supplyCost,returnQty,returnCost,filterQty,filterCost,accessoryAllowance,crewDays,crewDayCost,plumberAllowance,craneAllowance,permitAllowance,otherLabor})}>Save New House Draft →</button>{completedCount<requiredCount&&<p>Complete all eight required sections to continue.</p>}</div></div></>}
        {active!=="review"&&<div className="nh-actions"><button onClick={goBack} disabled={active==="project"}>← Previous</button><button onClick={goNext}>{active==="labor"?"Review Bid":"Continue"} →</button></div>}
      </fieldset>
    </div>
  </section>;
}

function Header({n,title,text}:{n:string;title:string;text:string}){return <div className="nh-head"><span>{n}</span><div><h2>{title}</h2><p>{text}</p></div></div>}
function Field({label,value,onChange,type="text"}:{label:string;value:string;onChange:(value:string)=>void;type?:string}){return <label>{label}<input type={type} min={type==="number"?"0":undefined} value={value} readOnly={["Customer / builder name","Project address","Email","Phone"].includes(label)} onChange={e=>onChange(e.target.value)}/></label>}
function LineList({lines,onRemove}:{lines:BuilderLine[];onRemove:(id:number)=>void}){return <div className="nh-lines">{lines.length===0?<p>No items added yet.</p>:lines.map(x=><div key={x.id}><span style={{minWidth:0,overflowWrap:"anywhere"}}><b>{x.description}</b><small>{x.qty} {x.unit} × {money.format(x.cost)}</small></span><strong>{money.format(x.qty*x.cost)}</strong><button aria-label={`Remove ${x.description}`} onClick={()=>onRemove(x.id)}>×</button></div>)}</div>}
function QuantityCost({label,qty,cost,setQty,setCost}:{label:string;qty:number;cost:number;setQty:(value:number)=>void;setCost:(value:number)=>void}){return <div><b>{label}</b><label>Quantity<input type="number" min="0" value={qty||""} onChange={e=>setQty(Number(e.target.value))}/></label><label>Unit cost<input type="number" min="0" value={cost} onChange={e=>setCost(Number(e.target.value))}/></label><strong>{money.format(qty*cost)}</strong></div>}
