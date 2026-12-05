-- Scoped coach check-in uses the existing attendance and private top-up flows.
-- Apply through the maintainer migration workflow before enabling the feature.
-- Coach identity is recorded separately from Members auth-user identity.
grant update on public.mem_course_attendance to service_role;
alter table public.mem_course_attendance add column checked_in_by_coach_id uuid;
alter table public.mem_course_attendance alter column checked_in_by drop not null;
alter table public.mem_course_attendance add constraint mem_course_attendance_actor
  check ((checked_in_by is null) <> (checked_in_by_coach_id is null));
alter table public.mem_private_booking_topups add column created_by_coach_id uuid;
alter table public.mem_private_booking_topups drop constraint mem_private_topup_door_has_actor;
alter table public.mem_private_booking_topups add constraint mem_private_topup_door_has_actor
  check (source = 'online' or (created_by_user_id is null) <> (created_by_coach_id is null));

create table public.mem_eccp_register_audit (
  id bigint generated always as identity primary key,
  coach_id uuid not null,
  grant_id uuid not null,
  source_key text not null,
  target_id uuid not null,
  operation text not null check (operation in ('checkin', 'undo_private_checkin', 'door_topup', 'walk_in')),
  created_at timestamptz not null default now()
);
alter table public.mem_eccp_register_audit enable row level security;
revoke all on public.mem_eccp_register_audit from public, anon, authenticated;
grant select, insert on public.mem_eccp_register_audit to service_role;
grant usage, select on sequence public.mem_eccp_register_audit_id_seq to service_role;

-- The schedule feed already expands every per-run offering as weekly dates.
-- Generalise that SAME attendance function rather than introducing another run register.
create or replace function public.mem_check_in_course_booking(
  p_booking_id uuid, p_session_date date, p_checked_in_by uuid
) returns boolean
language plpgsql security invoker set search_path = '' as $$
declare
  enrolment public.mem_bookings%rowtype;
  course public.mem_course_runs%rowtype;
  offering_scope text;
  inserted_count integer;
begin
  -- Serialise with cancellation: never record a new arrival on a booking
  -- that was already cancelled, refunded, or still waiting for payment.
  select * into enrolment from public.mem_bookings where id = p_booking_id for update;
  if not found or enrolment.status not in ('confirmed', 'attended')
     or enrolment.course_run_id is null or enrolment.occurrence_id is not null then
    raise exception 'mem_course_checkin_invalid';
  end if;
  select * into course from public.mem_course_runs where id = enrolment.course_run_id for share;
  select enrolment_scope into offering_scope from public.mem_offerings where id = course.offering_id;
  if offering_scope is distinct from 'per_run'
     or course.starts_on is null or course.ends_on is null or p_session_date is null
     or p_session_date < course.starts_on or p_session_date > course.ends_on
     or (p_session_date - course.starts_on) % 7 <> 0
     or p_session_date > (now() at time zone 'Europe/London')::date
     or p_checked_in_by is null then
    raise exception 'mem_course_checkin_invalid';
  end if;
  insert into public.mem_course_attendance (booking_id, session_date, checked_in_by)
    values (p_booking_id, p_session_date, p_checked_in_by)
    on conflict (booking_id, session_date) do nothing;
  get diagnostics inserted_count = row_count;
  return inserted_count = 1;
end;
$$;

revoke execute on function public.mem_check_in_course_booking(uuid, date, uuid) from public, anon, authenticated;
grant execute on function public.mem_check_in_course_booking(uuid, date, uuid) to service_role;

create function public.mem_eccp_record_checkin(
  p_source_kind text, p_source_id uuid, p_session_date date, p_target_id uuid,
  p_coach_id uuid, p_grant_id uuid, p_checked_in boolean
) returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  changed boolean := false;
  stamp timestamptz;
  count_changed integer;
  source_key text;
