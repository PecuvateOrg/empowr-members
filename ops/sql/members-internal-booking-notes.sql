begin;

create table public.mem_internal_booking_notes (
  id uuid primary key default gen_random_uuid(),
  participant_id uuid not null references public.mem_participants(id) on delete cascade,
  session_kind text not null check (session_kind in ('occurrence', 'course-run', 'private-booking')),
  session_id uuid not null,
  session_at timestamptz not null,
  body text,
  important boolean not null,
  no_photo_video boolean not null,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now(),
  revision integer not null default 1,
  removed_at timestamptz,
  check ((removed_at is null and body is not null and char_length(btrim(body)) between 1 and 2000)
      or (removed_at is not null and body is null))
);

create index mem_internal_booking_notes_register
  on public.mem_internal_booking_notes (session_kind, session_id, session_at, id)
  where removed_at is null;
create index mem_internal_booking_notes_participant
  on public.mem_internal_booking_notes (participant_id);

create table public.mem_internal_booking_note_audit (
  note_id uuid not null references public.mem_internal_booking_notes(id) on delete cascade,
  revision integer not null,
  action text not null check (action in ('create', 'edit', 'remove')),
  actor_id uuid references auth.users(id) on delete set null,
  changed_at timestamptz not null,
  primary key (note_id, revision)
);

alter table public.mem_internal_booking_notes enable row level security;
alter table public.mem_internal_booking_note_audit enable row level security;
revoke all on public.mem_internal_booking_notes, public.mem_internal_booking_note_audit
  from public, anon, authenticated, service_role;
grant select on public.mem_internal_booking_notes, public.mem_internal_booking_note_audit to service_role;

-- Account erasure retains some participants under the "Deleted skater"
-- marker (members-account-deletion.sql). Scrub notes for those rows as well
-- as rows deleted outright by the existing participant erasure flow.
create function public.mem_erase_anonymised_booking_notes() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  delete from public.mem_internal_booking_notes where participant_id = new.id;
  return new;
end;
$$;
revoke all on function public.mem_erase_anonymised_booking_notes() from public, anon, authenticated;

create trigger mem_erase_anonymised_booking_notes
after update of name on public.mem_participants
for each row when (new.name = 'Deleted skater')
execute function public.mem_erase_anonymised_booking_notes();

-- Validate the displayed skater against the current roster. An occurrence
-- transfer, private reschedule or attendee replacement invalidates stale forms.
create function public.mem_write_internal_booking_note(
  p_actor uuid, p_roster_id uuid, p_participant uuid, p_kind text, p_session uuid,
  p_session_at timestamptz, p_note uuid, p_revision integer, p_action text,
  p_body text, p_important boolean, p_no_photo_video boolean
) returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  saved public.mem_internal_booking_notes;
  meeting_date date := (p_session_at at time zone 'UTC')::date;
begin
  if p_actor is null or p_action is null or p_action not in ('create', 'edit', 'remove') then
    return false;
  end if;

  if p_kind = 'private-booking' then
    perform 1
    from public.mem_private_booking_places place
    join public.mem_private_bookings booking on booking.id = place.private_booking_id
    where place.id = p_roster_id and place.participant_id = p_participant
      and booking.id = p_session and booking.starts_at = p_session_at and booking.kind <> 'block'
    for share of place, booking;
  elsif p_kind = 'course-run' then
    perform 1
    from public.mem_bookings booking
    join public.mem_course_runs run on run.id = booking.course_run_id
    where booking.id = p_roster_id and booking.participant_id = p_participant
      and run.id = p_session and meeting_date between run.starts_on and run.ends_on
      and (meeting_date - run.starts_on) % 7 = 0
      and p_session_at = (meeting_date::timestamp at time zone 'UTC')
    for share of booking, run;
  elsif p_kind = 'occurrence' then
    -- Replacement/reversal takes a lock on this booking as well.
    perform 1 from public.mem_bookings where id = p_roster_id for share;
    perform 1
    from public.mem_bookings booking
    join public.mem_occurrences occurrence on occurrence.id = booking.occurrence_id
    left join public.mem_booking_attendee_replacements replacement
      on replacement.booking_id = booking.id and replacement.reversed_at is null
    where booking.id = p_roster_id and occurrence.id = p_session
      and occurrence.starts_at = p_session_at
      and (case when replacement.id is null then booking.participant_id
                else replacement.participant_id end) = p_participant
    for share of occurrence;
  else
    return false;
  end if;
  if not found then return false; end if;

  perform 1 from public.mem_participants
    where id = p_participant and name <> 'Deleted skater'
    for share;
  if not found then return false; end if;

  if p_action = 'create' then
    insert into public.mem_internal_booking_notes
      (id, participant_id, session_kind, session_id, session_at, body, important, no_photo_video, created_by, updated_by)
    values (p_note, p_participant, p_kind, p_session, p_session_at, p_body, p_important, p_no_photo_video, p_actor, p_actor)
    on conflict (id) do nothing
    returning * into saved;
    if not found then
      return exists (
        select 1 from public.mem_internal_booking_notes
        where id = p_note and participant_id = p_participant and created_by = p_actor
          and session_kind = p_kind and session_id = p_session and session_at = p_session_at
          and removed_at is null
      );
    end if;
  else
    update public.mem_internal_booking_notes
    set body = case when p_action = 'remove' then null else p_body end,
        important = case when p_action = 'remove' then important else p_important end,
        no_photo_video = case when p_action = 'remove' then no_photo_video else p_no_photo_video end,
        updated_by = p_actor, updated_at = now(), revision = revision + 1,
        removed_at = case when p_action = 'remove' then now() else null end
    where id = p_note and revision = p_revision and removed_at is null
      and participant_id = p_participant and session_kind = p_kind
      and session_id = p_session and session_at = p_session_at
    returning * into saved;
  end if;

  if not found then return false; end if;
  insert into public.mem_internal_booking_note_audit (note_id, revision, action, actor_id, changed_at)
  values (saved.id, saved.revision, p_action, p_actor, saved.updated_at);
  return true;
end;
$$;

revoke all on function public.mem_write_internal_booking_note(uuid, uuid, uuid, text, uuid, timestamptz, uuid, integer, text, text, boolean, boolean)
  from public, anon, authenticated;
grant execute on function public.mem_write_internal_booking_note(uuid, uuid, uuid, text, uuid, timestamptz, uuid, integer, text, text, boolean, boolean)
  to service_role;

commit;
