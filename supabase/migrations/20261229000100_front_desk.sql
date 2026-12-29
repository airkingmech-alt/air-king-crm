-- Staged only. Applying this migration does NOT open online booking.
-- Activation requires a separate owner-approved SQL change to the private gate.
-- Neither the browser nor the service role has permission to change that gate.
set local lock_timeout = '5s';
set local statement_timeout = '120s';

create table crm_private.front_desk_gate (
  company_id text primary key check (company_id = 'air-king'),
  enabled boolean not null default false
);
insert into crm_private.front_desk_gate (company_id, enabled) values ('air-king', false);

-- Keep retries separate from editable CRM fields. No second copy of the form.
create table crm_private.front_desk_requests (
  request_id uuid primary key,
  payload_hash bytea not null,
  caller_hash bytea not null,
  job_id text not null unique,
  reference text not null unique,
  created_at timestamptz not null default now()
);
create index front_desk_by_caller on crm_private.front_desk_requests(caller_hash);
alter table crm_private.front_desk_gate enable row level security;
alter table crm_private.front_desk_requests enable row level security;
revoke all on crm_private.front_desk_gate, crm_private.front_desk_requests
  from public, anon, authenticated, service_role;

-- The server must verify explicit approval of an immutable review first.
-- This transaction accepts no caller-selected IDs, prices, actor or override.
create function public.crm_front_desk_book(p_request uuid, p_details jsonb) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  required_keys constant text[] := array['name','phone','email','street','city','zip','issue','service','date','time'];
  starts timestamp;
  person_id uuid;
  person_name text;
  customer_key text;
  job_key text;
  receipt text;
  issued date;
  prior crm_private.front_desk_requests%rowtype;
  fingerprint bytea;
  phone_key bytea;
