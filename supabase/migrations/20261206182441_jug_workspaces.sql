create schema jug_private;
revoke all on schema jug_private from public, anon, authenticated, service_role;
grant usage on schema jug_private to authenticated;

create table jug_private.companies (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  warehouse_full bigint not null default 0 check (warehouse_full >= 0),
  warehouse_empty bigint not null default 0 check (warehouse_empty >= 0)
);

create table jug_private.members (
  user_id uuid primary key references auth.users(id),
  company_id uuid not null references jug_private.companies(id),
  name text not null,
  email text not null,
  role text not null check (role in ('owner', 'driver')),
  vehicle_full bigint not null default 0 check (vehicle_full >= 0),
  vehicle_empty bigint not null default 0 check (vehicle_empty >= 0),
  unique (company_id, user_id),
  unique (company_id, email)
);

create table jug_private.customers (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references jug_private.companies(id),
  name text not null,
  phone text not null default '',
  address text not null default '',
  balance bigint not null default 0 check (balance >= 0),
  unique (company_id, id)
);

create table jug_private.invites (
  company_id uuid not null references jug_private.companies(id),
  email text not null,
  token_hash bytea not null unique,
  expires_at timestamptz not null,
  claimed_at timestamptz,
  primary key (company_id, email)
);

create table jug_private.assignments (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references jug_private.companies(id),
  customer_id uuid not null,
  driver_id uuid not null,
  scheduled_date date not null,
  completed boolean not null default false,
  foreign key (company_id, customer_id) references jug_private.customers(company_id, id),
  foreign key (company_id, driver_id) references jug_private.members(company_id, user_id),
  unique (company_id, customer_id, driver_id, scheduled_date)
);

create index assignments_by_driver on jug_private.assignments (company_id, driver_id, scheduled_date);

create table jug_private.activities (
  company_id uuid not null references jug_private.companies(id),
  id uuid not null,
  sequence bigint generated always as identity,
  kind text not null check (kind in (
    'opening', 'receive', 'refill', 'load', 'return', 'delivery', 'correction', 'writeoff'
  )),
  occurred_at timestamptz not null,
  created_at timestamptz not null default clock_timestamp(),
  actor_id uuid not null,
  actor_name text not null,
  driver_id uuid,
  driver_name text,
  customer_id uuid,
  customer_name text,
  target_id uuid,
  detail jsonb not null,
  request jsonb,
  primary key (company_id, id),
  foreign key (company_id, actor_id) references jug_private.members(company_id, user_id),
  foreign key (company_id, driver_id) references jug_private.members(company_id, user_id),
  foreign key (company_id, customer_id) references jug_private.customers(company_id, id),
  foreign key (company_id, target_id) references jug_private.activities(company_id, id)
);

create index activities_by_company on jug_private.activities (company_id, sequence desc);
create index activities_by_actor on jug_private.activities (company_id, actor_id);
create index activities_by_driver on jug_private.activities (company_id, driver_id, sequence desc);
create index activities_by_customer on jug_private.activities (company_id, customer_id);
create index activities_by_target on jug_private.activities (company_id, target_id, sequence desc);

alter table jug_private.companies enable row level security;
alter table jug_private.members enable row level security;
alter table jug_private.customers enable row level security;
alter table jug_private.invites enable row level security;
alter table jug_private.assignments enable row level security;
alter table jug_private.activities enable row level security;

revoke all on all tables in schema jug_private from public, anon, authenticated, service_role;
revoke all on all sequences in schema jug_private from public, anon, authenticated, service_role;

create function jug_private.clean_text(p_value text, p_maximum integer, p_label text, p_required boolean default true)
returns text
language plpgsql immutable
set search_path = ''
as $$
declare
  v_value text := btrim(coalesce(p_value, ''));
begin
  if (p_required and v_value = '') or char_length(v_value) > p_maximum then
    raise exception '% must %be at most % characters.', p_label,
      case when p_required then 'be provided and ' else '' end, p_maximum
      using errcode = '22023';
  end if;
  return v_value;
