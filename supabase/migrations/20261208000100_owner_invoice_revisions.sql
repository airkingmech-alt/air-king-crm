begin;
set local lock_timeout = '5s';
set local statement_timeout = '120s';

-- A transaction-scoped permit is written only by the owner revision RPC.
-- Regular invoice writes still pass the original quote and payment guards.
create table crm_private.invoice_revision_permits (
  transaction_id bigint not null,
  company_id text not null,
  invoice_id text not null,
  actor_id uuid not null,
  reason text not null,
  primary key (transaction_id, company_id, invoice_id)
);
alter table crm_private.invoice_revision_permits enable row level security;
revoke all on crm_private.invoice_revision_permits from public, anon, authenticated, service_role;

create function crm_private.invoice_revision_reason(p_company text, p_invoice text)
returns text language sql security definer set search_path = '' as $$
  select reason from crm_private.invoice_revision_permits
  where transaction_id=txid_current() and company_id=p_company and invoice_id=p_invoice
    and actor_id=auth.uid()
$$;
revoke all on function crm_private.invoice_revision_reason(text,text) from public, anon, authenticated, service_role;

do $migration$
declare
  quote_guard text := pg_get_functiondef('crm_private.guard_quote_invoice()'::regprocedure);
  balance_guard text := pg_get_functiondef('crm_private.protect_balance()'::regprocedure);
  editor_guard text := pg_get_functiondef('crm_private.guard_document_edit()'::regprocedure);
  quote_anchor text := $a$  foreach k in array locked_keys loop$a$;
  quote_replacement text := $a$  if crm_private.invoice_revision_reason(old.company_id,old.id) is not null then
    locked_keys:=array_remove(array_remove(array_remove(locked_keys,'amount'),'items'),'customerName');
  end if;
  foreach k in array locked_keys loop$a$;
  balance_anchor text := $a$and (paid>0 or exists(select 1 from public.checkout_attempts$a$;
  balance_replacement text := $a$and ((paid>0 and crm_private.invoice_revision_reason(old.company_id,old.id) is null) or exists(select 1 from public.checkout_attempts$a$;
  editor_anchor text := $a$    if coalesce(old.data->>'status','') not in ('Draft','Sent','Overdue')
      or coalesce((old.data->>'paidAmount')::numeric,0)>0
      or exists(select 1 from public.payments where invoice_id=old.id) then$a$;
  editor_replacement text := $a$    if crm_private.invoice_revision_reason(old.company_id,old.id) is null and
      (coalesce(old.data->>'status','') not in ('Draft','Sent','Overdue')
      or coalesce((old.data->>'paidAmount')::numeric,0)>0
      or exists(select 1 from public.payments where invoice_id=old.id)) then$a$;
  audit_anchor text := $a$'changedFields',to_jsonb(changed),'before',before_snapshot,'after',after_snapshot$a$;
  audit_replacement text := $a$'changedFields',to_jsonb(changed),'before',before_snapshot,'after',after_snapshot,
    'reason',case when tg_table_name='invoices' then crm_private.invoice_revision_reason(old.company_id,old.id) end$a$;
begin
  if position(quote_anchor in quote_guard)=0 or position(balance_anchor in balance_guard)=0
    or position(editor_anchor in editor_guard)=0 or position(audit_anchor in editor_guard)=0 then
    raise exception 'Invoice guards changed; review the owner revision migration';
  end if;
  execute replace(quote_guard,quote_anchor,quote_replacement);
  execute replace(balance_guard,balance_anchor,balance_replacement);
  execute replace(replace(editor_guard,editor_anchor,editor_replacement),audit_anchor,audit_replacement);
end $migration$;

create function public.crm_revise_invoice(p_id text,p_previous jsonb,p_changes jsonb,p_reason text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  company text; actor uuid := auth.uid(); previous jsonb; revised jsonb;
  reason text:=btrim(coalesce(p_reason,'')); posted bigint; amount_cents numeric;
begin
  select company_id into company from public.profiles where id=actor and role='owner';
  if company is null then raise exception 'Only the owner can revise a posted invoice'; end if;
  if nullif(p_id,'') is null or length(p_id)>200
    or jsonb_typeof(p_previous) is distinct from 'object'
    or jsonb_typeof(p_changes) is distinct from 'object'
    or octet_length(p_changes::text)>262144 or length(reason) not between 1 and 500 then
    raise exception 'A billing revision reason is required (up to 500 characters)';
  end if;
  if exists(select 1 from jsonb_object_keys(p_changes) as keys(k)
    where not k=any(array['customerName','billingAddress','projectName','constructionStage','dueDate','items','amount'])) then
    raise exception 'Only invoice content can be revised; payments and linked records cannot be changed';
  end if;
  select data into previous from public.invoices where id=p_id and company_id=company for update;
  if previous is null or previous->>'deletedAt' is not null or coalesce(previous->>'status','') not in ('Draft','Sent','Overdue','Partial','Paid') then
    raise exception 'This invoice is unavailable, void, or cannot be revised';
  end if;
  if previous is distinct from p_previous then
    raise exception 'This invoice changed. Refresh and review before saving again.';
  end if;
  revised:=previous||p_changes;
  if revised=previous then return previous; end if;
  if exists(select 1 from public.checkout_attempts where invoice_id=p_id
    and state in ('reserved','open') and (checkout_kind='direct' or expires_at>now())) then
    raise exception 'An online payment is in progress. Finish or cancel it before revising this invoice';
  end if;
  select coalesce(sum(payment.amount_cents),0) into posted
    from public.payments payment where payment.invoice_id=p_id and payment.company_id=company;
  if round(coalesce((previous->>'paidAmount')::numeric,0)*100) <> posted then
    raise exception 'The recorded payments do not match this invoice. Reconcile before revising it';
  end if;
  if jsonb_typeof(revised->'amount') is distinct from 'number' then raise exception 'Enter a valid invoice total'; end if;
  amount_cents:=(revised->>'amount')::numeric*100;
  if amount_cents<posted then raise exception 'Total cannot be lower than payments received. Record an authorized refund first'; end if;
  insert into crm_private.invoice_revision_permits values(txid_current(),company,p_id,actor,reason);
  update public.invoices set data=revised,updated_at=clock_timestamp()
    where id=p_id and company_id=company returning data into revised;
  delete from crm_private.invoice_revision_permits where transaction_id=txid_current() and company_id=company and invoice_id=p_id;
  return revised;
end $$;
revoke all on function public.crm_revise_invoice(text,jsonb,jsonb,text) from public, anon, service_role;
grant execute on function public.crm_revise_invoice(text,jsonb,jsonb,text) to authenticated;
commit;
