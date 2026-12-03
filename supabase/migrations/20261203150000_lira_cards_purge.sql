-- Lira stage 2, slice L2.2 (security review L2): Lira's cards are kept one day. Issuing a card
-- already deletes the company's older cards; this daily job also clears cards of companies that
-- stopped asking. Card rows are bookkeeping, not records: the change a card made is in
-- audit_log (channel `lira`), which is never purged here.

create function private.purge_lira_cards()
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  delete from private.lira_cards c where c.created_at < now() - interval '1 day';
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

revoke all on function private.purge_lira_cards() from public, anon, authenticated;

select cron.schedule('purge-lira-cards', '17 4 * * *', $$select private.purge_lira_cards()$$);
