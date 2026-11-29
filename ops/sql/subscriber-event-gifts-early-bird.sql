-- Replaces mem_apply_subscriber_gifts from subscriber-event-gifts.sql (applied
-- 2026-11-28). Same signature and grants. Changes:
--  * an early-bird hold is refused (mem_gift_early_bird) instead of having
--    early_bird cleared, so early-bird stock counts stay right;
--  * one free place per skater per date, across bookings.
begin;
create or replace function public.mem_apply_subscriber_gifts(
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
  update mem_bookings b set price_paid_pence=0,subscriber_gift=true
    from mem_occurrences o,mem_offerings f
    where b.id=any(p_booking_ids) and o.id=b.occurrence_id
      and f.id=o.offering_id and f.type='event' and o.free_for_subscribers
      and exists (select 1 from mem_memberships m where m.account_id=p_account_id
        and m.participant_id=b.participant_id and m.status='active')
      and not exists (select 1 from mem_bookings x where x.occurrence_id=b.occurrence_id
        and x.participant_id=b.participant_id and x.subscriber_gift and x.id<>b.id
        and x.status in ('confirmed','pending_payment'));
  -- An early-bird hold has already reserved early-bird stock. Refuse rather
  -- than clear the flag, so capacity counts stay right. The exception rolls
  -- back the update above, and checkout releases the hold.
  if exists (select 1 from mem_bookings where id=any(p_booking_ids) and subscriber_gift and early_bird) then
    raise exception 'mem_gift_early_bird';
  end if;
  select coalesce(array_agg(id order by id),'{}'::uuid[]) into actual_ids
    from mem_bookings where id=any(p_booking_ids) and subscriber_gift;
  if actual_ids is distinct from (
    select coalesce(array_agg(x order by x),'{}'::uuid[]) from unnest(p_expected_gift_ids) x
  ) then raise exception 'mem_gift_changed'; end if;
  return query select * from mem_bookings where id=any(p_booking_ids) order by id;
end;
$$;
commit;
