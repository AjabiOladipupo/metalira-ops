-- Slice ID.2: printing ID cards (docs/ID_CARDS.md "Printing"). No new table: a download is an audit
-- row, and its limit is counted beside the public check's tries.
--
-- private.id_card_download_allowed(organisation): the makers only (owner, super admin, HR showing
-- People), never through Lira, while cards are on; at most 60 files an hour a person. One file holds
-- at most 90 cards.

alter table private.id_card_tries drop constraint id_card_tries_key;
alter table private.id_card_tries add constraint id_card_tries_key
  check (key ~ '^(view|miss|card|print):[0-9a-f-]{32,64}$');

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
