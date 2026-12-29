-- 2026-12-29: in-app feedback (/feedback) and the satisfaction check-in.
--
-- Feedback lands in the admin Inbox (mem_contact_messages), so it gets a kind and the few details
-- staff need. The check-in gets its own table: one row each time someone answers or closes it.
-- Everything here is service-role only, like members-contact-inbox.sql.
--
-- Apply BEFORE the code is deployed: the Inbox reads the new columns.
begin;

alter table public.mem_contact_messages
  add column kind text not null default 'contact' check (kind in ('contact', 'problem', 'idea', 'session')),
  add column reply_wanted boolean not null default false,
  add column page_path text check (char_length(page_path) <= 200),
  add column device text check (char_length(device) <= 100),
  -- null = this kind is not emailed; false = it should have been and was not.
  add column emailed boolean,
  add column occurrence_id uuid references public.mem_occurrences(id) on delete set null,
  add column course_run_id uuid references public.mem_course_runs(id) on delete set null;
create index mem_contact_messages_kind on public.mem_contact_messages (kind, created_at desc);

create table public.mem_checkin_responses (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.mem_accounts(id) on delete cascade,
  outcome text not null check (outcome in ('answered', 'closed')),
  score smallint check (score between 1 and 5),
  comment text check (char_length(comment) <= 1000),
  created_at timestamptz not null default now(),
  check ((outcome = 'answered') = (score is not null)),
  check (outcome = 'answered' or comment is null)
);
create index mem_checkin_responses_account on public.mem_checkin_responses (account_id, created_at desc);
-- A double submit cannot count twice.
create unique index mem_checkin_responses_daily
  on public.mem_checkin_responses (account_id, ((created_at at time zone 'UTC')::date));

alter table public.mem_checkin_responses enable row level security;
revoke all on public.mem_checkin_responses from public, anon, authenticated;
grant select, insert, delete on public.mem_checkin_responses to service_role;

-- Saves one piece of feedback unless the account has reached its hourly limit (returns null).
-- Counted and inserted under a per-account lock, so parallel sends cannot slip past the limit.
create function public.mem_submit_feedback(
  p_account_id uuid, p_name text, p_email text, p_topic text, p_body text, p_kind text,
  p_reply_wanted boolean, p_page_path text, p_device text, p_occurrence_id uuid,
  p_course_run_id uuid, p_emailed boolean, p_hourly_limit integer
) returns uuid
language plpgsql
set search_path = public
as $$
declare
  new_id uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended('mem_feedback:' || p_account_id::text, 0));
  if (select count(*) from public.mem_contact_messages
       where account_id = p_account_id and kind <> 'contact'
         and created_at > now() - interval '1 hour') >= p_hourly_limit then
    return null;
  end if;
  insert into public.mem_contact_messages
    (account_id, name, email, topic, body, kind, reply_wanted, page_path, device,
     occurrence_id, course_run_id, emailed)
  values
    (p_account_id, p_name, p_email, p_topic, p_body, p_kind, p_reply_wanted, p_page_path, p_device,
     p_occurrence_id, p_course_run_id, p_emailed)
  returning id into new_id;
  return new_id;
end;
$$;
revoke execute on function public.mem_submit_feedback(uuid, text, text, text, text, text, boolean, text, text, uuid, uuid, boolean, integer) from public, anon, authenticated;
grant execute on function public.mem_submit_feedback(uuid, text, text, text, text, text, boolean, text, text, uuid, uuid, boolean, integer) to service_role;

