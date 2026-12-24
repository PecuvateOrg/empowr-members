-- Door walk-ins for courses: sell the whole block at the offering's door price.
--
-- mem_hold_bookings() refused every walk-in on the course-run path. It now
-- takes one when the offering has a walk_in_price_pence, and still refuses
-- (mem_no_walk_in_price) when it has none. The row lock, expired-hold release,
-- capacity check and online price are unchanged, as is the session path.
--
-- Same signature, so this replaces the function and keeps its grants
-- (service_role only). Do not drop it or add a parameter here.
create or replace function public.mem_hold_bookings(
  p_account_id uuid,
  p_participant_ids uuid[],
  p_occurrence_id uuid default null::uuid,
  p_course_run_id uuid default null::uuid,
  p_expiry_minutes integer default 30,
  p_walk_in boolean default false,
  p_early_bird boolean default false
)
returns setof mem_bookings
language plpgsql
set search_path to 'public'
as $function$
declare
  v_capacity integer;
  v_price integer;
  v_std_price integer;
  v_door_price integer;
  v_eb_price integer;
  v_eb_capacity integer;
  v_eb_live integer;
  v_live integer;
  v_source mem_booking_source := case when p_walk_in then 'walk_in' else 'online' end;
  v_count integer := coalesce(array_length(p_participant_ids, 1), 0);
begin
  if v_count = 0 then
    raise exception 'mem_no_participants';
  end if;
  if (p_occurrence_id is null) = (p_course_run_id is null) then
    raise exception 'mem_bad_target';
  end if;

  -- An early bird is an advance online purchase. Paying on the door is the
  -- opposite of booking early, and the door price is the highest of the three.
  if p_early_bird and p_walk_in then
    raise exception 'mem_early_bird_not_at_door';
  end if;

  -- every participant must belong to the booking account
  if (select count(*) from mem_participants
        where id = any(p_participant_ids)
          and account_id = p_account_id) <> v_count then
    raise exception 'mem_participant_mismatch';
  end if;

  if p_occurrence_id is not null then
    -- lock the occurrence row; capacity: occurrence -> venue default (null = unlimited)
    select coalesce(o.capacity, v.default_capacity),
           f.price_pence, f.walk_in_price_pence, f.early_bird_price_pence,
           o.early_bird_capacity
      into v_capacity, v_std_price, v_door_price, v_eb_price, v_eb_capacity
      from mem_occurrences o
      join mem_offerings f on f.id = o.offering_id
      left join mem_venues v on v.id = coalesce(o.venue_id, f.venue_id)
      where o.id = p_occurrence_id
        and o.status = 'scheduled'
        -- walk-ins book a session that is running; online bookings a
        -- session that has not started
        and case when p_walk_in then o.ends_at else o.starts_at end > now()
        and f.active = true
        and f.enrolment_scope = 'per_occurrence'
      for update of o;
    if not found then
      raise exception 'mem_not_bookable';
    end if;

    -- Each tier resolves its own price and refuses rather than falling back.
    -- Falling back would charge someone the standard price after they chose
    -- early bird, which is worse than an error they can see.
    if p_walk_in then
      v_price := v_door_price;
      -- never fall back to the online price at the door
      if v_price is null then
        raise exception 'mem_no_walk_in_price';
      end if;
    elsif p_early_bird then
      if v_eb_capacity is null or v_eb_price is null then
        raise exception 'mem_early_bird_not_offered';
      end if;
      v_price := v_eb_price;
    else
      v_price := v_std_price;
    end if;

    -- free expired holds on this occurrence before counting
    update mem_bookings
      set status = 'cancelled', cancelled_at = now()
      where occurrence_id = p_occurrence_id
        and status = 'pending_payment'
        and expires_at <= now();

    select count(*) into v_live
      from mem_bookings
      where occurrence_id = p_occurrence_id
        and status in ('pending_payment', 'confirmed', 'attended');

    if v_capacity is not null and v_live + v_count > v_capacity then
      raise exception 'mem_capacity_exceeded';
    end if;

    -- The allocation check sits inside the same `for update of o` lock as the
    -- capacity check above, and after the expired-hold sweep, so two people
    -- claiming the last early bird ticket at once cannot both succeed.
    if p_early_bird then
      select count(*) into v_eb_live
        from mem_bookings
        where occurrence_id = p_occurrence_id
          and early_bird
          and status in ('pending_payment', 'confirmed', 'attended');
      if v_eb_live + v_count > v_eb_capacity then
        raise exception 'mem_early_bird_exhausted';
      end if;
    end if;

    return query
      insert into mem_bookings
        (account_id, participant_id, occurrence_id, price_paid_pence, expires_at, source, early_bird)
      select p_account_id, pid, p_occurrence_id, v_price,
             now() + make_interval(mins => p_expiry_minutes), v_source, p_early_bird
      from unnest(p_participant_ids) as pid
      returning *;
  else
    -- A course is sold as one block at one price. The allocation lives on
    -- mem_occurrences, which a per_run course has none of.
    if p_early_bird then
      raise exception 'mem_early_bird_not_offered';
    end if;

    -- course-run path: run capacity (null = unlimited), run price falls back to offering.
    -- The door price is the offering's, and buys the whole block like the online price.
    select r.capacity, coalesce(r.price_pence, f.price_pence), f.walk_in_price_pence
      into v_capacity, v_price, v_door_price
      from mem_course_runs r
      join mem_offerings f on f.id = r.offering_id
      where r.id = p_course_run_id
        and f.active = true
        and f.enrolment_scope = 'per_run'
        and (r.ends_on is null or r.ends_on >= current_date)
      for update of r;
    if not found then
      raise exception 'mem_not_bookable';
    end if;

    if p_walk_in then
      -- never fall back to the online price at the door
      if v_door_price is null then
        raise exception 'mem_no_walk_in_price';
      end if;
      v_price := v_door_price;
    end if;

    update mem_bookings
      set status = 'cancelled', cancelled_at = now()
      where course_run_id = p_course_run_id
        and status = 'pending_payment'
        and expires_at <= now();

    select count(*) into v_live
      from mem_bookings
      where course_run_id = p_course_run_id
        and status in ('pending_payment', 'confirmed', 'attended');

    if v_capacity is not null and v_live + v_count > v_capacity then
      raise exception 'mem_capacity_exceeded';
    end if;

    return query
      insert into mem_bookings
        (account_id, participant_id, course_run_id, price_paid_pence, expires_at, source)
      select p_account_id, pid, p_course_run_id, v_price,
             now() + make_interval(mins => p_expiry_minutes), v_source
      from unnest(p_participant_ids) as pid
      returning *;
  end if;
exception
  when unique_violation then
    raise exception 'mem_duplicate_booking';
end;
$function$;
