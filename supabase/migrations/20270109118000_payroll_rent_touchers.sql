-- Whoever set a worker's declared rent can't approve the run that first uses it (docs/PHASE_5.md
-- "Rent and the second person"; owner, 23 Dec 2026: "Yes, build the payroll fix and merge").
--
-- private.payroll_run_touchers names who prepared or changed a run: approval, release, a reversal, a
-- supplementary file and "can anyone still finish this run" all ask it. For the declared rent it
-- counted the setter only when they set it in the calendar year of the run's pay date. So rent set in
-- January for a December run still open didn't count, nor rent set in late December that January's run
-- is the first to use. Now the setter counts when either is so:
-- 1. it was set in the year of the run's pay date or later. This holds everyone counted before.
-- 2. no approved run has used it yet: there is an approved regular run before this one, and none of
--    them that paid the worker was worked out after the rent was set. "Before this one" is as
--    private.pay_change_authors reads it for who is paid here and settlements: regular, approved or
--    released, and approved before this run was. With no earlier run, 1 alone decides, as it did.
--    Not for a reversal, as there: it takes back a run and uses no rent of its own.
--
-- Only this condition changes. The function's text is checked first, so another version stops the
-- migration instead of being replaced. No new function, no grant changes.

do $$
declare
  v_fn constant regprocedure := 'private.payroll_run_touchers(uuid, uuid)'::regprocedure;
  v_def text := pg_get_functiondef(v_fn);
  v_old constant text := $old$
    from public.workers w, run
    where w.organisation_id = p_organisation_id and w.id in (select worker_id from ws)
      and extract(year from (w.rent_declared_at at time zone 'Africa/Lagos'))::integer = run.yr
$old$;
  v_new constant text := $new$
    from public.workers w, run
    where w.organisation_id = p_organisation_id and w.id in (select worker_id from ws)
      and (
        extract(year from (w.rent_declared_at at time zone 'Africa/Lagos'))::integer >= run.yr
        -- Or no approved run has used it yet (20270109118000).
        or exists (
          with before as (
            select a.id, a.calculated_at
            from public.payroll_runs r
            join public.payroll_runs a
              on a.organisation_id = r.organisation_id and a.kind = 'regular'
                and a.status in ('approved', 'released') and a.id <> r.id
                and (r.approved_at is null or a.approved_at < r.approved_at)
            where r.organisation_id = p_organisation_id and r.id = p_run_id
              and r.kind <> 'reversal'
          )
          select 1
          where exists (select 1 from before)
            and not exists (
              select 1
              from before b
              join public.payslips s
                on s.organisation_id = p_organisation_id and s.run_id = b.id
                  and s.worker_id = w.id
              where b.calculated_at > w.rent_declared_at
            )
        )
      )
$new$;
begin
  if (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 then
    raise exception 'private.payroll_run_touchers is not the definition expected';
  end if;
  execute replace(v_def, v_old, v_new);
end;
$$;
