-- Slice 4.1b: the manager inbox lists what waits oldest first, so a shift request carries when it
-- was asked. Nothing else changes: the same function, one more key, read by the same definers.
create or replace function private.shift_swap_claim_json(p_claim public.shift_claims)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object('id', p_claim.id, 'status', p_claim.status, 'reason', p_claim.reason,
    'worker_name', private.shift_worker_name(p_claim.worker_id),
    'created_at', p_claim.created_at,
    'swap', case when p_claim.swap_assignment_id is not null
      then private.shift_swap_assignment(p_claim.swap_assignment_id) end)
$$;