begin
  if p_coach_id is null or p_grant_id is null or p_source_id is null or p_target_id is null or p_checked_in is null then
    raise exception 'mem_eccp_invalid';
  end if;
  source_key := p_source_kind || ':' || p_source_id::text;
  if p_source_kind = 'occurrence' then
    if not p_checked_in or p_session_date is not null then raise exception 'mem_eccp_invalid'; end if;
    perform 1 from public.mem_occurrences where id = p_source_id and status = 'scheduled' for share;
    if not found then raise exception 'mem_eccp_source_unavailable'; end if;
    update public.mem_bookings set status = 'attended'
      where id = p_target_id and occurrence_id = p_source_id and status = 'confirmed';
    get diagnostics count_changed = row_count;
    changed := count_changed = 1;
  elsif p_source_kind = 'course-run' then
    if not p_checked_in or p_session_date is null then raise exception 'mem_eccp_invalid'; end if;
    perform 1 from public.mem_bookings where id = p_target_id and course_run_id = p_source_id for update;
    if not found then raise exception 'mem_eccp_target_mismatch'; end if;
    changed := public.mem_check_in_course_booking(p_target_id, p_session_date, p_coach_id);
    if changed then
      update public.mem_course_attendance set checked_in_by = null, checked_in_by_coach_id = p_coach_id
        where booking_id = p_target_id and session_date = p_session_date;
    end if;
    source_key := source_key || ':' || p_session_date::text;
  elsif p_source_kind = 'private-booking' then
    if p_session_date is not null then raise exception 'mem_eccp_invalid'; end if;
    perform 1 from public.mem_private_bookings
      where id = p_source_id and status = 'confirmed' and kind in ('birthday', 'coaching_one', 'coaching_group') for share;
    if not found then raise exception 'mem_eccp_source_unavailable'; end if;
    select checked_in_at into stamp from public.mem_private_booking_places
      where id = p_target_id and private_booking_id = p_source_id for update;
    if not found then raise exception 'mem_eccp_target_mismatch'; end if;
    changed := (p_checked_in and stamp is null) or (not p_checked_in and stamp is not null);
    if changed then
      stamp := case when p_checked_in then now() else null end;
      update public.mem_private_booking_places set checked_in_at = stamp, checked_in_by_user_id = null where id = p_target_id;
    end if;
  else raise exception 'mem_eccp_invalid';
  end if;
  if changed then
    insert into public.mem_eccp_register_audit (coach_id, grant_id, source_key, target_id, operation)
      values (p_coach_id, p_grant_id, source_key, p_target_id, case when p_checked_in then 'checkin' else 'undo_private_checkin' end);
  end if;
  return case when p_source_kind = 'private-booking' then to_jsonb(stamp) else to_jsonb(changed) end;
end;
$$;
revoke execute on function public.mem_eccp_record_checkin(text, uuid, date, uuid, uuid, uuid, boolean) from public, anon, authenticated;
grant execute on function public.mem_eccp_record_checkin(text, uuid, date, uuid, uuid, uuid, boolean) to service_role;

-- Delegate all pricing, capacity, locking and place creation to the existing RPC.
-- The temporary actor parameter is re-attributed inside this transaction before any row is visible.
create function public.mem_eccp_hold_private_topup(
  p_booking_id uuid, p_account_id uuid, p_added_places integer, p_places jsonb,
  p_source text, p_coach_id uuid, p_grant_id uuid, p_expiry_minutes integer
) returns public.mem_private_booking_topups
language plpgsql security invoker set search_path = '' as $$
declare result public.mem_private_booking_topups;
begin
  if p_source is distinct from 'door' or p_coach_id is null or p_grant_id is null then raise exception 'mem_eccp_invalid'; end if;
  result := public.mem_hold_private_topup(p_booking_id, p_account_id, p_added_places, p_places, 'door', p_coach_id, p_expiry_minutes);
  update public.mem_private_booking_topups set created_by_user_id = null, created_by_coach_id = p_coach_id
    where id = result.id returning * into result;
  insert into public.mem_eccp_register_audit (coach_id, grant_id, source_key, target_id, operation)
    values (p_coach_id, p_grant_id, 'private-booking:' || p_booking_id::text, result.id, 'door_topup');
  return result;
end;
$$;
revoke execute on function public.mem_eccp_hold_private_topup(uuid, uuid, integer, jsonb, text, uuid, uuid, integer) from public, anon, authenticated;
grant execute on function public.mem_eccp_hold_private_topup(uuid, uuid, integer, jsonb, text, uuid, uuid, integer) to service_role;

-- Delegate pricing, eligibility for door sales and capacity to the existing hold.
-- Audit each held booking in the same transaction as its creation.
create function public.mem_eccp_hold_walk_in(
  p_account_id uuid, p_participant_ids uuid[], p_occurrence_id uuid,
  p_expiry_minutes integer, p_coach_id uuid, p_grant_id uuid
) returns setof public.mem_bookings
language plpgsql set search_path to public as $$
declare held public.mem_bookings;
begin
  if p_coach_id is null or p_grant_id is null or p_occurrence_id is null then
    raise exception 'eccp_invalid_actor_or_source';
  end if;

  for held in
    select * from public.mem_hold_bookings(
      p_account_id => p_account_id, p_participant_ids => p_participant_ids,
      p_occurrence_id => p_occurrence_id, p_course_run_id => null,
      p_expiry_minutes => p_expiry_minutes, p_walk_in => true
    )
  loop
    insert into public.mem_eccp_register_audit (coach_id, grant_id, source_key, target_id, operation)
      values (p_coach_id, p_grant_id, 'occurrence:' || p_occurrence_id::text, held.id, 'walk_in');
    return next held;
  end loop;
end;
$$;
revoke execute on function public.mem_eccp_hold_walk_in(uuid, uuid[], uuid, integer, uuid, uuid) from public, anon, authenticated;
grant execute on function public.mem_eccp_hold_walk_in(uuid, uuid[], uuid, integer, uuid, uuid) to service_role;
