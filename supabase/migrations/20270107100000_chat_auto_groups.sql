-- Slice 14.3: groups that fill themselves (docs/PHASE_14.md "14.3 design").
--
-- 1. organisations.chat_groups: which kinds are on (team, site, department, project) and who writes in
--    each ('everyone' or 'leaders'). Empty for every company. Changed only by an owner through
--    set_company_chat_groups, never through Lira.
-- 2. private.chat_group_places(company, person, kind, source): who belongs in which group now, from the
--    records as they are. The one place that decides. Every read and send asks it, in the functions
--    and in the policies, so someone who moves loses the group at once.
-- 3. private.chat_sync_groups(company): makes the missing groups, ends the stays of people who no
--    longer belong and starts those of newcomers at the next message, so nobody reads what was said
--    while they were away. Triggers only add one row a transaction to private.chat_group_work; a job
--    empties it each minute, one company a transaction, so an import never waits for chat. Each hour every company with groups
--    is asked for, for dates that pass by themselves. A company that fails is left aside and counted
--    (private.chat_group_problems, platform_admin_chat_groups_health).
-- 4. public.chat_mutes: a chat a person has muted for themselves. Only they read it.
--
-- Restated from 20270103100000 with the lines marked "14.3" only: private.set_company_chat, my_chat_ids,
-- my_chat_ids_whole, chat_signal, chat_stay, chat_assert_open, chat_own_message, chat_list (also joins the
-- caller's own groups, and says which are muted) and chat_conversation.
--
-- Nothing here is in the audit log but the switch: the change that moved someone is already there,
-- and a row for a chat would say who is in it with whom.
--
-- Refusals: MLCHJ only managers and supervisors write in this group.

-- ---------------------------------------------------------------------------------------------
-- 1. The switch's column, the queue and the mutes
-- ---------------------------------------------------------------------------------------------

alter table public.organisations
  add column chat_groups jsonb not null default '{}'
    constraint organisations_chat_groups_value check (
      jsonb_typeof(chat_groups) = 'object'
      and chat_groups - array['team', 'site', 'department', 'project'] = '{}'::jsonb
      and coalesce(chat_groups ->> 'team', 'everyone') in ('everyone', 'leaders')
      and coalesce(chat_groups ->> 'site', 'everyone') in ('everyone', 'leaders')
      and coalesce(chat_groups ->> 'department', 'everyone') in ('everyone', 'leaders')
      and coalesce(chat_groups ->> 'project', 'everyone') in ('everyone', 'leaders')
    );

comment on column public.organisations.chat_groups is
  'Slice 14.3: the kinds of group the app makes, and who writes in each. A kind that isn''t here is off. Changed only through set_company_chat_groups.';

revoke update (chat_groups) on table public.organisations from anon, authenticated;

create table private.chat_group_work (
  id bigint generated always as identity primary key,
  organisation_id uuid not null references public.organisations (id),
  asked_at timestamptz not null default clock_timestamp()
);
create index chat_group_work_organisation_idx on private.chat_group_work (organisation_id);
comment on table private.chat_group_work is
  'Slice 14.3: companies whose groups may have changed. No unique key, so two writers never wait for each other.';

create table private.chat_group_problems (
  -- No foreign key: the job would wait here for whoever holds the company's row.
  organisation_id uuid primary key,
  tries integer not null,
  code text not null,
  failed_at timestamptz not null default clock_timestamp(),
  next_try_at timestamptz not null
);
comment on table private.chat_group_problems is
  'Slice 14.3: companies whose groups couldn''t be brought up to date, tried again later and later, so one never holds up the others.';

revoke all on table private.chat_group_work, private.chat_group_problems from public, anon, authenticated, service_role;

create table public.chat_mutes (
  organisation_id uuid not null references public.organisations (id),
  conversation_id uuid not null,
  user_id uuid not null,
  muted_at timestamptz not null default clock_timestamp(),
  constraint chat_mutes_pkey primary key (conversation_id, user_id),
  constraint chat_mutes_conversation_fkey foreign key (organisation_id, conversation_id)
    references public.chat_conversations (organisation_id, id)
);
create index chat_mutes_user_idx on public.chat_mutes (user_id, organisation_id);
comment on table public.chat_mutes is
  'Slice 14.3: a chat this person muted for themselves. Nobody else in the chat is told.';

create trigger chat_mutes_no_truncate before truncate on public.chat_mutes
  for each statement execute function private.append_only_no_truncate();
alter table public.chat_mutes enable always trigger chat_mutes_no_truncate;

alter table public.chat_mutes enable row level security;
revoke all on table public.chat_mutes from anon, authenticated, service_role;
grant select on table public.chat_mutes to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 2. Who belongs in which group now
-- ---------------------------------------------------------------------------------------------

create type private.chat_place as (kind text, source_id uuid, user_id uuid, leads boolean);

-- Everyone's places, or one person's, or one group's. p_every: kinds that are off too (the owner's
-- preview). Only people who can use chat now. Nothing when the company has no chat.
--   team: a crew supervisor (someone on the phone app others report to) and those who report to them.
--   site: the people mapped to an active site or office today.
--   department: its people and those of the departments under it, and its head.
--   project: its manager, its members and the people mapped to it, until it is done or cancelled.
--   team, site and department also hold whoever those people report to directly.
-- leads: someone here reports to them, or they head the department or run the project.
create function private.chat_group_places(
  p_organisation_id uuid, p_user_id uuid default null, p_kind text default null,
  p_source_id uuid default null, p_every boolean default false
)
returns setof private.chat_place
language sql
stable
security definer
set search_path = ''
as $$
  with org as materialized (
    select o.chat_groups as kinds, o.billing_enabled, o.projects_enabled,
      private.org_today(o.id) as today
    from public.organisations o
    where o.id = p_organisation_id and (p_every or o.chat_groups <> '{}'::jsonb)
  ),
  who as materialized (
    select p.user_id, p.membership_id, p.worker_id
    from private.chat_people(p_organisation_id, case when p_user_id is not null then array[p_user_id] end) p
    where exists (select 1 from org)
  ),
  -- Everyone employed today, signed in or not; for one person, they and those who report to them.
  staff as materialized (
    select w.id, w.department_id, w.line_manager_worker_id, w.line_manager_membership_id
    from public.workers w cross join org
    where w.organisation_id = p_organisation_id and w.status = 'active' and w.start_date <= org.today
      and (w.end_date is null or w.end_date >= org.today)
      and (p_user_id is null
        or w.id in (select x.worker_id from who x)
        or w.line_manager_worker_id in (select x.worker_id from who x)
        or w.line_manager_membership_id in (select x.membership_id from who x))
  ),
  bosses as materialized (
    select s.id as staff_id, s.department_id, b.user_id
    from staff s
    join who b on b.worker_id = s.line_manager_worker_id
    -- Their own employment too, for a manager's login that outlives it.
    join staff e on e.id = b.worker_id
    union all
    select s.id, s.department_id, b.user_id
    from staff s join who b on b.membership_id = s.line_manager_membership_id
  ),
  mapped as materialized (
    select a.worker_id, a.site_id, a.project_id
    from public.worker_assignments a cross join org
    where a.organisation_id = p_organisation_id and a.worker_id in (select s.id from staff s)
      and a.effective_from <= org.today and (a.effective_to is null or a.effective_to >= org.today)
      and coalesce(p_kind, 'site') in ('site', 'project')
      and (p_source_id is null or a.site_id = p_source_id or a.project_id = p_source_id)
  ),
  -- A department and each one above it.
  above as materialized (
    with recursive up as (
      select d.id as department_id, d.id as source_id, d.parent_id
      from public.departments d
      where d.organisation_id = p_organisation_id and coalesce(p_kind, 'department') = 'department'
      union
      select u.department_id, d.id, d.parent_id
      from up u join public.departments d on d.organisation_id = p_organisation_id and d.id = u.parent_id
    )
    select up.department_id, up.source_id from up
  ),
  found as (
    select 'team' as kind, t.source_id, t.user_id, t.leads
    from (
      select s.line_manager_worker_id as source_id, w.user_id, false as leads
      from who w join staff s on s.id = w.worker_id
      union all
      select w.worker_id, w.user_id, true from who w
      union all
      select b.staff_id, b.user_id, true from bosses b
    ) t
    where coalesce(p_kind, 'team') = 'team' and (p_source_id is null or t.source_id = p_source_id)
      and exists (
        select 1 from public.workers c cross join org
        where c.organisation_id = p_organisation_id and c.id = t.source_id and c.status = 'active'
          and c.start_date <= org.today and (c.end_date is null or c.end_date >= org.today)
      )
      -- People who share a manager's login as their boss aren't a crew (as private.chat_reach).
      and not exists (
        select 1 from public.memberships m
        where m.organisation_id = p_organisation_id and m.worker_id = t.source_id and m.role <> 'worker'
      )
      and exists (
        select 1 from public.workers r cross join org
        where r.organisation_id = p_organisation_id and r.line_manager_worker_id = t.source_id
          and r.status = 'active' and r.start_date <= org.today
          and (r.end_date is null or r.end_date >= org.today)
      )
    union all
    select 'site', t.site_id, t.user_id, t.leads
    from (
      select m.site_id, w.user_id, false as leads from mapped m join who w on w.worker_id = m.worker_id
      union all
      select m.site_id, b.user_id, true from mapped m join bosses b on b.staff_id = m.worker_id
    ) t
    join public.sites s on s.organisation_id = p_organisation_id and s.id = t.site_id
    cross join org
    where coalesce(p_kind, 'site') = 'site' and s.status = 'active' and not s.is_placeholder
      and (s.kind = 'office' or org.billing_enabled)
    union all
    select 'department', t.source_id, t.user_id, t.leads
    from (
      select a.source_id, w.user_id, false as leads
      from who w join staff s on s.id = w.worker_id join above a on a.department_id = s.department_id
      union all
      select a.source_id, b.user_id, true from bosses b join above a on a.department_id = b.department_id
      union all
      select d.id, w.user_id, true
      from public.departments d
      join who w on w.worker_id = d.head_worker_id
      join staff e on e.id = w.worker_id
      where d.organisation_id = p_organisation_id
    ) t
    where coalesce(p_kind, 'department') = 'department'
    union all
    select 'project', t.project_id, t.user_id, t.leads
    from (
      select m.project_id, w.user_id, false as leads from mapped m join who w on w.worker_id = m.worker_id
      union all
      select m.project_id, w.user_id, false
      from public.project_members m join who w on w.membership_id = m.membership_id
      where m.organisation_id = p_organisation_id and m.removed_at is null
      union all
      select p.id, w.user_id, true
      from public.projects p join who w on w.membership_id = p.manager_membership_id
      where p.organisation_id = p_organisation_id
    ) t
    join public.projects p on p.organisation_id = p_organisation_id and p.id = t.project_id
    cross join org
    where coalesce(p_kind, 'project') = 'project' and org.projects_enabled
      and p.status not in ('done', 'cancelled')
  )
  select f.kind, f.source_id, f.user_id, bool_or(f.leads)
  from found f cross join org
  where (p_kind is null or f.kind = p_kind) and (p_source_id is null or f.source_id = p_source_id)
    and (p_every or org.kinds ? f.kind)
  group by f.kind, f.source_id, f.user_id
