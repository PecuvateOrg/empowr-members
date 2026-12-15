-- Apply before deploying the new offering audience choices.
-- Keep the existing resolver untouched for existing callers and fixed segments.
begin;

-- Keep every type the live check allows ('custom' included), plus the two new ones.
alter table public.mem_messages drop constraint mem_messages_audience_type_check;
alter table public.mem_messages add constraint mem_messages_audience_type_check
  check (audience_type in ('occurrence', 'offering', 'offering_past', 'offering_all', 'account', 'segment', 'custom'));

create or replace function public.mem_message_offering_history(p_id uuid, p_include_upcoming boolean)
returns table(account_id uuid, account_name text, participant_names text[])
language sql stable security definer set search_path = '' as $$
  with past as (
    select b.account_id, p.name as participant_name
      from public.mem_bookings b
      join public.mem_participants p on p.id = b.participant_id
     where p.name <> 'Deleted skater'
       and (
         (b.status = 'attended' and exists (
           select 1 from public.mem_occurrences o
            where o.id = b.occurrence_id and o.offering_id = p_id
              and o.starts_at < now() and o.status <> 'cancelled'
         ))
         or (b.status in ('confirmed', 'attended') and exists (
           select 1 from public.mem_course_runs r
             join public.mem_course_attendance ca on ca.booking_id = b.id
            where r.id = b.course_run_id and r.offering_id = p_id
              and ca.session_date <= (now() at time zone 'Europe/London')::date
         ))
       )
  ), hits as (
    select past.account_id, past.participant_name from past
    union all
    select upcoming.account_id, unnest(upcoming.participant_names)
      from public.mem_message_audience('offering', p_id) upcoming
     where p_include_upcoming
  )
  select a.id, a.name, array_agg(distinct h.participant_name order by h.participant_name)
    from hits h join public.mem_accounts a on a.id = h.account_id
   group by a.id, a.name order by a.name;
$$;
revoke execute on function public.mem_message_offering_history(uuid, boolean) from public, anon, authenticated;
grant execute on function public.mem_message_offering_history(uuid, boolean) to service_role;

commit;
