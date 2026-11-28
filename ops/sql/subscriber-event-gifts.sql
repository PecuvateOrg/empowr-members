-- Apply before deploying the application. Existing dates keep paid pricing.
begin;
alter table public.mem_occurrences add column free_for_subscribers boolean not null default false;
alter table public.mem_bookings add column subscriber_gift boolean not null default false;

-- Runs after the existing atomic capacity/duplicate hold, before discounts or
-- credit. Expected ids are booking ids, used only to detect a stale quote.
create function public.mem_apply_subscriber_gifts(
  p_account_id uuid, p_booking_ids uuid[], p_expected_gift_ids uuid[]
) returns setof public.mem_bookings
language plpgsql security definer set search_path=public as $$
declare actual_ids uuid[];
begin
  perform 1 from mem_accounts where id=p_account_id for update;
  perform 1 from mem_bookings where id=any(p_booking_ids) order by id for update;
  if coalesce(cardinality(p_booking_ids),0)=0 or cardinality(p_booking_ids)>10 or
    (select count(*) from mem_bookings where id=any(p_booking_ids)
      and account_id=p_account_id and status='pending_payment' and expires_at>now()
      and stripe_checkout_session_id is null and credit_applied_pence=0
      and discount_code_id is null and not subscriber_gift)<>cardinality(p_booking_ids) then
    raise exception 'mem_gift_hold_invalid';
  end if;
  perform 1 from mem_occurrences where id in (
    select occurrence_id from mem_bookings where id=any(p_booking_ids)
  ) order by id for share;
  -- Eligibility is a snapshot at booking. A later cancellation does not undo
  -- a gift already booked. Account membership alone never covers a relative.
  -- One free place per skater per date, across bookings.
  create temp table mem_gift_targets on commit drop as
    select b.id,b.early_bird from mem_bookings b
    join mem_occurrences o on o.id=b.occurrence_id
    join mem_offerings f on f.id=o.offering_id
    where b.id=any(p_booking_ids) and f.type='event' and o.free_for_subscribers
      and exists (select 1 from mem_memberships m where m.account_id=p_account_id
        and m.participant_id=b.participant_id and m.status='active')
      and not exists (select 1 from mem_bookings x where x.occurrence_id=b.occurrence_id
        and x.participant_id=b.participant_id and x.subscriber_gift and x.id<>b.id
        and x.status in ('confirmed','pending_payment'));
  -- An early-bird hold has already reserved early-bird stock. Refuse rather
  -- than clear the flag, so capacity counts stay right (the hold is released).
  if exists (select 1 from mem_gift_targets where early_bird) then
    raise exception 'mem_gift_early_bird';
  end if;
  update mem_bookings b set price_paid_pence=0,subscriber_gift=true
    where b.id in (select id from mem_gift_targets);
  drop table mem_gift_targets;
  select coalesce(array_agg(id order by id),'{}'::uuid[]) into actual_ids
    from mem_bookings where id=any(p_booking_ids) and subscriber_gift;
  if actual_ids is distinct from (
    select coalesce(array_agg(x order by x),'{}'::uuid[]) from unnest(p_expected_gift_ids) x
  ) then raise exception 'mem_gift_changed'; end if;
  return query select * from mem_bookings where id=any(p_booking_ids) order by id;
end;
$$;

create function public.mem_confirm_subscriber_gifts(p_account_id uuid,p_booking_ids uuid[],p_token text)
returns void language plpgsql security definer set search_path=public as $$
begin
  perform 1 from mem_accounts where id=p_account_id for update;
  perform 1 from mem_bookings where id=any(p_booking_ids) order by id for update;
  if p_token is null or p_token !~ '^memgift_[a-f0-9-]{36}$' or
    coalesce(cardinality(p_booking_ids),0)=0 or cardinality(p_booking_ids)>10 or
    (select count(*) from mem_bookings where id=any(p_booking_ids)
      and account_id=p_account_id and status='pending_payment' and expires_at>now()
      and stripe_checkout_session_id is null and price_paid_pence=0
      and credit_applied_pence=0 and (subscriber_gift or discount_code_id is not null))<>cardinality(p_booking_ids) then
    raise exception 'mem_gift_hold_invalid';
  end if;
  update mem_bookings set status='confirmed',expires_at=null,stripe_checkout_session_id=p_token
    where id=any(p_booking_ids);
end;
$$;
revoke all on function public.mem_apply_subscriber_gifts(uuid,uuid[],uuid[]) from public,anon,authenticated;
revoke all on function public.mem_confirm_subscriber_gifts(uuid,uuid[],text) from public,anon,authenticated;
grant execute on function public.mem_apply_subscriber_gifts(uuid,uuid[],uuid[]) to service_role;
grant execute on function public.mem_confirm_subscriber_gifts(uuid,uuid[],text) to service_role;
commit;