end;
$$;


create function jug_private.count_input(p_value jsonb, p_label text)
returns bigint
language plpgsql immutable
set search_path = ''
as $$
declare
  v_value numeric;
begin
  if jsonb_typeof(p_value) is distinct from 'number' then
    raise exception '% must be a whole number from 0 to 1000000.', p_label using errcode = '22023';
  end if;
  v_value := (p_value #>> '{}')::numeric;
  if v_value < 0 or v_value > 1000000 or v_value <> trunc(v_value) then
    raise exception '% must be a whole number from 0 to 1000000.', p_label using errcode = '22023';
  end if;
  return v_value::bigint;
end;
$$;

create function jug_private.require_role(p_actor jug_private.members, p_role text)
returns void
language plpgsql immutable
set search_path = ''
as $$
begin
  if p_actor.role is distinct from p_role then
    raise exception 'This action is only available to %s.', p_role using errcode = '42501';
  end if;
end;
$$;

-- Invoker helpers are only called from the private privileged RPC implementation.
create function jug_private.actor(p_lock_workspace boolean default false)
returns jug_private.members
language plpgsql
set search_path = ''
as $$
declare
  v_actor jug_private.members;
begin
  select * into v_actor from jug_private.members where user_id = (select auth.uid());
  if not found then
    raise exception 'Sign in to a company before continuing.' using errcode = '42501';
  end if;

  if p_lock_workspace then
    -- All stock and assignment updates acquire this lock first, in the same order.
    perform 1 from jug_private.companies where id = v_actor.company_id for update;
    select * into strict v_actor from jug_private.members where user_id = v_actor.user_id;
  end if;
  return v_actor;
end;
$$;

create function jug_private.on_user_created()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_metadata jsonb := coalesce(new.raw_user_meta_data, '{}'::jsonb);
  v_token text := v_metadata ->> 'invite_token';
  v_company_name text := v_metadata ->> 'company_name';
  v_name text;
  v_email text;
  v_company_id uuid;
begin
  if not (v_metadata ? 'company_name' or v_metadata ? 'invite_token') then
    return new;
  end if;
  if (v_metadata ? 'company_name') and (v_metadata ? 'invite_token') then
    raise exception 'Sign up with either a company name or an invite.' using errcode = '22023';
  end if;
  v_name := jug_private.clean_text(v_metadata ->> 'name', 100, 'Name');
  v_email := lower(jug_private.clean_text(new.email, 254, 'Email address'));

  if v_metadata ? 'invite_token' then
    if v_token is null or v_token !~ '^[0-9a-f]{64}$' then
      raise exception 'This invite is invalid or has expired.' using errcode = '22023';
    end if;
    update jug_private.invites
      set claimed_at = clock_timestamp()
      where token_hash = sha256(convert_to(v_token, 'UTF8'))
        and email = v_email and expires_at > clock_timestamp() and claimed_at is null
      returning company_id into v_company_id;
    if not found then
      raise exception 'This invite is invalid, has expired, or was sent to a different email.' using errcode = '22023';
    end if;
    insert into jug_private.members (user_id, company_id, name, email, role)
      values (new.id, v_company_id, v_name, v_email, 'driver');
    update auth.users set raw_user_meta_data = raw_user_meta_data - 'invite_token' where id = new.id;
  else
    insert into jug_private.companies (name)
      values (jug_private.clean_text(v_company_name, 120, 'Company name'))
      returning id into v_company_id;
    insert into jug_private.members (user_id, company_id, name, email, role)
      values (new.id, v_company_id, v_name, v_email, 'owner');
  end if;
  return new;
end;
$$;

create trigger jug_on_user_created
after insert on auth.users
for each row execute function jug_private.on_user_created();

create function jug_private.workspace()
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_actor jug_private.members := jug_private.actor();
  v_workspace jsonb;
begin
  select jsonb_build_object(
    'user', jsonb_build_object('id', v_actor.user_id, 'name', v_actor.name, 'email', v_actor.email, 'role', v_actor.role),
    'company', jsonb_build_object('id', c.id, 'name', c.name),
    'warehouse', jsonb_build_object('full', c.warehouse_full, 'empty', c.warehouse_empty),
    'drivers', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', m.user_id, 'name', m.name, 'email', m.email, 'full', m.vehicle_full, 'empty', m.vehicle_empty
      ) order by m.name, m.user_id)
      from jug_private.members as m
      where m.company_id = c.id and m.role = 'driver' and (v_actor.role = 'owner' or m.user_id = v_actor.user_id)
    ), '[]'::jsonb),
    'customers', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', k.id, 'name', k.name, 'phone', k.phone, 'address', k.address, 'balance', k.balance
      ) order by k.name, k.id)
      from jug_private.customers as k where k.company_id = c.id
    ), '[]'::jsonb),
    'assignments', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', s.id, 'customerId', s.customer_id, 'driverId', s.driver_id,
        'date', s.scheduled_date, 'completed', s.completed
      ) order by s.scheduled_date, s.id)
      from jug_private.assignments as s
      where s.company_id = c.id and (v_actor.role = 'owner' or s.driver_id = v_actor.user_id)
    ), '[]'::jsonb),
    'activities', coalesce((
      select jsonb_agg(a.detail || jsonb_strip_nulls(jsonb_build_object(
        'id', a.id, 'type', a.kind, 'occurredAt', a.occurred_at, 'createdAt', a.created_at,
        'actorName', a.actor_name, 'driverId', a.driver_id, 'driverName', a.driver_name,
        'customerId', a.customer_id, 'customerName', a.customer_name, 'targetId', a.target_id
      )) order by a.sequence desc)
      from jug_private.activities as a
      where a.company_id = c.id and (v_actor.role = 'owner' or a.driver_id = v_actor.user_id)
    ), '[]'::jsonb)
  ) into v_workspace
  from jug_private.companies as c where c.id = v_actor.company_id;
  return v_workspace;
