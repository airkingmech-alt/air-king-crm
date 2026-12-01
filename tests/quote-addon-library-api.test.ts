import { test, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { registerQuoteAddOnLibrary } from "../server/crm/quote-addon-library";
import { defaultQuoteAddOnTemplates } from "../shared/quote-addons";

process.env.SUPABASE_URL = "https://quote-addon-test.supabase.invalid";
process.env.SUPABASE_SERVICE_ROLE_KEY = "synthetic";
const nativeFetch = globalThis.fetch;
let role = "owner", company = "company-a", canQuote = true, unavailable = false;
const rows = new Map<string, any>();
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  assert.equal(url.hostname, "quote-addon-test.supabase.invalid");
  const reply = (data: unknown, status = 200) => Response.json(data, { status });
  if (url.pathname === "/auth/v1/user") return reply({ id: "synthetic-user", aud: "authenticated" });
  if (url.pathname === "/rest/v1/profiles") return reply({ role, company_id: company, permissions: { quotes: canQuote } });
  assert.equal(url.pathname, "/rest/v1/quote_addon_libraries");
  if (unavailable) return reply({ code: "42P01", message: "missing relation" }, 500);
  if (init?.method === "POST") {
    const data = JSON.parse(String(init.body));
    assert.equal(data.company_id, company);
    if (rows.has(company)) return reply({ code: "23505", message: "duplicate" }, 409);
    rows.set(company, data); return reply({ version: data.version, items: data.items });
  }
  assert.equal(url.searchParams.get("company_id"), "eq." + company);
  const row = rows.get(company);
  if (init?.method === "PATCH") {
    if (!row || url.searchParams.get("version") !== "eq." + row.version) return reply(null);
    const data = { ...row, ...JSON.parse(String(init.body)) };
    rows.set(company, data); return reply({ version: data.version, items: data.items });
  }
  return reply(row || null);
};
const app = express(); app.use(express.json()); registerQuoteAddOnLibrary(app);
let server: ReturnType<typeof app.listen>, base: string;
before(async () => { server = app.listen(0, "127.0.0.1"); await new Promise<void>(r => server.on("listening", r)); base = `http://127.0.0.1:${(server.address() as any).port}/api/crm/quotes/add-on-library`; });
after(async () => { globalThis.fetch = nativeFetch; await new Promise<void>(r => server.close(() => r())); });
beforeEach(() => { rows.clear(); role = "owner"; company = "company-a"; canQuote = true; unavailable = false; });
const send = (body?: unknown, auth = true) => nativeFetch(base, { method: body ? "PUT" : "GET", headers: { "content-type": "application/json", ...(auth ? { authorization: "Bearer synthetic" } : {}) }, body: body ? JSON.stringify(body) : undefined });
const addOn = { id: "custom-test", name: "Airflow check", description: "Check all rooms", icon: "package", price: 193.55 };

test("only staff with Quotes permission can read; only owners/admins can change the library", async () => {
  assert.equal((await send(undefined, false)).status, 401);
  role = "technician";
  assert.equal((await send()).status, 200);
  assert.equal((await send({ version: null, items: [addOn] })).status, 403);
  canQuote = false;
  assert.equal((await send()).status, 403);
  role = "admin";
  assert.equal((await send({ version: null, items: [addOn] })).status, 403);
  canQuote = true;
  assert.equal((await send({ version: null, items: [addOn] })).status, 200);
});
test("company-wide create, edit, delete, and stale first/update versions never overwrite or resurrect templates", async () => {
  const initial = await send();
  assert.equal(initial.headers.get("cache-control"), "no-store");
  assert.deepEqual(await initial.json(), { version: null, items: defaultQuoteAddOnTemplates });
  assert.equal(rows.size, 0);
  const competing = await Promise.all([send({ version: null, items: [addOn] }), send({ version: null, items: [addOn] })]);
  assert.deepEqual(competing.map(r => r.status).sort(), [200, 409]);
  const { version } = await (await send()).json();
  const second = await (await send({ version, items: [{ ...addOn, name: "Updated scope", price: null }] })).json();
  assert.equal(second.items[0].price, null);
  assert.equal((await send({ version, items: [] })).status, 409);
  assert.equal((await send({ version: second.version, items: [] })).status, 200);
  assert.deepEqual((await (await send()).json()).items, []);
  company = "company-b";
  assert.deepEqual(await (await send()).json(), { version: null, items: defaultQuoteAddOnTemplates });
});
test("validation rejects invalid prices, invalid details, duplicate IDs and client-supplied tenant; DB failure is visible", async () => {
  for (const items of [[{ ...addOn, price: -1 }], [{ ...addOn, price: 2.001 }], [addOn, addOn], [{ ...addOn, name: " " }], [{ ...addOn, internalCost: 90 }]]) {
    assert.equal((await send({ version: null, items })).status, 400);
  }
  assert.equal((await send({ version: null, items: [addOn], company_id: "company-b" })).status, 400);
  unavailable = true;
  assert.equal((await send()).status, 503);
  assert.equal((await send({ version: null, items: [addOn] })).status, 503);
  assert.equal(rows.size, 0);
});
