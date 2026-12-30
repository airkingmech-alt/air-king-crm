// Run from the repo root with node tests/supplier-options-browser.mjs.
// Uses the actual quote builder and customer view, with only synthetic local data.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import react from "@vitejs/plugin-react";
import { createServer } from "vite";
import WebSocket from "ws";

const root = process.cwd();
const fixture = await mkdtemp(path.join(root, "client/.supplier-qa-"));
const profile = await mkdtemp(path.join(tmpdir(), "supplier-browser-"));
const file = name => path.join(fixture, name);
const ac = "10000000-0000-4000-9000-000000000001";
const coil = "10000000-0000-4000-9000-000000000002";
const unpriced = "10000000-0000-4000-9000-000000000003";
function equipment(id, model, cost, isCoil) {
  return {
    id, model, sku: model, company_id: "test-company", brand: "Grandaire",
    category: "Grandaire Equipment", item_type: "equipment", unit: "each", active: true,
    name: "Grandaire 2.5 Ton " + (isCoil ? "Evaporator Coil" : "Air Conditioner"),
    description: "Synthetic equipment for the local fixture", cost_cents: cost, price_cents: cost * 2,
    metadata: {
      supplier: "Baker", subcategory: isCoil ? "Evaporator Coils – 2.5 Ton" : "Air Conditioners",
      tier: "15 SEER2", tonnage: 2.5, price_status: cost ? "priced" : "missing", unit_status: "confirmed",
      dimensions_wdh: ["17-1/2", "20", "25"],
    },
  };
}
function furnace(id, model) {
  const item = equipment(id, model, 23456, false);
  return {...item, name: "Synthetic gas furnace", metadata: {...item.metadata,
    subcategory: "Gas Furnaces", tonnage: undefined, tier: undefined, input_btuh: 55000, afue_percent: 96}};
}
const rows = [equipment(ac, "TESTAC30", 12345, false), equipment(coil, "TESTCOIL30", 5678, true),
  equipment(unpriced, "TESTUNPRICED30", 0, true),
  furnace("10000000-0000-4000-9000-000000000004", "WFER055A036A"),
  furnace("10000000-0000-4000-9000-000000000005", "WFER055A048A")];