begin
  if current_setting('role',true) is distinct from 'service_role' then
    raise exception using errcode = '42501', message = 'Server access required.';
  end if;
  -- Hold the gate row through commit so closing it cannot race an insert.
  perform 1 from crm_private.front_desk_gate
    where company_id = 'air-king' and enabled for share;
  if not found then raise exception 'Booking unavailable.'; end if;
  if p_request is null or jsonb_typeof(p_details) is distinct from 'object'
     or not (p_details ?& required_keys) or p_details - required_keys <> '{}'::jsonb
     or exists (select 1 from jsonb_each(p_details) f
                where jsonb_typeof(f.value) <> 'string')
     or exists (select 1 from jsonb_each_text(p_details) f
                where f.value <> btrim(f.value) or f.value ~ '[[:cntrl:]<>]')
     or length(p_details->>'name') not between 3 and 90
     or p_details->>'name' !~ '[^[:space:]]+[[:space:]]+[^[:space:]]+'
     or p_details->>'phone' !~ '^[2-9][0-9]{2}[2-9][0-9]{6}$'
     or length(p_details->>'email') > 150
     or (p_details->>'email' <> '' and
         p_details->>'email' !~ '^[^@[:space:]]+@[^@[:space:]]+[.][^@[:space:]]+$')
     or length(p_details->>'street') not between 5 and 140
     or p_details->>'street' !~ '[0-9]' or p_details->>'street' !~* '[a-z]'
     or lower(p_details->>'city') not in ('lathrop','plattsburg','cameron','gower',
         'kearney','smithville','lawson','polo','braymer','turney','trimble','holt')
     or p_details->>'zip' !~ '^6[3-5][0-9]{3}$'
     or length(p_details->>'issue') not between 3 and 500
     or p_details->>'issue' ~* '\m(gas (smell|leak)|smell(ing)? (natural )?gas|carbon monoxide|co alarm|smoke|fire|emergency|urgent|asap)\M'
     or p_details->>'service' not in ('Heating repair','Cooling repair') then
    raise exception 'Booking unavailable.';
  end if;
  starts := crm_private.appointment_start(jsonb_build_object(
    'scheduledDate',p_details->>'date','scheduledTime',p_details->>'time'));
  if starts is null then raise exception 'Booking unavailable.'; end if;
  fingerprint := sha256(convert_to(p_details::text,'UTF8'));
  phone_key := sha256(convert_to(p_details->>'phone','UTF8'));

  -- Same company mutex as every existing schedule writer. All reads that
  -- decide a booking run AFTER the lock with a fresh READ COMMITTED snapshot.
  perform crm_private.lock_company_schedule('air-king');
  select * into prior from crm_private.front_desk_requests where request_id = p_request;
  if found then
    if prior.payload_hash <> fingerprint or not exists (
      select 1 from public.work_orders w
      where w.company_id = 'air-king' and w.id = prior.job_id
        and crm_private.appointment_active(w.data)
        and crm_private.appointment_start(w.data) = starts
        and w.data->>'frontDeskReference' = prior.reference
    ) then raise exception 'Booking unavailable.'; end if;
    return jsonb_build_object('date',p_details->>'date','time',p_details->>'time',
                              'reference',prior.reference);
  end if;
  -- A new request UUID must not create a second upcoming web visit for
  -- the same caller, including when the selected technician has changed.
  if exists (
    select 1 from crm_private.front_desk_requests r
    join public.work_orders w on w.id = r.job_id and w.company_id = 'air-king'
    where r.caller_hash = phone_key and crm_private.appointment_active(w.data)
      and (crm_private.appointment_start(w.data) is null or
           crm_private.appointment_start(w.data)
             + crm_private.appointment_duration(w.data) * interval '1 minute'
             > (clock_timestamp() at time zone 'America/Chicago'))
  ) then raise exception 'Booking unavailable.'; end if;

  -- Match only an exact active customer and a single complete service
  -- address. Never amend existing names, contacts, properties or consent.
  begin
    select c.id into strict customer_key from public.customers c
    where c.company_id = 'air-king' and c.data->>'deletedAt' is null
      and lower(btrim(c.data->>'name')) = lower(p_details->>'name')
      and exists (
        select 1 from jsonb_array_elements(case
          when jsonb_typeof(c.data->'contacts') = 'array' then c.data->'contacts'
          else '[]'::jsonb end) as a(contact)
        where regexp_replace(a.contact->>'phone','[^0-9]','','g')
          in (p_details->>'phone','1' || (p_details->>'phone'))
      )
      and exists (
        select 1 from jsonb_array_elements(case
          when jsonb_typeof(c.data->'properties') = 'array' then c.data->'properties'
          else '[]'::jsonb end) as a(prop)
        where lower(btrim(a.prop->>'address')) = lower(p_details->>'street')
          and lower(btrim(a.prop->>'city')) = lower(p_details->>'city')
          and upper(btrim(a.prop->>'state')) = 'MO'
          and btrim(a.prop->>'zip') = p_details->>'zip'
      )
    for update of c;
  exception
    when no_data_found then customer_key := null;
    when too_many_rows then raise exception 'Booking unavailable.';
  end;

  -- Prefer the lighter schedule when both can take the visit.
  select x.tech_id, x.tech_name into person_id, person_name
  from crm_private.front_desk_candidates(clock_timestamp(),starts) x
  join public.profiles p on p.id = x.tech_id and p.company_id = 'air-king'
    and p.full_name = x.tech_name and (
      (p.role = 'technician' and lower(btrim(p.full_name)) = 'mike nichols') or
      (p.role = 'owner' and lower(btrim(p.full_name)) = 'colton nichols'))
  order by (select count(*) from public.work_orders w
    where w.company_id='air-king' and crm_private.appointment_active(w.data)
      and crm_private.appointment_day(w.data)=starts::date
      and (w.data->>'technicianId'=x.tech_id::text or
           lower(btrim(w.data->>'technician'))=lower(btrim(x.tech_name)))),
    (p.role = 'technician') desc, p.id limit 1 for share of p;
  if not found then raise exception 'Booking unavailable.'; end if;
  issued := (clock_timestamp() at time zone 'America/Chicago')::date;
  if customer_key is null then
    customer_key := 'cust-' || gen_random_uuid()::text;
    insert into public.customers(id,company_id,data)
    values (customer_key,'air-king',jsonb_build_object(
      'id',customer_key,'type','Residential','name',p_details->>'name',
      'contacts',jsonb_build_array(jsonb_build_object(
        'name',p_details->>'name','role','Primary','phone',p_details->>'phone',
        'email',p_details->>'email')),
      'properties',jsonb_build_array(jsonb_build_object(
        'id','prop-' || customer_key,'street',p_details->>'street','unit','',
        'address',p_details->>'street','city',p_details->>'city','state','MO',
        'zip',p_details->>'zip','systems','[]'::jsonb,'accessNotes','','gateCode','')),
      'leadSource','website','leadStatus','Appointment','createdAt',to_char(issued,'YYYY-MM-DD'),
      'tags','[]'::jsonb,'activity','[]'::jsonb
    ));
  end if;
  job_key := 'WO-' || gen_random_uuid()::text;
  receipt := 'AK-' || upper(left(replace(gen_random_uuid()::text,'-',''),12));
  insert into public.work_orders(id,company_id,customer_id,data)
  values (job_key,'air-king',customer_key,jsonb_build_object(
    'id',job_key,'customerId',customer_key,'customerName',p_details->>'name',
    'type','Service Call','status','Scheduled','priority','Normal',
    'property',concat_ws(', ',p_details->>'street',p_details->>'city','MO ' || (p_details->>'zip')),
    'description',concat(p_details->>'service',' — ',p_details->>'issue',
                         ' (Website booking ',receipt,')'),
    'scheduledDate',p_details->>'date','scheduledTime',p_details->>'time',
    'durationMinutes',60,'technicianId',person_id,'technician',person_name,
    'frontDeskReference',receipt
  ));
  insert into crm_private.front_desk_requests(request_id,payload_hash,caller_hash,job_id,reference)
    values (p_request,fingerprint,phone_key,job_key,receipt);
  return jsonb_build_object('date',p_details->>'date','time',p_details->>'time',
                            'reference',receipt);
exception
  -- Roll back the entire transaction on conflicts or guard failures. Do not
  -- expose SQL diagnostics, matching customer records or technician names.
  when insufficient_privilege then
    raise exception using errcode = '42501', message = 'Server access required.';
  when others then
    raise exception using errcode = 'P0001', message = 'Booking unavailable.';
end;
$$;
revoke all on function public.crm_front_desk_book(uuid,jsonb) from public, anon, authenticated;
grant execute on function public.crm_front_desk_book(uuid,jsonb) to service_role;
