-- Public catalogue visibility is separate from bookability and cancellation.
-- Existing records remain visible; new records can be hidden individually in Admin.
-- Apply before deploying the application changes that read these columns.
begin;
alter table public.mem_occurrences
  add column if not exists public_visible boolean not null default true;
alter table public.mem_course_runs
  add column if not exists public_visible boolean not null default true;
-- Column grants support deployments with column-scoped catalogue SELECT privileges.
-- Existing row-level policies continue to determine which rows are readable.
grant select (public_visible) on table public.mem_occurrences to anon, authenticated;
grant select (public_visible) on table public.mem_course_runs to anon, authenticated;
comment on column public.mem_occurrences.public_visible is
  'Show this date in the public Members and EELA schedules. Does not cancel bookings.';
comment on column public.mem_course_runs.public_visible is
  'Show this course intake in the public Members and EELA schedules. Does not cancel bookings.';
commit;
