-- Apply before deploying the Expenses page. Only the authenticated CRM server accesses these records.
create table public.job_expenses (
 company_id text not null, id uuid not null, actor uuid not null,
 vendor_key text not null, invoice_key text not null, purchase_date date not null, total_cents bigint not null check(total_cents>0),
 receipt jsonb not null, object_path text, file_hash text, request_hash text not null,
 revision int not null default 1, created_at timestamptz not null default now(),
 primary key(company_id,id)
);
create unique index expense_vendor_invoice on public.job_expenses(company_id,vendor_key,invoice_key) where invoice_key<>'';
create unique index expense_original on public.job_expenses(company_id,file_hash) where file_hash is not null;
create index expense_dates on public.job_expenses(company_id,purchase_date);
create table public.expense_categories(company_id text not null,name text not null,primary key(company_id,name));
create table public.expense_rates(company_id text not null,employee uuid not null,date date not null,rate bigint not null check(rate>=0),primary key(company_id,employee,date),foreign key(employee) references public.profiles(id));
create table public.expense_job_settings(company_id text not null,job text not null,revenue bigint check(revenue>=0),manual bigint not null default 0 check(manual>=0),skip boolean not null default false,note text not null default '',primary key(company_id,job));
alter table public.job_expenses enable row level security;
alter table public.expense_rates enable row level security;
alter table public.expense_categories enable row level security;
alter table public.expense_job_settings enable row level security;
revoke all on public.job_expenses,public.expense_rates,public.expense_categories,public.expense_job_settings from anon, authenticated, public;
grant select,insert,update on public.job_expenses,public.expense_rates,public.expense_categories,public.expense_job_settings to service_role;
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values ('job-expense-originals','job-expense-originals',false,10485760,array['image/jpeg','image/png','image/webp','application/pdf']);

-- One locked commit for a receipt and the corresponding receipts of physical stock.
create function public.record_job_expense(p_company text,p_actor uuid,p_receipt jsonb,p_object text,p_hash text,p_request text,p_confirm boolean,p_revision int)
returns text language plpgsql set search_path=public,pg_temp as $$
declare
 a profiles%rowtype; loc inventory_locations%rowtype; it inventory_items%rowtype;
 rid uuid:=(p_receipt->>'id')::uuid; prior job_expenses%rowtype;
 vendor text:=upper(regexp_replace(trim(p_receipt->>'vendor'),'\s+',' ','g'));
 ref text:=upper(regexp_replace(trim(p_receipt->>'reference'),'\s+','','g'));
 dt date:=(p_receipt->>'date')::date; total bigint:=(p_receipt->>'total')::bigint;
 op uuid; l jsonb; dest text; oldline jsonb; idx int:=0; sku_key text; units bigint; prior_qty numeric; landed bigint; price bigint;
