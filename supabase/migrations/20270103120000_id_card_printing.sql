-- Slice ID.2: printing ID cards (docs/ID_CARDS.md "Printing"). No new table: a download is an audit
-- row, and its limit is counted beside the public check's tries.
--
-- private.id_card_download_allowed(organisation): the makers only (owner, super admin, HR showing
-- People), never through Lira, while cards are on; at most 60 files an hour a person. One file holds
-- at most 90 cards. The counted rows go after a day, here and in ID.1's daily job, which empties the
-- same table.
--
-- private.id_cards_printed(organisation, cards): when each card was last downloaded to print, from
-- those audit rows, for whoever may read the cards (owner, super admin, admin, HR showing People).

alter table private.id_card_tries drop constraint id_card_tries_key;
alter table private.id_card_tries add constraint id_card_tries_key
  check (key ~ '^(miss:[0-9a-f]{64}|print:[0-9a-f-]{36})$');

create function private.id_card_download_allowed(p_organisation_id uuid)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_key text;
begin
  perform private.assert_id_card_maker(p_organisation_id);
  if not private.id_cards_on(p_organisation_id) then
    raise exception 'ID cards are off for this company.' using errcode = 'MLID2';
  end if;
  delete from private.id_card_tries t where t.at < now() - interval '1 day';
  v_key := 'print:' || auth.uid()::text;
  perform pg_advisory_xact_lock(hashtextextended('id_card_tries:' || v_key, 0));
  if (select count(*) from private.id_card_tries t
      where t.key = v_key and t.at > now() - interval '1 hour') >= 60 then
    return false;
  end if;
  insert into private.id_card_tries (key) values (v_key);
  return true;
end;
$$;
revoke all on function private.id_card_download_allowed(uuid) from public, anon, service_role;
grant execute on function private.id_card_download_allowed(uuid) to authenticated;

create function public.id_card_download_allowed(p_organisation_id uuid)
returns boolean
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.id_card_download_allowed(p_organisation_id)
$$;
revoke all on function public.id_card_download_allowed(uuid) from public, anon, service_role;
grant execute on function public.id_card_download_allowed(uuid) to authenticated;

create function private.id_cards_printed(p_organisation_id uuid, p_card_ids uuid[])
returns table (card_id uuid, printed_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
  select c.id, max(a.at)
  from public.audit_log a
  cross join lateral jsonb_array_elements_text(
    case when jsonb_typeof(a.after -> 'card_ids') = 'array' then a.after -> 'card_ids'
      else '[]'::jsonb end) as printed (id)
  join public.id_cards c on c.organisation_id = a.organisation_id and c.id::text = printed.id
  where a.organisation_id = p_organisation_id
    and p_organisation_id in (select private.role_org_ids(array['owner', 'admin', 'hr']))
    and p_organisation_id not in (select private.hidden_all_area_org_ids(array['people']))
    and a.entity = 'id_cards' and a.action = 'people.id_cards_downloaded'
    and c.id = any (p_card_ids)
  group by c.id
$$;
revoke all on function private.id_cards_printed(uuid, uuid[]) from public, anon, service_role;
grant execute on function private.id_cards_printed(uuid, uuid[]) to authenticated;

create function public.id_cards_printed(p_organisation_id uuid, p_card_ids uuid[])
returns table (card_id uuid, printed_at timestamptz)
language sql
stable
security invoker
set search_path = ''
as $$
  select * from private.id_cards_printed(p_organisation_id, p_card_ids)
$$;
revoke all on function public.id_cards_printed(uuid, uuid[]) from public, anon, service_role;
grant execute on function public.id_cards_printed(uuid, uuid[]) to authenticated;
