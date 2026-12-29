-- Staged only. Applying this migration does NOT open online booking.
-- Activation requires a separate owner-approved SQL change to the private gate.
-- Neither the browser nor the service role has permission to change that gate.
set local lock_timeout = '5s';
set local statement_timeout = '120s';

-- Used by BOTH the preview and the locked commit. All CRM times are floating
-- Central wall times. Only the minimum notice comparison uses elapsed time.
create function crm_private.front_desk_candidates(p_now timestamptz, p_slot timestamp)
returns table(slot_start timestamp, tech_id uuid, tech_name text)
language sql stable security definer set search_path = '' as $$
  with base as (
    select (p_now at time zone 'America/Chicago')::date as today
  ), days as (
    select b.today+i as d from base b cross join generate_series(1,21) i
  ), years as (
    select distinct extract(year from d)::integer as y from days
  ), fixed as (
    select make_date(y, m, n) as d from years
    cross join (values (1,1),(6,19),(7,4),(11,11),(12,25)) as md(m,n)
  ), observed as (
    select d + case extract(isodow from d) when 6 then -1 when 7 then 1 else 0 end as d
    from fixed
  ), working_days as (
    select d from days where extract(isodow from d) between 1 and 5
      and d not in (select d from observed)
      and not (to_char(d,'MM-DD') = '12-31' and extract(isodow from d) = 5)
      and not (extract(isodow from d) = 1 and (
        to_char(d,'MM-DD') between '01-15' and '01-21' or -- MLK Day
        to_char(d,'MM-DD') between '02-15' and '02-21' or -- Presidents Day
        to_char(d,'MM-DD') between '05-25' and '05-31' or -- Memorial Day
        to_char(d,'MM-DD') between '09-01' and '09-07' or -- Labor Day
        to_char(d,'MM-DD') between '10-08' and '10-14'))   -- Columbus Day
      and not (extract(isodow from d) = 4 and
               to_char(d,'MM-DD') between '11-22' and '11-28') -- Thanksgiving
  ), starts as (
    select d + make_interval(mins => m) as t
    from working_days cross join generate_series(480,960,30) m
  ), crew as materialized (
    select id, full_name, role, lower(btrim(full_name)) as label,
           count(*) over (partition by lower(btrim(full_name))) as copies
    from public.profiles where company_id = 'air-king'
      and role in ('owner','admin','technician','dispatcher')
      and nullif(btrim(full_name),'') is not null
  ), eligible as (
    select * from crew where copies = 1 and
      ((label = 'colton nichols' and role = 'owner') or
       (label = 'mike nichols' and role = 'technician'))
  ), visits as materialized (
    select crm_private.appointment_day(w.data) as day_of,
           crm_private.appointment_start(w.data) as begins,
           crm_private.appointment_duration(w.data) * interval '1 minute' as length_of,
           c.id as assigned
    from public.work_orders w cross join base b
    left join crew c on case
      when nullif(btrim(w.data->>'technicianId'),'') is not null
        then c.id::text = w.data->>'technicianId'
      else c.copies = 1 and c.label = lower(btrim(w.data->>'technician'))
    end
    where w.company_id = 'air-king' and crm_private.appointment_active(w.data)
      -- Includes the prior day for overnight appointments.
      and crm_private.appointment_day(w.data) between b.today and b.today+22
  )
  select s.t, e.id, e.full_name
  from starts s cross join eligible e
  where (p_slot is null or s.t = p_slot)
    and (s.t at time zone 'America/Chicago') >= p_now + interval '24 hours'
    and not exists (
      select 1 from visits v where (v.assigned is null or v.assigned = e.id)
        and ((v.begins is null and v.day_of = s.t::date) or
             (s.t < v.begins + v.length_of + interval '30 minutes'
              and s.t + interval '90 minutes' > v.begins))
    );
$$;
revoke all on function crm_private.front_desk_candidates(timestamptz,timestamp)
  from public, anon, authenticated, service_role;

-- Service-role preview is read-only and works with the write gate closed.
-- Each time appears once regardless of how many technicians are free.
create function public.crm_front_desk_slots() returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
begin
  if current_setting('role',true) is distinct from 'service_role' then
    raise exception using errcode = '42501', message = 'Server access required.';
  end if;
  return (
    select coalesce(jsonb_agg(jsonb_build_object(
      'date', to_char(s.slot_start,'YYYY-MM-DD'),
      'time', to_char(s.slot_start,'HH24:MI')
    ) order by s.slot_start), '[]'::jsonb)
    from (select distinct slot_start
          from crm_private.front_desk_candidates(clock_timestamp(),null)) s
  );
exception
  when insufficient_privilege then
    raise exception using errcode = '42501', message = 'Server access required.';
  when others then
    raise exception using errcode = 'P0001', message = 'Schedule unavailable.';
end;
$$;
revoke all on function public.crm_front_desk_slots() from public, anon, authenticated;
grant execute on function public.crm_front_desk_slots() to service_role;