end;
$$;

create function jug_private.create_customer(p_customer jsonb)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_actor jug_private.members := jug_private.actor(true);
  v_customer jug_private.customers;
begin
  perform jug_private.require_role(v_actor, 'owner');
  insert into jug_private.customers (company_id, name, phone, address, balance)
    values (
      v_actor.company_id,
      jug_private.clean_text(p_customer ->> 'name', 120, 'Customer name'),
      jug_private.clean_text(p_customer ->> 'phone', 40, 'Phone number', false),
      jug_private.clean_text(p_customer ->> 'address', 400, 'Address', false),
      jug_private.count_input(p_customer -> 'openingBalance', 'Opening balance')
    ) returning * into v_customer;
  if v_customer.balance > 0 then
    insert into jug_private.activities (
      company_id, id, kind, occurred_at, actor_id, actor_name, customer_id, customer_name, detail
    ) values (
      v_actor.company_id, gen_random_uuid(), 'opening', clock_timestamp(),
      v_actor.user_id, v_actor.name, v_customer.id, v_customer.name,
      jsonb_build_object('quantity', v_customer.balance)
    );
  end if;
  return jug_private.workspace();
end;
$$;

create function jug_private.invite_driver(p_email text)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_actor jug_private.members := jug_private.actor();
  v_email text := lower(jug_private.clean_text(p_email, 254, 'Email address'));
  v_token text := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