let vite, chrome, ws;
try {
  await writeFile(file("index.html"), `<meta name="viewport" content="width=device-width, initial-scale=1">
    <div id="root"></div><script type="module" src="./main.tsx"></script>`);
  await writeFile(file("supabase.ts"), `
    const rows = ${JSON.stringify(rows)};
    export const supabase = { from(table) {
      if (table !== "price_book_items") throw Error("Unexpected table");
      const filters = {};
      const result = () => {
        if (filters.company_id !== "test-company") throw Error("Missing company filter");
        return rows.filter(row => Object.entries(filters).every(([k,v]) => row[k] === v));
      };
      return {
        select(){return this}, eq(key,value){filters[key]=value; return this}, order(){return this},
        async range(start,end){return {data:result().slice(start,end+1),error:null}},
        then(resolve){resolve({data:result(),error:null})}
      };
    }};
  `);
  await writeFile(file("auth.ts"), `export function useAuth(){return {profile:{id:"test-owner",company_id:"test-company",role:"owner"}}}`);
  await writeFile(file("api.ts"), `
    export async function crm(route) {
      if (route === "crm/quotes/add-on-library") return {version:null,items:[]};
      throw Error("Unexpected server request in synthetic test");
    }
  `);
  await writeFile(file("data.ts"), `
    import {buildQuoteDraft} from "@/lib/quote-pricing";
    export function useData(){return {
      customers:[{id:"test-customer",name:"Test Customer"}],
      async createQuote(input){
        const saved=buildQuoteDraft(input,"Q-SYNTHETIC","2026-12-30");
        sessionStorage.setItem("draft",JSON.stringify(saved));
        return saved;
      }
    }}
  `);
  await writeFile(file("main.tsx"), `
    import React,{useState} from "react";
    import {createRoot} from "react-dom/client";
    import {QueryClient,QueryClientProvider} from "@tanstack/react-query";
    import {Router,Route} from "wouter";
    import CustomerDocument from "@/pages/customer-document";
    import {ManualQuoteBuilder} from "@/components/manual-quote-builder";
    import NewHouseBuilder from "@/components/new-house/new-house-builder";
    import {pricebook} from "@/data/pricebook";
    import {useQuoteCatalog} from "@/hooks/use-quote-catalog";
    import "@/index.css";
    const client=new QueryClient({defaultOptions:{queries:{retry:false,staleTime:Infinity}}});
    function House(){
      return <NewHouseBuilder equipment={pricebook} baker={useQuoteCatalog(true)}
        initialState={{active:"equipment"}} ductItems={[]} onBuildQuote={()=>{}}/>;
    }
    function App(){
      const [saved,setSaved]=useState(()=>JSON.parse(sessionStorage.getItem("draft")||"null"));
      if(!saved)return <div className="p-4 max-w-5xl mx-auto"><ManualQuoteBuilder
        customerId="test-customer" onCancel={()=>{}} onSaved={setSaved}/></div>;
      client.setQueryData(["public-document","synthetic"],{kind:"quote",
        document:{...saved,number:"TEST",scope:saved.laborDescription}});
      return <Router hook={()=>["/synthetic",()=>{}]}><Route path="/:token"><CustomerDocument/></Route></Router>;
    }
    createRoot(document.getElementById("root")).render(<QueryClientProvider client={client}>
      {location.search === "?newhouse" ? <House/> : <App/>}
    </QueryClientProvider>);
  `);
  vite = await createServer({
    configFile: false, root: path.join(root, "client"), plugins: [react()],
    cacheDir: file(".vite"), optimizeDeps: {entries: [file("main.tsx")]},
    resolve: {alias: {
      "@shared": path.join(root, "shared"), "@/lib/supabase": file("supabase.ts"), "./supabase": file("supabase.ts"),
      "@/context/auth-context": file("auth.ts"), "@/lib/crm-api": file("api.ts"), "@/context/data-context": file("data.ts"),
      "@": path.join(root, "client/src"),
    }},
    server: {host: "127.0.0.1", port: 5198, hmr: false},
  });
  await vite.listen();
  chrome = spawn(process.env.CHROMIUM_PATH || "chromium", [
    "--headless", "--no-sandbox", "--disable-dev-shm-usage", "--disable-background-networking", "--disable-gpu",
    "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1", "--remote-debugging-port=0",
    "--user-data-dir=" + profile, "about:blank",
  ], {stdio:"ignore"});
  let tabs;
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      const port = (await readFile(path.join(profile, "DevToolsActivePort"), "utf8")).split("\n")[0];
      tabs = await (await fetch("http://127.0.0.1:" + port + "/json")).json();
      if (tabs.some(t => t.type === "page")) break;
    } catch { /* Chromium is still launching. */ }
    await delay(100);
  }
  const page = tabs?.find(t => t.type === "page");
  assert.ok(page, "A local Chromium installation is required");
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await once(ws, "open");
  let sequence = 0;
  const commands = new Map(), errors = [];
  ws.on("message", data => {
    const message = JSON.parse(data);
    if (message.method === "Runtime.exceptionThrown") errors.push(message.params.exceptionDetails.exception?.description);
    const request = commands.get(message.id);
    if (!request) return;
    commands.delete(message.id);
    if (message.error) request.reject(new Error(message.error.message));
    else request.resolve(message.result);
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++sequence;
    commands.set(id, {resolve, reject});
    ws.send(JSON.stringify({id, method, params}));
  });
  const evaluate = async expression => {
    const r = await send("Runtime.evaluate", {expression, returnByValue: true});
    if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  };
  async function waitFor(expression) {
    for (let i = 0; i < 150; i++) {
      if (await evaluate(expression)) return;
      if (errors.length) break;
      await delay(100);
    }
    throw Error(errors.join("\n") || "Timed out waiting for " + expression);
  }
  async function click(selector) {
    const button = `document.querySelector(${JSON.stringify(selector)})`;
    await waitFor(`${button} && !${button}.disabled`);
    await evaluate(`${button}.click()`);
  }
  const field = (index, category) => `document.querySelector('select[aria-label="Option ${index} add ${category}"]')`;
  const select = (index, category, value) => choose(field(index, category), value);
  async function choose(el, value) {
    await waitFor(`${el}?.querySelector('option[value="${value}"]:not(:disabled)') != null`);
    await evaluate(`(()=>{const el=${el};el.value="${value}";el.dispatchEvent(new Event("change",{bubbles:true}))})()`);
  }
  async function checkOptions(el, text) {
    const labels = await evaluate(`Array.from(${el}.options).filter(o=>o.value).map(o=>o.text)`);
    assert.ok(labels.length && labels.every(label => label.includes(text)), "Expected only " + text + " in " + labels);
  }
  await send("Runtime.enable");
  await send("Page.enable");
  await send("Emulation.setDeviceMetricsOverride", {width:390,height:844,deviceScaleFactor:1,mobile:true});
  const url = `${vite.resolvedUrls.local[0]}${path.basename(fixture)}/index.html`;
  await send("Page.navigate", {url});
  await click('[data-testid="add-quote-option"]');
  await select(1, "Condenser", "chp-xc336");
  await checkOptions(field(1, "Furnace"), "3-ton blower");
  const cooling = 'document.querySelector(\'select[aria-label="Option 1 cooling size"]\')';
  await choose(cooling, "3.5");
  await checkOptions(field(1, "Furnace"), "4-ton blower");
  await checkOptions(field(1, "Evaporator Coil"), "3.5-ton");
  await choose(cooling, "2");
  assert.ok(await evaluate(`${field(1, "Furnace")}.disabled`), "No 2-ton blower should be offered");
  await choose(cooling, "3");
  await click('[data-testid="add-quote-option"]');
  await click('button[aria-label="Option 2 Baker"]');
  await select(2, "Condenser", ac);
  await checkOptions(field(2, "Furnace"), "3-ton blower");
  const coilOptions = await evaluate(`Array.from(${field(2,"Evaporator Coil")}.options).filter(o=>!o.disabled&&o.value).map(o=>o.value)`);
  assert.deepEqual(coilOptions, [coil], "Baker shows only priced Grandaire coils");
  await select(2, "Evaporator Coil", coil);
  assert.ok(await evaluate("document.documentElement.scrollWidth <= 391"), "Option builder overflows a phone screen");
  await click('[data-testid="button-generate-quote"]');
  await waitFor("document.querySelectorAll('.quote-option').length === 2");
  const saved = await evaluate("JSON.parse(sessionStorage.getItem('draft'))");
  assert.equal(saved.status, "Draft");
  const [first, second] = saved.options;
  assert.equal(first.supplier, "Kearney");
  assert.deepEqual(first.equipmentItems, ["chp-xc336"]);
  assert.equal(second.supplier, "Baker");
  assert.deepEqual(second.equipmentItems, [ac, coil]);
  assert.deepEqual(second.supplierEquipment.map(o=>o.id), [ac, coil]);
  assert.equal(second.equipmentCost, 180.23, "Use the wholesale unit costs once");
  assert.ok(!second.rebateOffer);
  await send("Page.reload");
  await delay(200);
  await waitFor("document.querySelectorAll('.quote-option').length === 2");
  const tags = await evaluate("Array.from(document.querySelectorAll('.quote-option .quote-equipment-tags li'),li=>li.innerText)");
  for (const kind of ["air conditioner", "evaporator coil"]) {
    assert.ok(tags.some(t => t.includes("Grandaire " + kind) && t.includes("2.5 tons")), "Missing Grandaire size for " + kind);
  }
  assert.ok(tags.some(t => t.includes("Champion air conditioner") && t.includes("3 tons")));
  assert.ok(await evaluate("document.documentElement.scrollWidth <= 391"), "Public quote overflows a phone screen");
  await send("Emulation.setEmulatedMedia", {media:"print"});
  assert.doesNotMatch(await evaluate("document.body.innerText"), /Baker|Kearney|TESTAC30|TESTCOIL30|TESTUNPRICED30|XC336E2S11|\$180\.23/i);
  const pdf = await send("Page.printToPDF", {printBackground:true});
  assert.equal(Buffer.from(pdf.data,"base64").subarray(0,4).toString(), "%PDF");
  await send("Emulation.setEmulatedMedia", {media:"screen"});
  await send("Page.navigate", {url:url + "?newhouse"});
  const house = label => `Array.from(document.querySelectorAll('.nh-grid label')).find(l=>l.textContent.trim().startsWith("${label}"))?.querySelector('select')`;
  const size = house("Cooling size"), type = house("Equipment type"), model = house("Model and unit cost");
  await choose(size, "3.5");
  await checkOptions(model, "3.5-ton");
  await choose(type, "Furnace");
  assert.equal(await evaluate(`${size}.value`), "3.5");
  await checkOptions(model, "4-ton blower");
  await choose(size, "2");
  assert.ok(await evaluate(`!${model} && !document.body.innerText.includes("Add Equipment")`));
  await choose(house("Supplier and brand"), "Grandaire");
  await choose(size, "2.5");
  await checkOptions(model, "3-ton blower");
  await choose(type, "Evaporator Coil");
  await checkOptions(model, "2.5-ton");
  assert.deepEqual(errors, []);
  console.log("PASS: supplier options, blower matching in both builders, priced equipment, draft reload, mobile layout and customer PDF.");
} finally {
  ws?.close();
  chrome?.kill();
  await vite?.close();
  for (const folder of [fixture, profile]) await rm(folder, {recursive:true,force:true,maxRetries:5,retryDelay:100});
}