begin
 perform pg_advisory_xact_lock(hashtextextended('inventory:'||p_company,0));
 select * into a from profiles where company_id=p_company and id=p_actor;
 if not found or a.role not in ('owner','admin','technician','dispatcher') or (a.role<>'owner' and a.permissions->>'expenses'='false') then raise exception 'Expense access denied'; end if;
 select * into prior from job_expenses where company_id=p_company and id=rid for update;
 if found then
   if prior.request_hash=p_request and prior.actor=p_actor then return 'replayed'; end if;
   if a.role<>'owner' or prior.revision<>p_revision or p_revision<1 or p_object is not null then raise exception 'Refresh this expense before editing'; end if;
   -- Existing receipt facts are immutable. Reassignment never receives a stock line twice.
   if (prior.receipt-'lines')<>(p_receipt-'lines') or jsonb_array_length(prior.receipt->'lines')<>jsonb_array_length(p_receipt->'lines') then raise exception 'Only assignments can change'; end if;
 else
   if p_revision<>0 then raise exception 'Expense not found'; end if;
   if exists(select 1 from job_expenses e where e.company_id=p_company and
    ((ref<>'' and e.vendor_key=vendor and e.invoice_key=ref) or (p_hash is not null and e.file_hash=p_hash))) then raise exception 'Duplicate receipt or vendor invoice'; end if;
   if not p_confirm and exists(select 1 from job_expenses e where e.company_id=p_company and e.vendor_key=vendor and e.purchase_date=dt and e.total_cents=total) then raise exception 'Possible duplicate purchase'; end if;
 end if;
 if jsonb_array_length(p_receipt->'lines') not between 1 and 200 or (select sum((value->>'amount')::bigint) from jsonb_array_elements(p_receipt->'lines'))<>total then raise exception 'Check receipt totals'; end if;
 for l in select value from jsonb_array_elements(p_receipt->'lines') loop
   dest:=l->>'dest';
   oldline:=prior.receipt->'lines'->idx; idx:=idx+1;
   if oldline is not null then
     if (oldline-'dest')<>(l-'dest') then raise exception 'Only assignments can change'; end if;
     if oldline=l then continue; end if;
     if oldline->>'dest' like 'stock:%' then raise exception 'Move received parts through Inventory'; end if;
   end if;
   if dest like 'job:%' then
     if (a.role<>'owner' and a.permissions->>'schedule'='false') or not exists(select 1 from work_orders w where w.company_id=p_company and w.id=substr(dest,5) and coalesce(w.data->>'deletedAt','') in ('','false') and w.data->>'status'<>'Cancelled') then raise exception 'Check job assignment'; end if;
   elsif dest like 'stock:%' then
     select * into loc from inventory_locations where company_id=p_company and id=substr(dest,7)::uuid and active and type in ('Service Truck','Install Truck','Shop','Warehouse');
     if not found or (a.role<>'owner' and a.permissions->>'inventory'='false') or
       (a.role not in ('owner','admin') and loc.assigned_to is not null and loc.assigned_to<>p_actor) then raise exception 'Check stock location access'; end if;
     if op is null then
       insert into inventory_operations(company_id,request_key,actor_id,payload) values(p_company,gen_random_uuid(),p_actor,jsonb_build_object('expense',rid,'revision',p_revision+1)) returning id into op;
     end if;
     units:=round((l->>'qty')::numeric*1000); landed:=(l->>'amount')::bigint;
     if units<=0 or landed<0 then raise exception 'Check stock quantity'; end if;
     price:=round(landed*1000::numeric/units);
     sku_key:=coalesce(nullif(upper(trim(l->>'part')),''),'EXP-'||upper(md5(upper(trim(l->>'description')))));
     select * into it from inventory_items where company_id=p_company and upper(trim(sku))=sku_key order by sku limit 1 for update;
     if not found then
       insert into inventory_items(company_id,name,sku,category,cost_cents)
        values(p_company,l->>'description',sku_key,l->>'category',price) returning * into it;
     else
       if not it.active or not it.tracked or it.serialized then raise exception 'SKU requires the dedicated inventory workflow'; end if;
       select coalesce(sum(on_hand),0) into prior_qty from inventory_stock where company_id=p_company and item_id=it.id;
       update inventory_items set cost_cents=round((prior_qty*it.cost_cents+landed*1000::numeric)/(prior_qty+units)),updated_at=now()
        where company_id=p_company and id=it.id;
     end if;
     insert into inventory_stock(company_id,item_id,location_id,on_hand,version) values(p_company,it.id,loc.id,units,1)
       on conflict(company_id,item_id,location_id) do update set on_hand=inventory_stock.on_hand+excluded.on_hand,version=inventory_stock.version+1,updated_at=now();
     insert into inventory_movements(company_id,operation_id,item_id,location_id,quantity_units,kind,unit_cost_cents,unit_sale_cents,notes)
      values(p_company,op,it.id,loc.id,units,'Receipt',price,it.sale_cents,'Expense '||rid);
   elsif dest not in ('general','unassigned') then raise exception 'Unknown assignment'; end if;
 end loop;
 if prior.id is null then
   insert into job_expenses(company_id,id,actor,vendor_key,invoice_key,purchase_date,total_cents,receipt,object_path,file_hash,request_hash)
   values(p_company,rid,p_actor,vendor,ref,dt,total,p_receipt,p_object,p_hash,p_request);
 else
   update job_expenses set receipt=p_receipt,revision=revision+1 where company_id=p_company and id=rid;
 end if;
 return 'saved';
end $$;
revoke all on function public.record_job_expense(text,uuid,jsonb,text,text,text,boolean,int) from public,anon,authenticated;
grant execute on function public.record_job_expense(text,uuid,jsonb,text,text,text,boolean,int) to service_role;