begin
  perform jug_private.require_role(v_actor, 'owner');
  if v_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' then
    raise exception 'Enter a valid email address.' using errcode = '22023';
  end if;
  if exists (
    select 1 from jug_private.members where company_id = v_actor.company_id and email = v_email
  ) then
    raise exception 'This email already belongs to someone in your company.' using errcode = '22023';
  end if;

  insert into jug_private.invites (company_id, email, token_hash, expires_at)
    values (v_actor.company_id, v_email, sha256(convert_to(v_token, 'UTF8')), clock_timestamp() + interval '7 days')
    on conflict (company_id, email) do update
      set token_hash = excluded.token_hash, expires_at = excluded.expires_at
      where jug_private.invites.claimed_at is null;
  if not found then
    raise exception 'This invite has already been accepted.' using errcode = '22023';
  end if;
  return jsonb_build_object('token', v_token);
end;
$$;

create function jug_private.assign_stop(p_assignment jsonb)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_actor jug_private.members := jug_private.actor(true);
  v_customer_id uuid := (p_assignment ->> 'customerId')::uuid;
  v_driver_id uuid := (p_assignment ->> 'driverId')::uuid;
  v_date date;
begin
  perform jug_private.require_role(v_actor, 'owner');
  if coalesce(p_assignment ->> 'date', '') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
    raise exception 'Choose a date for this stop.' using errcode = '22023';
  end if;
  v_date := (p_assignment ->> 'date')::date;
  if not exists (select 1 from jug_private.customers where company_id = v_actor.company_id and id = v_customer_id) then
    raise exception 'Choose a customer from your company.' using errcode = '22023';
  end if;
  if not exists (
    select 1 from jug_private.members where company_id = v_actor.company_id and user_id = v_driver_id and role = 'driver'
  ) then
    raise exception 'Choose a driver from your company.' using errcode = '22023';
  end if;
  insert into jug_private.assignments (company_id, customer_id, driver_id, scheduled_date)
    values (v_actor.company_id, v_customer_id, v_driver_id, v_date)
    on conflict (company_id, customer_id, driver_id, scheduled_date) do nothing;
  return jug_private.workspace();
exception
  when invalid_text_representation or datetime_field_overflow or invalid_datetime_format then
    raise exception 'Choose a valid customer, driver, and date.' using errcode = '22023';
end;
$$;

create function jug_private.post_event(p_event jsonb, p_company_id uuid, p_user_id uuid)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_actor jug_private.members := jug_private.actor(true);
  v_driver jug_private.members;
  v_company jug_private.companies;
  v_customer jug_private.customers;
  v_existing jug_private.activities;
  v_target jug_private.activities;
  v_previous jsonb;
  v_event_id uuid;
  v_kind text;
  v_occurred_at timestamptz;
  v_target_id uuid;
  v_assignment_id uuid;
  v_location text;
  v_detail jsonb;
  v_full bigint;
  v_empty bigint;
  v_quantity bigint;
  v_warehouse_full_delta bigint := 0;
  v_warehouse_empty_delta bigint := 0;
  v_vehicle_full_delta bigint := 0;
  v_vehicle_empty_delta bigint := 0;
  v_customer_delta bigint := 0;