$$;

revoke all on function private.chat_group_places(uuid, uuid, text, uuid, boolean) from public, anon, authenticated;

-- The group's name today, from its record. Two active sites with one name also say whose each is to a
-- manager, and to anyone else only the state each is in.
create function private.chat_group_title(
  p_organisation_id uuid, p_kind text, p_source_id uuid, p_to_manager boolean default false
)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select case p_kind
    when 'team' then (
      select w.first_name || ' ' || w.last_name || '''s team' from public.workers w
      where w.organisation_id = p_organisation_id and w.id = p_source_id)
    when 'site' then (
      select s.name || case when exists (
          select 1 from public.sites o
          where o.organisation_id = p_organisation_id and o.id <> s.id and o.status = 'active'
            and lower(o.name) = lower(s.name)
        ) then coalesce(' (' || case when p_to_manager then c.name else s.state end || ')', '') else '' end
      from public.sites s
      left join public.clients c on c.organisation_id = s.organisation_id and c.id = s.client_id
      where s.organisation_id = p_organisation_id and s.id = p_source_id)
    when 'department' then (
      select d.name from public.departments d
      where d.organisation_id = p_organisation_id and d.id = p_source_id)
    when 'project' then (
      select p.name from public.projects p
      where p.organisation_id = p_organisation_id and p.id = p_source_id)
  end
$$;

revoke all on function private.chat_group_title(uuid, text, uuid, boolean) from public, anon, authenticated;

-- Everyone writes here, or only its managers and supervisors: the owner's choice, and always so above
-- the size of a group people make themselves.
create function private.chat_group_open(p_chat public.chat_conversations)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select o.chat_groups ->> p_chat.kind = 'everyone' from public.organisations o
    where o.id = p_chat.organisation_id
  ), false) and (
    select count(*) from public.chat_members c
    where c.conversation_id = p_chat.id and c.left_at is null
  ) <= private.chat_limit('group_people')
$$;

revoke all on function private.chat_group_open(public.chat_conversations) from public, anon, authenticated;

create function private.chat_leads(p_chat public.chat_conversations, p_uid uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from private.chat_group_places(p_chat.organisation_id, p_uid, p_chat.kind, p_chat.source_id) g
    where g.leads or exists (
      select 1 from private.chat_people(p_chat.organisation_id, array[p_uid]) p where p.is_manager
    )
  )
$$;

revoke all on function private.chat_leads(public.chat_conversations, uuid) from public, anon, authenticated;

-- A person's open stays that are still theirs: in a group the app made, only while they belong there.
create function private.chat_stays_now(p_organisation_id uuid, p_uid uuid)
returns setof public.chat_members
language sql
stable
security definer
set search_path = ''
as $$
  with mine as materialized (
    select g.kind, g.source_id from private.chat_group_places(p_organisation_id, p_uid) g
  )
  select s.*
  from public.chat_members s
  join public.chat_conversations c on c.id = s.conversation_id
  where s.user_id = p_uid and s.organisation_id = p_organisation_id and s.left_at is null
    and (c.source_id is null or (c.kind, c.source_id) in (select m.kind, m.source_id from mine m))
$$;

revoke all on function private.chat_stays_now(uuid, uuid) from public, anon, authenticated;

-- Who may read a message in this chat now: its open stays who can use chat, and in a group the app made
-- only those who belong in it. The one rule for a live signal here and a phone alert (14.5). It holds
-- the sender, and people who muted the chat: leaving those out is the alert's job.
create function private.chat_recipients(p_organisation_id uuid, p_conversation_id uuid)
returns setof uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_chat public.chat_conversations;
begin
  select c.* into v_chat from public.chat_conversations c
  where c.organisation_id = p_organisation_id and c.id = p_conversation_id;
  if v_chat.source_id is null then
    return query select p.user_id from private.chat_people(p_organisation_id, array(
      select s.user_id from public.chat_members s
      where s.conversation_id = p_conversation_id and s.organisation_id = p_organisation_id
        and s.left_at is null
    )) p;
  else
    -- Only people who can use chat have a place.
    return query select s.user_id
      from private.chat_group_places(p_organisation_id, null, v_chat.kind, v_chat.source_id) g
      join public.chat_members s
        on s.conversation_id = p_conversation_id and s.user_id = g.user_id and s.left_at is null;
  end if;
end;
$$;

revoke all on function private.chat_recipients(uuid, uuid) from public, anon, authenticated;

create or replace function private.my_chat_ids()
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  -- 14.3: and, in a group the app made, only while they belong there.
  select s.conversation_id
  from private.my_chat_org_ids() o
  cross join lateral private.chat_stays_now(o, (select private.session_uid())) s
$$;

create or replace function private.my_chat_ids_whole()
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  -- 14.3: as my_chat_ids.
  select s.conversation_id
  from private.my_chat_org_ids() o
  cross join lateral private.chat_stays_now(o, (select private.session_uid())) s
  where s.from_seq = 1
$$;

-- Those of the caller's groups that hold too many people to list, as chat_conversation says.
create function private.my_big_chat_ids()
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select c.conversation_id
  from public.chat_members c
  join public.chat_conversations v on v.id = c.conversation_id and v.source_id is not null
  where c.left_at is null and c.conversation_id in (select private.my_chat_ids())
  group by c.conversation_id
  having count(*) > private.chat_limit('group_people')
$$;

revoke all on function private.my_big_chat_ids() from public, anon;
grant execute on function private.my_big_chat_ids() to authenticated;

-- 14.0 gave every stay in a chat, and how far everyone who was ever in it read. Now only who is in it,
-- and not in a big one: when someone was moved is theirs and their managers' to know.
alter policy chat_members_select on public.chat_members
  using (
    conversation_id in (select private.my_chat_ids())
    and (
      user_id = (select private.session_uid())
      or (left_at is null and conversation_id not in (select private.my_big_chat_ids()))
    )
  );
alter policy chat_reads_select on public.chat_reads
  using (
    conversation_id in (select private.my_chat_ids())
    and (
      user_id = (select private.session_uid())
      or exists (
        select 1 from public.chat_members m
        where m.conversation_id = chat_reads.conversation_id and m.user_id = chat_reads.user_id
          and m.left_at is null
      )
    )
  );

create policy chat_mutes_select on public.chat_mutes for select to authenticated
  using (user_id = (select private.session_uid()) and conversation_id in (select private.my_chat_ids()));

-- ---------------------------------------------------------------------------------------------
-- 3. Bringing the groups up to date
-- ---------------------------------------------------------------------------------------------

create function private.chat_lock_groups(p_organisation_id uuid)
returns void
language sql
volatile
security definer
set search_path = ''
as $$
  select pg_advisory_xact_lock(hashtextextended('metalira:chat_groups:' || p_organisation_id::text, 0))
$$;

revoke all on function private.chat_lock_groups(uuid) from public, anon, authenticated;

-- Ends and starts stays in the groups the app made so they are p_want, for everyone or for one
-- person. The conversations are locked first, so a message being sent is before or after, never both.
-- Returns how many stays changed.
create function private.chat_settle_stays(
  p_organisation_id uuid, p_want private.chat_place[], p_user_id uuid default null
)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_out uuid[];
  v_in uuid[];
  v_changed jsonb;
begin
  -- The stays to end, and the groups to join.
  v_out := array(
    select s.id
    from public.chat_members s
    join public.chat_conversations c on c.id = s.conversation_id and c.source_id is not null
    where s.organisation_id = p_organisation_id and s.left_at is null
      and (p_user_id is null or s.user_id = p_user_id)
      and not exists (
        select 1 from unnest(p_want) w
        where w.kind = c.kind and w.source_id = c.source_id and w.user_id = s.user_id
      )
  );
  v_in := array(
    select distinct c.id
    from unnest(p_want) w
    join public.chat_conversations c
      on c.organisation_id = p_organisation_id and c.kind = w.kind and c.source_id = w.source_id
    where not exists (
      select 1 from public.chat_members s
      where s.conversation_id = c.id and s.user_id = w.user_id and s.left_at is null
    )
  );
  if cardinality(v_out) = 0 and cardinality(v_in) = 0 then
    return 0;
  end if;
  -- The company's row before its chats, as a send and the owner's switch meet it: the new stays look at
  -- it, and one waiting there while holding a chat could wait for someone who waits for that chat.
  perform 1 from public.organisations o where o.id = p_organisation_id for key share;
  perform 1 from public.chat_conversations c
  where c.id = any (v_in) or c.id in (select s.conversation_id from public.chat_members s where s.id = any (v_out))
  order by c.id
  for no key update;

  with ended as (
    update public.chat_members s set left_at = greatest(clock_timestamp(), s.joined_at)
    where s.id = any (v_out) and s.left_at is null
    returning s.conversation_id, s.user_id
  ),
  started as (
    insert into public.chat_members (organisation_id, conversation_id, user_id, from_seq)
    select p_organisation_id, c.id, w.user_id, c.last_seq + 1
    from unnest(p_want) w
    join public.chat_conversations c
      on c.organisation_id = p_organisation_id and c.kind = w.kind and c.source_id = w.source_id
    where c.id = any (v_in)
    on conflict (conversation_id, user_id) where left_at is null do nothing
    returning conversation_id, user_id
  )
  select jsonb_agg(jsonb_build_array(x.conversation_id, x.user_id)) into v_changed
  from (select * from ended union all select * from started) x;

  -- Only to those who joined or left: the others see it when they next open the group's people.
  perform realtime.send(jsonb_build_object('conversation_id', x ->> 0), 'chat', 'chat:' || (x ->> 1), true)
  from jsonb_array_elements(coalesce(v_changed, '[]'::jsonb)) x
  where (x ->> 1)::uuid in (select p.user_id from private.chat_people(p_organisation_id) p);
  return coalesce(jsonb_array_length(v_changed), 0);
end;
$$;

revoke all on function private.chat_settle_stays(uuid, private.chat_place[], uuid) from public, anon, authenticated;

-- One company's groups as they should be now. A company with no chat now is left as it is: nobody
-- writes, so nobody misses anything.
create function private.chat_sync_groups(p_organisation_id uuid)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_want private.chat_place[];
begin
  perform private.chat_lock_groups(p_organisation_id);
  if coalesce(private.chat_company_state(p_organisation_id), 'off') not in ('on', 'read_only') then
    return 0;
  end if;
  v_want := array(select g from private.chat_group_places(p_organisation_id) g);
  -- A group begins once it has 2 people, at the foot of their lists until someone writes.
  insert into public.chat_conversations (organisation_id, kind, source_id, active_at)
  select p_organisation_id, w.kind, w.source_id, '2000-01-01'
  from unnest(v_want) w
  group by w.kind, w.source_id having count(*) >= 2
  on conflict (organisation_id, kind, source_id) where source_id is not null do nothing;
  return private.chat_settle_stays(p_organisation_id, v_want);
end;
$$;

revoke all on function private.chat_sync_groups(uuid) from public, anon, authenticated;

-- The caller's own places, when they open their chats before the job has run. Only when something is
-- different, and never waiting for the job.
create function private.chat_settle_mine(p_organisation_id uuid, p_uid uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_want private.chat_place[];
begin
  if not exists (select 1 from public.organisations o
    where o.id = p_organisation_id and o.chat_groups <> '{}'::jsonb) then
    return;
  end if;
  -- Read holding the lock: what was read before it could be older than the job's last answer.
  if pg_try_advisory_xact_lock(hashtextextended('metalira:chat_groups:' || p_organisation_id::text, 0)) then
    v_want := array(select g from private.chat_group_places(p_organisation_id, p_uid) g);
    perform private.chat_settle_stays(p_organisation_id, v_want, p_uid);
  end if;
end;
$$;

revoke all on function private.chat_settle_mine(uuid, uuid) from public, anon, authenticated;

-- Something that decides a group changed. One row a transaction and company, and only where groups are
-- on: an import of 500 people adds one.
create function private.chat_groups_changed()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_org uuid;
begin
  if tg_table_name = 'organisations' then
    v_org := new.id;
  elsif tg_op = 'DELETE' then
    v_org := old.organisation_id;
  else
    v_org := new.organisation_id;
  end if;
  if current_setting('metalira.chat_groups_asked', true) = v_org::text then
    return null;
  end if;
  perform set_config('metalira.chat_groups_asked', v_org::text, true);
  insert into private.chat_group_work (organisation_id)
  select o.id from public.organisations o
  where o.id = v_org and o.chat_groups <> '{}'::jsonb and o.chat_mode <> 'off';
  return null;
end;
$$;

revoke all on function private.chat_groups_changed() from public, anon, authenticated;

create trigger workers_chat_groups_insert after insert on public.workers
  for each row execute function private.chat_groups_changed();
create trigger workers_chat_groups_update after update on public.workers
  for each row when (
    old.department_id is distinct from new.department_id
    or old.line_manager_worker_id is distinct from new.line_manager_worker_id
    or old.line_manager_membership_id is distinct from new.line_manager_membership_id
    or old.status is distinct from new.status or old.start_date is distinct from new.start_date
    or old.end_date is distinct from new.end_date
  )
  execute function private.chat_groups_changed();
create trigger memberships_chat_groups_insert after insert on public.memberships
  for each row execute function private.chat_groups_changed();
create trigger memberships_chat_groups_update after update on public.memberships
  for each row when (
    old.role is distinct from new.role or old.packs is distinct from new.packs
    or old.worker_id is distinct from new.worker_id
  )
  execute function private.chat_groups_changed();
create trigger memberships_chat_groups_delete after delete on public.memberships
  for each row when (not private.deleting_company_row(old.organisation_id))
  execute function private.chat_groups_changed();
create trigger worker_assignments_chat_groups after insert or update on public.worker_assignments
  for each row execute function private.chat_groups_changed();
create trigger worker_assignments_chat_groups_delete after delete on public.worker_assignments
  for each row when (not private.deleting_company_row(old.organisation_id))
  execute function private.chat_groups_changed();
create trigger departments_chat_groups after update on public.departments
  for each row when (
    old.parent_id is distinct from new.parent_id or old.head_worker_id is distinct from new.head_worker_id
  )
  execute function private.chat_groups_changed();
create trigger departments_chat_groups_insert after insert on public.departments
  for each row execute function private.chat_groups_changed();
create trigger departments_chat_groups_delete after delete on public.departments
  for each row when (not private.deleting_company_row(old.organisation_id))
  execute function private.chat_groups_changed();
create trigger sites_chat_groups after update on public.sites
  for each row when (old.status is distinct from new.status or old.kind is distinct from new.kind)
  execute function private.chat_groups_changed();
create trigger projects_chat_groups_insert after insert on public.projects
  for each row execute function private.chat_groups_changed();
create trigger projects_chat_groups after update on public.projects
  for each row when (
    old.status is distinct from new.status
    or old.manager_membership_id is distinct from new.manager_membership_id
  )
  execute function private.chat_groups_changed();
create trigger project_members_chat_groups after insert or update on public.project_members
  for each row execute function private.chat_groups_changed();
create trigger organisations_chat_groups after update on public.organisations
  for each row when (
    old.billing_enabled is distinct from new.billing_enabled
    or old.projects_enabled is distinct from new.projects_enabled
  )
  execute function private.chat_groups_changed();

-- The job: the companies that have waited longest, 20 a run, starting none after 10 seconds. Each has its own
-- transaction, so nothing one company holds waits for another (a procedure that commits: it can't be
-- a definer or have settings of its own, so nobody but the job's owner may call it, and every name in
-- it is written out). The try is saved first, with when to try again (2 minutes, then longer, up to
-- an hour), so a company that is refused, or is cut off at its 30 seconds and the job with it, is out of
-- the way of the others at the next run. Nothing waiting costs one look at an empty table.
create procedure private.chat_catch_up_groups(p_companies integer default 20)
language plpgsql
as $$
declare
  v_org uuid;
  v_failed text;
  v_begun timestamptz := pg_catalog.clock_timestamp();
begin
  for v_turn in 1..p_companies loop
    exit when pg_catalog.clock_timestamp() - v_begun > interval '10 seconds';
    v_org := null;
    -- A company with no chat for now (paused, on hold, its plan) keeps its row until it has.
    select w.organisation_id into v_org
    from (
      select q.organisation_id, min(q.asked_at) as asked_at
      from private.chat_group_work q group by q.organisation_id
    ) w
    left join private.chat_group_problems p on p.organisation_id = w.organisation_id
    where (p.next_try_at is null or p.next_try_at <= pg_catalog.clock_timestamp())
      and private.chat_company_state(w.organisation_id) in ('on', 'read_only')
    order by w.asked_at
    limit 1;
    exit when v_org is null;

    insert into private.chat_group_problems as p (organisation_id, tries, code, next_try_at)
    values (v_org, 1, 'running', pg_catalog.clock_timestamp() + interval '2 minutes')
    on conflict (organisation_id) do update
    set tries = p.tries + 1, code = excluded.code, failed_at = pg_catalog.clock_timestamp(),
      next_try_at = pg_catalog.clock_timestamp()
        + pg_catalog.make_interval(mins => least(60, 2 ^ least(p.tries + 1, 6))::integer);
    commit;

    perform pg_catalog.set_config('lock_timeout', '2s', true);
    -- Counted from here for this transaction alone; statement_timeout would count the whole job.
    perform pg_catalog.set_config('transaction_timeout', '30s', true);
    v_failed := null;
    begin
      -- First, so a change saved from here on asks again.
      delete from private.chat_group_work w where w.organisation_id = v_org;
      perform private.chat_sync_groups(v_org);
      delete from private.chat_group_problems p where p.organisation_id = v_org;
    exception when query_canceled or others then
      v_failed := sqlstate;
    end;
    if v_failed is not null then
      update private.chat_group_problems p set code = v_failed where p.organisation_id = v_org;
    end if;
    commit;
  end loop;
end;
$$;

revoke all on procedure private.chat_catch_up_groups(integer) from public, anon, authenticated, service_role;

create function private.chat_ask_all_groups()
returns void
language sql
volatile
security definer
set search_path = ''
as $$
  -- One row a company is enough, and a company whose chat is paused only gathers them. The newest is
  -- kept: the job may be taking the older ones at this moment.
  delete from private.chat_group_work w
  where exists (
    select 1 from private.chat_group_work n where n.organisation_id = w.organisation_id and n.id > w.id);
  delete from private.chat_group_problems p
  where not exists (select 1 from public.organisations o where o.id = p.organisation_id);
  insert into private.chat_group_work (organisation_id)
  select o.id from public.organisations o
  where o.chat_groups <> '{}'::jsonb and o.chat_mode <> 'off'
    and not exists (select 1 from private.chat_group_work w where w.organisation_id = o.id)
$$;

revoke all on function private.chat_ask_all_groups() from public, anon, authenticated;

-- The only statement: a procedure can't commit beside another.
select cron.schedule('chat-groups', '* * * * *', $$call private.chat_catch_up_groups()$$);
select cron.schedule('chat-groups-hourly', '3 * * * *', $$select private.chat_ask_all_groups()$$);
-- pg_cron keeps a row for every run of every job for ever. Those that failed stay 90 days.
select cron.schedule('prune-job-history', '27 3 * * *',
  $$delete from cron.job_run_details where start_time < now() - interval '90 days'
    or (status = 'succeeded' and start_time < now() - interval '3 days')$$);

-- For the admin portal's system page: counts, no company's name.
create function private.platform_admin_chat_groups_health()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.platform_admin_assert('read');
  return jsonb_build_object(
    'waiting', (select count(distinct w.organisation_id) from private.chat_group_work w
      where private.chat_company_state(w.organisation_id) in ('on', 'read_only')),
    'oldest_at', (select min(w.asked_at) from private.chat_group_work w
      where private.chat_company_state(w.organisation_id) in ('on', 'read_only')),
    -- 'running' for long is one the job was cut off in.
    'stuck', (select count(*) from private.chat_group_problems p
      where (p.code <> 'running' or p.failed_at < clock_timestamp() - interval '1 minute')
        and exists (select 1 from public.organisations o where o.id = p.organisation_id))
  );
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 4. The owner's switch, and muting
-- ---------------------------------------------------------------------------------------------

create function private.chat_assert_group_owner(p_organisation_id uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if private.from_lira_card()
    or coalesce(current_setting('metalira.audit_channel', true), '') = 'lira' then
    raise exception 'Team chat is switched in Settings, not through Lira.' using errcode = 'MLCH0';
  end if;
  if private.session_uid() is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner']) then
    raise exception 'Only an owner can switch team chat.' using errcode = '42501';
  end if;
  perform private.assert_area_visible(p_organisation_id, 'settings');
end;
$$;

revoke all on function private.chat_assert_group_owner(uuid) from public, anon, authenticated;

-- p_groups: the kinds to have on, each 'everyone' or 'leaders'. A kind turned off ends its stays: turned
-- on again, its people read from then on.
create function private.set_company_chat_groups(p_organisation_id uuid, p_groups jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_old jsonb;
begin
  perform private.chat_assert_group_owner(p_organisation_id);
  if p_groups is null or jsonb_typeof(p_groups) <> 'object'
    or p_groups - array['team', 'site', 'department', 'project'] <> '{}'::jsonb
    or exists (select 1 from jsonb_each(p_groups) e where e.value not in ('"everyone"', '"leaders"')) then
    raise exception 'Choose who writes in each kind of group, or turn it off.' using errcode = '22023';
  end if;
  -- The groups' lock before the company's row, as everywhere.
  perform private.chat_lock_groups(p_organisation_id);
  select o.chat_groups into v_old from public.organisations o where o.id = p_organisation_id for no key update;
  perform private.feature_kill_refuse(p_organisation_id, 'chat');
  case private.chat_company_state(p_organisation_id)
    when 'off' then
      raise exception 'Team chat is off for you.' using errcode = 'MLCH1';
    when 'plan' then
      raise exception 'Team chat isn''t on the Services plan.' using errcode = 'MLCH2';
    when 'held' then
      raise exception 'Paused by Metalira support. The company''s owner has been emailed.' using errcode = 'MLSU1';
    else null;
  end case;
  if v_old = p_groups then
    return jsonb_build_object('changed', false);
  end if;
  update public.organisations o set chat_groups = p_groups where o.id = p_organisation_id;
  perform private.chat_sync_groups(p_organisation_id);
  perform private.log_audit_impl(
    p_organisation_id, 'company.chat_groups_changed', 'organisations', p_organisation_id,
    jsonb_build_object('chat_groups', v_old), jsonb_build_object('chat_groups', p_groups), null);
  return jsonb_build_object('changed', true);
end;
$$;

-- What each kind holds now, on or off: how many groups, people and the biggest. No names.
create function private.chat_groups_preview(p_organisation_id uuid)
returns table (kind text, groups bigint, people bigint, biggest bigint, over_limit bigint)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
begin
  perform private.chat_assert_group_owner(p_organisation_id);
  return query
    with sized as (
      select g.kind, g.source_id, count(*) as n, array_agg(g.user_id) as users
      from private.chat_group_places(p_organisation_id, null, null, null, true) g
      group by g.kind, g.source_id having count(*) >= 2
    )
    select k.kind, count(s.source_id),
      (select count(distinct u) from sized x, unnest(x.users) u where x.kind = k.kind),
      coalesce(max(s.n), 0), count(*) filter (where s.n > private.chat_limit('group_people'))
    from unnest(array['team', 'site', 'department', 'project']) with ordinality k(kind, n)
    left join sized s on s.kind = k.kind
    group by k.kind, k.n order by k.n;
end;
$$;

create function private.chat_set_muted(p_organisation_id uuid, p_conversation_id uuid, p_muted boolean)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.chat_caller(p_organisation_id, false);
begin
  perform private.chat_stay(p_organisation_id, p_conversation_id, v_uid);
  if p_muted then
    insert into public.chat_mutes (organisation_id, conversation_id, user_id)
    values (p_organisation_id, p_conversation_id, v_uid)
    on conflict do nothing;
  else
    delete from public.chat_mutes m where m.conversation_id = p_conversation_id and m.user_id = v_uid;
  end if;
  return coalesce(p_muted, false);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 5. 14.0's functions, with the lines marked 14.3
-- ---------------------------------------------------------------------------------------------

create or replace function private.set_company_chat(p_organisation_id uuid, p_mode text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_old text;
  v_out uuid[] := '{}';
begin
  if private.from_lira_card()
    or coalesce(current_setting('metalira.audit_channel', true), '') = 'lira' then
    raise exception 'Team chat is switched in Settings, not through Lira.' using errcode = 'MLCH0';
  end if;
  if private.session_uid() is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner']) then
    raise exception 'Only an owner can switch team chat.' using errcode = '42501';
  end if;
  perform private.assert_area_visible(p_organisation_id, 'settings');
  if p_mode is null or p_mode not in ('off', 'managers', 'everyone') then
    raise exception 'Choose off, managers only or everyone.' using errcode = '22023';
  end if;
  -- 14.3: the groups' lock first, and "no key": a message being saved looks at this row while it holds
  -- its chat, which the groups below may want.
  perform private.chat_lock_groups(p_organisation_id);
  select o.chat_mode into v_old from public.organisations o where o.id = p_organisation_id for no key update;
  if v_old = p_mode then
    return jsonb_build_object('mode', p_mode, 'changed', false);
  end if;
  update public.organisations o set chat_mode = p_mode where o.id = p_organisation_id;
  if p_mode <> 'off' then
    -- Checked on the row as it now is: a refusal undoes the change.
    perform private.feature_kill_refuse(p_organisation_id, 'chat');
    if private.chat_company_state(p_organisation_id) = 'plan' then
      raise exception 'Team chat isn''t on the Services plan.' using errcode = 'MLCH2';
    end if;
  end if;
  -- Managers write on without them, so a worker's group stays end. On the way out too, for one added
  -- at the moment of the switch. Off ends none.
  if 'managers' in (v_old, p_mode) then
    v_out := array(select s.user_id from private.chat_worker_stays(p_organisation_id) s);
    perform private.chat_end_stays(p_organisation_id, v_out);
  end if;
  -- 14.3: the groups the app makes follow who can use chat now.
  perform private.chat_sync_groups(p_organisation_id);
  perform private.log_audit_impl(
    p_organisation_id, 'company.chat_changed', 'organisations', p_organisation_id,
    jsonb_build_object('chat_mode', v_old), jsonb_build_object('chat_mode', p_mode), null);
  return jsonb_build_object('mode', p_mode, 'changed', true, 'people_out', cardinality(v_out));
end;
$$;

create or replace function private.chat_signal(
  p_organisation_id uuid, p_conversation_id uuid, p_also uuid[] default '{}'
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  perform realtime.send(
    jsonb_build_object('conversation_id', p_conversation_id), 'chat', 'chat:' || p.user_id::text, true)
  -- 14.3: private.chat_recipients decides.
  from (
    select r as user_id from private.chat_recipients(p_organisation_id, p_conversation_id) r
    union
    select a.user_id from private.chat_people(p_organisation_id, p_also) a
  ) p;
end;
$$;

create or replace function private.chat_stay(p_organisation_id uuid, p_conversation_id uuid, p_uid uuid)
returns public.chat_members
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_stay public.chat_members;
begin
  select c.* into v_stay from public.chat_members c
  where c.organisation_id = p_organisation_id and c.conversation_id = p_conversation_id
    and c.user_id = p_uid and c.left_at is null;
  if not found
    -- 14.3: in a group the app made, only while they belong there.
    or exists (
      select 1 from public.chat_conversations v
      where v.id = p_conversation_id and v.source_id is not null and not exists (
        select 1 from private.chat_group_places(p_organisation_id, p_uid, v.kind, v.source_id))
    ) then
    raise exception 'That chat isn''t there for you.' using errcode = 'MLCH4';
  end if;
  return v_stay;
end;
$$;

create or replace function private.chat_assert_open(p_chat public.chat_conversations)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_chat.kind = 'direct'
    and not private.chat_pair_open(p_chat.organisation_id, p_chat.user_low, p_chat.user_high) then
    raise exception 'You can read this chat, not send in it.' using errcode = 'MLCHF';
  end if;
  if p_chat.kind = 'group' and private.chat_group_managers(p_chat.organisation_id, p_chat.id) = 0 then
    raise exception 'This group has no manager now, so it can only be read.' using errcode = 'MLCHI';
  end if;
  -- 14.3
  if p_chat.source_id is not null and not private.chat_group_open(p_chat)
    and not private.chat_leads(p_chat, private.session_uid()) then
    raise exception 'Only managers and supervisors write in this group.' using errcode = 'MLCHJ';
  end if;
end;
$$;

create or replace function private.chat_own_message(p_organisation_id uuid, p_message_id uuid, p_uid uuid)
returns public.chat_messages
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_msg public.chat_messages;
begin
  select m.* into v_msg from public.chat_messages m
  where m.organisation_id = p_organisation_id and m.id = p_message_id and m.sender_user_id = p_uid
    and exists (
      select 1 from public.chat_members c
      where c.conversation_id = m.conversation_id and c.user_id = p_uid and c.left_at is null
        and c.from_seq <= m.seq
    )
  for update;
  if not found then
    raise exception 'That message isn''t there for you to change.' using errcode = 'MLCH4';
  end if;
  -- 14.3: a group the app made, left a moment ago.
  perform private.chat_stay(p_organisation_id, v_msg.conversation_id, p_uid);
  return v_msg;
end;
$$;

-- 14.3: one more column, so made again. Volatile: it first settles the caller's own groups.
drop function public.chat_list(uuid, timestamptz, uuid, integer);
drop function private.chat_list(uuid, timestamptz, uuid, integer);
create function private.chat_list(
  p_organisation_id uuid, p_before_at timestamptz, p_before_id uuid, p_limit integer
)
returns table (
  conversation_id uuid, kind text, title text, other_user_id uuid, active_at timestamptz,
  last_seq bigint, unread bigint, last_sender_id uuid, last_sender_name text, last_body text,
  last_removed boolean, muted boolean
)
language plpgsql
volatile
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_uid uuid := private.chat_caller(p_organisation_id, false);
  v_manager boolean; -- 14.3
begin
  perform private.chat_settle_mine(p_organisation_id, v_uid); -- 14.3
  select p.is_manager into v_manager from private.chat_people(p_organisation_id, array[v_uid]) p; -- 14.3
  return query
    with page as materialized (
      select c.id, c.kind, c.title, c.source_id, c.active_at, c.last_seq, s.from_seq,
        case when c.kind = 'direct' then case when c.user_low = v_uid then c.user_high else c.user_low end end
          as other_id
      from private.chat_stays_now(p_organisation_id, v_uid) s -- 14.3
      join public.chat_conversations c on c.id = s.conversation_id
      where (c.kind <> 'direct' or c.last_seq > 0 or c.created_by = v_uid)
        and (p_before_id is null or (c.active_at, c.id) < (p_before_at, p_before_id))
      order by c.active_at desc, c.id desc
      limit least(greatest(coalesce(p_limit, 30), 1), 100)
    ),
    shown as materialized (
      select g.*, m.sender_user_id, left(m.body, 140) as body, m.removed_at,
        greatest(0, g.last_seq - greatest(coalesce(r.read_seq, 0), g.from_seq - 1)) as unread
      from page g
      left join public.chat_messages m
        on m.conversation_id = g.id and m.seq = g.last_seq and g.last_seq >= g.from_seq
      left join public.chat_reads r on r.conversation_id = g.id and r.user_id = v_uid
    ),
    names as materialized (
      select n.user_id, n.name from private.chat_names(p_organisation_id, array(
        select x.other_id from shown x union select x.sender_user_id from shown x)) n
    )
    select x.id, x.kind, coalesce(x.title, o.name, private.chat_group_title(p_organisation_id, x.kind, x.source_id, v_manager)), x.other_id, x.active_at, x.last_seq, x.unread,
      x.sender_user_id, w.name, x.body, x.removed_at is not null,
      exists (select 1 from public.chat_mutes q where q.conversation_id = x.id and q.user_id = v_uid) -- 14.3
    from shown x
    left join names o on o.user_id = x.other_id
    left join names w on w.user_id = x.sender_user_id
    order by x.active_at desc, x.id desc;
end;
$$;

create or replace function private.chat_conversation(p_organisation_id uuid, p_conversation_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.chat_caller(p_organisation_id, false);
  v_stay public.chat_members := private.chat_stay(p_organisation_id, p_conversation_id, v_uid);
  v_chat public.chat_conversations;
  v_users uuid[];
  v_on boolean := private.chat_company_state(p_organisation_id) = 'on';
  v_manager boolean;
  v_closed text;
  v_count integer;
  v_places private.chat_place[]; -- 14.3
begin
  select c.* into v_chat from public.chat_conversations c where c.id = p_conversation_id;
  v_users := array(select m.user_id from public.chat_members m
    where m.conversation_id = p_conversation_id and m.left_at is null);
  -- 14.3: the people who belong in it now. A big one lists those who write in it, and oneself.
  if v_chat.source_id is not null then
    v_places := array(select g from private.chat_group_places(
      p_organisation_id, null, v_chat.kind, v_chat.source_id) g where g.user_id = any (v_users));
    v_users := array(select g.user_id from unnest(v_places) g);
  end if;
  v_count := cardinality(v_users);
  if v_chat.source_id is not null and v_count > private.chat_limit('group_people') then
    v_users := array(select g.user_id from unnest(v_places) g where g.leads or g.user_id = v_uid)
      || array(select p.user_id from private.chat_people(p_organisation_id, v_users) p where p.is_manager);
  end if;
  select p.is_manager into v_manager from private.chat_people(p_organisation_id, array[v_uid]) p;
  v_closed := case
    when v_chat.kind = 'direct'
      and not private.chat_pair_open(p_organisation_id, v_chat.user_low, v_chat.user_high) then 'pair'
    when v_chat.kind = 'group'
      and private.chat_group_managers(p_organisation_id, p_conversation_id) = 0 then 'no_manager'
    -- 14.3
    when v_chat.source_id is not null and not private.chat_group_open(v_chat)
      and not private.chat_leads(v_chat, v_uid) then 'leaders' end;
  return jsonb_build_object(
    'id', v_chat.id, 'kind', v_chat.kind, 'title',
      coalesce(v_chat.title, private.chat_group_title(
        p_organisation_id, v_chat.kind, v_chat.source_id, v_manager)),
    -- 14.3
    'people_count', v_count, 'muted', exists (
      select 1 from public.chat_mutes q where q.conversation_id = v_chat.id and q.user_id = v_uid),
    'last_seq', v_chat.last_seq,
    'from_seq', v_stay.from_seq,
    'can_send', v_on and v_closed is null,
    -- Why nobody can send in this chat, the company's switch aside: pair, no_manager or leaders.
    'closed', v_closed,
    'last_manager', v_chat.kind = 'group'
      and private.chat_last_manager(p_organisation_id, p_conversation_id, v_uid),
    'can_manage', v_on and v_manager and v_chat.kind = 'group',
    'people', (
      select jsonb_agg(jsonb_build_object(
        'user_id', n.user_id, 'name', n.name, 
        -- 14.3: workers may share one with people they can't message, so names only.
        'job_title', case when v_chat.source_id is null or v_manager then p.job_title end,
        'leads', coalesce((select g.leads from unnest(v_places) g where g.user_id = n.user_id), false),
        'is_manager', coalesce(p.is_manager, false), 'active', p.user_id is not null,
        'read_seq', coalesce(r.read_seq, 0)) order by n.name, n.user_id)
      from private.chat_names(p_organisation_id, v_users) n
      left join private.chat_people(p_organisation_id, v_users) p on p.user_id = n.user_id
      left join public.chat_reads r on r.conversation_id = v_chat.id and r.user_id = n.user_id
    )
  );
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 6. Public wrappers
-- ---------------------------------------------------------------------------------------------

create function public.set_company_chat_groups(p_organisation_id uuid, p_groups jsonb)
returns jsonb language sql volatile security invoker set search_path = ''
as $$ select private.set_company_chat_groups(p_organisation_id, p_groups) $$;

create function public.chat_groups_preview(p_organisation_id uuid)
returns table (kind text, groups bigint, people bigint, biggest bigint, over_limit bigint)
language sql stable security invoker set search_path = ''
as $$ select * from private.chat_groups_preview(p_organisation_id) $$;

create function public.chat_set_muted(p_organisation_id uuid, p_conversation_id uuid, p_muted boolean)
returns boolean language sql volatile security invoker set search_path = ''
as $$ select private.chat_set_muted(p_organisation_id, p_conversation_id, p_muted) $$;

create function public.platform_admin_chat_groups_health()
returns jsonb language sql stable security invoker set search_path = ''
as $$ select private.platform_admin_chat_groups_health() $$;

create function public.chat_list(
  p_organisation_id uuid, p_before_at timestamptz default null, p_before_id uuid default null,
  p_limit integer default 30
)
returns table (
  conversation_id uuid, kind text, title text, other_user_id uuid, active_at timestamptz,
  last_seq bigint, unread bigint, last_sender_id uuid, last_sender_name text, last_body text,
  last_removed boolean, muted boolean
)
language sql volatile security invoker set search_path = ''
as $$ select * from private.chat_list(p_organisation_id, p_before_at, p_before_id, p_limit) $$;

do $$
declare
  v_fn regprocedure;
begin
  for v_fn in
    select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('public', 'private') and p.proname in (
      'set_company_chat_groups', 'chat_groups_preview', 'chat_set_muted', 'chat_list',
      'platform_admin_chat_groups_health')
  loop
    execute format('revoke all on function %s from public, anon, service_role', v_fn);
    execute format('grant execute on function %s to authenticated', v_fn);
  end loop;
end;
$$;
