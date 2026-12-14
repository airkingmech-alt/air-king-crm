import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { randomUUID } from "node:crypto";
import { allocate, type Purchase } from "../shared/expenses";
const pg = new PGlite();
const owner = randomUUID(),
  tech = randomUUID(),
  truck = randomUUID(),
  other = randomUUID();
before(async () => {
  await pg.exec(
    "create role anon;create role authenticated;create role service_role bypassrls; create schema storage;create table storage.buckets(id text,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);" +
      "create table profiles(id uuid primary key,company_id text,role text,permissions jsonb);" +
      "create table work_orders(id text,company_id text,data jsonb);" +
      "create table inventory_locations(id uuid,company_id text,assigned_to uuid,type text,active boolean);" +
      "create table inventory_items(id uuid primary key default gen_random_uuid(), company_id text,sku text,name text,category text,active boolean default true,tracked boolean default true,serialized boolean default false,cost_cents bigint,sale_cents bigint default 0,updated_at timestamptz,unique(company_id,sku));" +
      "create table inventory_operations(id uuid default gen_random_uuid(),company_id text,request_key uuid,actor_id uuid,payload jsonb);" +
      "create table inventory_stock(company_id text,item_id uuid,location_id uuid,on_hand bigint,version bigint,updated_at timestamptz,primary key(company_id,item_id,location_id));" +
      "create table inventory_movements(company_id text,operation_id uuid,item_id uuid,location_id uuid,quantity_units bigint,kind text,unit_cost_cents bigint,unit_sale_cents bigint,notes text);",
  );
  await pg.exec(
    await readFile(
      "supabase/migrations/20261214034500_job_expenses.sql",
      "utf8",
    ),
  );
  await pg.query(
    "insert into profiles values ($1,'a','owner','{}'),($2,'a','technician','{}'),($3,'b','owner','{}')",
    [owner, tech, other],
  );
  await pg.query(
    "insert into inventory_locations values ($1,'a',$2,'Service Truck',true)",
    [truck, tech],
  );
  await pg.exec(
    "insert into work_orders values ('job','a','{\"status\":\"Completed\"}'),('foreign','b','{\"status\":\"Scheduled\"}')",
  );
});
after(async () => {
  await pg.close();
});
const receipt = (part: string, dest = "stock:" + truck): Purchase => ({
  id: randomUUID(),
  vendor: part,
  date: "2026-12-12",
  reference: part,
  note: "",
  total: 2100,
  tax: 100,
  discount: 0,
  lines: [
    { part, description: "Motor", qty: 2, unit: 1000, category: "Parts", dest },
  ],
});
const save = (
  p: Purchase,
  actor = tech,
  rev = 0,
  confirm = false,
  file: string | null = null,
) =>
  pg.query<{ outcome: string }>(
    "select record_job_expense('a',$1,$2,null,$3,$4,$5,$6) outcome",
    [
      actor,
      JSON.stringify(allocate(p)),
      file,
      JSON.stringify([p, file]),
      confirm,
      rev,
    ],
  );
test("stock receipt is atomic and retry-safe, including tax and weighted cost", async () => {
  const p = receipt("A");
  assert.equal((await save(p)).rows[0].outcome, "saved");
  assert.equal((await save(p)).rows[0].outcome, "replayed");
  assert.deepEqual(
    (
      await pg.query(
        "select on_hand::int,cost_cents::int from inventory_items i join inventory_stock s on i.id=s.item_id where sku='A'",
      )
    ).rows,
    [{ on_hand: 2000, cost_cents: 1050 }],
  );
  await save({
    ...p,
    id: randomUUID(),
    reference: "2",
    total: 3100,
    lines: [{ ...p.lines[0], unit: 1500 }],
  });
  assert.deepEqual(
    (
      await pg.query(
        "select on_hand::int,cost_cents::int from inventory_items i join inventory_stock s on i.id=s.item_id where sku='A'",
      )
    ).rows,
    [{ on_hand: 4000, cost_cents: 1300 }],
  );
  assert.equal(
    (await pg.query("select * from inventory_movements")).rows.length,
    2,
  );
});
test("invalid second assignment rolls back stock, operation and expense", async () => {
  const p = receipt("BAD");
  p.lines.push({ ...p.lines[0], dest: "job:foreign" });
  p.total += 2000;
  await assert.rejects(save(p), /Check job/);
  assert.equal(
    (await pg.query("select 1 from inventory_items where sku='BAD'")).rows
      .length,
    0,
  );
  assert.equal(
    (await pg.query("select 1 from job_expenses where id=$1", [p.id])).rows
      .length,
    0,
  );
  assert.equal(
    (
      await pg.query(
        "select 1 from inventory_operations where payload->>'expense'=$1",
        [p.id],
      )
    ).rows.length,
    0,
  );
});
test("same invoice or original is blocked and possible duplicates need confirmation", async () => {
  const p = receipt("Check", "general");
  await save(p, tech, 0, false, "hash");
  await assert.rejects(
    save({ ...p, id: randomUUID(), reference: " CHECK " }),
    /Duplicate/,
  );
  await assert.rejects(
    save(receipt("Other", "general"), tech, 0, true, "hash"),
    /Duplicate/,
  );
  const different = { ...p, reference: "other", id: randomUUID() };
  await assert.rejects(save(different), /Possible duplicate/);
  await save(different, tech, 0, true);
});
test("only owner can reassign a pending receipt, cannot move posted stock twice", async () => {
  const p = receipt("B", "unassigned");
  await save(p);
  p.lines[0].dest = "job:job";
  await assert.rejects(save(p, tech, 1), /Refresh/);
  await save(p, owner, 1);
  p.lines[0].dest = "stock:" + truck;
  await assert.rejects(save(p, owner, 1), /Refresh/);
  await save(p, owner, 2);
  p.lines[0].dest = "general";
  await assert.rejects(save(p, owner, 3), /Move received/);
});
test("foreign and disabled staff denied, no direct browser privileges", async () => {
  await assert.rejects(save(receipt("C"), other), /access denied/);
  await pg.query(
    "update profiles set permissions='{\"expenses\":false}' where id=$1",
    [tech],
  );
  await assert.rejects(save(receipt("D")), /access denied/);
  assert.deepEqual(
    (
      await pg.query(
        "select has_table_privilege('authenticated','expense_rates','select') as rates,has_table_privilege('anon','job_expenses','select') as receipts,has_function_privilege('authenticated','record_job_expense(text,uuid,jsonb,text,text,text,boolean,int)','execute') as rpc,(select public from storage.buckets) as bucket",
      )
    ).rows,
    [{ rates: false, receipts: false, rpc: false, bucket: false }],
  );
});

test("receipt JSON preserves supplier precision when reassigned from a job to truck stock", async () => {
  const p = receipt("SUBCENT", "job:job");
  p.lines[0] = { ...p.lines[0], unit: 12, unitPrice: "0.1234500", qty: 100 };
  p.tax = 0;
  p.total = 1235;
  await save(p, owner);
  p.lines[0].dest = "stock:" + truck;
  await save(p, owner, 1);
  const saved = await pg.query(
    "select receipt->'lines'->0->>'unitPrice' as price, (receipt->'lines'->0->>'amount')::int as cents from job_expenses where id=$1",
    [p.id],
  );
  assert.deepEqual(saved.rows, [{ price: "0.1234500", cents: 1235 }]);
  await assert.rejects(
    save(
      { ...p, lines: [{ ...p.lines[0], unitPrice: "0.1234501" }] },
      owner,
      2,
    ),
    /Only assignments/,
  );
});
