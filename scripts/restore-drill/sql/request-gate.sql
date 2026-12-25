-- Slice 4.3c: the check before every Data API request (branch managers) is a role setting, which
-- a dump does not carry. Without it a limit does not hold, so the copy gets it here.
do $$
begin
  if to_regprocedure('public.request_gate()') is not null then
    alter role authenticator set pgrst.db_pre_request = 'public.request_gate';
  end if;
end $$;
notify pgrst, 'reload config';
