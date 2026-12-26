-- Wave 5 sign-off (5.6): two gaps that only showed once the slices were together.

-- A course notice says who was given which course, or had one sent back. As goal and review
-- notices are: for the person, the owner and HR only, never admins or a role that hides People.
create policy inbox_items_training on public.inbox_items as restrictive for select to authenticated using (
  kind <> 'training'
  or worker_id in (select private.my_worker_ids())
  or worker_id in (select private.my_self_worker_ids())
  or (organisation_id in (select private.role_org_ids(array['owner', 'hr']))
    and organisation_id not in (select private.hidden_area_org_ids(array['people'])))
);
create policy audit_log_training_notices on public.audit_log as restrictive for select to authenticated using (
  entity <> 'inbox_items'
  or coalesce(after ->> 'kind', before ->> 'kind', '') <> 'training'
  or (organisation_id in (select private.role_org_ids(array['owner', 'super_admin', 'hr']))
    and organisation_id not in (select private.hidden_area_org_ids(array['people'])))
);

-- A person's data copy finds their tables by foreign keys to workers.
alter table public.goal_updates
  add constraint goal_updates_worker_fk
  foreign key (organisation_id, worker_id) references public.workers (organisation_id, id);
