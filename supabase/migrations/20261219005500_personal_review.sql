create table public.ak_review_access (
  singleton boolean primary key default true check(singleton),
  user_id uuid not null unique references public.profiles(id) on delete cascade,
  company_id text not null
);
alter table public.ak_review_access enable row level security;
revoke all on public.ak_review_access from public,anon,authenticated,service_role;
grant select on public.ak_review_access to authenticated;
create policy personal_membership on public.ak_review_access for select to authenticated
 using (user_id=(select auth.uid()) and exists(select 1 from public.profiles p
 where p.id=ak_review_access.user_id and p.company_id=ak_review_access.company_id and p.role='owner'));

create table public.ak_review_material (
 id uuid primary key default gen_random_uuid(),
 user_id uuid not null default auth.uid() references public.ak_review_access(user_id) on delete cascade,
 title text not null check(length(btrim(title)) between 1 and 130),
 channel text not null check (channel in ('Google','Facebook','Instagram','Email','Other')),
 body text not null check(length(btrim(body)) between 1 and 6000),
 planned date,
 stage text not null default 'Draft' check(stage in ('Draft','Ready','Used','Archived')),
 link text not null default '' check(length(link)<=1800 and (link='' or link like 'https://%')),
 photo text not null default '' check(length(photo)<=1200000 and
 (photo='' or photo like 'https://airkingmechs.com/images/%' or photo like 'data:image/jpeg;base64,%')),
 revision uuid not null default gen_random_uuid(),
 created_at timestamptz not null default now()
);
alter table public.ak_review_material enable row level security;
revoke all on public.ak_review_material from public,anon,authenticated,service_role;
grant select,insert on public.ak_review_material to authenticated;
grant update(title,channel,body,planned,stage,link,photo,revision) on public.ak_review_material to authenticated;
create policy personal_materials on public.ak_review_material for all to authenticated
 using (user_id=(select auth.uid()) and exists (select 1 from public.ak_review_access a where a.user_id=ak_review_material.user_id))
 with check (user_id=(select auth.uid()) and exists (select 1 from public.ak_review_access a where a.user_id=ak_review_material.user_id));

create or replace function public.ak_review_feed() returns jsonb
 language plpgsql stable security invoker set search_path='' as $$
declare tenant text;
begin
 select a.company_id into tenant from public.ak_review_access a where a.user_id=auth.uid();
 if tenant is null then raise insufficient_privilege using message='Private review unavailable'; end if;
 return jsonb_build_object('account',auth.uid(),'stamp',now(),'items',coalesce((
  select jsonb_agg(jsonb_build_object('id',l.id,'name',l.name,'source',l.source,'phone',l.phone,
     'status',l.status,'city',l.city,'service_type',l.service_type,'created_at',l.created_at,
     'metadata',jsonb_build_object('is_emergency',l.metadata->>'is_emergency',
     'attribution',jsonb_build_object('utm_source',l.metadata#>>'{attribution,utm_source}',
     'utm_campaign',l.metadata#>>'{attribution,utm_campaign}'))) order by l.created_at desc,l.id)
  from public.leads l where l.company_id=tenant and l.status<>'spam'
    and (l.status not in ('lost','won') or (l.source='website' and l.created_at>=now()-interval '28 days'))
 ),'[]'::jsonb));
end;
$$;
revoke all on function public.ak_review_feed() from public,anon,authenticated,service_role;
grant execute on function public.ak_review_feed() to authenticated;
notify pgrst, 'reload schema';
