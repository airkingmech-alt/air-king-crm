begin;
set local lock_timeout = '5s';
set local statement_timeout = '120s';

-- Preserve edit authorization, historical invoice locks, stale-write checks,
-- and the existing edit audit. No existing invoices are rewritten.
do $migration$
declare
  editor text := pg_get_functiondef('public.crm_edit_document(text,text,jsonb,jsonb)'::regprocedure);
  guard_def text := pg_get_functiondef('crm_private.guard_document_edit()'::regprocedure);
  invoice_fields text := $txt$else array['customerName','projectName','constructionStage','dueDate','items','amount'] end;$txt$;
  updated_fields text := $txt$else array['customerName','projectName','constructionStage','dueDate','items','amount','billingAddress'] end;$txt$;
  validation_anchor text := $txt$    elsif k='jobType' then$txt$;
  address_validation text := $txt$    elsif k='billingAddress' then
      if jsonb_typeof(v) is distinct from 'string' or length(new.data->>k)>300
        or cardinality(string_to_array(new.data->>k, chr(10)))>4
        or position(chr(13) in new.data->>k)>0 then
        raise exception 'Enter an address up to four lines and 300 characters';
      end if;
    elsif k='jobType' then$txt$;
begin
  if position(invoice_fields in editor)=0 or position(invoice_fields in guard_def)=0
    or position(validation_anchor in guard_def)=0 then
    raise exception 'Invoice editor changed; review billing address migration before applying';
  end if;
  execute replace(editor, invoice_fields, updated_fields);
  execute replace(replace(guard_def, invoice_fields, updated_fields), validation_anchor, address_validation);
end $migration$;

-- Default only new drafts, preferring explicit billing details over a single
-- service address. Use the insert caller's access controls.
create function crm_private.default_invoice_billing_address() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare saved_addresses text[]; saved_address text; billing jsonb;
begin
  if new.data ? 'billingAddress' then
    saved_address := new.data->>'billingAddress';
    if jsonb_typeof(new.data->'billingAddress') is distinct from 'string'
      or length(saved_address)>300 or cardinality(string_to_array(saved_address, chr(10)))>4
      or position(chr(13) in saved_address)>0 then
      raise exception 'Enter an address up to four lines and 300 characters';
    end if;
    return new;
  end if;
  if new.data->>'status' is distinct from 'Draft' then return new; end if;
  select c.data->'billingAddress' into billing
    from public.customers c
    where c.id=new.customer_id and c.company_id=new.company_id and c.data->>'deletedAt' is null;
  if nullif(btrim(billing->>'street'), '') is not null then
    saved_address:=concat_ws(chr(10),
      concat_ws(', ', btrim(billing->>'street'), nullif(btrim(billing->>'unit'), '')),
      nullif(concat_ws(', ', nullif(btrim(billing->>'city'), ''),
        nullif(concat_ws(' ', nullif(btrim(billing->>'state'), ''), nullif(btrim(billing->>'postalCode'), '')), '')), ''));
  else
  select array_agg(distinct address) into saved_addresses
  from public.customers c
  cross join lateral jsonb_array_elements(
    case when jsonb_typeof(c.data->'properties')='array' then c.data->'properties' else '[]'::jsonb end
  ) as props(p)
  cross join lateral (
    select concat_ws(chr(10), nullif(btrim(p->>'address'), ''),
      nullif(concat_ws(', ', nullif(btrim(p->>'city'), ''),
        nullif(concat_ws(' ', nullif(btrim(p->>'state'), ''), nullif(btrim(p->>'zip'), '')), '')), '')) as address
  ) formatted
  where c.id=new.customer_id and c.company_id=new.company_id and c.data->>'deletedAt' is null
    and nullif(btrim(p->>'address'), '') is not null;
  if cardinality(saved_addresses)=1 then saved_address:=saved_addresses[1]; end if;
  end if;
  if saved_address is not null then
    if length(saved_address)<=300 and cardinality(string_to_array(saved_address, chr(10)))<=4
      and position(chr(13) in saved_address)=0 then
      new.data:=new.data||jsonb_build_object('billingAddress', saved_address);
    end if;
  end if;
  return new;
end $$;
revoke all on function crm_private.default_invoice_billing_address() from public, anon, authenticated, service_role;
create trigger crm_25_default_invoice_billing_address before insert on public.invoices
for each row execute function crm_private.default_invoice_billing_address();
commit;
