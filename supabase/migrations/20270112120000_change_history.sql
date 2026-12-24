-- Slice 2.6b: Change history (docs/PHASE_12_WAVE_2.md "2.6b"; owner, 22 Dec 2026).
--
-- Settings > Change history reads the existing audit_log. Nothing new is recorded about a change, and
-- nothing here lets anyone edit the log. The one new row is "downloaded the change history".
--
-- 1. private.audit_rules says, for each part of the log, which parts of the app it belongs to, whether an
--    admin reads it, its kind (the page's filter) and whether it is a background record.
-- 2. audit_log_select: an admin, and a custom role with the Admin pack, reads a row only when its rule says
--    so and the role shows that part (CR.4 left this open: agreed prices and billing could be read by a role
--    that hides Clients). A table with no rule is hidden from them until its migration adds one. Owners and
--    super admins read exactly what they did, rule or no rule.
-- 3. public.change_history(): one page, as the person who asks, under that policy.
--
-- A later slice that audits a new table adds one row here:
--   insert into private.audit_rules (scope, name, areas, admin_reads, kind, background)
--   values ('part', 'my_table', '{people}', true, 'people', false);
-- and its words in src/lib/change-history/words.ts. tests/rls/change-history.test.ts fails until both exist.
--
-- Codes: MLHI0 through Lira, MLHI1 too many downloads, MLHI2 dates that don't fit.

-- ---------------------------------------------------------------------------------------------
-- 1. What belongs where
-- ---------------------------------------------------------------------------------------------

create table private.audit_rules (
  -- 'part': a table's rows and the events about it. 'action': one event that differs from its table;
  -- its rule then replaces the table's.
  scope text not null check (scope in ('part', 'action')),
  name text not null check (name ~ '^[a-z][a-z0-9_.:]*$'),
  -- Shown when the role shows any of these; none: any admin.
  areas text[] not null check (areas <@ private.app_areas()),
  admin_reads boolean not null,
  -- Not an admin's, but read by one whose custom role holds HR as well: what only HR reads on screen.
  with_hr boolean not null default false,
  kind text not null check (kind in (
    'people', 'rota', 'timesheets', 'leave', 'payroll', 'clients', 'invoices', 'costs', 'projects',
    'team', 'company', 'support', 'files', 'chat'
  )),
  -- Counters, copies and rows an event already tells: listed only when asked for.
  background boolean not null default false,
  -- One of the staff file's parts (2.1): while the company has it off, admins don't read it here either.
  staff_part text check (staff_part = any (private.staff_parts())),
  primary key (scope, name)
);

alter table private.audit_rules enable row level security;
revoke all on table private.audit_rules from public, anon, authenticated, service_role;

comment on table private.audit_rules is
  'Slice 2.6b: what each part of audit_log belongs to, and whether admins read it. No rule: hidden from admins and custom roles, shown to owners and super admins.';

insert into private.audit_rules (scope, name, areas, admin_reads, kind, background)
select r.scope, n.name, r.areas::text[], r.admin_reads, r.kind, r.background
from (values
  -- People
  ('part', '{people}', true, 'people', false, 'workers worker_assignments worker_change_requests worker_certificates worker_consents worker_invites worker_probations probation_decisions staff_query_replies staff_id_corrections bank_detail_changes id_card_events id_cards profile_photos'),
  ('part', '{people}', true, 'people', true, 'certificate_files certificate_reminders worker_credentials staff_queries id_card_notices profile_photo_notices inbox_items'),
  ('part', '{people,settings}', true, 'people', false, 'certificate_types certificate_role_requirements probation_policies offboarding_policies id_card_settings departments'),
  ('part', '{people}', false, 'people', false, 'worker_offboardings onboarding_invites worker_detail_links worker_lira_choices worker_data_requests'),
  ('part', '{people}', false, 'people', true, 'import_batches'),
  -- 2.5's own fields: names and how many, never an answer
  ('part', '{people}', true, 'people', false, 'person_fields:open person_field_values'),
  ('action', '{people}', true, 'people', false, 'people.query_raised people.query_closed people.query_withdrawn'),
  ('action', '{people}', true, 'people', true, 'worker_invites.insert people.mapping_saved people.department_changed people.line_manager_changed people.query_followed_up worker_invites.resend_claimed'),
  ('action', '{people}', false, 'people', false, 'people.import_committed'),
  -- Rota and attendance
  ('part', '{roster}', true, 'rota', false, 'shift_assignments roster_publications rotation_patterns worker_rotations'),
  ('part', '{roster}', true, 'rota', true, 'shifts'),
  ('part', '{settings}', true, 'rota', true, 'roster_requirements:office posts:office'),
  ('part', '{people}', true, 'rota', false, 'attendance_settings'),
  ('part', '{clients,settings}', true, 'rota', false, 'site_checkpoints patrol_schedules'),
  ('part', '{attendance}', true, 'rota', false, 'incident_kinds incidents incident_notes'),
  ('part', '{attendance}', true, 'rota', true, 'punches crew_punch_batches incident_photos'),
  ('action', '{roster}', true, 'rota', false, 'roster.week_copied roster.office_mapping_released roster.opened_by_leave roster.notices_resent'),
  ('action', '{settings}', true, 'rota', false, 'office_post.added office_post.closed office_post.requirement_changed office_post.requirement_change_cancelled'),
  -- Timesheets and leave
  ('part', '{timesheets}', true, 'timesheets', false, 'timesheet_corrections timesheet_decisions'),
  ('part', '{timesheets}', true, 'timesheets', true, 'timesheets timesheet_lines'),
  ('action', '{timesheets}', true, 'timesheets', false, 'timesheet.bulk_adjusted timesheet.bulk_reopened timesheet.clean_approved'),
  ('part', '{leave}', true, 'leave', false, 'leave_requests'),
  ('part', '{leave}', true, 'leave', true, 'leave_decisions leave_ledger leave_request_pay'),
  ('part', '{leave,settings}', true, 'leave', false, 'leave_types public_holidays'),
  ('part', '{leave,settings}', true, 'leave', true, 'leave_entitlements'),
  ('action', '{leave}', true, 'leave', false, 'leave.balance_adjusted'),
  ('action', '{leave}', true, 'leave', true, 'leave_requests.update'),
  -- Payroll and pay: never an admin's, but for which offices pay by the rota, which their screens show
  ('part', '{payroll}', true, 'payroll', false, 'office_pay_rules'),
  ('part', '{payroll}', false, 'payroll', false, 'pay_rates leave_day_answers rota_pay_exceptions payroll_annual_working_days payroll_holiday_pay_rates payroll_itf_turnover payroll_nhf_numbers payroll_rotation_clause worker_pay_exclusions worker_pay_settlements worker_set_off_agreements'),
  ('part', '{payroll}', false, 'payroll', true, 'tax_rule_sets payroll_adjustments payroll_anomalies payroll_approval_checks payroll_final_pay_items payroll_opening_balances payroll_relief_declarations payroll_relief_proofs payroll_relief_verifications payroll_run_decisions payroll_run_workers payroll_runs payslips payout_batches payout_items payout_supplements payout_supplement_items payout_item_matches statutory_payments statutory_payment_resolutions statutory_remittances statutory_remittance_voids set_off_agreement_files'),
  ('action', '{payroll}', false, 'payroll', false, 'payroll.run_created payroll.results_saved payroll.run_submitted payroll.run_returned payroll.run_approved payroll.run_released payroll.run_discarded payroll.run_reversed payroll.run_left_out payroll.reversal_requested payroll.reversal_approved payroll.off_cycle_discarded payroll.adjustment_added payroll.adjustment_removed payroll.adjustments_moved payroll.correction_added payroll.final_pay_item_added payroll.final_pay_item_removed payroll.set_off_added payroll.instalment_not_carried payroll.anomalies_acknowledged payroll.remittances_voided payroll.rule_set_version_added payroll.rule_set_confirmed payroll.opening_balance_recorded payroll.opening_balances_imported payroll.relief_declared payroll.relief_verified payroll.relief_rejected payroll.rent_declared_set payroll.remittance_due_days_set payroll.remittance_paid payroll.remittance_payment_voided payroll.remittance_refund_recorded payroll.remittance_offset_recorded payroll.payslips_published payroll.bank_file_made payroll.supplementary_file_made payroll.supplementary_file_confirmed billing.payout_matched billing.payout_match_reversed billing.payout_paid_outside_file'),
  -- Clients and contracts
  ('part', '{clients}', true, 'clients', false, 'clients client_contacts contracts headcount_requirements sites:client'),
  ('part', '{clients}', true, 'clients', true, 'contract_changes contract_documents contract_rebill_terms contract_sites rate_cards rate_card_lines posts:client roster_requirements:client'),
  ('part', '{unbilled}', true, 'clients', false, 'billing_write_offs'),
  ('part', '{unbilled}', true, 'clients', true, 'work_units'),
  ('action', '{clients}', true, 'clients', false, 'post.added post.closed post.requirement_changed post.requirement_change_cancelled contract_document.uploaded contract_document.removed rate_card.draft_saved rate_card.version_added rate_card.version_cancelled'),
  ('action', '{unbilled}', true, 'clients', false, 'work_unit.job_recorded work_unit.job_cancelled'),
  -- Invoices and money in
  ('part', '{invoices}', true, 'invoices', true, 'invoices invoice_sends credit_notes credit_note_lines credit_note_documents'),
  ('part', '{collections}', true, 'invoices', false, 'bank_statement_imports'),
  ('part', '{collections}', true, 'invoices', true, 'payments payment_allocations hand_payment_events receipts receipt_cancellations client_credit_entries client_credit_refunds credit_refund_matches reminder_pauses reminder_send_invoices wht_credit_notes wht_credit_note_items wht_credit_note_voids vat_withholding_proofs vat_withholding_proof_items vat_withholding_proof_voids'),
  ('part', '{collections}', false, 'invoices', false, 'bank_statement_lines'),
  ('part', '{collections}', false, 'invoices', true, 'match_proposals statement_formats'),
  ('part', '{settings}', true, 'invoices', false, 'billing_settings small_business_declarations organisation_bank_accounts bank_verifications bank_verification_decisions'),
  ('part', '{settings}', true, 'invoices', true, 'billing_sequences vat_rates bank_verification_files bank_verification_uploads'),
  ('action', '{invoices}', true, 'invoices', false, 'invoice.deposit_drafted invoice.drafted invoice.draft_refreshed invoice.draft_manual_line_added invoice.draft_manual_line_removed invoice.draft_deposit_deducted invoice.draft_deposit_deduction_removed invoice.draft_discarded invoice.posted invoice.sent invoice.send_failed invoice.send_not_configured invoice.send_refused billing.credit_note_posted'),
  ('action', '{collections}', true, 'invoices', false, 'billing.reminders_paused billing.reminders_resumed billing.payment_confirmed billing.payment_allocated billing.credit_applied billing.allocation_reversed billing.credit_refunded billing.credit_refund_matched billing.hand_payment_recorded billing.hand_payment_linked billing.hand_payment_unlinked billing.hand_payment_different billing.hand_payment_checked billing.hand_payment_reversed billing.receipt_issued billing.receipt_cancelled billing.wht_credit_note_recorded billing.wht_credit_note_spread billing.wht_credit_note_voided billing.vat_proof_recorded billing.vat_proof_voided'),
  ('action', '{settings}', true, 'invoices', false, 'billing.vat_rate_version_added'),
  ('action', '{settings}', true, 'invoices', true, 'bank_verification.solo_notified bank_verification.solo_reminded'),
  -- Costs, stores and overhead
  ('part', '{costs}', true, 'costs', false, 'cost_categories cost_entries'),
  ('part', '{costs}', true, 'costs', true, 'cost_evidence_files'),
  ('part', '{costs}', false, 'costs', true, 'cost_evidence_uploads'),
  ('part', '{revenue}', true, 'costs', false, 'overhead_rules'),
  ('part', '{stores}', true, 'costs', false, 'stores items stock_movements stock_counts'),
  ('part', '{stores}', true, 'costs', true, 'stock_count_lines'),
  -- Projects
  ('part', '{projects}', true, 'projects', false, 'projects project_members project_phases project_tasks project_task_checklist_items project_task_dependencies project_scope_versions project_scope_changes project_scope_decisions project_kpis project_kpi_measurements project_risks project_risk_updates project_budget_lines project_budget_line_decisions project_milestones project_milestone_billing_stops project_phase_reviews project_phase_review_decisions project_review_links'),
  ('part', '{projects}', true, 'projects', true, 'project_task_reminders'),
  -- Team, sign-in and access
  ('part', '{settings}', true, 'team', false, 'memberships membership_invites custom_roles owner_changes profiles'),
  ('part', '{people}', true, 'team', false, 'manager_clock_links'),
  ('action', '{people}', true, 'team', false, 'worker_auth.held worker_auth.locked worker_auth.unlocked'),
  ('action', '{settings}', true, 'team', false, 'worker_auth.company_throttled'),
  -- Company settings and plan
  ('part', '{settings}', true, 'company', false, 'organisations company_setup_answers company_document_styles company_closures worker_lira_settings dpa_acceptances sites:office'),
  ('part', '{settings}', true, 'company', true, 'lira_usage manager_emails'),
  ('part', '{settings}', false, 'company', false, 'subscription_invoices subscription_payments subscription_credit_notes'),
  ('part', '{settings}', false, 'company', true, 'company_subscriptions subscription_checkouts subscription_worker_counts lira_question_packs manager_email_preferences morning_brief_people phone_alerts setup_checklist_dismissals'),
  ('action', '{settings}', true, 'company', true, 'company.app_mode_changed company.brief_changed company.business_type_set company.chat_changed company.chat_groups_changed company.lira_changed company.modules_changed company.project_tools_changed company.words_changed company.alert_hours_changed company.sections_changed company.staff_part_changed company.setup_answers_saved company.account_closed company.account_reopened'),
  ('action', '{settings}', false, 'company', false, 'subscription.cancel_requested subscription.cancel_undone subscription.plan_chosen subscription.started_early subscription.trial_extended subscription.lira_pack_invoiced'),
  ('action', '{settings}', false, 'company', true, 'subscription.checkout_started'),
  -- Metalira support
  ('action', '{settings}', true, 'support', false, 'metalira_support.invite_resent metalira_support.owner_invite_resent metalira_support.person_looked_up metalira_support.password_link_sent metalira_support.password_link_not_sent metalira_support.sign_in_unlocked metalira_support.signed_out_everywhere metalira_support.ban_lifted metalira_support.company_banned metalira_support.company_suspended metalira_support.suspension_lifted metalira_support.module_added metalira_support.module_removed metalira_support.feature_paused metalira_support.feature_resumed'),
  ('action', '{people}', true, 'support', false, 'metalira_support.worker_invite_resent metalira_support.worker_sign_in_unlocked'),
  ('action', '{settings}', false, 'support', false, 'metalira_support.company_provisioned metalira_support.credit_note_issued metalira_support.discount_set metalira_support.payment_reviewed metalira_support.plan_chosen metalira_support.trial_extended'),
  -- Files opened and downloaded
  ('part', '{settings}', true, 'files', false, 'audit_log'),
  ('part', '{settings}', false, 'files', true, 'data_exports'),
  ('action', '{people}', true, 'files', false, 'people.exported people.id_cards_downloaded certificate.file_opened pii.reveal'),
  ('action', '{people}', false, 'files', false, 'data_export.worker_finished'),
  ('action', '{people}', false, 'files', true, 'data_export.worker_started'),
  ('action', '{settings}', false, 'files', false, 'data_export.company_finished data_export.files_part_finished'),
  ('action', '{settings}', false, 'files', true, 'data_export.company_started data_export.files_part_started'),
  ('action', '{attendance}', true, 'files', false, 'attendance.exported punch.location_viewed'),
  ('action', '{timesheets}', true, 'files', false, 'timesheets.exported'),
  ('action', '{leave}', true, 'files', false, 'leave.exported'),
  ('action', '{clients}', true, 'files', false, 'clients.exported sites.exported'),
  ('action', '{invoices}', true, 'files', false, 'invoices.exported invoice.pdf_downloaded billing.credit_note_pdf_downloaded'),
  ('action', '{invoices}', false, 'files', false, 'report.downloaded'),
  ('action', '{collections}', true, 'files', false, 'receipt.pdf_downloaded billing.wht_scan_opened billing.vat_proof_scan_opened'),
  ('action', '{settings}', true, 'files', false, 'bank_verification.document_opened'),
  ('action', '{costs}', true, 'files', false, 'cost.evidence_opened'),
  ('action', '{payroll}', false, 'files', false, 'payroll.bank_file_downloaded payroll.supplementary_file_downloaded payroll.payslip_downloaded payroll.payslips_exported payroll.runs_exported payroll.remittances_exported payroll.schedule_downloaded payroll.relief_proof_opened payroll.remittance_receipt_opened payroll.set_off_scan_opened'),
  -- Team chat: that something was done, never what was said. No part of the app of its own.
  ('part', '{}', true, 'chat', false, 'chat_conversations chat_reports')
) as r (scope, areas, admin_reads, kind, background, names)
cross join lateral regexp_split_to_table(r.names, ' ') as n (name);

-- 2.1's staff documents. audit_log_staff_documents, its own restrictive policy, still says which of these rows
-- an admin or a super admin reads: none about their own record, and for an admin only ordinary types. These
-- rules can only narrow that.
insert into private.audit_rules (scope, name, areas, admin_reads, kind, staff_part)
values ('part', 'document_types', '{people}', true, 'people', 'documents'),
  ('part', 'worker_documents', '{people}', true, 'people', 'documents'),
  ('part', 'worker_document_requests', '{people}', true, 'people', 'documents'),
  ('action', 'worker_document.opened', '{people}', true, 'files', 'documents');

-- 2.5's HR-only fields: a set-up that is, or was, HR only, and the row that says one was filled in (it names
-- no person, field or number). Owners, super admins, and an admin whose role holds HR as well.
insert into private.audit_rules (scope, name, areas, admin_reads, with_hr, kind)
values ('part', 'person_fields:hr', '{people}', false, true, 'people'),
  ('action', 'person_fields.hr_only_filled_in', '{people}', false, true, 'people');