-- The figures for /admin/analytics, added up in the database so no row limit can cut them short.
-- Staff are left out: the same email domains as mem_admin_member_stats, plus the admin list, which
-- lives in the app's environment and so is passed in.
create function public.mem_checkin_summary(p_admin_emails text[])
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  with answers as (
    select r.score, r.comment, r.created_at,
           to_char(r.created_at at time zone 'Europe/London', 'YYYY-MM') as month
      from public.mem_checkin_responses r
      join public.mem_accounts a on a.id = r.account_id
      join auth.users u on u.id = a.user_id
     where r.outcome = 'answered'
       and lower(split_part(u.email, '@', 2)) not in ('empowrcic.org', 'pecuvate.com')
       and lower(u.email) <> all (select lower(e) from unnest(coalesce(p_admin_emails, '{}')) e)
  )
  select jsonb_build_object(
    'count', (select count(*) from answers),
    'average', (select round(avg(score), 2) from answers),
    'faces', (select jsonb_agg(jsonb_build_object('score', s, 'count',
                (select count(*) from answers where score = s)) order by s)
                from generate_series(1, 5) s),
    'months', coalesce((select jsonb_agg(jsonb_build_object('month', month, 'count', n, 'average', av) order by month)
                from (select month, count(*) as n, round(avg(score), 2) as av from answers
                       group by month order by month desc limit 12) m), '[]'::jsonb),
    'comments', coalesce((select jsonb_agg(jsonb_build_object('score', score, 'comment', comment, 'created_at', created_at) order by created_at desc)
                from (select score, comment, created_at from answers where comment is not null
                       order by created_at desc limit 20) c), '[]'::jsonb)
  );
$$;
revoke execute on function public.mem_checkin_summary(text[]) from public, anon, authenticated;
grant execute on function public.mem_checkin_summary(text[]) to service_role;

-- Account erasure also deletes check-in answers. The body is the one in
-- members-erase-contact-messages.sql with only that delete added.
CREATE OR REPLACE FUNCTION public.mem_erase_account(p_account_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  p public.mem_participants%rowtype;
  archived int := 0;
  deleted int := 0;
  anonymised int := 0;
begin
  for p in select * from public.mem_participants where account_id = p_account_id loop
    -- Try the existing household-removal path first: the BEFORE DELETE trigger archives the
    -- participant's waivers (21 / 3-year retention). It fails when the participant has
    -- bookings or private-booking places (NO ACTION: 23503) or a membership (RESTRICT: 23001);
    -- the savepoint rolls the archive back too.
    begin
      delete from public.mem_participants where id = p.id;
      deleted := deleted + 1;
      continue;
    exception when foreign_key_violation or restrict_violation then
      null;
    end;
    -- Kept for its booking history: archive the waivers exactly as the trigger would, unlink
    -- them, then strip the personal fields. dob is NOT NULL and read in ~50 places, so it is
    -- coarsened to 1 January of the birth year rather than removed.
    perform public.mem_archive_participant_waivers_for(p);
    delete from public.mem_waiver_consents where participant_id = p.id;
    update public.mem_participants set
      name = 'Deleted skater',
      dob = date_trunc('year', dob)::date,
      emergency_contact_name = null,
      emergency_contact_phone = null,
      emergency_contact_relationship = null,
      medical_notes = null,
      default_travel_method = null,
      person_id = null,
      updated_at = now()
    where id = p.id;
    archived := archived + 1;
    anonymised := anonymised + 1;
  end loop;

  -- Messaging (2026-10-26): device push credentials and the messages sent to this account go with it.
  delete from public.mem_push_subscriptions where account_id = p_account_id;
  delete from public.mem_message_recipients where account_id = p_account_id;
  -- Contact-form messages (admin Inbox): name, email and free text, nothing we must keep.
  delete from public.mem_contact_messages where account_id = p_account_id;
  -- Check-in answers and comments. The account row survives erasure, so a cascade never fires.
  delete from public.mem_checkin_responses where account_id = p_account_id;

  update public.mem_accounts set
    name = 'Deleted member',
    phone = null,
    whatsapp_opt_in = false,
    stripe_customer_id = null,
    deletion_hold = false,
    deletion_hold_note = null,
    updated_at = now()
  where id = p_account_id;

  return jsonb_build_object('participants_deleted', deleted, 'participants_anonymised', anonymised);
end;
$function$;

-- Feedback and check-in answers are kept for 2 years (the privacy policy says so). Contact-form
-- messages are not touched.
create index mem_checkin_responses_created on public.mem_checkin_responses (created_at);
select cron.schedule('members-purge-feedback', '45 2 * * *', $job$
  delete from public.mem_contact_messages
   where kind in ('problem', 'idea', 'session') and created_at < now() - interval '2 years';
  delete from public.mem_checkin_responses where created_at < now() - interval '2 years';
$job$);

commit;