begin
  if v_actor.company_id is distinct from p_company_id or v_actor.user_id is distinct from p_user_id then
    raise exception 'Sign in to the company account that created this entry.' using errcode = '42501';
  end if;
  if jsonb_typeof(p_event) is distinct from 'object' or pg_column_size(p_event) > 8192 then
    raise exception 'The stock entry is invalid.' using errcode = '22023';
  end if;
  v_event_id := (p_event ->> 'id')::uuid;
  if v_event_id is null then
    raise exception 'This entry has no identifier.' using errcode = '22023';
  end if;

  -- A client may have lost the response after this transaction committed.
  -- Recognize exact retries before checking counts against the current stock.
  select * into v_existing from jug_private.activities
    where company_id = v_actor.company_id and id = v_event_id;
  if found then
    if v_existing.actor_id is distinct from v_actor.user_id or v_existing.request is distinct from p_event then
      raise exception 'This entry was already synced with different details. Ask the owner to correct it.'
        using errcode = '22023';
    end if;
    return jug_private.workspace();
  end if;

  v_kind := p_event ->> 'type';
  v_occurred_at := (p_event ->> 'occurredAt')::timestamptz;
  if v_occurred_at is null or not isfinite(v_occurred_at) then
    raise exception 'This entry needs a valid time.' using errcode = '22023';
  end if;
  select * into strict v_company from jug_private.companies where id = v_actor.company_id;

  case v_kind
    when 'receive' then
      perform jug_private.require_role(v_actor, 'owner');
      v_full := jug_private.count_input(p_event -> 'full', 'Full jugs');
      v_empty := jug_private.count_input(p_event -> 'empty', 'Empty jugs');
      if v_full + v_empty = 0 then
        raise exception 'Enter at least one jug to add.' using errcode = '22023';
      end if;
      v_warehouse_full_delta := v_full;
      v_warehouse_empty_delta := v_empty;
      v_detail := jsonb_build_object('full', v_full, 'empty', v_empty);

    when 'refill' then
      perform jug_private.require_role(v_actor, 'owner');
      v_quantity := jug_private.count_input(p_event -> 'quantity', 'Jugs refilled');
      if v_quantity = 0 then
        raise exception 'Enter at least one jug to refill.' using errcode = '22023';
      end if;
      v_warehouse_full_delta := v_quantity;
      v_warehouse_empty_delta := -v_quantity;
      v_detail := jsonb_build_object('quantity', v_quantity);

    when 'load' then
      perform jug_private.require_role(v_actor, 'driver');
      v_driver := v_actor;
      v_full := jug_private.count_input(p_event -> 'full', 'Full jugs loaded');
      if v_full = 0 then
        raise exception 'Enter at least one full jug to load.' using errcode = '22023';
      end if;
      v_warehouse_full_delta := -v_full;
      v_vehicle_full_delta := v_full;
      v_detail := jsonb_build_object('full', v_full);

    when 'return' then
      perform jug_private.require_role(v_actor, 'driver');
      v_driver := v_actor;
      v_full := jug_private.count_input(p_event -> 'full', 'Full jugs returned');
      v_empty := jug_private.count_input(p_event -> 'empty', 'Empty jugs returned');
      if v_full + v_empty = 0 then
        raise exception 'Enter at least one jug to return.' using errcode = '22023';
      end if;
      v_warehouse_full_delta := v_full;
      v_warehouse_empty_delta := v_empty;
      v_vehicle_full_delta := -v_full;
      v_vehicle_empty_delta := -v_empty;
      v_detail := jsonb_build_object('full', v_full, 'empty', v_empty);

    when 'delivery' then
      perform jug_private.require_role(v_actor, 'driver');
      v_driver := v_actor;
      v_full := jug_private.count_input(p_event -> 'delivered', 'Full jugs delivered');
      v_empty := jug_private.count_input(p_event -> 'collected', 'Empty jugs collected');
      if v_full + v_empty = 0 then
        raise exception 'Enter at least one jug delivered or collected.' using errcode = '22023';
      end if;
      select * into v_customer from jug_private.customers
        where company_id = v_actor.company_id and id = (p_event ->> 'customerId')::uuid;
      if not found then
        raise exception 'Choose a customer from your company.' using errcode = '22023';
      end if;

      v_assignment_id := (p_event ->> 'assignmentId')::uuid;
      if v_assignment_id is not null then
        update jug_private.assignments
          set completed = true
          where company_id = v_actor.company_id and id = v_assignment_id
            and driver_id = v_actor.user_id and customer_id = v_customer.id and not completed;
        if not found then
          raise exception 'This assigned stop was already completed or is no longer available.'
            using errcode = '22023';
        end if;
      end if;

      v_vehicle_full_delta := -v_full;
      v_vehicle_empty_delta := v_empty;
      v_customer_delta := v_full - v_empty;
      v_detail := jsonb_build_object('delivered', v_full, 'collected', v_empty);

    when 'correction' then
      perform jug_private.require_role(v_actor, 'owner');
      v_target_id := (p_event ->> 'targetId')::uuid;
      select * into v_target from jug_private.activities
        where company_id = v_actor.company_id and id = v_target_id and kind = 'delivery';
      if not found then
        raise exception 'Choose a synced delivery from your company.' using errcode = '22023';
      end if;
      v_full := jug_private.count_input(p_event -> 'delivered', 'Full jugs delivered');
      v_empty := jug_private.count_input(p_event -> 'collected', 'Empty jugs collected');
      select detail into v_previous from jug_private.activities
        where company_id = v_actor.company_id and target_id = v_target_id
        order by sequence desc limit 1;
      v_previous := coalesce(v_previous, v_target.detail);

      v_vehicle_full_delta := (v_previous ->> 'delivered')::bigint - v_full;
      v_vehicle_empty_delta := v_empty - (v_previous ->> 'collected')::bigint;
      if v_vehicle_full_delta = 0 and v_vehicle_empty_delta = 0 then
        raise exception 'Change a count to record a correction.' using errcode = '22023';
      end if;
      v_customer_delta := -(v_vehicle_full_delta + v_vehicle_empty_delta);
      select * into strict v_driver from jug_private.members
        where company_id = v_actor.company_id and user_id = v_target.driver_id;
      select * into strict v_customer from jug_private.customers
        where company_id = v_actor.company_id and id = v_target.customer_id;

      -- Once this driver has checked stock back in, reconcile that stop against
      -- the warehouse instead of changing stock on the driver's next run.
      if exists (
        select 1 from jug_private.activities
          where company_id = v_actor.company_id and driver_id = v_driver.user_id
            and kind = 'return' and sequence > v_target.sequence
      ) then
        v_warehouse_full_delta := v_vehicle_full_delta;
        v_warehouse_empty_delta := v_vehicle_empty_delta;
        v_vehicle_full_delta := 0;
        v_vehicle_empty_delta := 0;
        v_location := 'warehouse';
      else
        v_location := 'driver';
      end if;
      v_detail := jsonb_build_object(
        'delivered', v_full, 'collected', v_empty, 'location', v_location,
        'reason', jug_private.clean_text(p_event ->> 'reason', 500, 'Correction reason')
      );

    when 'writeoff' then
      perform jug_private.require_role(v_actor, 'owner');
      v_location := p_event ->> 'location';
      v_full := jug_private.count_input(p_event -> 'full', 'Full jugs written off');
      v_empty := jug_private.count_input(p_event -> 'empty', 'Empty jugs written off');
      if v_full + v_empty = 0 then
        raise exception 'Enter at least one jug to write off.' using errcode = '22023';
      end if;
      case v_location
        when 'warehouse' then
          v_warehouse_full_delta := -v_full;
          v_warehouse_empty_delta := -v_empty;
        when 'driver' then
          select * into v_driver from jug_private.members
            where company_id = v_actor.company_id and user_id = (p_event ->> 'locationId')::uuid and role = 'driver';
          if not found then
            raise exception 'Choose a driver from your company.' using errcode = '22023';
          end if;
          v_vehicle_full_delta := -v_full;
          v_vehicle_empty_delta := -v_empty;
        when 'customer' then
          select * into v_customer from jug_private.customers
            where company_id = v_actor.company_id and id = (p_event ->> 'locationId')::uuid;
          if not found then
            raise exception 'Choose a customer from your company.' using errcode = '22023';
          end if;
          v_customer_delta := -(v_full + v_empty);
        else
          raise exception 'Choose where the jugs were held.' using errcode = '22023';
      end case;
      v_detail := jsonb_build_object(
        'location', v_location, 'full', v_full, 'empty', v_empty,
        'reason', jug_private.clean_text(p_event ->> 'reason', 500, 'Write-off reason')
      );
    else
      raise exception 'Choose a supported stock entry.' using errcode = '22023';
  end case;

  if v_company.warehouse_full + v_warehouse_full_delta < 0
      or v_company.warehouse_empty + v_warehouse_empty_delta < 0 then
    raise exception 'That exceeds the recorded warehouse stock. Check the full and empty counts.'
      using errcode = '23514';
  end if;
  if v_driver.vehicle_full + v_vehicle_full_delta < 0 or v_driver.vehicle_empty + v_vehicle_empty_delta < 0 then
    raise exception 'That exceeds the recorded vehicle stock. Check the full and empty counts.'
      using errcode = '23514';
  end if;
  if v_customer.balance + v_customer_delta < 0 then
    raise exception 'That exceeds the number of jugs recorded with this customer.' using errcode = '23514';
  end if;

  if v_warehouse_full_delta <> 0 or v_warehouse_empty_delta <> 0 then
    update jug_private.companies
      set warehouse_full = warehouse_full + v_warehouse_full_delta,
          warehouse_empty = warehouse_empty + v_warehouse_empty_delta
      where id = v_actor.company_id;
  end if;
  if v_vehicle_full_delta <> 0 or v_vehicle_empty_delta <> 0 then
    update jug_private.members
      set vehicle_full = vehicle_full + v_vehicle_full_delta, vehicle_empty = vehicle_empty + v_vehicle_empty_delta
      where company_id = v_actor.company_id and user_id = v_driver.user_id;
  end if;
  if v_customer_delta <> 0 then
    update jug_private.customers set balance = balance + v_customer_delta
      where company_id = v_actor.company_id and id = v_customer.id;
  end if;

  insert into jug_private.activities (
    company_id, id, kind, occurred_at, actor_id, actor_name, driver_id, driver_name,
    customer_id, customer_name, target_id, detail, request
  ) values (
    v_actor.company_id, v_event_id, v_kind, v_occurred_at, v_actor.user_id, v_actor.name, v_driver.user_id, v_driver.name,
    v_customer.id, v_customer.name, v_target_id, v_detail, p_event
  );
  return jug_private.workspace();