-- Events only database functions write. public.log_audit takes an event from any manager's session, so from
-- here on it refuses these: nobody can type "approved a payroll run" into the history. The events the app
-- itself writes through it stay open, and the page says no more of them than that the login wrote them
-- (WRITTEN_BY_APP in src/lib/change-history/words.ts).
create table private.audit_database_events (
  name text primary key check (name ~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$')
);
alter table private.audit_database_events enable row level security;
revoke all on table private.audit_database_events from public, anon, authenticated, service_role;
comment on table private.audit_database_events is
  'Slice 2.6b: events written by database functions alone; public.log_audit refuses them.';

insert into private.audit_database_events (name)
select n from regexp_split_to_table($events$
worker_document.added worker_document.uploaded worker_document.moved_here worker_document.withdrawn
worker_document.replaced worker_document.put_back worker_document.rejected worker_document.accepted
worker_document.opened worker_document_request.asked worker_document_request.answered
worker_document_request.cancelled worker_document_request.opened_again company.staff_part_changed
person_fields.set_up person_fields.ordered person_fields.filled_in person_fields.hr_only_filled_in
billing.statement_duplicate_kept billing.statement_duplicate_ignored billing.statement_line_ignored
attendance.set bank_verification.approved bank_verification.cancelled bank_verification.rejected
bank_verification.reverted bank_verification.solo_approved bank_verification.solo_notified
bank_verification.solo_reminded bank_verification.submitted bank_verification.withdrawn billing.accountant_confirmed
billing.allocation_reversed billing.bank_account_new_approver_hold billing.bank_account_new_approver_hold_cancelled
billing.bank_account_single_approver billing.bank_account_solo_change billing.bank_account_solo_change_applied
billing.bank_account_solo_change_cancelled billing.bank_account_solo_change_reverted billing.contract_rebill_terms_set
billing.contract_vat_off_reason_set billing.contract_vat_treatment_set billing.credit_applied
billing.credit_note_pdf_downloaded billing.credit_note_pdf_made billing.credit_note_posted
billing.credit_refund_matched billing.credit_refunded billing.days_write_off_undone billing.days_written_off
billing.hand_payment_checked billing.hand_payment_different billing.hand_payment_linked billing.hand_payment_recorded
billing.hand_payment_reversed billing.hand_payment_unlinked billing.match_proposals_recorded billing.payment_allocated
billing.payment_confirmed billing.payout_match_reversed billing.payout_matched billing.payout_paid_outside_file
billing.receipt_cancelled billing.receipt_issued billing.reminder_claimed billing.reminders_paused
billing.reminders_resumed billing.reminders_set billing.statement_format_saved billing.statement_imported
billing.vat_proof_recorded billing.vat_proof_scan_opened billing.vat_proof_voided billing.vat_rate_version_added
billing.wht_credit_note_recorded billing.wht_credit_note_spread billing.wht_credit_note_voided billing.wht_scan_opened
calendar.holidays_copied change_history.downloaded chat.direct_started chat.group_created chat.left
chat.message_edited chat.message_removed chat.people_added chat.person_removed chat.report_closed
chat.report_message_removed chat.report_note chat.report_opened chat.urgent_sent checkpoint.qr_rotated
clients.tax_settings_changed company.alert_hours_changed company.app_mode_changed company.brief_changed
company.business_type_set company.chat_changed company.chat_groups_changed company.lira_changed
company.modules_changed company.project_tools_changed company.sections_changed company.setup_answers_saved
company.words_changed contract.activated contract.ended contract.pay_way_changed contract.rates_agreed
contract.rates_taken_back contract.site_added contract.started_without_rates contract_document.removed
contract_document.uploaded crew.clocked_in crew.clocked_out google.blocked google.reenabled
identity.password_sign_in_locked invoice.deposit_drafted invoice.draft_deposit_deducted
invoice.draft_deposit_deduction_removed invoice.draft_discarded invoice.draft_manual_line_added
invoice.draft_manual_line_removed invoice.draft_refreshed invoice.drafted invoice.pdf_downloaded invoice.pdf_made
invoice.posted invoice.send_failed invoice.send_not_configured invoice.send_refused invoice.sent
leave.balance_adjusted leave.bulk_approved leave.cancelled leave.decided_hr leave.decided_line_manager
leave.entitlement_version_added leave.preset_applied manager_clock_link.sole_owner_self_link
metalira_support.ban_lifted metalira_support.company_banned metalira_support.company_provisioned
metalira_support.company_suspended metalira_support.credit_note_issued metalira_support.discount_set
metalira_support.feature_paused metalira_support.feature_resumed metalira_support.invite_resent
metalira_support.module_added metalira_support.module_removed metalira_support.owner_invite_resent
metalira_support.password_link_not_sent metalira_support.password_link_sent metalira_support.payment_reviewed
metalira_support.person_looked_up metalira_support.plan_chosen metalira_support.sign_in_unlocked
metalira_support.signed_out_everywhere metalira_support.suspension_lifted metalira_support.trial_extended
metalira_support.worker_invite_resent metalira_support.worker_sign_in_unlocked morning_brief.started
morning_brief.stopped office_pay_rule.set office_post.added office_post.closed
office_post.requirement_change_cancelled office_post.requirement_changed onboarding.approved onboarding.cancelled
onboarding.details_applied onboarding.details_cancelled onboarding.details_expired onboarding.details_locked
onboarding.details_requested onboarding.details_submitted onboarding.expired onboarding.invited onboarding.resent
onboarding.submitted patrol_schedule.added patrol_schedule.cancelled patrol_schedule.closed payroll.adjustment_added
payroll.adjustment_removed payroll.adjustments_moved payroll.annual_working_days_set payroll.anomalies_acknowledged
payroll.bank_file_downloaded payroll.bank_file_made payroll.bank_files_swept payroll.correction_added
payroll.exclusion_ended payroll.exclusion_started payroll.final_pay_item_added payroll.final_pay_item_removed
payroll.holiday_pay_rate_added payroll.inputs_checked payroll.instalment_carried payroll.instalment_not_carried
payroll.itf_turnover_set payroll.leave_days_answered payroll.leave_days_taken_back payroll.nhf_number_set
payroll.off_cycle_discarded payroll.opening_balance_recorded payroll.opening_balances_imported
payroll.payslip_downloaded payroll.payslip_pdf_made payroll.relief_declared payroll.relief_proof_checked
payroll.relief_rejected payroll.relief_verified payroll.remittance_due_days_set payroll.remittance_offset_recorded
payroll.remittance_paid payroll.remittance_payment_voided payroll.remittance_receipt_checked
payroll.remittance_refund_recorded payroll.remittances_voided payroll.rent_declared_set payroll.results_saved
payroll.reversal_approved payroll.reversal_requested payroll.rotation_clause_confirmed
payroll.rotation_clause_withdrawn payroll.rule_set_confirmed payroll.rule_set_version_added payroll.run_approved
payroll.run_created payroll.run_discarded payroll.run_left_out payroll.run_released payroll.run_returned
payroll.run_reversed payroll.run_submitted payroll.set_off_added payroll.set_off_agreement_added
payroll.set_off_agreement_voided payroll.set_off_scan_recorded payroll.settlement_recorded payroll.settlement_undone
payroll.supplementary_file_confirmed payroll.supplementary_file_downloaded payroll.supplementary_file_made
people.bank_details_single_approver people.bulk_department_changed people.bulk_employment_ended
people.bulk_line_manager_changed people.bulk_mapping_saved people.department_changed people.id_card_ended
people.id_card_left people.id_card_lost people.id_card_made people.id_card_notice_app people.id_card_notice_given
people.id_card_photo_removed people.id_card_renewed people.id_card_replaced people.id_cards_off people.id_cards_on
people.line_manager_changed people.profile_photo_added people.profile_photo_expired people.profile_photo_removed
people.profile_photo_replaced people.query_closed people.query_followed_up people.query_raised people.query_withdrawn
phone_alerts.changed phone_alerts.off phone_alerts.on post.added post.closed post.requirement_change_cancelled
post.requirement_changed project_review_link.issued project_stage.marked_done punch.location_viewed
rate_card.draft_saved rate_card.version_added rate_card.version_cancelled receipt.pdf_downloaded receipt.pdf_made
roster.office_mapping_released roster.opened_by_leave roster.published roster.week_copied rota_pay_exception.set
rotation_pattern.added rotation_pattern.archived timesheet.bulk_adjusted timesheet.bulk_reopened
timesheet.clean_approved timesheet.lines_refreshed work_unit.job_cancelled work_unit.job_recorded
worker_auth.company_throttled worker_auth.held worker_auth.locked worker_auth.unlocked worker_invite.cancelled
worker_invite.resent worker_invites.bulk_cancelled worker_invites.bulk_resent worker_invites.resend_claimed
worker_rotation.added worker_rotation.cancelled worker_rotation.closed worker_rotation.no_approver_known
workers.personal_data
$events$, '\s+') as n where n <> '';

-- The events the app writes through log_audit (WRITTEN_BY_APP). A copy of somebody's data keeps these, so
-- that nothing which happened is lost, without the words in them.
create table private.audit_app_events (
  name text primary key check (name ~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$')
);
alter table private.audit_app_events enable row level security;
revoke all on table private.audit_app_events from public, anon, authenticated, service_role;
comment on table private.audit_app_events is
  'Slice 2.6b: events the app writes through public.log_audit, which any manager''s session may also call.';

insert into private.audit_app_events (name)
select n from regexp_split_to_table($events$
data_export.files_part_started data_export.files_part_finished
attendance.exported bank_verification.document_opened certificate.file_opened clients.exported company.account_closed
company.account_reopened company.logo_uploaded contract.welcome_sent cost.evidence_opened data_export.company_finished
data_export.company_started data_export.worker_finished data_export.worker_started invoices.exported leave.exported
payroll.payslips_exported payroll.payslips_published payroll.relief_proof_opened payroll.remittance_receipt_opened
payroll.remittances_exported payroll.runs_exported payroll.schedule_downloaded payroll.set_off_scan_opened
people.bank_details_checked people.employment_ended people.exported people.id_cards_downloaded people.import_committed
people.import_row_fixed people.mapping_saved pii.reveal projects.lira_plan_run report.downloaded
roster.apply_rotations_run roster.fill_gaps_run roster.notices_resent sites.exported subscription.cancel_requested
subscription.cancel_undone subscription.checkout_started subscription.lira_pack_invoiced subscription.plan_chosen
subscription.started_early subscription.trial_extended timesheets.exported worker_invites.created
$events$, '\s+') as n where n <> '';

create function private.audit_event_of_database(p_action text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$ select exists (select 1 from private.audit_database_events e where e.name = p_action) $$;

revoke all on function private.audit_event_of_database(text) from public, anon;
grant execute on function private.audit_event_of_database(text) to authenticated, service_role;

-- Which rule a row falls under: its table, with a client's site and the company's own office apart (and
-- their posts, and an own field only HR sees). Pure, so it may run once a row in the policy. No search_path of its own: with one Postgres
-- calls it for every row instead of writing it into the query (5 seconds more on a million rows). It names
-- nothing but built-in operators and runs with nobody's rights but the reader's.
create function private.audit_part(p_entity text, p_before jsonb, p_after jsonb)
returns text
language sql
immutable
as $$
  select case
    when p_entity = 'sites' then
      case when coalesce(p_after ->> 'kind', p_before ->> 'kind') = 'office' then 'sites:office'
        else 'sites:client' end
    when p_entity in ('posts', 'roster_requirements') then
      p_entity || case
        when coalesce(p_after, p_before) ? 'contract_id'
          and coalesce(p_after ->> 'contract_id', p_before ->> 'contract_id') is null then ':office'
        else ':client' end
    when p_entity = 'person_fields' then
      case when coalesce(p_after ->> 'visibility', '') = 'hr' or coalesce(p_before ->> 'visibility', '') = 'hr'
        then 'person_fields:hr' else 'person_fields:open' end
    else p_entity
  end
$$;

-- The companies where the caller holds the Admin pack, and what they may read of the log there: the rule's
-- parts that their role shows and their company has on. Set-returning and uncorrelated: once a statement.
create function private.audit_admin_reads(p_scope text)
returns table (organisation_id uuid, name text)
language sql
stable
security definer
set search_path = ''
as $$
  select me.organisation_id, r.name
  from (
    select m.organisation_id, array(
      select a.area
      from unnest(coalesce(c.areas, private.app_areas())) as a (area)
      where not (a.area = any (private.company_areas_off(m.organisation_id)))
    ) as shown, 'hr' = any (m.packs::text[]) as hr
    from public.memberships m
    left join public.custom_roles c
      on c.organisation_id = m.organisation_id and c.id = m.custom_role_id
    where m.user_id = (select private.session_uid())
      and 'admin' = any (m.packs::text[])
      and (m.custom_role_id is null or c.id is not null)
  ) me
  join private.audit_rules r
    on r.scope = p_scope and (r.admin_reads or (r.with_hr and me.hr)) and (r.areas = '{}' or r.areas && me.shown)
    and (r.staff_part is null or not private.section_off(me.organisation_id, r.staff_part))
$$;

create function private.audit_parts_shown()
returns table (organisation_id uuid, name text)
language sql
stable
security definer
set search_path = ''
as $$ select a.organisation_id, a.name from private.audit_admin_reads('part') a $$;

create function private.audit_actions_shown()
returns table (organisation_id uuid, name text)
language sql
stable
security definer
set search_path = ''
as $$ select a.organisation_id, a.name from private.audit_admin_reads('action') a $$;

-- The events with a rule of their own.
create function private.audit_actions_ruled()
returns setof text
language sql
stable
security definer
set search_path = ''
as $$ select r.name from private.audit_rules r where r.scope = 'action' $$;

revoke all on function private.audit_admin_reads(text) from public, anon, authenticated;
revoke all on function private.audit_part(text, jsonb, jsonb), private.audit_parts_shown(),
  private.audit_actions_shown(), private.audit_actions_ruled() from public, anon;
grant execute on function private.audit_part(text, jsonb, jsonb), private.audit_parts_shown(),
  private.audit_actions_shown(), private.audit_actions_ruled() to authenticated;

-- The policy as it is, with the admin's line narrowed. Every other word of it stays.
do $$
declare
  v_was text;
  v_admin constant text :=
    '(organisation_id IN ( SELECT private.role_org_ids(ARRAY[''admin''::text]) AS role_org_ids))';
begin
  select pg_get_expr(p.polqual, p.polrelid) into v_was from pg_policy p
  where p.polrelid = 'public.audit_log'::regclass and p.polname = 'audit_log_select';
  if v_was is null or length(v_was) - length(replace(v_was, v_admin, '')) <> length(v_admin) then
    raise exception 'Expected the policy audit_log_select';
  end if;
  execute format('alter policy audit_log_select on public.audit_log using (%s)', replace(v_was, v_admin, v_admin || $q$
    and (
      (organisation_id, action) in (select a.organisation_id, a.name from private.audit_actions_shown() a)
      or (
        action not in (select private.audit_actions_ruled())
        and (organisation_id, private.audit_part(entity, before, after)) in (
          select s.organisation_id, s.name from private.audit_parts_shown() s)
      )
    )
    and not (action in ('people.employment_ended', 'people.bulk_employment_ended') and reason is not null)
  $q$));
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 2. Reading a page
-- ---------------------------------------------------------------------------------------------

create index audit_log_organisation_actor_at_idx
  on public.audit_log (organisation_id, actor_id, at desc);
create index audit_log_organisation_worker_at_idx
  on public.audit_log (organisation_id, (coalesce(after ->> 'worker_id', before ->> 'worker_id')), at desc)
  where coalesce(after ->> 'worker_id', before ->> 'worker_id') is not null;

-- Settings > Change history opens for owners, super admins and admins whose role shows Settings.
create function private.change_history_reader(p_organisation_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select private.session_uid() is not null
    and p_organisation_id in (select private.role_org_ids(array['owner', 'super_admin', 'admin']))
    and p_organisation_id not in (select private.hidden_area_org_ids(array['settings']))
$$;

create function private.assert_change_history(p_organisation_id uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_organisation_id is null or not private.change_history_reader(p_organisation_id) then
    raise exception 'Only an owner, a super admin or an admin reads the change history.'
      using errcode = '42501';
  end if;
  if private.from_lira_card() then
    raise exception 'Lira doesn''t read the change history.' using errcode = 'MLHI0';
  end if;
end;
$$;

-- The ids of the rows about one person. Ids only: change_history() reads each row again under the policy.
-- Leaves out an event a manager's session could have written about somebody else.
create function private.change_history_about(
  p_organisation_id uuid, p_worker_id uuid, p_from timestamptz, p_to timestamptz
)
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  with a as (
    select l.id, l.action from public.audit_log l
    where private.change_history_reader(p_organisation_id)
      and l.organisation_id = p_organisation_id
      and coalesce(l.after ->> 'worker_id', l.before ->> 'worker_id') = p_worker_id::text
      and l.at >= p_from and l.at < p_to
    union
    select l.id, l.action from public.audit_log l
    where private.change_history_reader(p_organisation_id)
      and l.entity = 'workers' and l.entity_id = p_worker_id
      and l.organisation_id = p_organisation_id
      and l.at >= p_from and l.at < p_to
  )
  select a.id from a
  where a.action ~ '\.(insert|update|delete)$'
    or a.action in (select e.name from private.audit_database_events e)
    or a.action in (select r.name from private.audit_rules r where r.scope = 'action' and r.kind = 'files')
$$;

-- The rules of one kind (null: every kind), without the background ones unless asked for.
create function private.change_history_rules(p_kind text, p_background boolean)
returns table (scope text, name text)
language sql
stable
security definer
set search_path = ''
as $$
  select r.scope, r.name from private.audit_rules r
  where (p_kind is null or r.kind = p_kind) and (p_background or not r.background)
$$;

create function private.change_history_parts()
returns setof text
language sql
stable
security definer
set search_path = ''
as $$ select r.name from private.audit_rules r where r.scope = 'part' $$;

revoke all on function private.change_history_reader(uuid), private.assert_change_history(uuid),
  private.change_history_about(uuid, uuid, timestamptz, timestamptz),
  private.change_history_rules(text, boolean), private.change_history_parts() from public, anon;
grant execute on function private.assert_change_history(uuid),
  private.change_history_about(uuid, uuid, timestamptz, timestamptz),
  private.change_history_rules(text, boolean), private.change_history_parts() to authenticated;

-- One page, newest first. Security invoker: audit_log's own policies decide every row, so this can never
-- show more than the person may read. p_from and p_to are days in the company's time, both included.
create function public.change_history(
  p_organisation_id uuid,
  p_from date,
  p_to date,
  p_worker_id uuid default null,
  p_actor_id uuid default null,
  p_channel text default null,
  p_kind text default null,
  p_background boolean default false,
  p_before_at timestamptz default null,
  p_before_id uuid default null,
  p_limit integer default 50
)
returns table (
  id uuid, at timestamptz, actor_id uuid, channel text, action text, entity text, entity_id uuid,
  before jsonb, after jsonb, reason text
)
language plpgsql
stable
security invoker
set search_path = ''
-- The filters left out must cost nothing, so each call is planned with its own values.
set plan_cache_mode = force_custom_plan
as $$
declare
  v_zone text;
  v_from timestamptz;
  v_to timestamptz;
  v_about uuid[];
  v_actions text[];
  v_parts text[];
  v_ruled text[];
  v_known text[];
  v_tables text[];
  v_set_up timestamptz;
begin
  perform private.assert_change_history(p_organisation_id);
  if p_from is null or p_to is null or p_from > p_to or p_to > (p_from + interval '12 months')::date
    or p_limit is null or p_limit not between 1 and 1001 then
    raise exception 'Choose dates up to 12 months apart.' using errcode = 'MLHI2';
  end if;
  select o.timezone, o.created_at into v_zone, v_set_up
  from public.organisations o where o.id = p_organisation_id;
  v_from := p_from::timestamp at time zone v_zone;
  v_to := (p_to + 1)::timestamp at time zone v_zone;
  if p_worker_id is not null then
    v_about := array(select private.change_history_about(p_organisation_id, p_worker_id, v_from, v_to));
  end if;
  v_ruled := array(select private.audit_actions_ruled());
  v_known := array(select private.change_history_parts());
  select coalesce(array_agg(r.name) filter (where r.scope = 'action'), '{}'),
    coalesce(array_agg(r.name) filter (where r.scope = 'part'), '{}')
  into v_actions, v_parts
  from private.change_history_rules(p_kind, coalesce(p_background, false)) r;
  v_tables := array(select distinct split_part(x, ':', 1) from unnest(v_parts) as x);

  return query
  select l.id, l.at, l.actor_id, l.channel, l.action, l.entity, l.entity_id, l.before, l.after, l.reason
  from public.audit_log l
  where l.organisation_id = p_organisation_id
    and l.at >= v_from and l.at < v_to
    and (p_worker_id is null or l.id = any (v_about))
    and (p_actor_id is null or l.actor_id = p_actor_id)
    and (p_channel is null or l.channel = p_channel)
    -- The same test as the next, by table alone: cheap enough to run before the policy's own, so a kind
    -- with few lines doesn't work through the whole log.
    and (p_kind is null or l.action = any (v_actions) or l.entity = any (v_tables))
    and (
      l.action = any (v_actions)
      or (
        l.action <> all (v_ruled)
        and (
          private.audit_part(l.entity, l.before, l.after) = any (v_parts)
          -- Never left out in silence: a table with no rule yet is listed, as "changed".
          or (p_kind is null and private.audit_part(l.entity, l.before, l.after) <> all (v_known))
        )
      )
    )
    -- What the app itself added while making the company (its first lists, its head office) is a record of
    -- the app's own: one transaction, so one moment. Making it and its first owner stay.
    and (coalesce(p_background, false) or l.at <> v_set_up or l.entity in ('organisations', 'memberships'))
    -- And the starting types that switching Documents on adds: the switch is the news.
    and (coalesce(p_background, false) or l.action <> 'document_types.insert' or not exists (
      select 1 from public.audit_log s
      where s.organisation_id = p_organisation_id and s.at = l.at and s.action = 'company.staff_part_changed'
    ))
    and (p_before_at is null or (
      l.at <= p_before_at and (l.at < p_before_at or l.id < p_before_id)
    ))
  order by l.at desc, l.id desc
  limit p_limit;
end;
$$;

revoke all on function public.change_history(uuid, date, date, uuid, uuid, text, text, boolean, timestamptz, uuid, integer)
  from public, anon;
grant execute on function public.change_history(uuid, date, date, uuid, uuid, text, text, boolean, timestamptz, uuid, integer)
  to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 3. Who made a change
-- ---------------------------------------------------------------------------------------------

-- Names for the logins that appear in this company's log, also after they have left. A login that was
-- never the company's own is Metalira support's (a row its tools wrote before the label was set), and
-- never named.
create function private.change_history_people_impl(p_organisation_id uuid, p_user_ids uuid[])
returns table (user_id uuid, full_name text, support boolean)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.assert_change_history(p_organisation_id);
  return query
  select u.id,
    case when k.ours then coalesce(
      nullif(btrim(p.full_name), ''),
      (select concat_ws(' ', w.first_name, w.last_name) from public.memberships m
       join public.workers w on w.organisation_id = m.organisation_id and w.id = m.worker_id
       where m.organisation_id = p_organisation_id and m.user_id = u.id limit 1)
    ) end,
    not k.ours and exists (select 1 from private.platform_admins a where a.user_id = u.id)
  from (select distinct x as id from unnest(p_user_ids[1:1000]) as x where x is not null) u
  left join public.profiles p on p.user_id = u.id
  cross join lateral (
    select exists (
      select 1 from public.memberships m
      where m.organisation_id = p_organisation_id and m.user_id = u.id
    ) or exists (
      select 1 from public.worker_credentials c
      where c.organisation_id = p_organisation_id and c.auth_user_id = u.id
    ) or exists (
      -- Someone removed since: the log keeps the membership they had.
      select 1 from public.audit_log l
      -- Rows the trigger wrote: anyone could name a login in an event of their own.
      where l.organisation_id = p_organisation_id and l.entity = 'memberships'
        and l.action in ('memberships.insert', 'memberships.update', 'memberships.delete')
        and coalesce(l.after ->> 'user_id', l.before ->> 'user_id') = u.id::text
    ) as ours
  ) k
  where exists (
    select 1 from public.audit_log l where l.organisation_id = p_organisation_id and l.actor_id = u.id
  ) or k.ours;
end;
$$;

create function public.change_history_people(p_organisation_id uuid, p_user_ids uuid[])
returns table (user_id uuid, full_name text, support boolean)
language sql
stable
security invoker
set search_path = ''
as $$ select * from private.change_history_people_impl(p_organisation_id, p_user_ids) $$;

-- Everyone who holds or held a manager role here, for the "Changed by" filter.
create function private.change_history_managers_impl(p_organisation_id uuid)
returns table (user_id uuid, full_name text, left_company boolean)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.assert_change_history(p_organisation_id);
  return query
  with ever as (
    select m.user_id as id, false as gone from public.memberships m
    where m.organisation_id = p_organisation_id and m.packs && private.manager_packs()
    union all
    select (l.before ->> 'user_id')::uuid, true from public.audit_log l
    where l.organisation_id = p_organisation_id and l.entity = 'memberships'
      and l.action = 'memberships.delete' and l.before ->> 'role' <> 'worker'
  )
  select e.id, coalesce(nullif(btrim(p.full_name), ''), 'Someone with no name'), bool_and(e.gone)
  from ever e left join public.profiles p on p.user_id = e.id
  group by e.id, p.full_name
  order by bool_and(e.gone), 2, e.id
  limit 300;
end;
$$;

create function public.change_history_managers(p_organisation_id uuid)
returns table (user_id uuid, full_name text, left_company boolean)
language sql
stable
security invoker
set search_path = ''
as $$ select * from private.change_history_managers_impl(p_organisation_id) $$;

create index audit_log_memberships_idx on public.audit_log (organisation_id, at desc)
  where entity = 'memberships';

revoke all on function private.change_history_people_impl(uuid, uuid[]), public.change_history_people(uuid, uuid[]),
  private.change_history_managers_impl(uuid), public.change_history_managers(uuid) from public, anon;
grant execute on function private.change_history_people_impl(uuid, uuid[]), public.change_history_people(uuid, uuid[]),
  private.change_history_managers_impl(uuid), public.change_history_managers(uuid) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 4. The CSV
-- ---------------------------------------------------------------------------------------------

-- Counts and logs a download before a line of it is read: 5 an hour a person in a company.
create function private.begin_change_history_download_impl(p_organisation_id uuid, p_filters jsonb)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_kept jsonb;
begin
  perform private.assert_change_history(p_organisation_id);
  if p_filters is null or jsonb_typeof(p_filters) <> 'object' then
    raise exception 'Choose what to download.' using errcode = '22023';
  end if;
  -- Only what the page filters by, each in its own shape: nothing else sent is kept.
  v_kept := jsonb_strip_nulls(jsonb_build_object(
    'from', substring(p_filters ->> 'from' from '^\d{4}-\d{2}-\d{2}$'),
    'to', substring(p_filters ->> 'to' from '^\d{4}-\d{2}-\d{2}$'),
    'worker_id', substring(p_filters ->> 'worker_id' from '^[0-9a-f-]{36}$'),
    'by', substring(p_filters ->> 'by' from '^(?:[0-9a-f-]{36}|lira|metalira_support|worker_app|import|system)$'),
    'kind', (select r.kind from private.audit_rules r where r.kind = p_filters ->> 'kind' limit 1),
    'background', case when p_filters ->> 'background' = 'true' then true end
  ));
  perform pg_advisory_xact_lock(hashtextextended(
    'change_history_download:' || p_organisation_id::text || ':' || v_uid::text, 0));
  if (
    select count(*) from public.audit_log l
    where l.organisation_id = p_organisation_id and l.actor_id = v_uid
      and l.at > now() - interval '1 hour' and l.action = 'change_history.downloaded'
  ) >= 5 then
    raise exception 'You can download the change history 5 times an hour. Try again later.'
      using errcode = 'MLHI1';
  end if;
  insert into public.audit_log (organisation_id, actor_id, action, entity, after)
  values (p_organisation_id, v_uid, 'change_history.downloaded', 'audit_log', v_kept);
end;
$$;

create function public.begin_change_history_download(p_organisation_id uuid, p_filters jsonb)
returns void
language sql
volatile
security invoker
set search_path = ''
as $$ select private.begin_change_history_download_impl(p_organisation_id, p_filters) $$;

revoke all on function private.begin_change_history_download_impl(uuid, jsonb),
  public.begin_change_history_download(uuid, jsonb) from public, anon;
grant execute on function private.begin_change_history_download_impl(uuid, jsonb),
  public.begin_change_history_download(uuid, jsonb) to authenticated;

-- log_audit refuses what only the database writes, the download's own event among it.
do $$
declare
  v_def text := pg_get_functiondef('public.log_audit(uuid, text, text, uuid, jsonb, jsonb, text)'::regprocedure);
  v_line constant text := '  or p_action = ''billing.payment_confirmed'' -- 13.8';
begin
  if length(v_def) - length(replace(v_def, v_line, '')) <> length(v_line) then
    raise exception 'Expected this once in public.log_audit: %', v_line;
  end if;
  execute replace(v_def, v_line, v_line || E'\n  or private.audit_event_of_database(p_action) -- 2.6b');
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 5. A person's copy of their data (9.2)
-- ---------------------------------------------------------------------------------------------

-- The copy goes to the person, so a line a manager could have typed about them is no more a fact there than
-- on the page. The rows triggers write and the database's own events stay as they are. An event of the app
-- keeps who, when and what, without its reason or details: only looking at a personal number keeps which
-- number. Any other event isn't the app's, and is left out. Two lines of the function in force.
do $$
declare
  v_fn constant regprocedure := 'private.data_export_worker_audit(uuid, timestamptz, uuid, integer)';
  v_def text := pg_get_functiondef(v_fn);
  v_columns constant text := 'a.channel, a.reason,
         a.before, a.after
';
  v_where constant text := '    and a.entity not in (''incidents'', ''incident_notes'', ''incident_photos'')
';
begin
  if length(v_def) - length(replace(v_def, v_columns, '')) <> length(v_columns)
    or length(v_def) - length(replace(v_def, v_where, '')) <> length(v_where) then
    raise exception 'Expected these once in %', v_fn;
  end if;
  v_def := replace(v_def, v_columns, 'a.channel,
         -- 2.6b: nothing a manager could have typed
         case when a.action in (select e.name from private.audit_app_events e) then null else a.reason end,
         case when a.action in (select e.name from private.audit_app_events e) then null else a.before end,
         case when a.action = ''pii.reveal''
             and a.after ->> ''field'' in (''nin'', ''bank_account'', ''rsa_pin'', ''certificate_number'')
             then jsonb_build_object(''field'', a.after ->> ''field'')
           when a.action in (select e.name from private.audit_app_events e) then null
           else a.after end
');
  v_def := replace(v_def, v_where, v_where || '    and ( -- 2.6b
      a.action ~ ''\.(insert|update|delete)$''
      or a.action in (select e.name from private.audit_database_events e)
      or a.action in (select e.name from private.audit_app_events e)
    )
');
  execute v_def;
end;
$$;
