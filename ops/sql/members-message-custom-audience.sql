-- 2026-12-12: custom message audience. Admins build a group from filters instead of picking one fixed
-- audience. Every family reached has at least one booking matching the booking filters (messages are about
-- what families booked; marketing to all members stays in Brevo). Account filters then narrow that set.
--
-- Filters (jsonb, every key optional; validated by src/lib/message-schema.ts customFiltersSchema):
--   offering_ids  uuid[]   sessions of these offerings (empty = any)
--   venue_ids     uuid[]   sessions at these venues (session, else course run, else offering venue)
--   from, to      date     session start, London calendar days, inclusive
--   statuses      text[]   booking statuses to match (default confirmed + attended)
--   membership    text     'any' | 'active' | 'none'
--   has_credit    boolean  true = only families holding unspent, unexpired credit
--   emergency_contact_missing boolean  only skaters with no emergency contact relationship
--   not_booked_since date  leave out families with a live booking on a session from this day on
--   exclude_message_ids uuid[]  leave out families who received these messages

alter table public.mem_messages drop constraint mem_messages_audience_type_check;
alter table public.mem_messages add constraint mem_messages_audience_type_check
  check (audience_type in ('occurrence', 'offering', 'account', 'segment', 'custom'));
alter table public.mem_messages add column if not exists audience_filters jsonb;
comment on column public.mem_messages.audience_filters is
  'The filters a custom audience was built from (audience_type = custom). audience_id then holds the message id.';

create or replace function public.mem_message_custom_audience(p_filters jsonb)
 returns table(account_id uuid, account_name text, participant_names text[])
 language plpgsql
 stable security definer
 set search_path to 'public'
as $function$
declare
  f jsonb := coalesce(p_filters, '{}'::jsonb);
  v_offerings uuid[] := array(select x::uuid from jsonb_array_elements_text(coalesce(f->'offering_ids', '[]')) x);
  v_venues uuid[] := array(select x::uuid from jsonb_array_elements_text(coalesce(f->'venue_ids', '[]')) x);
  v_from date := nullif(f->>'from', '')::date;
  v_to date := nullif(f->>'to', '')::date;
  v_statuses mem_booking_status[] := case when f ? 'statuses'
    then array(select x::mem_booking_status from jsonb_array_elements_text(f->'statuses') x)
    else array['confirmed', 'attended']::mem_booking_status[] end;
  v_membership text := coalesce(f->>'membership', 'any');
  v_credit boolean := coalesce((f->>'has_credit')::boolean, false);
  v_ec boolean := coalesce((f->>'emergency_contact_missing')::boolean, false);
  v_since date := nullif(f->>'not_booked_since', '')::date;
  v_exclude uuid[] := array(select x::uuid from jsonb_array_elements_text(coalesce(f->'exclude_message_ids', '[]')) x);
begin
  if cardinality(v_statuses) = 0 then raise exception 'choose at least one booking status'; end if;
  if v_membership not in ('any', 'active', 'none') then raise exception 'unknown membership filter %', v_membership; end if;
  if v_from is not null and v_to is not null and v_to < v_from then raise exception 'the end date is before the start date'; end if;

  return query
    with occ as (
      select o.id, o.course_run_id
        from public.mem_occurrences o
        join public.mem_offerings off on off.id = o.offering_id
        left join public.mem_course_runs cr on cr.id = o.course_run_id
       where (cardinality(v_offerings) = 0 or o.offering_id = any(v_offerings))
         and (cardinality(v_venues) = 0 or coalesce(o.venue_id, cr.venue_id, off.venue_id) = any(v_venues))
         and (v_from is null or o.starts_at >= (v_from::timestamp at time zone 'Europe/London'))
         and (v_to is null or o.starts_at < ((v_to + 1)::timestamp at time zone 'Europe/London'))
    ),
    hits as (
      select b.account_id as acc, p.name as pname
        from public.mem_bookings b
        join public.mem_participants p on p.id = b.participant_id
       where b.status = any(v_statuses)
         and p.name <> 'Deleted skater'
         and (
           b.occurrence_id in (select occ.id from occ)
           or b.course_run_id in (select occ.course_run_id from occ where occ.course_run_id is not null)
         )
         and (not v_ec or p.emergency_contact_relationship is null or p.emergency_contact_relationship = 'Other: Other')
    )
    select a.id, a.name, array_agg(distinct h.pname order by h.pname)
      from hits h
      join public.mem_accounts a on a.id = h.acc
     where (v_membership = 'any'
            or (v_membership = 'active') = exists (
                 select 1 from public.mem_memberships m where m.account_id = a.id and m.status = 'active'))
       and (not v_credit or exists (
             select 1 from public.mem_credits c
              where c.account_id = a.id and c.redeemed_booking_id is null
                and (c.expires_at is null or c.expires_at > now())))
       and (v_since is null or not exists (
             select 1
               from public.mem_bookings b2
               join public.mem_occurrences o2
                 on o2.id = b2.occurrence_id or (b2.course_run_id is not null and o2.course_run_id = b2.course_run_id)
              where b2.account_id = a.id
                and b2.status in ('confirmed', 'attended', 'pending_payment')
                and o2.starts_at >= (v_since::timestamp at time zone 'Europe/London')))
       and not exists (
             select 1 from public.mem_message_recipients r
              where r.account_id = a.id and r.message_id = any(v_exclude))
     group by a.id, a.name
     order by a.name;
end;
$function$;
revoke execute on function public.mem_message_custom_audience(jsonb) from public, anon, authenticated;
grant execute on function public.mem_message_custom_audience(jsonb) to service_role;
