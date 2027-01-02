begin;
-- Release order (NON-NEGOTIABLES.md): the external SQL gate applies this new
-- file before merging the PR. Quote, admin and BOTH member and staff transfer
-- loaders require occurrence_ids before deployment. NULL retains the existing scope. Do not replay the baseline
-- members-discount-codes.sql, which creates the table in a transaction.
alter table public.mem_discount_codes
  add column occurrence_ids uuid[],
  add constraint mem_discount_dates_check check (occurrence_ids is null or
    (offering_id is not null and cardinality(occurrence_ids) between 1 and 100
      and array_position(occurrence_ids, null) is null)),
  drop constraint mem_discount_codes_kind_check,
  add constraint mem_discount_codes_kind_check check (kind in ('percentage','fixed','set_price'));

-- Preserve the existing service-only grants and expected-total checks.
create or replace function public.mem_apply_booking_discount(
  p_account_id uuid, p_booking_ids uuid[], p_code text,
  p_expected_discount integer, p_expected_total integer
) returns setof public.mem_bookings
language plpgsql security definer set search_path = public as $$
declare d mem_discount_codes; savings integer; total integer;
begin
  perform 1 from mem_accounts where id=p_account_id for update;
  if not found then raise exception 'mem_discount_hold_invalid'; end if;
  select * into d from mem_discount_codes where code=upper(btrim(p_code)) for share;
  if not found or not d.active or (d.expires_at is not null and d.expires_at<=clock_timestamp()) then
    raise exception 'mem_discount_unavailable';
  end if;
  perform 1 from mem_bookings where id=any(p_booking_ids) order by id for update;
  if coalesce(cardinality(p_booking_ids),0)=0 or cardinality(p_booking_ids)>10 or
    (select count(*) from mem_bookings where id=any(p_booking_ids)
      and account_id=p_account_id and status='pending_payment' and expires_at>now()
      and stripe_checkout_session_id is null and credit_applied_pence=0
      and discount_code_id is null and discount_pence=0)<>cardinality(p_booking_ids) then
    raise exception 'mem_discount_hold_invalid';
  end if;

  with prices as (
    select b.id, b.price_paid_pence,
      case when (d.offering_id is null or d.offering_id=coalesce(o.offering_id,r.offering_id))
        and coalesce(o.offering_id,r.offering_id) is not null
        and (d.occurrence_ids is null or o.id=any(d.occurrence_ids))
      then least(b.price_paid_pence, case when d.kind='fixed' then d.value
        when d.kind='set_price' then greatest(0,b.price_paid_pence-d.value)
        else round(b.price_paid_pence::numeric*d.value/100)::integer end)
      else 0 end as saving
    from mem_bookings b
    left join mem_occurrences o on o.id=b.occurrence_id
    left join mem_course_runs r on r.id=b.course_run_id
    where b.id=any(p_booking_ids)
  ) update mem_bookings b set discount_code_id=case when d.occurrence_ids is null or p.saving>0 then d.id end,
      discount_pence=p.saving, price_paid_pence=p.price_paid_pence-p.saving
    from prices p where b.id=p.id;
  select sum(discount_pence),sum(price_paid_pence) into savings,total
    from mem_bookings where id=any(p_booking_ids);
  if coalesce(savings,0)=0 then raise exception 'mem_discount_not_applicable'; end if;
  if p_expected_discount is null or p_expected_total is null or savings<>p_expected_discount or total<>p_expected_total then
    raise exception 'mem_discount_changed';
  end if;
  if total>0 and total<30 then raise exception 'mem_discount_minimum'; end if;
  return query select * from mem_bookings where id=any(p_booking_ids) order by id;
end;
$$;
commit;