exception
  when invalid_text_representation or datetime_field_overflow or invalid_datetime_format then
    raise exception 'This entry contains an invalid identifier or date.' using errcode = '22023';
end;
$$;

-- PostgREST exposes only these invoker wrappers. The private functions verify the
-- signed-in member before touching stored records and never take a trusted role from the caller.
create function public.jug_workspace()
returns jsonb language sql security invoker set search_path = ''
as $$ select jug_private.workspace(); $$;

create function public.jug_create_customer(p_customer jsonb)
returns jsonb language sql security invoker set search_path = ''
as $$ select jug_private.create_customer(p_customer); $$;

create function public.jug_invite_driver(p_email text)
returns jsonb language sql security invoker set search_path = ''
as $$ select jug_private.invite_driver(p_email); $$;

create function public.jug_assign_stop(p_assignment jsonb)
returns jsonb language sql security invoker set search_path = ''
as $$ select jug_private.assign_stop(p_assignment); $$;

create function public.jug_post_event(p_event jsonb, p_company_id uuid, p_user_id uuid)
returns jsonb language sql security invoker set search_path = ''
as $$ select jug_private.post_event(p_event, p_company_id, p_user_id); $$;

revoke all on all functions in schema jug_private from public, anon, authenticated, service_role;
grant execute on function jug_private.workspace(), jug_private.create_customer(jsonb),
  jug_private.invite_driver(text), jug_private.assign_stop(jsonb),
  jug_private.post_event(jsonb, uuid, uuid) to authenticated;

revoke all on function public.jug_workspace(), public.jug_create_customer(jsonb),
  public.jug_invite_driver(text), public.jug_assign_stop(jsonb),
  public.jug_post_event(jsonb, uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function public.jug_workspace(), public.jug_create_customer(jsonb),
  public.jug_invite_driver(text), public.jug_assign_stop(jsonb),
  public.jug_post_event(jsonb, uuid, uuid) to authenticated;
