begin;
set local lock_timeout = '5s';
set local statement_timeout = '120s';

-- One prospective list per company. Only the authenticated, tenant-scoped
-- server API can read or write these templates; quotes store independent copies.
create table public.quote_addon_libraries (
  company_id text primary key,
  version uuid not null,
  items jsonb not null check (jsonb_typeof(items) = 'array' and jsonb_array_length(items) <= 100),
  updated_at timestamptz not null default now()
);
alter table public.quote_addon_libraries enable row level security;
revoke all on public.quote_addon_libraries from public, anon, authenticated, service_role;
grant select, insert, update on public.quote_addon_libraries to service_role;

create function crm_private.validate_quote_addon_snapshot()
returns trigger language plpgsql security invoker set search_path = '' as $$
declare
  catalog jsonb := new.data->'addOnCatalog';
  selected jsonb := coalesce(new.data->'selectedAddOns', '[]'::jsonb);
  item jsonb; amount numeric;
begin
  if tg_op = 'UPDATE' then
    if catalog is not distinct from old.data->'addOnCatalog' then return new; end if;
    if old.data->>'status' is distinct from 'Draft' or new.data->>'status' is distinct from 'Draft'
      or old.data ? 'acceptedScope' then
      raise exception 'Only draft quotes can change their offered add-ons';
    end if;
  elsif catalog is null then
    return new; -- legacy insert path; unchanged default catalog behavior
  end if;
  if jsonb_typeof(catalog) is distinct from 'array' then raise exception 'Invalid quote add-on list'; end if;
  if jsonb_array_length(catalog)>20 then raise exception 'Offer no more than 20 add-ons'; end if;
  for item in select value from jsonb_array_elements(catalog) loop
    if jsonb_typeof(item) is distinct from 'object' then raise exception 'Invalid quote add-on'; end if;
    if item - array['id','name','description','icon','price'] <> '{}'::jsonb
      or jsonb_typeof(item->'id') is distinct from 'string' or item->>'id' !~ '^[a-z0-9-]{1,80}$'
      or jsonb_typeof(item->'name') is distinct from 'string' or length(trim(item->>'name')) not between 1 and 120
      or jsonb_typeof(item->'description') is distinct from 'string' or length(item->>'description')>500
      or jsonb_typeof(item->'icon') is distinct from 'string' or item->>'icon' !~ '^[a-z0-9-]{1,30}$'
      or jsonb_typeof(item->'price') is distinct from 'number' then raise exception 'Invalid quote add-on'; end if;
    amount := (item->>'price')::numeric;
    if amount<0 or amount>1000000 or amount<>round(amount,2) then raise exception 'Enter an installed add-on price in dollars and cents'; end if;
  end loop;
  if (select count(distinct x->>'id') from jsonb_array_elements(catalog) x) <> jsonb_array_length(catalog)
    then raise exception 'Duplicate quote add-on'; end if;
  if jsonb_typeof(selected) is distinct from 'array' then raise exception 'Invalid add-on selection'; end if;
  if jsonb_array_length(selected)>20
    or (select count(distinct value) from jsonb_array_elements(selected)) <> jsonb_array_length(selected)
    or exists (select 1 from jsonb_array_elements(selected) s where jsonb_typeof(s) is distinct from 'string'
      or not exists (select 1 from jsonb_array_elements(catalog) x where x->>'id'=s#>>'{}'))
    then raise exception 'An add-on selection does not match this quote'; end if;
  return new;
end $$;
revoke all on function crm_private.validate_quote_addon_snapshot() from public, anon, authenticated;
create trigger crm_21_quote_addon_snapshot before insert or update on public.quotes
  for each row execute function crm_private.validate_quote_addon_snapshot();

-- Reuse the existing compare-and-swap editor and edit-history trigger. Add
-- one field only; do not replace concurrent acceptance or numbering changes.
do $migration$
declare
  editor text := pg_get_functiondef('public.crm_edit_document(text,text,jsonb,jsonb)'::regprocedure);
  guard_def text := pg_get_functiondef('crm_private.guard_document_edit()'::regprocedure);
  before_list text := $txt$'equipmentSelectionMode','internalReviewNote','selectedAddOns']$txt$;
  after_list text := $txt$'equipmentSelectionMode','internalReviewNote','selectedAddOns','addOnCatalog']$txt$;
begin
  if position(before_list in editor)=0 or position(before_list in guard_def)=0
    then raise exception 'Quote editor changed; review add-on migration before applying'; end if;
  execute replace(editor, before_list, after_list);
  execute replace(guard_def, before_list, after_list);
end $migration$;

-- No existing library, quote, customer or billing records are rewritten.
commit;
