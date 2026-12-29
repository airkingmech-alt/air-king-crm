import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { createClient } from "@supabase/supabase-js";
import WebSocket from "ws";
import { closedLeadStatuses, leadStatuses, matchesLeadFilter, setLeadArchived } from "../shared/lead-archive";

test("archived leads are excluded from every active filter while preserving their original status", () => {
  for (const status of leadStatuses) {
    const active = {status, archived_at:null};
    const archived = {...active, archived_at:"2026-12-29T12:00:00Z"};
    assert.equal(matchesLeadFilter(active, "all"), true);
    assert.equal(matchesLeadFilter(active, "open"), !closedLeadStatuses.includes(status));
    assert.equal(matchesLeadFilter(active, "archived"), false);
    assert.equal(matchesLeadFilter(archived, "archived"), true);
    for (const filter of ["all", "open", ...leadStatuses] as const) assert.equal(matchesLeadFilter(archived, filter), false);
    assert.equal(matchesLeadFilter(active, status), true);
  }
});

test("archive and restore persist only archived_at; version and tenant protect against stale writes", async () => {
  let row = {id:"lead-1",company_id:"airking",updated_at:"2026-12-28T00:00:00Z",archived_at:null as string|null,status:"quoted",customer_id:"customer-1",metadata:{notes:"original"}};
  let calls=0;
  const client=createClient("https://archive-test.supabase.invalid", "test-key", {
    auth:{persistSession:false,autoRefreshToken:false},realtime:{transport:WebSocket as any},
    global:{fetch:async(input,init)=>{
      const url=new URL(typeof input==="string"?input:input instanceof URL?input.toString():input.url);
      assert.equal(url.hostname,"archive-test.supabase.invalid");
      assert.equal(url.pathname,"/rest/v1/leads");
      assert.equal(init?.method,"PATCH");
      assert.equal(url.searchParams.get("id"),"eq.lead-1");
      assert.equal(url.searchParams.get("company_id"),"eq.airking");
      const result=(data:unknown)=>new Response(JSON.stringify(data),{headers:{"content-type":"application/json"}});
      if (url.searchParams.get("updated_at")!==`eq.${row.updated_at}`) return result(null);
      const patch=JSON.parse(String(init?.body));
      assert.deepEqual(Object.keys(patch),["archived_at"]);
      row={...row,...patch,updated_at:new Date(Date.UTC(2026,11,29,0,0,++calls)).toISOString()};
      return result(row);
    }}
  });
  const old={...row};
  const archived=await setLeadArchived(client,old,true);
  assert.ok(archived.archived_at);
  assert.equal(row.status,"quoted");assert.equal(row.customer_id,"customer-1");assert.deepEqual(row.metadata,{notes:"original"});
  await assert.rejects(setLeadArchived(client,old,false),{status:409});
  await setLeadArchived(client,archived,false);
  assert.equal(row.archived_at,null);assert.equal(row.status,"quoted");assert.equal(calls,2);
});

test("database migration leaves existing leads and access policies intact; dashboard sees only unarchived open leads", async () => {
  const pg=new PGlite();
  try {
    await pg.exec(`create table public.leads(id text primary key, company_id text not null, status text not null, created_at timestamptz not null default now(), customer_id text, metadata jsonb not null default '{}'::jsonb); alter table public.leads enable row level security; create policy tenant_policy on public.leads using (company_id='airking'); insert into leads(id,company_id,status,customer_id,metadata) values ('a','airking','quoted','c','{"original":1}'),('b','airking','won',null,'{}'),('c','other','new',null,'{}');`);
    const migration=await readFile('supabase/migrations/20261229134057_lead_archive.sql','utf8');
    await pg.exec(migration);await pg.exec(migration);
    assert.deepEqual((await pg.query('select status,customer_id,metadata,archived_at from leads where id=\'a\'')).rows,[{status:'quoted',customer_id:'c',metadata:{original:1},archived_at:null}]);
    await pg.exec("update leads set archived_at=now() where id='a'; insert into leads(id,company_id,status) values ('d','airking','new')");
    const home=`select id from leads where company_id='airking' and archived_at is null and status not in ('won','lost','spam') order by created_at desc,id`;
    assert.deepEqual((await pg.query(home)).rows,[{id:'d'}]);
    assert.deepEqual((await pg.query("select id from leads where company_id='airking' and archived_at is not null")).rows,[{id:'a'}]);
    await pg.exec("update leads set archived_at=null where id='a'");
    assert.deepEqual((await pg.query(home)).rows,[{id:'d'},{id:'a'}]);
    assert.equal((await pg.query("select count(*)::int as n from pg_policies where tablename='leads' and policyname='tenant_policy'")).rows[0].n,1);
  } finally {await pg.close();}
});
