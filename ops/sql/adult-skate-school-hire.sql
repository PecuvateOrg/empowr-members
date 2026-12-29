-- Let adult skate school online bookings use the existing per-date hire pool.
-- Apply after shared-skate-hire.sql; CREATE OR REPLACE preserves existing grants.
begin;

create or replace function public.mem_skate_hire_eligible(p_source text, p_occurrence_id uuid, p_course_run_id uuid)
returns boolean language sql stable security definer set search_path=public as $$
  select p_source = 'online' and case
    when p_course_run_id is not null then exists(
      select 1 from mem_course_runs where id = p_course_run_id and free_skate_hire)
    else exists(
      select 1 from mem_occurrences o join mem_offerings f on f.id = o.offering_id
      where o.id = p_occurrence_id and f.slug in ('skate-jam','synkron8','sk8-skool-for-adults'))
  end;
$$;

commit;
