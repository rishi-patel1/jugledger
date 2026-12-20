-- Run on a disposable database with the migration applied and stop on the first error.
-- The transaction creates synthetic accounts and rolls back every write.
begin;

do $$
declare
  v_owner uuid := gen_random_uuid();
  v_driver uuid := gen_random_uuid();
  v_other_owner uuid := gen_random_uuid();
  v_company uuid;
  v_other_company uuid;
  v_customer uuid;
  v_other_customer uuid;
  v_assignment uuid;
  v_token text;
  v_now text := clock_timestamp()::text;
  v_workspace jsonb;
  v_delivery jsonb;
  v_correction jsonb;
  v_return jsonb;
begin
  set local role anon;
  begin
    perform public.jug_workspace();
    raise exception 'Anonymous users must not access the workspace.';
  exception when insufficient_privilege then null;
  end;
  reset role;

  insert into auth.users (id, email, raw_user_meta_data)
    values
      (v_owner, 'jug-test-' || v_owner || '@example.test', '{"name":"Warehouse Owner","company_name":"Water One"}'),
      (v_other_owner, 'jug-test-' || v_other_owner || '@example.test', '{"name":"Second Owner","company_name":"Water Two"}');

  set local role authenticated;
  perform set_config('request.jwt.claim.sub', v_other_owner::text, true);
  v_workspace := public.jug_create_customer('{"name":"Other customer","openingBalance":3}');
  v_other_company := (v_workspace -> 'company' ->> 'id')::uuid;
  v_other_customer := (v_workspace -> 'customers' -> 0 ->> 'id')::uuid;

  perform set_config('request.jwt.claim.sub', v_owner::text, true);
  v_workspace := public.jug_create_customer('{"name":"Cafe","phone":"555","address":"15 Main St","openingBalance":10}');
  v_company := (v_workspace -> 'company' ->> 'id')::uuid;
  v_customer := (v_workspace -> 'customers' -> 0 ->> 'id')::uuid;
  assert v_company <> v_other_company;
  assert jsonb_array_length(v_workspace -> 'customers') = 1;

  begin
    perform 1 from jug_private.members;
    raise exception 'Clients must not read private tables directly.';
  exception when insufficient_privilege then null;
  end;

  perform public.jug_post_event(jsonb_build_object(
    'type', 'receive', 'id', gen_random_uuid(), 'occurredAt', v_now, 'full', 80, 'empty', 10
  ), v_company, v_owner);
  v_workspace := public.jug_post_event(jsonb_build_object(
    'type', 'refill', 'id', gen_random_uuid(), 'occurredAt', v_now, 'quantity', 6
  ), v_company, v_owner);
  assert v_workspace -> 'warehouse' = '{"full":86,"empty":4}';
  v_token := public.jug_invite_driver('jug-test-' || v_driver || '@example.test') ->> 'token';
  reset role;

  begin
    insert into auth.users (id, email, raw_user_meta_data) values
      (gen_random_uuid(), 'jug-test-wrong@example.test', jsonb_build_object('name', 'Driver', 'invite_token', v_token));
    raise exception 'A different email must not claim this invite.';
  exception when invalid_parameter_value then null;
  end;
  insert into auth.users (id, email, raw_user_meta_data) values
    (v_driver, 'jug-test-' || v_driver || '@example.test', jsonb_build_object('name', 'Driver', 'invite_token', v_token));
  assert not exists (select 1 from auth.users where id = v_driver and raw_user_meta_data ? 'invite_token');
  assert exists (
    select 1 from jug_private.invites where company_id = v_company and claimed_at is not null
      and email = 'jug-test-' || v_driver || '@example.test'
  );
  begin
    insert into auth.users (id, email, raw_user_meta_data) values
      (gen_random_uuid(), 'jug-test-' || v_driver || '@example.test', jsonb_build_object('name', 'Driver', 'invite_token', v_token));
    raise exception 'An accepted invite must not be reusable.';
  exception when invalid_parameter_value or unique_violation then null;
  end;
  update auth.users set raw_user_meta_data = '{"name":"Driver","company_name":"Attempted override","role":"owner"}'
    where id = v_driver;

  set local role authenticated;
  perform set_config('request.jwt.claim.sub', v_owner::text, true);
  v_workspace := public.jug_assign_stop(jsonb_build_object(
    'customerId', v_customer, 'driverId', v_driver, 'date', current_date
  ));
  v_assignment := (v_workspace -> 'assignments' -> 0 ->> 'id')::uuid;

  perform set_config('request.jwt.claim.sub', v_driver::text, true);
  assert public.jug_workspace() -> 'user' ->> 'role' = 'driver';
  begin
    perform public.jug_invite_driver('unauthorized@example.test');
    raise exception 'A driver must not create invites.';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.jug_post_event(jsonb_build_object(
      'type', 'load', 'id', gen_random_uuid(), 'occurredAt', v_now, 'full', 8
    ), v_other_company, v_driver);
    raise exception 'An event must stay in its own company.';
  exception when insufficient_privilege then null;
  end;

  perform public.jug_post_event(jsonb_build_object(
    'type', 'load', 'id', gen_random_uuid(), 'occurredAt', v_now, 'full', 8
  ), v_company, v_driver);
  begin
    perform public.jug_post_event(jsonb_build_object(
      'type', 'delivery', 'id', gen_random_uuid(), 'occurredAt', v_now,
      'customerId', v_other_customer, 'delivered', 1, 'collected', 0
    ), v_company, v_driver);
    raise exception 'A driver must not post to another company customer.';
  exception when invalid_parameter_value then null;
  end;

  v_delivery := jsonb_build_object(
    'type', 'delivery', 'id', gen_random_uuid(), 'occurredAt', v_now,
    'customerId', v_customer, 'assignmentId', v_assignment, 'delivered', 5, 'collected', 3
  );
  begin
    perform public.jug_post_event(v_delivery || '{"delivered":9}', v_company, v_driver);
    raise exception 'A delivery must not overdraw vehicle stock.';
  exception when check_violation then null;
  end;
  assert public.jug_workspace() -> 'assignments' -> 0 ->> 'completed' = 'false';

  v_workspace := public.jug_post_event(v_delivery, v_company, v_driver);
  assert v_workspace -> 'assignments' -> 0 ->> 'completed' = 'true';
  assert v_workspace -> 'customers' -> 0 ->> 'balance' = '12';
  assert v_workspace -> 'drivers' -> 0 ->> 'full' = '3';
  assert v_workspace -> 'drivers' -> 0 ->> 'empty' = '3';

  begin
    perform public.jug_post_event(v_delivery || '{"delivered":4}', v_company, v_driver);
    raise exception 'A synced ID must never accept a changed payload.';
  exception when invalid_parameter_value then null;
  end;

  v_correction := jsonb_build_object(
    'type', 'correction', 'id', gen_random_uuid(), 'occurredAt', v_now, 'targetId', v_delivery -> 'id',
    'delivered', 4, 'collected', 2, 'reason', 'Checked the stop count'
  );
  begin
    perform public.jug_post_event(v_correction, v_company, v_driver);
    raise exception 'Only owners may correct synced records.';
  exception when insufficient_privilege then null;
  end;

  perform set_config('request.jwt.claim.sub', v_owner::text, true);
  v_workspace := public.jug_post_event(v_correction, v_company, v_owner);
  assert v_workspace -> 'customers' -> 0 ->> 'balance' = '12';
  assert v_workspace -> 'drivers' -> 0 ->> 'full' = '4';
  assert v_workspace -> 'drivers' -> 0 ->> 'empty' = '2';
  assert v_workspace -> 'activities' -> 0 ->> 'actorName' = 'Warehouse Owner';
  assert v_workspace -> 'activities' -> 1 ->> 'delivered' = '5';
  v_workspace := public.jug_post_event(v_correction || jsonb_build_object(
    'id', gen_random_uuid(), 'collected', 1
  ), v_company, v_owner);
  assert v_workspace -> 'customers' -> 0 ->> 'balance' = '13';
  assert v_workspace -> 'drivers' -> 0 ->> 'empty' = '1';

  perform set_config('request.jwt.claim.sub', v_driver::text, true);
  v_return := jsonb_build_object(
    'type', 'return', 'id', gen_random_uuid(), 'occurredAt', v_now, 'full', 4, 'empty', 1
  );
  v_workspace := public.jug_post_event(v_return, v_company, v_driver);
  assert v_workspace -> 'warehouse' = '{"full":82,"empty":5}';
  assert v_workspace = public.jug_post_event(v_return, v_company, v_driver);

  perform set_config('request.jwt.claim.sub', v_owner::text, true);
  v_workspace := public.jug_post_event(v_correction || jsonb_build_object(
    'id', gen_random_uuid(), 'delivered', 3, 'collected', 0
  ), v_company, v_owner);
  assert v_workspace -> 'activities' -> 0 ->> 'location' = 'warehouse';
  assert v_workspace -> 'warehouse' = '{"full":83,"empty":4}';
  assert v_workspace -> 'drivers' -> 0 ->> 'full' = '0';
  assert v_workspace -> 'drivers' -> 0 ->> 'empty' = '0';
  v_workspace := public.jug_post_event(jsonb_build_object(
    'type', 'writeoff', 'id', gen_random_uuid(), 'occurredAt', v_now, 'location', 'customer',
    'locationId', v_customer, 'full', 0, 'empty', 1, 'reason', 'Customer reported a damaged jug'
  ), v_company, v_owner);
  assert v_workspace -> 'warehouse' = '{"full":83,"empty":4}';
  assert v_workspace -> 'drivers' -> 0 ->> 'full' = '0';
  assert v_workspace -> 'drivers' -> 0 ->> 'empty' = '0';
  assert v_workspace -> 'customers' -> 0 ->> 'balance' = '12';

  perform set_config('request.jwt.claim.sub', v_other_owner::text, true);
  v_workspace := public.jug_workspace();
  assert jsonb_array_length(v_workspace -> 'activities') = 1;
  assert v_workspace -> 'customers' -> 0 ->> 'id' = v_other_customer::text;
end;
$$;

rollback;
